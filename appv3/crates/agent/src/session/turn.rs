//! One turn of a session, start to end: build its hooks and run the agent,
//! turn a failure into the session's error, then decide how the turn ends
//! (a question, a lead question, the next queued turn, idle) and tell
//! whoever waits on it (a desktop notification, the member's lead, a
//! workspace that sent the request, every client).

use super::control::{SessionStatus, Transition, TurnExit};
use super::provider::{forget_provider_credentials, forget_retired_model, provider_error_to_agent, TurnSettings};
use super::questions::Suspension;
use super::{agent_only_since, session_workspace_dir, AgentSession, RuntimeProvider, SessionError, TurnOptions, TurnOrigin, UserMessage, TURN_FLOOR_META};
use crate::agent::RunOptions;
use crate::broadcaster;
use crate::checkpointer::Checkpointer;
use crate::delegation::state::TurnOutcome;
use crate::errors::{format_agent_error, AgentError};
use crate::events::{self, Envelope};
use crate::hooks::basic::{QueuedInjectionHook, SystemPromptHook, ToolResultOffloadHook, WorkspaceInstructionsHook};
use crate::hooks::publisher::StreamPublisherHook;
use crate::hooks::summarization::build_summarization_hook;
use crate::hooks::title::{build_summary_retitle, build_title_generation_hook};
use crate::hooks::{HookRef, RunMode};
use crate::notification;
use crate::question::QuestionState;
use crate::restart_resume::{self, InflightEvent};
use crate::stream_store::store;
use crate::tool_registry::Held;
use appv3_core::settings::settings;
use appv3_db as db;
use appv3_providers::ChatMessage;
use appv3_tools::WorkspacePaths;
use futures::FutureExt;

/// What the agent reads when Retry continues a run whose last saved message
/// is its own reply.
const CONTINUE_NOTE: &str = "An error stopped your last reply before the work was done. Continue from where you left off, without repeating what is already finished.";

/// The hidden notes every turn makes sure of, after its `<workspace>` note.
/// A note that goes with a tool is left out of a session that does not
/// hold that tool (`tool_registry::Held`).
async fn ensure_notes(pool: &db::DbPool, sid: &str, ws: &str, held: &Held) -> anyhow::Result<bool> {
    crate::global_note::ensure(pool, sid).await?;
    if held.has("memory") {
        crate::memory_note::ensure(pool, sid, ws).await?;
    }
    if held.has("skill") {
        crate::skills_note::ensure(pool, sid, ws).await?;
    }
    if held.has("team") {
        crate::agents_note::ensure(pool, sid, ws).await?;
    }
    crate::date_note::ensure(pool, sid).await?;
    crate::agent::attribution::ensure(pool, sid).await
}
use serde_json::{json, Map, Value};
use std::path::Path;
use std::sync::atomic::Ordering;
use std::sync::Arc;

impl AgentSession {
    /// The database steps before a user message is saved (they run beside
    /// the workspace snapshot, see `start_user_turn`); returns the model and
    /// level the turn runs with.
    pub(super) async fn prepare_user_turn(&self, sid: &str, ws: &str, m: &UserMessage) -> Result<TurnSettings, SessionError> {
        crate::history::heal_orphaned_tool_calls(&self.pool, sid).await?;
        let mut runtime = (m.model.clone().filter(|_| m.model_provided), m.thinking_level.clone().filter(|_| m.thinking_level_provided));
        if let Some(row) = db::get_session(&self.pool, sid).await? {
            let mut upd = db::SessionUpdate { workspace: Some(ws.to_string()), ..Default::default() };
            if m.model_provided {
                upd.model = Some(m.model.clone());
            }
            if m.thinking_level_provided {
                upd.thinking_level = Some(m.thinking_level.clone());
            }
            let row = db::update_session(&self.pool, sid, upd).await?.unwrap_or(row);
            runtime = (row.model, row.thinking_level);
        }
        db::cleanup_reverted_tail(&self.pool, sid).await?;
        // Before the message, so a new session's first `<workspace>` note
        // precedes what the user said.
        crate::workspace_note::transition(&self.pool, sid, crate::workspace_note::AnnounceEvent::sync(ws)).await?;
        let profile = crate::session_profile::ensure(&self.pool, sid, ws).await?;
        ensure_notes(&self.pool, sid, ws, &Held::of(&profile)).await?;
        Ok(TurnSettings::resolve(&self.agent(), runtime.0.as_deref(), runtime.1.as_deref()))
    }

    /// Make the saved history one a model call can go on from, and let the
    /// goal the error paused go on with it.
    pub(super) async fn prepare_continue(&self, sid: &str, workspace: Option<&str>) -> anyhow::Result<()> {
        self.bind_session(sid, workspace, None).await?;
        crate::history::heal_orphaned_tool_calls(&self.pool, sid).await?;
        db::cleanup_reverted_tail(&self.pool, sid).await?;
        // A reply cut off by the output limit is saved before its turn
        // fails, and some providers refuse a request that ends on a reply.
        if matches!(crate::history::get_messages_for_llm(&self.pool, sid).await?.last(), Some(ChatMessage::Assistant(_))) {
            let mut note = db::NewMessage::user(CONTINUE_NOTE);
            note.extra = Some(Map::from_iter([("hidden_from_user".to_string(), json!(true))]));
            note.kind = Some("note".into());
            db::save_message(&self.pool, sid, note).await?;
        }
        self.resume_goal_after_error(sid).await
    }

    pub(super) async fn run_turn(self: Arc<Self>, mut opts: TurnOptions) {
        let sid = self.session_id();
        // A queued steer or a question's answer continues the run that
        // started the turn, so every plugin hook of it shares one run id.
        let continuing = if opts.origin.starts_run() { None } else { self.pending_turn.lock().unwrap().as_ref().filter(|p| p.session_id == sid).cloned() };
        if let Some(pending) = &continuing {
            opts.run_id = pending.run_id.clone();
        }
        // A compaction is housekeeping: it keeps its own run id but must not
        // replace a conversation turn's pending completion (a paused question
        // may still be waiting for it).
        if opts.work().is_conversation() {
            let answer_after = match &continuing {
                Some(pending) => pending.answer_after,
                None if sid.is_empty() => None,
                None => db::last_assistant_seq(&self.pool, &sid).await.ok(),
            };
            *self.pending_turn.lock().unwrap() = Some(super::PendingTurn { session_id: sid.clone(), run_id: opts.run_id.clone(), answer_after });
        }
        // The session this turn marked in flight. The AgentSession can be
        // bound to another session while the turn runs, so the end clears
        // this one, not whatever `session_id()` reads by then.
        let marked_sid = sid.clone();
        // Held until this future ends or is dropped.
        let _owner = (!sid.is_empty()).then(|| {
            store().init_turn(&sid, true);
            store().own_turn(&sid)
        });
        if !sid.is_empty() && self.parent_session_id.is_none() {
            // A new run always takes its own floor: a turn that paused on a
            // question closed by a Stop, a dismiss or a new message never
            // reached `close_turn`, so its floor is still here. Turns that go
            // on with the run (a resume, queued rows) keep it.
            let starts = opts.origin.starts_run() || self.turn_floor.lock().unwrap().as_ref().is_none_or(|(s, _)| *s != sid);
            if starts {
                match db::last_assistant_seq(&self.pool, &sid).await {
                    Ok(seq) => *self.turn_floor.lock().unwrap() = Some((sid.clone(), seq)),
                    Err(e) => tracing::warn!("turn_floor_failed session_id={} error={}", sid, e),
                }
            }
        }
        // Compactions are not continued after a restart: a forced one would
        // run as an ordinary turn, and an idle one is not worth the cost.
        let work = opts.work();
        let tracks_in_flight = !sid.is_empty() && work.is_conversation();
        if tracks_in_flight {
            if let Err(e) = restart_resume::transition(&self.pool, &sid, InflightEvent::Start { resume: opts.origin.is_restart_resume() }).await {
                tracing::warn!("turn_in_flight_mark_failed session_id={} error={}", sid, e);
            }
        }
        self.transition(Transition::TurnStarted);
        *self.turn_suspension.lock().unwrap() = Suspension::None;
        // A failure belongs to the turn it ended: the next turn's close must
        // not report it again.
        *self.last_error_info.lock().unwrap() = None;
        self.emit_status(None);
        if !sid.is_empty() {
            // An idle compaction is housekeeping: the session keeps the
            // activity it had (see `session_activity`).
            crate::session_activity::set_housekeeping(&sid, opts.origin.is_idle_compaction());
            let mut p = json!({"session_id": sid, "started_at": db::codec::py_isoformat(&chrono::Utc::now())});
            if opts.queued_activation_event.is_some() {
                p["source"] = json!("queued_activation");
            }
            if opts.origin.is_idle_compaction() {
                p["idle_compaction"] = json!(true);
            }
            if let Some(ps) = &self.parent_session_id {
                p["parent_session_id"] = json!(ps);
            }
            let ws = self.workspace();
            if !ws.is_empty() {
                p["workspace"] = json!(ws);
            }
            let p = if opts.origin.is_idle_compaction() {
                crate::session_activity::with_activity(&self.pool, &sid, p).await
            } else {
                p["activity"] = json!(crate::session_activity::SessionActivity::Working.as_str());
                p
            };
            broadcaster::publish("session_turn_started", p);
        }
        if let Some(ev) = &opts.queued_activation_event {
            if !sid.is_empty() {
                store().push_event(&sid, &Envelope::from_parts("queued_turn_start", ev.clone()), false);
            }
        }
        self.detect_config_drift();
        if opts.origin.starts_run() && self.config_dirty.load(Ordering::SeqCst) {
            self.refresh_agent_from_disk();
        }

        let runtime_model = opts.runtime_model.clone();
        // A panic below (provider parser, tool, hook) must still reach the
        // error path and the `finally` block, or the session stays "working"
        // with no `done` event until the server restarts.
        let execute = std::panic::AssertUnwindSafe(self.execute_turn(&opts)).catch_unwind();
        let outcome = tokio::select! {
            r = execute => r.unwrap_or_else(|payload| {
                let msg = appv3_core::panic_message(payload.as_ref());
                tracing::error!("agent_turn_panicked name={} session_id={} panic={}", self.name(), sid, msg);
                Err(AgentError::Other(format!("Internal error: {msg}")))
            }),
            // Dropping `execute` drops its tool calls (a shell's process
            // group is killed, an MCP call is cancelled); the `finally` below
            // still ends the turn. The saved reply is marked, and its calls
            // get their results now, not when the next turn starts; after a
            // shutdown the next start writes them, naming the restart.
            _ = self.force_stop_due() => {
                tracing::warn!("agent_turn_force_stopped name={} session_id={}", self.name(), sid);
                if !sid.is_empty() {
                    if let Err(e) = db::mark_turn_assistant_interrupted(&self.pool, &sid).await {
                        tracing::warn!("mark_interrupted_failed session_id={} error={}", sid, e);
                    }
                    if !self.stopped_for_shutdown() {
                        if let Err(e) = crate::history::heal_orphaned_tool_calls(&self.pool, &sid).await {
                            tracing::warn!("force_stop_heal_failed session_id={} error={}", sid, e);
                        }
                    }
                }
                Err(AgentError::Cancelled)
            }
        };
        let plan_notified = matches!(outcome, Ok(true));
        if let Err(e) = outcome {
            if !matches!(e, AgentError::Cancelled) {
                if e.is_logged_as_warning() {
                    tracing::warn!("agent_session_error name={} error={}", self.name(), e);
                } else {
                    tracing::error!("agent_session_error name={} error={}", self.name(), e);
                }
                if let AgentError::Auth { provider: Some(p), .. } = &e {
                    forget_provider_credentials(Some(p));
                }
                if let AgentError::Request { status, message, .. } = &e {
                    if *status == Some(404) || appv3_providers::rejection::blames_the_model(Some(message.as_str())) {
                        let m = runtime_model.clone().or_else(|| self.agent().model_id.clone());
                        forget_retired_model(m.as_deref());
                    }
                }
                self.transition(Transition::FailTurn);
                let info = format_agent_error(&e, Some(&self.name()));
                *self.last_error_info.lock().unwrap() = Some(info.clone());
                let mut data = Map::new();
                for k in ["message", "title", "code", "category"] {
                    data.insert(k.into(), info[k].clone());
                }
                for k in ["details", "resets_at"] {
                    if let Some(v) = info.get(k) {
                        data.insert(k.into(), v.clone());
                    }
                }
                let mut with_meta = data.clone();
                with_meta.insert("metadata".into(), Value::Object(data.clone()));
                self.emit_status(Some(with_meta));
                self.emit("error", None, Some(data));
            }
        }

        // ── finally ──
        let mut activated = false;
        let status = self.status();
        // Held to the end, so an answer arriving now either finds this turn
        // still running (and is read below) or finds it paused (and resumes it).
        let _gate = self.question_gate.lock().await;
        let suspension = self.turn_suspension.lock().unwrap().clone();
        let mut qs: Option<String> = match suspension {
            Suspension::Question(q) => Some(q),
            Suspension::None => None,
        };
        // The question opened before the reply's other tool calls finished,
        // so it may be closed already: answered (the turn continues with the
        // answer) or superseded or dismissed (the turn ends without pausing).
        let mut answered_question = None;
        if let Some(qid) = qs.clone() {
            if let Ok(Some(row)) = db::get_question(&self.pool, &qid).await {
                let state = QuestionState::of(&row);
                if !state.is_pending() {
                    tracing::info!("question_closed_before_pause session_id={} question_id={} status={}", sid, qid, state.status());
                    qs = None;
                    self.turn_suspension.lock().unwrap().clear_question();
                    if matches!(state, QuestionState::Answered { .. }) {
                        answered_question = Some(row.id);
                    }
                }
            }
        }
        // Read once, before the ending is decided: goal accounting, the
        // senders' replies and the notification all say the same of this
        // turn. A Stop that lands after this is still honoured: the machine
        // refuses the claim that would hand the session on.
        let mut stopped = self.is_cancelled();
        let mut exit = TurnExit::decide(status == SessionStatus::Error, stopped, qs);
        // Pause now, in one step with the check: a Stop that landed since
        // the read above makes the session refuse it, and the turn ends
        // stopped instead (the Stop leaves the question to whoever stopped it).
        if let TurnExit::Question(q) = &exit {
            if !self.try_transition(Transition::WaitForQuestion(q.clone())) {
                tracing::info!("question_pause_refused session_id={} question_id={} state={}", sid, q, self.state());
                exit = TurnExit::Ready;
                stopped = self.is_cancelled();
            }
        }
        // A turn that continues with an early answer is accounted like one
        // that paused and resumed.
        let continues = matches!(exit, TurnExit::Ready) && answered_question.is_some() && !stopped;
        let suspended = exit.is_suspended() || continues;
        let sid = self.session_id();
        let errored = matches!(&exit, TurnExit::Failed);
        let outcome = match (errored, stopped) {
            (true, _) => TurnOutcome::Failed,
            (false, true) => TurnOutcome::Stopped,
            (false, false) => TurnOutcome::Completed,
        };
        // Don't replace this turn's Plan ready action with Done. Later
        // turns still notify, even while the plan is in review.
        let notify = work.should_notify() && !plan_notified;
        let mut completed = false;
        // Account a goal turn and queue the goal's next one before queued
        // messages start, so the continuation runs as the next turn.
        let goal_turn = self.goal_turn.lock().unwrap().take();
        let goal_id = goal_turn.as_ref().map(|t| t.goal_id.clone());
        if self.parent_session_id.is_none() && work.is_conversation() && !sid.is_empty() {
            use crate::goal::TurnEnd;
            let how = if errored {
                TurnEnd::Failed(self.last_error())
            } else if suspended {
                TurnEnd::Suspended
            } else if stopped {
                TurnEnd::Stopped
            } else {
                TurnEnd::Completed
            };
            self.goal_turn_ended(&sid, goal_turn, how).await;
        }
        match &exit {
            TurnExit::Question(q) => {
                self.record_end(tracks_in_flight, &marked_sid, outcome).await;
                let row = db::get_question(&self.pool, q).await.ok().flatten();
                // A plain question expires when nobody answers in time.
                if let Some(row) = &row {
                    self.arm_question_expiry(row);
                }
                let mut e = Map::new();
                e.insert("question_id".into(), json!(q));
                self.emit_status(Some(e));
            }
            TurnExit::Ready => {
                // A Stop landing meanwhile refuses the claim: the turn ends.
                if continues && self.try_transition(Transition::Claim) {
                    // The answer's own resume call may still be on its way.
                    if let Some(id) = answered_question.take() {
                        self.question_track.lock().unwrap().continued(&id);
                    }
                    self.spawn_turn(TurnOptions::of(TurnOrigin::QuestionResume));
                    activated = true;
                } else if exit.may_activate_queue(stopped, !sid.is_empty()) {
                    self.answer_before_queued(&sid).await;
                    activated = self.activate_queued_user_messages(&sid).await;
                }
                if !activated {
                    self.record_end(tracks_in_flight, &marked_sid, outcome).await;
                    self.transition(Transition::Finish);
                    self.emit_status(None);
                    self.close_turn(&sid, outcome, notify, opts.origin.is_idle_compaction(), goal_id.as_deref(), &opts.run_id).await;
                    completed = true;
                }
            }
            TurnExit::Failed => {
                self.record_end(tracks_in_flight, &marked_sid, outcome).await;
                self.close_turn(&sid, outcome, notify, opts.origin.is_idle_compaction(), goal_id.as_deref(), &opts.run_id).await;
            }
        }
        if !activated {
            // A turn the server's own shutdown stopped stays marked, so the
            // next start continues it; every other end clears the mark
            // (before the turn reads as over, so a new turn's mark survives).
            let stopped_by_shutdown = self.stopped_for_shutdown();
            if tracks_in_flight && !stopped_by_shutdown {
                if let Err(e) = restart_resume::transition(&self.pool, &marked_sid, InflightEvent::Clear).await {
                    tracing::warn!("turn_in_flight_clear_failed session_id={} error={}", marked_sid, e);
                }
            }
            // Read as idle only under the senders' lock, after a second look
            // at the queue. A sender that saw this turn running queued its row
            // for it, but the look above may have come first; without this the
            // row waits for the next message (a member's report delivered as
            // its lead's turn closed sat queued for good).
            let _senders = self.user_message_lock.lock().await;
            let mut may_continue = exit.may_activate_queue(self.is_cancelled(), !sid.is_empty());
            // A failed turn leaves what the user queued for their next message.
            // A report nobody sends again (a command ended, an agent answered)
            // starts a turn, as it does when it comes just after the failure.
            if errored && !self.is_cancelled() && !sid.is_empty() {
                may_continue = db::has_queued_agent_report(&self.pool, &sid).await.unwrap_or(false);
            }
            if may_continue && self.activate_queued_user_messages(&sid).await {
                // The late row's turn is now the active one.
                completed = false;
            } else {
                self.transition(Transition::ReleaseTurn);
            }
        }
        // Members too: a lead's follow-up then starts from a short context.
        if completed && !opts.origin.is_compaction() && !sid.is_empty() && !self.is_cancelled() {
            self.arm_idle_compaction();
        }
        self.detect_config_drift();
    }

    /// The turn's in-flight mark says how it ended, before the slow part of
    /// closing it (links, notifications) and the clearing of the mark: a
    /// server that goes down in between leaves a turn that restart reads as
    /// over. A turn the server's own shutdown stopped stays running, so the
    /// next start continues it.
    async fn record_end(&self, tracks_in_flight: bool, marked_sid: &str, outcome: TurnOutcome) {
        if !tracks_in_flight || self.stopped_for_shutdown() {
            return;
        }
        if let Err(e) = restart_resume::transition(&self.pool, marked_sid, InflightEvent::End(outcome)).await {
            tracing::warn!("turn_in_flight_end_failed session_id={} error={}", marked_sid, e);
        }
    }

    /// Returns whether this turn sent a Plan ready notification.
    async fn execute_turn(&self, opts: &TurnOptions) -> Result<bool, AgentError> {
        let sid = self.session_id();
        let workspace = self.workspace();
        let dberr = |e: anyhow::Error| AgentError::Other(e.to_string());
        // The agent as this session's profile copy holds it.
        let profile = crate::session_profile::ensure(&self.pool, &sid, &workspace).await.map_err(dberr)?;
        let held = Held::of(&profile);
        let agent_mode = settings().workspace_mode(if workspace.is_empty() { None } else { Some(Path::new(&workspace)) });

        let mut runtime_model = opts.runtime_model.clone().filter(|m| !m.is_empty());
        let mut runtime_thinking = opts.runtime_thinking_level.clone().filter(|m| !m.is_empty());
        let mut credential = None;
        db::cleanup_reverted_tail(&self.pool, &sid).await.map_err(dberr)?;
        // A turn no user message started (a delegated task, a scheduled
        // run, a restart) is told its workspace here.
        crate::workspace_note::transition(&self.pool, &sid, crate::workspace_note::AnnounceEvent::sync(&workspace)).await.map_err(dberr)?;
        let commit_co_author = ensure_notes(&self.pool, &sid, &workspace, &held).await.map_err(dberr)?;
        let mut agent = crate::session_profile::apply(&self.agent(), &profile, &held);
        agent.commit_co_author = commit_co_author;
        let agent = Arc::new(agent);
        let name = agent.name.clone();
        crate::session_frozen::load(&self.pool, &sid).await.map_err(dberr)?;
        if let Some(row) = db::get_session(&self.pool, &sid).await.map_err(dberr)? {
            if runtime_model.is_none() {
                runtime_model = row.model.clone().filter(|m| !m.is_empty());
            }
            if runtime_thinking.is_none() {
                runtime_thinking = row.thinking_level.clone();
            }
            // No model picked for the session: it runs on its profile's,
            // as copied when it started, not on today's default.
            if runtime_model.is_none() && profile.model.is_some() {
                runtime_model = profile.model.clone();
                runtime_thinking = runtime_thinking.or_else(|| profile.thinking_level.clone());
            }
            self.release_stale_pin(&sid, &row).await;
            credential = self.pinned_credential(&row).await;
        }
        if self.parent_session_id.is_none() {
            let plan_dir = appv3_tools::paths::session_artifacts_dir(Some(&sid));
            if let Err(e) = crate::plan::announce_user_edits(&self.pool, &sid, &plan_dir).await {
                tracing::warn!("plan_edit_note_failed session_id={} error={}", sid, e);
            }
        }
        let history = crate::history::get_messages_for_llm(&self.pool, &sid).await.map_err(dberr)?;

        let root = crate::delegation::root_session(&self.pool, &sid).await;
        let RuntimeProvider { effective_model, runtime: runtime_provider, thinking_level } =
            self.resolve_runtime_provider(&agent, &root, runtime_model.as_deref(), runtime_thinking.as_deref(), credential.as_deref()).map_err(provider_error_to_agent)?;
        let provider_for_hooks = runtime_provider.clone().unwrap_or_else(|| agent.provider.clone());
        let is_lead = self.parent_session_id.is_none();
        // A lead turn while a goal is active works on it.
        let goal = if opts.work().is_conversation() { self.goal_for_turn(&sid).await } else { None };

        let ws_path = session_workspace_dir(&sid, Some(&workspace));
        let paths = Arc::new(WorkspacePaths::new(&ws_path, Some(sid.clone())).workspace_only(appv3_core::runtime_settings::permissions::workspace_only()));
        let memory = crate::memory_note::stats_in(history.iter().map(|m| m.meta().extra.as_ref())).unwrap_or_default();
        let mut otel_hook = crate::hooks::otel::OtelHook::new(&name, effective_model.as_deref()).with_run_attrs(crate::hooks::otel::memory_run_attrs(&memory));
        if let Some(g) = &goal {
            otel_hook = otel_hook.with_run_attrs(crate::goal::run_span_attrs(g));
        }
        let mut hooks: Vec<HookRef> = vec![
            Arc::new(StreamPublisherHook::new(&sid, &name, true)),
            Arc::new(crate::session_frozen::PersistHook { pool: self.pool.clone(), done: Default::default() }),
            Arc::new(otel_hook),
            Arc::new(crate::hooks::lsp::LspHook { enabled: agent_mode == "coding" && appv3_tools::lsp::enabled(), paths: paths.clone() }),
            Arc::new(SystemPromptHook),
        ];
        // Every session reads a steered message before its next step: the
        // user's, or its sender's follow-up to a delegated session.
        let me = self.me.clone();
        let (agent_for_switch, root_for_switch) = (agent.clone(), root.clone());
        let resolve: crate::hooks::basic::ResolveModel = Arc::new(move |model, thinking, credential| {
            let me = me.upgrade().ok_or_else(|| "session gone".to_string())?;
            let rp = me.resolve_runtime_provider(&agent_for_switch, &root_for_switch, model, thinking, credential).map_err(|e| e.to_string())?;
            Ok(crate::hooks::ModelSwitch { provider: rp.provider(&agent_for_switch), model_id: rp.effective_model, thinking_level: rp.thinking_level })
        });
        hooks.push(Arc::new(QueuedInjectionHook {
            session_id: sid.clone(),
            lead_session_id: self.parent_session_id.clone(),
            agent_name: name.clone(),
            pool: self.pool.clone(),
            support_interrupt: provider_for_hooks.support_interrupt(),
            switch: Some(crate::hooks::basic::SteerSwitch {
                resolve,
                current: std::sync::Mutex::new(crate::hooks::basic::RunChoice {
                    model: runtime_model.clone().filter(|m| !m.is_empty()),
                    thinking_level: runtime_thinking.clone().filter(|t| !t.is_empty()),
                    credential: credential.clone(),
                }),
            }),
        }));
        if let Some(t) = build_title_generation_hook(provider_for_hooks.clone(), self.pool.clone(), credential.as_deref()) {
            hooks.push(Arc::new(t));
        }
        if !is_lead {
            hooks.push(Arc::new(crate::delegation::stall::StallHook::new(&sid, self.pool.clone())));
        }
        // The project's `AGENTS.md` is a note in the conversation
        // (`crate::workspace_note`), so this prompt is the same in every
        // workspace and a copy's is its sender's.
        hooks.push(Arc::new(WorkspaceInstructionsHook::new(Some(&workspace))));
        if let Some(g) = &goal {
            let counters = Arc::new(crate::goal::TurnCounters::default());
            hooks.push(Arc::new(crate::goal::GoalTurnHook { counters: counters.clone() }));
            *self.goal_turn.lock().unwrap() = Some(crate::goal::GoalTurn { goal_id: g.id.clone(), started: std::time::Instant::now(), counters });
        }
        hooks.extend(self.test_hooks.lock().unwrap().iter().cloned());
        let checkpointer = Checkpointer::new(self.pool.clone(), Some(sid.clone()), Some(name.clone()))
            .stop_when_session_gone(self.cancel.clone())
            .stop_when_session_gone(self.hard_cancel.clone());
        checkpointer.mark_loaded(&history);
        hooks.push(Arc::new(ToolResultOffloadHook::default()));
        // Members compact too: a long-running worker otherwise grows until the
        // provider rejects its prompt. They keep their brief instead of a plan.
        if let Some(h) = build_summarization_hook(provider_for_hooks.clone(), agent_mode, effective_model.as_deref()) {
            let h = h.with_guard(self.compaction.clone());
            let h = if is_lead {
                let mut h = h.with_plan_dir(appv3_tools::paths::session_artifacts_dir(Some(&sid))).with_goals(self.pool.clone());
                if let Some(retitle) = build_summary_retitle(provider_for_hooks.clone(), self.pool.clone(), credential.as_deref()) {
                    h = h.with_on_summary(retitle);
                }
                h
            } else {
                h.keeping_brief()
            };
            hooks.push(Arc::new(h));
        }
        if is_lead {
            hooks.push(Arc::new(crate::side_question::RequestFrameHook::new(self.request_frame.clone())));
        }

        let mut injected = self.injected_tools(&sid, &name, &workspace, agent_mode);
        crate::session_profile::retain_injected(&held, &mut injected);

        let mut meta = Map::new();
        meta.insert("session_id".into(), json!(sid));
        // One prompt cache key per conversation tree, as codex-rs keys its
        // sub-agents: copies share their sender's prefix, and the cache is
        // content-addressed, so siblings read it without overwriting each
        // other. The session keeps its own id for everything else.
        if !is_lead {
            meta.insert("cache_root".into(), json!(root));
        }
        // Every session is told when its background commands end. A
        // delegated session's reply waits for the commands it waits for
        // (`workspace_messages::on_turn_closed`), so their result starts
        // the turn that answers.
        meta.insert(appv3_tools::jobs::REPORTS_META.into(), json!(true));
        // Where this turn's prompts begin, for `ask_human` (see [`agent_only_since`]).
        if let Some((_, seq)) = self.turn_floor.lock().unwrap().as_ref().filter(|(s, _)| *s == sid) {
            meta.insert(TURN_FLOOR_META.into(), json!(seq));
        }
        if let Some(t) = thinking_level.filter(|t| !t.is_empty()) {
            meta.insert("thinking_level".into(), json!(t));
        }
        if opts.origin.is_question_resume() {
            meta.insert("question_resume".into(), json!(true));
        }
        use crate::agent::Unattended;
        let unattended = if opts.origin.is_unattended() {
            Some(Unattended::Scheduled)
        } else if self.one_shot_run.load(std::sync::atomic::Ordering::Relaxed) || crate::agent::is_one_shot_run() {
            Some(Unattended::Run)
        } else if goal.is_some() && !appv3_core::runtime_settings::goal_settings().allow_questions {
            // Nobody watches a goal by default: questions and plan reviews refuse.
            Some(Unattended::Goal)
        } else if !is_lead {
            Some(Unattended::Delegate)
        } else {
            None
        };
        if let Some(u) = unattended {
            u.insert_into(&mut meta);
        }
        if !workspace.is_empty() {
            meta.insert("workspace".into(), json!(workspace));
        }
        let one_shot = if is_lead { self.one_shot_limits.lock().unwrap().clone() } else { None };
        let result = agent
            .run(
                history,
                RunOptions {
                    session_id: Some(sid.clone()),
                    run_id: Some(opts.run_id.clone()),
                    mode: if opts.origin.is_compaction() { RunMode::Compaction } else { RunMode::Conversation },
                    metadata: meta,
                    hooks,
                    injected_tools: injected,
                    interrupt: Some(self.cancel.clone()),
                    hard_cancel: Some(self.hard_cancel.clone()),
                    checkpointer: Some(&checkpointer),
                    provider: runtime_provider,
                    model_id: effective_model.clone(),
                    paths,
                    workspace: if workspace.is_empty() { None } else { Some(workspace.clone()) },
                    // Only the lead's session holds them: delegates never do.
                    one_shot,
                },
            )
            .await;
        let cancelled_hard = matches!(result, Err(AgentError::Cancelled));
        let plan_notified = match result {
            Ok(out) => {
                self.turn_suspension.lock().unwrap().record(out.question);
                out.plan_notified
            }
            Err(AgentError::Cancelled) => false,
            Err(e) => return Err(e),
        };
        if self.is_cancelled() || cancelled_hard {
            if let Err(e) = db::mark_last_assistant_interrupted(&self.pool, &sid).await {
                tracing::warn!("mark_interrupted_failed session_id={} error={}", sid, e);
            }
        }
        Ok(plan_notified)
    }
    /// A turn that ends with messages queued goes straight on to them, with
    /// no close: the links it works for are moved here first, so this
    /// turn's answer reaches a sender whose follow-up waits in the queue
    /// (`AfterTurn::Queued`) instead of only the follow-up's.
    async fn answer_before_queued(&self, session_id: &str) {
        if !self.stopped_for_shutdown() && db::has_queued_user_messages(&self.pool, session_id).await.unwrap_or(false) {
            crate::workspace_messages::on_turn_closed(&self.pool, session_id, TurnOutcome::Completed, None).await;
        }
    }

    /// Move the links this session works for by the turn that ended. A turn
    /// the server's shutdown stopped moves nothing: the restart continues it
    /// (`restart_resume`), and its answer then goes out as usual.
    async fn close_links(&self, session_id: &str, outcome: TurnOutcome, last_error: Option<&str>) -> bool {
        if self.stopped_for_shutdown() {
            return false;
        }
        crate::workspace_messages::on_turn_closed(&self.pool, session_id, outcome, last_error).await
    }

    /// `idle_compaction` marks a background compaction turn on the event, so
    /// clients do not flag the session as having something new to read.
    /// `goal_id`: the turn worked on that goal, so its notification names
    /// what became of the goal.
    async fn close_turn(&self, session_id: &str, outcome: TurnOutcome, notify: bool, idle_compaction: bool, goal_id: Option<&str>, run_id: &str) {
        let status = outcome.close_status();
        // Claim this turn's plugin completion before the first await: a
        // stop that arrives later must not report it a second time.
        let pending = self.take_turn_completion(session_id, run_id);
        // Before `done`: a client that reloads on `done` reads the error from
        // the session, since the stream forgets the turn once it closes.
        let stopped_on = self.last_error().filter(|_| status == "error");
        if let Err(e) = db::set_session_last_error(&self.pool, session_id, stopped_on.as_deref()).await {
            tracing::warn!("set_last_error_failed session_id={} error={}", session_id, e);
        }
        // What the turn changed on disk, for its footer: saved on its last
        // reply before `done`, so a client that reloads on it reads the list.
        let mut done_meta = json!({"session_id": session_id});
        if self.parent_session_id.is_none() && !idle_compaction {
            let ws = session_workspace_dir(session_id, Some(&self.workspace()));
            if let Some(files) = crate::turn_files::record(&self.pool, session_id, &ws).await {
                done_meta["changed_files"] = files;
            }
        }
        // Which replies are this turn's: a reader of the history (`agentd
        // run`) can tell them from those of a turn it did not follow.
        let floor = self.turn_floor.lock().unwrap().as_ref().filter(|(s, _)| s == session_id).map(|(_, seq)| *seq);
        if let Some(seq) = floor {
            match db::turn_reply_span(&self.pool, session_id, seq).await {
                Ok(span) => done_meta["replies"] = json!(span.map(|(first, last)| json!({"first": first, "last": last}))),
                Err(e) => tracing::warn!("turn_replies_failed session_id={} error={}", session_id, e),
            }
        }
        store().push_event(session_id, &events::done(Some(done_meta)), true);
        store().mark_done(session_id);
        crate::session_activity::set_housekeeping(session_id, false);
        let floor = self.turn_floor.lock().unwrap().take();
        let answer_after = floor.as_ref().filter(|(s, _)| s == session_id).map(|(_, seq)| *seq);
        let quiet = self.parent_session_id.is_none() && self.turn_is_quiet(session_id, floor).await;
        match &self.parent_session_id {
            None => {
                // Requests from other workspaces get their answer first; a
                // final answer wakes the sender, whose turn notifies instead.
                let last_error = self.last_error();
                let replied = self.close_links(session_id, outcome, last_error.as_deref()).await;
                let label = if notify && !replied && !quiet { self.notification_status(session_id, status).await } else { None };
                // A goal's last turn says what became of the goal instead of "Done".
                let goal = match (label, goal_id) {
                    (Some("Done"), Some(id)) => self.goal_outcome(session_id, id).await,
                    _ => None,
                };
                if let Some(label) = goal.map(notification::goal_status).or(label) {
                    // A failed turn's last words are not its answer.
                    let answer_after = answer_after.filter(|_| status != "error");
                    let mut payload = self.completion_notification(session_id, label, answer_after).await;
                    payload["outcome"] = json!(notification::outcome(status == "error", goal));
                    if let Some(goal) = goal {
                        payload["goal"] = json!(goal);
                    }
                    broadcaster::publish("desktop_notification", payload);
                }
            }
            // A delegated session answers its sender through its link.
            Some(_) => {
                // An idle compaction is housekeeping, not an answer to report.
                if !idle_compaction {
                    let last_error = self.last_error();
                    self.close_links(session_id, outcome, last_error.as_deref()).await;
                }
            }
        }
        let mut payload = json!({"session_id": session_id, "status": status});
        if let Some(p) = &self.parent_session_id {
            payload["parent_session_id"] = json!(p);
        }
        if idle_compaction {
            payload["idle_compaction"] = json!(true);
        }
        if quiet {
            payload["quiet"] = json!(true);
        }
        // A turn can fail before any client has attached to its stream (e.g.
        // a missing provider key fails in milliseconds) and the error is not
        // persisted, so clients on the global stream get the text here.
        if status == "error" {
            if let Some(err) = self.last_error() {
                payload["error"] = json!(err);
            }
        }
        // `waiting`: the answer is in, but work the session started will run
        // it again; clients keep it running and draw no Done for this turn.
        // A stop the user asked for is announced by its interrupt instead.
        if !self.interrupt_announces_this_turn() {
            let payload = crate::session_activity::with_activity(&self.pool, session_id, payload).await;
            broadcaster::publish("session_turn_completed", payload);
        }
        if let Some(pending) = pending {
            let completed = match outcome {
                TurnOutcome::Completed => crate::plugins::TurnCompletedStatus::Completed,
                TurnOutcome::Failed => crate::plugins::TurnCompletedStatus::Error,
                TurnOutcome::Stopped => crate::plugins::TurnCompletedStatus::Stopped,
            };
            self.emit_turn_completed(pending, completed).await;
        }
    }

    /// Tell plugins that observe `turn.completed` about `pending`. Its
    /// answer is the newest assistant row after the turn's baseline: a
    /// member session has no `turn_floor`, so it needs its own. The caller
    /// has already claimed the pending completion, so one close (or the
    /// stop that stood in for it) reports a turn once.
    pub(crate) async fn emit_turn_completed(&self, pending: super::PendingTurn, status: crate::plugins::TurnCompletedStatus) {
        // A stopped or failed turn's partial text is not an answer.
        let response = match (status, pending.answer_after) {
            (crate::plugins::TurnCompletedStatus::Completed, Some(seq)) => db::turn_answer(&self.pool, &pending.session_id, seq)
                .await
                .unwrap_or_else(|e| {
                    tracing::warn!("turn_completed_answer_failed session_id={} error={}", pending.session_id, e);
                    None
                })
                .unwrap_or_default(),
            _ => String::new(),
        };
        let ws = self.workspace();
        crate::plugins::notify_turn_completed(&crate::plugins::TurnCompletedCtx {
            session_id: (!pending.session_id.is_empty()).then_some(pending.session_id.as_str()),
            run_id: &pending.run_id,
            workspace: (!ws.is_empty()).then_some(ws.as_str()),
            agent_name: &self.name(),
            status,
            response_text: &response,
        })
        .await;
    }

    /// A turn only agents worked in: every prompt that started or steered it
    /// came from another agent, in a session another workspace's send
    /// started or with a request from one. It does not notify and does not
    /// read as unread; once the user writes into a turn it notifies as usual.
    /// Its `ask_human` goes back to the sending agent instead (see
    /// [`agent_only_since`]).
    async fn turn_is_quiet(&self, session_id: &str, floor: Option<(String, i64)>) -> bool {
        let Some((_, seq)) = floor.filter(|(s, _)| s == session_id) else { return false };
        agent_only_since(&self.pool, session_id, seq).await
    }

    /// The notification status for a lead turn that just ended, or `None`
    /// when it should not notify: the user stopped it, or subagents are still
    /// working and their reports will run the lead again (that last turn
    /// notifies instead). A failed turn notifies: the user may be away.
    async fn notification_status(&self, session_id: &str, status: &str) -> Option<&'static str> {
        if self.is_cancelled() {
            return None;
        }
        match status {
            "completed" if crate::delegation::has_pending_work(&self.pool, session_id).await => None,
            "completed" => Some("Done"),
            "error" => Some("Failed"),
            _ => None,
        }
    }

    /// What became of goal `goal_id` after its last turn (see [`notification::goal_outcome`]).
    async fn goal_outcome(&self, session_id: &str, goal_id: &str) -> Option<&'static str> {
        match db::get_session_goal(&self.pool, session_id, goal_id).await {
            Ok(Some(g)) => notification::goal_outcome(&g.status, g.pause_reason.as_deref()),
            Ok(None) => None,
            Err(e) => {
                tracing::warn!("goal_notification_lookup_failed session_id={} error={}", session_id, e);
                None
            }
        }
    }

    /// `kind` stays `assistant_done` for a failed turn so clients that only
    /// know the original kinds still show it; the caller adds `outcome`,
    /// which says how the turn ended.
    ///
    /// The body is the headline of the turn's answer (the newest assistant
    /// row after `answer_after`), which the phone push forwards as is; the
    /// session title when there is none.
    async fn completion_notification(&self, session_id: &str, status: &str, answer_after: Option<i64>) -> Value {
        let (title, workspace) = match db::get_session(&self.pool, session_id).await {
            Ok(Some(r)) => (r.title, Some(r.workspace)),
            Ok(None) => (None, None),
            Err(e) => {
                tracing::warn!("completion_notification_metadata_failed session_id={} error={}", session_id, e);
                (None, None)
            }
        };
        let answer = match answer_after {
            Some(seq) => db::turn_answer(&self.pool, session_id, seq).await.unwrap_or_else(|e| {
                tracing::warn!("completion_notification_answer_failed session_id={} error={}", session_id, e);
                None
            }),
            None => None,
        };
        let body = answer
            .as_deref()
            .and_then(notification::headline)
            .or_else(|| title.as_deref().and_then(notification::body))
            .unwrap_or_else(|| format!("Session {}", crate::util::head_chars(session_id, 8)));
        json!({
            "type": "desktop_notification",
            "notification_id": uuid::Uuid::new_v4().to_string(),
            "kind": "assistant_done",
            "session_id": session_id,
            "title": notification::title(status, workspace.as_deref()),
            "body": body,
        })
    }
}
