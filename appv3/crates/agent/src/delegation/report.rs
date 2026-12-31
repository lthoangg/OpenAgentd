//! Delivery of an agent-authored message to a session: a delegate's report
//! or notice to its sender, or a background command's end report.

use appv3_db::{self as db, DbPool};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};

/// Reports being written, by the API id of the session they are for.
static ON_THE_WAY: LazyLock<Mutex<HashMap<String, usize>>> = LazyLock::new(Default::default);

/// A report on its way to its session: the link that owes it is closed
/// before the report is queued, and until this is dropped the session still
/// waits for it ([`super::has_pending_work`]). Take it before closing the link.
pub(crate) struct OnTheWay(String);

impl OnTheWay {
    pub(crate) fn to(session: &str) -> OnTheWay {
        let key = db::codec::api_uuid(session);
        *ON_THE_WAY.lock().unwrap().entry(key.clone()).or_default() += 1;
        OnTheWay(key)
    }
}

impl Drop for OnTheWay {
    fn drop(&mut self) {
        let mut reports = ON_THE_WAY.lock().unwrap();
        if let Some(n) = reports.get_mut(&self.0) {
            *n -= 1;
            if *n == 0 {
                reports.remove(&self.0);
            }
        }
    }
}

/// The sessions a report is on its way to, as API ids.
pub(super) fn receivers() -> Vec<String> {
    ON_THE_WAY.lock().unwrap().keys().cloned().collect()
}

pub(super) fn is_on_the_way(session: &str) -> bool {
    ON_THE_WAY.lock().unwrap().contains_key(&db::codec::api_uuid(session))
}

/// Queue an agent-authored user row (`extra` names who wrote it) on
/// `session` and start its turn when it is idle; a busy turn picks it up.
/// Nobody sends it again, so the save outlasts a locked database.
pub(crate) async fn deliver_agent_message(session: &str, content: &str, extra: Map<String, Value>, pool: &DbPool) -> anyhow::Result<()> {
    let row = db::retry_while_locked(|| db::save_queued_user_message(pool, session, content, Some(extra.clone()))).await?;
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
        if !s.is_busy() {
            if s.session_id() != session {
                s.attach_to_session(session, None).await?;
            }
            s.activate_queued_user_messages(session).await;
        }
    }
    Ok(())
}
