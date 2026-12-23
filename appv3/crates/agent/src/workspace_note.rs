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
//!
//! The project's `AGENTS.md` rides along as a hidden `<project_instructions>`
//! note right after the first
//! `<workspace>` note, and again after a move to another repository. A
//! move within the repository (a worktree) keeps what was said. Chat has
//! no project instructions. The note is part of the history, so it is
//! written once and only ever followed by later messages: the cached
//! prompt prefix holds across turns, restarts and edits to the file.
//! The workspace's files follow it the same way (`crate::workspace_files`).

use appv3_core::machine::Machine;
use appv3_db::{self as db, DbPool, NewMessage};
use serde_json::{json, Map, Value};
use std::path::Path;

pub use appv3_db::{PROJECT_INSTRUCTIONS_KEY, WORKSPACE_NOTE_KEY};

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
        let workspace = if workspace.is_empty() { String::new() } else { appv3_tools::paths::resolve(Path::new(workspace)).display().to_string() };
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
    let chat = is_chat(to);
    // The note to save, and whether the project's instructions and files go with it.
    let (text, project) = match (&state, &event) {
        (_, AnnounceEvent::Inherit { .. }) => (None, false),
        (Announcement::Unannounced, AnnounceEvent::Sync { .. }) => (Some(first_note(to, chat)), !chat),
        (Announcement::Announced { path: from }, AnnounceEvent::Sync { .. }) => {
            let same = same_repo(from, to).await;
            (Some(moved_note(from, to, same, chat)), !chat && !same)
        }
    };
    let mut notes: Vec<NewMessage> = text.map(|text| note(WORKSPACE_NOTE_KEY, to, text)).into_iter().collect();
    if project {
        if let Some((source, body)) = project_instructions(Path::new(to)) {
            let replaces = matches!(state, Announcement::Announced { .. });
            notes.push(note(PROJECT_INSTRUCTIONS_KEY, to, instructions_note(source, &body, replaces)));
        }
        let root = Path::new(to).to_path_buf();
        if let Ok(Some(files)) = tokio::task::spawn_blocking(move || crate::workspace_files::note(&root)).await {
            notes.push(note(crate::workspace_files::WORKSPACE_FILES_KEY, to, files));
        }
    }
    let moved = db::move_announced_workspace(pool, sid, state.path(), to, notes).await?;
    if moved {
        tracing::info!("workspace_announced session_id={} from={} event={} to={}", sid, AnnouncementMachine::state_kind(&state), AnnouncementMachine::event_kind(&event), to);
    }
    Ok(moved)
}

/// A hidden, pinned note marked with `key` (naming `workspace`).
fn note(key: &str, workspace: &str, text: String) -> NewMessage {
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert(key.into(), json!(workspace));
    NewMessage { kind: Some(db::kind::NOTE.into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user(text) }
}

/// Where a project's instructions may be, in the order they are looked for.
/// `CLAUDE.md` comes last: it is read only when neither `AGENTS.md` file
/// has text.
const INSTRUCTION_FILES: [&str; 3] = ["AGENTS.md", ".agents/AGENTS.md", "CLAUDE.md"];

/// `workspace`'s instructions file (its name from the root) and text: the
/// first that has any. The global `AGENTS.md` is never one of them (a
/// workspace at `~` holds it): its own note has it (`crate::global_note`).
pub fn project_instructions(workspace: &Path) -> Option<(&'static str, String)> {
    let global = crate::hooks::basic::global_instructions_path();
    INSTRUCTION_FILES.into_iter().find_map(|name| {
        let path = workspace.join(name);
        if crate::hooks::basic::same_file(&path, &global) {
            return None;
        }
        let text = crate::hooks::basic::read_instructions_file(&path);
        (!text.is_empty()).then_some((name, text))
    })
}

/// The note holding a project's instructions. After a move to another
/// repository it says the earlier ones no longer apply.
pub fn instructions_note(source: &str, body: &str, replaces: bool) -> String {
    let lead = if replaces { "These replace any project instructions given earlier in this conversation.\n\n" } else { "" };
    format!("<project_instructions source=\"{source}\">\n{lead}{body}\n</project_instructions>")
}

/// A tool row's meta key recording the folder rules its result carries: the
/// workspace-relative `AGENTS.md` paths appended to the content, in order.
/// The conversation's "shown" decision reads the rows' records, not result
/// text (`agent::agent::dispatch`).
pub const NESTED_RULES_EXTRA: &str = "nested_rules";

/// A tool row's meta key recording how many bytes of folder rules its
/// content ends with (the separator included), written with
/// [`NESTED_RULES_EXTRA`]: the API shows a result without the rules the
/// model reads.
pub const NESTED_RULES_BYTES_EXTRA: &str = "nested_rules_bytes";

/// The content without the folder rules the row's meta records as appended,
/// if and only if the content really ends with what the record says: only
/// `read` and successful `patch` results carry rules, and a row without the
/// record — or one whose content and record disagree — is returned as it is.
pub fn content_without_nested_rules<'a>(content: &'a str, extra: Option<&Value>) -> &'a str {
    let Some(n) = extra.and_then(|e| e.get(NESTED_RULES_BYTES_EXTRA)).and_then(Value::as_u64).map(|n| n as usize) else {
        return content;
    };
    if n == 0 || n > content.len() {
        return content;
    }
    let cut = content.len() - n;
    // The appended rules always start with the separator and a block: a
    // mismatch means the record and the content disagree, and the content
    // is shown as it is.
    if !content[cut..].starts_with("\n\n<project_instructions") {
        return content;
    }
    &content[..cut]
}

pub(crate) fn is_chat(path: &str) -> bool {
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
