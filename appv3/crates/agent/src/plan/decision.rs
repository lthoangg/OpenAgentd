//! The user's decision on a submitted plan. Submitting does not hold the
//! turn: `plan` with `submit: true` returns [`super::submitted_text`] and
//! the revision stays in review ([`super::review`]) while the agent replies.
//! The decision arrives later as a message:
//!
//! - **Approve** ([`AgentSession::approve_plan`]) marks the revision
//!   approved, starts the goal when the user chose to keep going, and sends
//!   a visible user message that starts the turn implementing it. It is
//!   refused while a turn is running.
//! - **Changes** are the user's comments, sent from the chat like any
//!   message; the message names the revision it answers in its
//!   `<plan-comments revision="n">` block ([`comments_revision`],
//!   [`record_changes_requested`]).
//! - A message that is not a decision, or Stop, leaves the plan in review.
//!
//! Approve and Changes messages carry [`PLAN_DECISION_EXTRA`] so the
//! transcript draws them as a decision.

use super::{done_when, mark_approved, mark_changes_requested, sync, PlanDoc};
use crate::goal::GoalError;
use crate::session::{AgentSession, SessionError, UserMessage};
use appv3_tools::paths;
use serde_json::{json, Map, Value};

/// `extra` key of a user message that decides on a plan:
/// `{"decision": "approve" | "changes", "revision": n}`, plus `keep_going`
/// on an approval that started a goal.
pub const PLAN_DECISION_EXTRA: &str = "plan_decision";

/// Appended to an approval that started a goal.
pub(super) const KEEP_GOING_NOTE: &str = " The human chose to keep going until done: a session goal now runs this plan (see `<session_goal>`), so turns continue on their own. When output in this conversation proves the plan's Done when, call `update_goal` with status \"complete\".";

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
        let _guard = self.lock_to_send().await;
        if self.is_busy() {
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
        // In review, possibly edited by the user since it was submitted.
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
