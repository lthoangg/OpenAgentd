//! The questions a session waits on: an `ask_human` card the user answers
//! or dismisses, and the turn that resumes with the answer. What a running
//! turn will pause on when it ends is its [`Suspension`]. A plain question
//! nobody answers expires ([`crate::question_expiry`]).

use super::*;
use crate::question::QuestionState;

impl AgentSession {
    pub(crate) async fn has_open_question(&self) -> bool {
        db::get_pending_question(&self.pool, &self.session_id()).await.ok().flatten().is_some()
    }

    /// The senders' lock, for a message that may replace the open question. A
    /// turn that just paused on one still owns the session for a moment, and
    /// refuses the turn the message starts. Waited out with the lock free:
    /// the turn needs it to let go. A turn that never does (it died while
    /// pausing) is waited for 10 s, and then refuses the message as before.
    pub async fn lock_to_send(&self) -> tokio::sync::MutexGuard<'_, ()> {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            let mut turn = self.turn_generation.subscribe();
            let guard = self.user_message_lock.lock().await;
            if !(self.owns_turn() && self.is_awaiting_question_answer()) || tokio::time::Instant::now() >= deadline {
                return guard;
            }
            drop(guard);
            // Any move of the turn: let go, resumed by an answer, or stopped.
            let _ = tokio::time::timeout_at(deadline, turn.changed()).await;
        }
    }

    pub async fn dismiss_pending_question(&self, reason: &str, session_id: Option<&str>) {
        let sid = session_id.map(String::from).unwrap_or_else(|| self.session_id());
        if sid.is_empty() {
            return;
        }
        match db::get_pending_question(&self.pool, &sid).await {
            Ok(Some(q)) => {
                match self.close_question(&q, crate::question::Closed::from_reason(reason)).await {
                    Ok(Some(row)) => {
                        // Tell every connected client, or the card stays open
                        // and answerable (the answer would 409).
                        let api_sid = db::codec::api_uuid(&db::codec::db_id(&sid));
                        let qid = db::codec::api_uuid(&q.id);
                        store().push_event(&api_sid, &events::question_dismissed(&qid, &api_sid, QuestionState::of(&row).status()), true);
                        // This session no longer waits on it (a turn running
                        // beside the question reads it closed when it ends).
                        if db::codec::db_id(&sid) == db::codec::db_id(&self.session_id()) {
                            self.turn_suspension.lock().unwrap().clear_question();
                            if self.try_transition(Transition::DismissQuestion) {
                                self.finish_paused_turn(crate::plugins::TurnCompletedStatus::Stopped).await;
                            }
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

    /// The user sent a message instead of answering: it closes the open
    /// question and every tool call waiting for approval (not run).
    pub async fn supersede_for_user_message(&self, session_id: &str) {
        self.dismiss_pending_question("superseded", Some(session_id)).await;
        crate::approvals::supersede(session_id);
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
        self.cancel_question_expiry(&qid);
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
        let Some(q) = db::get_question(&self.pool, &db::codec::db_id(question_id)).await? else { return Ok(()) };
        if self.close_question(&q, crate::question::Closed::from_reason(reason)).await?.is_none() {
            return Ok(());
        }
        self.turn_suspension.lock().unwrap().clear_question();
        // Only a session paused on the question becomes idle: one opened
        // while the turn's other tools still run is left to that turn, which
        // reads the closed question when it ends.
        if self.try_transition(Transition::DismissQuestion) {
            self.emit_status(None);
            self.finish_paused_turn(crate::plugins::TurnCompletedStatus::Stopped).await;
        }
        Ok(())
    }

    /// Close question `q` for `why`; `None` when it was no longer open. A
    /// plan's question returns why it was not approved to its `plan` call,
    /// and the plan is withdrawn (`plan::decision`).
    async fn close_question(&self, q: &db::PendingQuestion, why: crate::question::Closed) -> anyhow::Result<Option<db::PendingQuestion>> {
        use crate::plan::decision;
        let plan = decision::is_plan_question(q);
        let content = plan.then(|| decision::close_text(q, why));
        let closed = crate::question::close_with(&self.pool, &q.id, why, content.as_deref()).await?;
        if closed.is_some() {
            self.cancel_question_expiry(&q.id);
        }
        if plan && closed.is_some() {
            decision::withdraw_after(q);
            tracing::info!("plan_review_withdrawn session_id={} question_id={} why={:?}", q.session_id, q.id, why);
        }
        Ok(closed)
    }

    /// Answer `question_id` with `content` as its call's result and leave the
    /// wait without resuming that turn: the caller starts the next turn
    /// itself (a plan's approval, whose message starts it).
    pub(crate) async fn answer_without_resume(&self, question_id: &str, content: &str) {
        let hold = db::hold_question(question_id).await;
        match crate::question::answer(&self.pool, &hold, &serde_json::json!([]), Some(content)).await {
            Ok(Some(_)) => {}
            Ok(None) => return,
            Err(e) => {
                tracing::warn!("question_answer_failed session_id={} question_id={} error={}", self.session_id(), question_id, e);
                return;
            }
        }
        self.turn_suspension.lock().unwrap().clear_question();
        if self.try_transition(Transition::DismissQuestion) {
            self.emit_status(None);
            self.finish_paused_turn(crate::plugins::TurnCompletedStatus::Stopped).await;
        }
    }

    /// A question the turn paused on was dismissed or superseded: the turn
    /// is over and no close will run, so its plugin completion is claimed
    /// here. The turn may still own the session while it releases that
    /// pause; the claim is one-shot, so its cleanup cannot report it again.
    pub(super) async fn finish_paused_turn(&self, status: crate::plugins::TurnCompletedStatus) {
        let sid = self.session_id();
        let Some(run_id) = self.pending_turn_run_id(&sid) else { return };
        if let Some(pending) = self.take_turn_completion(&sid, &run_id) {
            self.emit_turn_completed(pending, status).await;
        }
    }

    /// Override [`crate::question_expiry::REPLY_WINDOW`] (tests, and the
    /// restart pass that restores a deadline).
    #[doc(hidden)]
    pub fn set_question_reply_window(&self, window: Duration) {
        *self.question_reply_window.lock().unwrap() = window;
    }

    fn cancel_question_expiry(&self, id: &str) {
        if let Some((_, task)) = self.question_timer.lock().unwrap().take_if(|(owner, _)| owner == id) {
            task.abort();
        }
    }

    /// Expire `row` when the reply window since it was asked runs out, unless
    /// it is answered or closed first. Only a plain question expires.
    pub(crate) fn arm_question_expiry(&self, row: &db::PendingQuestion) {
        if !crate::question_expiry::expires(row) {
            return;
        }
        let window = *self.question_reply_window.lock().unwrap();
        let Some(left) = crate::question_expiry::time_left(row, window) else { return };
        let qid = row.id.clone();
        let me = self.me.clone();
        let mut timer = self.question_timer.lock().unwrap();
        let h = tokio::spawn(async move {
            tokio::time::sleep(left).await;
            if let Some(s) = me.upgrade() {
                s.expire_question(&qid, window).await;
            }
        });
        if let Some((_, old)) = timer.replace((row.id.clone(), h)) {
            old.abort();
        }
    }

    /// The reply window of `question_id` ran out: close it as expired, with
    /// the tool result the `questions.on_no_reply` setting asks for, and
    /// continue the turn on it. Nothing happens when it was answered or
    /// closed meanwhile, or a turn is running (a new message superseded it).
    async fn expire_question(&self, question_id: &str, window: Duration) {
        let _gate = self.question_gate.lock().await;
        // This task is the pending timer; drop its handle so the turn
        // started below does not abort it.
        if self.question_timer.lock().unwrap().take_if(|(_, h)| h.id() == tokio::task::id()).is_none() {
            return;
        }
        let sid = self.session_id();
        if self.owns_turn() {
            tracing::info!("question_expiry_skipped session_id={} question_id={} reason=turn_running", sid, question_id);
            return;
        }
        let action = appv3_core::runtime_settings::questions::question_settings().on_no_reply;
        let text = crate::question_expiry::expired_text(action, window);
        let row = match crate::question::expire(&self.pool, question_id, &text).await {
            Ok(Some(row)) => row,
            Ok(None) => return,
            Err(e) => {
                tracing::warn!("question_expiry_failed session_id={} question_id={} error={}", sid, question_id, e);
                return;
            }
        };
        tracing::info!("question_expired session_id={} question_id={} on_no_reply={}", sid, question_id, action.as_str());
        let api_sid = db::codec::api_uuid(&db::codec::db_id(&sid));
        let qid = db::codec::api_uuid(&row.id);
        store().push_event(&api_sid, &events::question_dismissed(&qid, &api_sid, QuestionState::of(&row).status()), true);
        self.resume_after_question_answer().await;
    }
}

#[tokio::test]
async fn closing_a_plain_question_releases_its_timer() {
    let dir = tempfile::tempdir().unwrap();
    let pool = db::create_pool(dir.path().join("oad.db")).await.unwrap();
    let provider: Arc<dyn appv3_providers::LlmProvider> = Arc::new(appv3_providers::mock::MockProvider::new(vec![]));
    let agent = crate::Agent::new(provider.clone(), "code", "test", vec![], Some("mock:mock".into()));
    let sid = db::create_session(&pool, db::NewSession { workspace: "/repo".into(), ..Default::default() }).await.unwrap().id;
    let session = AgentSession::new(agent, Some(sid.clone()), None, pool.clone(), Arc::new(move |_, _| Ok(provider.clone())), None);
    for n in 0..100 {
        let q = db::create_pending_question(&pool, &sid, &format!("call-{n}"), &[]).await.unwrap();
        session.arm_question_expiry(&q);
        let timer = session.question_timer.lock().unwrap().as_ref().unwrap().1.abort_handle();
        session.cancel_question_expiry("older-question");
        assert!(!timer.is_finished());
        if n % 2 == 0 {
            session.handle_question_dismiss(&q.id, "dismissed").await.unwrap();
        } else {
            session.handle_question_answer(&db::codec::api_uuid(&q.id), &serde_json::json!([])).await.unwrap();
        }
        assert!(session.question_timer.lock().unwrap().is_none(), "timer retained after closing question {n}");
        tokio::task::yield_now().await;
        assert!(timer.is_finished());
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
    /// Record the question the run paused on; the first is kept.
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
