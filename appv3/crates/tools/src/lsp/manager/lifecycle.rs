//! The manager's own lifecycle (`appv3/AGENTS.md` → State machines): whether
//! its idle-cleanup loop runs and whether it still takes work. It took an
//! `Option<JoinHandle>` and an `AtomicBool` for that, which could disagree
//! (a loop started during a stop outlived it).

use appv3_core::machine::{apply, Machine};
use std::sync::Mutex;
use tokio::task::AbortHandle;

#[derive(Debug, Clone)]
pub(super) enum ManagerState {
    /// No cleanup loop: before `start`, and after a stop. Servers still
    /// start on demand, so tools work without `start` and after a `stop`.
    Stopped,
    /// The idle-cleanup loop runs.
    Running { cleanup: AbortHandle },
    /// A stop is stopping every server; no new ones start meanwhile.
    Stopping,
}

#[derive(Debug, Clone)]
pub(super) enum ManagerEvent {
    /// The cleanup loop was spawned.
    Start(AbortHandle),
    /// `stop` began.
    Stop,
    /// `stop` ended.
    Stopped,
}

pub(super) struct ManagerMachine;

impl Machine for ManagerMachine {
    const NAME: &'static str = "lsp manager";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("stopped", "start", "running"),
        ("running", "stop", "stopping"),
        // Stopping what was never started still stops the servers it has.
        ("stopped", "stop", "stopping"),
        ("stopping", "stopped", "stopped"),
    ];
    type State = ManagerState;
    type Event = ManagerEvent;

    fn state_kind(s: &ManagerState) -> &'static str {
        match s {
            ManagerState::Stopped => "stopped",
            ManagerState::Running { .. } => "running",
            ManagerState::Stopping => "stopping",
        }
    }

    fn event_kind(e: &ManagerEvent) -> &'static str {
        match e {
            ManagerEvent::Start(_) => "start",
            ManagerEvent::Stop => "stop",
            ManagerEvent::Stopped => "stopped",
        }
    }

    fn step(s: &ManagerState, e: &ManagerEvent) -> Option<ManagerState> {
        match (s, e) {
            (ManagerState::Stopped, ManagerEvent::Start(h)) => Some(ManagerState::Running { cleanup: h.clone() }),
            (ManagerState::Running { .. } | ManagerState::Stopped, ManagerEvent::Stop) => Some(ManagerState::Stopping),
            (ManagerState::Stopping, ManagerEvent::Stopped) => Some(ManagerState::Stopped),
            _ => None,
        }
    }
}

/// The one holder of the state: every change is a [`ManagerMachine`] move
/// under one lock.
pub(super) struct Lifecycle {
    state: Mutex<ManagerState>,
}

impl Lifecycle {
    pub(super) fn new() -> Self {
        Lifecycle { state: Mutex::new(ManagerState::Stopped) }
    }

    /// A caller that panicked on an illegal move (debug builds) must not
    /// wedge the manager for everyone else.
    fn lock(&self) -> std::sync::MutexGuard<'_, ManagerState> {
        self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Whether the manager takes work: not while a stop is under way.
    pub(super) fn accepts_work(&self) -> bool {
        !matches!(*self.lock(), ManagerState::Stopping)
    }

    /// Whether the cleanup loop should go on.
    pub(super) fn cleans_up(&self) -> bool {
        matches!(*self.lock(), ManagerState::Running { .. })
    }

    /// Keeps `cleanup` as the loop. A loop that is not wanted (one runs
    /// already, or a stop is under way) is stopped instead of left behind.
    pub(super) fn start(&self, cleanup: AbortHandle) {
        let mut state = self.lock();
        match ManagerMachine::step(&state, &ManagerEvent::Start(cleanup.clone())) {
            Some(next) => *state = next,
            None => cleanup.abort(),
        }
    }

    /// Begins a stop, ending the cleanup loop. The stop ends when the guard
    /// drops, even if the stopping future is dropped half-way. Stops are
    /// serialized by the caller: a second one begun while one runs is a bug.
    pub(super) fn begin_stop(&self) -> StopGuard<'_> {
        let mut state = self.lock();
        let cleanup = match &*state {
            ManagerState::Running { cleanup } => Some(cleanup.clone()),
            _ => None,
        };
        let _ = apply::<ManagerMachine>(&mut state, &ManagerEvent::Stop);
        if let Some(h) = cleanup {
            h.abort();
        }
        StopGuard(self)
    }
}

pub(super) struct StopGuard<'a>(&'a Lifecycle);

impl Drop for StopGuard<'_> {
    fn drop(&mut self) {
        let mut state = self.0.lock();
        let _ = apply::<ManagerMachine>(&mut state, &ManagerEvent::Stopped);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::check_table;
    use std::sync::Arc;

    fn parked() -> (tokio::task::JoinHandle<()>, AbortHandle) {
        let task = tokio::spawn(std::future::pending::<()>());
        let handle = task.abort_handle();
        (task, handle)
    }

    #[tokio::test]
    async fn transitions_follow_the_table() {
        let (_task, h) = parked();
        check_table::<ManagerMachine>(
            &[ManagerState::Stopped, ManagerState::Running { cleanup: h.clone() }, ManagerState::Stopping],
            &[ManagerEvent::Start(h), ManagerEvent::Stop, ManagerEvent::Stopped],
        );
    }

    #[tokio::test]
    async fn a_second_loop_or_a_loop_during_a_stop_is_stopped_at_once() {
        let life = Lifecycle::new();
        let (first, h1) = parked();
        life.start(h1);
        let (second, h2) = parked();
        life.start(h2);
        assert!(second.await.unwrap_err().is_cancelled(), "one loop at a time");
        assert!(!first.is_finished());

        let stop = life.begin_stop();
        assert!(first.await.unwrap_err().is_cancelled(), "stopping ends the loop");
        assert!(!life.accepts_work() && !life.cleans_up());
        let (late, h3) = parked();
        life.start(h3);
        assert!(late.await.unwrap_err().is_cancelled(), "a start during a stop does not outlive it");
        drop(stop);
        assert!(life.accepts_work() && !life.cleans_up(), "stopped takes work again, without a loop");
    }

    #[test]
    fn a_stop_that_was_dropped_half_way_still_ends() {
        let life = Lifecycle::new();
        drop(life.begin_stop());
        assert!(life.accepts_work());
    }

    #[test]
    #[cfg_attr(debug_assertions, should_panic(expected = "illegal_transition"))]
    fn two_stops_at_once_are_a_bug_of_the_caller() {
        let life = Lifecycle::new();
        let _one = life.begin_stop();
        let _two = life.begin_stop();
    }

    /// A start racing a stop: the loop ends up either running with the manager
    /// started, or stopped with the manager stopped, never running after a stop.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_start_racing_a_stop_leaves_no_loop_behind() {
        for _ in 0..200 {
            let life = Arc::new(Lifecycle::new());
            let (task, handle) = parked();
            let barrier = Arc::new(tokio::sync::Barrier::new(2));
            let starter = {
                let (life, barrier) = (life.clone(), barrier.clone());
                tokio::spawn(async move {
                    barrier.wait().await;
                    life.start(handle);
                })
            };
            barrier.wait().await;
            drop(life.begin_stop());
            starter.await.unwrap();
            if life.cleans_up() {
                // The start came after the stop: the loop is the manager's.
                assert!(!task.is_finished());
                drop(life.begin_stop());
            }
            let ended = tokio::time::timeout(std::time::Duration::from_secs(2), task).await.expect("no loop outlives the stops");
            assert!(ended.unwrap_err().is_cancelled());
        }
    }
}
