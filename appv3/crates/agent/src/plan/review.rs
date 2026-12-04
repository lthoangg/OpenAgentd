//! Where a session's plan stands with its reviewer (`appv3/AGENTS.md` →
//! State machines): drafted, out for review, approved, or sent back.
//!
//! It replaces `approved_revision: Option<u64>` and `write_warned:
//! Option<u64>` on the plan's state file, where "approved" was the predicate
//! `approved_revision == Some(revision)`. The state sits in `plan.state.json`
//! as [`ReviewState`]; [`ReviewMachine`] is the only thing that moves it. A
//! state file from before this read its two old keys once
//! ([`ReviewState::from_legacy`]).

use appv3_core::machine::Machine;
use serde::{Deserialize, Serialize};

/// The latest decision on the plan, with the revision it concerned. An
/// approval stays on the revision it approved while the plan is edited past
/// it (a client shows "approved, edited since"); a later review replaces it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub(super) enum ReviewState {
    /// No decision: the plan is being written.
    #[default]
    Drafting,
    /// Submitted: the turn waits on the user's answer to `question`.
    InReview { revision: u64, question: String },
    /// The user approved `revision`. `warned`: a full `write` over it was
    /// already refused once (the next replaces it).
    Approved { revision: u64, warned: bool },
    /// The user answered with changes to make to `revision`.
    ChangesRequested { revision: u64 },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum ReviewEvent {
    /// The agent submitted `revision`, which asks `question`.
    Submit { revision: u64, question: String },
    /// The user approved `revision`.
    Approve { revision: u64 },
    /// The user asked for changes to `revision`.
    RequestChanges { revision: u64 },
    /// The review's question was dismissed or superseded: nothing was decided.
    Withdraw { question: String },
    /// A full write over the approved revision was refused.
    WarnWrite,
}

pub(super) struct ReviewMachine;

impl Machine for ReviewMachine {
    const NAME: &'static str = "plan_review";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("drafting", "submit", "in_review"),
        ("in_review", "submit", "in_review"),
        ("approved", "submit", "in_review"),
        ("changes_requested", "submit", "in_review"),
        // A review opened before this state was kept (or the plan state was
        // lost) can still be answered: the answer decides.
        ("drafting", "approve", "approved"),
        ("in_review", "approve", "approved"),
        ("approved", "approve", "approved"),
        ("changes_requested", "approve", "approved"),
        ("drafting", "request_changes", "changes_requested"),
        ("in_review", "request_changes", "changes_requested"),
        ("approved", "request_changes", "changes_requested"),
        ("changes_requested", "request_changes", "changes_requested"),
        ("in_review", "withdraw", "drafting"),
        ("approved", "warn_write", "approved"),
    ];
    type State = ReviewState;
    type Event = ReviewEvent;

    fn state_kind(s: &ReviewState) -> &'static str {
        match s {
            ReviewState::Drafting => "drafting",
            ReviewState::InReview { .. } => "in_review",
            ReviewState::Approved { .. } => "approved",
            ReviewState::ChangesRequested { .. } => "changes_requested",
        }
    }

    fn event_kind(e: &ReviewEvent) -> &'static str {
        match e {
            ReviewEvent::Submit { .. } => "submit",
            ReviewEvent::Approve { .. } => "approve",
            ReviewEvent::RequestChanges { .. } => "request_changes",
            ReviewEvent::Withdraw { .. } => "withdraw",
            ReviewEvent::WarnWrite => "warn_write",
        }
    }

    fn step(s: &ReviewState, e: &ReviewEvent) -> Option<ReviewState> {
        Some(match (s, e) {
            (_, ReviewEvent::Submit { revision, question }) => ReviewState::InReview { revision: *revision, question: question.clone() },
            (_, ReviewEvent::Approve { revision }) => ReviewState::Approved { revision: *revision, warned: false },
            (_, ReviewEvent::RequestChanges { revision }) => ReviewState::ChangesRequested { revision: *revision },
            // Only the review that is open is withdrawn: an older question's
            // dismissal changes nothing.
            (ReviewState::InReview { question, .. }, ReviewEvent::Withdraw { question: closed }) if question == closed => ReviewState::Drafting,
            (ReviewState::Approved { revision, warned: false }, ReviewEvent::WarnWrite) => ReviewState::Approved { revision: *revision, warned: true },
            _ => return None,
        })
    }
}

impl ReviewState {
    /// The revision the user approved, which may be older than the plan's.
    pub(super) fn approved_revision(&self) -> Option<u64> {
        match self {
            ReviewState::Approved { revision, .. } => Some(*revision),
            _ => None,
        }
    }

    /// The approved revision a `write` has not yet been refused over.
    pub(super) fn unwarned_approval(&self) -> Option<u64> {
        match self {
            ReviewState::Approved { revision, warned: false } => Some(*revision),
            _ => None,
        }
    }

    /// The state a state file from before this encodes in its two keys.
    pub(super) fn from_legacy(approved_revision: Option<u64>, write_warned: Option<u64>) -> ReviewState {
        match approved_revision {
            Some(revision) => ReviewState::Approved { revision, warned: write_warned == Some(revision) },
            None => ReviewState::Drafting,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::check_table;
    use ReviewEvent as E;
    use ReviewState as S;

    fn states() -> Vec<S> {
        vec![
            S::Drafting,
            S::InReview { revision: 2, question: "q1".into() },
            S::Approved { revision: 2, warned: false },
            S::Approved { revision: 2, warned: true },
            S::ChangesRequested { revision: 2 },
        ]
    }

    #[test]
    fn step_makes_exactly_the_moves_in_the_table() {
        // `withdraw` and `warn_write` hold only on the one question / the
        // unwarned approval, so the shared check runs over the samples that match.
        let events =
            [E::Submit { revision: 3, question: "q2".into() }, E::Approve { revision: 3 }, E::RequestChanges { revision: 3 }, E::Withdraw { question: "q1".into() }, E::WarnWrite];
        let usable: Vec<S> = states().into_iter().filter(|s| *s != S::Approved { revision: 2, warned: true }).collect();
        check_table::<ReviewMachine>(&usable, &events);
    }

    #[test]
    fn only_the_open_review_is_withdrawn() {
        let open = S::InReview { revision: 2, question: "q1".into() };
        assert_eq!(ReviewMachine::step(&open, &E::Withdraw { question: "q1".into() }), Some(S::Drafting));
        assert_eq!(ReviewMachine::step(&open, &E::Withdraw { question: "old".into() }), None, "an older question's dismissal changes nothing");
        for s in [S::Drafting, S::Approved { revision: 2, warned: false }, S::ChangesRequested { revision: 2 }] {
            assert_eq!(ReviewMachine::step(&s, &E::Withdraw { question: "q1".into() }), None, "{s:?}");
        }
    }

    #[test]
    fn a_write_over_an_approval_is_warned_once() {
        let approved = S::Approved { revision: 4, warned: false };
        let warned = ReviewMachine::step(&approved, &E::WarnWrite).unwrap();
        assert_eq!(warned, S::Approved { revision: 4, warned: true });
        assert_eq!(ReviewMachine::step(&warned, &E::WarnWrite), None);
        assert_eq!((approved.unwarned_approval(), warned.unwarned_approval()), (Some(4), None));
        assert_eq!(ReviewMachine::step(&S::Drafting, &E::WarnWrite), None, "only an approved plan is guarded");
    }

    #[test]
    fn a_review_that_asks_again_or_decides_replaces_the_last_approval() {
        let approved = S::Approved { revision: 2, warned: true };
        assert_eq!(ReviewMachine::step(&approved, &E::Submit { revision: 3, question: "q".into() }).unwrap().approved_revision(), None);
        assert_eq!(ReviewMachine::step(&approved, &E::RequestChanges { revision: 3 }).unwrap().approved_revision(), None);
        assert_eq!(ReviewMachine::step(&approved, &E::Approve { revision: 3 }).unwrap(), S::Approved { revision: 3, warned: false });
    }

    #[test]
    fn a_state_file_from_before_reads_its_two_keys_once() {
        assert_eq!(S::from_legacy(None, None), S::Drafting);
        assert_eq!(S::from_legacy(None, Some(3)), S::Drafting);
        assert_eq!(S::from_legacy(Some(2), None), S::Approved { revision: 2, warned: false });
        assert_eq!(S::from_legacy(Some(2), Some(2)), S::Approved { revision: 2, warned: true });
        assert_eq!(S::from_legacy(Some(2), Some(1)), S::Approved { revision: 2, warned: false }, "a warning for an older revision is not this approval's");
    }

    #[test]
    fn the_state_round_trips_through_the_state_file() {
        for s in states() {
            let json = serde_json::to_string(&s).unwrap();
            assert_eq!(serde_json::from_str::<S>(&json).unwrap(), s, "{json}");
        }
    }
}
