//! The retry counter of the agent loop.

/// Back-to-back retries of one kind in a run (an empty reply, a tool call
/// streaming could not assemble). Progress resets it; the turn fails once
/// [`Self::CAP`] retries in a row are spent.
#[derive(Default)]
pub(super) struct RetryBudget {
    pub(super) used: u32,
}

impl RetryBudget {
    pub(super) const CAP: u32 = 3;

    /// Counts one retry; `false` when it is over the cap.
    pub(super) fn take(&mut self) -> bool {
        self.used += 1;
        self.used <= Self::CAP
    }

    pub(super) fn reset(&mut self) {
        self.used = 0;
    }
}
