//! Delegations: a session that hands work to another session, and what the
//! session doing it still owes back. Each link is one `delegations` row whose
//! lifecycle is [`state::DelegationMachine`]; nothing about it is kept in
//! memory, so a restart reads the same answers from the database.

pub mod carry;
pub mod engine;
pub(crate) mod report;
pub mod stall;
pub mod state;

use appv3_db::{self as db, DbPool, Delegation};
use state::{DelegationEvent, Moved};

/// The handle prefix of a link opened without a profile.
pub const DEFAULT_PROFILE: &str = "code";

/// Open the link from `sender` to `session`, or move the existing one by a
/// follow-up: either way the work just sent is on it. `profile` names the
/// agent doing it; the handle is `<profile>#<n>`, counted per sender.
pub async fn link(pool: &DbPool, sender: &str, session: &str, profile: Option<&str>, reply: bool) -> anyhow::Result<Delegation> {
    if let Some(row) = db::get_delegation(pool, sender, session).await? {
        return Ok(match state::transition(pool, &row, &DelegationEvent::FollowUp { reply }).await? {
            Moved::To(r, _) | Moved::Refused(r) => r,
            Moved::Lost => db::get_delegation(pool, sender, session).await?.unwrap_or(row),
        });
    }
    let prefix = profile.filter(|p| !p.trim().is_empty()).unwrap_or(DEFAULT_PROFILE).trim();
    // Two sends at once may pick the same number; the unique index refuses
    // the second, which takes the next.
    let mut last = None;
    for _ in 0..3 {
        let n = db::count_delegation_handles(pool, sender, prefix).await? + 1;
        match state::open(pool, sender, session, &format!("{prefix}#{n}"), profile, reply).await {
            Ok(row) => return Ok(row),
            Err(e) => {
                if let Some(row) = db::get_delegation(pool, sender, session).await? {
                    return Ok(row);
                }
                last = Some(e);
            }
        }
    }
    Err(last.unwrap_or_else(|| anyhow::anyhow!("could not open the delegation")))
}

/// The work just sent on the link never reached a turn (`error` says why).
pub async fn refused(pool: &DbPool, sender: &str, session: &str, error: &str) {
    let Ok(Some(row)) = db::get_delegation(pool, sender, session).await else { return };
    if let Err(e) = state::transition(pool, &row, &DelegationEvent::Refused { error: error.to_string() }).await {
        tracing::warn!("delegation_refused_failed sender={} session={} error={}", sender, session, e);
    }
}

/// The sender stopped the link from `sender` to `session`: nothing is owed
/// until it sends more work. `false` when there is no link, or it owed
/// nothing already.
pub async fn stop_link(pool: &DbPool, sender: &str, session: &str) -> bool {
    let Ok(Some(row)) = db::get_delegation(pool, sender, session).await else { return false };
    matches!(state::transition(pool, &row, &DelegationEvent::Stop).await, Ok(Moved::To(..)))
}

/// The link `sender` names `target`: a handle (`explorer#1`) or the
/// delegated session's id.
pub async fn find(pool: &DbPool, sender: &str, target: &str) -> Option<Delegation> {
    let target = target.trim();
    if let Some(u) = db::codec::parse_uuid(target) {
        return db::get_delegation(pool, sender, &u.to_string()).await.ok().flatten();
    }
    db::get_delegation_by_handle(pool, sender, target).await.ok().flatten()
}

/// Whether `sender` waits on a report from a session it handed work to.
pub async fn has_waiting(pool: &DbPool, sender: &str) -> bool {
    db::has_waiting_delegations(pool, sender).await.unwrap_or(false)
}

/// Every session that [`has_waiting`], as API ids.
pub async fn waiting_senders(pool: &DbPool) -> Vec<String> {
    db::senders_with_waiting_delegations(pool).await.unwrap_or_default()
}

/// The links `sender` waits on, oldest first.
pub async fn waiting_on(pool: &DbPool, sender: &str) -> Vec<Delegation> {
    db::delegations_from(pool, sender).await.unwrap_or_default().into_iter().filter(|d| state::DelegationState::of(d).waiting()).collect()
}

/// Whether a session whose turn ended still has work coming back to it: a
/// delegate's report, or a background command it waits for. Each starts
/// another turn, so it is not finished yet.
pub async fn has_pending_work(pool: &DbPool, session: &str) -> bool {
    crate::background_commands::has_waited(session) || has_waiting(pool, session).await
}

/// Every session that [`has_pending_work`], as API ids.
pub async fn sessions_with_pending_work(pool: &DbPool) -> std::collections::HashSet<String> {
    let mut ids: std::collections::HashSet<String> = waiting_senders(pool).await.into_iter().collect();
    ids.extend(crate::background_commands::sessions_waiting());
    ids
}

/// Stop every delegate that works for `sender` (the user stopped it, or it
/// is going away): each owes nothing more, and a running turn is cut off.
pub async fn stop_all(pool: &DbPool, sender: &str) {
    for link in waiting_on(pool, sender).await {
        let sid = db::codec::api_uuid(&link.session_id);
        stop_link(pool, sender, &sid).await;
        if let Some(agent) = crate::manager::find_live_session_serving_session(&sid).filter(|a| a.has_active_user_turn() || a.is_awaiting_question_answer()) {
            Box::pin(crate::service::interrupt_agent_keeping_goal(&agent, Some(&sid))).await;
        }
    }
}
