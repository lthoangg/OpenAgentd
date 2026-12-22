//! Single-agent session runtime — port of `app/agent/session.py`.

mod control;
mod idle;
mod key;
mod origin;
pub(crate) mod provider;
mod questions;
mod turn;

use questions::Suspension;

use self::control::{Control, ControlState, SessionStatus, Stop, Transition};
pub use self::origin::{TurnOptions, TurnOrigin};
use crate::agent::Agent;
use crate::events::{self, Envelope};
use crate::hooks::HookRef;
use crate::idle_compaction::IDLE_COMPACTION_DELAY;
use crate::loader::{self, ProviderFactory};
use crate::stream_store::store;
use crate::util::Event;
use appv3_core::machine::{self, Machine};
use appv3_core::settings::settings;
use appv3_db::{self as db, DbPool, NewMessage};
use appv3_providers::LlmProvider;
use appv3_tools::ToolRef;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock, Weak};
use std::time::Duration;

#[derive(Debug, thiserror::Error)]
pub enum SessionError {
    #[error("Session {0} is awaiting answer to pending question.")]
    QuestionPending(String),
    #[error("{message}")]
    Precondition { message: String, status: u16 },
    #[error("{0}")]
    Other(#[from] anyhow::Error),
}

impl SessionError {
    fn precondition(m: impl Into<String>) -> Self {
        SessionError::Precondition { message: m.into(), status: 409 }
    }
}

/// `session_workspace_dir(sid, workspace)`.
pub fn session_workspace_dir(session_id: &str, workspace: Option<&str>) -> PathBuf {
    match workspace.filter(|w| !w.is_empty()) {
        Some(w) => appv3_tools::paths::resolve(Path::new(w)),
        None => settings().session_workspace_dir(session_id),
    }
}

/// `session_uploads_dir(sid, workspace)`.
pub fn session_uploads_dir(session_id: &str, workspace: Option<&str>) -> PathBuf {
    session_workspace_dir(session_id, workspace).join("uploads")
}

/// `handle_user_message` arguments.
#[derive(Default, Clone)]
pub struct UserMessage {
    pub content: String,
    pub session_id: String,
    pub attachment_metas: Option<Vec<Value>>,
    pub mention_context_blocks: Option<Vec<String>>,
    pub workspace: Option<String>,
    pub model: Option<String>,
    pub model_provided: bool,
    pub thinking_level: Option<String>,
    pub thinking_level_provided: bool,
    pub mentions: Option<Vec<String>>,
    /// `user` | `scheduler` | `agent` | `workspace` (another workspace's agent)
    pub origin: String,
    /// Extra keys stored on the message row (e.g. `sent_from`).
    pub extra: Option<Map<String, Value>>,
    /// The skill the message runs (`/name args`), saved after it for the model.
    pub skill: Option<crate::skills::invocation::SkillInvocation>,
}

/// The provider a turn of this session calls (see
/// [`AgentSession::resolve_runtime_provider`]).
pub struct RuntimeProvider {
    /// The session's model, else the agent's.
    pub effective_model: Option<String>,
    /// Built for the session's model/thinking override; `None` uses the
    /// agent's own provider.
    pub runtime: Option<Arc<dyn LlmProvider>>,
    pub thinking_level: Option<String>,
}

impl RuntimeProvider {
    pub fn provider(&self, agent: &Agent) -> Arc<dyn LlmProvider> {
        self.runtime.clone().unwrap_or_else(|| agent.provider.clone())
    }
}

pub struct AgentSession {
    agent: RwLock<Arc<Agent>>,
    /// Which chat this is; set once (see [`key::SessionKey`]).
    session_id: Mutex<key::SessionKey>,
    workspace: Mutex<String>,
    pub pool: DbPool,
    pub provider_factory: ProviderFactory,
    pub parent_session_id: Option<String>,
    control: Mutex<ControlState>,
    /// Signals the running turn waits on, projected from the machine's Stop
    /// ([`Self::signal_stop`]).
    cancel: Event,
    hard_cancel: Event,
    pub user_message_lock: tokio::sync::Mutex<()>,
    command_lock: tokio::sync::Mutex<()>,
    /// When a turn last started or ended; the manager counts idle time
    /// from here as well as from the last lookup.
    last_turn_activity: Mutex<std::time::Instant>,
    /// The running turn's task, kept only so Stop can abort one stuck past
    /// its grace period. Whether a turn is alive is `control`'s ownership,
    /// never this handle.
    turn_task: Mutex<Option<tokio::task::JoinHandle<()>>>,
    turn_generation: tokio::sync::watch::Sender<u64>,
    config_dirty: AtomicBool,
    /// The last message came from a one-shot `agentd run`: the turns it
    /// leads to (a background command's report) are unattended too. The
    /// next message clears or sets it.
    one_shot_run: AtomicBool,
    /// `agentd run`'s time limit and final check, set on the lead's session.
    one_shot_limits: Mutex<Option<Arc<crate::agent::limits::OneShotLimits>>>,
    /// What the running turn will pause on when it ends, from its run
    /// metadata.
    /// Cleared when a turn starts; moved into the status when it pauses.
    turn_suspension: Mutex<Suspension>,
    /// Held while a turn that asked a question decides how it ends, and
    /// while an answer decides whether to start the resumed turn: a question
    /// opens before the reply's other tool calls finish, so its answer can
    /// arrive while that turn still runs.
    question_gate: tokio::sync::Mutex<()>,
    /// The question (on-disk id) whose answer the turn that asked it already
    /// continued with; that answer's own resume call must start nothing
    /// (see [`crate::question::QuestionState`]).
    question_track: Mutex<crate::question::Tracked>,
    /// The last failed turn's `format_agent_error` (message, title, code,
    /// category), which a member's failure report hands to its lead. The
    /// error's text is derived from it ([`AgentSession::last_error`]), so the
    /// two cannot disagree.
    last_error_info: Mutex<Option<Value>>,
    /// The session and the `seq` of its newest assistant row when the turn
    /// now running began: prompts after it started or steered this turn (see
    /// [`AgentSession::turn_is_quiet`]). Kept across queued activations and
    /// question resumes, replaced when a new run starts, cleared when the
    /// turn closes.
    turn_floor: Mutex<Option<(String, i64)>>,
    /// Pending idle-compaction timer; any new turn aborts it.
    idle_timer: Mutex<Option<tokio::task::JoinHandle<()>>>,
    idle_compaction_delay: Mutex<Duration>,
    /// Pending expiry of the question the session waits on
    /// ([`crate::question_expiry`]); a new one replaces it.
    question_timer: Mutex<Option<(String, tokio::task::JoinHandle<()>)>>,
    question_reply_window: Mutex<Duration>,
    /// How long a stopped turn may wind down before it is force-ended.
    stop_grace: Mutex<Duration>,
    /// How long an interrupt waits for the stopped turn to end
    /// ([`crate::service::STOP_SETTLE_TIMEOUT`]).
    stop_settle: Mutex<Duration>,
    /// The turn (by generation) whose end an interrupt announces: its close
    /// sends no `session_turn_completed` of its own.
    stop_announcer: Mutex<Option<u64>>,
    /// Held while a summary runs; a Stop lets it finish (see [`Self::force_stop_due`]).
    pub(crate) compaction: Arc<crate::hooks::summarization::CompactionGuard>,
    /// Extra hooks for every turn (tests only).
    test_hooks: Mutex<Vec<HookRef>>,
    /// System prompt and tools of the lead's last model call, which `/btw`
    /// side questions reuse so they hit the same prompt cache.
    request_frame: crate::side_question::FrameSlot,
    /// The goal turn running now, if any (see [`crate::goal`]).
    goal_turn: Mutex<Option<crate::goal::GoalTurn>>,
    /// The turn whose `turn.completed` hook has not fired yet. The close
    /// and the stop that may stand in for it take it, so exactly one of
    /// them tells the plugins.
    pending_turn: Mutex<Option<PendingTurn>>,
    /// Held across each read-modify-write of the session's goal row: a
    /// turn's accounting, Stop, the API and `update_goal` all write it.
    /// It also guards the goal state that is not stored.
    goal_lock: tokio::sync::Mutex<crate::goal::GoalLocal>,
    me: Weak<AgentSession>,
}

/// A turn's plugin completion, waiting for the close (or the stop that
/// stands in for it) to take it.
#[derive(Debug, Clone)]
pub(crate) struct PendingTurn {
    pub(crate) session_id: String,
    pub(crate) run_id: String,
    /// The newest assistant row before this turn; its answer is the newest
    /// one after it.
    pub(crate) answer_after: Option<i64>,
}

/// Turn metadata key: the `seq` of the newest assistant row when the turn
/// began (a lead's turn only), for [`agent_only_turn`].
pub(crate) const TURN_FLOOR_META: &str = "turn_floor_seq";

/// Whether only agents worked in the running turn so far (see
/// [`agent_only_since`]). `false` outside a lead's turn, which has no floor.
pub(crate) async fn agent_only_turn(pool: &DbPool, session_id: &str, meta: &crate::hooks::SharedMeta) -> bool {
    let floor = meta.lock().unwrap().get(TURN_FLOOR_META).and_then(serde_json::Value::as_i64);
    match floor {
        Some(seq) => agent_only_since(pool, session_id, seq).await,
        None => false,
    }
}

/// Whether only agents worked in the turn whose prompts come after
/// `after_seq`: nothing the user typed, in a session another workspace's
/// send started or with a request from one. Such a turn does not notify
/// (see `close_turn`), and `ask_human` sends its question back to the agent
/// that sent the request instead of to the user, who is not following it.
pub async fn agent_only_since(pool: &DbPool, session_id: &str, after_seq: i64) -> bool {
    let authors = match db::turn_prompt_authors(pool, session_id, after_seq).await {
        Ok(a) => a,
        Err(e) => {
            tracing::warn!("turn_prompt_authors_failed session_id={} error={}", session_id, e);
            return false;
        }
    };
    if authors.user {
        return false;
    }
    authors.workspace_agent || db::get_session(pool, session_id).await.ok().flatten().is_some_and(|s| s.sent_from_session_id.is_some())
}

/// A stopped turn that has not ended this long after Stop is force-ended:
/// its remaining work (a hook or checkpoint that never returns) is dropped
/// so the session cannot stay busy forever.
const STOP_GRACE: Duration = Duration::from_secs(10);

/// How long a Stop waits for a running summary before the grace period
/// starts anyway: a summary that never answers must not keep the session
/// busy forever.
pub const COMPACTION_STOP_CAP: Duration = Duration::from_secs(300);

impl AgentSession {
    pub fn new(
        agent: Agent,
        session_id: Option<String>,
        workspace: Option<String>,
        pool: DbPool,
        provider_factory: ProviderFactory,
        parent_session_id: Option<String>,
    ) -> Arc<Self> {
        Arc::new_cyclic(|me| Self {
            agent: RwLock::new(Arc::new(agent)),
            session_id: Mutex::new(key::SessionKey::new(session_id)),
            workspace: Mutex::new(workspace.unwrap_or_default()),
            pool,
            provider_factory,
            parent_session_id,
            control: Mutex::new(ControlState::default()),
            cancel: Event::new(),
            hard_cancel: Event::new(),
            user_message_lock: tokio::sync::Mutex::new(()),
            command_lock: tokio::sync::Mutex::new(()),
            last_turn_activity: Mutex::new(std::time::Instant::now()),
            turn_task: Mutex::new(None),
            turn_generation: tokio::sync::watch::channel(0).0,
            config_dirty: AtomicBool::new(false),
            one_shot_run: AtomicBool::new(false),
            one_shot_limits: Mutex::new(None),
            turn_suspension: Mutex::new(Suspension::None),
            question_gate: tokio::sync::Mutex::new(()),
            question_track: Mutex::new(Default::default()),
            last_error_info: Mutex::new(None),
            turn_floor: Mutex::new(None),
            idle_timer: Mutex::new(None),
            idle_compaction_delay: Mutex::new(IDLE_COMPACTION_DELAY),
            question_timer: Mutex::new(None),
            question_reply_window: Mutex::new(crate::question_expiry::reply_window()),
            stop_grace: Mutex::new(STOP_GRACE),
            stop_settle: Mutex::new(crate::service::STOP_SETTLE_TIMEOUT),
            stop_announcer: Mutex::new(None),
            compaction: Arc::default(),
            test_hooks: Mutex::new(vec![]),
            request_frame: Default::default(),
            goal_turn: Mutex::new(None),
            pending_turn: Mutex::new(None),
            goal_lock: tokio::sync::Mutex::new(Default::default()),
            me: me.clone(),
        })
    }

    // ── accessors ──
    pub fn agent(&self) -> Arc<Agent> {
        self.agent.read().unwrap().clone()
    }

    /// Tools a turn of this session gets beside the agent's own.
    ///
    /// The same on every turn, whoever started it: tool definitions sit in
    /// the cached prompt prefix, so changing them between a scheduled turn
    /// and a user's turn would re-send the whole context at full price. A
    /// scheduled turn instead refuses the tools that wait on a person when
    /// they are called.
    pub(crate) fn injected_tools(&self, sid: &str, name: &str, workspace: &str, agent_mode: &str) -> Vec<ToolRef> {
        crate::tool_registry::session_tools(&crate::tool_registry::SessionCtx {
            sid,
            agent_name: name,
            workspace,
            agent_mode,
            pool: &self.pool,
            provider_factory: &self.provider_factory,
            session: &self.me,
        })
    }

    pub(crate) fn request_frame(&self) -> &crate::side_question::FrameSlot {
        &self.request_frame
    }

    pub(crate) fn goal_lock(&self) -> &tokio::sync::Mutex<crate::goal::GoalLocal> {
        &self.goal_lock
    }

    /// Gives this session's turns `agentd run`'s time limit and final check.
    pub fn set_one_shot_limits(&self, limits: Option<Arc<crate::agent::limits::OneShotLimits>>) {
        *self.one_shot_limits.lock().unwrap() = limits;
    }

    pub fn name(&self) -> String {
        self.agent().name.clone()
    }
    pub fn model_id(&self) -> String {
        self.agent().model_id.clone().unwrap_or_default()
    }
    pub fn session_id(&self) -> String {
        self.session_id.lock().unwrap().id().to_string()
    }
    pub fn workspace(&self) -> String {
        self.workspace.lock().unwrap().clone()
    }
    pub fn state(&self) -> String {
        self.status().as_str().to_string()
    }

    /// The running turn's plugin completion, while it is still owed.
    pub(crate) fn pending_turn_run_id(&self, session_id: &str) -> Option<String> {
        self.pending_turn.lock().unwrap().as_ref().filter(|p| p.session_id == session_id).map(|p| p.run_id.clone())
    }

    /// Take the completion of `(session_id, run_id)`: the close and the
    /// stop race for it, and only one wins.
    pub(crate) fn take_turn_completion(&self, session_id: &str, run_id: &str) -> Option<PendingTurn> {
        self.pending_turn.lock().unwrap().take_if(|p| p.session_id == session_id && p.run_id == run_id)
    }

    fn status(&self) -> SessionStatus {
        self.control.lock().unwrap().status().clone()
    }

    fn owns_turn(&self) -> bool {
        self.control.lock().unwrap().owns_turn()
    }

    /// Make `event`, which must be legal ([`machine::apply`]: an illegal one
    /// is logged, panics in debug builds, and changes nothing).
    fn transition(&self, event: Transition) {
        self.move_by(event, true);
    }

    /// Claim the session for queued messages (`Claim`): `None` when refused,
    /// else whether the caller's turn owned it already (read in the same
    /// step, so a claim made here is told from one handed on).
    fn try_claim(&self) -> Option<bool> {
        self.move_by(Transition::Claim, false).map(|from| from.contains("+owned"))
    }

    /// Make `event` when the table allows it now; `false`, and nothing
    /// changes, when it does not (a refusal that is an ordinary answer).
    fn try_transition(&self, event: Transition) -> bool {
        self.move_by(event, false).is_some()
    }

    /// The kind of state the move left, when it moved.
    fn move_by(&self, event: Transition, must: bool) -> Option<&'static str> {
        let (from, to, owns_turn, moved) = {
            let mut control = self.control.lock().unwrap();
            let from = Control::state_kind(&control);
            let moved = if must {
                machine::apply::<Control>(&mut control, &event).is_ok()
            } else if let Some(next) = Control::step(&control, &event) {
                *control = next;
                true
            } else {
                false
            };
            // The signals the running turn waits on follow the machine's
            // Stop, under the control lock: set by a Stop, cleared by a new
            // claim, and never touched anywhere else.
            if moved {
                self.signal_stop(control.stop());
            }
            (from, Control::state_kind(&control), control.owns_turn(), moved)
        };
        if moved && event.touches_turn_activity() {
            *self.last_turn_activity.lock().unwrap() = std::time::Instant::now();
            self.turn_generation.send_modify(|generation| *generation += 1);
        }
        tracing::debug!(session_id = %self.session_id(), event = Control::event_kind(&event), from, to, owns_turn, moved, "session_transition");
        moved.then_some(from)
    }

    /// Claim a free session for a new turn (`Begin`): the busy check and the
    /// claim are one step, so two commands sent together cannot both start a
    /// turn. `false` when the session is busy. A claim whose setup then fails
    /// is handed back with [`Self::abandon_turn`].
    fn try_begin_turn(&self) -> bool {
        self.try_transition(Transition::Begin)
    }

    /// Hand back a claim from [`Self::try_begin_turn`] whose turn never started.
    fn abandon_turn(&self) {
        self.transition(Transition::Abandon);
    }

    pub fn last_error(&self) -> Option<String> {
        self.last_error_info.lock().unwrap().as_ref()?["message"].as_str().map(String::from)
    }
    pub fn is_busy(&self) -> bool {
        self.control.lock().unwrap().is_busy()
    }
    /// Busy, or waiting for a background command whose end report will start
    /// a turn: one still running, or one whose report is on its way
    /// ([`crate::background_commands::has_waited`], read here rather than
    /// copied, so it cannot go stale). Not busy: a user may start a turn
    /// while a command runs.
    pub fn is_active(&self) -> bool {
        self.is_busy() || crate::background_commands::has_waited(&self.session_id())
    }
    pub fn is_awaiting_question_answer(&self) -> bool {
        matches!(self.control.lock().unwrap().status(), SessionStatus::WaitingInput { .. })
    }
    /// A Stop was requested and no turn has started since.
    pub fn is_cancelled(&self) -> bool {
        self.control.lock().unwrap().stop() != Stop::Live
    }
    /// Resolve when the current turn's task (and any chained queued activation) finishes.
    pub async fn wait_turn_finished(&self) {
        let mut rx = self.turn_generation.subscribe();
        while self.owns_turn() {
            if rx.changed().await.is_err() {
                return;
            }
        }
    }

    /// A stop was requested and the stopped turn is still winding down (a
    /// cancelled tool can take seconds to drain and reap).
    pub fn is_stopping(&self) -> bool {
        self.control.lock().unwrap().is_stopping()
    }

    /// Wait up to `limit` for the current turn to end; `true` when none is active.
    pub async fn wait_for_stop(&self, limit: std::time::Duration) -> bool {
        tokio::time::timeout(limit, self.wait_turn_finished()).await.is_ok()
    }

    fn arc(&self) -> Arc<AgentSession> {
        self.me.upgrade().expect("session alive")
    }

    /// Set or clear the stop signals to match `stop` (only [`Self::move_by`]
    /// calls this). There is no soft phase: `hard_cancel` arms the grace
    /// period that force-ends a turn stuck where no await is reached.
    fn signal_stop(&self, stop: Stop) {
        match stop {
            Stop::Live => {
                self.cancel.clear();
                self.hard_cancel.clear();
            }
            Stop::Requested(_) => {
                self.cancel.set();
                self.hard_cancel.set();
            }
        }
    }

    /// The server's shutdown stopped the current turn.
    pub(crate) fn stopped_for_shutdown(&self) -> bool {
        self.control.lock().unwrap().stop() == Stop::Requested(StopCause::Shutdown)
    }

    /// When a turn last started or ended (session creation before any turn).
    pub fn last_turn_activity(&self) -> std::time::Instant {
        *self.last_turn_activity.lock().unwrap()
    }

    fn spawn_turn(&self, opts: TurnOptions) {
        self.cancel_idle_timer();
        let me = self.arc();
        let h = appv3_core::otel::spawn(async move { me.run_turn(opts).await });
        *self.turn_task.lock().unwrap() = Some(h);
    }

    /// Override [`STOP_GRACE`] (tests only).
    #[doc(hidden)]
    pub fn set_stop_grace(&self, grace: Duration) {
        *self.stop_grace.lock().unwrap() = grace;
    }

    /// Override [`crate::service::STOP_SETTLE_TIMEOUT`] (tests only).
    #[doc(hidden)]
    pub fn set_stop_settle(&self, settle: Duration) {
        *self.stop_settle.lock().unwrap() = settle;
    }

    pub(crate) fn stop_settle(&self) -> Duration {
        *self.stop_settle.lock().unwrap()
    }

    /// The interrupt announces the end of the turn running now, after Stop
    /// has ended what the session waited for, so its `activity` is final.
    /// The generation names the turn: a later one announces itself.
    pub(crate) fn leave_stop_announcement_to_interrupt(&self) {
        *self.stop_announcer.lock().unwrap() = Some(*self.turn_generation.borrow());
    }

    /// Whether an interrupt announces the end of the turn closing now.
    pub(crate) fn interrupt_announces_this_turn(&self) -> bool {
        let generation = *self.turn_generation.borrow();
        self.stop_announcer.lock().unwrap().take_if(|g| *g == generation).is_some()
    }

    /// Run `hook` in every later turn (tests only).
    #[doc(hidden)]
    pub fn push_test_hook(&self, hook: HookRef) {
        self.test_hooks.lock().unwrap().push(hook);
    }

    /// Resolves [`STOP_GRACE`] after a hard stop. A summary is not stoppable:
    /// the grace period starts once it is saved (at most
    /// [`COMPACTION_STOP_CAP`] later), except at shutdown, which a restart
    /// does not continue a compaction after anyway.
    async fn force_stop_due(&self) {
        self.hard_cancel.wait().await;
        loop {
            if !self.stopped_for_shutdown() {
                self.wait_for_compaction().await;
            }
            let grace = *self.stop_grace.lock().unwrap();
            tokio::time::sleep(grace).await;
            // A summary that began during the grace period gets its turn too.
            if self.stopped_for_shutdown() || !self.compaction.is_active() {
                return;
            }
        }
    }

    /// Wait, up to [`COMPACTION_STOP_CAP`], for a running summary to be saved.
    pub(crate) async fn wait_for_compaction(&self) {
        if self.compaction.is_active() && tokio::time::timeout(COMPACTION_STOP_CAP, self.compaction.wait_idle()).await.is_err() {
            tracing::warn!("compaction_stop_cap_reached session_id={}", self.session_id());
        }
    }

    // ── lifecycle ──
    pub async fn start(&self) {
        tracing::info!("agent_session_started agent={} session_id={}", self.name(), self.session_id());
    }

    /// Unload the session: stop its turn and timers.
    pub async fn stop(&self) {
        self.stop_with(StopCause::User).await
    }

    /// The server shuts down: stop as [`Self::stop`], passing the shutdown
    /// token, so a turn cut off here (the lead's and its members') is
    /// continued by the next start.
    pub async fn stop_for_shutdown(&self) {
        self.stop_with(StopCause::Shutdown).await
    }

    async fn stop_with(&self, cause: StopCause) {
        self.cancel_idle_timer();
        self.try_transition(Transition::RequestStop(cause));
        // The turn force-ends itself after the grace period; abort is the
        // last resort for one stuck where no await is reached.
        let limit = *self.stop_grace.lock().unwrap() + Duration::from_secs(5);
        if !self.wait_for_stop(limit).await {
            tracing::warn!("agent_turn_aborted session_id={}", self.session_id());
            if let Some(h) = self.turn_task.lock().unwrap().take() {
                h.abort();
            }
        }
        self.transition(Transition::GoOffline);
        tracing::info!("agent_session_stopped session_id={}", self.session_id());
    }

    /// `agent_status` with the status the machine is in now: the wire never
    /// says anything the state does not.
    fn emit_status(&self, extra: Option<Map<String, Value>>) {
        self.emit("agent_status", Some(&self.state()), extra);
    }

    fn emit(&self, event: &str, status: Option<&str>, extra: Option<Map<String, Value>>) {
        let mut payload = Map::new();
        payload.insert("type".into(), json!(event));
        payload.insert("agent".into(), json!(self.name()));
        if let Some(s) = status {
            payload.insert("status".into(), json!(s));
        }
        if let Some(e) = extra {
            for (k, v) in e {
                payload.insert(k, v);
            }
        }
        store().push_event(&self.session_id(), &Envelope::from_parts(event, Value::Object(payload)), false);
    }

    fn detect_config_drift(&self) {
        let agent = self.agent();
        if agent.source_path.is_none() || agent.config_stamp.is_empty() {
            return;
        }
        let drifted = loader::detect_drift(&agent.config_stamp);
        if !drifted.is_empty() {
            self.config_dirty.store(true, Ordering::SeqCst);
            tracing::info!("agent_config_dirty name={} paths={:?}", agent.name, drifted.iter().filter_map(|p| p.file_name()).collect::<Vec<_>>());
        }
    }

    fn refresh_agent_from_disk(&self) {
        let agent = self.agent();
        let Some(source) = agent.source_path.clone() else {
            self.config_dirty.store(false, Ordering::SeqCst);
            return;
        };
        match loader::rebuild_agent_from_disk(&source, &self.provider_factory) {
            Ok(new_agent) => {
                tracing::info!("agent_config_refreshed name={} model={:?} tools={:?}", new_agent.name, new_agent.model_id, {
                    let mut n = new_agent.tools.names();
                    n.sort();
                    n
                });
                *self.agent.write().unwrap() = Arc::new(new_agent);
            }
            Err(e) => {
                tracing::warn!("agent_config_refresh_failed name={} error={}", agent.name, e);
                let mut a = (*agent).clone();
                a.config_stamp = loader::stamp_agent_files(&source, &settings().mcp_config_path());
                *self.agent.write().unwrap() = Arc::new(a);
            }
        }
        self.config_dirty.store(false, Ordering::SeqCst);
    }

    /// Reload the agent when its files changed and no turn is running, so
    /// readers such as the agent registry see a model set since it loaded
    /// (a turn reloads on its own when it starts).
    pub fn refresh_config_if_idle(&self) {
        if self.is_busy() {
            return;
        }
        self.detect_config_drift();
        if self.config_dirty.load(Ordering::SeqCst) {
            self.refresh_agent_from_disk();
        }
    }

    /// `handle_user_message` → `(session_id, message_id)`. Starts a turn on
    /// a free session; a busy one refuses (callers send under
    /// `user_message_lock` and queue behind a running turn instead).
    pub async fn handle_user_message(&self, m: UserMessage) -> Result<(String, String), SessionError> {
        let sid = m.session_id.clone();
        self.require_own_chat(&sid)?;
        // An open question: a machine message waits for the answer, and the
        // user's own message supersedes it (which ends the wait).
        if db::get_pending_question(&self.pool, &sid).await.ok().flatten().is_some() {
            if m.origin != "user" {
                tracing::info!("question_deferred_machine_message session_id={} origin={}", sid, m.origin);
                return Err(SessionError::QuestionPending(sid));
            }
            self.dismiss_pending_question("superseded", Some(&sid)).await;
        }
        // Claimed before the session binds `sid`, so a message refused as
        // busy leaves an unbound session free for its first chat.
        if !self.try_begin_turn() {
            tracing::warn!("user_message_refused_busy session_id={} state={}", sid, self.state());
            return Err(SessionError::precondition("The agent is still working on another turn."));
        }
        match self.start_user_turn(m).await {
            Ok(started) => Ok(started),
            Err(e) => {
                self.abandon_turn();
                Err(e)
            }
        }
    }

    /// The body of [`Self::handle_user_message`] once the session is claimed.
    async fn start_user_turn(&self, m: UserMessage) -> Result<(String, String), SessionError> {
        let sid = m.session_id.clone();
        let typed = crate::hooks::title::typed_prompt(&m.content);
        let title: Option<String> = if typed.is_empty() { None } else { Some(typed.chars().take(100).collect()) };
        self.bind_session(&sid, m.workspace.as_deref(), title.as_deref()).await?;

        // The workspace snapshot (the state before this turn, for revert)
        // walks the whole tree; the database steps below never touch the
        // workspace, so they run alongside it. Both finish before the message
        // is saved and the turn starts, so no edit can land before the snapshot.
        let ws = self.workspace();
        let ws_dir = session_workspace_dir(&sid, Some(&ws));
        let (snapshot, prepared) = tokio::join!(crate::snapshot::track(&sid, &ws_dir), self.prepare_user_turn(&sid, &ws, &m));
        let settings = prepared?;

        let mut extra = m.extra.clone().unwrap_or_default();
        if let Some(a) = m.attachment_metas.as_ref().filter(|a| !a.is_empty()) {
            extra.insert("attachments".into(), Value::Array(a.clone()));
        }
        // The model and level this prompt runs with, whether or not this send
        // changed them, so the transcript can name them after a reload.
        if let Some(model) = settings.model.filter(|m| !m.is_empty()) {
            extra.insert("model".into(), json!(model));
        } else if m.model_provided {
            extra.insert("model".into(), Value::Null);
        }
        if let Some(level) = settings.thinking_level.filter(|t| !t.is_empty()) {
            extra.insert("thinking_level".into(), json!(level));
        } else if m.thinking_level_provided {
            extra.insert("thinking_level".into(), Value::Null);
        }
        if let Some(ms) = m.mentions.as_ref().filter(|x| !x.is_empty()) {
            extra.insert("mentions".into(), json!(ms));
        }
        if let Some(snap) = snapshot {
            extra.insert("snapshot".into(), Value::String(snap));
        }
        if let Some(skill) = &m.skill {
            extra.insert("skill".into(), crate::skills::invocation::skill_chip(skill));
        }
        // Steers still queued (a failed turn, another device, a question that
        // was superseded) go first: saved after this message, the next model
        // call would promote them behind it, and the agent would read the
        // older text last.
        if let Err(e) = crate::snapshot::release_queued(&self.pool, &sid).await {
            tracing::warn!("release_queued_before_message_failed session_id={} error={}", sid, e);
        }
        let mut nm = NewMessage::user(m.content.clone());
        nm.extra = Some(extra);
        let persisted = db::save_message(&self.pool, &sid, nm).await?;

        // The skill the message runs, loaded for the model as Claude Code does.
        if let Some(skill) = &m.skill {
            let earlier = db::first_skill_load(&self.pool, &sid, &skill.name).await?;
            let skill = crate::skills::invocation::repeat_invocation(skill.clone(), earlier.as_deref());
            db::save_message(&self.pool, &sid, crate::skills::invocation::skill_load_note(&skill, None)).await?;
        }
        if let Some(blocks) = m.mention_context_blocks.as_ref().filter(|b| !b.is_empty()) {
            let mut note_extra = Map::new();
            note_extra.insert("hidden_from_summary".into(), json!(true));
            if let Some(ms) = m.mentions.as_ref().filter(|x| !x.is_empty()) {
                note_extra.insert("mentions".into(), json!(ms));
            }
            let mut note = NewMessage::user(blocks.join("\n\n"));
            note.extra = Some(note_extra);
            note.kind = Some("note".into());
            note.pinned = Some(true);
            db::save_message(&self.pool, &sid, note).await?;
        }
        // What MCP app panels reported since the last message goes with this one.
        if let Some(text) = crate::mcp_apps::take_model_context(&sid) {
            let mut note = NewMessage::user(text);
            note.extra = Some(crate::mcp_apps::context_note_extra());
            note.kind = Some("note".into());
            db::save_message(&self.pool, &sid, note).await?;
        }
        // Dynamic runtime context from plugin `turn.context` hooks (cache-safe hidden note).
        let ws = self.workspace.lock().unwrap().clone();
        let ws_opt = (!ws.is_empty()).then_some(ws.as_str());
        let agent_name = self.agent.read().unwrap().name.clone();
        let pctx = crate::plugins::TurnHookCtx { session_id: Some(&sid), workspace: ws_opt, agent_name: &agent_name };
        if let Some(text) = crate::plugins::collect_turn_context(&pctx).await {
            let mut note_extra = Map::new();
            note_extra.insert("hidden_from_user".into(), json!(true));
            note_extra.insert("plugin_context".into(), json!(true));
            let mut note = NewMessage::user(text);
            note.extra = Some(note_extra);
            note.kind = Some("note".into());
            db::save_message(&self.pool, &sid, note).await?;
        }
        // A one-shot run (`agentd run`) has no next turn for pending work,
        // so the agent learns that before it plans its reply.
        let one_shot_run = crate::agent::is_one_shot_run() || m.extra.as_ref().and_then(|e| e.get(crate::agent::ONE_SHOT_RUN_EXTRA)).and_then(Value::as_bool).unwrap_or(false);
        self.one_shot_run.store(one_shot_run, Ordering::Relaxed);
        if one_shot_run {
            let mut note = NewMessage::user(crate::prompts::s("one_shot_run_note").to_string());
            note.extra = Some(Map::from_iter([("hidden_from_user".to_string(), json!(true))]));
            note.kind = Some("note".into());
            note.pinned = Some(true);
            db::save_message(&self.pool, &sid, note).await?;
        }
        store().init_turn(&sid, true);
        *self.turn_suspension.lock().unwrap() = Suspension::None;
        self.spawn_turn(TurnOptions::of(TurnOrigin::Message { unattended: m.origin == "scheduler" }));
        Ok((sid, db::codec::api_uuid(&persisted.id)))
    }

    pub async fn handle_stop(&self) -> bool {
        self.handle_stop_with(false, StopCause::User).await
    }

    /// Stop & send: the user stops the turn only to add context, so the goal
    /// stays active and the message that follows is its next turn.
    pub async fn handle_stop_keeping_goal(&self) -> bool {
        self.handle_stop_with(true, StopCause::User).await
    }

    async fn handle_stop_with(&self, keep_goal: bool, cause: StopCause) -> bool {
        let sid = self.session_id();
        // Stop can land while a paused turn still owns the session until it
        // releases the wait; that pause has no close of its own.
        let was_paused = self.is_awaiting_question_answer();
        // Ownership, not the status, says a turn is alive: Stop reads idle
        // while the task drains, and a second Stop must still reach it.
        if !self.is_busy() {
            // No turn runs, but a background command the session waits for
            // would start one when it ends: Stop ends it, and pauses the
            // goal that waited for it.
            if crate::background_commands::stop_waited(&sid).await == 0 {
                return false;
            }
            // Its turn already ended waiting for them: no turn will end
            // now, so the senders it works for hear here that it stopped.
            if cause == StopCause::User {
                crate::workspace_messages::on_turn_closed(&self.pool, &sid, crate::delegation::state::TurnOutcome::Stopped, None).await;
            }
            if !keep_goal {
                self.pause_goal_on_stop(&sid).await;
            }
            return true;
        }
        // First, so a turn ending meanwhile cannot hand the session to queued
        // messages (its claim is refused while the Stop is pending). Stop
        // leaves the session idle, whatever it waited for.
        let moved = self.try_transition(Transition::RequestStop(cause));
        // Whoever this session handed work to stops too, down the tree.
        Box::pin(crate::delegation::stop_all(&self.pool, &sid)).await;
        // Their results would start the turn the user just stopped.
        // Commands the session does not wait for (servers) keep running.
        crate::background_commands::stop_waited(&sid).await;
        if keep_goal {
            self.drop_goal_reminders_on_stop(&sid).await;
        } else {
            self.pause_goal_on_stop(&sid).await;
        }
        self.dismiss_pending_question("dismissed", None).await;
        // A turn paused on a question had no close: this Stop ends it.
        if was_paused || !self.owns_turn() {
            self.finish_paused_turn(crate::plugins::TurnCompletedStatus::Stopped).await;
        }
        if moved {
            self.emit_status(None);
        }
        true
    }

    pub async fn handle_continue(
        &self,
        session_id: &str,
        workspace: Option<&str>,
        model: Option<String>,
        thinking_level: Option<String>,
    ) -> Result<(String, String), SessionError> {
        self.require_own_chat(session_id)?;
        if !self.try_begin_turn() {
            return Err(SessionError::precondition("Cannot continue while agent is busy."));
        }
        if let Err(e) = self.bind_session(session_id, workspace, None).await {
            self.abandon_turn();
            return Err(e.into());
        }
        store().init_turn(session_id, true);
        self.spawn_turn(TurnOptions { runtime_model: model, runtime_thinking_level: thinking_level, ..TurnOptions::of(TurnOrigin::Continue) });
        Ok((session_id.to_string(), uuid::Uuid::new_v4().to_string()))
    }

    pub async fn handle_compact(&self, session_id: &str, workspace: Option<&str>) -> Result<String, SessionError> {
        self.require_own_chat(session_id)?;
        if !self.try_begin_turn() {
            return Err(SessionError::precondition("Cannot compact while agent is busy."));
        }
        if let Err(e) = self.bind_session(session_id, workspace, None).await {
            self.abandon_turn();
            return Err(e.into());
        }
        store().init_turn(session_id, true);
        self.spawn_turn(TurnOptions::of(TurnOrigin::Compact));
        Ok(session_id.to_string())
    }

    /// Shared body of undo / redo / redo_all.
    pub async fn handle_boundary_command<F, Fut>(&self, session_id: &str, verb: &str, default_err: &str, op: F) -> Result<crate::revert::BoundaryShift, SessionError>
    where
        F: FnOnce(DbPool, String) -> Fut,
        Fut: std::future::Future<Output = anyhow::Result<crate::revert::BoundaryShift>>,
    {
        if self.is_busy() {
            return Err(SessionError::precondition(format!("Cannot {verb} while agent is busy.")));
        }
        if self.parent_session_id.is_none() {
            crate::delegation::stop_all(&self.pool, session_id).await;
        }
        let _g = self.command_lock.lock().await;
        let shift = op(self.pool.clone(), session_id.to_string()).await?;
        if !shift.applied {
            return Err(SessionError::precondition(shift.error.clone().unwrap_or_else(|| default_err.to_string())));
        }
        Ok(shift)
    }

    /// `_activate_queued_user_messages`.
    pub async fn activate_queued_user_messages(&self, session_id: &str) -> bool {
        self.activate_queued_with(session_id, TurnOrigin::Queued).await
    }

    /// Start a turn on the queued rows (`Queued`, or a restart's
    /// `RestartResume`); its activation event is filled in here. `false`
    /// when nothing was queued, or only passive rows were: those move to the
    /// transcript for the next turn and start none.
    pub(crate) async fn activate_queued_with(&self, session_id: &str, origin: TurnOrigin) -> bool {
        debug_assert!(origin.implies().from_queue, "{origin:?} does not start on queued rows");
        // Claimed before the rows are released, so a Stop pending on the
        // turn that is ending (which refuses the claim) leaves them queued.
        let Some(was_owned) = self.try_claim() else {
            tracing::info!("activate_queued_refused session_id={} state={}", session_id, Control::state_kind(&self.control.lock().unwrap()));
            return false;
        };
        if !self.session_id.lock().unwrap().bind(session_id) {
            tracing::warn!("activate_queued_other_chat session_id={} requested={}", self.session_id(), session_id);
            if !was_owned {
                self.transition(Transition::ReleaseTurn);
            }
            return false;
        }
        let released = match crate::snapshot::release_queued_for_turn(&self.pool, session_id).await {
            Ok(r) => r,
            Err(e) => {
                tracing::warn!("activate_queued_failed session_id={} error={}", session_id, e);
                db::Released::default()
            }
        };
        if !released.starts_turn {
            if let Some(last) = released.rows.last() {
                tracing::info!("activate_queued_passive_only session_id={} rows={}", session_id, released.rows.len());
                crate::broadcaster::publish_session_activity(session_id, &last.created_at);
            }
            // Hand back a claim this call made; one it found is the caller's.
            if !was_owned {
                self.transition(Transition::ReleaseTurn);
            }
            return false;
        }
        let queued = released.rows;
        // The UI shows only what the user wrote; the turn reads the rest from history.
        let visible: Vec<&db::SessionMessage> = queued.iter().filter(|r| !db::is_attached_row(r)).collect();
        let ids: Vec<String> = visible.iter().map(|r| db::codec::api_uuid(&r.id)).collect();
        let data: Vec<Value> =
            visible.iter().map(|r| json!({"id": db::codec::api_uuid(&r.id), "content": r.content.clone().unwrap_or_default(), "extra": r.extra_json()})).collect();
        // Running from here, not from when the task starts: its sender stops
        // waiting for it once this returns.
        store().init_turn(session_id, true);
        self.spawn_turn(TurnOptions {
            queued_activation_event: Some(json!({"type": "queued_turn_start", "agent": self.name(), "message_ids": ids, "messages": data})),
            ..TurnOptions::of(origin)
        });
        true
    }
}

/// Why the server stops a session: unloading it (or the user), or its own
/// shutdown, which keeps the turn's in-flight mark for the next start.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StopCause {
    User,
    Shutdown,
}
