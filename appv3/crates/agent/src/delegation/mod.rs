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

/// The prefix of a new link's handle when the session is a copy of its
/// sender (`agent#1`). A session that runs another profile has that
/// profile's name instead (`media#1`). Links opened before agent profiles
/// went keep the handle they had (`explorer#2`).
pub const HANDLE_PREFIX: &str = "agent";

/// The session at the top of `session`'s chain of senders (itself when
/// nobody sent it), as an API id: the conversation tree it belongs to.
pub async fn root_session(pool: &DbPool, session: &str) -> String {
    let mut at = db::codec::api_uuid(session);
    // Bounded: hops are capped well below this, and a corrupt cycle must
    // not hang a turn.
    for _ in 0..32 {
        match db::get_session(pool, &at).await.ok().flatten().and_then(|r| r.parent_session_id) {
            Some(p) => at = db::codec::api_uuid(&p),
            None => break,
        }
    }
    at
}

/// Open the link from `sender` to `session`, or move the existing one by a
/// follow-up: either way the work just sent is on it. A new link's handle
/// is `agent#<n>`, counted per sender.
pub async fn link(pool: &DbPool, sender: &str, session: &str, reply: bool) -> anyhow::Result<Delegation> {
    link_as(pool, sender, session, reply, HANDLE_PREFIX).await
}

/// [`link`] with a new link's handle `<prefix>#<n>`, counted per sender and prefix.
pub async fn link_as(pool: &DbPool, sender: &str, session: &str, reply: bool, prefix: &str) -> anyhow::Result<Delegation> {
    if let Some(row) = db::get_delegation(pool, sender, session).await? {
        return Ok(match state::transition(pool, &row, &DelegationEvent::FollowUp { reply }).await? {
            Moved::To(r, _) | Moved::Refused(r) => r,
            Moved::Lost => db::get_delegation(pool, sender, session).await?.unwrap_or(row),
        });
    }
    // Two sends at once may pick the same number; the unique index refuses
    // the second, which takes the next.
    // A delegated sender is itself `agent#k` to its own sender; its links
    // skip that number, since clients tell the agents a session shows
    // apart by name (its own, then its links').
    let own = db::get_session(pool, sender).await?.and_then(|r| r.agent_name).and_then(|name| own_handle_number(&name, prefix));
    let mut last = None;
    for _ in 0..3 {
        let n = next_handle_number(db::count_delegation_handles(pool, sender, prefix).await?, own);
        match state::open(pool, sender, session, &format!("{prefix}#{n}"), reply).await {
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

/// `k` of a `<prefix>#k` handle.
fn own_handle_number(name: &str, prefix: &str) -> Option<i64> {
    name.strip_prefix(prefix)?.strip_prefix('#')?.parse().ok()
}

/// The number of a sender's next handle after `opened` links, skipping
/// `own`: handles are given in order, so the ones taken are 1..=opened with
/// `own` left out.
fn next_handle_number(opened: i64, own: Option<i64>) -> i64 {
    match own {
        Some(k) if opened + 1 >= k => opened + 2,
        _ => opened + 1,
    }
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

/// Whether `session` waits on a report from `on`, directly or through the
/// sessions it waits on. A reply `on` asked of `session` then would close a
/// circle in which every turn ends with its own work still out, so no
/// report would ever go out.
pub async fn waits_on(pool: &DbPool, session: &str, on: &str) -> bool {
    let on = db::codec::api_uuid(on);
    let mut seen = std::collections::HashSet::new();
    let mut next = vec![db::codec::api_uuid(session)];
    while let Some(at) = next.pop() {
        // Bounded: a corrupt chain must not hang a send.
        if seen.len() >= 256 || !seen.insert(at.clone()) {
            continue;
        }
        for link in waiting_on(pool, &at).await {
            let to = db::codec::api_uuid(&link.session_id);
            if to == on {
                return true;
            }
            next.push(to);
        }
    }
    false
}

/// The links `sender` waits on, oldest first.
pub async fn waiting_on(pool: &DbPool, sender: &str) -> Vec<Delegation> {
    db::delegations_from(pool, sender).await.unwrap_or_default().into_iter().filter(|d| state::DelegationState::of(d).waiting()).collect()
}

/// What `sender` last asked `target` (both any id form), as one short line:
/// the first line of the request, cut to a length. `None` when it asked
/// nothing there. A delegate's title is only its handle (`agent#1`), so
/// this is what tells one delegate from another.
pub async fn asked(pool: &DbPool, target: &str, sender: &str) -> Option<String> {
    let request = db::latest_request_from(pool, &db::codec::api_uuid(target), &db::codec::api_uuid(sender)).await.ok().flatten()?;
    Some(carry::one_line(&request)).filter(|line| !line.is_empty())
}

/// Whether a session whose turn ended still has work coming back to it: a
/// delegate's report, or a background command it waits for. Each starts
/// another turn, so it is not finished yet.
pub async fn has_pending_work(pool: &DbPool, session: &str) -> bool {
    // The links first: a report is on its way before its link is closed.
    crate::background_commands::has_waited(session) || has_waiting(pool, session).await || report::is_on_the_way(session)
}

/// Whether `session` holds, still queued, a report of work it started: a
/// background command's end, a restart's note on its commands, or a reply
/// from a session it handed work to. The turn that reads it comes next,
/// so the turn ending now is not its last. A passive row starts no turn,
/// so it does not count.
pub async fn has_queued_own_report(pool: &DbPool, session: &str) -> bool {
    use crate::background_commands::{CUT_OFF_KEY, EXIT_KEY};
    let rows = db::list_queued_messages(pool, session).await.unwrap_or_default();
    let extras: Vec<_> = rows.iter().filter(|r| db::queued::QueuedState::of_kind(&r.kind).starts_turn()).filter_map(|r| r.extra_json()).collect();
    if extras.iter().any(|e| e.get(EXIT_KEY).is_some() || e.get(CUT_OFF_KEY).is_some()) {
        return true;
    }
    let replies: Vec<&str> = extras.iter().filter_map(|e| e.get("reply_from")?.get("session_id")?.as_str()).collect();
    if replies.is_empty() {
        return false;
    }
    let mine = db::delegations_from(pool, session).await.unwrap_or_default();
    mine.iter().map(|d| db::codec::api_uuid(&d.session_id)).any(|id| replies.contains(&id.as_str()))
}

/// Every session that [`has_pending_work`], as API ids.
pub async fn sessions_with_pending_work(pool: &DbPool) -> std::collections::HashSet<String> {
    // The links first, as in [`has_pending_work`].
    let mut ids: std::collections::HashSet<String> = waiting_senders(pool).await.into_iter().collect();
    ids.extend(report::receivers());
    ids.extend(crate::background_commands::sessions_waiting());
    ids
}

/// Stop every delegate that works for `sender` (the user stopped it, or it
/// is going away): each owes nothing more, and a running turn is cut off.
pub async fn stop_all(pool: &DbPool, sender: &str) {
    for link in waiting_on(pool, sender).await {
        let sid = db::codec::api_uuid(&link.session_id);
        stop_link(pool, sender, &sid).await;
        if let Some(agent) = crate::manager::find_live_session_serving_session(&sid).filter(|a| a.is_busy() || a.is_awaiting_question_answer()) {
            Box::pin(crate::service::interrupt_agent_keeping_goal(&agent, Some(&sid))).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_delegated_sender_never_hands_out_its_own_name() {
        let given = |own: Option<i64>| (0..4).map(|opened| next_handle_number(opened, own)).collect::<Vec<_>>();
        assert_eq!(given(None), [1, 2, 3, 4], "a lead counts from one");
        assert_eq!(given(Some(1)), [2, 3, 4, 5], "agent#1's first link is agent#2");
        assert_eq!(given(Some(3)), [1, 2, 4, 5], "agent#3 skips 3");
    }

    #[test]
    fn only_a_current_handle_has_a_number() {
        assert_eq!(own_handle_number("agent#12", "agent"), Some(12));
        assert_eq!(own_handle_number("code", "agent"), None);
        assert_eq!(own_handle_number("explorer#1", "agent"), None, "old handles are counted under their own prefix");
        assert_eq!(own_handle_number("media#2", "media"), Some(2));
        assert_eq!(own_handle_number("media#2", "agent"), None, "a profile's numbers are its own");
    }
}
