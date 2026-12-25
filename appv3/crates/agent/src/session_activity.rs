//! What a session is doing, as every client shows it: one state the server
//! derives from its facts, sent as `activity` on session rows and on the
//! turn and command events (`data/session_states.json` lists the values).
//!
//! | facts                                              | activity      |
//! |----------------------------------------------------|---------------|
//! | a question or tool approval is open                | `needs_input` |
//! | a conversation turn runs                           | `working`     |
//! | the submitted plan waits for the user's decision   | `needs_input` |
//! | no turn (or only housekeeping) and work is owed    | `waiting`     |
//! | nothing of the above                               | `idle`        |
//!
//! A plan in review holds no turn open, so the agent may work on the
//! user's reply meanwhile: it reads `working` then, and `needs_input` again
//! when that turn ends with the plan still in review.
//!
//! Owed work is what will run the session again: a background command it
//! waits for (or whose report is being queued), a delegate or another
//! workspace that owes it a report, a child session still running.
//! Housekeeping (idle compaction, the idle summary of a member) runs while a
//! session is idle or waiting and leaves the state as it was: nothing in it
//! is the user's to watch or read.

use crate::stream_store::store;
use appv3_db::{self as db, DbPool};
use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionActivity {
    Working,
    NeedsInput,
    Waiting,
    Idle,
}

/// Which kind of turn runs, if any.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TurnRunning {
    None,
    Conversation,
    Housekeeping,
}

/// What [`SessionActivity::derive`] reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Facts {
    pub turn: TurnRunning,
    pub question_open: bool,
    pub plan_in_review: bool,
    pub owed_work: bool,
}

impl SessionActivity {
    /// Every value, in `data/session_states.json` (`activity`) order.
    pub const ALL: [Self; 4] = [Self::Working, Self::NeedsInput, Self::Waiting, Self::Idle];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Working => "working",
            Self::NeedsInput => "needs_input",
            Self::Waiting => "waiting",
            Self::Idle => "idle",
        }
    }

    /// The table in the module docs: a question outranks a running turn,
    /// which outranks a plan in review, which outranks owed work.
    pub fn derive(f: Facts) -> Self {
        if f.question_open {
            Self::NeedsInput
        } else if f.turn == TurnRunning::Conversation {
            Self::Working
        } else if f.plan_in_review {
            Self::NeedsInput
        } else if f.owed_work {
            Self::Waiting
        } else {
            Self::Idle
        }
    }

    /// Anything but idle: listed with the active sessions.
    pub fn is_active(self) -> bool {
        self != Self::Idle
    }
}

/// Sessions running a housekeeping turn now, as API ids.
static HOUSEKEEPING: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);

/// A turn of `session_id` started (`housekeeping`: an idle compaction) or
/// ended (`false`).
pub fn set_housekeeping(session_id: &str, housekeeping: bool) {
    let key = db::codec::api_uuid(session_id);
    let mut set = HOUSEKEEPING.lock().unwrap();
    if housekeeping {
        set.insert(key);
    } else {
        set.remove(&key);
    }
}

/// Whether `session_id` runs a housekeeping turn now.
pub fn is_housekeeping(session_id: &str) -> bool {
    HOUSEKEEPING.lock().unwrap().contains(&db::codec::api_uuid(session_id))
}

/// Which turn `session_id` runs, from the stream store and the housekeeping set.
pub fn turn_running(session_id: &str) -> TurnRunning {
    let api = db::codec::api_uuid(session_id);
    if !(store().is_running(&api) || store().is_running(session_id)) {
        TurnRunning::None
    } else if is_housekeeping(&api) {
        TurnRunning::Housekeeping
    } else {
        TurnRunning::Conversation
    }
}

/// The server's facts about every session, read once: which run a turn,
/// which wait on the user, which are owed work. The session list asks it
/// for many rows and an event for one, so both derive the same activity.
/// Ids are kept in their API form; any form may be asked.
pub struct Snapshot {
    running: HashSet<String>,
    awaiting: HashSet<String>,
    plans: HashSet<String>,
    owed: HashSet<String>,
}

impl Snapshot {
    pub async fn read(pool: &DbPool) -> anyhow::Result<Self> {
        let api = |ids: Vec<String>| ids.iter().map(|id| db::codec::api_uuid(id)).collect::<HashSet<_>>();
        // Before `running`: work that is owed turns into a turn, so one that
        // starts between the two reads is in both, never in neither.
        let owed = api(crate::delegation::sessions_with_pending_work(pool).await.into_iter().collect());
        Ok(Self {
            running: api(store().running_session_ids()),
            awaiting: api(db::sessions_awaiting_input(pool).await?.into_iter().chain(crate::approvals::sessions_with_open()).collect()),
            plans: crate::plan::sessions_in_review(),
            owed,
        })
    }

    /// Which turn `id` runs, if any.
    pub fn turn(&self, id: &str) -> TurnRunning {
        let id = db::codec::api_uuid(id);
        if !self.running.contains(&id) {
            TurnRunning::None
        } else if is_housekeeping(&id) {
            TurnRunning::Housekeeping
        } else {
            TurnRunning::Conversation
        }
    }

    /// Whether a question or tool approval of `id` is open.
    pub fn question_open(&self, id: &str) -> bool {
        self.awaiting.contains(&db::codec::api_uuid(id))
    }

    /// Whether the plan of `id` was submitted and waits for the user.
    pub fn plan_in_review(&self, id: &str) -> bool {
        self.plans.contains(&db::codec::api_uuid(id))
    }

    /// Whether `id` waits on the user now: a question or approval, or a
    /// plan in review while no turn runs.
    pub fn needs_input(&self, id: &str) -> bool {
        self.question_open(id) || (self.plan_in_review(id) && self.turn(id) != TurnRunning::Conversation)
    }

    /// Whether `id` waits for a command, a delegate or another workspace.
    pub fn owed_work(&self, id: &str) -> bool {
        self.owed.contains(&db::codec::api_uuid(id))
    }

    /// Every session that may be active, as API ids: running a conversation
    /// turn (one only compacting while idle is not), waiting on the user (a
    /// plan in review included), or owed work. The lead that waits only
    /// because an agent of it runs is not among them: [`Self::active_sessions`]
    /// adds it.
    pub fn active_ids(&self) -> Vec<String> {
        let working = self.running.iter().filter(|id| !is_housekeeping(id));
        let mut ids: Vec<String> = working.chain(&self.awaiting).chain(&self.plans).chain(&self.owed).cloned().collect();
        ids.sort();
        ids.dedup();
        ids
    }

    /// The rows of every active session: [`Self::active_ids`], and the lead
    /// of each of those that is an agent at work, since the lead waits for
    /// it (its activity reads `waiting`) even when its link owes no report
    /// (`reply=false`).
    pub async fn active_sessions(&self, pool: &DbPool) -> anyhow::Result<Vec<db::ChatSession>> {
        let mut rows = db::get_sessions_by_ids(pool, &self.active_ids()).await?;
        let listed: HashSet<String> = rows.iter().map(|r| db::codec::api_uuid(&r.id)).collect();
        let working = |id: &str| self.own_activity(id) == SessionActivity::Working;
        let leads: HashSet<String> =
            rows.iter().filter(|r| working(&r.id)).filter_map(|r| r.parent_session_id.as_deref()).map(db::codec::api_uuid).filter(|l| !listed.contains(l)).collect();
        if !leads.is_empty() {
            rows.extend(db::get_sessions_by_ids(pool, &leads.into_iter().collect::<Vec<_>>()).await?);
        }
        Ok(rows)
    }

    /// What `id` does by itself, without reading its agents.
    pub fn own_activity(&self, id: &str) -> SessionActivity {
        SessionActivity::derive(self.facts(id, false))
    }

    fn facts(&self, id: &str, owed_work: bool) -> Facts {
        Facts { turn: self.turn(id), question_open: self.question_open(id), plan_in_review: self.plan_in_review(id), owed_work: owed_work || self.owed_work(id) }
    }

    /// The activity of `id`, whose child sessions are `children`. A child
    /// at work (its own activity `working`, not waiting on the user) runs
    /// its lead again with its report, so the lead waits for it.
    pub fn activity<'a>(&self, id: &str, children: impl IntoIterator<Item = &'a str>) -> SessionActivity {
        let child_working = children.into_iter().any(|c| self.own_activity(c) == SessionActivity::Working);
        SessionActivity::derive(self.facts(id, child_working))
    }
}

/// The activity of `session_id` now, read from the server's state.
pub async fn current(pool: &DbPool, session_id: &str) -> SessionActivity {
    let children = db::list_child_sessions(pool, &[session_id.to_string()]).await.unwrap_or_default();
    match Snapshot::read(pool).await {
        Ok(snapshot) => snapshot.activity(session_id, children.iter().map(|c| c.id.as_str())),
        Err(e) => {
            tracing::warn!("session_activity_read_failed session_id={} error={}", session_id, e);
            SessionActivity::derive(Facts { turn: turn_running(session_id), question_open: false, plan_in_review: false, owed_work: false })
        }
    }
}

/// Whether a turn of `session_id` holds it now: one runs, or ran and is
/// still closing. A row queued while it closes starts the next turn before
/// it lets go, though its stream has ended by then.
pub fn holds_turn(session_id: &str) -> bool {
    crate::manager::find_live_session_serving_session(&db::codec::api_uuid(session_id)).is_some_and(|s| s.is_busy())
}

/// Whether `session_id` runs, or will run again by itself. `agentd run` ends
/// once this is false.
pub async fn will_run(pool: &DbPool, session_id: &str) -> bool {
    // First: a turn that lets go after this has started what comes next.
    let held = holds_turn(session_id);
    match current(pool, session_id).await {
        SessionActivity::Working | SessionActivity::Waiting => true,
        SessionActivity::NeedsInput => false,
        SessionActivity::Idle => held,
    }
}

/// `payload` (a turn or command event of `session_id`) with the session's
/// `activity` now, so a client sets the row from the event alone.
pub async fn with_activity(pool: &DbPool, session_id: &str, mut payload: serde_json::Value) -> serde_json::Value {
    payload["activity"] = serde_json::json!(current(pool, session_id).await.as_str());
    payload
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(turn: TurnRunning, question_open: bool, owed_work: bool) -> Facts {
        Facts { turn, question_open, plan_in_review: false, owed_work }
    }

    /// Every combination of facts, against the table in the module docs.
    #[test]
    fn every_fact_combination_has_its_activity() {
        use SessionActivity::*;
        use TurnRunning::{Conversation, Housekeeping, None as NoTurn};
        let table = [
            // The final answer is in and a waited command (or delegate) still runs.
            (facts(NoTurn, false, true), Waiting),
            (facts(NoTurn, false, false), Idle),
            (facts(Conversation, false, false), Working),
            (facts(Conversation, false, true), Working),
            // Housekeeping never shows: the state is what it was.
            (facts(Housekeeping, false, false), Idle),
            (facts(Housekeeping, false, true), Waiting),
            // A question outranks everything.
            (facts(Conversation, true, true), NeedsInput),
            (facts(NoTurn, true, true), NeedsInput),
            (facts(NoTurn, true, false), NeedsInput),
            (facts(Housekeeping, true, false), NeedsInput),
        ];
        for (f, want) in table {
            assert_eq!(SessionActivity::derive(f), want, "{f:?}");
        }
    }

    /// A plan in review waits on the user only while the agent is not at
    /// work on something else.
    #[test]
    fn a_plan_in_review_needs_the_user_once_no_turn_runs() {
        use SessionActivity::*;
        let plan = |turn, owed_work| Facts { turn, question_open: false, plan_in_review: true, owed_work };
        assert_eq!(SessionActivity::derive(plan(TurnRunning::None, false)), NeedsInput);
        assert_eq!(SessionActivity::derive(plan(TurnRunning::None, true)), NeedsInput);
        assert_eq!(SessionActivity::derive(plan(TurnRunning::Housekeeping, false)), NeedsInput);
        assert_eq!(SessionActivity::derive(plan(TurnRunning::Conversation, false)), Working);
    }

    /// The web and the desktop shell read the same list.
    #[test]
    fn the_values_are_the_ones_the_contract_lists() {
        let contract: serde_json::Value = serde_json::from_str(include_str!("../data/session_states.json")).unwrap();
        let listed: Vec<&str> = contract["activity"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        assert_eq!(SessionActivity::ALL.iter().map(|a| a.as_str()).collect::<Vec<_>>(), listed);
        for a in SessionActivity::ALL {
            match a {
                SessionActivity::Working | SessionActivity::NeedsInput | SessionActivity::Waiting | SessionActivity::Idle => {}
            }
        }
    }

    #[test]
    fn a_housekeeping_turn_is_tracked_until_it_ends() {
        let sid = "0192f5a0-b1c2-7d3e-8f40-a1b2c3d4e5aa"; // gitleaks:allow (a session id)
        set_housekeeping(sid, true);
        assert!(is_housekeeping(&sid.replace('-', "")), "either id form");
        set_housekeeping(sid, false);
        assert!(!is_housekeeping(sid));
    }
}
