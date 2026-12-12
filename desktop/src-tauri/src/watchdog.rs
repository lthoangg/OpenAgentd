//! Bundled-backend crash watcher. Notices a sidecar that exited on its own
//! (panic, OOM kill, crash) while the app runs, restarts it with the same
//! desktop token, and points the windows on the bundled backend at the new
//! port. Deliberate stops (quit, reload, "stop bundled backend") take the
//! sidecar out of `AppState` first, so the watcher never sees them; one
//! that comes while a restart is pending supersedes it (`lifecycle`), as
//! does a start someone else made. The watcher only observes and asks:
//! the attempt itself is `commands::start_bundled`.

use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter, Manager};

use crate::menu::update_tray_status;
use crate::window::frontend_init_script;
use crate::{AppState, BackendError, BackendReady};
use crate::commands::StartError;
use crate::lifecycle::AttemptCause;

const POLL_INTERVAL: Duration = Duration::from_secs(2);
/// Restarts counted against the budget within this sliding window.
const RESTART_WINDOW: Duration = Duration::from_secs(10 * 60);
/// Back-off before each automatic restart inside the window.
const RESTART_DELAYS: [Duration; 3] = [
    Duration::from_secs(1),
    Duration::from_secs(5),
    Duration::from_secs(15),
];

/// Automatic restarts left in the sliding window. A backend that keeps
/// dying stops being restarted and the user gets the recovery screen.
#[derive(Default)]
pub struct RestartBudget {
    recent: VecDeque<Instant>,
}

impl RestartBudget {
    /// Delay before the next automatic restart; `None` once the budget is spent.
    pub fn next_delay(&mut self, now: Instant) -> Option<Duration> {
        while self
            .recent
            .front()
            .is_some_and(|t| now.duration_since(*t) > RESTART_WINDOW)
        {
            self.recent.pop_front();
        }
        let delay = RESTART_DELAYS.get(self.recent.len()).copied()?;
        self.recent.push_back(now);
        Some(delay)
    }
}

/// Whether a failed restart means someone else decided (a stop, another
/// start), so the watcher leaves it to them, rather than a failure it
/// should retry while the budget lasts.
fn yields_to_owner(error: &StartError) -> bool {
    match error {
        StartError::Refused(_) | StartError::Superseded => true,
        StartError::Failed(_) => false,
    }
}

trait Watcher {
    async fn next_crash(&mut self) -> (std::process::ExitStatus, u64);
    async fn quitting_after(&self, delay: Duration) -> bool;
    async fn restart(&mut self, observed: u64) -> Result<(), StartError>;
    fn failed(&self, status: std::process::ExitStatus);
}

struct AppWatcher {
    app: AppHandle,
    tick: tokio::time::Interval,
}

impl Watcher for AppWatcher {
    async fn next_crash(&mut self) -> (std::process::ExitStatus, u64) {
        loop {
            self.tick.tick().await;
            if let Some((status, observed)) = take_exited_sidecar(&self.app).await {
                log::error!("bundled backend exited unexpectedly: {status}");
                update_tray_status(&self.app, "Status: Restarting…");
                return (status, observed);
            }
        }
    }

    async fn quitting_after(&self, delay: Duration) -> bool {
        tokio::time::sleep(delay).await;
        self.app.state::<AppState>().quitting.load(Ordering::SeqCst)
    }

    async fn restart(&mut self, observed: u64) -> Result<(), StartError> {
        let ready = crate::commands::start_bundled(&self.app, AttemptCause::Recovery { observed }).await?;
        log::info!("bundled backend restarted on port {}", ready.port);
        notify_bundled_windows(&self.app, ready);
        Ok(())
    }

    fn failed(&self, status: std::process::ExitStatus) {
        let state = self.app.state::<AppState>();
        state.backend_failed.store(true, Ordering::SeqCst);
        update_tray_status(&self.app, crate::menu::TRAY_STATUS_FAILED);
        let external = state.window_backend_base_urls.lock().unwrap().clone();
        self.app.emit_filter(
            "backend-error",
            BackendError {
                message: format!("The local backend stopped unexpectedly ({status})."),
            },
            |target| !target_label(target).is_some_and(|l| external.contains_key(l)),
        )
        .ok();
    }
}

pub async fn run(app: AppHandle) {
    watch(&mut AppWatcher { app, tick: tokio::time::interval(POLL_INTERVAL) }).await;
}

async fn watch(watcher: &mut impl Watcher) {
    let mut budget = RestartBudget::default();
    'watch: loop {
        let (status, observed) = watcher.next_crash().await;
        while let Some(delay) = budget.next_delay(Instant::now()) {
            if watcher.quitting_after(delay).await {
                // Update teardown also sets the quit guard. Abandon this
                // recovery, but keep watching if the install fails.
                continue 'watch;
            }
            match watcher.restart(observed).await {
                Ok(()) => continue 'watch,
                Err(e) if yields_to_owner(&e) => {
                    log::info!("bundled backend restart abandoned: {e}");
                    continue 'watch;
                }
                Err(e) => log::warn!("bundled backend restart failed: {e}"),
            }
        }
        watcher.failed(status);
    }
}

/// Take the sidecar out of `AppState` if it exited while nothing was
/// stopping or starting it, with the decision a restart must still be
/// current at. Whether a start is in flight is checked by the slot under
/// the same lock that takes the crash, so a Retry that just began keeps
/// ownership of what runs next.
async fn take_exited_sidecar(app: &AppHandle) -> Option<(std::process::ExitStatus, u64)> {
    let state = app.state::<AppState>();
    if state.quitting.load(Ordering::SeqCst) || state.force_reloading.load(Ordering::SeqCst) {
        return None;
    }
    let exited = state.sidecar.take_exited().await;
    exited
}

fn target_label(target: &tauri::EventTarget) -> Option<&str> {
    match target {
        tauri::EventTarget::WebviewWindow { label }
        | tauri::EventTarget::Window { label }
        | tauri::EventTarget::Webview { label }
        | tauri::EventTarget::AnyLabel { label } => Some(label.as_str()),
        _ => None,
    }
}

/// Windows connected to an external server keep their backend; only the
/// bundled ones move to the restarted sidecar (same rule as a manual restart).
pub(crate) fn notify_bundled_windows(app: &AppHandle, ready: BackendReady) {
    let external = app
        .state::<AppState>()
        .window_backend_base_urls
        .lock()
        .unwrap()
        .clone();
    let init_script = frontend_init_script(ready.token.as_deref(), &ready.base_url);
    for window in app.webview_windows().into_values() {
        // Overlays (tray popup, island) never hold the backend token.
        if !external.contains_key(window.label()) && !crate::window::is_overlay_window(window.label()) {
            if let Err(e) = window.eval(&init_script) {
                log::warn!(
                    "inject restarted backend config into {}: {e}",
                    window.label()
                );
            }
        }
    }
    app.emit_filter("backend-ready", ready, |target| {
        !target_label(target).is_some_and(|l| external.contains_key(l))
    })
    .ok();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn failed_update_during_backoff_does_not_disable_the_next_recovery() {
        #[derive(Default)]
        struct Update {
            crashes: u64,
            restarted: Vec<u64>,
        }

        impl Watcher for Update {
            async fn next_crash(&mut self) -> (std::process::ExitStatus, u64) {
                if self.crashes == 2 {
                    std::future::pending::<()>().await;
                }
                self.crashes += 1;
                (std::process::ExitStatus::default(), self.crashes)
            }

            async fn quitting_after(&self, _: Duration) -> bool {
                // Teardown interrupts the first recovery. Installation fails,
                // so the updater clears the guard and starts another child.
                self.crashes == 1
            }

            async fn restart(&mut self, observed: u64) -> Result<(), StartError> {
                self.restarted.push(observed);
                Ok(())
            }

            fn failed(&self, _: std::process::ExitStatus) {
                panic!("teardown must not report a crash");
            }
        }

        let mut update = Update::default();
        tokio::select! {
            biased;
            () = watch(&mut update) => panic!("update teardown stopped the watcher"),
            () = std::future::ready(()) => {}
        }
        assert_eq!(update.restarted, [2]);
    }

    #[test]
    fn restarts_back_off_then_stop() {
        let mut b = RestartBudget::default();
        let t0 = Instant::now();
        assert_eq!(b.next_delay(t0), Some(Duration::from_secs(1)));
        assert_eq!(b.next_delay(t0), Some(Duration::from_secs(5)));
        assert_eq!(b.next_delay(t0), Some(Duration::from_secs(15)));
        assert_eq!(
            b.next_delay(t0),
            None,
            "a backend that keeps dying is left for the user"
        );
    }

    #[test]
    fn the_budget_refills_after_the_window() {
        let mut b = RestartBudget::default();
        let t0 = Instant::now();
        for _ in 0..3 {
            b.next_delay(t0);
        }
        let later = t0 + RESTART_WINDOW + Duration::from_secs(1);
        assert_eq!(b.next_delay(later), Some(Duration::from_secs(1)));
    }

    #[test]
    fn a_restart_someone_else_decided_against_is_abandoned_not_retried() {
        use crate::lifecycle::Refused;
        assert!(yields_to_owner(&StartError::Refused(Refused::Superseded)), "a Stop came meanwhile");
        assert!(yields_to_owner(&StartError::Refused(Refused::AlreadyStarting)), "another start owns it");
        assert!(yields_to_owner(&StartError::Refused(Refused::AlreadyRunning)));
        assert!(yields_to_owner(&StartError::Superseded));
    }

    #[test]
    fn a_failed_restart_is_retried_within_the_budget() {
        let failed = StartError::Failed(crate::sidecar::StartFailure::Health(anyhow::anyhow!("down")));
        assert!(!yields_to_owner(&failed));
    }
}
