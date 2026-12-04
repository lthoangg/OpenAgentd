//! Where the agent is told it works (`appv3/AGENTS.md` → State machines).
//!
//! The system prompt names no workspace. A hidden, pinned `<workspace>`
//! note in the conversation does, and a later note says so when the
//! workspace changes: a member on another checkout, a fork, a relocated
//! repository, a message sent from another folder. A session's prompt
//! therefore stays the same bytes wherever it works, and lead, member and
//! fork learn their workspace the same way.
//!
//! `chat_sessions.announced_workspace` holds the path the last note named
//! (NULL: none yet). [`Announcement`] is the state it encodes, and
//! [`transition`] its only writer, which saves the note in the same
//! transaction (a test scans the crate for any other write).

use appv3_core::machine::Machine;
use appv3_db::{self as db, DbPool, NewMessage};
use serde_json::{json, Map};
use std::path::Path;

pub use appv3_db::WORKSPACE_NOTE_KEY;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Announcement {
    /// No note yet: a new session, or one from before notes existed.
    Unannounced,
    /// The last note named `path`.
    Announced { path: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AnnounceEvent {
    /// The session is about to work in `workspace` (resolved, see
    /// [`AnnounceEvent::sync`]). Refused when there is nothing new to say:
    /// no workspace, or the one the last note named.
    Sync { workspace: String },
    /// A fork starts with its sender's conversation, notes included, so it
    /// was told what its sender was told.
    Inherit { path: String },
}

impl AnnounceEvent {
    /// [`AnnounceEvent::Sync`] for a session's stored workspace, in the
    /// resolved form the tools run in.
    pub fn sync(workspace: &str) -> Self {
        let workspace = if workspace.is_empty() { String::new() } else { appv3_tools::denied::resolve(Path::new(workspace)).display().to_string() };
        AnnounceEvent::Sync { workspace }
    }
}

pub struct AnnouncementMachine;

impl Machine for AnnouncementMachine {
    const NAME: &'static str = "workspace_announcement";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] =
        &[("unannounced", "sync", "announced"), ("announced", "sync", "announced"), ("unannounced", "inherit", "announced")];
    type State = Announcement;
    type Event = AnnounceEvent;

    fn state_kind(s: &Announcement) -> &'static str {
        match s {
            Announcement::Unannounced => "unannounced",
            Announcement::Announced { .. } => "announced",
        }
    }

    fn event_kind(e: &AnnounceEvent) -> &'static str {
        match e {
            AnnounceEvent::Sync { .. } => "sync",
            AnnounceEvent::Inherit { .. } => "inherit",
        }
    }

    fn step(s: &Announcement, e: &AnnounceEvent) -> Option<Announcement> {
        use AnnounceEvent as E;
        use Announcement as S;
        match (s, e) {
            (_, E::Sync { workspace }) if workspace.is_empty() => None,
            (S::Announced { path }, E::Sync { workspace }) if crate::workspace_messages::same_path(path, workspace) => None,
            (S::Unannounced | S::Announced { .. }, E::Sync { workspace }) => Some(S::Announced { path: workspace.clone() }),
            (S::Unannounced, E::Inherit { path }) if !path.is_empty() => Some(S::Announced { path: path.clone() }),
            _ => None,
        }
    }
}

impl Announcement {
    /// The state the row encodes.
    pub fn of(row: &db::ChatSession) -> Announcement {
        match row.announced_workspace.as_deref().filter(|p| !p.is_empty()) {
            Some(path) => Announcement::Announced { path: path.to_string() },
            None => Announcement::Unannounced,
        }
    }

    fn path(&self) -> Option<&str> {
        match self {
            Announcement::Unannounced => None,
            Announcement::Announced { path } => Some(path),
        }
    }
}

/// Move session `sid` by `event`, saving the note the move calls for with
/// the column. `Ok(false)` when there is nothing to say (the machine
/// refused, or another caller moved it first).
pub async fn transition(pool: &DbPool, sid: &str, event: AnnounceEvent) -> anyhow::Result<bool> {
    let Some(row) = db::get_session(pool, sid).await? else { return Ok(false) };
    let state = Announcement::of(&row);
    let Some(next) = AnnouncementMachine::step(&state, &event) else { return Ok(false) };
    let to = next.path().unwrap_or_default();
    let text = match (&state, &event) {
        (_, AnnounceEvent::Inherit { .. }) => None,
        (Announcement::Unannounced, AnnounceEvent::Sync { .. }) => Some(first_note(to, is_chat(to))),
        (Announcement::Announced { path: from }, AnnounceEvent::Sync { .. }) => Some(moved_note(from, to, same_repo(from, to).await, is_chat(to))),
    };
    let note = text.map(|text| {
        let mut extra = Map::new();
        extra.insert("hidden_from_user".into(), json!(true));
        extra.insert("hidden_from_summary".into(), json!(true));
        extra.insert(WORKSPACE_NOTE_KEY.into(), json!(to));
        NewMessage { kind: Some(db::kind::NOTE.into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user(text) }
    });
    let moved = db::move_announced_workspace(pool, sid, state.path(), to, note).await?;
    if moved {
        tracing::info!("workspace_announced session_id={} from={} event={} to={}", sid, AnnouncementMachine::state_kind(&state), AnnouncementMachine::event_kind(&event), to);
    }
    Ok(moved)
}

fn is_chat(path: &str) -> bool {
    appv3_core::settings::settings().workspace_mode(Some(Path::new(path))) == "chat"
}

/// Said in Chat, which runs the coding prompt too.
const CHAT_LINE: &str = "This is a Chat session, not a project: help with whatever the user asks. The root is the user's Chat folder (by default their home directory), not a repository to explore, test, or follow conventions for, unless the user points you at files in it.";

/// The first note a session gets.
pub fn first_note(workspace: &str, chat: bool) -> String {
    let chat = if chat { format!("\n{CHAT_LINE}") } else { String::new() };
    format!("<workspace>\nYour workspace root is `{workspace}`. Your tools run there.{chat}\n</workspace>")
}

/// The note a session gets when it works in `to` after a note named `from`.
pub fn moved_note(from: &str, to: &str, same_repo: bool, chat: bool) -> String {
    let body = if same_repo {
        format!("Your workspace is now `{to}`, another checkout (git worktree) of the same repository as `{from}`. Read, edit and run commands in `{to}`; earlier mentions of `{from}` name the other checkout, so leave it to the agents working in it.")
    } else {
        format!("Your workspace is now `{to}` (before: `{from}`). Read, edit and run commands in `{to}`; earlier mentions of `{from}` name the old location.")
    };
    let chat = if chat { format!("\n{CHAT_LINE}") } else { String::new() };
    format!("<workspace>\n{body}{chat}\n</workspace>")
}

async fn same_repo(a: &str, b: &str) -> bool {
    repo_of(a).await == repo_of(b).await
}

/// The main checkout a repository's checkout belongs to (a folder that is
/// no checkout's top is its own).
pub(crate) async fn repo_of(path: &str) -> std::path::PathBuf {
    use crate::worktrees::{canonical, placement, Placement};
    match placement(Path::new(path)).await {
        Placement::Worktree { source, .. } => canonical(Path::new(&source)),
        Placement::Repo | Placement::Folder { .. } => canonical(Path::new(path)),
    }
}

#[cfg(test)]
mod tests;
