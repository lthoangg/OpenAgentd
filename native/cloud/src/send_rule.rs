//! When a session's sender sends what waits (spec section 5.4): writes join
//! for a moment, and small messages keep to a rate.

use std::time::Duration;

use crate::noise::MAX_PLAINTEXT;

/// How long a sender holds the first waiting byte for more to join it
/// (spec section 5.4).
pub const JOIN_HOLD: Duration = Duration::from_millis(2);
/// Small messages (below a full Noise message) a sender may send back to
/// back before [`SMALL_PER_SECOND`] applies (spec section 5.4).
pub const SMALL_BURST: u32 = 8;
/// Small messages a second once the burst is spent.
pub const SMALL_PER_SECOND: u32 = 20;

/// How long a tunnel holds the first waiting byte for more writes to join
/// it (spec section 5.4: [`JOIN_HOLD`], or until 65,519 bytes wait,
/// whichever comes first). Small messages are also kept to
/// [`SMALL_PER_SECOND`] after a burst of [`SMALL_BURST`]; see [`SendRule`].
#[derive(Debug, Clone, Copy)]
pub struct Join(pub Duration);

impl Default for Join {
    fn default() -> Self {
        Join(JOIN_HOLD)
    }
}

/// When a sender sends what waits (spec section 5.4): after the hold, a
/// small message only when the rate allows it (a token bucket of
/// [`SMALL_BURST`], refilled at [`SMALL_PER_SECOND`]); a full message at
/// once, without counting. The rule is local to the sender, so devices with
/// and without it work together.
#[derive(Debug, Clone, Copy)]
pub struct SendRule {
    hold: Duration,
    tokens: f64,
    at: tokio::time::Instant,
    /// No rate limit (a direct session: there is no relay allowance).
    unlimited: bool,
}

/// What a sender does with the bytes that wait.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Flush {
    /// A full message: send it now.
    Full,
    /// A small message: send it now (a token was spent).
    Small,
    /// Keep joining until then.
    At(tokio::time::Instant),
    /// Nothing waits.
    Idle,
}

impl SendRule {
    pub fn new(join: Join, now: tokio::time::Instant) -> SendRule {
        SendRule { hold: join.0, tokens: SMALL_BURST as f64, at: now, unlimited: false }
    }

    /// The hold of `join` without the rate limit (spec section 5.5).
    pub fn unlimited(join: Join, now: tokio::time::Instant) -> SendRule {
        SendRule { unlimited: true, ..SendRule::new(join, now) }
    }

    fn refill(&mut self, now: tokio::time::Instant) {
        let gained = now.saturating_duration_since(self.at).as_secs_f64() * SMALL_PER_SECOND as f64;
        self.tokens = (self.tokens + gained).min(SMALL_BURST as f64);
        self.at = now;
    }

    /// `queued` bytes wait, the oldest since `since`.
    pub fn decide(&mut self, now: tokio::time::Instant, queued: usize, since: tokio::time::Instant) -> Flush {
        if queued >= MAX_PLAINTEXT {
            return Flush::Full;
        }
        if queued == 0 {
            return Flush::Idle;
        }
        if self.unlimited {
            let held = since + self.hold;
            return if now >= held { Flush::Small } else { Flush::At(held) };
        }
        self.refill(now);
        let held = since + self.hold;
        if now >= held && self.tokens >= 1.0 {
            self.tokens -= 1.0;
            return Flush::Small;
        }
        let allowed = if self.tokens >= 1.0 { now } else { now + Duration::from_secs_f64((1.0 - self.tokens) / SMALL_PER_SECOND as f64) };
        Flush::At(held.max(allowed))
    }
}
