//! A question's lifecycle (`appv3/AGENTS.md` → State machines): from the
//! card the agent opened to the answer that continues its turn.
//!
//! The `pending_questions` row keeps it in `status`. [`QuestionState`] is the
//! value it encodes, with one refinement the row cannot hold: an answer that
//! a running turn already continued with ([`QuestionState::Answered`]
//! `continued`), whose own resume call must then start nothing. That is the
//! session's memory ([`Tracked`]), in the same machine as the row's states,
//! not a second copy of one.
//!
//! [`resolve`] is the only caller of the queries that write `status`
//! (a test scans the crate for any other): the table decides the status
//! written, the query's own `WHERE status = 'pending'` decides a race.

use crate::broadcaster;
use crate::events::Envelope;
use crate::manager;
use crate::session_activity;
use crate::stream_store::store;
use appv3_core::machine::Machine;
use appv3_db::{self as db, DbPool, PendingQuestion, QuestionHold};
use serde_json::{json, Value};

/// Why a question closed without an answer.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Closed {
    /// The user, or Stop, dismissed the card.
    Dismissed,
    /// The user sent a new instruction instead of answering.
    Superseded,
    Expired,
}

impl Closed {
    /// The close a reason word names; anything unknown is a dismissal.
    pub fn from_reason(reason: &str) -> Self {
        match reason {
            "superseded" => Closed::Superseded,
            "expired" => Closed::Expired,
            _ => Closed::Dismissed,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QuestionState {
    /// The card is open and its turn waits.
    Pending,
    /// The answer is stored. `continued`: the turn that asked was still
    /// running and went on with it already, so the answer's own resume call
    /// starts nothing.
    Answered {
        continued: bool,
    },
    Closed(Closed),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QuestionEvent {
    Answer,
    Close(Closed),
    /// The running turn continued with the stored answer.
    Continue,
    /// The answer's resume call arrived.
    Resume,
}

pub struct QuestionMachine;

impl Machine for QuestionMachine {
    const NAME: &'static str = "question";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("pending", "answer", "answered"),
        ("pending", "close", "dismissed|superseded|expired"),
        ("answered", "continue", "continued"),
        // The resume call of an answer the turn continued with starts nothing;
        // any other starts the turn.
        ("continued", "resume", "answered"),
        ("answered", "resume", "answered"),
    ];
    type State = QuestionState;
    type Event = QuestionEvent;

    fn state_kind(s: &QuestionState) -> &'static str {
        match s {
            QuestionState::Pending => "pending",
            QuestionState::Answered { continued: false } => "answered",
            QuestionState::Answered { continued: true } => "continued",
            QuestionState::Closed(Closed::Dismissed) => "dismissed",
            QuestionState::Closed(Closed::Superseded) => "superseded",
            QuestionState::Closed(Closed::Expired) => "expired",
        }
    }

    fn event_kind(e: &QuestionEvent) -> &'static str {
        match e {
            QuestionEvent::Answer => "answer",
            QuestionEvent::Close(_) => "close",
            QuestionEvent::Continue => "continue",
            QuestionEvent::Resume => "resume",
        }
    }

    fn step(s: &QuestionState, e: &QuestionEvent) -> Option<QuestionState> {
        use QuestionState as S;
        Some(match (s, e) {
            (S::Pending, QuestionEvent::Answer) => S::Answered { continued: false },
            (S::Pending, QuestionEvent::Close(why)) => S::Closed(*why),
            (S::Answered { continued: false }, QuestionEvent::Continue) => S::Answered { continued: true },
            (S::Answered { .. }, QuestionEvent::Resume) => S::Answered { continued: false },
            _ => return None,
        })
    }
}

impl QuestionState {
    /// The state the row encodes (never `continued`: that is only memory).
    /// An unknown status reads as dismissed, which asks nothing (the database
    /// refuses one; see migration 00000034).
    pub fn of(row: &PendingQuestion) -> QuestionState {
        match row.status.as_str() {
            "pending" => QuestionState::Pending,
            "answered" => QuestionState::Answered { continued: false },
            "superseded" => QuestionState::Closed(Closed::Superseded),
            "expired" => QuestionState::Closed(Closed::Expired),
            _ => QuestionState::Closed(Closed::Dismissed),
        }
    }

    /// The `status` column value.
    pub fn status(&self) -> &'static str {
        match self {
            QuestionState::Pending => "pending",
            QuestionState::Answered { .. } => "answered",
            QuestionState::Closed(Closed::Dismissed) => "dismissed",
            QuestionState::Closed(Closed::Superseded) => "superseded",
            QuestionState::Closed(Closed::Expired) => "expired",
        }
    }

    pub fn is_pending(&self) -> bool {
        *self == QuestionState::Pending
    }
}

/// Answer the question `hold` holds with `answers`; `content` is the tool
/// result the agent reads (it replaces the default summary). `None` when it
/// was no longer open.
pub async fn answer(pool: &DbPool, hold: &QuestionHold, answers: &Value, content: Option<&str>) -> anyhow::Result<Option<PendingQuestion>> {
    resolve(pool, hold, QuestionEvent::Answer, Some(answers), content).await
}

/// [`answer`] for a caller that holds nothing: the hold is taken here.
pub async fn answer_by_id(pool: &DbPool, question_id: &str, answers: &Value) -> anyhow::Result<Option<PendingQuestion>> {
    let hold = db::hold_question(question_id).await;
    answer(pool, &hold, answers, None).await
}

/// Close question `question_id` for `why`; `None` when it was no longer open.
pub async fn close(pool: &DbPool, question_id: &str, why: Closed) -> anyhow::Result<Option<PendingQuestion>> {
    close_with(pool, question_id, why, None).await
}

/// [`close`] with `content` as the tool result the agent reads instead of
/// the default for `why`.
pub async fn close_with(pool: &DbPool, question_id: &str, why: Closed, content: Option<&str>) -> anyhow::Result<Option<PendingQuestion>> {
    let hold = db::hold_question(question_id).await;
    resolve(pool, &hold, QuestionEvent::Close(why), None, content).await
}

/// Close question `question_id` as expired (nobody answered in time), with
/// `content` as the tool result the agent reads; `None` when it was no
/// longer open. Only plain questions expire (`crate::question_expiry`).
pub async fn expire(pool: &DbPool, question_id: &str, content: &str) -> anyhow::Result<Option<PendingQuestion>> {
    let hold = db::hold_question(question_id).await;
    resolve(pool, &hold, QuestionEvent::Close(Closed::Expired), None, Some(content)).await
}

/// Kinds of card whose tool is gone (`secret`, v4.0.0). Shown as a plain
/// question, a secret request would ask for a key in the chat's text field,
/// so one an older version left open is dismissed instead.
const REMOVED_KINDS: &[&str] = &["secret_request"];

/// Dismiss every open card of a [`REMOVED_KINDS`] kind; run at startup,
/// before any session reads its question. Returns how many it closed.
pub async fn close_removed_cards(pool: &DbPool) -> anyhow::Result<usize> {
    let mut closed = 0;
    for kind in REMOVED_KINDS {
        for id in db::pending_question_ids_of_kind(pool, kind).await? {
            if close(pool, &id, Closed::Dismissed).await?.is_some() {
                tracing::info!("removed_card_dismissed kind={} question_id={}", kind, id);
                closed += 1;
            }
        }
    }
    Ok(closed)
}

/// Move the open question `hold` holds by `event` and write the status the
/// table lands on: the only writer of `pending_questions.status` after the
/// insert. Only a `Pending` question moves here, so another resolution wins
/// the race, and a lost one answers `None` (the caller must not resume).
async fn resolve(pool: &DbPool, hold: &QuestionHold, event: QuestionEvent, answers: Option<&Value>, content: Option<&str>) -> anyhow::Result<Option<PendingQuestion>> {
    let Some(to) = QuestionMachine::step(&QuestionState::Pending, &event) else { return Ok(None) };
    db::resolve_held_question(pool, hold, to.status(), answers, content).await
}

/// The session's memory of the one question whose answer the turn that
/// asked it continued with. At most one question is in that state at a
/// time: a new answer replaces the last, whose resume call has long come.
#[derive(Debug, Default)]
pub(crate) struct Tracked(Option<(String, QuestionState)>);

impl Tracked {
    /// The running turn continued with the answer to `question_id`.
    pub(crate) fn continued(&mut self, question_id: &str) {
        let mut state = QuestionState::Answered { continued: false };
        if let Some(next) = QuestionMachine::step(&state, &QuestionEvent::Continue) {
            state = next;
        }
        self.0 = Some((question_id.to_string(), state));
    }

    /// The resume call of `question_id`'s answer arrived: `true` when the
    /// turn already continued with it, so nothing starts.
    pub(crate) fn resume_is_spent(&mut self, question_id: &str) -> bool {
        let Some((tracked, state)) = &self.0 else { return false };
        if tracked != question_id {
            return false;
        }
        let spent = matches!(state, QuestionState::Answered { continued: true });
        // The resume call is the last move of the answer: nothing to track after it.
        if QuestionMachine::step(state, &QuestionEvent::Resume).is_some() {
            self.0 = None;
        }
        spent
    }
}

/// End the session's turn for the clients: the stream reports done, and
/// the session's activity reads completed.
pub async fn end_turn(pool: &DbPool, sid: &str) {
    store().push_event(sid, &Envelope::from_parts("done", json!({})), false);
    store().mark_done(sid);
    let payload = session_activity::with_activity(pool, sid, json!({"session_id": sid, "status": "completed"})).await;
    broadcaster::publish("session_turn_completed", payload);
}

/// Hand the answer to the session's agent: the live one serving it, or a
/// session started for it in the row's workspace. `false` when no agent can
/// take it, and the caller ends the turn.
pub async fn resume_agent(pool: &DbPool, sid: &str, qid: &str) -> bool {
    // Resume only a live session in the row's workspace; another one bound
    // to this id would run the resumed turn's tools in the wrong directory.
    let row = db::get_session(pool, sid).await.ok().flatten();
    let persisted = row.as_ref().filter(|r| !r.workspace.is_empty()).map(|r| manager::validate_workspace(&r.workspace, false).unwrap_or_else(|_| r.workspace.clone()));
    let live = manager::find_live_session_serving_session(sid).filter(|a| match &persisted {
        Some(ws) if a.workspace() != *ws => {
            tracing::warn!("question_resume_workspace_mismatch session_id={} live={} persisted={}", sid, a.workspace(), ws);
            false
        }
        _ => true,
    });
    let agent = match live {
        Some(a) => a,
        None => {
            let Some(row) = row else {
                tracing::warn!("question_resume_session_not_resumable session_id={}", sid);
                return false;
            };
            if row.workspace.is_empty() {
                tracing::warn!("question_resume_session_not_resumable session_id={} workspace=None", sid);
                return false;
            }
            match manager::get_or_start_agent_session(&row.workspace, Some(sid)).await {
                Ok(Some(a)) => a,
                _ => {
                    tracing::warn!("question_resume_no_live_agent session_id={}", sid);
                    return false;
                }
            }
        }
    };
    if agent.session_id() != sid {
        if agent.is_busy() {
            tracing::warn!("question_resume_agent_busy_elsewhere session_id={} current_sid={}", sid, agent.session_id());
            return false;
        }
        if agent.attach_to_session(sid, None).await.is_err() {
            return false;
        }
    }
    // A turn still running (the question opened beside other tool calls)
    // takes the answer itself; it counts as resumed.
    agent.resume_after_answer(qid).await;
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use QuestionEvent as E;
    use QuestionState as S;

    fn states() -> Vec<S> {
        vec![S::Pending, S::Answered { continued: false }, S::Answered { continued: true }, S::Closed(Closed::Dismissed), S::Closed(Closed::Superseded), S::Closed(Closed::Expired)]
    }

    /// `check_table` compares one target kind; the close lists the three
    /// targets its reason picks between (as the scheduler's test does).
    #[test]
    fn step_lands_only_where_the_table_says() {
        let events = [E::Answer, E::Close(Closed::Dismissed), E::Close(Closed::Superseded), E::Close(Closed::Expired), E::Continue, E::Resume];
        let mut wrong = Vec::new();
        let mut reached = std::collections::HashSet::new();
        for s in states() {
            for e in events {
                let (from, ev) = (QuestionMachine::state_kind(&s), QuestionMachine::event_kind(&e));
                let row = QuestionMachine::TRANSITIONS.iter().find(|(f, k, _)| *f == from && *k == ev);
                match (row, QuestionMachine::step(&s, &e)) {
                    (Some((_, _, to)), Some(next)) if to.split('|').any(|t| t == QuestionMachine::state_kind(&next)) => {
                        reached.insert((from, ev));
                    }
                    (None, None) => {}
                    (row, next) => wrong.push(format!("{from} --{e:?}--> table {:?}, step {next:?}", row.map(|r| r.2))),
                }
            }
        }
        let unreached: Vec<_> = QuestionMachine::TRANSITIONS.iter().filter(|(f, e, _)| !reached.contains(&(*f, *e))).collect();
        assert!(wrong.is_empty() && unreached.is_empty(), "{wrong:#?}\nunreached: {unreached:?}");
    }

    #[test]
    fn the_states_are_the_ones_the_database_accepts() {
        let accepted = appv3_db::migrations::status_values("pending_questions");
        for s in states() {
            assert!(accepted.contains(&s.status()), "{s:?}");
        }
        for status in accepted {
            let row = db_row(status);
            assert_eq!(S::of(&row).status(), *status, "{status} does not round-trip");
        }
    }

    fn db_row(status: &str) -> PendingQuestion {
        PendingQuestion {
            id: "q".into(),
            session_id: "s".into(),
            tool_call_id: "c".into(),
            payload: "{}".into(),
            status: status.into(),
            answers: None,
            created_at: "t".into(),
            answered_at: None,
        }
    }

    /// A question closes once: a dismissal after an answer, or a second
    /// answer, is the lost race, not a move.
    #[test]
    fn a_closed_question_takes_no_answer_and_no_second_close() {
        for s in [S::Answered { continued: false }, S::Closed(Closed::Dismissed), S::Closed(Closed::Superseded), S::Closed(Closed::Expired)] {
            assert_eq!(QuestionMachine::step(&s, &E::Answer), None, "{s:?}");
            assert_eq!(QuestionMachine::step(&s, &E::Close(Closed::Dismissed)), None, "{s:?}");
        }
        assert_eq!(QuestionMachine::step(&S::Pending, &E::Resume), None, "nothing answered, nothing to resume");
        assert_eq!(QuestionMachine::step(&S::Closed(Closed::Dismissed), &E::Continue), None, "a turn continues only with an answer");
    }

    #[test]
    fn a_resume_that_follows_a_continued_answer_starts_nothing_once() {
        let mut t = Tracked::default();
        assert!(!t.resume_is_spent("q1"), "no turn continued with it: the resume starts the turn");
        t.continued("q1");
        assert!(!t.resume_is_spent("q2"), "another question's resume is not spent");
        assert!(t.resume_is_spent("q1"));
        assert!(!t.resume_is_spent("q1"), "spent once");
    }

    async fn pool() -> (tempfile::TempDir, DbPool) {
        let dir = tempfile::tempdir().unwrap();
        let pool = db::create_pool(dir.path().join("t.db")).await.unwrap();
        (dir, pool)
    }

    /// An answer and a dismissal land together: exactly one wins, the other
    /// reads a closed question and changes nothing, and the row says which.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn an_answer_and_a_dismissal_racing_resolve_the_question_once() {
        let (_d, pool) = pool().await;
        let sid = uuid::Uuid::now_v7().to_string();
        db::create_session(&pool, db::NewSession { id: Some(uuid::Uuid::parse_str(&sid).unwrap()), ..Default::default() }).await.unwrap();
        for i in 0..20 {
            let q = db::create_pending_question(&pool, &sid, &format!("c{i}"), &[serde_json::json!({"question": "Which?"})]).await.unwrap();
            let answers = serde_json::json!([["a"]]);
            let (a, c) = tokio::join!(answer_by_id(&pool, &q.id, &answers), close(&pool, &q.id, Closed::Dismissed));
            let (a, c) = (a.unwrap(), c.unwrap());
            assert_eq!(a.is_some() as u8 + c.is_some() as u8, 1, "exactly one resolution wins");
            let row = db::get_question(&pool, &q.id).await.unwrap().unwrap();
            assert_eq!(row.status, if a.is_some() { "answered" } else { "dismissed" });
        }
    }

    /// `pending_questions.status` is written only through [`resolve`]
    /// (`appv3/AGENTS.md` → State machines).
    #[test]
    fn only_the_question_machine_writes_the_status() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut offenders = vec![];
        let mut stack = vec![root.clone()];
        while let Some(dir) = stack.pop() {
            for entry in std::fs::read_dir(&dir).unwrap().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                if path.extension().is_none_or(|e| e != "rs") || path.ends_with("src/question.rs") {
                    continue;
                }
                let src = std::fs::read_to_string(&path).unwrap();
                for (n, line) in src.lines().enumerate() {
                    if line.contains("resolve_held_question") || line.contains("resolve_pending_question") {
                        offenders.push(format!("{}:{}", path.strip_prefix(&root).unwrap().display(), n + 1));
                    }
                }
            }
        }
        assert!(offenders.is_empty(), "resolve questions through question::{{answer, answer_by_id, close}}: {offenders:?}");
    }
}
