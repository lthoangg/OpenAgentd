//! The reaper: one task, alive while any terminal session exists, that
//! closes sessions whose shell exited, that nobody attached to for
//! [`detached_grace`], or that sat idle with no command running.

use crate::{detached_grace, sessions, TerminalSession, IDLE_TIMEOUT, REAP_NOW};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Why a session should be closed now, if it should: its shell exited, nobody
/// has been attached for [`detached_grace`], or it is idle (with no command
/// running).
pub(crate) fn reap_reason(s: &TerminalSession) -> Option<&'static str> {
    if !s.alive() {
        return Some("exited");
    }
    if s.output.detached_for().is_some_and(|d| d > detached_grace()) {
        return Some("detached");
    }
    // A running command keeps its session, however quiet it is.
    if s.idle_for() > IDLE_TIMEOUT && !s.busy() {
        return Some("idle");
    }
    None
}

/// Close `s` if [`reap_reason`] says so; whether it was closed.
pub(crate) async fn reap_session(s: &Arc<TerminalSession>) -> bool {
    let Some(reason) = reap_reason(s) else { return false };
    tracing::info!("terminal_session_reaped session_id={} reason={} idle_s={:.0}", s.session_id, reason, s.idle_for().as_secs_f64());
    s.close().await;
    true
}

async fn reap_pass() {
    let all: Vec<Arc<TerminalSession>> = sessions().lock().unwrap().values().cloned().collect();
    for s in all {
        reap_session(&s).await;
    }
}

/// Whether a reaper task runs. Set by [`ensure_reaper`]; cleared only by
/// [`stop_reaper_if_idle`], under the session map's lock.
static REAPER_RUNNING: AtomicBool = AtomicBool::new(false);

/// The reaper's exit: stop (clearing `running`) only if `map` is empty, and
/// decide it under the map's lock. Checking the count and clearing the flag
/// as two steps let a session inserted between them find the flag still set,
/// skip starting a reaper, and then be left with none: never reaped, holding
/// its PTY and a slot. `create_session` inserts under the same lock before it
/// calls [`ensure_reaper`], so either the reaper sees the session or the
/// creator sees the flag cleared and starts a new reaper.
fn stop_reaper_if_idle<T>(running: &AtomicBool, map: &Mutex<HashMap<String, T>>) -> bool {
    let map = map.lock().unwrap();
    if !map.is_empty() {
        return false;
    }
    running.store(false, Ordering::SeqCst);
    true
}

pub(crate) fn ensure_reaper() {
    // Unit tests reap explicitly (the reaper walks every session in the process).
    if cfg!(test) {
        return;
    }
    if REAPER_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let Ok(handle) = tokio::runtime::Handle::try_current() else {
        REAPER_RUNNING.store(false, Ordering::SeqCst);
        return;
    };
    handle.spawn(async {
        loop {
            let tick = (IDLE_TIMEOUT.min(detached_grace()) / 10).clamp(Duration::from_millis(50), Duration::from_secs(30));
            tokio::select! {
                _ = tokio::time::sleep(tick) => {}
                _ = REAP_NOW.notified() => {}
            }
            reap_pass().await;
            if stop_reaper_if_idle(&REAPER_RUNNING, sessions()) {
                break;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The reaper stops only on an empty map, and decides under its lock: a
    /// session inserted while the lock is held keeps the reaper running.
    #[test]
    fn reaper_never_stops_with_a_session_inserted_under_the_lock() {
        let running = AtomicBool::new(true);
        let map: Mutex<HashMap<String, ()>> = Mutex::new(HashMap::new());
        std::thread::scope(|scope| {
            let guard = map.lock().unwrap();
            let stopper = scope.spawn(|| stop_reaper_if_idle(&running, &map));
            // The reaper is waiting on the lock; the creator inserts meanwhile.
            std::thread::sleep(Duration::from_millis(20));
            let mut guard = guard;
            guard.insert("s".into(), ());
            drop(guard);
            assert!(!stopper.join().unwrap(), "a reaper with a session must keep running");
        });
        assert!(running.load(Ordering::SeqCst));
        map.lock().unwrap().clear();
        assert!(stop_reaper_if_idle(&running, &map));
        assert!(!running.load(Ordering::SeqCst));
    }
}
