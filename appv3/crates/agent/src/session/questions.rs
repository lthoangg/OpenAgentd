//! The questions a session waits on: an `ask_user` card the user answers
//! or dismisses, and the turn that resumes with the answer. What a running
//! turn will pause on when it ends is its [`Suspension`].

use super::*;

/// The status a question is closed with, for a dismiss `reason`
/// (`_normalize_question_status`).
fn normalize_question_status(s: &str) -> &'static str {
    match s {
        "answered" => "answered",
        "superseded" => "superseded",
        "expired" => "expired",
        _ => "dismissed",
    }
}

impl AgentSession {
    pub(crate) async fn has_open_question(&self) -> bool {
        db::get_pending_question(&self.pool, &self.session_id()).await.ok().flatten().is_some()
    }

    pub async fn dismiss_pending_question(&self, reason: &str, session_id: Option<&str>) {
        let sid = session_id.map(String::from).unwrap_or_else(|| self.session_id());
        if sid.is_empty() {
            return;
        }
        match db::get_pending_question(&self.pool, &sid).await {
            Ok(Some(q)) => {
                let status = normalize_question_status(reason);
                match crate::question::close(&self.pool, &q.id, crate::question::Closed::from_reason(reason)).await {
                    Ok(Some(_)) => {
                        // Tell every connected client, or the card stays open
                        // and answerable (the answer would 409).
                        let api_sid = db::codec::api_uuid(&db::codec::db_id(&sid));
                        let qid = db::codec::api_uuid(&q.id);
                        store().push_event(&api_sid, &events::question_dismissed(&qid, &api_sid, status), true);
                        // This session no longer waits on it (a turn running
                        // beside the question reads it closed when it ends).
                        if db::codec::db_id(&sid) == db::codec::db_id(&self.session_id()) {
                            self.turn_suspension.lock().unwrap().clear_question();
                            self.try_transition(Transition::DismissQuestion);
                        }
                    }
                    Ok(None) => {}
                    Err(e) => tracing::warn!("dismiss_pending_question_failed error={}", e),
                }
            }
            Ok(None) => {}
            Err(e) => tracing::warn!("dismiss_pending_question_failed error={}", e),
        }
    }

    pub async fn handle_question_answer(&self, question_id: &str, answers: &Value) -> anyhow::Result<()> {
        if crate::question::answer_by_id(&self.pool, question_id, answers).await?.is_some() {
            self.resume_after_answer(question_id).await;
        }
        Ok(())
    }

    /// Continue the turn after `question_id` was answered. A turn that is
    /// still running (the question opened beside other tool calls) picks the
    /// answer up itself when those calls finish, so nothing starts here.
    pub async fn resume_after_answer(&self, question_id: &str) {
        let _gate = self.question_gate.lock().await;
        let qid = db::codec::db_id(question_id);
        let continued = self.question_track.lock().unwrap().resume_is_spent(&qid);
        if continued || self.owns_turn() {
            tracing::info!("question_answer_left_to_running_turn session_id={} question_id={}", self.session_id(), question_id);
            return;
        }
        self.resume_after_question_answer().await;
    }

    /// Start the turn again with the answer to what the session waits on (a
    /// question, or the lead's reply to a member). The turn that paused may
    /// still be winding down (it tells the lead before it lets go), so the
    /// resume waits for it: claiming on top of it, its cleanup released the
    /// new turn's claim.
    pub async fn resume_after_question_answer(&self) {
        if self.owns_turn() {
            self.wait_turn_finished().await;
        }
        *self.turn_suspension.lock().unwrap() = Suspension::None;
        // Not waiting any more (dismissed meanwhile, or a turn took over):
        // there is nothing to resume.
        if !self.try_transition(Transition::Resume) {
            tracing::info!("question_resume_skipped session_id={} state={}", self.session_id(), self.state());
            return;
        }
        self.emit_status(None);
        self.spawn_turn(TurnOptions::of(TurnOrigin::QuestionResume));
    }

    pub async fn handle_question_dismiss(&self, question_id: &str, reason: &str) -> anyhow::Result<()> {
        if crate::question::close(&self.pool, question_id, crate::question::Closed::from_reason(reason)).await?.is_none() {
            return Ok(());
        }
        self.turn_suspension.lock().unwrap().clear_question();
        // Only a session paused on the question becomes idle: one opened
        // while the turn's other tools still run is left to that turn, which
        // reads the closed question when it ends.
        if self.try_transition(Transition::DismissQuestion) {
            self.emit_status(None);
        }
        Ok(())
    }
}

/// What a running turn will pause on when it ends (`AgentSession::turn_suspension`).
#[derive(Clone, Debug, Default, PartialEq)]
pub(super) enum Suspension {
    #[default]
    None,
    /// A question the turn asked: its id.
    Question(String),
}

impl Suspension {
    /// Record the question the run's metadata says it paused on; the
    /// first is kept.
    pub(super) fn record(&mut self, question: Option<String>) {
        if let (Suspension::None, Some(q)) = (&*self, question) {
            *self = Suspension::Question(q);
        }
    }

    pub(super) fn clear_question(&mut self) {
        if matches!(self, Suspension::Question(_)) {
            *self = Suspension::None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::normalize_question_status;

    /// Every status a question is resolved with, and `pending`, is one the database accepts.
    #[test]
    fn question_statuses_are_ones_the_database_accepts() {
        let accepted = appv3_db::migrations::status_values("pending_questions");
        for reason in ["answered", "superseded", "expired", "dismissed", "anything else", "pending"] {
            let status = if reason == "pending" { "pending" } else { normalize_question_status(reason) };
            assert!(accepted.contains(&status), "{status}");
        }
    }
}
