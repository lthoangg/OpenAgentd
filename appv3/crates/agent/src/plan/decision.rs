//! The user's decision on a submitted plan. Submitting holds the turn on a
//! [`super::PLAN_APPROVAL_KIND`] question; each way out of it closes that
//! question, whose text becomes the `plan` call's result, and moves the
//! review ([`super::review`]):
//!
//! - **Approve** ([`AgentSession::approve_plan`]) marks the revision
//!   approved, answers the question, starts the goal when the user chose to
//!   keep going, and sends a visible user message that starts the turn
//!   implementing it.
//! - **Changes** are the user's comments, sent from the chat like any
//!   message; the message names the revision it answers in its
//!   `<plan-comments revision="n">` block ([`comments_revision`],
//!   [`record_changes_requested`]) and supersedes the question.
//! - **Any other message**, or **Stop**, closes the question with no
//!   decision: the plan is withdrawn, a draft again ([`close_text`]).
//!
//! Approve and Changes messages carry [`PLAN_DECISION_EXTRA`] so the
//! transcript draws them as a decision.

use super::{done_when, mark_approved, mark_changes_requested, sync, PlanDoc};
use crate::goal::GoalError;
use crate::question::Closed;
use crate::session::{AgentSession, SessionError, UserMessage};
use appv3_db::{self as db, PendingQuestion};
use appv3_tools::paths;
use serde_json::{json, Map, Value};

/// `extra` key of a user message that decides on a plan:
/// `{"decision": "approve" | "changes", "revision": n}`, plus `keep_going`
/// on an approval that started a goal.
pub const PLAN_DECISION_EXTRA: &str = "plan_decision";

/// Appended to an approval that started a goal.
pub(super) const KEEP_GOING_NOTE: &str = " The user chose to keep going until done: a session goal now runs this plan (see `<session_goal>`), so turns continue on their own. When output in this conversation proves the plan's Done when, call `update_goal` with status \"complete\".";

/// What a review an older version left open as a question returns when
/// startup closes it: the decision comes back as a message.
pub fn submitted_text(revision: u64) -> String {
    format!("Submitted plan revision {revision} for review. Your turn ends here; the user's decision arrives as their next message.")
}

/// What the held `plan` call returns when the user approves `revision`.
pub fn approved_text(revision: u64) -> String {
    format!("The user approved plan revision {revision}. Their approval follows as a message.")
}

/// Whether `q` is the question a submitted plan holds its turn on.
pub fn is_plan_question(q: &PendingQuestion) -> bool {
    q.kind().as_deref() == Some(super::PLAN_APPROVAL_KIND)
}

/// `decision` as the held `plan` call's result, after what its change
/// reported when the call also wrote the plan (`payload.saved`).
pub fn call_result(q: &PendingQuestion, decision: &str) -> String {
    let payload = db::codec::json_col(Some(&q.payload));
    match payload.as_ref().and_then(|p| p.get("saved")).and_then(Value::as_str).filter(|s| !s.is_empty()) {
        Some(saved) => format!("{saved}\n{decision}"),
        None => decision.to_string(),
    }
}

/// What the held `plan` call of question `q` returns when it closes for
/// `why` with no approval. Comments the user sent from the Plan tab already
/// sent the plan back; anything else withdraws it ([`withdraw_after`]).
pub fn close_text(q: &PendingQuestion, why: Closed) -> String {
    let revision = q.plan_revision().unwrap_or(0);
    let dir = paths::session_artifacts_dir(Some(&db::codec::api_uuid(&q.session_id)));
    // The review was in review when the question opened, so any sending back
    // since is this message's (on the revision the user saw, maybe edited).
    let sent_back = sync(&dir).is_some_and(|d| matches!(d.review, super::ReviewState::ChangesRequested { .. }));
    let decision = match why {
        _ if sent_back => format!("Not approved: the user sent comments on plan revision {revision}, which follow as a message. Revise the plan and submit it again."),
        Closed::Superseded => format!("Not approved: the user wrote a message instead of deciding, so plan revision {revision} is a draft again. Answer their message; submit the plan again before you implement it."),
        Closed::Dismissed | Closed::Expired => format!("Not approved: the user stopped the review, so plan revision {revision} is a draft again."),
    };
    call_result(q, &decision)
}

/// Question `q` closed with no approval: the plan it held is withdrawn
/// (a plan sent back with comments stays so).
pub fn withdraw_after(q: &PendingQuestion) {
    super::withdraw(&paths::session_artifacts_dir(Some(&db::codec::api_uuid(&q.session_id))));
}

/// The approval message: what the user sees (a decision chip in clients
/// that know it) and what the agent reads.
pub fn approval_text(doc: &PlanDoc, keep_going: bool) -> String {
    let goal = if keep_going { KEEP_GOING_NOTE } else { "" };
    format!("Approved plan revision {}. Implement the plan in `{}` from its first step, in order, verifying each step before the next.{goal}", doc.revision, doc.display_path())
}

#[derive(Debug, thiserror::Error)]
pub enum ApproveError {
    #[error("There is no plan to approve.")]
    NoPlan,
    #[error("The plan is at revision {current} now; review that revision.")]
    Moved { current: u64 },
    #[error("Revision {0} is already approved.")]
    AlreadyApproved(u64),
    #[error("Revision {0} is not waiting for approval: ask the agent to submit it again.")]
    NotInReview(u64),
    #[error("The agent is working. Approve once its turn ends.")]
    Busy,
    #[error(transparent)]
    Goal(#[from] GoalError),
    #[error(transparent)]
    Session(#[from] SessionError),
}

/// The user sent comments on plan `revision` from the chat: the plan was
/// sent back. A newer plan than `revision` is left as it is.
pub fn record_changes_requested(session_id: &str, revision: u64) {
    let dir = paths::session_artifacts_dir(Some(session_id));
    if sync(&dir).is_some_and(|d| d.revision == revision) {
        mark_changes_requested(&dir, revision);
    }
}

/// The plan revision a message's comments are on: the `revision` of the
/// `<plan-comments>` block the Plan tab writes into it (web
/// `plan-comments-block.ts`). `None` for a message without one.
pub fn comments_revision(message: &str) -> Option<u64> {
    let open = message.find("<plan-comments")?;
    let rest = &message[open + "<plan-comments".len()..];
    let attrs = &rest[..rest.find('>')?];
    let (_, after) = attrs.split_once(" revision=\"")?;
    after[..after.find('"')?].parse().ok()
}

/// The `extra` a decision message carries.
pub fn decision_extra(decision: &str, revision: u64, keep_going: bool) -> Map<String, Value> {
    let mut d = json!({"decision": decision, "revision": revision});
    if keep_going {
        d["keep_going"] = json!(true);
    }
    Map::from_iter([(PLAN_DECISION_EXTRA.to_string(), d)])
}

impl AgentSession {
    /// Approve plan `revision` of `session_id` and start the turn that
    /// implements it. `keep_going`: `Some(max_turns)` also starts a goal
    /// that runs the plan to its Done when, so that turn is the goal's first.
    /// Returns the approval message's id.
    pub async fn approve_plan(&self, session_id: &str, revision: u64, keep_going: Option<Option<i64>>) -> Result<String, ApproveError> {
        let _guard = self.user_message_lock.lock().await;
        // The plan's own question holds the turn; any other work refuses.
        let held = db::get_pending_question(&self.pool, session_id).await.ok().flatten().filter(is_plan_question);
        if self.is_busy() && !(held.is_some() && self.is_awaiting_question_answer()) {
            return Err(ApproveError::Busy);
        }
        let dir = paths::session_artifacts_dir(Some(session_id));
        let doc = sync(&dir).ok_or(ApproveError::NoPlan)?;
        if doc.revision != revision {
            return Err(ApproveError::Moved { current: doc.revision });
        }
        if doc.approved_revision == Some(revision) {
            return Err(ApproveError::AlreadyApproved(revision));
        }
        // In review, possibly edited by the user since it was submitted. A
        // plan submitted before reviews held the turn has no question.
        if doc.review.in_review().is_none() {
            return Err(ApproveError::NotInReview(revision));
        }
        // Checked before anything changes, so a refused goal approves nothing.
        let goal = match keep_going {
            Some(max_turns) => {
                let objective = done_when(&doc.content).unwrap_or_default();
                crate::goal::validate(&objective, max_turns)?;
                Some((objective, max_turns))
            }
            None => None,
        };
        // Before the turn starts, so its first `plan` call is guarded as
        // the approved plan.
        mark_approved(&dir, revision);
        if let Some((objective, max_turns)) = &goal {
            self.start_goal_from_plan(session_id, objective, *max_turns).await?;
        }
        if let Some(q) = held {
            self.answer_without_resume(&q.id, &call_result(&q, &approved_text(revision))).await;
        }
        let message = UserMessage {
            content: approval_text(&doc, goal.is_some()),
            session_id: session_id.to_string(),
            origin: "user".into(),
            extra: Some(decision_extra("approve", revision, goal.is_some())),
            ..Default::default()
        };
        let (_, message_id) = self.handle_user_message(message).await?;
        tracing::info!("plan_approved session_id={} revision={} keep_going={}", session_id, revision, goal.is_some());
        Ok(message_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::{save_agent, PlanChange, PlanTarget};

    #[test]
    fn the_approval_names_the_revision_and_the_file() {
        let d = tempfile::tempdir().unwrap();
        save_agent(d.path(), PlanTarget::DataDir, PlanChange::Write("## Plan")).unwrap();
        let doc = sync(d.path()).unwrap();
        let approved = approval_text(&doc, false);
        assert!(approved.starts_with("Approved plan revision 1. Implement the plan in"), "{approved}");
        assert!(approved.contains("from its first step, in order, verifying each step before the next."), "{approved}");
        assert!(!approved.contains("update_goal"), "{approved}");
        assert!(approval_text(&doc, true).ends_with(KEEP_GOING_NOTE));
    }

    #[test]
    fn a_decision_message_names_its_revision() {
        assert_eq!(Value::Object(decision_extra("approve", 3, true)), json!({"plan_decision": {"decision": "approve", "revision": 3, "keep_going": true}}));
        assert_eq!(Value::Object(decision_extra("changes", 2, false)), json!({"plan_decision": {"decision": "changes", "revision": 2}}));
    }

    #[test]
    fn comments_name_the_revision_they_are_on() {
        let block = "Please look.\n<plan-comments path=\".agents/plans/x.md\" revision=\"3\">\n**Comment 1**\n> a\n\nchange it\n</plan-comments>";
        assert_eq!(comments_revision(block), Some(3));
        assert_eq!(comments_revision("<plan-comments revision=\"12\">\nx\n</plan-comments>"), Some(12));
        assert_eq!(comments_revision("<plan-comments path=\"p.md\">\nx\n</plan-comments>"), None, "a block without a revision");
        assert_eq!(comments_revision("revision=\"3\" without a block"), None);
        assert_eq!(comments_revision("<plan-comments revision=\"x\">"), None);
    }
}
