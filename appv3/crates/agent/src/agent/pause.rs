//! A step whose calls wait on a person: which one the turn pauses on, and
//! what the others get instead.
//!
//! `ask_human` runs before the step's other calls (so its card is open while
//! they work) and wins: the answer may change a plan or a change to
//! confirm. Without a question, the first change to confirm opens its card,
//! and without one of those the last plan submission opens the review. Every
//! other submission still saves its plan, held back from review.

use super::{submits_plan, SUBMIT_DEFERRED, SUBMIT_MERGED};
use appv3_providers::ToolCall;

/// The call the turn pauses on. `R` is the outcome of a question that
/// already opened.
pub(super) enum Pause<R> {
    /// The step's `ask_human` call opened early, with its outcome.
    Asked { primary: ToolCall, outcome: R },
    /// A change to confirm; it runs now and opens its card.
    Confirm(ToolCall),
    /// A plan submission; it runs now and opens the review.
    Submit(ToolCall),
}

pub(super) struct PauseStep<R> {
    pub pause: Pause<R>,
    /// Changes to confirm that wait for the paused call, unrun.
    pub deferred_confirms: Vec<ToolCall>,
    /// Submissions that save without opening a review, in order, and the
    /// note their results start with.
    pub held: Vec<ToolCall>,
    pub held_reason: &'static str,
}

/// `pausing`: the step's calls besides `ask_human` that wait on a person
/// (plan submissions and changes to confirm), in the order written. `None`
/// when nothing waits.
pub(super) fn plan<R>(asked: Option<(ToolCall, R)>, pausing: Vec<ToolCall>) -> Option<PauseStep<R>> {
    let (mut submits, confirms): (Vec<ToolCall>, Vec<ToolCall>) = pausing.into_iter().partition(submits_plan);
    let mut confirms = confirms.into_iter();
    let (pause, held_reason) = match asked {
        Some((primary, outcome)) => (Pause::Asked { primary, outcome }, SUBMIT_DEFERRED),
        None => match confirms.next() {
            Some(first) => (Pause::Confirm(first), SUBMIT_DEFERRED),
            None => (Pause::Submit(submits.pop()?), SUBMIT_MERGED),
        },
    };
    Some(PauseStep { pause, deferred_confirms: confirms.collect(), held: submits, held_reason })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(id: &str, name: &str, args: &str) -> ToolCall {
        serde_json::from_value(serde_json::json!({"id": id, "function": {"name": name, "arguments": args}})).unwrap()
    }
    fn submit(id: &str) -> ToolCall {
        call(id, super::super::PLAN, r#"{"submit":true}"#)
    }
    fn ids(calls: &[ToolCall]) -> Vec<&str> {
        calls.iter().map(|c| c.id.as_str()).collect()
    }

    #[test]
    fn nothing_waits_without_a_question_or_pausing_call() {
        assert!(plan::<()>(None, vec![]).is_none());
    }

    #[test]
    fn a_question_holds_every_submission_back() {
        let step = plan(Some((call("q", "ask_human", "{}"), 7)), vec![submit("s1"), submit("s2")]).unwrap();
        assert!(matches!(step.pause, Pause::Asked { ref primary, outcome: 7 } if primary.id == "q"));
        assert_eq!(ids(&step.held), ["s1", "s2"]);
        assert_eq!(step.held_reason, SUBMIT_DEFERRED);
    }

    #[test]
    fn the_last_submission_opens_the_review() {
        let step = plan::<()>(None, vec![submit("s1"), submit("s2")]).unwrap();
        assert!(matches!(step.pause, Pause::Submit(ref c) if c.id == "s2"));
        assert_eq!(ids(&step.held), ["s1"]);
        assert_eq!(step.held_reason, SUBMIT_MERGED);
    }

    #[test]
    fn a_change_to_confirm_opens_before_any_submission() {
        let step = plan::<()>(None, vec![submit("s1"), call("c1", "confirmable", "{}"), call("c2", "confirmable", "{}")]).unwrap();
        assert!(matches!(step.pause, Pause::Confirm(ref c) if c.id == "c1"));
        assert_eq!(ids(&step.deferred_confirms), ["c2"]);
        assert_eq!(ids(&step.held), ["s1"]);
        assert_eq!(step.held_reason, SUBMIT_DEFERRED);
    }
}
