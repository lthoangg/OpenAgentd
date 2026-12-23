//! The one line that says a newer agentd is out, after `server start` and
//! `server status`. Looked up at most once a day and only for a person at a
//! terminal, so scripts, pipes and `agentd run` never see it or wait for it.
//! A lookup that fails says nothing and is not repeated that day.

use std::io::IsTerminal;
use std::path::Path;
use std::time::{Duration, SystemTime};

const EVERY: Duration = Duration::from_secs(24 * 60 * 60);

/// The longest a command waits for the lookup, once a day.
const LOOKUP_TIMEOUT: Duration = Duration::from_secs(1);

/// Print the notice when one is due. The desktop app announces its own
/// updates, so the program inside it stays quiet.
pub fn show() {
    if !std::io::stdout().is_terminal() || appv3_core::release::is_desktop_bundled(&appv3_core::release::current_exe()) {
        return;
    }
    let stamp = appv3_core::settings().state_dir.join("update-notice");
    let lookup = || crate::cmd::self_update::latest_version_within(LOOKUP_TIMEOUT);
    if let Some(latest) = due(&stamp, SystemTime::now(), appv3_core::VERSION, lookup) {
        crate::ui::next(&format!("agentd v{latest} is out:"), "agentd upgrade");
        println!();
    }
}

/// The newer version to announce. `stamp`'s modification time is the last
/// lookup; one that cannot be written means no lookup, not one per command.
fn due(stamp: &Path, now: SystemTime, current: &str, lookup: impl FnOnce() -> Option<String>) -> Option<String> {
    let last = std::fs::metadata(stamp).and_then(|m| m.modified()).ok();
    // A stamp from the future (the clock was set back) counts as old.
    if last.and_then(|t| now.duration_since(t).ok()).is_some_and(|age| age < EVERY) {
        return None;
    }
    std::fs::write(stamp, "").ok()?;
    lookup().filter(|latest| appv3_core::release::is_newer(latest, current))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn newer() -> Option<String> {
        Some("9.0.0".into())
    }

    #[test]
    fn a_newer_version_is_announced_once_a_day() {
        let dir = tempfile::tempdir().unwrap();
        let stamp = dir.path().join("update-notice");
        let now = SystemTime::now();
        assert_eq!(due(&stamp, now, "4.5.0", newer).as_deref(), Some("9.0.0"));
        let soon = now + Duration::from_secs(60 * 60);
        assert_eq!(due(&stamp, soon, "4.5.0", || panic!("looked up twice in a day")), None);
        let tomorrow = SystemTime::now() + EVERY + Duration::from_secs(1);
        assert_eq!(due(&stamp, tomorrow, "4.5.0", newer).as_deref(), Some("9.0.0"));
    }

    #[test]
    fn the_latest_version_and_a_failed_lookup_say_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let now = SystemTime::now();
        assert_eq!(due(&dir.path().join("a"), now, "9.0.0", newer), None);
        let stamp = dir.path().join("b");
        assert_eq!(due(&stamp, now, "4.5.0", || None), None);
        let soon = now + Duration::from_secs(60);
        assert_eq!(due(&stamp, soon, "4.5.0", || panic!("an offline machine waited twice")), None);
    }

    #[test]
    fn a_stamp_that_cannot_be_written_means_no_lookup() {
        let dir = tempfile::tempdir().unwrap();
        let stamp = dir.path().join("missing").join("update-notice");
        assert_eq!(due(&stamp, SystemTime::now(), "4.5.0", || panic!("would look up on every command")), None);
    }
}
