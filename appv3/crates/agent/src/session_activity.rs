//! What a session is doing, as every client shows it: one state the server
//! derives from its facts, sent as `activity` on session rows and on the
//! turn and command events (`data/session_states.json` lists the values).
//!
//! | facts                                              | activity      |
//! |----------------------------------------------------|---------------|
//! | a question or plan review is open                  | `needs_input` |
//! | a conversation turn runs                           | `working`     |
//! | no turn (or only housekeeping) and work is owed    | `waiting`     |
//! | nothing of the above                               | `idle`        |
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
    /// which outranks owed work.
    pub fn derive(f: Facts) -> Self {
        if f.question_open {
            Self::NeedsInput
        } else if f.turn == TurnRunning::Conversation {
            Self::Working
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

/// The activity of `session_id` now, read from the server's state.
pub async fn current(pool: &DbPool, session_id: &str) -> SessionActivity {
    let question_open = db::get_pending_question(pool, session_id).await.ok().flatten().is_some();
    let children = db::list_child_sessions(pool, &[session_id.to_string()]).await.unwrap_or_default();
    let child_running = children.iter().any(|c| turn_running(&c.id) == TurnRunning::Conversation);
    let owed_work = child_running || crate::delegation::has_pending_work(pool, session_id).await;
    SessionActivity::derive(Facts { turn: turn_running(session_id), question_open, owed_work })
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
        Facts { turn, question_open, owed_work }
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
