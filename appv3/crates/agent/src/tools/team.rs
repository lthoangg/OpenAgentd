//! `team` — hand work to another agent and talk to the ones this session
//! started: an agent profile in this checkout, a session on a worktree, or
//! one in another workspace. Every delegated session is an ordinary session
//! whose sender is its parent; what it still owes back is its link
//! (`crate::delegation`). Also proposes a repository's workspace groups for
//! the user to confirm (`crate::workspace_groups`).

use super::invalid_args;
use crate::delegation::{self, state::DelegationState};
use crate::workspace_messages::{self as wm, Delivery, DeliveryMode, SendRequest};
use appv3_db::{self as db, DbPool, Delegation};
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use async_trait::async_trait;
use serde_json::{Map, Value};
use std::sync::atomic::{AtomicUsize, Ordering};

/// Sends one turn may make (runaway fan-out guard).
pub const MAX_SENDS_PER_TURN: usize = 20;

/// The description of `team`: the fixed rules, then each profile with the
/// tools its file gives it (a sender that cannot see them hands a task to a
/// profile that cannot do it). Only the profiles change it, so the cached
/// tools block stays put between turns.
pub fn description() -> String {
    let dir = delegation::engine::agents_dir();
    let bullets: Vec<String> = crate::loader::profile_names(&dir)
        .iter()
        .filter_map(|n| match crate::loader::load_profile(&dir, n) {
            Some(p) => Some((n.clone(), p.tools, p.description)),
            // `code` is listed even before its file exists: it is the default.
            None if n == delegation::DEFAULT_PROFILE => Some((n.clone(), vec![], None)),
            None => None,
        })
        .map(|(n, tools, description)| {
            let tools = if tools.is_empty() { String::new() } else { format!(" ({})", tools.join(", ")) };
            let what = if n == delegation::DEFAULT_PROFILE { "an agent set up like you".to_string() } else { description.unwrap_or_default() };
            match what.trim() {
                "" => format!("- profile='{n}'{tools}"),
                d => format!("- profile='{n}'{tools}: {d}"),
            }
        })
        .collect();
    format!(
        "Hand work to another agent that runs in the background, and talk to the ones you started. Pass only the fields you need: team(profile='explorer', message='...') is a whole call. Without target, message starts a new session: profile picks the agent (default 'code'), in this checkout unless workspace names another workspace or worktree a checkout of this repo ('main', an existing worktree, or a new name that creates branch oad/<name> from the last commit, without uncommitted changes, installed dependencies or build output). Agents in this checkout share your files: give each its own files, or a worktree to edit on, and tell it what the others are changing. To run independent tasks concurrently, call team several times in one turn; when tasks share an interface, decide it first and put it in every message. Its final answer arrives as a message that starts your next turn, so do not poll: do other work or end your turn. A delegate that needs a decision ends with a question: answer with target='<handle>' (e.g. 'explorer#1'), which keeps its context. action='interrupt' replaces its current step with your message; action='stop' ends its work without a report (a later message resumes it); action='list' shows yours with their status and the workspaces you can reach (with workspace='<name>', that workspace's recent sessions). When the user asks to group repositories, action='set_groups' proposes groups for one repository (join, leave, brief); the user applies it on a card.\n\nProfiles and their tools:\n{}",
        bullets.join("\n")
    )
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Send,
    Interrupt,
    Stop,
    List,
    SetGroups,
}

/// A validated `team` call.
#[derive(Debug, Default, PartialEq)]
pub struct Call {
    pub action: Option<Action>,
    pub message: String,
    pub target: Option<String>,
    pub profile: Option<String>,
    pub workspace: Option<String>,
    pub worktree: Option<String>,
    pub model: Option<String>,
    pub reply: bool,
}

fn field<'a>(o: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| o.get(*k).filter(|v| !v.is_null()))
}

fn opt_str(errs: &mut Vec<String>, o: &Map<String, Value>, keys: &[&str]) -> Option<String> {
    match field(o, keys) {
        None => None,
        Some(Value::String(s)) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
        Some(_) => {
            errs.push(format!("{}: Input should be a valid string", keys[0]));
            None
        }
    }
}

/// Parse and validate `team` arguments. Former names of the fields
/// (`task`, `session_id`, ...) still read, so a model trained on the old
/// tools does not loop on a rejection.
pub fn parse(args: &Value) -> Result<Call, Vec<String>> {
    let o = args.as_object().cloned().unwrap_or_default();
    let mut errs = vec![];
    let action = match opt_str(&mut errs, &o, &["action"]).as_deref() {
        None | Some("send" | "spawn") => Action::Send,
        Some("interrupt") => Action::Interrupt,
        Some("stop") => Action::Stop,
        Some("list") => Action::List,
        Some("set_groups") => Action::SetGroups,
        Some(other) => {
            errs.push(format!("action: Input should be 'send', 'interrupt', 'stop', 'list' or 'set_groups'; got '{other}'"));
            Action::Send
        }
    };
    let reply = match field(&o, &["reply"]) {
        None => true,
        Some(v) => super::lax_bool(v).unwrap_or_else(|| {
            errs.push("reply: Input should be a valid boolean".into());
            true
        }),
    };
    let call = Call {
        action: Some(action),
        message: opt_str(&mut errs, &o, &["message", "task", "instruction", "query"]).unwrap_or_default(),
        target: opt_str(&mut errs, &o, &["target", "session_id", "member_id", "to"]),
        profile: opt_str(&mut errs, &o, &["profile", "agent"]),
        workspace: opt_str(&mut errs, &o, &["workspace"]),
        worktree: opt_str(&mut errs, &o, &["worktree"]),
        model: opt_str(&mut errs, &o, &["model"]),
        reply,
    };
    if matches!(action, Action::Send | Action::Interrupt) && call.message.is_empty() && errs.is_empty() {
        errs.push("message: Field required: what the agent should do".into());
    }
    if matches!(action, Action::Interrupt | Action::Stop) && call.target.is_none() && errs.is_empty() {
        errs.push("target: Field required for this action (a handle such as 'explorer#1', or a session id)".into());
    }
    if errs.is_empty() {
        Ok(call)
    } else {
        Err(errs)
    }
}

/// Built per turn, so `sends` counts this turn's sends.
pub struct TeamTool {
    pub session_id: String,
    pub pool: DbPool,
    pub sends: AtomicUsize,
}

impl TeamTool {
    pub fn new(session_id: String, pool: DbPool) -> Self {
        Self { session_id, pool, sends: AtomicUsize::new(0) }
    }

    /// Models fill in every field. A `workspace` naming this one (or '.'),
    /// and then `worktree='main'` from the main checkout (or a plain
    /// folder), both mean here, so they are dropped instead of refused.
    async fn drop_fields_naming_here(&self, call: &mut Call, current: &str) {
        if let Some(w) = call.workspace.as_deref() {
            if matches!(w, "." | "./") || wm::same_path(w, current) || w.eq_ignore_ascii_case(&wm::workspace_name(&self.pool, current).await) {
                call.workspace = None;
            }
        }
        let main = call.worktree.as_deref().is_some_and(|w| w.eq_ignore_ascii_case(wm::MAIN_CHECKOUT));
        if main && call.workspace.is_none() && crate::worktrees::placement(std::path::Path::new(current)).await == crate::worktrees::Placement::Repo {
            call.worktree = None;
        }
    }

    /// A `target` that is no agent of this session but a workspace's name
    /// means that workspace (models mix the two up), so it moves to
    /// `workspace`; the send then checks it may reach it. One naming this
    /// workspace means here.
    async fn move_target_naming_workspace(&self, call: &mut Call, current: &str) {
        let Some(target) = call.target.clone() else { return };
        if call.workspace.is_some() || db::codec::parse_uuid(&target).is_some() || delegation::find(&self.pool, &self.session_id, &target).await.is_some() {
            return;
        }
        let targets = wm::registered_workspaces(&self.pool).await.unwrap_or_default();
        let Some(named) = targets.iter().find(|t| t.name.eq_ignore_ascii_case(&target)) else { return };
        call.target = None;
        if !wm::same_path(&named.path, current) {
            call.workspace = Some(named.path.clone());
        }
    }

    /// Before this session has started any agent, a `target` that is not a
    /// session id can only be a made-up handle for the agent the call is
    /// starting, so it starts one. Once agents work for it, an unknown
    /// target is a typo for one of them and is refused.
    async fn drop_target_before_any_agent(&self, call: &mut Call) -> Option<String> {
        let target = call.target.clone()?;
        if db::codec::parse_uuid(&target).is_some()
            || self.own_handle().await.is_some_and(|h| h.eq_ignore_ascii_case(&target))
            || !db::delegations_from(&self.pool, &self.session_id).await.unwrap_or_default().is_empty()
        {
            return None;
        }
        call.target = None;
        Some(format!("No agent was called '{target}' yet, so a new one started."))
    }

    /// This session's own handle, when another session delegated it.
    async fn own_handle(&self) -> Option<String> {
        let row = db::get_session(&self.pool, &self.session_id).await.ok().flatten()?;
        row.parent_session_id.as_ref()?;
        row.agent_name.filter(|h| !h.is_empty())
    }

    /// A `model` no configured provider runs would fail every turn of the
    /// new session (its row keeps the model), so it is dropped and the
    /// session runs on its profile's model. The note keeps only the first
    /// sentence of the reason: the rest names example models to copy.
    fn drop_unusable_model(call: &mut Call) -> Option<String> {
        let model = call.model.clone()?;
        let factory = crate::manager::try_provider_factory()?;
        let e = factory(Some(&model), appv3_providers::Kwargs::new()).err()?;
        call.model = None;
        let e = e.to_string();
        let reason = e.split_inclusive(". ").next().unwrap_or(&e).trim();
        Some(format!("model '{model}' was not used ({reason}), so it runs on its profile's model."))
    }

    /// The session `target` names: a handle or id of one this session
    /// started, or the id of another session it may message.
    async fn resolve(&self, target: &str) -> Result<(String, Option<Delegation>), String> {
        if let Some(link) = delegation::find(&self.pool, &self.session_id, target).await {
            return Ok((db::codec::api_uuid(&link.session_id), Some(link)));
        }
        let Some(u) = db::codec::parse_uuid(target) else {
            if self.own_handle().await.is_some_and(|h| h.eq_ignore_ascii_case(target)) {
                return Err(format!("'{target}' is you: do the work yourself, and end your turn with your answer."));
            }
            let handles: Vec<String> = db::delegations_from(&self.pool, &self.session_id).await.unwrap_or_default().into_iter().map(|d| d.handle).collect();
            let yours = if handles.is_empty() { " yet".to_string() } else { format!(" (yours: {})", handles.join(", ")) };
            return Err(format!("No agent called '{target}' works for this session{yours}. To start a new agent, call team again without target."));
        };
        let me = db::get_session(&self.pool, &self.session_id).await.ok().flatten();
        if me.and_then(|r| r.parent_session_id).and_then(|p| db::codec::parse_uuid(&p)) == Some(u) {
            return Err("That is the session you work for: end your turn with your answer, or with your question, instead.".into());
        }
        Ok((u.to_string(), None))
    }
}

fn status_line(link: &Delegation, workspace: &str) -> String {
    let sid = db::codec::api_uuid(&link.session_id);
    let profile = link.profile.as_deref().unwrap_or(delegation::DEFAULT_PROFILE);
    let status = match DelegationState::of(link) {
        DelegationState::Working => "working".to_string(),
        DelegationState::Stalled { reason } => format!("stalled: {reason}"),
        DelegationState::Notified { error } => format!("failed: {} (a message retries it)", error.as_deref().unwrap_or("unknown error")),
        DelegationState::Answered => "done (report delivered)".to_string(),
        DelegationState::Stopped => "stopped (a message resumes it)".to_string(),
        DelegationState::HandedOff => "handed off (no report)".to_string(),
    };
    format!("- {} ({profile}) in '{workspace}': {status}; session {sid}", link.handle)
}

/// One line per session `sender` started, oldest first.
pub async fn describe(pool: &DbPool, sender: &str) -> String {
    let links = db::delegations_from(pool, sender).await.unwrap_or_default();
    if links.is_empty() {
        return "No agent works for this session yet.".into();
    }
    let mut lines = vec!["Your team (handle (profile) in workspace: status):".to_string()];
    for link in &links {
        let ws = db::get_session(pool, &link.session_id).await.ok().flatten().map(|r| r.workspace).unwrap_or_default();
        lines.push(status_line(link, &wm::workspace_name(pool, &ws).await));
    }
    lines.join("\n")
}

fn sent_text(sent: &wm::Sent, call: &Call, follow_up: bool, notes: &[String]) -> String {
    let h = &sent.handle;
    let mut text = match sent.delivery {
        Delivery::Started => format!("{h} started in '{}' ({}), session {}.", sent.target.name, sent.target.path, sent.session_id),
        Delivery::Delivered if follow_up => format!("Message delivered to {h}; it is working on it."),
        Delivery::Delivered => format!("Message delivered to {h} (session {}).", sent.session_id),
        Delivery::Queued | Delivery::Held => format!("{h} is busy: it reads your message before its next step. To redirect it now, use action='interrupt'."),
        Delivery::Stopped => format!("{h} was interrupted and is now working on your message; the step it was on sends no report."),
    };
    if let Some(created) = &sent.created_worktree {
        match &created.branch {
            Some(b) => text.push_str(&format!(" Created worktree '{}' on branch {b}.", created.name)),
            None => text.push_str(&format!(" Created worktree '{}'.", created.name)),
        }
    }
    for note in notes {
        text.push(' ');
        text.push_str(note);
    }
    if call.reply {
        text.push_str(" Its answer arrives as a message and starts your next turn; do not poll.");
    } else {
        text.push_str(" No report will come back (reply=false).");
    }
    text
}

#[async_trait]
impl Tool for TeamTool {
    fn name(&self) -> &str {
        "team"
    }
    fn definition(&self) -> Value {
        // The JSON holds the parameters only: the description lists the
        // profiles on disk, so it is built here.
        let mut d = appv3_tools::contract_definition("team").unwrap_or_default();
        if let Some(x) = d.pointer_mut("/function/description") {
            *x = Value::String(description());
        }
        d
    }
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let mut call = parse(&args).map_err(|errs| invalid_args("team", &errs))?;
        let current = ctx.workspace.clone().unwrap_or_default();
        // set_groups names the repository to group, which may be this one.
        if call.action != Some(Action::SetGroups) {
            self.drop_fields_naming_here(&mut call, &current).await;
        }
        let plan = ctx.metadata.lock().unwrap().get("interaction_mode").and_then(Value::as_str) == Some("plan");
        let err = |e: String| Ok(ToolOutput::text(format!("Error: {e}")));
        match call.action.unwrap_or(Action::Send) {
            Action::SetGroups => {
                let o = args.as_object().cloned().unwrap_or_default();
                let join = crate::workspace_groups::parse_group_names("join", o.get("join")).map_err(|e| invalid_args("team", &[e]))?;
                let leave = crate::workspace_groups::parse_group_names("leave", o.get("leave")).map_err(|e| invalid_args("team", &[e]))?;
                let brief = match o.get("brief") {
                    None | Some(Value::Null) => None,
                    Some(Value::String(s)) => Some(s.clone()),
                    Some(_) => return Err(invalid_args("team", &["brief: Input should be a valid string".into()])),
                };
                let target = call.workspace.clone().unwrap_or_default();
                match crate::workspace_groups::propose(&self.pool, &target, &join, &leave, brief.as_deref()).await {
                    Err(e) => err(e),
                    Ok(None) => Ok(ToolOutput::text("No change: the repository is already in those groups, not in the ones to leave, and the brief is the same.")),
                    Ok(Some(p)) => crate::confirm::ask(ctx, Some(&self.pool), "team", p).await,
                }
            }
            Action::List => {
                let reach = wm::list(&self.pool, &current, call.workspace.as_deref()).await.unwrap_or_else(|e| format!("Error: {e}"));
                if call.workspace.is_some() {
                    return Ok(ToolOutput::text(reach));
                }
                Ok(ToolOutput::text(format!("{}\n\n{reach}", describe(&self.pool, &self.session_id).await)))
            }
            Action::Stop => {
                let (sid, link) = match self.resolve(call.target.as_deref().unwrap_or_default()).await {
                    Ok(r) => r,
                    Err(e) => return err(e),
                };
                let Some(link) = link else { return err(format!("Session {sid} does not work for this session, so it cannot be stopped from here.")) };
                let stopped = delegation::stop_link(&self.pool, &self.session_id, &sid).await;
                let running = crate::manager::find_live_session_serving_session(&sid);
                if let Some(agent) = running.filter(|a| a.has_active_user_turn() || a.is_awaiting_question_answer()) {
                    crate::service::interrupt_agent_keeping_goal(&agent, Some(&sid)).await;
                }
                Ok(ToolOutput::text(if stopped {
                    format!("{} stopped. It sends no report. Its work so far is kept: send it a message to resume with its context.", link.handle)
                } else {
                    format!("{} owed you nothing, so there was nothing to stop ({}).", link.handle, status_line(&link, "").trim_start_matches("- "))
                }))
            }
            action @ (Action::Send | Action::Interrupt) => {
                if plan && call.worktree.is_some() {
                    return err("a worktree cannot be created or used in Plan mode; delegate read-only work in this checkout, or describe the work in the plan.".into());
                }
                if self.sends.fetch_add(1, Ordering::SeqCst) >= MAX_SENDS_PER_TURN {
                    return err(format!("this turn already sent {MAX_SENDS_PER_TURN} messages. Wait for the reports, or finish the turn."));
                }
                let mut notes = vec![];
                if action == Action::Send {
                    self.move_target_naming_workspace(&mut call, &current).await;
                    notes.extend(self.drop_target_before_any_agent(&mut call).await);
                }
                let (session_id, follow_up) = match call.target.as_deref() {
                    Some(t) => match self.resolve(t).await {
                        Ok((sid, _)) => (Some(sid), true),
                        Err(e) => {
                            self.sends.fetch_sub(1, Ordering::SeqCst);
                            return err(e);
                        }
                    },
                    None => (None, false),
                };
                if session_id.is_none() {
                    notes.extend(Self::drop_unusable_model(&mut call));
                }
                // A follow-up goes to the workspace its session runs in.
                let workspace = match &session_id {
                    Some(sid) => db::get_session(&self.pool, sid).await.ok().flatten().map(|r| r.workspace).filter(|w| !wm::same_path(w, &current)).unwrap_or_default(),
                    None => call.workspace.clone().unwrap_or_default(),
                };
                if !workspace.is_empty() && !wm::same_path(&workspace, &current) && !appv3_core::runtime_settings::workspace_messages_enabled() {
                    self.sends.fetch_sub(1, Ordering::SeqCst);
                    return err("sending to other workspaces is turned off in settings (workspace_messages). Work in this workspace instead.".into());
                }
                let req = SendRequest {
                    source_session_id: self.session_id.clone(),
                    source_workspace: current,
                    workspace,
                    message: call.message.clone(),
                    session_id,
                    reply: call.reply,
                    delivery: if action == Action::Interrupt { DeliveryMode::StopAndSend } else { DeliveryMode::Steer },
                    worktree: call.worktree.clone(),
                    delegate: true,
                    profile: call.profile.clone(),
                    model: call.model.clone(),
                    ..Default::default()
                };
                match wm::send(&self.pool, req).await {
                    Ok(sent) => Ok(ToolOutput::text(sent_text(&sent, &call, follow_up, &notes))),
                    Err(e) => {
                        self.sends.fetch_sub(1, Ordering::SeqCst);
                        err(e)
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_message_without_a_target_starts_a_new_session() {
        let c = parse(&json!({"profile": "explorer", "message": " map it "})).unwrap();
        assert_eq!((c.action, c.profile.as_deref(), c.message.as_str(), c.reply), (Some(Action::Send), Some("explorer"), "map it", true));
        assert_eq!(c.target, None);
    }

    /// Calls written for the former `team` and `workspace` tools mean what they meant.
    #[test]
    fn the_former_field_names_still_read() {
        let c = parse(&json!({"action": "spawn", "profile": "explorer", "task": "map it"})).unwrap();
        assert_eq!((c.action, c.message.as_str()), (Some(Action::Send), "map it"));
        let c = parse(&json!({"session_id": "0198-x", "message": "go on", "reply": "false"})).unwrap();
        assert_eq!((c.target.as_deref(), c.reply), (Some("0198-x"), false));
    }

    #[test]
    fn each_action_asks_only_for_what_it_needs() {
        assert_eq!(parse(&json!({"action": "list"})).unwrap().action, Some(Action::List));
        assert_eq!(parse(&json!({"action": "stop", "target": "worker#2"})).unwrap().target.as_deref(), Some("worker#2"));
        assert!(parse(&json!({"action": "stop"})).unwrap_err()[0].starts_with("target: Field required"));
        assert!(parse(&json!({"action": "interrupt", "target": "w#1"})).unwrap_err()[0].starts_with("message: Field required"));
        assert!(parse(&json!({"profile": "explorer"})).unwrap_err()[0].starts_with("message: Field required"));
        assert!(parse(&json!({"action": "pause"})).unwrap_err()[0].contains("got 'pause'"));
        assert_eq!(parse(&json!({"action": "set_groups", "workspace": "api"})).unwrap().action, Some(Action::SetGroups));
    }

    #[test]
    fn the_description_lists_code_first_and_no_former_tool() {
        let d = description();
        assert!(d.contains("Profiles and their tools:\n- profile='code'"), "{d}");
        assert!(!d.contains("ask_lead") && !d.contains("workspace("), "{d}");
    }
}
