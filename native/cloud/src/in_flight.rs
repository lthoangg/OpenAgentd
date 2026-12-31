//! How much a relay sender may have on its way (spec section 5.3).
//!
//! The relay closes a session with more than 4 MiB unacknowledged one way
//! (4007). The yamux windows bound each stream, not the session: a page
//! with a few videos fills several at once. The relay's `pause` comes too
//! late to rely on, as the system's own send buffer may hold megabytes the
//! relay has not counted yet. So the sender keeps count itself: every
//! [`MARK_EVERY`] bytes it sends a yamux ping, and the answer says that all
//! sent before that ping arrived.

use std::collections::VecDeque;

/// With this much sent and not known to have arrived, no more data goes out
/// (the message that reaches it may pass it). The relay also counts what
/// the receiver has yet to ack, normally up to [`crate::relay::ACK_BYTES`]:
/// together below the 2 MiB at which it says `pause`.
pub const MAX_IN_FLIGHT: u64 = 1536 * 1024;
/// Bytes between two pings.
pub const MARK_EVERY: u64 = 512 * 1024;

/// The bytes one side of a session sent and has no word of yet.
#[derive(Default)]
pub struct InFlight {
    sent: u64,
    arrived: u64,
    /// Pings not answered yet: the value, and what was sent before it.
    marks: VecDeque<(u32, u64)>,
    last_mark: u64,
    next: u32,
}

impl InFlight {
    /// `bytes` went out. The value of the ping to send now, if one is due.
    pub fn sent(&mut self, bytes: usize) -> Option<u32> {
        self.sent += bytes as u64;
        if self.sent - self.last_mark < MARK_EVERY {
            return None;
        }
        self.last_mark = self.sent;
        self.next = self.next.wrapping_add(1);
        self.marks.push_back((self.next, self.sent));
        Some(self.next)
    }

    /// The peer answered the ping `value`. One never sent changes nothing.
    pub fn answered(&mut self, value: u32) {
        if let Some(i) = self.marks.iter().position(|&(v, _)| v == value) {
            self.arrived = self.marks[i].1;
            self.marks.drain(..=i);
        }
    }

    /// Whether data must wait for an answer.
    pub fn is_full(&self) -> bool {
        self.sent - self.arrived >= MAX_IN_FLIGHT
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fills_up_and_an_answer_makes_room() {
        let mut f = InFlight::default();
        let mut marks = Vec::new();
        while !f.is_full() {
            marks.extend(f.sent(64 * 1024));
        }
        assert_eq!(marks.len() as u64, MAX_IN_FLIGHT / MARK_EVERY, "a full sender always has a ping to wait for");
        f.answered(999);
        assert!(f.is_full(), "an answer to no ping of ours");
        f.answered(marks[1]);
        assert!(!f.is_full());
        // The first ping's answer is covered by the second's.
        f.answered(marks[0]);
        assert_eq!(f.arrived, 2 * MARK_EVERY);
    }
}
