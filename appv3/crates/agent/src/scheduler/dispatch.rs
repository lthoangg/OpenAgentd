//! Which fires of a schedule are in flight (`appv3/AGENTS.md` → State
//! machines).
//!
//! This used to be a `firing` set, a `pending` count map and a `versions`
//! map that had to be kept in step by hand; [`DispatchState`] is the one
//! value they encoded, per schedule, and [`Dispatches`] is the only writer.
//! It lives behind the scheduler's `st` mutex, so a check and its move are
//! one critical section.
//!
//! The version is how an edit supersedes a fire: every change to a task
//! bumps it, and a fire that began under an older one does nothing more. It
//! only matters while something is in flight, so `Idle` has none (reads 0).

use appv3_core::machine::{self, Machine};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DispatchState {
    /// Nothing in flight.
    Idle,
    /// `n` spawned fires (start-up and Run now) have not finished and none is
    /// inside its firing section yet.
    Queued { n: u32, version: u64 },
    /// One fire is inside its firing section. `queued`: spawned fires not
    /// finished, including this one when it was spawned (a timer's is not).
    Firing { version: u64, queued: u32 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum DispatchEvent {
    /// A fire was spawned.
    Queue,
    /// A fire starts. `version`: the one it was scheduled under, or `None`
    /// for a timer's, which takes whatever is current.
    Begin { version: Option<u64> },
    /// The fire's firing section ended.
    End,
    /// A spawned fire finished.
    Dequeue,
    /// The task changed: fires scheduled before now are superseded.
    Invalidate,
}

pub(super) struct DispatchMachine;

impl Machine for DispatchMachine {
    const NAME: &'static str = "schedule dispatch";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("idle", "queue", "queued"),
        ("queued", "queue", "queued"),
        ("firing", "queue", "firing"),
        // Refused (a stale version, or a fire already running) is `None`, not a move.
        ("idle", "begin", "firing"),
        ("queued", "begin", "firing"),
        ("firing", "end", "idle|queued"),
        ("queued", "dequeue", "idle|queued"),
        ("firing", "dequeue", "firing"),
        ("idle", "invalidate", "idle"),
        ("queued", "invalidate", "queued"),
        ("firing", "invalidate", "firing"),
    ];
    type State = DispatchState;
    type Event = DispatchEvent;

    fn state_kind(s: &DispatchState) -> &'static str {
        match s {
            DispatchState::Idle => "idle",
            DispatchState::Queued { .. } => "queued",
            DispatchState::Firing { .. } => "firing",
        }
    }

    fn event_kind(e: &DispatchEvent) -> &'static str {
        match e {
            DispatchEvent::Queue => "queue",
            DispatchEvent::Begin { .. } => "begin",
            DispatchEvent::End => "end",
            DispatchEvent::Dequeue => "dequeue",
            DispatchEvent::Invalidate => "invalidate",
        }
    }

    fn step(s: &DispatchState, e: &DispatchEvent) -> Option<DispatchState> {
        use DispatchEvent as E;
        use DispatchState as S;
        Some(match (*s, *e) {
            (S::Idle, E::Queue) => S::Queued { n: 1, version: 0 },
            (S::Queued { n, version }, E::Queue) => S::Queued { n: n + 1, version },
            (S::Firing { version, queued }, E::Queue) => S::Firing { version, queued: queued + 1 },
            (S::Idle, E::Begin { version }) if version.unwrap_or(0) == 0 => S::Firing { version: 0, queued: 0 },
            (S::Queued { n, version }, E::Begin { version: v }) if v.unwrap_or(version) == version => S::Firing { version, queued: n },
            (S::Firing { version, queued }, E::End) => settled(version, queued),
            (S::Queued { n, version }, E::Dequeue) if n > 0 => settled(version, n - 1),
            (S::Firing { version, queued }, E::Dequeue) if queued > 0 => S::Firing { version, queued: queued - 1 },
            (S::Idle, E::Invalidate) => S::Idle,
            (S::Queued { n, version }, E::Invalidate) => S::Queued { n, version: version + 1 },
            (S::Firing { version, queued }, E::Invalidate) => S::Firing { version: version + 1, queued },
            _ => return None,
        })
    }
}

/// Nothing firing, `queued` spawned fires left: idle when none, and the
/// version goes with it.
fn settled(version: u64, queued: u32) -> DispatchState {
    if queued == 0 {
        DispatchState::Idle
    } else {
        DispatchState::Queued { n: queued, version }
    }
}

impl DispatchState {
    pub(super) fn version(&self) -> u64 {
        match self {
            DispatchState::Idle => 0,
            DispatchState::Queued { version, .. } | DispatchState::Firing { version, .. } => *version,
        }
    }

    /// Spawned fires that have not finished.
    #[cfg(test)]
    pub(super) fn queued(&self) -> u32 {
        match self {
            DispatchState::Idle => 0,
            DispatchState::Queued { n, .. } => *n,
            DispatchState::Firing { queued, .. } => *queued,
        }
    }

    #[cfg(test)]
    pub(super) fn is_firing(&self) -> bool {
        matches!(self, DispatchState::Firing { .. })
    }
}

/// Every schedule's [`DispatchState`], by task id. An idle one is absent, so
/// the map does not grow with the tasks that ever ran.
#[derive(Default)]
pub(super) struct Dispatches {
    by_task: HashMap<String, DispatchState>,
}

impl Dispatches {
    pub(super) fn state(&self, id: &str) -> DispatchState {
        self.by_task.get(id).copied().unwrap_or(DispatchState::Idle)
    }

    pub(super) fn version(&self, id: &str) -> u64 {
        self.state(id).version()
    }

    /// Make a move that must be legal.
    fn apply(&mut self, id: &str, event: DispatchEvent) {
        let mut state = self.state(id);
        if machine::apply::<DispatchMachine>(&mut state, &event).is_ok() {
            self.store(id, state);
        }
    }

    fn store(&mut self, id: &str, state: DispatchState) {
        match state {
            DispatchState::Idle => self.by_task.remove(id),
            s => self.by_task.insert(id.to_string(), s),
        };
    }

    pub(super) fn queue(&mut self, id: &str) {
        self.apply(id, DispatchEvent::Queue);
    }

    /// Start a fire: its version, or `None` when it is superseded or another
    /// fire of the task is running (an ordinary refusal).
    pub(super) fn begin(&mut self, id: &str, version: Option<u64>) -> Option<u64> {
        let next = DispatchMachine::step(&self.state(id), &DispatchEvent::Begin { version })?;
        self.store(id, next);
        Some(next.version())
    }

    pub(super) fn end(&mut self, id: &str) {
        self.apply(id, DispatchEvent::End);
    }

    pub(super) fn dequeue(&mut self, id: &str) {
        self.apply(id, DispatchEvent::Dequeue);
    }

    pub(super) fn invalidate(&mut self, id: &str) {
        self.apply(id, DispatchEvent::Invalidate);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use DispatchEvent as E;
    use DispatchState as S;

    fn states() -> Vec<DispatchState> {
        vec![S::Idle, S::Queued { n: 1, version: 2 }, S::Queued { n: 2, version: 2 }, S::Firing { version: 2, queued: 0 }, S::Firing { version: 2, queued: 1 }]
    }

    /// `check_table` compares one target kind; a row's `a|b` lists the
    /// targets the state's data picks between.
    #[test]
    fn step_lands_only_where_the_table_says() {
        let events = [E::Queue, E::Begin { version: None }, E::Begin { version: Some(0) }, E::Begin { version: Some(2) }, E::End, E::Dequeue, E::Invalidate];
        let mut wrong = Vec::new();
        let mut reached = std::collections::HashSet::new();
        for s in states() {
            for e in events {
                let (from, ev) = (DispatchMachine::state_kind(&s), DispatchMachine::event_kind(&e));
                let row = DispatchMachine::TRANSITIONS.iter().find(|(f, k, _)| *f == from && *k == ev);
                match (row, DispatchMachine::step(&s, &e)) {
                    (Some((_, _, to)), Some(next)) if to.split('|').any(|t| t == DispatchMachine::state_kind(&next)) => {
                        reached.insert((from, ev));
                    }
                    // A listed event that the state's data refuses (a stale
                    // version, a dequeue with nothing queued).
                    (Some(_), None) if matches!(e, E::Begin { .. } | E::Dequeue) => {}
                    (None, None) => {}
                    (row, next) => wrong.push(format!("{from} --{e:?}--> table {:?}, step {next:?}", row.map(|r| r.2))),
                }
            }
        }
        let unreached: Vec<_> = DispatchMachine::TRANSITIONS.iter().filter(|(f, e, _)| !reached.contains(&(*f, *e))).collect();
        assert!(wrong.is_empty() && unreached.is_empty(), "{wrong:#?}\nunreached: {unreached:?}");
    }

    #[test]
    fn a_second_fire_is_refused_while_one_runs() {
        let firing = S::Firing { version: 0, queued: 0 };
        assert_eq!(DispatchMachine::step(&firing, &E::Begin { version: None }), None);
    }

    #[test]
    fn a_superseded_fire_is_refused() {
        let queued = S::Queued { n: 1, version: 3 };
        assert_eq!(DispatchMachine::step(&queued, &E::Begin { version: Some(2) }), None);
        assert_eq!(DispatchMachine::step(&S::Idle, &E::Begin { version: Some(1) }), None);
    }

    #[test]
    fn nothing_finishes_that_did_not_start() {
        assert_eq!(DispatchMachine::step(&S::Idle, &E::End), None);
        assert_eq!(DispatchMachine::step(&S::Idle, &E::Dequeue), None);
        assert_eq!(DispatchMachine::step(&S::Queued { n: 1, version: 0 }, &E::End), None);
        assert_eq!(DispatchMachine::step(&S::Firing { version: 0, queued: 0 }, &E::Dequeue), None);
    }

    #[test]
    fn an_idle_schedule_forgets_its_version() {
        let mut d = Dispatches::default();
        d.invalidate("t");
        assert_eq!((d.version("t"), d.state("t")), (0, S::Idle));
        d.queue("t");
        d.invalidate("t");
        assert_eq!(d.version("t"), 1);
        d.dequeue("t");
        assert_eq!((d.version("t"), d.by_task.len()), (0, 0), "an idle schedule must not stay in the map");
    }

    #[test]
    fn a_spawned_fire_runs_queue_begin_end_dequeue() {
        let mut d = Dispatches::default();
        d.queue("t");
        assert_eq!(d.begin("t", Some(0)), Some(0));
        assert_eq!(d.state("t"), S::Firing { version: 0, queued: 1 });
        d.end("t");
        assert_eq!(d.state("t"), S::Queued { n: 1, version: 0 });
        d.dequeue("t");
        assert_eq!(d.state("t"), S::Idle);
    }

    /// Two callers beginning at once (a timer and Run now): one wins.
    #[test]
    fn only_one_of_many_simultaneous_fires_begins() {
        let d = std::sync::Arc::new(std::sync::Mutex::new(Dispatches::default()));
        let gate = std::sync::Arc::new(std::sync::Barrier::new(8));
        let wins: usize = (0..8)
            .map(|_| {
                let (d, gate) = (d.clone(), gate.clone());
                std::thread::spawn(move || {
                    gate.wait();
                    let won = d.lock().unwrap().begin("t", None).is_some();
                    won as usize
                })
            })
            .collect::<Vec<_>>()
            .into_iter()
            .map(|h| h.join().unwrap())
            .sum();
        assert_eq!(wins, 1);
    }
}
