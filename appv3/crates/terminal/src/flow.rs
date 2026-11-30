//! The client-ack window the WebSocket layer applies on top of an
//! [`Attachment`](crate::Attachment).

/// Flow control: stop sending while more than this is unacknowledged…
pub const HIGH_WATER: u64 = 512 * 1024;
/// …and resume once it is back down to this.
pub const LOW_WATER: u64 = 128 * 1024;

/// The client-ack send window: sending stops once more than [`HIGH_WATER`]
/// bytes are unacknowledged and resumes at [`LOW_WATER`].
#[derive(Debug)]
pub struct Flow {
    acked: u64,
    paused: bool,
}

impl Flow {
    /// `initial_ack` is the `seq` the attachment starts at.
    pub fn new(initial_ack: u64) -> Self {
        Flow { acked: initial_ack, paused: false }
    }

    /// The client processed everything below `seq` (never moves back).
    pub fn ack(&mut self, seq: u64) {
        self.acked = self.acked.max(seq);
    }

    pub fn acked(&self) -> u64 {
        self.acked
    }

    /// May more be sent, with `sent` bytes (a `seq`) already out?
    pub fn may_send(&mut self, sent: u64) -> bool {
        let in_flight = sent.saturating_sub(self.acked);
        if self.paused {
            if in_flight <= LOW_WATER {
                self.paused = false;
            }
        } else if in_flight > HIGH_WATER {
            self.paused = true;
        }
        !self.paused
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn flow_control_pauses_above_the_high_water_and_resumes_at_the_low_water() {
        let mut f = Flow::new(1_000);
        assert!(f.may_send(1_000 + HIGH_WATER), "exactly the high water still sends");
        assert!(!f.may_send(1_000 + HIGH_WATER + 1));
        // Still paused anywhere above the low water, even below the high water.
        f.ack(1_000 + HIGH_WATER + 1 - LOW_WATER - 1);
        assert!(!f.may_send(1_000 + HIGH_WATER + 1));
        f.ack(1_000 + HIGH_WATER + 1 - LOW_WATER);
        assert!(f.may_send(1_000 + HIGH_WATER + 1));
        // An ack never moves back.
        f.ack(0);
        assert_eq!(f.acked(), 1_000 + HIGH_WATER + 1 - LOW_WATER);
    }
}
