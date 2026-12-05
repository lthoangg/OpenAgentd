//! A turn's in-flight mark (`appv3/AGENTS.md` → State machines): whether the
//! turn was still running when the server went down, or had already ended.
//!
//! The `inflight_turns` row keeps it in `status` and `restart_resumes`;
//! [`InflightState`] is the one value they encode and [`transition`] the only
//! writer (a test scans the crate for any other). A restart used to decide a
//! turn was over by reading the transcript, which misread a turn that ended
//! on a tool result or a cut-off answer; the row now says how the turn ended.

use crate::delegation::state::TurnOutcome;
use appv3_core::machine::Machine;
use appv3_db::{self as db, DbPool};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InflightState {
    /// No mark: the session runs no turn, or none a restart would continue.
    Absent,
    /// The turn runs. `resumes`: how many restarts have continued it already.
    Running { resumes: i64 },
    /// The turn ended, and the server stopped before the mark was cleared.
    Ended { outcome: TurnOutcome },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InflightEvent {
    /// A turn starts. `resume`: a restart continues the marked turn, which
    /// keeps its count; any other turn starts its own.
    Start { resume: bool },
    /// A restart is continuing the turn: one more count.
    Resume,
    /// The turn ended, by its own outcome.
    End(TurnOutcome),
    /// The mark goes: the turn ended and was told to everyone, it parked on a
    /// question, or it will not be continued.
    Clear,
}

pub struct InflightMachine;

impl Machine for InflightMachine {
    const NAME: &'static str = "inflight_turn";
    #[rustfmt::skip]
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("absent", "start", "running"),
        ("running", "start", "running"),
        // A queued turn chained on before the mark was cleared.
        ("ended", "start", "running"),
        ("running", "resume", "running"),
        ("running", "end", "ended"),
        ("absent", "clear", "absent"),
        ("running", "clear", "absent"),
        ("ended", "clear", "absent"),
    ];
    type State = InflightState;
    type Event = InflightEvent;

    fn state_kind(s: &InflightState) -> &'static str {
        match s {
            InflightState::Absent => "absent",
            InflightState::Running { .. } => "running",
            InflightState::Ended { .. } => "ended",
        }
    }

    fn event_kind(e: &InflightEvent) -> &'static str {
        match e {
            InflightEvent::Start { .. } => "start",
            InflightEvent::Resume => "resume",
            InflightEvent::End(_) => "end",
            InflightEvent::Clear => "clear",
        }
    }

    fn step(s: &InflightState, e: &InflightEvent) -> Option<InflightState> {
        use InflightEvent as E;
        use InflightState as S;
        Some(match (s, e) {
            (S::Running { resumes }, E::Start { resume: true }) => S::Running { resumes: *resumes },
            (_, E::Start { .. }) => S::Running { resumes: 0 },
            (S::Running { resumes }, E::Resume) => S::Running { resumes: resumes + 1 },
            (S::Running { .. }, E::End(outcome)) => S::Ended { outcome: *outcome },
            (_, E::Clear) => S::Absent,
            _ => return None,
        })
    }
}

impl InflightState {
    /// The state a row encodes; no row is [`InflightState::Absent`]. A status
    /// nobody writes reads as running, which a restart continues.
    pub fn of(row: Option<&db::InflightTurn>) -> InflightState {
        let Some(row) = row else { return InflightState::Absent };
        match row.status.as_str() {
            "completed" => InflightState::Ended { outcome: TurnOutcome::Completed },
            "failed" => InflightState::Ended { outcome: TurnOutcome::Failed },
            "stopped" => InflightState::Ended { outcome: TurnOutcome::Stopped },
            _ => InflightState::Running { resumes: row.restart_resumes },
        }
    }

    /// The `status` and `restart_resumes` columns that encode it.
    fn columns(&self) -> Option<(&'static str, i64)> {
        match self {
            InflightState::Absent => None,
            InflightState::Running { resumes } => Some(("running", *resumes)),
            InflightState::Ended { outcome: TurnOutcome::Completed } => Some(("completed", 0)),
            InflightState::Ended { outcome: TurnOutcome::Failed } => Some(("failed", 0)),
            InflightState::Ended { outcome: TurnOutcome::Stopped } => Some(("stopped", 0)),
        }
    }
}

/// Move the mark of `session_id` by `event` and write the columns that
/// encode it: the only writer of `inflight_turns`. `Ok(None)` when the table
/// does not allow the event in the mark's state (an ordinary answer: a turn
/// that was never marked ends); the mark is unchanged. Another writer moving
/// the row between the read and the write makes this read it again.
pub async fn transition(pool: &DbPool, session_id: &str, event: InflightEvent) -> anyhow::Result<Option<InflightState>> {
    for _ in 0..8 {
        let row = db::get_inflight_turn(pool, session_id).await?;
        let from = InflightState::of(row.as_ref());
        let Some(to) = InflightMachine::step(&from, &event) else {
            return Ok(None);
        };
        let written = match (row.as_ref(), to.columns()) {
            (_, None) => {
                db::clear_turn_in_flight(pool, session_id).await?;
                true
            }
            (None, Some((status, resumes))) => db::insert_inflight_turn(pool, session_id, status, resumes).await?,
            (Some(row), Some((status, resumes))) => {
                db::update_inflight_turn_if(pool, session_id, (&row.status, row.restart_resumes), (status, resumes), matches!(event, InflightEvent::Start { .. })).await?
            }
        };
        if written {
            return Ok(Some(to));
        }
    }
    anyhow::bail!("inflight_turns row of {session_id} kept changing")
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::check_table;
    use InflightEvent as E;
    use InflightState as S;

    fn states() -> Vec<S> {
        vec![
            S::Absent,
            S::Running { resumes: 0 },
            S::Running { resumes: 1 },
            S::Ended { outcome: TurnOutcome::Completed },
            S::Ended { outcome: TurnOutcome::Failed },
            S::Ended { outcome: TurnOutcome::Stopped },
        ]
    }

    fn events() -> Vec<E> {
        vec![E::Start { resume: false }, E::Start { resume: true }, E::Resume, E::End(TurnOutcome::Completed), E::Clear]
    }

    #[test]
    fn step_makes_exactly_the_moves_in_the_table() {
        check_table::<InflightMachine>(&states(), &events());
    }

    #[test]
    fn the_states_are_the_ones_the_database_accepts() {
        let ours: Vec<&str> = states().iter().filter_map(|s| s.columns().map(|c| c.0)).collect();
        let accepted = appv3_db::migrations::status_values("inflight_turns");
        assert!(ours.iter().all(|s| accepted.contains(s)), "{ours:?}");
        for status in accepted {
            let row = db::InflightTurn { session_id: "s".into(), started_at: "t".into(), restart_resumes: 0, status: status.to_string() };
            assert_eq!(S::of(Some(&row)).columns().map(|c| c.0), Some(*status), "{status} does not round-trip");
        }
    }

    #[test]
    fn only_a_running_turn_ends_or_counts_a_resume() {
        for s in [S::Absent, S::Ended { outcome: TurnOutcome::Completed }] {
            assert_eq!(InflightMachine::step(&s, &E::End(TurnOutcome::Failed)), None, "{s:?}");
            assert_eq!(InflightMachine::step(&s, &E::Resume), None, "{s:?}");
        }
    }

    #[test]
    fn a_continued_turn_keeps_its_count_and_any_other_starts_at_zero() {
        let counted = S::Running { resumes: 1 };
        assert_eq!(InflightMachine::step(&counted, &E::Start { resume: true }), Some(counted));
        assert_eq!(InflightMachine::step(&counted, &E::Start { resume: false }), Some(S::Running { resumes: 0 }));
        // An ended mark a queued turn chained onto is a new turn, never a continuation.
        assert_eq!(InflightMachine::step(&S::Ended { outcome: TurnOutcome::Failed }, &E::Start { resume: true }), Some(S::Running { resumes: 0 }));
    }

    async fn pool() -> (tempfile::TempDir, DbPool) {
        let dir = tempfile::tempdir().unwrap();
        let pool = db::create_pool(dir.path().join("t.db")).await.unwrap();
        (dir, pool)
    }

    const SID: &str = "0190f2a8-7c1e-7d3a-9b2c-111111111111";

    #[tokio::test]
    async fn the_row_records_how_the_turn_ended() {
        let (_d, pool) = pool().await;
        assert_eq!(transition(&pool, SID, E::End(TurnOutcome::Completed)).await.unwrap(), None, "an unmarked turn does not end");
        transition(&pool, SID, E::Start { resume: false }).await.unwrap();
        transition(&pool, SID, E::Resume).await.unwrap();
        transition(&pool, SID, E::End(TurnOutcome::Failed)).await.unwrap();
        let row = db::get_inflight_turn(&pool, SID).await.unwrap();
        assert_eq!(S::of(row.as_ref()), S::Ended { outcome: TurnOutcome::Failed });
        transition(&pool, SID, E::Clear).await.unwrap();
        assert!(db::list_inflight_turns(&pool).await.unwrap().is_empty());
    }

    /// Two callers move one mark at once: a turn ending and the next one
    /// chained on. The writes are compare-and-set, so whichever lands last
    /// reads the other's row and the table decides: no lost move, no
    /// illegal one, and a row that decodes.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn an_ending_turn_and_the_next_start_cannot_both_win_blindly() {
        let (_d, pool) = pool().await;
        for _ in 0..25 {
            transition(&pool, SID, E::Start { resume: false }).await.unwrap();
            let (a, b) = tokio::join!(transition(&pool, SID, E::End(TurnOutcome::Completed)), transition(&pool, SID, E::Start { resume: false }));
            a.unwrap();
            b.unwrap();
            let row = db::get_inflight_turn(&pool, SID).await.unwrap();
            assert!(matches!(S::of(row.as_ref()), S::Running { resumes: 0 } | S::Ended { outcome: TurnOutcome::Completed }), "{row:?}");
        }
    }

    /// `inflight_turns` is written only by [`transition`]
    /// (`appv3/AGENTS.md` → State machines).
    #[test]
    fn only_the_inflight_machine_writes_the_table() {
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
                if path.extension().is_none_or(|e| e != "rs") || path.ends_with("restart_resume/state.rs") {
                    continue;
                }
                let src = std::fs::read_to_string(&path).unwrap();
                for (n, line) in src.lines().enumerate() {
                    if ["insert_inflight_turn", "update_inflight_turn_if", "clear_turn_in_flight"].iter().any(|w| line.contains(w)) {
                        offenders.push(format!("{}:{}", path.strip_prefix(&root).unwrap().display(), n + 1));
                    }
                }
            }
        }
        assert!(offenders.is_empty(), "write inflight_turns through restart_resume::transition: {offenders:?}");
    }
}
