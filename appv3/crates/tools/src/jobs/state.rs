//! A background command's lifecycle (`appv3/AGENTS.md` → State machines):
//! the one value the registry, the record on disk and the session's
//! "still waiting" all read.
//!
//! The record file keeps it in `end` (absent while the command runs), derived
//! from the state by [`JobState::record_end`]; there is no separate state
//! string beside it. A record written before that kept the state in
//! `state` and is still read ([`JobState::of_record`]).

use super::End;
use appv3_core::machine::Machine;
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JobState {
    /// The command runs. `wait`: the session counts as working until it
    /// ends. `reports`: the session is told when it ends.
    Running { wait: bool, reports: bool },
    /// It ended in this process, or an earlier one recorded how it ended.
    Ended { end: End },
    /// A restart found it recorded as running: it is not tracked any more,
    /// and the session has been told (or will be, once).
    CutOff,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum JobEvent {
    /// The supervisor saw the command end, by itself or because it was told to.
    Finish(End),
    /// A start found a record that never ended.
    Lose,
}

pub struct JobMachine;

impl Machine for JobMachine {
    const NAME: &'static str = "background_job";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[("running", "finish", "ended"), ("running", "lose", "cut_off"), ("ended", "lose", "cut_off")];
    type State = JobState;
    type Event = JobEvent;

    fn state_kind(s: &JobState) -> &'static str {
        match s {
            JobState::Running { .. } => "running",
            JobState::Ended { .. } => "ended",
            JobState::CutOff => "cut_off",
        }
    }

    fn event_kind(e: &JobEvent) -> &'static str {
        match e {
            JobEvent::Finish(_) => "finish",
            JobEvent::Lose => "lose",
        }
    }

    fn step(s: &JobState, e: &JobEvent) -> Option<JobState> {
        match (s, e) {
            (JobState::Running { .. }, JobEvent::Finish(end)) => Some(JobState::Ended { end: *end }),
            (JobState::Running { .. }, JobEvent::Lose) => Some(JobState::CutOff),
            // A shutdown ended it but nobody told the session yet: the next
            // start does. Any other end was told when it happened.
            (JobState::Ended { end: End::Shutdown }, JobEvent::Lose) => Some(JobState::CutOff),
            _ => None,
        }
    }
}

impl JobState {
    pub fn is_running(&self) -> bool {
        matches!(self, JobState::Running { .. })
    }

    /// The session counts as working until this ends.
    pub fn waits(&self) -> bool {
        matches!(self, JobState::Running { wait: true, .. })
    }

    /// What the record's `end` says: `None` while it runs.
    pub fn record_end(&self) -> Option<&'static str> {
        match self {
            JobState::Running { .. } => None,
            JobState::Ended { end } => Some(end.as_str()),
            JobState::CutOff => Some(CUT_OFF),
        }
    }

    /// The state a record encodes. A record with no `end` still ran when the
    /// process that wrote it went away. Records from before `end` kept a
    /// `state` string, which reads the same way.
    pub fn of_record(record: &Value) -> JobState {
        let flag = |k: &str| record.get(k).and_then(Value::as_bool).unwrap_or(false);
        let end = record.get("end").or_else(|| record.get("state")).and_then(Value::as_str);
        match end {
            None | Some("running") | Some("") => JobState::Running { wait: flag("wait"), reports: flag("reports") },
            Some(CUT_OFF) => JobState::CutOff,
            Some(other) => match End::parse(other) {
                Some(end) => JobState::Ended { end },
                // A word nobody writes: read as never ended, which a start reports once.
                None => JobState::Running { wait: flag("wait"), reports: flag("reports") },
            },
        }
    }
}

/// The record's `end` for a command a restart gave up on.
const CUT_OFF: &str = "cut_off";

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::check_table;
    use serde_json::json;

    fn states() -> Vec<JobState> {
        vec![
            JobState::Running { wait: true, reports: true },
            JobState::Running { wait: false, reports: false },
            JobState::Ended { end: End::Exited },
            JobState::Ended { end: End::Shutdown },
            JobState::CutOff,
        ]
    }

    #[test]
    fn step_makes_exactly_the_moves_in_the_table() {
        // `Ended` --lose--> `CutOff` depends on how it ended, so the sample holds both.
        let mut wrong = vec![];
        let mut reached = std::collections::HashSet::new();
        for s in states() {
            for e in [JobEvent::Finish(End::Exited), JobEvent::Lose] {
                let (from, ev) = (JobMachine::state_kind(&s), JobMachine::event_kind(&e));
                let listed = JobMachine::TRANSITIONS.iter().find(|(f, k, _)| *f == from && *k == ev).map(|r| r.2);
                let actual = JobMachine::step(&s, &e).map(|n| JobMachine::state_kind(&n));
                match (listed, actual) {
                    (Some(a), Some(b)) if a == b => {
                        reached.insert((from, ev));
                    }
                    // `ended` --lose--> is listed once and holds only for a shutdown.
                    (Some(_), None) if matches!(s, JobState::Ended { end } if end != End::Shutdown) => {}
                    (None, None) => {}
                    other => wrong.push(format!("{from} --{ev}--> {other:?}")),
                }
            }
        }
        assert!(wrong.is_empty(), "{wrong:?}");
        assert_eq!(reached.len(), JobMachine::TRANSITIONS.len());
        // The shared helper, over the states whose moves do not depend on data.
        check_table::<JobMachine>(
            &[JobState::Running { wait: true, reports: true }, JobState::Ended { end: End::Shutdown }, JobState::CutOff],
            &[JobEvent::Finish(End::Exited), JobEvent::Lose],
        );
    }

    #[test]
    fn only_a_shutdown_end_is_reported_by_the_next_start() {
        for end in [End::Exited, End::TimedOut, End::StoppedByUser, End::StoppedByAgent, End::TurnStopped, End::SessionDeleted] {
            assert_eq!(JobMachine::step(&JobState::Ended { end }, &JobEvent::Lose), None, "{end:?} was told when it happened");
        }
        assert_eq!(JobMachine::step(&JobState::Ended { end: End::Shutdown }, &JobEvent::Lose), Some(JobState::CutOff));
        assert_eq!(JobMachine::step(&JobState::CutOff, &JobEvent::Lose), None, "a cut-off command is reported once");
        assert_eq!(JobMachine::step(&JobState::Ended { end: End::Exited }, &JobEvent::Finish(End::TimedOut)), None, "a command ends once");
    }

    #[test]
    fn a_record_round_trips_through_its_end_and_old_state_strings_still_load() {
        for s in [JobState::Running { wait: true, reports: false }, JobState::Ended { end: End::TurnStopped }, JobState::CutOff] {
            let mut record = json!({"wait": true, "reports": false});
            if let Some(end) = s.record_end() {
                record["end"] = json!(end);
            }
            assert_eq!(JobState::of_record(&record), s);
        }
        let old = |state: &str| JobState::of_record(&json!({"wait": true, "reports": true, "state": state}));
        assert_eq!(old("running"), JobState::Running { wait: true, reports: true });
        assert_eq!(old("shutdown"), JobState::Ended { end: End::Shutdown });
        assert_eq!(old("exited"), JobState::Ended { end: End::Exited });
        assert_eq!(old("cut_off"), JobState::CutOff);
    }
}
