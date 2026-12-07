//! The files a turn changed, kept as `extra.changed_files` on its newest
//! assistant row. A turn here is what the transcript shows as one: the rows
//! after its newest prompt. The prompt's `extra.snapshot` (the workspace
//! before it) is where the comparison starts; `agent::turn_files` compares.

use crate::codec::{db_id, json_col, json_db};
use crate::pool::DbPool;
use crate::queries::sessions::bump_history_revision;
use anyhow::Result;
use serde_json::{Map, Value};

/// The turn's prompt: the newest `chat` user row, as `(seq, snapshot)`.
/// `None` when the session has no prompt; the snapshot is `None` when that
/// prompt has none (a chat workspace, or git was missing).
pub async fn turn_prompt_snapshot(pool: &DbPool, session_id: &str) -> Result<Option<(i64, Option<String>)>> {
    let row: Option<(i64, Option<String>)> =
        sqlx::query_as("SELECT seq, extra FROM session_messages WHERE session_id = ? AND role = 'user' AND kind = 'chat' ORDER BY seq DESC, id DESC LIMIT 1")
            .bind(db_id(session_id))
            .fetch_optional(pool)
            .await?;
    Ok(row.map(|(seq, extra)| {
        let snapshot = json_col(extra.as_deref()).and_then(|e| e.get("snapshot")?.as_str().filter(|s| !s.is_empty()).map(str::to_string));
        (seq, snapshot)
    }))
}

/// Whether a tool ran after `after_seq`: a turn that ran none changed nothing.
pub async fn has_tool_rows_after(pool: &DbPool, session_id: &str, after_seq: i64) -> Result<bool> {
    let row: Option<(i64,)> = sqlx::query_as("SELECT 1 FROM session_messages WHERE session_id = ? AND role = 'tool' AND seq > ? LIMIT 1")
        .bind(db_id(session_id))
        .bind(after_seq)
        .fetch_optional(pool)
        .await?;
    Ok(row.is_some())
}

/// Set `extra.changed_files` on the newest assistant row after `after_seq`;
/// `false` when there is none. The history revision moves, so a client's
/// cached history (read by revision) picks the list up.
pub async fn set_turn_changed_files(pool: &DbPool, session_id: &str, after_seq: i64, files: &Value) -> Result<bool> {
    let row: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT id, extra FROM session_messages WHERE session_id = ? AND role = 'assistant' AND seq > ? ORDER BY seq DESC, id DESC LIMIT 1")
            .bind(db_id(session_id))
            .bind(after_seq)
            .fetch_optional(pool)
            .await?;
    let Some((id, extra)) = row else { return Ok(false) };
    let mut extra = match json_col(extra.as_deref()) {
        Some(Value::Object(m)) => m,
        _ => Map::new(),
    };
    extra.insert("changed_files".into(), files.clone());
    sqlx::query("UPDATE session_messages SET extra = ? WHERE id = ?").bind(json_db(Some(&Value::Object(extra)))).bind(&id).execute(pool).await?;
    bump_history_revision(pool, session_id, false).await?;
    Ok(true)
}
