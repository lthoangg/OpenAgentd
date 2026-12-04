//! Copies of `session_messages` rows into another session (a fork).

use crate::codec::{db_id, new_id};
use crate::models::{SessionMessage, SEQ_STEP};
use crate::pool::DbPool;
use anyhow::Result;

/// Insert copies of `rows` into the empty session `session_id`, in their
/// order, as one transaction: each gets a new id and the next `seq`, and
/// keeps its role, content, calls, extra, kind, pin and time (a fork's first
/// request then carries the same bytes as its source's last one).
pub async fn insert_message_copies(pool: &DbPool, session_id: &str, rows: &[SessionMessage]) -> Result<()> {
    let sid = db_id(session_id);
    let mut tx = pool.begin().await?;
    for (i, r) in rows.iter().enumerate() {
        sqlx::query(
            "INSERT INTO session_messages (id, session_id, role, content, reasoning_content, tool_calls, tool_call_id, name, extra, created_at, seq, kind, pinned) \
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(new_id())
        .bind(&sid)
        .bind(&r.role)
        .bind(&r.content)
        .bind(&r.reasoning_content)
        .bind(&r.tool_calls)
        .bind(&r.tool_call_id)
        .bind(&r.name)
        .bind(&r.extra)
        .bind(&r.created_at)
        .bind((i as i64 + 1) * SEQ_STEP)
        .bind(&r.kind)
        .bind(r.pinned)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}
