//! When the shell looks for updates by itself.
//!
//! One loop for the whole app, however many windows are open. It finds,
//! downloads and announces; it never installs. A check that fails (the
//! laptop was opened before its network was up) is tried again within
//! minutes, not at the next regular time.

use std::time::Duration;

use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

use crate::menu::now_unix;
use crate::updater::{run_update_check, run_update_download};

/// Let the app start first.
const FIRST_CHECK_AFTER: Duration = Duration::from_secs(5);
const CHECK_EVERY: i64 = 6 * 60 * 60;
/// Waits after the first, second and every later failure in a row.
const RETRY_AFTER: [i64; 3] = [5 * 60, 15 * 60, 60 * 60];
/// How often the clock is read. A sleep of hours would not count the time
/// the computer is asleep.
const TICK: Duration = Duration::from_secs(30);

/// When the next check is due, in Unix seconds.
#[derive(Debug, Default)]
struct Schedule {
    failures: usize,
    due: i64,
}

impl Schedule {
    fn record(&mut self, now: i64, ok: bool) {
        self.failures = if ok { 0 } else { self.failures + 1 };
        let wait = match self.failures {
            0 => CHECK_EVERY,
            n => RETRY_AFTER[(n - 1).min(RETRY_AFTER.len() - 1)],
        };
        self.due = now + wait;
    }

    fn is_due(&self, now: i64) -> bool {
        // A clock set back must not put the next check off for longer.
        now >= self.due || self.due - now > CHECK_EVERY
    }
}

/// Check, and download what is found.
async fn look(app: &AppHandle) -> Result<(), String> {
    let status = run_update_check(app).await?;
    if status.status == "available" {
        run_update_download(app.clone()).await?;
    }
    Ok(())
}

pub async fn run(app: AppHandle) {
    // A development build has no feed: the published app must not replace it.
    if let Err(e) = app.updater() {
        log::info!("no automatic updates: {e}");
        return;
    }
    tokio::time::sleep(FIRST_CHECK_AFTER).await;
    let mut schedule = Schedule::default();
    loop {
        if schedule.is_due(now_unix()) {
            let found = look(&app).await;
            if let Err(e) = &found {
                log::warn!("automatic update failed, trying again soon: {e}");
            }
            schedule.record(now_unix(), found.is_ok());
        }
        tokio::time::sleep(TICK).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_check_is_tried_again_in_minutes_and_a_good_one_after_hours() {
        let mut s = Schedule::default();
        assert!(s.is_due(1_000), "the first check runs at once");
        let mut wait = |ok| {
            s.record(1_000, ok);
            s.due - 1_000
        };
        assert_eq!([wait(false), wait(false), wait(false), wait(false)], [300, 900, 3600, 3600]);
        assert_eq!(wait(true), 6 * 3600);
        assert_eq!(wait(false), 300, "the failures start again after a good check");
    }

    #[test]
    fn a_check_missed_while_asleep_is_due_on_waking_and_a_clock_set_back_does_not_stop_checks() {
        let mut s = Schedule::default();
        s.record(100_000, true);
        assert!(!s.is_due(100_000 + CHECK_EVERY - 1));
        assert!(s.is_due(100_000 + CHECK_EVERY * 3));
        assert!(s.is_due(50_000));
    }
}
