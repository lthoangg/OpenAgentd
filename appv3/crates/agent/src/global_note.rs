//! How a session is given the global instructions (`~/.agents/AGENTS.md`):
//! a hidden, pinned `<global_instructions>` note in its history, never the
//! system prompt.
//!
//! The system prompt then holds no text of the user's, so every user's
//! sessions share it. The note names no path. It is saved once, with the
//! history, before the first message a turn sends after the file has text:
//! an edit to the file reaches the next session, never a running one, and
//! a session from before notes existed gets it on its next turn. A fork
//! copies it with the conversation; an undo and compaction keep it.

use crate::hooks::basic::{global_instructions_path, read_instructions_file};
use appv3_db::{self as db, DbPool, NewMessage};
use serde_json::{json, Map};

pub use appv3_db::GLOBAL_INSTRUCTIONS_KEY;

/// The note holding the global instructions `body`.
pub fn text(body: &str) -> String {
    format!("<global_instructions>\n{body}\n</global_instructions>")
}

/// Save the note unless the session has one or the file has no text.
/// `Ok(true)` when a note was saved.
pub async fn ensure(pool: &DbPool, sid: &str) -> anyhow::Result<bool> {
    if db::newest_global_instructions_note(pool, sid).await?.is_some() {
        return Ok(false);
    }
    let body = tokio::task::spawn_blocking(|| read_instructions_file(&global_instructions_path())).await?;
    if body.is_empty() {
        return Ok(false);
    }
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert(GLOBAL_INSTRUCTIONS_KEY.into(), json!(true));
    let note = NewMessage { kind: Some(db::kind::NOTE.into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user(text(&body)) };
    db::save_message(pool, sid, note).await?;
    tracing::info!("global_instructions_note_saved session_id={} chars={}", sid, body.chars().count());
    Ok(true)
}
