//! Handing work to another session, the send path behind `team`:
//! a session sends a user prompt to a session it starts (always a delegate:
//! its own copy, `delegation::engine`) or to an existing one, in this
//! workspace or another registered one, and, when it asks for one, gets
//! that session's final answer back as a report.
//!
//! The request row in the target carries `extra.sent_from`, display data
//! only (who sent it, from where). What the target still owes its sender is
//! the link row in `delegations`, moved only by `delegation::state`, so a
//! target paused on a question still replies after a restart.
//!
//! Workspace groups scope who may message whom ([`can_reach`]): Chat reaches
//! and is reached by every workspace, a repository and its worktrees reach
//! each other, and otherwise two workspaces must share a group. Worktrees
//! use their repository's groups. Replies are never scoped: they answer a
//! request that was allowed when it was sent.
//!
//! A send may pick a checkout of the target repository by `worktree`: an
//! existing worktree by name, `main` for the repository's own checkout, or
//! a new name, which creates a managed worktree on branch `oad/<name>`.

use crate::delegation::{
    self,
    state::{AfterTurn, DelegationEvent, Effect, Moved, TurnOutcome},
};
use crate::manager;
use crate::service::{dispatch_user_message, Dispatch, DispatchError};
use crate::session::SessionError;
use appv3_core::settings::settings;
use appv3_db::{self as db, codec, DbPool};
use serde_json::{json, Map, Value};
use std::path::Path;

/// Workspaces a request may pass through before a send is refused.
pub const MAX_HOPS: i64 = 3;
pub const MAX_MESSAGE_CHARS: usize = 100_000;
/// Reply budget in the sender's history.
pub const MAX_REPLY_CHARS: usize = 32_000;
const LIST_WORKSPACES_MAX: usize = 50;
const LIST_SESSIONS_MAX: i64 = 10;

/// A workspace a lead may message: the Chat workspace plus every visible
/// registered repository and worktree.
#[derive(Debug, Clone, PartialEq)]
pub struct Target {
    pub path: String,
    pub name: String,
    /// `chat` | `repo` | `worktree` | `folder` (a subfolder of a checkout)
    pub kind: String,
    pub source_path: Option<String>,
    /// Ids (db form) of the groups its repository is in.
    pub groups: Vec<String>,
}

impl Target {
    /// The repository this workspace belongs to: a worktree's (or
    /// subfolder's) source, else its own path.
    pub fn repo(&self) -> &str {
        match (self.kind.as_str(), self.source_path.as_deref()) {
            ("worktree" | "folder", Some(src)) if !src.is_empty() => src,
            _ => &self.path,
        }
    }
}

fn basename(p: &str) -> String {
    Path::new(p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.to_string())
}

/// The workspaces a lead may message, Chat first.
pub async fn registered_workspaces(pool: &DbPool) -> anyhow::Result<Vec<Target>> {
    let s = settings();
    let chat = s.chat_workspace_root().display().to_string();
    let mut out = vec![Target { path: chat, name: "Chat".into(), kind: "chat".into(), source_path: None, groups: vec![] }];
    let memberships = db::list_group_memberships(pool).await?;
    for row in db::list_visible_coding_workspaces(pool).await? {
        if s.is_chat_workspace(Some(Path::new(&row.path))) {
            continue;
        }
        let name = row.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| basename(&row.path));
        let mut t = Target { path: row.path, name, kind: row.kind, source_path: row.source_path, groups: vec![] };
        t.groups = memberships.iter().filter(|(_, p)| p == t.repo()).map(|(g, _)| g.clone()).collect();
        out.push(t);
    }
    Ok(out)
}

/// Whether a lead in `from` may message `to` (see the module docs). An
/// unregistered `from` is in no group.
pub fn can_reach(targets: &[Target], from: &str, to: &Target) -> bool {
    if to.kind == "chat" {
        return true;
    }
    let Some(src) = targets.iter().find(|t| same_path(&t.path, from)) else { return false };
    src.kind == "chat" || same_path(src.repo(), to.repo()) || src.groups.iter().any(|g| to.groups.contains(g))
}

fn out_of_scope(t: &Target) -> String {
    format!(
        "'{}' does not share a group with this workspace, so you cannot message it. If the human wants them to work together, propose a shared group with team(action='set_groups') (they confirm it).",
        t.name
    )
}

fn looks_like_path(q: &str) -> bool {
    q.starts_with('~') || q.contains('/') || q.contains('\\') || Path::new(q).is_absolute()
}

/// Resolve `query` (a workspace name, case-insensitive, or a path) against
/// the workspaces a lead in `from` may message. A name several workspaces
/// share resolves when only one of them is reachable.
pub fn resolve_in(targets: &[Target], from: &str, query: &str) -> Result<Target, String> {
    let q = query.trim();
    if q.is_empty() {
        return Err("workspace is required. Call team(action='list') to see the workspaces you can message.".into());
    }
    if looks_like_path(q) {
        let resolved = db::resolve_path(q);
        let t = targets.iter().find(|t| t.path == resolved || db::resolve_path(&t.path) == resolved).ok_or_else(|| {
            format!(
                "Workspace '{resolved}' is not registered in OpenAgentd. Ask the human to open it in the app first, or call team(action='list') to see the workspaces you can message."
            )
        })?;
        return if can_reach(targets, from, t) { Ok(t.clone()) } else { Err(out_of_scope(t)) };
    }
    let matches: Vec<&Target> = targets.iter().filter(|t| t.name.eq_ignore_ascii_case(q)).collect();
    let reachable: Vec<&Target> = matches.iter().copied().filter(|t| can_reach(targets, from, t)).collect();
    match reachable.len() {
        1 => Ok(reachable[0].clone()),
        0 if !matches.is_empty() => Err(out_of_scope(matches[0])),
        0 => {
            let names: Vec<&str> = targets.iter().filter(|t| can_reach(targets, from, t)).map(|t| t.name.as_str()).collect();
            Err(format!("No workspace you can message is named '{q}'. Available: {}. Call team(action='list') for paths.", names.join(", ")))
        }
        _ => {
            let paths: Vec<&str> = reachable.iter().map(|t| t.path.as_str()).collect();
            Err(format!("Several workspaces are named '{q}': {}. Pass the path instead.", paths.join(", ")))
        }
    }
}

/// Hop count for a message sent from a session whose newest incoming
/// request carries `latest` (`extra.sent_from`).
pub fn next_hops(latest: Option<&Value>) -> i64 {
    latest.and_then(|v| v.get("hops")).and_then(Value::as_i64).unwrap_or(0).max(0) + 1
}

/// The name a workspace goes by: the one it was given, else its folder's.
pub async fn workspace_name(pool: &DbPool, path: &str) -> String {
    registered_workspaces(pool).await.ok().and_then(|ts| ts.into_iter().find(|t| same_path(&t.path, path)).map(|t| t.name)).unwrap_or_else(|| basename(path))
}

// ── send ─────────────────────────────────────────────────────────────────────

/// How a message reaches a session that is busy (an idle one just starts a
/// turn). The same three ways a user can send while a turn runs.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum DeliveryMode {
    /// The target reads it before its next step.
    #[default]
    Steer,
    /// It waits and starts a turn of its own once the running turn ends.
    Queue,
    /// The running turn is stopped, then the message starts a new turn.
    StopAndSend,
}

impl DeliveryMode {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "steer" => Some(Self::Steer),
            "queue" => Some(Self::Queue),
            "stop_and_send" => Some(Self::StopAndSend),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct SendRequest {
    pub source_session_id: String,
    pub source_workspace: String,
    /// Target workspace name or path.
    pub workspace: String,
    pub message: String,
    /// Continue this top-level session instead of starting one.
    pub session_id: Option<String>,
    pub reply: bool,
    /// How it reaches a busy session (existing sessions only).
    pub delivery: DeliveryMode,
    /// A checkout of the target's repository: an existing worktree's name,
    /// `main` (the repository itself), or a new name to create a worktree.
    pub worktree: Option<String>,
    /// A new delegated session starts with a copy of the sender's
    /// conversation (`delegation::engine::fork_rows`).
    pub fork: bool,
    /// The agent profile a new delegated session runs (`team`'s `agent`);
    /// `None` is a copy of the sender. It is looked up in the workspace the
    /// session works in, and only a profile an agent may start is taken.
    pub agent: Option<String>,
}

/// Delegated sessions one conversation may have working at once, counted
/// over the whole tree of sessions its agents started.
pub const MAX_WORKING_DELEGATES: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Delivery {
    /// A new session started on the message.
    Started,
    /// An idle session started a turn on the message.
    Delivered,
    /// The session is busy or waits on the user; the message runs next.
    Queued,
    /// The session is busy; the message waits for the running turn to end,
    /// then starts a turn of its own.
    Held,
    /// The running turn was stopped and the message started a new one.
    Stopped,
}

#[derive(Debug, Clone)]
pub struct Sent {
    pub target: Target,
    pub session_id: String,
    pub delivery: Delivery,
    /// Set when the send created a worktree: its branch.
    pub created_worktree: Option<CreatedWorktree>,
    /// The session runs in another checkout of the repository the request
    /// named, and the message went there (`target`).
    pub other_checkout: bool,
    /// The sender's name for the session (`explorer#1`).
    pub handle: String,
    /// Whether a report comes back. `false` despite a `reply` request when
    /// the session already waits on the sender's own report
    /// ([`delegation::waits_on`]): that report answers it instead.
    pub reply: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CreatedWorktree {
    pub name: String,
    pub branch: Option<String>,
}

/// Whether two workspace paths name the same folder.
pub fn same_path(a: &str, b: &str) -> bool {
    a == b || db::resolve_path(a) == db::resolve_path(b)
}

/// The name `main` picks a repository's own checkout.
pub const MAIN_CHECKOUT: &str = "main";

fn checkout_matches(t: &Target, name: &str) -> bool {
    let slug = crate::worktrees::worktree_name(name);
    let base = basename(&t.path);
    t.name.eq_ignore_ascii_case(name) || base.eq_ignore_ascii_case(name) || (!slug.is_empty() && base == slug)
}

/// The checkout of `target`'s repository named `name` (see
/// [`SendRequest::worktree`]); creates a worktree when none has the name.
/// `source_workspace` is the sender's folder: a new worktree starts from its
/// HEAD when it is a checkout of the same repository.
async fn resolve_checkout(pool: &DbPool, target: &Target, source_workspace: &str, name: &str) -> Result<(Target, Option<CreatedWorktree>), String> {
    use crate::worktrees as wt;
    let err = |e: anyhow::Error| e.to_string();
    let name = name.trim();
    if target.kind == "chat" {
        return Err("Chat is not a git repository, so it has no worktrees. Omit worktree to message Chat.".into());
    }
    let repo = target.repo().to_string();
    if wt::require_git_repo(Path::new(&repo)).await.is_err() {
        return Err(format!("'{}' is not a git repository, so it cannot have worktrees. Omit worktree to work in that folder instead.", target.name));
    }
    let find = |targets: &[Target]| -> Option<Target> {
        let own: Vec<&Target> = targets.iter().filter(|t| t.kind != "chat" && same_path(t.repo(), &repo)).collect();
        if name.eq_ignore_ascii_case(MAIN_CHECKOUT) {
            return own.iter().find(|t| same_path(&t.path, &repo)).map(|t| (*t).clone());
        }
        own.iter().find(|t| t.kind == "worktree" && checkout_matches(t, name)).map(|t| (*t).clone())
    };
    let targets = registered_workspaces(pool).await.map_err(err)?;
    if let Some(t) = find(&targets) {
        return Ok((t, None));
    }
    // A checkout git knows about but the app has not seen yet (e.g. made
    // with `git worktree add`, or a hidden repository row): register it.
    let entries = wt::list_entries(Path::new(&repo)).await.map_err(|e| e.detail)?;
    let known = entries.iter().find(|(dir, _)| {
        if name.eq_ignore_ascii_case(MAIN_CHECKOUT) {
            return same_path(dir, &repo);
        }
        let base = basename(dir);
        !same_path(dir, &repo) && (base.eq_ignore_ascii_case(name) || base == wt::worktree_name(name))
    });
    if let Some((dir, _)) = known {
        wt::register_workspace(pool, dir).await.map_err(err)?;
        let targets = registered_workspaces(pool).await.map_err(err)?;
        if let Some(t) = targets.into_iter().find(|t| same_path(&t.path, dir)) {
            return Ok((t, None));
        }
    }
    if name.eq_ignore_ascii_case(MAIN_CHECKOUT) {
        return Err(format!("The main checkout of '{}' ({repo}) is not available.", target.name));
    }
    // New worktree, from the sender's HEAD when it works in this repository.
    let same_repo = match wt::placement(Path::new(source_workspace)).await {
        wt::Placement::Repo => same_path(source_workspace, &repo),
        wt::Placement::Worktree { source, .. } | wt::Placement::Folder { source } => same_path(&source, &repo),
    };
    let base = if same_repo { source_workspace.to_string() } else { repo.clone() };
    let slug = wt::worktree_name(name);
    let slug = if slug.is_empty() { "session".to_string() } else { slug };
    let branch = format!("oad/{slug}");
    let info = wt::create_worktree_at(pool, Path::new(&repo), Path::new(&base), Some(&slug), Some(&branch), false).await.map_err(|e| e.detail)?;
    let targets = registered_workspaces(pool).await.map_err(err)?;
    let t = targets.into_iter().find(|t| same_path(&t.path, &info.directory)).ok_or_else(|| format!("Worktree {} was created but is not registered.", info.directory))?;
    Ok((t, Some(CreatedWorktree { name: info.name, branch: info.branch })))
}

/// The checkout at `dir` when it belongs to `target`'s repository (its main
/// checkout or any worktree), as a target; `None` for any other folder.
async fn sibling_checkout(pool: &DbPool, targets: &[Target], target: &Target, dir: &str) -> Option<Target> {
    if target.kind == "chat" || dir.is_empty() {
        return None;
    }
    let repo = target.repo();
    if let Some(t) = targets.iter().find(|t| t.kind != "chat" && same_path(&t.path, dir)) {
        return same_path(t.repo(), repo).then(|| t.clone());
    }
    // A checkout git knows about but the app has not registered yet.
    let source = match crate::worktrees::placement(Path::new(dir)).await {
        crate::worktrees::Placement::Repo => dir.to_string(),
        crate::worktrees::Placement::Worktree { source, .. } | crate::worktrees::Placement::Folder { source } => source,
    };
    if !same_path(&source, repo) {
        return None;
    }
    crate::worktrees::register_workspace(pool, dir).await.ok()?;
    registered_workspaces(pool).await.ok()?.into_iter().find(|t| same_path(&t.path, dir))
}

/// Send `req.message` to a session in another workspace as a user prompt.
pub async fn send(pool: &DbPool, req: SendRequest) -> Result<Sent, String> {
    let err = |e: anyhow::Error| e.to_string();
    if req.message.trim().is_empty() {
        return Err("message must not be blank.".into());
    }
    if req.message.chars().count() > MAX_MESSAGE_CHARS {
        return Err(format!("message is longer than {MAX_MESSAGE_CHARS} characters. Point the other agent at files by absolute path instead of pasting them."));
    }
    let targets = registered_workspaces(pool).await.map_err(err)?;
    // An empty `workspace` is the sender's own folder, registered or not.
    let target = if req.workspace.trim().is_empty() {
        // Work in the sender's own folder needs no group.
        let here = targets.iter().find(|t| same_path(&t.path, &req.source_workspace)).cloned();
        here.unwrap_or_else(|| Target { path: req.source_workspace.clone(), name: basename(&req.source_workspace), kind: "folder".into(), source_path: None, groups: vec![] })
    } else {
        resolve_in(&targets, &req.source_workspace, &req.workspace)?
    };
    let hops = next_hops(db::latest_sent_from(pool, &req.source_session_id).await.map_err(err)?.as_ref());
    if hops > MAX_HOPS {
        return Err(format!("Refused: this request has already been handed on {MAX_HOPS} times, from agent to agent. Do the work here, or report back to the agent that sent it."));
    }
    // A checkout of the same repository is always reachable once the
    // repository is, so `worktree` needs no scope check of its own.
    let mut worktree = req.worktree.as_deref().map(str::trim).filter(|w| !w.is_empty());
    // Models fill in every field: 'main' where there is no repository means
    // that folder itself.
    if worktree.is_some_and(|w| w.eq_ignore_ascii_case(MAIN_CHECKOUT)) {
        let no_repo = target.kind == "chat" || crate::worktrees::require_git_repo(Path::new(target.repo())).await.is_err();
        if no_repo {
            worktree = None;
        }
    }
    let (mut target, created_worktree) = match worktree {
        Some(name) => resolve_checkout(pool, &target, &req.source_workspace, name).await?,
        None => (target, None),
    };
    let mut ws = manager::validate_workspace(&target.path, true)?;
    let source_row = db::get_session(pool, &req.source_session_id).await.map_err(err)?;
    let source_name = targets.iter().find(|t| same_path(&t.path, &req.source_workspace)).map(|t| t.name.clone()).unwrap_or_else(|| basename(&req.source_workspace));
    let mut sent_from = Map::new();
    sent_from.insert("session_id".into(), json!(codec::api_uuid(&req.source_session_id)));
    sent_from.insert("workspace".into(), json!(req.source_workspace));
    sent_from.insert("workspace_name".into(), json!(source_name));
    sent_from.insert("session_title".into(), json!(source_row.as_ref().and_then(|r| r.title.clone())));
    sent_from.insert("reply".into(), json!(req.reply));
    sent_from.insert("hops".into(), json!(hops));
    // Since `v: 3` the request's header says to ask this agent, not the
    // person, and that the reply waits for what the session waits for
    // (`history::workspace_message_header`).
    sent_from.insert("v".into(), json!(4));
    // A busy session's queued request gets a new `created_at` when it is taken
    // up; the Dashboard's clock needs the real one (`db::prompted_at`).
    sent_from.insert("sent_at".into(), json!(codec::now_db()));
    let mut extra = Map::new();
    extra.insert("sent_from".into(), Value::Object(sent_from));

    let source_uuid = codec::parse_uuid(&req.source_session_id);
    let mut other_checkout = false;
    let (sid, existing) = match req.session_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let Some(u) = codec::parse_uuid(raw) else {
                return Err(format!("session_id must be a UUID; got '{raw}'."));
            };
            if req.agent.is_some() {
                return Err("`agent` only picks the agent for a new one: this message goes to an agent that already works. Omit `agent`, or omit `target` to start another.".into());
            }
            if Some(u) == source_uuid {
                return Err("session_id is this session. Message another session or omit session_id to start one.".into());
            }
            let sid = u.to_string();
            let Some(row) = db::get_session(pool, &sid).await.map_err(err)? else {
                return Err(format!("Session {sid} not found. Call team(action='list', workspace='{}') to see its sessions.", target.name));
            };
            // A delegated session takes work only from its own sender.
            if row.parent_session_id.as_deref().is_some_and(|p| codec::parse_uuid(p) != source_uuid) {
                return Err(format!("Session {sid} works for another session. Message that session instead."));
            }
            if !same_path(&row.workspace, &ws) {
                // The session id alone says where the message goes when it
                // runs in another checkout of the repository `workspace`
                // names; a checkout named with `worktree` is kept to.
                match sibling_checkout(pool, &targets, &target, &row.workspace).await {
                    Some(t) if worktree.is_none() => {
                        ws = manager::validate_workspace(&t.path, true)?;
                        target = t;
                        other_checkout = true;
                    }
                    _ => return Err(format!("Session {sid} belongs to workspace '{}', not '{}'.", row.workspace, target.name)),
                }
            }
            (sid, true)
        }
        None => {
            let working = db::count_waiting_delegations_in_tree(pool, &req.source_session_id).await.map_err(err)?;
            if working >= MAX_WORKING_DELEGATES as i64 {
                return Err(format!(
                    "{working} agents already work in this conversation (at most {MAX_WORKING_DELEGATES}). Wait for their reports, or stop one with team(action='stop')."
                ));
            }
            let profile = match req.agent.as_deref() {
                Some(name) => Some(crate::profiles::start_copy(Some(&ws), name, crate::profiles::StartedBy::Agent).await?),
                None => None,
            };
            let (sid, _, forked) = delegation::engine::create_session(pool, &req.source_session_id, &ws, req.reply, req.fork, profile).await.map_err(err)?;
            if let Some(Value::Object(sf)) = extra.get_mut("sent_from") {
                sf.insert("start".into(), json!(if forked { "fork" } else { "copy" }));
            }
            (sid, false)
        }
    };
    let reply = req.reply && !(existing && delegation::waits_on(pool, &sid, &req.source_session_id).await);
    if let Some(Value::Object(sf)) = extra.get_mut("sent_from") {
        sf.insert("reply".into(), json!(reply));
    }

    let agent = match manager::get_or_start_agent_session(&ws, Some(&sid)).await {
        Ok(Some(a)) => a,
        Ok(None) => return Err("No agent is configured, so the other workspace cannot run a session.".into()),
        Err(e) => return Err(e.to_string()),
    };
    // Stop & send: stop the running turn first, outside the lock (as the chat
    // route does), so nothing blocks on the turn winding down. Whether it
    // stopped anything is recorded on the request now, once; the row's
    // model-visible header is never rewritten.
    let mut stopped = false;
    if existing && req.delivery == DeliveryMode::StopAndSend && (agent.is_busy() || agent.is_awaiting_question_answer()) {
        // Stopped first, so the turn it cuts off sends the sender nothing.
        delegation::stop_link(pool, &req.source_session_id, &sid).await;
        crate::service::interrupt_agent_keeping_goal(&agent, Some(&sid)).await;
        stopped = true;
        if let Some(Value::Object(sf)) = extra.get_mut("sent_from") {
            sf.insert("stopped_turn".into(), json!(true));
        }
    }
    // The link is on before the message runs, so a turn that ends at once
    // still finds whom it answers.
    let link = delegation::link(pool, &req.source_session_id, &sid, reply).await.map_err(err)?;
    let hold = req.delivery == DeliveryMode::Queue;
    let delivered: Result<Delivery, String> = async {
        let _g = agent.user_message_lock.lock().await;
        if existing {
            db::cleanup_reverted_tail(pool, &sid).await.map_err(err)?;
        }
        let queue = |extra: Map<String, Value>| {
            let agent = agent.clone();
            let (sid, message) = (sid.clone(), req.message.clone());
            async move {
                let row =
                    if hold { db::save_held_user_message(pool, &sid, &message, Some(extra)).await } else { db::save_queued_user_message(pool, &sid, &message, Some(extra)).await }
                        .map_err(err)?;
                crate::broadcaster::publish_session_activity(&sid, &row.created_at);
                if !agent.is_busy() {
                    agent.activate_queued_user_messages(&sid).await;
                }
                Ok::<Delivery, String>(if hold { Delivery::Held } else { Delivery::Queued })
            }
        };
        if existing && agent.is_busy() && !agent.is_awaiting_question_answer() {
            queue(extra).await
        } else {
            let d = Dispatch {
                content: req.message.clone(),
                session_id: Some(sid.clone()),
                workspace: Some(ws.clone()),
                origin: "workspace".into(),
                extra: Some(extra.clone()),
                ..Default::default()
            };
            Ok(match dispatch_user_message(&agent, d).await {
                Ok(_) if stopped => Delivery::Stopped,
                Ok(_) if existing => Delivery::Delivered,
                Ok(_) => Delivery::Started,
                // Waiting on the user: the message runs once they answer.
                Err(DispatchError::Session(SessionError::QuestionPending(_))) => queue(extra).await?,
                Err(e) => return Err(e.to_string()),
            })
        }
    }
    .await;
    let delivery = match delivered {
        Ok(d) => d,
        Err(e) => {
            delegation::refused(pool, &req.source_session_id, &sid, &e).await;
            return Err(e);
        }
    };
    tracing::info!(
        "workspace_message_sent source_session_id={} target_workspace={} target_session_id={} delivery={:?} reply={} hops={}",
        req.source_session_id,
        ws,
        sid,
        delivery,
        reply,
        hops
    );
    Ok(Sent { target, session_id: sid, delivery, created_worktree, other_checkout, handle: link.handle, reply })
}

// ── list ─────────────────────────────────────────────────────────────────────

/// `action='list'`: the workspaces, or one workspace's recent sessions.
pub async fn list(pool: &DbPool, current_workspace: &str, workspace: Option<&str>) -> Result<String, String> {
    let err = |e: anyhow::Error| e.to_string();
    let targets = registered_workspaces(pool).await.map_err(err)?;
    let Some(q) = workspace.map(str::trim).filter(|q| !q.is_empty()) else {
        let groups = db::list_workspace_groups(pool).await.map_err(|e| e.to_string())?;
        return Ok(render_workspace_list(&targets, &groups, current_workspace));
    };
    let target = resolve_in(&targets, current_workspace, q)?;
    let ws = manager::validate_workspace(&target.path, false)?;
    // The sidebar's order (last message first), so the session an agent picks
    // is the one the user sees on top, not merely the newest created.
    // The sessions the user started, not the agents' own copies.
    let filter = db::SessionListFilter { workspaces: std::slice::from_ref(&ws), sort: db::SessionSort::Activity, top_level_only: true, ..Default::default() };
    let (rows, _, more) = db::list_sessions_page(pool, None, LIST_SESSIONS_MAX, &filter).await.map_err(err)?;
    if rows.is_empty() {
        return Ok(format!("No sessions yet in '{}' ({ws}). Omit session_id to start one.", target.name));
    }
    let mut lines = vec![format!("Recent sessions in '{}' ({ws}), most recently active first (id | title | last active | state):", target.name)];
    for r in rows {
        let id = codec::api_uuid(&r.id);
        let state = match manager::find_live_session(&ws, Some(&id)) {
            Some(s) if s.is_awaiting_question_answer() => "needs input",
            // Waiting on a background command counts: its end report starts a turn.
            Some(s) if s.is_active() => "running",
            _ => "idle",
        };
        let active = r.last_message_at.as_deref().unwrap_or(&r.created_at);
        let active = codec::parse_dt(active).map(|d| d.format("%Y-%m-%d %H:%M UTC").to_string()).unwrap_or_default();
        lines.push(format!("- {id} | {} | {active} | {state}", r.title.clone().filter(|t| !t.is_empty()).unwrap_or_else(|| "Untitled".into())));
    }
    if more {
        lines.push("Older sessions are not listed.".into());
    }
    Ok(lines.join("\n"))
}

/// The workspace list a lead in `current` sees: its groups (with their
/// briefs) and their members, then Chat. In Chat, every group plus the
/// ungrouped workspaces. A workspace in several groups is listed under each.
pub fn render_workspace_list(targets: &[Target], groups: &[db::WorkspaceGroup], current: &str) -> String {
    let src = targets.iter().find(|t| same_path(&t.path, current));
    let in_chat = src.is_some_and(|t| t.kind == "chat");
    let line = |t: &Target| {
        let mut line = format!("- {} — {}", t.name, t.path);
        if t.kind == "worktree" || t.kind == "folder" {
            if let Some(src) = t.source_path.as_deref() {
                let of = targets.iter().find(|x| same_path(&x.path, src)).map(|x| x.name.clone()).unwrap_or_else(|| basename(src));
                line.push_str(&format!(" ({} of {of})", if t.kind == "folder" { "folder" } else { "worktree" }));
            }
        }
        if same_path(&t.path, current) {
            line.push_str(" (current)");
        }
        line
    };
    let mut sections: Vec<(String, Vec<String>)> = vec![];
    let repos: Vec<&Target> = targets.iter().filter(|t| t.kind != "chat").collect();
    for g in groups {
        if !in_chat && !src.is_some_and(|s| s.groups.contains(&g.id)) {
            continue;
        }
        let members: Vec<String> = repos.iter().filter(|t| t.groups.contains(&g.id)).map(|t| line(t)).collect();
        if members.is_empty() {
            continue;
        }
        let head = match g.brief.as_deref().map(str::trim).filter(|b| !b.is_empty()) {
            Some(b) => format!("Group '{}' — {}", g.name, b.replace('\n', " ")),
            None => format!("Group '{}'", g.name),
        };
        sections.push((head, members));
    }
    if in_chat {
        let ungrouped: Vec<String> = repos.iter().filter(|t| t.groups.is_empty()).map(|t| line(t)).collect();
        if !ungrouped.is_empty() {
            sections.push(("Ungrouped:".into(), ungrouped));
        }
    } else if let Some(s) = src.filter(|s| s.groups.is_empty()) {
        let own: Vec<String> = repos.iter().filter(|t| same_path(t.repo(), s.repo())).map(|t| line(t)).collect();
        sections.push(("This repository:".into(), own));
    }
    sections.push(("Always reachable:".into(), targets.iter().filter(|t| t.kind == "chat").map(line).collect()));

    let mut lines = vec!["Workspaces you can message (name — path):".to_string()];
    let total: usize = sections.iter().map(|(_, m)| m.len()).sum();
    let mut shown = 0;
    for (head, members) in sections {
        if shown >= LIST_WORKSPACES_MAX {
            break;
        }
        lines.push(head);
        for m in members.into_iter().take(LIST_WORKSPACES_MAX - shown) {
            lines.push(m);
            shown += 1;
        }
    }
    if total > shown {
        lines.push(format!("… and {} more; pass a path to reach them.", total - shown));
    }
    if !in_chat && src.is_some() {
        lines.push(format!(
            "worktree='<name>' picks a checkout of a repository: an existing worktree, '{MAIN_CHECKOUT}' for the repository itself, or a new name to create a worktree (branch oad/<name>)."
        ));
    }
    if !in_chat && src.is_none_or(|s| s.groups.is_empty()) {
        lines.push(
            "This workspace is in no group, so it can message only Chat and its own worktrees. To work with another repo, propose a shared group with team(action='set_groups')."
                .into(),
        );
    }
    lines.join("\n")
}

// ── replies ──────────────────────────────────────────────────────────────────

/// Trim a reply to the sender's budget, keeping the head and the tail.
pub fn prune_reply(output: &str, session_id: &str) -> String {
    let n = output.chars().count();
    if n <= MAX_REPLY_CHARS {
        return output.to_string();
    }
    let head = crate::util::head_chars(output, MAX_REPLY_CHARS - 1000).trim_end();
    let tail = crate::util::tail_chars(output, 400).trim_start();
    format!("{head}\n\n[... Reply truncated: {n} chars total. The full answer is in session {session_id} ...]\n\n{tail}")
}

/// How the turn that consumed a request ended, as its reply says it.
pub fn reply_status(outcome: TurnOutcome) -> &'static str {
    match outcome {
        TurnOutcome::Completed => "completed",
        TurnOutcome::Stopped => "stopped",
        TurnOutcome::Failed => "error",
    }
}

/// The interim notice for a failed or stopped turn.
pub fn interim_notice(status: &str, workspace_name: &str, error: Option<&str>) -> String {
    match status {
        "stopped" => format!("The session in '{workspace_name}' was stopped before it finished. If it is continued there, its final answer will follow."),
        _ => format!(
            "The session in '{workspace_name}' failed: {}. If it is retried there, its final answer will follow.",
            error.map(|e| e.trim().trim_end_matches('.')).filter(|e| !e.is_empty()).unwrap_or("unknown error")
        ),
    }
}

/// A top-level turn in `session_id` ended: move every link that hands it
/// work (`delegation::state`) and send each sender what its move says.
/// Returns whether a final answer went out (the caller then skips its own
/// "Done" notification; the sender's next turn notifies instead).
///
/// A completed turn while this session's own delegations are still out is
/// not the last one, nor is one while a background command it waits for
/// still runs, or while the report of either waits in its queue: the link
/// stays owed and the turn their reports start answers. One with a message
/// of the sender's still queued answers now and stays owed for that message.
pub async fn on_turn_closed(pool: &DbPool, session_id: &str, turn: TurnOutcome, last_error: Option<&str>) -> bool {
    let links = match db::delegations_to(pool, session_id).await {
        Ok(l) if !l.is_empty() => l,
        Ok(_) => return false,
        Err(e) => {
            tracing::warn!("delegation_links_failed session_id={} error={}", session_id, e);
            return false;
        }
    };
    let outcome = reply_status(turn);
    let target_ws = db::get_session(pool, session_id).await.ok().flatten().map(|r| r.workspace).unwrap_or_default();
    let target_name = workspace_name(pool, &target_ws).await;
    let sid = codec::api_uuid(session_id);
    let own_work = delegation::has_pending_work(pool, session_id).await || delegation::has_queued_own_report(pool, session_id).await;
    let error = last_error.map(str::trim).filter(|e| !e.is_empty()).map(String::from);
    // The newest answer a reply now carries: where the next one starts (`db::owed_answers`).
    let through = db::last_assistant_seq(pool, session_id).await.ok();
    let mut delivered = false;
    for row in links {
        let source = codec::api_uuid(&row.sender_session_id);
        let then = if own_work {
            AfterTurn::OwnWorkOut
        } else if db::has_queued_from(pool, session_id, &source).await.unwrap_or(false) {
            AfterTurn::Queued
        } else {
            AfterTurn::Done
        };
        let event = DelegationEvent::TurnEnded { outcome: turn, then, error: error.clone() };
        // Until its report is queued, the sender still waits for it.
        let _on_the_way = delegation::report::OnTheWay::to(&source);
        let (row, effect) = match delegation::state::transition(pool, &row, &event).await {
            Ok(Moved::To(row, effect)) => (row, effect),
            Ok(Moved::Refused(_) | Moved::Lost) => continue,
            Err(e) => {
                tracing::warn!("delegation_move_failed sender={} session={} error={}", source, sid, e);
                continue;
            }
        };
        let content = match effect {
            Effect::SendFinal => final_reply(pool, &row.sender_session_id, session_id, &sid, &target_name).await,
            Effect::SendInterim => interim_notice(outcome, &target_name, last_error),
            Effect::None | Effect::NotifyStall => continue,
        };
        let mut extra = Map::new();
        extra.insert("from_agent".into(), json!(row.handle));
        extra.insert(
            "reply_from".into(),
            json!({"session_id": sid, "handle": row.handle, "workspace": target_ws, "workspace_name": target_name, "status": outcome, "through": through}),
        );
        if let Err(e) = delegation::report::deliver_agent_message(&source, &content, extra, pool).await {
            tracing::warn!("workspace_message_reply_failed source_session_id={} target_session_id={} error={}", source, sid, e);
            continue;
        }
        delivered |= effect == Effect::SendFinal;
        tracing::info!("workspace_message_replied source_session_id={} target_session_id={} status={}", source, sid, outcome);
    }
    delivered
}

/// The final reply's text: the answers to the sender's requests that its
/// earlier replies did not carry (`db::owed_answers`), else the newest answer.
async fn final_reply(pool: &DbPool, sender: &str, session_id: &str, sid: &str, target_name: &str) -> String {
    let mut owed = db::owed_answers(pool, sender, session_id).await.unwrap_or_else(|e| {
        tracing::warn!("owed_answers_failed session_id={} error={}", sid, e);
        Vec::new()
    });
    if owed.is_empty() {
        owed.extend(db::last_assistant_content(pool, session_id).await.ok().flatten().filter(|s| !s.trim().is_empty()));
    }
    if owed.is_empty() {
        return format!("The session in '{target_name}' finished without a text answer.");
    }
    owed.iter().map(|o| prune_reply(o, sid)).collect::<Vec<_>>().join("\n\n---\n\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn t(path: &str, name: &str, kind: &str) -> Target {
        Target { path: path.into(), name: name.into(), kind: kind.into(), source_path: None, groups: vec![] }
    }

    fn tagged(path: &str, name: &str, groups: &[&str]) -> Target {
        Target { groups: groups.iter().map(|g| g.to_string()).collect(), ..t(path, name, "repo") }
    }

    fn worktree(path: &str, name: &str, of: &Target) -> Target {
        Target { source_path: Some(of.path.clone()), groups: of.groups.clone(), ..t(path, name, "worktree") }
    }

    fn group(id: &str, name: &str, brief: Option<&str>) -> db::WorkspaceGroup {
        db::WorkspaceGroup { id: id.into(), name: name.into(), brief: brief.map(String::from), color: None, created_at: String::new(), updated_at: String::new() }
    }

    #[test]
    fn resolves_by_name_and_path() {
        // From Chat, which reaches every workspace.
        let ts =
            vec![t("/nonexistent/chat", "Chat", "chat"), t("/nonexistent/infra", "infra", "repo"), t("/nonexistent/a/api", "api", "repo"), t("/nonexistent/b/api", "api", "repo")];
        let chat = "/nonexistent/chat";
        assert_eq!(resolve_in(&ts, chat, "INFRA").unwrap().path, "/nonexistent/infra");
        assert_eq!(resolve_in(&ts, chat, "chat").unwrap().kind, "chat");
        assert_eq!(resolve_in(&ts, chat, "/nonexistent/b/api").unwrap().path, "/nonexistent/b/api");
        assert_eq!(resolve_in(&ts, chat, "/nonexistent/b/../a/api").unwrap().path, "/nonexistent/a/api");
        let amb = resolve_in(&ts, chat, "api").unwrap_err();
        assert!(amb.contains("/nonexistent/a/api") && amb.contains("/nonexistent/b/api"), "{amb}");
        assert!(resolve_in(&ts, chat, "web").unwrap_err().contains("Available: Chat, infra, api, api"));
        assert!(resolve_in(&ts, chat, "/nonexistent/web").unwrap_err().contains("not registered"));
        assert!(resolve_in(&ts, chat, "  ").is_err());
    }

    #[test]
    fn groups_scope_who_can_reach_whom() {
        let chat = t("/nonexistent/chat", "Chat", "chat");
        let web = tagged("/nonexistent/web", "web", &["acme"]);
        let api = tagged("/nonexistent/api", "api", &["acme", "shared"]);
        let lib = tagged("/nonexistent/lib", "lib", &["shared"]);
        let solo = t("/nonexistent/solo", "solo", "repo");
        let web_wt = worktree("/nonexistent/wt/web-1", "web-1", &web);
        let solo_wt = worktree("/nonexistent/wt/solo-1", "solo-1", &solo);
        let ts = vec![chat.clone(), web.clone(), api.clone(), lib.clone(), solo.clone(), web_wt.clone(), solo_wt.clone()];
        let reach = |from: &Target, to: &Target| can_reach(&ts, &from.path, to);
        // Chat is the hub, both ways.
        for x in &ts {
            assert!(reach(&chat, x) && reach(x, &chat), "{}", x.name);
        }
        // A shared group, and only a shared group, connects repositories.
        assert!(reach(&web, &api) && reach(&api, &web));
        assert!(reach(&api, &lib) && !reach(&web, &lib) && !reach(&lib, &web));
        assert!(!reach(&web, &solo) && !reach(&solo, &web));
        // Worktrees follow their repository; a repository reaches its own checkouts.
        assert!(reach(&web_wt, &api) && reach(&api, &web_wt) && reach(&web, &web_wt));
        assert!(reach(&solo, &solo_wt) && reach(&solo_wt, &solo) && !reach(&solo_wt, &web));
        // An unregistered source reaches only Chat.
        assert!(can_reach(&ts, "/nonexistent/elsewhere", &chat) && !can_reach(&ts, "/nonexistent/elsewhere", &web));

        let e = resolve_in(&ts, &web.path, "lib").unwrap_err();
        assert!(e.contains("does not share a group"), "{e}");
        assert!(resolve_in(&ts, &web.path, "/nonexistent/solo").unwrap_err().contains("does not share a group"));
        let e = resolve_in(&ts, &web.path, "nope").unwrap_err();
        assert!(e.contains("Available: Chat, web, api, web-1"), "{e}");
        // A shared name resolves to the one copy this workspace can reach.
        let other_api = t("/nonexistent/other/api", "api", "repo");
        let ts2 = [ts.clone(), vec![other_api]].concat();
        assert_eq!(resolve_in(&ts2, &web.path, "api").unwrap().path, api.path);
        assert!(resolve_in(&ts2, &chat.path, "api").unwrap_err().contains("Several workspaces"));
    }

    #[test]
    fn list_shows_groups_with_briefs() {
        let chat = t("/nonexistent/chat", "Chat", "chat");
        let web = tagged("/nonexistent/web", "web", &["acme"]);
        let api = tagged("/nonexistent/api", "api", &["acme", "shared"]);
        let lib = tagged("/nonexistent/lib", "lib", &["shared"]);
        let solo = t("/nonexistent/solo", "solo", "repo");
        let solo_wt = worktree("/nonexistent/wt/solo-1", "solo-1", &solo);
        let ts = vec![chat, web, api, lib, solo, solo_wt];
        let gs = vec![group("acme", "acme", Some("web = frontend\napi = backend")), group("shared", "shared", None)];

        let from_web = render_workspace_list(&ts, &gs, "/nonexistent/web");
        assert_eq!(
            from_web,
            "Workspaces you can message (name — path):\n\
             Group 'acme' — web = frontend api = backend\n\
             - web — /nonexistent/web (current)\n\
             - api — /nonexistent/api\n\
             Always reachable:\n\
             - Chat — /nonexistent/chat\n\
             worktree='<name>' picks a checkout of a repository: an existing worktree, 'main' for the repository itself, or a new name to create a worktree (branch oad/<name>)."
        );
        let from_api = render_workspace_list(&ts, &gs, "/nonexistent/api");
        assert!(from_api.contains("Group 'shared'\n- api — /nonexistent/api (current)\n- lib — /nonexistent/lib"), "{from_api}");

        let from_solo = render_workspace_list(&ts, &gs, "/nonexistent/solo");
        assert!(!from_solo.contains("Group '"), "{from_solo}");
        assert!(from_solo.contains("This repository:\n- solo — /nonexistent/solo (current)\n- solo-1 — /nonexistent/wt/solo-1 (worktree of solo)"), "{from_solo}");
        assert!(from_solo.ends_with("propose a shared group with team(action='set_groups')."), "{from_solo}");

        let from_chat = render_workspace_list(&ts, &gs, "/nonexistent/chat");
        assert!(from_chat.contains("Group 'acme'") && from_chat.contains("Group 'shared'"), "{from_chat}");
        assert!(from_chat.contains("Ungrouped:\n- solo — /nonexistent/solo\n- solo-1"), "{from_chat}");
        assert!(from_chat.contains("- Chat — /nonexistent/chat (current)") && !from_chat.contains("in no group"), "{from_chat}");
    }

    #[test]
    fn hops_count_up_from_the_latest_request() {
        assert_eq!(next_hops(None), 1);
        assert_eq!(next_hops(Some(&json!({"hops": 2}))), 3);
        assert_eq!(next_hops(Some(&json!({}))), 1);
    }

    #[test]
    fn a_turn_ends_as_the_outcome_its_senders_are_told() {}

    #[test]
    fn reply_texts() {
        assert_eq!(reply_status(TurnOutcome::Completed), "completed");
        assert_eq!(reply_status(TurnOutcome::Stopped), "stopped");
        assert_eq!(reply_status(TurnOutcome::Failed), "error");
        assert!(interim_notice("error", "infra", Some("rate limited")).contains("failed: rate limited"));
        assert!(interim_notice("error", "infra", Some("Set the key.")).contains("failed: Set the key. If it"));
        assert!(interim_notice("error", "infra", None).contains("unknown error"));
        assert!(interim_notice("stopped", "infra", None).contains("was stopped"));
        let long = "x".repeat(MAX_REPLY_CHARS + 10);
        let p = prune_reply(&long, "sid");
        assert!(p.contains("Reply truncated") && p.chars().count() < MAX_REPLY_CHARS + 200);
        assert_eq!(prune_reply("short", "sid"), "short");
    }
}
