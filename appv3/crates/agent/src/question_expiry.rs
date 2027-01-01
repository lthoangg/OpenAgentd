//! An `ask_human` question nobody answers expires after [`REPLY_WINDOW`],
//! inside the providers' ~5-minute prompt-cache lifetime, so the agent's next
//! step reuses the cached prompt instead of paying for it again when the
//! user comes back.
//!
//! What that step is follows `questions.on_no_reply` (Settings → Sessions →
//! Questions), told to the agent as the question's tool result
//! ([`expired_text`]):
//!
//! - `stop` (default): do the work that does not need the answer, then end
//!   the turn with the question asked again. The session waits, idle, for
//!   an answer in a message (idle compaction may summarise it meanwhile).
//! - `recommend`: go on with the recommended options, stating assumptions,
//!   but not with anything destructive or public.
//!
//! Only plain questions expire. A plan review, a change to confirm, a site
//! rule or a sign-in card (`payload.kind` set) waits for the person: going
//! on without it would skip an approval.
//!
//! The timer lives in [`crate::session::AgentSession`] and starts when the
//! turn pauses on the question; the deadline counts from when it was asked.
//! [`resume_after_restart`] restores the deadlines a restart dropped, for
//! questions asked less than a window ago (an older one's cache is cold,
//! so it stays open until answered).

use appv3_core::runtime_settings::questions::{NoReplyAction, QUESTION_REPLY_WINDOW_SECONDS};
use appv3_db::{self as db, DbPool, PendingQuestion};
use std::time::Duration;

/// How long a question waits for a reply.
pub const REPLY_WINDOW: Duration = Duration::from_secs(QUESTION_REPLY_WINDOW_SECONDS);

/// [`REPLY_WINDOW`], or `OPENAGENTD_QUESTION_REPLY_WINDOW_MS` ms when that is
/// set: debug builds only, so a drive of the running app need not wait out
/// four minutes (release builds compile it out).
pub fn reply_window() -> Duration {
    #[cfg(debug_assertions)]
    if let Some(ms) = std::env::var("OPENAGENTD_QUESTION_REPLY_WINDOW_MS").ok().and_then(|v| v.parse().ok()) {
        return Duration::from_millis(ms);
    }
    REPLY_WINDOW
}

/// Whether `row` is a question that expires: a plain `ask_human` question,
/// not a card of another kind.
pub fn expires(row: &PendingQuestion) -> bool {
    row.kind().is_none()
}

/// Time left before `row` expires, `window` after it was asked (zero once
/// past); `None` when its time cannot be read.
pub fn time_left(row: &PendingQuestion, window: Duration) -> Option<Duration> {
    let asked = db::codec::parse_dt(&row.created_at)?;
    let waited = (chrono::Utc::now() - asked).to_std().unwrap_or_default();
    Some(window.saturating_sub(waited))
}

/// When `row` expires, for the card's countdown: absolute, so a client that
/// attaches late is told the same time. `None` for a card that waits for the
/// person. Past for a question a restart left open (see
/// [`resume_after_restart`]).
pub fn expires_at(row: &PendingQuestion) -> Option<String> {
    let asked = expires(row).then(|| db::codec::parse_dt(&row.created_at))??;
    Some(db::codec::py_isoformat(&(asked + reply_window())))
}

/// `row` as the HTTP API sends it, with its deadline.
pub fn response(row: &PendingQuestion) -> serde_json::Value {
    let mut v = db::api::pending_question_response(row);
    if let Some(at) = expires_at(row) {
        v["expires_at"] = at.into();
    }
    v
}

/// The tool result the agent reads for a question that expired.
pub fn expired_text(action: NoReplyAction, window: Duration) -> String {
    let minutes = window.as_millis().div_ceil(60_000).max(1);
    let head = format!("No reply in {minutes} minute{}; the question expired.", if minutes == 1 { "" } else { "s" });
    match action {
        NoReplyAction::Stop => format!(
            "{head} Do only the remaining work that does not depend on the answer, then end your turn: say what you finished and ask the question again in your reply. The human will answer in a message."
        ),
        NoReplyAction::Recommend => format!(
            "{head} Go on with the options you recommended (or your best judgment where you recommended none), and state the assumptions you made so the human can correct them. Don't do anything destructive or public without an answer."
        ),
    }
}

/// Restart the expiry of every open plain question asked less than `window`
/// ago, for the time it had left. Returns how many. Call once, after
/// [`crate::manager::init`].
pub async fn resume_after_restart(pool: &DbPool, window: Duration) -> usize {
    let ids = match db::pending_plain_question_ids(pool).await {
        Ok(ids) => ids,
        Err(e) => {
            tracing::warn!("question_expiry_resume_query_failed error={}", e);
            return 0;
        }
    };
    let mut resumed = 0;
    for id in ids {
        let Ok(Some(row)) = db::get_question(pool, &id).await else { continue };
        if !expires(&row) || time_left(&row, window).is_none_or(|left| left.is_zero()) {
            continue;
        }
        let Ok(Some(s)) = db::get_session(pool, &row.session_id).await else { continue };
        let sid = db::codec::api_uuid(&row.session_id);
        let session = match crate::manager::get_or_start_agent_session(&s.workspace, Some(&sid)).await {
            Ok(Some(session)) => session,
            Ok(None) => break, // no agent configured: nothing can run
            Err(e) => {
                tracing::warn!("question_expiry_resume_failed session_id={} error={}", sid, e);
                continue;
            }
        };
        session.set_question_reply_window(window);
        session.arm_question_expiry(&row);
        tracing::info!("question_expiry_resumed session_id={} question_id={}", sid, row.id);
        resumed += 1;
    }
    resumed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_choice_tells_the_agent_how_to_go_on() {
        let stop = expired_text(NoReplyAction::Stop, REPLY_WINDOW);
        assert!(stop.starts_with("No reply in 4 minutes; the question expired."), "{stop}");
        assert!(stop.contains("does not depend on the answer") && stop.contains("ask the question again"), "{stop}");
        let recommend = expired_text(NoReplyAction::Recommend, REPLY_WINDOW);
        assert!(recommend.contains("options you recommended") && recommend.contains("assumptions"), "{recommend}");
        assert!(recommend.contains("Don't do anything destructive or public without an answer"), "{recommend}");
        assert!(expired_text(NoReplyAction::Stop, Duration::from_secs(30)).starts_with("No reply in 1 minute;"));
    }
}
