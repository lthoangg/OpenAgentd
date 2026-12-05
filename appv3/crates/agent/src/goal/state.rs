//! A goal's lifecycle (`appv3/AGENTS.md` → State machines).
//!
//! The row keeps it in `status`, `pause_reason` and `ended_at`; [`GoalState`]
//! is the one value they encode and [`transition`] the only writer of them
//! (a test scans goal.rs and check.rs for any other). At most one goal per
//! session is live (active or paused); achieved and cleared are final.

use appv3_core::machine::{self, Machine};
use appv3_db::codec::now_db;
use appv3_db::{SessionGoal, GOAL_ACHIEVED, GOAL_ACTIVE, GOAL_CLEARED, GOAL_PAUSED};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GoalState {
    Active,
    /// Waiting for the user, for `reason` (`goal::reason`).
    Paused {
        reason: String,
    },
    Achieved {
        at: String,
    },
    Cleared {
        at: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GoalEvent {
    /// Stop working toward it until the user resumes it; a later reason
    /// replaces an earlier one.
    Pause {
        reason: String,
    },
    /// The completion check confirmed it.
    Achieve,
    /// The user cleared it, or undid the message that set it.
    Clear,
    Resume,
}

pub struct GoalMachine;

impl Machine for GoalMachine {
    const NAME: &'static str = "goal";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("active", "pause", "paused"),
        ("paused", "pause", "paused"),
        ("active", "achieve", "achieved"),
        ("active", "clear", "cleared"),
        ("paused", "clear", "cleared"),
        ("paused", "resume", "active"),
    ];
    type State = GoalState;
    type Event = GoalEvent;

    fn state_kind(s: &GoalState) -> &'static str {
        match s {
            GoalState::Active => GOAL_ACTIVE,
            GoalState::Paused { .. } => GOAL_PAUSED,
            GoalState::Achieved { .. } => GOAL_ACHIEVED,
            GoalState::Cleared { .. } => GOAL_CLEARED,
        }
    }

    fn event_kind(e: &GoalEvent) -> &'static str {
        match e {
            GoalEvent::Pause { .. } => "pause",
            GoalEvent::Achieve => "achieve",
            GoalEvent::Clear => "clear",
            GoalEvent::Resume => "resume",
        }
    }

    fn step(s: &GoalState, e: &GoalEvent) -> Option<GoalState> {
        use GoalEvent as E;
        use GoalState as S;
        Some(match (s, e) {
            (S::Active | S::Paused { .. }, E::Pause { reason }) => S::Paused { reason: reason.clone() },
            // Only an active goal is achieved: a pause during the check stands.
            (S::Active, E::Achieve) => S::Achieved { at: now_db() },
            (S::Active | S::Paused { .. }, E::Clear) => S::Cleared { at: now_db() },
            (S::Paused { .. }, E::Resume) => S::Active,
            _ => return None,
        })
    }
}

impl GoalState {
    /// The state the row encodes. An unknown status reads as cleared, which
    /// is not live (the database refuses one; see the status CHECK migration).
    pub fn of(goal: &SessionGoal) -> GoalState {
        match goal.status.as_str() {
            GOAL_ACTIVE => GoalState::Active,
            GOAL_PAUSED => GoalState::Paused { reason: goal.pause_reason.clone().unwrap_or_default() },
            GOAL_ACHIEVED => GoalState::Achieved { at: goal.ended_at.clone().unwrap_or_default() },
            _ => GoalState::Cleared { at: goal.ended_at.clone().unwrap_or_default() },
        }
    }
}

/// A completion check in flight, and the checks that failed before it
/// (`appv3/AGENTS.md` → State machines). It lives in the session's goal
/// lock ([`crate::goal::GoalLocal`]), not in the row: a check is one model
/// request that runs outside the lock, so without a state a second claim
/// could start another in the middle of it.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum CheckState {
    /// No check runs. `failures`: checks in a row that gave no verdict or
    /// could not run.
    #[default]
    Idle,
    Checking,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckEvent {
    /// A completion claim starts its check.
    Begin,
    /// The check gave a verdict, met or not.
    Verdict,
    /// It gave no verdict, or could not run.
    Failed,
    /// It ended without counting: the goal was paused or cleared meanwhile.
    Abort,
    /// Enough failures in a row paused the goal, or a goal started or was
    /// resumed: count from none.
    Reset,
}

/// The state with its count, as the table's value.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct CheckValue {
    pub state: CheckState,
    pub failures: i64,
}

pub struct CheckMachine;

impl Machine for CheckMachine {
    const NAME: &'static str = "goal_check";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("idle", "begin", "checking"),
        ("checking", "verdict", "idle"),
        ("checking", "failed", "idle"),
        ("idle", "abort", "idle"),
        ("checking", "abort", "idle"),
        ("idle", "reset", "idle"),
        ("checking", "reset", "idle"),
    ];
    type State = CheckValue;
    type Event = CheckEvent;

    fn state_kind(s: &CheckValue) -> &'static str {
        match s.state {
            CheckState::Idle => "idle",
            CheckState::Checking => "checking",
        }
    }

    fn event_kind(e: &CheckEvent) -> &'static str {
        match e {
            CheckEvent::Begin => "begin",
            CheckEvent::Verdict => "verdict",
            CheckEvent::Failed => "failed",
            CheckEvent::Abort => "abort",
            CheckEvent::Reset => "reset",
        }
    }

    fn step(s: &CheckValue, e: &CheckEvent) -> Option<CheckValue> {
        let to = |state, failures| Some(CheckValue { state, failures });
        match (s.state, e) {
            // One check at a time: a claim made during one is refused.
            (CheckState::Idle, CheckEvent::Begin) => to(CheckState::Checking, s.failures),
            (CheckState::Checking, CheckEvent::Verdict) => to(CheckState::Idle, 0),
            (CheckState::Checking, CheckEvent::Failed) => to(CheckState::Idle, s.failures + 1),
            (_, CheckEvent::Abort) => to(CheckState::Idle, s.failures),
            (_, CheckEvent::Reset) => to(CheckState::Idle, 0),
            _ => None,
        }
    }
}

/// The session's check state, movable only through [`CheckEvent`]s.
#[derive(Debug, Default)]
pub struct CheckClaim(CheckValue);

impl CheckClaim {
    /// Move by `event` when the table allows it now; `false` when it does
    /// not (a second claim while one is checking, a verdict that was reset).
    pub fn try_apply(&mut self, event: CheckEvent) -> bool {
        match CheckMachine::step(&self.0, &event) {
            Some(next) => {
                self.0 = next;
                true
            }
            None => false,
        }
    }

    #[cfg(test)]
    pub fn is_checking(&self) -> bool {
        self.0.state == CheckState::Checking
    }

    /// Checks in a row that failed.
    pub fn failures(&self) -> i64 {
        self.0.failures
    }
}

/// Move `goal` by `event` and write the columns that encode it.
pub fn transition(goal: &mut SessionGoal, event: GoalEvent) -> Result<(), machine::IllegalTransition> {
    let mut state = GoalState::of(goal);
    machine::apply::<GoalMachine>(&mut state, &event)?;
    goal.status = GoalMachine::state_kind(&state).to_string();
    (goal.pause_reason, goal.ended_at) = match state {
        GoalState::Active => (None, None),
        GoalState::Paused { reason } => (Some(reason), None),
        GoalState::Achieved { at } | GoalState::Cleared { at } => (None, Some(at)),
    };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::check_table;

    fn states() -> Vec<GoalState> {
        vec![GoalState::Active, GoalState::Paused { reason: "stopped".into() }, GoalState::Achieved { at: "t".into() }, GoalState::Cleared { at: "t".into() }]
    }

    fn events() -> Vec<GoalEvent> {
        vec![GoalEvent::Pause { reason: "blocked".into() }, GoalEvent::Achieve, GoalEvent::Clear, GoalEvent::Resume]
    }

    #[test]
    fn step_allows_exactly_the_table() {
        check_table::<GoalMachine>(&states(), &events());
    }

    #[test]
    fn the_states_are_the_ones_the_database_accepts() {
        let ours: Vec<&str> = states().iter().map(GoalMachine::state_kind).collect();
        assert_eq!(ours, appv3_db::migrations::status_values("session_goals"));
    }

    #[test]
    fn a_paused_goal_cannot_be_achieved() {
        assert_eq!(GoalMachine::step(&GoalState::Paused { reason: "stopped".into() }, &GoalEvent::Achieve), None);
    }

    #[test]
    fn an_ended_goal_takes_no_more_moves() {
        for s in [GoalState::Achieved { at: "t".into() }, GoalState::Cleared { at: "t".into() }] {
            assert!(events().iter().all(|e| GoalMachine::step(&s, e).is_none()), "{s:?}");
        }
    }

    fn check_values() -> Vec<CheckValue> {
        vec![CheckValue { state: CheckState::Idle, failures: 0 }, CheckValue { state: CheckState::Idle, failures: 2 }, CheckValue { state: CheckState::Checking, failures: 2 }]
    }

    #[test]
    fn the_check_makes_exactly_the_moves_in_its_table() {
        use CheckEvent as E;
        check_table::<CheckMachine>(&check_values(), &[E::Begin, E::Verdict, E::Failed, E::Abort, E::Reset]);
    }

    /// The bug: a claim made while a check ran started a second one.
    #[test]
    fn a_claim_during_a_check_is_refused_and_leaves_the_check_alone() {
        let mut c = CheckClaim::default();
        assert!(c.try_apply(CheckEvent::Begin));
        assert!(!c.try_apply(CheckEvent::Begin), "one check at a time");
        assert!(c.is_checking());
        assert!(c.try_apply(CheckEvent::Failed));
        assert_eq!((c.is_checking(), c.failures()), (false, 1), "the failure is counted in the state the check left");
    }

    #[test]
    fn failures_count_in_a_row_until_a_verdict_or_a_reset() {
        let mut c = CheckClaim::default();
        for n in 1..=2 {
            c.try_apply(CheckEvent::Begin);
            c.try_apply(CheckEvent::Failed);
            assert_eq!(c.failures(), n);
        }
        // A check that ended without counting keeps the count.
        c.try_apply(CheckEvent::Begin);
        c.try_apply(CheckEvent::Abort);
        assert_eq!(c.failures(), 2);
        c.try_apply(CheckEvent::Begin);
        c.try_apply(CheckEvent::Verdict);
        assert_eq!(c.failures(), 0, "a verdict, met or not, ends the run of failures");
        c.try_apply(CheckEvent::Begin);
        c.try_apply(CheckEvent::Failed);
        c.try_apply(CheckEvent::Reset);
        assert_eq!(c.failures(), 0, "a goal that started again counts from none");
        assert!(!c.try_apply(CheckEvent::Verdict), "a verdict for a check that was reset changes nothing");
    }

    /// Two claims race for the check: exactly one begins it.
    #[test]
    fn two_claims_racing_begin_one_check() {
        use std::sync::{Arc, Mutex};
        for _ in 0..50 {
            let claim = Arc::new(Mutex::new(CheckClaim::default()));
            let wins: usize = (0..8)
                .map(|_| {
                    let claim = claim.clone();
                    std::thread::spawn(move || claim.lock().unwrap().try_apply(CheckEvent::Begin))
                })
                .collect::<Vec<_>>()
                .into_iter()
                .map(|t| t.join().unwrap() as usize)
                .sum();
            assert_eq!(wins, 1);
        }
    }

    /// A goal that replaces a live one clears it through the machine, in the
    /// insert's own transaction.
    #[tokio::test]
    async fn starting_a_goal_over_a_live_one_clears_it_through_the_machine() {
        let dir = tempfile::tempdir().unwrap();
        let pool = appv3_db::create_pool(dir.path().join("t.db")).await.unwrap();
        let sid = uuid::Uuid::now_v7().to_string();
        appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(uuid::Uuid::parse_str(&sid).unwrap()), ..Default::default() }).await.unwrap();
        let mut first = appv3_db::insert_session_goal(&pool, &sid, "one", 5).await.unwrap();
        // Paused goals are live too, and clear the same way.
        for paused in [false, true] {
            if paused {
                transition(&mut first, GoalEvent::Pause { reason: "stopped".into() }).unwrap();
                first = appv3_db::save_session_goal(&pool, &first).await.unwrap().unwrap();
            }
            let second = appv3_db::insert_session_goal_replacing(&pool, &sid, "two", 5, |mut old| {
                transition(&mut old, GoalEvent::Clear).unwrap();
                old
            })
            .await
            .unwrap();
            let old = appv3_db::get_session_goal(&pool, &sid, &first.id).await.unwrap().unwrap();
            assert_eq!(GoalState::of(&old), GoalState::Cleared { at: old.ended_at.clone().unwrap() });
            assert!(old.pause_reason.is_none() && old.ended_at.is_some());
            assert_eq!(appv3_db::live_session_goal(&pool, &sid).await.unwrap().unwrap().id, second.id);
            first = second;
        }
    }

    /// Goal status is written only by `transition` (`appv3/AGENTS.md` → State machines).
    #[test]
    fn only_the_goal_machine_writes_the_status() {
        for (file, src) in [("goal.rs", include_str!("../goal.rs")), ("check.rs", include_str!("check.rs"))] {
            let writes: Vec<&str> =
                src.lines().filter(|l| !l.trim_start().starts_with("//") && (l.contains(".status = ") || l.contains(".pause_reason = ") || l.contains(".ended_at = "))).collect();
            assert!(writes.is_empty(), "{file}: write through goal::state::transition instead: {writes:#?}");
        }
    }
}
