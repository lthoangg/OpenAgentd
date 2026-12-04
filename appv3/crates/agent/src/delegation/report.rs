//! Delivery of an agent-authored message to a session: a delegate's report
//! or notice to its sender, or a background command's end report.

use appv3_db::{self as db, DbPool};
use serde_json::{Map, Value};

/// Queue an agent-authored user row (`extra` names who wrote it) on
/// `session` and start its turn when it is idle; a busy turn picks it up.
pub(crate) async fn deliver_agent_message(session: &str, content: &str, extra: Map<String, Value>, pool: &DbPool) -> anyhow::Result<()> {
    let row = db::save_queued_user_message(pool, session, content, Some(extra)).await?;
    crate::broadcaster::publish_session_activity(session, &row.created_at);
    let mut live = crate::manager::find_live_session_serving_session(session);
    if live.is_none() {
        if let Some(row) = db::get_session(pool, session).await? {
            let ws = if row.workspace.is_empty() { std::env::current_dir().unwrap_or_default().display().to_string() } else { row.workspace.clone() };
            match crate::manager::get_or_start_agent_session(&ws, Some(session)).await {
                Ok(s) => live = s,
                Err(e) => tracing::debug!("deliver_start_failed session_id={} error={}", session, e),
            }
        }
    }
    if let Some(s) = live {
        let _g = s.user_message_lock.lock().await;
        if !s.has_active_user_turn() {
            if s.session_id() != session {
                s.attach_to_session(session, None).await?;
            }
            s.activate_queued_user_messages(session).await;
        }
    }
    Ok(())
}
