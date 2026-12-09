//! A delegation's lifecycle (`appv3/AGENTS.md` → State machines): what the
//! session doing the work still owes the session that handed it out.
//!
//! The `delegations` row keeps it in `status` and `detail`;
//! [`DelegationState`] is the one value they encode, [`open`] the only insert
//! and [`transition`] the only update (a test scans the crate for any other
//! writer). Whether the delegated session is running a turn right now is the
//! session machine's (`session/control.rs`); this one only answers "is a
//! report still owed, and what does this move send the sender?". The message
//! a move sends is [`Effect`], derived from the move itself.

use appv3_core::machine::Machine;
use appv3_db::{self as db, DbPool, Delegation};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DelegationState {
    /// Its report is owed: it starts the sender's next turn.
    Working,
    /// Still owed, but it cannot reach its model; the sender was told why.
    Stalled { reason: String },
    /// Its turn failed or was stopped and the sender was told; a later
    /// completed turn still sends the final answer.
    Notified { error: Option<String> },
    /// The final answer went out. Nothing is owed until a follow-up.
    Answered,
    /// The sender stopped it: nothing is owed until a follow-up.
    Stopped,
    /// Sent without asking for a reply: nothing is owed.
    HandedOff,
}

/// The work for the sender still ahead of a delegated session whose turn
/// just ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AfterTurn {
    /// Nothing: a completed turn is its answer.
    Done,
    /// A message of the sender's waits in its queue: this turn's answer goes
    /// out, and the queued message's turn answers again.
    Queued,
    /// Its own work is still out: a delegation, a background command it
    /// waits for, or the report of either still queued. Their reports start
    /// the turn whose answer is the real one, so this turn sends nothing.
    OwnWorkOut,
}

/// How the delegated session's turn ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TurnOutcome {
    Completed,
    Failed,
    Stopped,
}

impl TurnOutcome {
    /// The `status` a closed turn's `done` payload, notification and
    /// `session_turn_completed` carry: a stopped turn closes as completed
    /// (its replies to senders say "stopped").
    pub fn close_status(self) -> &'static str {
        match self {
            Self::Failed => "error",
            Self::Completed | Self::Stopped => "completed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DelegationEvent {
    /// The sender sent it (more) work; `reply` asks for a report.
    FollowUp { reply: bool },
    /// The work just sent never reached a turn: the sender heard why from its
    /// own call, so a later completed turn still answers.
    Refused { error: String },
    /// A turn of the delegated session ended; `then` is what work for this
    /// sender is still ahead of it.
    TurnEnded { outcome: TurnOutcome, then: AfterTurn, error: Option<String> },
    /// It has failed to reach its model for a while.
    Stall { reason: String },
    /// It reached its model again after a stall.
    Progress,
    /// The sender stopped it.
    Stop,
}

/// What a move sends the sender.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Effect {
    None,
    /// The final answer of the turn that just ended.
    SendFinal,
    /// One notice that the turn failed or was stopped.
    SendInterim,
    /// One notice that it cannot reach its model.
    NotifyStall,
}

pub struct DelegationMachine;

impl Machine for DelegationMachine {
    const NAME: &'static str = "delegation";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("working", "follow_up", "working"),
        ("stalled", "follow_up", "stalled"),
        ("notified", "follow_up", "working"),
        ("answered", "follow_up", "working|handed_off"),
        ("stopped", "follow_up", "working|handed_off"),
        ("handed_off", "follow_up", "working|handed_off"),
        ("working", "refused", "notified"),
        ("stalled", "refused", "notified"),
        ("working", "turn_ended", "answered|notified|working"),
        ("stalled", "turn_ended", "answered|notified|working"),
        ("notified", "turn_ended", "answered|notified|working"),
        ("working", "stall", "stalled"),
        ("stalled", "progress", "working"),
        ("working", "stop", "stopped"),
        ("stalled", "stop", "stopped"),
        ("notified", "stop", "stopped"),
    ];
    type State = DelegationState;
    type Event = DelegationEvent;

    fn state_kind(s: &DelegationState) -> &'static str {
        match s {
            DelegationState::Working => "working",
            DelegationState::Stalled { .. } => "stalled",
            DelegationState::Notified { .. } => "notified",
            DelegationState::Answered => "answered",
            DelegationState::Stopped => "stopped",
            DelegationState::HandedOff => "handed_off",
        }
    }

    fn event_kind(e: &DelegationEvent) -> &'static str {
        match e {
            DelegationEvent::FollowUp { .. } => "follow_up",
            DelegationEvent::Refused { .. } => "refused",
            DelegationEvent::TurnEnded { .. } => "turn_ended",
            DelegationEvent::Stall { .. } => "stall",
            DelegationEvent::Progress => "progress",
            DelegationEvent::Stop => "stop",
        }
    }

    fn step(s: &DelegationState, e: &DelegationEvent) -> Option<DelegationState> {
        use DelegationEvent as E;
        use DelegationState as S;
        Some(match (s, e) {
            // More work while it is owed keeps it owed (a stall stands until
            // it reaches its model); from rest it is owed if a reply is asked.
            (S::Working, E::FollowUp { .. }) => S::Working,
            (S::Stalled { reason }, E::FollowUp { .. }) => S::Stalled { reason: reason.clone() },
            (S::Notified { .. }, E::FollowUp { .. }) => S::Working,
            (S::Answered | S::Stopped | S::HandedOff, E::FollowUp { reply }) => {
                if *reply {
                    S::Working
                } else {
                    S::HandedOff
                }
            }
            (S::Working | S::Stalled { .. }, E::Refused { error }) => S::Notified { error: Some(error.clone()) },
            (S::Working | S::Stalled { .. } | S::Notified { .. }, E::TurnEnded { outcome, then, error }) => match (outcome, then) {
                (TurnOutcome::Completed, AfterTurn::OwnWorkOut) => match s {
                    S::Notified { error: told } => S::Notified { error: told.clone() },
                    _ => S::Working,
                },
                (TurnOutcome::Completed, AfterTurn::Queued) => S::Working,
                (TurnOutcome::Completed, AfterTurn::Done) => S::Answered,
                (TurnOutcome::Failed | TurnOutcome::Stopped, _) => match s {
                    // One notice per failure run: a second failure keeps the first.
                    S::Notified { error: told } => S::Notified { error: told.clone() },
                    _ => S::Notified { error: error.clone() },
                },
            },
            (S::Working, E::Stall { reason }) => S::Stalled { reason: reason.clone() },
            (S::Stalled { .. }, E::Progress) => S::Working,
            (S::Working | S::Stalled { .. } | S::Notified { .. }, E::Stop) => S::Stopped,
            _ => return None,
        })
    }
}

impl DelegationState {
    /// The state the row encodes. An unknown status reads as answered, which
    /// owes nothing (the database refuses one; see migration 00000035).
    pub fn of(row: &Delegation) -> DelegationState {
        match row.status.as_str() {
            "working" => DelegationState::Working,
            "stalled" => DelegationState::Stalled { reason: row.detail.clone().unwrap_or_default() },
            "notified" => DelegationState::Notified { error: row.detail.clone() },
            "stopped" => DelegationState::Stopped,
            "handed_off" => DelegationState::HandedOff,
            _ => DelegationState::Answered,
        }
    }

    fn detail(&self) -> Option<&str> {
        match self {
            DelegationState::Stalled { reason } => Some(reason),
            DelegationState::Notified { error } => error.as_deref(),
            _ => None,
        }
    }

    /// Whether a report is still on its way to the sender.
    pub fn waiting(&self) -> bool {
        matches!(self, DelegationState::Working | DelegationState::Stalled { .. })
    }
}

/// What the move `from` --`event`--> `to` sends the sender.
pub fn effect(from: &DelegationState, event: &DelegationEvent, to: &DelegationState) -> Effect {
    use DelegationEvent as E;
    use DelegationState as S;
    match (from, event, to) {
        (_, E::TurnEnded { outcome: TurnOutcome::Completed, then: AfterTurn::Done | AfterTurn::Queued, .. }, S::Answered | S::Working) => Effect::SendFinal,
        (S::Working | S::Stalled { .. }, E::TurnEnded { .. }, S::Notified { .. }) => Effect::SendInterim,
        (S::Working, E::Stall { .. }, S::Stalled { .. }) => Effect::NotifyStall,
        // A refusal: the sender read why in its own call's result.
        _ => Effect::None,
    }
}

/// Open the link from `sender` to `session` in the state a first send puts
/// it in. The only insert into `delegations`.
pub async fn open(pool: &DbPool, sender: &str, session: &str, handle: &str, reply: bool) -> anyhow::Result<Delegation> {
    let state = if reply { DelegationState::Working } else { DelegationState::HandedOff };
    db::insert_delegation(pool, sender, session, handle, DelegationMachine::state_kind(&state)).await
}

/// The result of [`transition`].
#[derive(Debug, Clone, PartialEq)]
pub enum Moved {
    /// The row moved; send `effect`.
    To(Delegation, Effect),
    /// The table does not allow the event in the row's state (an ordinary
    /// answer, e.g. a turn the sender did not ask for, or stopping a link
    /// that owes nothing). The row is unchanged.
    Refused(Delegation),
    /// Someone moved the row meanwhile, or it is gone.
    Lost,
}

/// Move `row` by `event` and write the columns that encode it. The only
/// update of `delegations`. A refusal is not an illegal move: events come
/// from turns and calls that may not concern the link (see [`Moved::Refused`]).
pub async fn transition(pool: &DbPool, row: &Delegation, event: &DelegationEvent) -> anyhow::Result<Moved> {
    let from = DelegationState::of(row);
    let Some(to) = DelegationMachine::step(&from, event) else {
        return Ok(Moved::Refused(row.clone()));
    };
    let effect = effect(&from, event, &to);
    let written = db::update_delegation_if(pool, &row.id, &row.status, DelegationMachine::state_kind(&to), to.detail()).await?;
    Ok(match written {
        Some(r) => Moved::To(r, effect),
        None => Moved::Lost,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use DelegationEvent as E;
    use DelegationState as S;

    fn states() -> Vec<S> {
        vec![S::Working, S::Stalled { reason: "quota".into() }, S::Notified { error: Some("boom".into()) }, S::Answered, S::Stopped, S::HandedOff]
    }

    /// The queries that find senders still waiting (`db::has_waiting_delegations`,
    /// the working-agent limit) select `db::DELEGATION_WAITING`: the states
    /// in which a report is still on its way.
    #[test]
    fn the_database_waits_on_the_states_that_wait() {
        let waiting: Vec<&str> = states().iter().filter(|s| s.waiting()).map(DelegationMachine::state_kind).collect();
        assert_eq!(waiting, appv3_db::DELEGATION_WAITING);
    }

    fn events() -> Vec<E> {
        let ended = |outcome, then| E::TurnEnded { outcome, then, error: None };
        vec![
            E::FollowUp { reply: true },
            E::FollowUp { reply: false },
            E::Refused { error: "busy".into() },
            ended(TurnOutcome::Completed, AfterTurn::Done),
            ended(TurnOutcome::Completed, AfterTurn::Queued),
            ended(TurnOutcome::Completed, AfterTurn::OwnWorkOut),
            ended(TurnOutcome::Failed, AfterTurn::Done),
            ended(TurnOutcome::Stopped, AfterTurn::Done),
            E::Stall { reason: "quota".into() },
            E::Progress,
            E::Stop,
        ]
    }

    /// `check_table` compares one target kind; a row's `a|b` lists the
    /// targets the event's data picks between (as the scheduler's test does).
    #[test]
    fn step_lands_only_where_the_table_says() {
        let mut wrong = Vec::new();
        let mut reached = std::collections::HashSet::new();
        for s in states() {
            for e in events() {
                let (from, ev) = (DelegationMachine::state_kind(&s), DelegationMachine::event_kind(&e));
                let row = DelegationMachine::TRANSITIONS.iter().find(|(f, k, _)| *f == from && *k == ev);
                match (row, DelegationMachine::step(&s, &e)) {
                    (Some((_, _, to)), Some(next)) if to.split('|').any(|t| t == DelegationMachine::state_kind(&next)) => {
                        reached.insert((from, ev));
                    }
                    (None, None) => {}
                    (row, next) => wrong.push(format!("{from} --{e:?}--> table {:?}, step {next:?}", row.map(|r| r.2))),
                }
            }
        }
        let unreached: Vec<_> = DelegationMachine::TRANSITIONS.iter().filter(|(f, e, _)| !reached.contains(&(*f, *e))).collect();
        assert!(wrong.is_empty() && unreached.is_empty(), "{wrong:#?}\nunreached: {unreached:?}");
    }

    #[test]
    fn the_states_are_the_ones_the_database_accepts() {
        let ours: Vec<&str> = states().iter().map(DelegationMachine::state_kind).collect();
        assert_eq!(ours, appv3_db::migrations::status_values("delegations"));
    }

    fn after(s: S, e: E) -> (S, Effect) {
        let to = DelegationMachine::step(&s, &e).unwrap_or_else(|| panic!("{e:?} refused in {s:?}"));
        let fx = effect(&s, &e, &to);
        (to, fx)
    }

    #[test]
    fn a_completed_turn_answers_unless_its_own_delegations_are_still_out() {
        let done = |then| E::TurnEnded { outcome: TurnOutcome::Completed, then, error: None };
        assert_eq!(after(S::Working, done(AfterTurn::OwnWorkOut)), (S::Working, Effect::None));
        assert_eq!(after(S::Working, done(AfterTurn::Done)), (S::Answered, Effect::SendFinal));
        // A follow-up waits in its queue: this turn answers and it stays owed.
        assert_eq!(after(S::Working, done(AfterTurn::Queued)), (S::Working, Effect::SendFinal));
        assert_eq!(DelegationMachine::step(&S::Answered, &done(AfterTurn::Done)), None, "a turn nobody asked for sends nothing");
    }

    #[test]
    fn a_refused_send_notifies_nobody_since_the_call_said_why() {
        assert_eq!(after(S::Working, E::Refused { error: "busy".into() }), (S::Notified { error: Some("busy".into()) }, Effect::None));
    }

    #[test]
    fn a_failure_notifies_once_and_a_later_success_still_answers() {
        let failed = E::TurnEnded { outcome: TurnOutcome::Failed, then: AfterTurn::Done, error: Some("rate limited".into()) };
        let (s, fx) = after(S::Working, failed.clone());
        assert_eq!((s.clone(), fx), (S::Notified { error: Some("rate limited".into()) }, Effect::SendInterim));
        assert_eq!(after(s.clone(), failed).1, Effect::None, "one notice per failure run");
        let done = E::TurnEnded { outcome: TurnOutcome::Completed, then: AfterTurn::Done, error: None };
        assert_eq!(after(s, done), (S::Answered, Effect::SendFinal));
    }

    #[test]
    fn a_stall_tells_the_sender_once_and_clears_on_progress() {
        let (s, fx) = after(S::Working, E::Stall { reason: "quota".into() });
        assert_eq!(fx, Effect::NotifyStall);
        assert_eq!(DelegationMachine::step(&s, &E::Stall { reason: "again".into() }), None);
        assert_eq!(after(s, E::Progress), (S::Working, Effect::None));
    }

    #[test]
    fn a_stopped_link_owes_nothing_until_new_work_arrives() {
        let (s, fx) = after(S::Working, E::Stop);
        assert_eq!((s.clone(), fx), (S::Stopped, Effect::None));
        assert!(!s.waiting());
        let ended = E::TurnEnded { outcome: TurnOutcome::Stopped, then: AfterTurn::Done, error: None };
        assert_eq!(DelegationMachine::step(&s, &ended), None, "the stopped turn sends no report");
        assert_eq!(after(s, E::FollowUp { reply: true }).0, S::Working);
        assert_eq!(after(S::Answered, E::FollowUp { reply: false }).0, S::HandedOff);
    }

    /// `delegations` is written only by `open` and `transition`
    /// (`appv3/AGENTS.md` → State machines).
    #[test]
    fn only_the_delegation_machine_writes_the_table() {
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
                if path.extension().is_none_or(|e| e != "rs") || path.ends_with("delegation/state.rs") {
                    continue;
                }
                let src = std::fs::read_to_string(&path).unwrap();
                for (n, line) in src.lines().enumerate() {
                    if line.contains("insert_delegation") || line.contains("update_delegation_if") {
                        offenders.push(format!("{}:{}", path.strip_prefix(&root).unwrap().display(), n + 1));
                    }
                }
            }
        }
        assert!(offenders.is_empty(), "write delegations through delegation::state::{{open, transition}}: {offenders:?}");
    }
}
