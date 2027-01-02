//! Tool calls waiting for the user's approval (an "ask" verdict from the
//! permission rules or a plugin).
//!
//! A waiting call does not pause the turn: its future waits here, in its
//! session's queue, and the turn goes on around it (other calls keep
//! running). One card per session is open at a time, the front of the
//! queue; the rest wait behind it. When the front is answered the next
//! one is checked against the rules again first, so **Always allow** on
//! the first of several identical calls lets the others run with no card.
//!
//! The queue lives in memory: a card ends with its call. When the user
//! stops the turn the call's future is dropped, and its [`Waiting`] guard
//! takes the card away; a server restart takes them all, and the restart
//! resume reports the call as cut off. A message the user sends while
//! cards are open closes them ([`supersede`]).
//!
//! Events (session stream): `approval_requested` when a card opens or the
//! number waiting behind it changes, `approval_resolved` when it closes.
//! The stream store keeps the open card's latest frame and replays it on
//! every attach, as it does an open question, so a client that opens the
//! session late (a notification, a reload) still gets the card.
//! The global stream's `session_activity` carries `needs_input` while a
//! session has a card open, and the phone gets the `input_needed`
//! notification questions use.

use crate::broadcaster;
use crate::events::Envelope;
use crate::stream_store::store;
use appv3_core::runtime_settings::permissions::Rule;
use appv3_db as db;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Mutex, OnceLock};
use tokio::sync::oneshot;

/// Why a card asks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reason {
    /// A permission rule (its text, e.g. `shell: git push *: ask`).
    Rule(String),
    /// A shell command that runs something its text does not show, with
    /// rules about commands to check it against.
    Unclear,
    /// A plugin's `tool.before` returned `{ action: "ask", reason }`.
    Plugin { plugin: String, reason: Option<String> },
}

/// What the user sees on a card.
#[derive(Debug, Clone)]
pub struct Card {
    pub id: String,
    /// The session, in its API form.
    pub session_id: String,
    /// The waiting call's own id (a nested call's is `parent.n`).
    pub call_id: String,
    /// The transcript row the card belongs to: the call's own, or for a
    /// call inside `script`, the script's.
    pub tool_call_id: String,
    pub in_script: bool,
    pub agent_name: String,
    pub tool: String,
    /// The command, `server / tool`, the patch's file operations, …
    pub subject: String,
    /// The call's arguments, as the model sent them.
    pub arguments: Value,
    pub reasons: Vec<Reason>,
    /// The rule **Always allow** adds; `None` hides the button.
    pub always: Option<Rule>,
}

impl Card {
    pub fn to_json(&self, waiting: usize) -> Value {
        let reasons: Vec<Value> = self
            .reasons
            .iter()
            .map(|r| match r {
                Reason::Unclear => json!({"kind": "unclear"}),
                Reason::Rule(rule) => json!({"kind": "rule", "rule": rule}),
                Reason::Plugin { plugin, reason } => json!({"kind": "plugin", "plugin": plugin, "reason": reason}),
            })
            .collect();
        json!({
            "approval_id": self.id,
            "session_id": self.session_id,
            "tool_call_id": self.tool_call_id,
            "in_script": self.in_script,
            "agent": self.agent_name,
            "tool": self.tool,
            "subject": self.subject,
            "arguments": self.arguments,
            "reasons": reasons,
            "always_rule": self.always.as_ref().map(|r| r.subject.to_string()),
            "waiting": waiting,
        })
    }
}

/// What the user chose on a card.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Choice {
    AllowOnce,
    AlwaysAllow,
    /// With what they typed, if anything.
    Deny(Option<String>),
}

/// How a waiting call ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    AllowOnce,
    /// **Always allow**: the rule added, or why it could not be saved (the
    /// call runs once either way).
    AlwaysAllow(Result<Rule, String>),
    Deny(Option<String>),
    /// The user sent a message instead of answering.
    Superseded,
    /// Checked again when its turn in the queue came, the rules no longer
    /// ask: they allow (`None`) or deny (the refusal text).
    Rechecked(Option<String>),
}

impl Answer {
    fn outcome(&self) -> &'static str {
        match self {
            Answer::AllowOnce => "allowed",
            Answer::AlwaysAllow(Ok(_)) => "always_allowed",
            Answer::AlwaysAllow(Err(_)) => "allowed",
            Answer::Deny(_) => "denied",
            Answer::Superseded => "superseded",
            Answer::Rechecked(None) => "allowed",
            Answer::Rechecked(Some(_)) => "denied",
        }
    }
}

/// Asked when a queued card reaches the front: `Some` resolves it with no
/// card (the rules changed meanwhile).
pub type Recheck = Box<dyn Fn() -> Option<Answer> + Send>;

struct Entry {
    card: Card,
    tx: Vec<oneshot::Sender<Answer>>,
    recheck: Recheck,
    /// Shown to the user (the front, checked).
    open: bool,
}

type Queues = HashMap<String, VecDeque<Entry>>;

fn queues() -> &'static Mutex<Queues> {
    static Q: OnceLock<Mutex<Queues>> = OnceLock::new();
    Q.get_or_init(Default::default)
}

fn api_sid(session_id: &str) -> String {
    db::codec::api_uuid(&db::codec::db_id(session_id))
}

/// Something to tell clients, gathered under the lock and sent after it.
enum Note {
    Requested(Box<Card>, usize, bool),
    Resolved { sid: String, id: String, tool_call_id: String, call_id: String, outcome: &'static str, rule: Option<String>, rule_error: Option<String> },
    Activity(String, bool),
}

fn send(notes: Vec<Note>) {
    for n in notes {
        match n {
            Note::Requested(card, waiting, first_time) => {
                let mut data = card.to_json(waiting);
                data["type"] = json!("approval_requested");
                store().push_event(&card.session_id, &Envelope::typed(data), true);
                if first_time {
                    tracing::info!("approval_opened session_id={} approval_id={} tool={} waiting={}", card.session_id, card.id, card.tool, waiting);
                    notify(&card);
                }
            }
            Note::Resolved { sid, id, tool_call_id, call_id, outcome, rule, rule_error } => {
                tracing::info!("approval_resolved session_id={} approval_id={} call_id={} outcome={}", sid, id, call_id, outcome);
                let data = json!({"type": "approval_resolved", "approval_id": id, "session_id": sid, "tool_call_id": tool_call_id, "outcome": outcome, "rule": rule, "rule_error": rule_error});
                store().push_event(&sid, &Envelope::typed(data), true);
            }
            Note::Activity(sid, open) => {
                let activity = if open { crate::session_activity::SessionActivity::NeedsInput } else { crate::session_activity::SessionActivity::Working };
                broadcaster::publish("session_activity", json!({"session_id": sid, "activity": activity.as_str()}));
            }
        }
    }
}

/// The phone and desktop notification questions use.
fn notify(card: &Card) {
    let Some(pool) = crate::manager::try_pool() else { return };
    let (sid, qid) = (card.session_id.clone(), card.id.clone());
    let first_line = card.subject.lines().next().unwrap_or_default().to_string();
    let body = if first_line.is_empty() || first_line == card.tool { card.tool.clone() } else { format!("{}: {}", card.tool, first_line) };
    tokio::spawn(async move {
        crate::tools::publish_input_needed(&pool, &sid, Some(&qid), "Approve tool", crate::tools::Ask::Open, |title| match title {
            Some(t) if !t.trim().is_empty() => format!("{t}: {body}"),
            _ => body,
        })
        .await;
    });
}

/// Open the queue's front if it is not open yet: checked against the
/// rules again first (resolving it when they no longer ask), then shown.
fn advance(sid: &str, q: &mut VecDeque<Entry>, notes: &mut Vec<Note>) {
    while let Some(front) = q.front_mut() {
        if front.open {
            return;
        }
        if let Some(ans) = (front.recheck)() {
            let e = q.pop_front().expect("front");
            notes.push(resolved(sid, &e.card, &ans));
            for tx in e.tx {
                let _ = tx.send(ans.clone());
            }
            continue;
        }
        front.open = true;
        notes.push(Note::Requested(Box::new(front.card.clone()), q.len() - 1, true));
        return;
    }
}

fn resolved(sid: &str, card: &Card, ans: &Answer) -> Note {
    let (rule, rule_error) = match ans {
        Answer::AlwaysAllow(Ok(r)) => (Some(r.subject.to_string()), None),
        Answer::AlwaysAllow(Err(e)) => (card.always.as_ref().map(|r| r.subject.to_string()), Some(e.clone())),
        _ => (None, None),
    };
    Note::Resolved { sid: sid.to_string(), id: card.id.clone(), tool_call_id: card.tool_call_id.clone(), call_id: card.call_id.clone(), outcome: ans.outcome(), rule, rule_error }
}

/// The front's count of cards behind it changed: say so (same card id).
fn recount(q: &VecDeque<Entry>, notes: &mut Vec<Note>) {
    if let Some(front) = q.front().filter(|e| e.open) {
        notes.push(Note::Requested(Box::new(front.card.clone()), q.len() - 1, false));
    }
}

/// Remove what `f` picks from `sid`'s queue, then open the next card.
fn take(sid: &str, f: impl FnOnce(&mut VecDeque<Entry>, &mut Vec<Note>)) {
    let mut notes = vec![];
    {
        let mut all = queues().lock().unwrap();
        let Some(q) = all.get_mut(sid) else { return };
        let had = q.iter().any(|e| e.open);
        f(q, &mut notes);
        advance(sid, q, &mut notes);
        let has = q.iter().any(|e| e.open);
        if !notes.iter().any(|n| matches!(n, Note::Requested(_, _, true))) {
            recount(q, &mut notes);
        }
        if q.is_empty() {
            all.remove(sid);
        }
        if had != has {
            notes.push(Note::Activity(sid.to_string(), has));
        }
    }
    send(notes);
}

/// Takes a dropped call's card away (Stop, or the turn ended otherwise).
struct Waiting {
    sid: String,
    id: String,
    armed: bool,
}

impl Drop for Waiting {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let id = self.id.clone();
        take(&self.sid, |q, notes| {
            if let Some(i) = q.iter().position(|e| e.card.id == id) {
                let e = q.remove(i).expect("entry");
                // Another waiter on the same call keeps it.
                if e.tx.iter().any(|t| !t.is_closed()) {
                    q.insert(i, e);
                    return;
                }
                notes.push(Note::Resolved {
                    sid: e.card.session_id.clone(),
                    id: e.card.id.clone(),
                    tool_call_id: e.card.tool_call_id.clone(),
                    call_id: e.card.call_id.clone(),
                    outcome: "cancelled",
                    rule: None,
                    rule_error: None,
                });
            }
        });
    }
}

/// Wait for the user's answer to `card`. A second request for the same
/// call (`call_id`) joins the first: one card, both get the answer.
pub async fn request(mut card: Card, recheck: Recheck) -> Answer {
    let sid = api_sid(&card.session_id);
    card.session_id = sid.clone();
    let (tx, rx) = oneshot::channel();
    let mut notes = vec![];
    let id = {
        let mut all = queues().lock().unwrap();
        let q = all.entry(sid.clone()).or_default();
        let had = q.iter().any(|e| e.open);
        let id = match q.iter_mut().find(|e| e.card.call_id == card.call_id) {
            Some(e) => {
                e.tx.push(tx);
                e.card.id.clone()
            }
            None => {
                let id = card.id.clone();
                // The first card was decided just now: no recheck.
                let open = q.is_empty();
                if open {
                    notes.push(Note::Requested(Box::new(card.clone()), 0, true));
                }
                q.push_back(Entry { card, tx: vec![tx], recheck, open });
                if !open {
                    recount(q, &mut notes);
                }
                id
            }
        };
        if !had && q.iter().any(|e| e.open) {
            notes.push(Note::Activity(sid.clone(), true));
        }
        id
    };
    send(notes);
    let mut guard = Waiting { sid, id, armed: true };
    let ans = rx.await;
    guard.armed = false;
    // The sender goes only with its entry, which a resolution sends on first.
    ans.unwrap_or(Answer::Superseded)
}

/// Why an answer was not taken.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AnswerError {
    /// No such card in the session, or it closed already.
    NotOpen,
}

/// Apply the user's choice to the open card `approval_id` of `session_id`.
/// **Always allow** writes its rule first (with `save_rule`), so the cards
/// behind it are checked against it.
pub fn answer(session_id: &str, approval_id: &str, choice: Choice, save_rule: impl FnOnce(&Rule) -> Result<(), String>) -> Result<Answer, AnswerError> {
    let sid = api_sid(session_id);
    // Taken out under the lock first, so two answers cannot both win.
    let entry = {
        let mut all = queues().lock().unwrap();
        let q = all.get_mut(&sid).ok_or(AnswerError::NotOpen)?;
        match q.front() {
            Some(e) if e.open && e.card.id == approval_id => q.pop_front().expect("front"),
            _ => return Err(AnswerError::NotOpen),
        }
    };
    let ans = match choice {
        Choice::AllowOnce => Answer::AllowOnce,
        Choice::Deny(why) => Answer::Deny(why.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())),
        Choice::AlwaysAllow => match &entry.card.always {
            Some(rule) => Answer::AlwaysAllow(save_rule(rule).map(|()| rule.clone())),
            None => Answer::AllowOnce,
        },
    };
    let note = resolved(&sid, &entry.card, &ans);
    for tx in entry.tx {
        let _ = tx.send(ans.clone());
    }
    send(vec![note]);
    take(&sid, |_, _| {});
    // `take` found no queue when this was the last card.
    if !queues().lock().unwrap().contains_key(&sid) {
        send(vec![Note::Activity(sid, false)]);
    }
    Ok(ans)
}

/// [`answer`], saving **Always allow**'s rule first in the user's settings.
pub fn answer_saving_rule(session_id: &str, approval_id: &str, choice: Choice) -> Result<Answer, AnswerError> {
    answer(session_id, approval_id, choice, |rule| appv3_core::runtime_settings::permissions::add_rule_first(rule).map_err(|e| e.to_string()))
}

/// The user sent a message: every card of `session_id` closes, its call
/// not run. Returns how many closed.
pub fn supersede(session_id: &str) -> usize {
    let sid = api_sid(session_id);
    let Some(q) = queues().lock().unwrap().remove(&sid) else { return 0 };
    let had = q.iter().any(|e| e.open);
    let mut notes = vec![];
    let n = q.len();
    for e in q {
        notes.push(resolved(&sid, &e.card, &Answer::Superseded));
        for tx in e.tx {
            let _ = tx.send(Answer::Superseded);
        }
    }
    if had {
        notes.push(Note::Activity(sid, false));
    }
    send(notes);
    n
}

/// The open card of `session_id` and how many wait behind it.
pub fn open(session_id: &str) -> Option<(Card, usize)> {
    let all = queues().lock().unwrap();
    let q = all.get(&api_sid(session_id))?;
    q.front().filter(|e| e.open).map(|e| (e.card.clone(), q.len() - 1))
}

/// Sessions with a card open, as API ids.
pub fn sessions_with_open() -> HashSet<String> {
    queues().lock().unwrap().iter().filter(|(_, q)| q.iter().any(|e| e.open)).map(|(s, _)| s.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::runtime_settings::permissions::{Action, Subject};
    use std::sync::Arc;

    fn card(sid: &str, call: &str) -> Card {
        Card {
            id: uuid::Uuid::new_v4().to_string(),
            session_id: sid.into(),
            call_id: call.into(),
            tool_call_id: call.into(),
            in_script: false,
            agent_name: "code".into(),
            tool: "shell".into(),
            subject: format!("echo {call}"),
            arguments: json!({}),
            reasons: vec![Reason::Rule("shell: ask".into())],
            always: Some(Rule { subject: Subject::Command("echo *".into()), action: Action::Allow }),
        }
    }
    fn sid() -> String {
        uuid::Uuid::new_v4().to_string()
    }
    fn never() -> Recheck {
        Box::new(|| None)
    }
    async fn settle() {
        for _ in 0..5 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test]
    async fn parallel_asks_each_open_once_in_turn() {
        let s = sid();
        let waits: Vec<_> = (1..=3).map(|i| tokio::spawn(request(card(&s, &format!("c{i}")), never()))).collect();
        settle().await;
        let mut seen = vec![];
        for _ in 0..3 {
            let (open, waiting) = open(&s).expect("a card is open");
            assert_eq!(waiting, 2 - seen.len());
            assert!(!seen.contains(&open.call_id), "opened twice");
            seen.push(open.call_id.clone());
            answer(&s, &open.id, Choice::AllowOnce, |_| Ok(())).unwrap();
            settle().await;
        }
        assert!(open(&s).is_none());
        for w in waits {
            assert_eq!(w.await.unwrap(), Answer::AllowOnce);
        }
        seen.sort();
        assert_eq!(seen, ["c1", "c2", "c3"]);
    }

    #[tokio::test]
    async fn second_answer_conflicts_and_queued_cards_cannot_be_answered() {
        let s = sid();
        let a = tokio::spawn(request(card(&s, "a"), never()));
        settle().await;
        let b = tokio::spawn(request(card(&s, "b"), never()));
        settle().await;
        let (front, _) = open(&s).unwrap();
        assert_eq!(front.call_id, "a");
        let queued_id = queues().lock().unwrap()[&s][1].card.id.clone();
        assert_eq!(answer(&s, &queued_id, Choice::AllowOnce, |_| Ok(())), Err(AnswerError::NotOpen));
        assert_eq!(answer(&s, &front.id, Choice::Deny(Some(" no ".into())), |_| Ok(())), Ok(Answer::Deny(Some("no".into()))));
        assert_eq!(answer(&s, &front.id, Choice::AllowOnce, |_| Ok(())), Err(AnswerError::NotOpen));
        assert_eq!(a.await.unwrap(), Answer::Deny(Some("no".into())));
        supersede(&s);
        assert_eq!(b.await.unwrap(), Answer::Superseded);
    }

    #[tokio::test]
    async fn the_same_call_joins_its_card() {
        let s = sid();
        let a = tokio::spawn(request(card(&s, "same"), never()));
        settle().await;
        let b = tokio::spawn(request(card(&s, "same"), never()));
        settle().await;
        let (front, waiting) = open(&s).unwrap();
        assert_eq!(waiting, 0, "no second card");
        answer(&s, &front.id, Choice::AllowOnce, |_| Ok(())).unwrap();
        assert_eq!(a.await.unwrap(), Answer::AllowOnce);
        assert_eq!(b.await.unwrap(), Answer::AllowOnce);
    }

    #[tokio::test]
    async fn a_dropped_call_takes_its_card_away() {
        let s = sid();
        let a = tokio::spawn(request(card(&s, "a"), never()));
        settle().await;
        let b = tokio::spawn(request(card(&s, "b"), never()));
        settle().await;
        a.abort();
        settle().await;
        let (front, waiting) = open(&s).expect("the next card opens");
        assert_eq!((front.call_id.as_str(), waiting), ("b", 0));
        b.abort();
        settle().await;
        assert!(open(&s).is_none());
        assert!(!queues().lock().unwrap().contains_key(&s), "an empty queue is removed");
    }

    #[tokio::test]
    async fn always_allow_saves_first_and_the_queue_is_checked_again() {
        let s = sid();
        let saved = Arc::new(Mutex::new(false));
        let first = tokio::spawn(request(card(&s, "a"), never()));
        settle().await;
        let s2 = saved.clone();
        let second = tokio::spawn(request(card(&s, "b"), Box::new(move || s2.lock().unwrap().then_some(Answer::Rechecked(None)))));
        settle().await;
        let (front, _) = open(&s).unwrap();
        let s3 = saved.clone();
        let ans = answer(&s, &front.id, Choice::AlwaysAllow, move |_| {
            *s3.lock().unwrap() = true;
            Ok(())
        })
        .unwrap();
        assert!(matches!(ans, Answer::AlwaysAllow(Ok(_))));
        assert!(matches!(first.await.unwrap(), Answer::AlwaysAllow(Ok(_))));
        assert_eq!(second.await.unwrap(), Answer::Rechecked(None), "the queued call ran with no card");
        assert!(open(&s).is_none());
    }

    #[tokio::test]
    async fn a_rule_that_cannot_be_saved_still_allows_once() {
        let s = sid();
        let w = tokio::spawn(request(card(&s, "a"), never()));
        settle().await;
        let (front, _) = open(&s).unwrap();
        answer(&s, &front.id, Choice::AlwaysAllow, |_| Err("read-only".into())).unwrap();
        assert_eq!(w.await.unwrap(), Answer::AlwaysAllow(Err("read-only".into())));
    }

    #[tokio::test]
    async fn sessions_with_an_open_card_are_listed() {
        let s = sid();
        let w = tokio::spawn(request(card(&s, "a"), never()));
        settle().await;
        assert!(sessions_with_open().contains(&s));
        assert_eq!(supersede(&s), 1);
        assert_eq!(w.await.unwrap(), Answer::Superseded);
        assert!(!sessions_with_open().contains(&s));
    }
}
