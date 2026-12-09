//! Undo and redo: which user row an undo or a redo lands on, the
//! `chat_sessions.revert` blob that marks the boundary, and turning an undone
//! tail into `reverted` rows once the next message is sent.

use crate::codec::{db_id, now_db, parse_dt, py_isoformat};
use crate::models::{kind, ChatSession, SessionMessage};
use crate::pool::DbPool;
use crate::queries::messages::{get_active_summary, revert_boundary};
use crate::queries::queued::revert_tail;
use crate::queries::sessions::{bump_history_revision, get_session};
use anyhow::Result;
use serde_json::{Map, Value};

/// Real human-authored user rows: not another agent's inbox message, nor a
/// request another workspace's agent sent (`sent_from`), which is that
/// agent's to take back.
const REAL_USER: &str = "role = 'user' AND (json_extract(extra, '$.from_agent') IS NULL \
                         OR json_extract(extra, '$.from_agent') = 'user') \
                         AND json_extract(extra, '$.sent_from') IS NULL";

/// Next undo target.
pub async fn find_undo_target(pool: &DbPool, session: &ChatSession) -> Result<Option<SessionMessage>> {
    let boundary = revert_boundary(pool, session).await?;
    let active = get_active_summary(pool, &session.id, boundary.as_ref()).await?;
    let mut sql = format!("SELECT * FROM session_messages WHERE session_id = ? AND {REAL_USER} AND kind IN ('chat', 'summary')");
    if active.is_some() {
        sql.push_str(" AND (kind = 'summary' OR (seq, id) >= (?, ?))");
    }
    if boundary.is_some() {
        sql.push_str(" AND (seq, id) < (?, ?)");
    }
    sql.push_str(" ORDER BY seq DESC, id DESC LIMIT 1");
    let mut q = sqlx::query_as::<_, SessionMessage>(sqlx::AssertSqlSafe(&*sql)).bind(&session.id);
    if let Some(a) = &active {
        q = q.bind(a.seq).bind(&a.id);
    }
    if let Some(b) = &boundary {
        q = q.bind(b.seq).bind(&b.id);
    }
    let row = q.fetch_optional(pool).await?;
    Ok(row.filter(|r| (r.kind == kind::CHAT || r.kind == kind::SUMMARY) && r.is_from_user()))
}

/// Next real user chat row after the boundary (v2 redo target).
pub async fn find_redo_target(pool: &DbPool, session: &ChatSession, boundary: &SessionMessage) -> Result<Option<SessionMessage>> {
    let sql = format!(
        "SELECT * FROM session_messages WHERE session_id = ? AND {REAL_USER} AND kind = 'chat' \
         AND (seq, id) > (?, ?) ORDER BY seq ASC, id ASC LIMIT 1"
    );
    Ok(sqlx::query_as::<_, SessionMessage>(sqlx::AssertSqlSafe(&*sql)).bind(&session.id).bind(boundary.seq).bind(&boundary.id).fetch_optional(pool).await?)
}

/// The `chat_sessions.revert` blob v2 writes for a boundary at `target`.
/// `keep_files` marks a chain of undos that never rolled files back, so
/// redo leaves the workspace alone too.
pub fn revert_state(target: &SessionMessage, anchor: Option<&str>, keep_files: bool) -> Value {
    let created = parse_dt(&target.created_at).map(|d| py_isoformat(&d)).unwrap_or_else(|| target.created_at.clone());
    let mut m = Map::new();
    m.insert("message_id".into(), Value::String(crate::codec::api_uuid(&target.id)));
    m.insert("created_at".into(), Value::String(created));
    if let Some(a) = anchor.filter(|a| !a.is_empty()) {
        m.insert("snapshot".into(), Value::String(a.to_string()));
    }
    if keep_files {
        m.insert("keep_files".into(), Value::Bool(true));
    }
    Value::Object(m)
}

/// Materialise an undo: rows at/after the boundary become `reverted`
/// (queued rows survive). Clears the boundary. The session and its
/// boundary are read under the write lock (`BEGIN IMMEDIATE`), so an undo
/// or redo that lands meanwhile is either all before this or all after it.
pub async fn cleanup_reverted_tail(pool: &DbPool, session_id: &str) -> Result<u64> {
    let sid = db_id(session_id);
    // Most sends have no undo staged: they take no write lock. One staged
    // here and cleared before the lock is read again below.
    if get_session(pool, &sid).await?.and_then(|s| s.revert_message_id()).is_none() {
        return Ok(0);
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let Some(session) = get_session(&mut *tx, &sid).await? else { return Ok(0) };
    let Some(boundary) = revert_boundary(&mut *tx, &session).await? else { return Ok(0) };
    let cleaned = revert_tail(&mut tx, &sid, boundary.seq, &boundary.id).await?;
    sqlx::query("UPDATE chat_sessions SET revert = 'null', updated_at = ? WHERE id = ?").bind(now_db()).bind(&sid).execute(&mut *tx).await?;
    tx.commit().await?;
    if cleaned > 0 {
        bump_history_revision(pool, &sid, true).await?;
    }
    Ok(cleaned)
}
