//! When a server's stream loop acts, without IO, so it can be tested: when
//! to list the server's sessions again, when the stream counts as dead,
//! how long to sleep, how retries grow, and whether the computer slept.

use std::time::{Duration, Instant};

use super::stream::AuthRejected;

/// Turn events often come in bursts (turn started, title update); one
/// refetch covers them.
pub(super) const REFRESH_DEBOUNCE: Duration = Duration::from_millis(150);
/// While anything is active, refetch this often even without events, so a
/// missed event cannot leave the island stuck.
pub(super) const SAFETY_REFRESH: Duration = Duration::from_secs(30);
/// The backend pings every 15 s; this long without a byte means the stream is dead.
pub(super) const STREAM_IDLE_LIMIT: Duration = Duration::from_secs(45);
/// A list that failed while the stream is up is tried again after this,
/// doubling up to [`LIST_RETRY_MAX`]. The rows stay meanwhile.
pub(super) const LIST_RETRY_BASE: Duration = Duration::from_secs(2);
const LIST_RETRY_MAX: Duration = Duration::from_secs(30);
/// A stream up this long ended a real outage: the next failure starts the
/// retry count over. One dropped sooner keeps the count growing.
pub(super) const STABLE_AFTER: Duration = Duration::from_secs(30);
/// The wall clock this far ahead of the monotonic one: the computer slept.
const SLEEP_GAP: Duration = Duration::from_secs(5);

/// One live stream's deadlines.
#[derive(Debug)]
pub(super) struct StreamClock {
    refresh_at: Option<Instant>,
    last_bytes: Instant,
    last_refresh: Instant,
    list_failures: u32,
}

impl StreamClock {
    /// Just connected and listed.
    pub(super) fn new(now: Instant) -> Self {
        Self { refresh_at: None, last_bytes: now, last_refresh: now, list_failures: 0 }
    }

    pub(super) fn bytes(&mut self, now: Instant) {
        self.last_bytes = now;
    }

    /// An event changed what the list says: fetch it shortly, once per
    /// burst. A list retry already waiting keeps its time.
    pub(super) fn refresh_soon(&mut self, now: Instant) {
        self.refresh_at.get_or_insert(now + REFRESH_DEBOUNCE);
    }

    /// Whether to list the sessions now; when so, it counts as done.
    pub(super) fn refresh_due(&mut self, now: Instant, active: bool) -> bool {
        let due = self.refresh_at.is_some_and(|at| now >= at)
            || (active && now.duration_since(self.last_refresh) >= SAFETY_REFRESH);
        if due {
            self.refresh_at = None;
            self.last_refresh = now;
        }
        due
    }

    pub(super) fn list_ok(&mut self) {
        self.list_failures = 0;
    }

    /// The list failed with the stream still up: try it again later and
    /// keep the rows. Returns the delay.
    pub(super) fn list_failed(&mut self, now: Instant) -> Duration {
        self.list_failures = self.list_failures.saturating_add(1);
        let delay = crate::usage::backoff_delay(LIST_RETRY_BASE, self.list_failures, LIST_RETRY_MAX);
        self.refresh_at = Some(now + delay);
        delay
    }

    /// No byte for [`STREAM_IDLE_LIMIT`] (the server pings every 15 s).
    pub(super) fn quiet(&self, now: Instant) -> bool {
        now.duration_since(self.last_bytes) >= STREAM_IDLE_LIMIT
    }

    /// How long the loop may sleep: until a list is due or the silence
    /// limit, whichever is first. Bytes and wakes end the sleep sooner.
    pub(super) fn next_wake(&self, now: Instant, active: bool) -> Duration {
        let mut at = self.last_bytes + STREAM_IDLE_LIMIT;
        if let Some(refresh) = self.refresh_at {
            at = at.min(refresh);
        }
        if active {
            at = at.min(self.last_refresh + SAFETY_REFRESH);
        }
        at.saturating_duration_since(now)
    }
}

/// The retry count after a stream ended: one that stayed up for
/// [`STABLE_AFTER`] ended a real outage, so this failure is the first of a
/// new one; one dropped sooner (or never connected) adds to it.
pub(super) fn failures_after(previous: u32, stayed_up: Option<Duration>) -> u32 {
    match stayed_up {
        Some(up) if up >= STABLE_AFTER => 1,
        _ => previous.saturating_add(1),
    }
}

/// 401 or 403: the access key is wrong or was revoked.
pub(super) fn rejected_key(status: reqwest::StatusCode) -> Option<AuthRejected> {
    (status == reqwest::StatusCode::UNAUTHORIZED || status == reqwest::StatusCode::FORBIDDEN).then(|| AuthRejected(status.as_u16()))
}

/// Whether the computer slept between two ticks: `Instant` stops while a
/// Mac (or Linux) sleeps and the wall clock does not, so the wall clock
/// ran well ahead.
pub(super) fn slept(wall: Duration, monotonic: Duration) -> bool {
    wall > monotonic + SLEEP_GAP
}
