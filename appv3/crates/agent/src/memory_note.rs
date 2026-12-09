//! How a session is shown memory: a hidden, pinned `<openagentd_memory>`
//! note in its history, written once.
//!
//! The system prompt holds only the memory rules, the same bytes in every
//! session, so the cached prefix is shared across sessions. The block of
//! pages sits in a note instead, saved with the history before the first
//! message a turn sends after it: a restart, an evicted session or an edit
//! to a page never changes what was sent, so the prompt cache holds.
//!
//! A session gets the note on the first turn that finds memory holding
//! something (pinned pages or a page list): a new session before its first
//! message, one from before notes existed on its next turn. Pages about the
//! session's folder (`workspaces:` frontmatter, [`appv3_memory::folder`])
//! are in it in full. A move to another repository adds a note with that
//! repository's pages once it has any. A fork copies its sender's notes
//! with the conversation. Pages saved later reach the next session; the
//! agent knows what it just saved from the conversation.

use appv3_db::{self as db, DbPool, NewMessage};
use appv3_memory::BlockStats;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub use appv3_db::MEMORY_NOTE_KEY;

/// `extra.memory_note`: what the note holds, and the repository it was
/// written for.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
struct Record {
    #[serde(flatten)]
    stats: BlockStats,
    #[serde(default)]
    repo: String,
}

/// The folders a session in `workspace` gets pages about: the workspace,
/// and for a worktree its main checkout, so a page about a repository
/// shows in every checkout of it.
async fn folders(workspace: &str) -> (Vec<PathBuf>, String) {
    if workspace.is_empty() {
        return (vec![], String::new());
    }
    let workspace = appv3_tools::paths::resolve(Path::new(workspace));
    let repo = crate::workspace_note::repo_of(&workspace.display().to_string()).await;
    let mut folders = vec![workspace.clone()];
    if repo != workspace {
        folders.push(repo.clone());
    }
    (folders, repo.display().to_string())
}

/// Save the session's memory note unless it has one or memory is empty;
/// after a move to another repository, a note with that repository's
/// pages. `Ok(true)` when a note was saved.
pub async fn ensure(pool: &DbPool, sid: &str, workspace: &str) -> anyhow::Result<bool> {
    let newest = db::newest_memory_note(pool, sid).await?;
    let (folders, repo) = folders(workspace).await;
    let record = newest.map(|v| serde_json::from_value::<Record>(v).unwrap_or_default());
    if record.as_ref().is_some_and(|r| r.repo == repo || repo.is_empty()) {
        return Ok(false);
    }
    let first = record.is_none();
    // Reads every memory page; keep that disk walk off the async worker.
    let (text, stats) = if first {
        let block = tokio::task::spawn_blocking(move || appv3_memory::memory_block_for(&folders)).await?;
        if block.stats.pages == 0 {
            return Ok(false);
        }
        (block.text, block.stats)
    } else {
        // A move to another repository: only the pages about it.
        let root = appv3_memory::global_memory_root();
        let pages = tokio::task::spawn_blocking(move || appv3_memory::folder::folder_pages(&root, &folders)).await?;
        let text = if pages.is_empty() {
            String::new()
        } else {
            format!("<openagentd_memory>\nMemory pages about `{workspace}`, where you work now:\n{}</openagentd_memory>", appv3_memory::folder::folder_xml(&pages))
        };
        let stats = BlockStats { chars: text.chars().count(), pages: pages.len(), folder_pages: pages.len(), ..Default::default() };
        (text, stats)
    };
    if text.is_empty() {
        // Nothing about this repository (yet): checked again next turn.
        return Ok(false);
    }
    let record = Record { stats, repo };
    db::save_message(pool, sid, note(text, &record)).await?;
    tracing::info!(
        "memory_note_saved session_id={} first={} chars={} pages={} folder_pages={} truncated={:?} left_out={}",
        sid,
        first,
        record.stats.chars,
        record.stats.pages,
        record.stats.folder_pages,
        record.stats.truncated,
        record.stats.left_out
    );
    Ok(true)
}

/// A hidden, pinned note holding `text`.
fn note(text: String, record: &Record) -> NewMessage {
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert(MEMORY_NOTE_KEY.into(), serde_json::to_value(record).unwrap_or(Value::Null));
    NewMessage { kind: Some(db::kind::NOTE.into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user(text) }
}

/// What the newest memory note in `extras` holds (telemetry), if any.
pub fn stats_in<'a>(extras: impl DoubleEndedIterator<Item = Option<&'a Map<String, Value>>>) -> Option<BlockStats> {
    extras.rev().flatten().find_map(|e| e.get(MEMORY_NOTE_KEY)).and_then(|v| serde_json::from_value::<Record>(v.clone()).ok()).map(|r| r.stats)
}
