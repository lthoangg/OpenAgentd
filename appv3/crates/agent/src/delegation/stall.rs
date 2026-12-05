//! A delegated session that cannot reach its model: [`StallWatch`] tracks
//! its failed calls, and [`StallHook`] moves its links by `Stall` and
//! `Progress`, so each sender hears once per stall and can go on without it
//! instead of waiting in silence.

use super::state::{DelegationEvent, Effect, Moved};
use crate::events::ProviderStatus;
use crate::hooks::{AgentState, Hook, RunContext};
use appv3_core::machine::Machine;
use appv3_db::{self as db, DbPool};
use appv3_providers::AssistantMessage;
use async_trait::async_trait;
use serde_json::{json, Map};
use std::sync::Mutex;
use std::time::Duration;

/// A member that has failed to reach its model for this long tells its lead
/// once, so the lead can go on without it instead of waiting in silence.
pub(crate) const STALL_NOTICE_AFTER: Duration = Duration::from_secs(120);

/// Where a member turn's model calls stand (`appv3/AGENTS.md` → State
/// machines). It replaces `since: Option<Instant>` and `notified: bool`,
/// whose four combinations meant three things (and "notified without a
/// start" nothing).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StallState {
    /// Calls go through.
    Healthy,
    /// Calls fail and are retried; the lead has not been told yet.
    Retrying { since: tokio::time::Instant },
    /// The lead has been told, once, at `since`'s stall.
    Stalled { since: tokio::time::Instant },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StallEvent {
    /// A retry was announced, waiting on quota or a credential: the lead
    /// is told at once.
    QuotaWait(tokio::time::Instant),
    /// A retry after an error: the lead is told once these have gone on for
    /// [`STALL_NOTICE_AFTER`].
    Retry(tokio::time::Instant),
    /// A model call went through.
    Progress,
}

pub(crate) struct StallMachine;

impl Machine for StallMachine {
    const NAME: &'static str = "stall";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("healthy", "quota_wait", "stalled"),
        ("retrying", "quota_wait", "stalled"),
        ("stalled", "quota_wait", "stalled"),
        ("healthy", "retry", "retrying|stalled"),
        ("retrying", "retry", "retrying|stalled"),
        ("stalled", "retry", "stalled"),
        ("healthy", "progress", "healthy"),
        ("retrying", "progress", "healthy"),
        ("stalled", "progress", "healthy"),
    ];
    type State = StallState;
    type Event = StallEvent;

    fn state_kind(s: &StallState) -> &'static str {
        match s {
            StallState::Healthy => "healthy",
            StallState::Retrying { .. } => "retrying",
            StallState::Stalled { .. } => "stalled",
        }
    }

    fn event_kind(e: &StallEvent) -> &'static str {
        match e {
            StallEvent::QuotaWait(_) => "quota_wait",
            StallEvent::Retry(_) => "retry",
            StallEvent::Progress => "progress",
        }
    }

    fn step(s: &StallState, e: &StallEvent) -> Option<StallState> {
        use StallState as S;
        Some(match (s, e) {
            (_, StallEvent::Progress) => S::Healthy,
            (S::Healthy, StallEvent::QuotaWait(now)) => S::Stalled { since: *now },
            (S::Retrying { since } | S::Stalled { since }, StallEvent::QuotaWait(_)) => S::Stalled { since: *since },
            (S::Stalled { since }, StallEvent::Retry(_)) => S::Stalled { since: *since },
            (S::Healthy, StallEvent::Retry(now)) => S::Retrying { since: *now },
            (S::Retrying { since }, StallEvent::Retry(now)) if now.duration_since(*since) >= STALL_NOTICE_AFTER => S::Stalled { since: *since },
            (S::Retrying { since }, StallEvent::Retry(_)) => S::Retrying { since: *since },
        })
    }
}

/// Tracks one member turn's failed model calls, and says when its lead
/// should hear about it: once per stall, at its first quota wait or once
/// retries have gone on for [`STALL_NOTICE_AFTER`].
#[derive(Debug)]
pub(crate) struct StallWatch(StallState);

impl Default for StallWatch {
    fn default() -> Self {
        Self(StallState::Healthy)
    }
}

impl StallWatch {
    fn apply(&mut self, event: StallEvent) -> (StallState, StallState) {
        let from = self.0;
        if let Some(next) = StallMachine::step(&from, &event) {
            self.0 = next;
        }
        (from, self.0)
    }

    /// A retry was announced; `Some(reason)` when the lead should be told now.
    pub fn on_retry(&mut self, info: &ProviderStatus, now: tokio::time::Instant) -> Option<String> {
        let model = info.model.as_deref().filter(|m| !m.is_empty()).unwrap_or("its model");
        let (event, reason) = match info.status.as_str() {
            "waiting_quota" | "waiting_credential" => {
                let wait = info.delay_seconds.map(crate::retry::format_duration).unwrap_or_else(|| "a while".into());
                (StallEvent::QuotaWait(now), format!("{model} is out of quota, and it is waiting {wait} for the reset"))
            }
            "retrying" => {
                let cause = match (info.status_code, info.error_type.as_deref()) {
                    (Some(c), _) => format!("HTTP {c}"),
                    (None, Some(t)) if !t.is_empty() => t.to_string(),
                    _ => "no response".into(),
                };
                let since = match self.0 {
                    StallState::Healthy => now,
                    StallState::Retrying { since } | StallState::Stalled { since } => since,
                };
                let mins = now.duration_since(since).as_secs().div_ceil(60);
                (StallEvent::Retry(now), format!("it has not reached {model} for {mins} min ({cause})"))
            }
            _ => return None,
        };
        // The lead is told on the move into the stall, never while it stands.
        let (from, to) = self.apply(event);
        (!matches!(from, StallState::Stalled { .. }) && matches!(to, StallState::Stalled { .. })).then_some(reason)
    }

    /// A model call went through: any stall is over. `true` when one was on.
    pub fn on_progress(&mut self) -> bool {
        let (from, _) = self.apply(StallEvent::Progress);
        from != StallState::Healthy
    }
}

/// The notice a stalled delegated session sends its sender.
pub fn stall_notice(handle: &str, reason: &str) -> String {
    format!(
        "{handle} is stalled: {reason}. It keeps trying on its own, and its report will follow if it recovers. To go on without it, stop it with team(action='stop', target='{handle}')."
    )
}

/// Watches a delegated session's model calls and moves its links.
pub(crate) struct StallHook {
    session_id: String,
    pool: DbPool,
    watch: Mutex<StallWatch>,
}

impl StallHook {
    pub fn new(session_id: &str, pool: DbPool) -> Self {
        Self { session_id: session_id.into(), pool, watch: Mutex::default() }
    }

    async fn move_links(&self, event: DelegationEvent) {
        let links = db::delegations_to(&self.pool, &self.session_id).await.unwrap_or_default();
        for link in links {
            let Ok(Moved::To(row, Effect::NotifyStall)) = super::state::transition(&self.pool, &link, &event).await else { continue };
            let DelegationEvent::Stall { reason } = &event else { continue };
            let sender = db::codec::api_uuid(&row.sender_session_id);
            tracing::warn!("delegate_stalled sender={} handle={} reason={}", sender, row.handle, reason);
            let mut extra = Map::new();
            extra.insert("from_agent".into(), json!(row.handle));
            if let Err(e) = super::report::deliver_agent_message(&sender, &stall_notice(&row.handle, reason), extra, &self.pool).await {
                tracing::warn!("delegate_stall_notice_failed sender={} error={}", sender, e);
            }
        }
    }
}

#[async_trait]
impl Hook for StallHook {
    async fn on_provider_retry(&self, _ctx: &RunContext, info: &ProviderStatus) {
        let now = tokio::time::Instant::now();
        let Some(reason) = self.watch.lock().unwrap().on_retry(info, now) else { return };
        self.move_links(DelegationEvent::Stall { reason }).await;
    }

    async fn after_model(&self, _ctx: &RunContext, _state: &mut AgentState, _resp: &mut AssistantMessage) {
        let recovered = self.watch.lock().unwrap().on_progress();
        if recovered {
            self.move_links(DelegationEvent::Progress).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::time::Instant;

    fn status(kind: &str) -> ProviderStatus {
        ProviderStatus { status: kind.into(), ..Default::default() }
    }

    #[test]
    fn step_makes_exactly_the_moves_in_the_table() {
        let t0 = Instant::now();
        let later = t0 + STALL_NOTICE_AFTER;
        // `retry` lands on `retrying` or `stalled` by how long it has gone on, so
        // the table lists both (as the scheduler's test does) and this checks the target against the list.
        let mut seen = vec![];
        for s in [StallState::Healthy, StallState::Retrying { since: t0 }, StallState::Stalled { since: t0 }] {
            for e in [StallEvent::QuotaWait(later), StallEvent::Retry(t0), StallEvent::Retry(later), StallEvent::Progress] {
                let (from, ev) = (StallMachine::state_kind(&s), StallMachine::event_kind(&e));
                let to = StallMachine::step(&s, &e).map(|n| StallMachine::state_kind(&n)).unwrap();
                let row = StallMachine::TRANSITIONS.iter().find(|(f, k, _)| *f == from && *k == ev).expect("every pair is in the table");
                assert!(row.2.split('|').any(|t| t == to), "{from} --{ev}--> {to}, table {}", row.2);
                seen.push((from, ev));
            }
        }
        assert_eq!(seen.iter().collect::<std::collections::HashSet<_>>().len(), StallMachine::TRANSITIONS.len());
    }

    #[test]
    fn a_quota_wait_tells_the_lead_at_once_and_only_once() {
        let mut w = StallWatch::default();
        let now = Instant::now();
        assert!(w.on_retry(&status("waiting_quota"), now).is_some());
        assert!(w.on_retry(&status("waiting_quota"), now).is_none(), "one notice per stall");
        assert!(w.on_retry(&status("retrying"), now + STALL_NOTICE_AFTER).is_none(), "a stall that was told stays told");
        assert!(w.on_progress());
        assert!(!w.on_progress(), "no stall was on");
        assert!(w.on_retry(&status("waiting_credential"), now).is_some(), "a new stall is told again");
    }

    #[test]
    fn plain_retries_tell_the_lead_once_they_have_gone_on_long_enough() {
        let mut w = StallWatch::default();
        let t0 = Instant::now();
        assert!(w.on_retry(&status("retrying"), t0).is_none());
        assert!(w.on_retry(&status("retrying"), t0 + STALL_NOTICE_AFTER - Duration::from_secs(1)).is_none());
        let told = w.on_retry(&status("retrying"), t0 + STALL_NOTICE_AFTER);
        assert!(told.is_some_and(|r| r.contains("2 min")));
        assert!(w.on_retry(&status("retrying"), t0 + STALL_NOTICE_AFTER * 2).is_none());
        // A call that went through ends the run: the clock starts over.
        w.on_progress();
        assert!(w.on_retry(&status("retrying"), t0 + STALL_NOTICE_AFTER * 3).is_none());
        // Other statuses are not retries.
        assert!(w.on_retry(&status("recovered"), t0).is_none());
    }

    /// Two callers move one watch (a retry announced as a call goes through):
    /// the state is one of the table's, never a retry without a start.
    #[test]
    fn a_retry_racing_progress_leaves_a_state_of_the_table() {
        let watch = std::sync::Arc::new(Mutex::new(StallWatch::default()));
        let t0 = Instant::now();
        let threads: Vec<_> = (0..4u64)
            .map(|t| {
                let w = watch.clone();
                std::thread::spawn(move || {
                    for i in 0..300u64 {
                        let mut w = w.lock().unwrap();
                        if (t + i) % 3 == 0 {
                            w.on_progress();
                        } else {
                            w.on_retry(&status(if i % 5 == 0 { "waiting_quota" } else { "retrying" }), t0 + Duration::from_secs(i));
                        }
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert!(matches!(watch.lock().unwrap().0, StallState::Healthy | StallState::Retrying { .. } | StallState::Stalled { .. }));
    }
}
