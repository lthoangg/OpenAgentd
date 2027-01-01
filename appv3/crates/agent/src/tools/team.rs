//! `team` — start copies of this agent and talk to the ones this session
//! started: in this checkout, on a worktree, or in another workspace. A copy
//! runs this agent's prompt, tools and model (`crate::delegation::engine`);
//! a fork also starts with this conversation. Every delegated session is an
//! ordinary session whose sender is its parent; what it still owes back is
//! its link (`crate::delegation`). Also proposes a repository's workspace
//! groups (`crate::workspace_groups`) and adding, hiding or relocating a
//! workspace (`crate::workspace_changes`), for the user to confirm.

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

/// Finished agents `list` shows, newest first; older ones are only counted,
/// so a long session that started many agents keeps a short list.
pub const LIST_FINISHED_MAX: usize = 5;

/// The tool's description (`tool_definitions.json`): fixed text, so the
/// cached tools block never changes.
pub fn description() -> String {
    appv3_tools::contract_definition("team").and_then(|d| d.pointer("/function/description").and_then(Value::as_str).map(String::from)).unwrap_or_default()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Send,
    Interrupt,
    Stop,
    List,
    SetGroups,
    AddWorkspace,
    HideWorkspace,
    RelocateWorkspace,
}

impl Action {
    /// Actions that name the workspace they change, which may be this one.
    fn changes_workspaces(self) -> bool {
        matches!(self, Action::SetGroups | Action::AddWorkspace | Action::HideWorkspace | Action::RelocateWorkspace)
    }
}

/// A validated `team` call.
#[derive(Debug, Default, PartialEq)]
pub struct Call {
    pub action: Option<Action>,
    pub message: String,
    pub target: Option<String>,
    pub workspace: Option<String>,
    pub worktree: Option<String>,
    /// [relocate_workspace] The folder the workspace uses from now on.
    pub folder: Option<String>,
    pub reply: bool,
    /// `None`: a fork in this checkout, a fresh copy elsewhere.
    pub fork: Option<bool>,
    /// [send] The agent profile to start, from the `<agents>` note; `None`
    /// is a copy of the sender.
    pub agent: Option<String>,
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
/// tools does not loop on a rejection; fields that are gone (`profile`,
/// `model`) are ignored. `mode` is refused, with the way to `agent`.
pub fn parse(args: &Value) -> Result<Call, Vec<String>> {
    let o = args.as_object().cloned().unwrap_or_default();
    let mut errs = vec![];
    let action = match opt_str(&mut errs, &o, &["action"]).as_deref() {
        None | Some("send" | "spawn") => Action::Send,
        Some("interrupt") => Action::Interrupt,
        Some("stop") => Action::Stop,
        Some("list") => Action::List,
        Some("set_groups") => Action::SetGroups,
        Some("add_workspace") => Action::AddWorkspace,
        Some("hide_workspace") => Action::HideWorkspace,
        Some("relocate_workspace") => Action::RelocateWorkspace,
        Some(other) => {
            errs.push(format!(
                "action: Input should be 'send', 'interrupt', 'stop', 'list', 'set_groups', 'add_workspace', 'hide_workspace' or 'relocate_workspace'; got '{other}'"
            ));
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
    let fork = match field(&o, &["fork"]) {
        None => None,
        Some(v) => super::lax_bool(v).or_else(|| {
            errs.push("fork: Input should be a valid boolean".into());
            None
        }),
    };
    if field(&o, &["mode"]).is_some() {
        errs.push("mode: There is no mode any more. To start another kind of agent, pass agent='<name>' from the <agents> note; leave it out for a copy of yourself.".into());
    }
    let call = Call {
        action: Some(action),
        message: opt_str(&mut errs, &o, &["message", "task", "instruction", "query"]).unwrap_or_default(),
        target: opt_str(&mut errs, &o, &["target", "session_id", "member_id", "to"]),
        workspace: opt_str(&mut errs, &o, &["workspace"]),
        worktree: opt_str(&mut errs, &o, &["worktree"]),
        folder: opt_str(&mut errs, &o, &["folder"]),
        reply,
        fork,
        agent: opt_str(&mut errs, &o, &["agent"]),
    };
    if matches!(action, Action::Send | Action::Interrupt) && call.message.is_empty() && errs.is_empty() {
        errs.push("message: Field required: what the agent should do".into());
    }
    if matches!(action, Action::Interrupt | Action::Stop) && call.target.is_none() && errs.is_empty() {
        errs.push("target: Field required for this action (a handle such as 'agent#1', or a session id)".into());
    }
    if matches!(action, Action::AddWorkspace | Action::HideWorkspace | Action::RelocateWorkspace) && call.workspace.is_none() && errs.is_empty() {
        errs.push("workspace: Field required for this action (a workspace's name or absolute path; for add_workspace, the folder)".into());
    }
    if action == Action::RelocateWorkspace && call.folder.is_none() && errs.is_empty() {
        errs.push("folder: Field required: the absolute path of the folder the workspace uses from now on".into());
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

/// `in_workspace`: the workspace's name when it is not the sender's own.
fn status_line(link: &Delegation, in_workspace: Option<&str>) -> String {
    let sid = db::codec::api_uuid(&link.session_id);
    let status = match DelegationState::of(link) {
        DelegationState::Working => "working".to_string(),
        DelegationState::Stalled { reason } => format!("stalled: {reason}"),
        DelegationState::Notified { error } => format!("failed: {} (a message retries it)", error.as_deref().unwrap_or("unknown error")),
        DelegationState::Answered => "done (report delivered)".to_string(),
        DelegationState::Stopped => "stopped (a message resumes it)".to_string(),
        DelegationState::HandedOff => "handed off (no report)".to_string(),
    };
    let place = in_workspace.map(|w| format!(" in '{w}'")).unwrap_or_default();
    format!("- {}{place}: {status}; session {sid}", link.handle)
}

/// Whether a link still needs the sender: working, stalled or failed.
fn open(link: &Delegation) -> bool {
    matches!(DelegationState::of(link), DelegationState::Working | DelegationState::Stalled { .. } | DelegationState::Notified { .. })
}

/// The links `list` shows: every open one, oldest first, then the newest
/// [`LIST_FINISHED_MAX`] finished ones, newest first; and how many finished
/// ones it leaves out.
fn pick(links: &[Delegation]) -> (Vec<&Delegation>, Vec<&Delegation>, usize) {
    let (open, finished): (Vec<&Delegation>, Vec<&Delegation>) = links.iter().partition(|l| open(l));
    let hidden = finished.len().saturating_sub(LIST_FINISHED_MAX);
    (open, finished.into_iter().rev().take(LIST_FINISHED_MAX).collect(), hidden)
}

/// The team of `sender`, which runs in `current`: a count per state, the
/// agents still working or failed, and the latest finished ones.
pub async fn describe(pool: &DbPool, sender: &str, current: &str) -> String {
    let links = db::delegations_from(pool, sender).await.unwrap_or_default();
    if links.is_empty() {
        return "No agent works for this session yet.".into();
    }
    let (open, finished, hidden) = pick(&links);
    let failed = open.iter().filter(|l| matches!(DelegationState::of(l), DelegationState::Notified { .. })).count();
    let counts = [(open.len() - failed, "working"), (failed, "failed"), (links.len() - open.len(), "finished")];
    let counts: Vec<String> = counts.iter().filter(|(n, _)| *n > 0).map(|(n, what)| format!("{n} {what}")).collect();
    let mut lines = vec![format!("Your team: {} (handle: status; the workspace when not this one):", counts.join(", "))];
    for (i, link) in open.iter().chain(&finished).enumerate() {
        if i == open.len() {
            lines.push("Finished, newest first:".into());
        }
        let ws = db::get_session(pool, &link.session_id).await.ok().flatten().map(|r| r.workspace).unwrap_or_default();
        let name = if wm::same_path(&ws, current) { None } else { Some(wm::workspace_name(pool, &ws).await) };
        lines.push(status_line(link, name.as_deref()));
    }
    if hidden > 0 {
        lines.push(format!("{hidden} older finished agents are not listed; a message to one by its handle resumes it."));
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
    if sent.other_checkout {
        text.push_str(&format!(" It works in '{}' ({}).", sent.target.name, sent.target.path));
    }
    for note in notes {
        text.push(' ');
        text.push_str(note);
    }
    if sent.reply {
        text.push_str(" Its answer arrives as a message and starts your next turn; do not poll.");
    } else if call.reply {
        text.push_str(" It waits for your report, so this message asks for none: end your turn with your answer or question, and its reply comes as a new message.");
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
        appv3_tools::contract_definition("team").unwrap_or_default()
    }
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let mut call = parse(&args).map_err(|errs| invalid_args("team", &errs))?;
        let current = ctx.workspace.clone().unwrap_or_default();
        // Workspace changes name the workspace to change, which may be this one.
        if !call.action.is_some_and(Action::changes_workspaces) {
            self.drop_fields_naming_here(&mut call, &current).await;
        }
        let err = |e: String| Ok(ToolOutput::failed(format!("Error: {e}")));
        match call.action.unwrap_or(Action::Send) {
            Action::AddWorkspace => match crate::workspace_changes::propose_add(&self.pool, call.workspace.as_deref().unwrap_or_default()).await {
                Err(e) => err(e),
                Ok(None) => Ok(ToolOutput::text("No change: that folder is already a workspace in the sidebar.")),
                Ok(Some(p)) => crate::confirm::ask(ctx, Some(&self.pool), "team", p).await,
            },
            Action::HideWorkspace => match crate::workspace_changes::propose_hide(&self.pool, call.workspace.as_deref().unwrap_or_default()).await {
                Err(e) => err(e),
                Ok(p) => crate::confirm::ask(ctx, Some(&self.pool), "team", p).await,
            },
            Action::RelocateWorkspace => {
                let (ws, folder) = (call.workspace.as_deref().unwrap_or_default(), call.folder.as_deref().unwrap_or_default());
                match crate::workspace_changes::propose_relocate(&self.pool, &current, ws, folder).await {
                    Err(e) => err(e),
                    Ok(p) => crate::confirm::ask(ctx, Some(&self.pool), "team", p).await,
                }
            }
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
                let listed = wm::list(&self.pool, &current, call.workspace.as_deref()).await;
                if call.workspace.is_some() {
                    return listed.map_or_else(err, |text| Ok(ToolOutput::text(text)));
                }
                let reach = listed.unwrap_or_else(|e| format!("Error: {e}"));
                Ok(ToolOutput::text(format!("{}\n\n{reach}", describe(&self.pool, &self.session_id, &current).await)))
            }
            Action::Stop => {
                let (sid, link) = match self.resolve(call.target.as_deref().unwrap_or_default()).await {
                    Ok(r) => r,
                    Err(e) => return err(e),
                };
                let Some(link) = link else { return err(format!("Session {sid} does not work for this session, so it cannot be stopped from here.")) };
                let stopped = delegation::stop_link(&self.pool, &self.session_id, &sid).await;
                let running = crate::manager::find_live_session_serving_session(&sid);
                if let Some(agent) = running.filter(|a| a.is_busy() || a.is_awaiting_question_answer()) {
                    crate::service::interrupt_agent_keeping_goal(&agent, Some(&sid)).await;
                }
                Ok(ToolOutput::text(if stopped {
                    format!("{} stopped. It sends no report. Its work so far is kept: send it a message to resume with its context.", link.handle)
                } else {
                    format!("{} owed you nothing, so there was nothing to stop ({}).", link.handle, status_line(&link, None).trim_start_matches("- "))
                }))
            }
            action @ (Action::Send | Action::Interrupt) => {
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
                // A fork reads this conversation from the prompt cache: worth
                // it here, where it shares the files this conversation read.
                let here = call.workspace.is_none() && call.worktree.is_none();
                // An agent started by name starts fresh: its prompt is not this one's.
                let fork = session_id.is_none() && call.agent.is_none() && call.fork.unwrap_or(here);
                if session_id.is_none() && call.agent.is_some() && call.fork == Some(true) {
                    notes.push("An agent started with `agent` sees only your message, so fork was ignored: put everything it needs in the message.".into());
                }
                // A follow-up goes to the workspace its session runs in.
                let workspace = match &session_id {
                    Some(sid) => db::get_session(&self.pool, sid).await.ok().flatten().map(|r| r.workspace).filter(|w| !wm::same_path(w, &current)).unwrap_or_default(),
                    None => call.workspace.clone().unwrap_or_default(),
                };
                let req = SendRequest {
                    source_session_id: self.session_id.clone(),
                    source_workspace: current,
                    workspace,
                    message: call.message.clone(),
                    session_id,
                    reply: call.reply,
                    delivery: if action == Action::Interrupt { DeliveryMode::StopAndSend } else { DeliveryMode::Steer },
                    worktree: call.worktree.clone(),
                    fork,
                    agent: call.agent.clone(),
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
        let c = parse(&json!({"message": " map it "})).unwrap();
        assert_eq!((c.action, c.message.as_str(), c.reply, c.fork), (Some(Action::Send), "map it", true, None));
        assert_eq!(c.target, None);
    }

    #[test]
    fn agent_picks_a_profile_and_the_old_mode_is_refused_with_the_way_to_it() {
        assert_eq!(parse(&json!({"message": "m"})).unwrap().agent, None);
        assert_eq!(parse(&json!({"message": "m", "agent": " media "})).unwrap().agent.as_deref(), Some("media"));
        for mode in ["full", "review", "explore", "read-only"] {
            let e = parse(&json!({"message": "m", "mode": mode})).unwrap_err();
            assert!(e[0].starts_with("mode: There is no mode any more") && e[0].contains("agent='<name>'"), "{e:?}");
        }
    }

    /// Calls written while agent profiles existed still start an agent.
    #[test]
    fn the_fields_that_are_gone_are_ignored() {
        let c = parse(&json!({"profile": "explorer", "model": "openai:gpt-5", "message": "map it", "fork": "false"})).unwrap();
        assert_eq!((c.message.as_str(), c.fork), ("map it", Some(false)));
        assert!(parse(&json!({"message": "m", "fork": "maybe"})).unwrap_err()[0].starts_with("fork:"));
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
        assert!(parse(&json!({"fork": true})).unwrap_err()[0].starts_with("message: Field required"));
        assert!(parse(&json!({"action": "pause"})).unwrap_err()[0].contains("got 'pause'"));
        assert_eq!(parse(&json!({"action": "set_groups", "workspace": "api"})).unwrap().action, Some(Action::SetGroups));
    }

    #[test]
    fn the_description_names_no_profile_and_no_former_tool() {
        let d = description();
        assert!(d.contains("Start a copy of yourself") && d.contains("fork=false"), "{d}");
        assert!(!d.contains("profile") && !d.contains("ask_lead") && !d.contains("workspace("), "{d}");
    }

    fn link(handle: &str, status: &str) -> Delegation {
        Delegation {
            id: String::new(),
            sender_session_id: String::new(),
            session_id: String::new(),
            handle: handle.into(),
            profile: None,
            status: status.into(),
            detail: None,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    /// A long session's list keeps every agent still owed and only the
    /// latest finished ones.
    #[test]
    fn list_keeps_open_agents_and_only_the_latest_finished() {
        let mut links: Vec<Delegation> = (1..=30).map(|i| link(&format!("agent#{i}"), "answered")).collect();
        links[2] = link("agent#3", "working");
        links[10] = link("agent#11", "notified");
        links[20] = link("agent#21", "stalled");
        links[25] = link("agent#26", "stopped");
        let (open, finished, hidden) = pick(&links);
        let handles = |v: &[&Delegation]| v.iter().map(|l| l.handle.clone()).collect::<Vec<_>>();
        assert_eq!(handles(&open), ["agent#3", "agent#11", "agent#21"]);
        assert_eq!(handles(&finished), ["agent#30", "agent#29", "agent#28", "agent#27", "agent#26"]);
        assert_eq!(hidden, 22);
    }
}
