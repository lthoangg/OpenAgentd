//! Which assistant rows are one turn's replies.

use crate::codec::{api_uuid, db_id};
use crate::pool::DbPool;
use anyhow::Result;

/// The API ids of the first and last replies after `after_seq`, or `None`
/// when there is none: what one turn said.
pub async fn turn_reply_span(pool: &DbPool, session_id: &str, after_seq: i64) -> Result<Option<(String, String)>> {
    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM session_messages WHERE session_id = ? AND role = 'assistant' AND kind = 'chat' AND seq > ? ORDER BY seq, id")
        .bind(db_id(session_id))
        .bind(after_seq)
        .fetch_all(pool)
        .await?;
    Ok(ids.first().zip(ids.last()).map(|(first, last)| (api_uuid(first), api_uuid(last))))
}
