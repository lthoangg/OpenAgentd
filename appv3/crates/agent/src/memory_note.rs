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
//! message, one from before notes existed on its next turn. A fork copies
//! its sender's note with the conversation. Pages saved later reach the
//! next session; the agent knows what it just saved from the conversation.

use appv3_db::{self as db, DbPool, NewMessage};
use appv3_memory::BlockStats;
use serde_json::{json, Map, Value};

pub use appv3_db::MEMORY_NOTE_KEY;

/// Save the session's memory note unless it has one, or memory is empty.
/// `Ok(true)` when a note was saved.
pub async fn ensure(pool: &DbPool, sid: &str) -> anyhow::Result<bool> {
    if db::has_memory_note(pool, sid).await? {
        return Ok(false);
    }
    // Reads every memory page; keep that disk walk off the async worker.
    let block = tokio::task::spawn_blocking(appv3_memory::memory_block).await?;
    if block.stats.pages == 0 {
        return Ok(false);
    }
    db::save_message(pool, sid, note(block.text, &block.stats)).await?;
    tracing::info!(
        "memory_note_saved session_id={} chars={} pages={} truncated={:?} left_out={}",
        sid,
        block.stats.chars,
        block.stats.pages,
        block.stats.truncated,
        block.stats.left_out
    );
    Ok(true)
}

/// A hidden, pinned note holding `text`, with what it holds in `extra`.
fn note(text: String, stats: &BlockStats) -> NewMessage {
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert(MEMORY_NOTE_KEY.into(), serde_json::to_value(stats).unwrap_or(Value::Null));
    NewMessage { kind: Some(db::kind::NOTE.into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user(text) }
}

/// What the newest memory note in `extra`s holds (telemetry), if any.
pub fn stats_in<'a>(extras: impl DoubleEndedIterator<Item = Option<&'a Map<String, Value>>>) -> Option<BlockStats> {
    extras.rev().flatten().find_map(|e| e.get(MEMORY_NOTE_KEY)).and_then(|v| serde_json::from_value(v.clone()).ok())
}
