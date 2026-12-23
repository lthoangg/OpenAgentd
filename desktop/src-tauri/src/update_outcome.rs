//! What became of the last update, for the version that starts next.
//!
//! An install ends this process, so only the next start can say how it went:
//! the new version says it was updated, and the old one that its update was
//! not installed (someone answered No to Windows' permission prompt, which
//! comes after the app has closed). `update.json` beside the app's other
//! state holds the version that ran last and the one being installed.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const CURRENT: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Default, PartialEq, Serialize, Deserialize)]
struct Record {
    /// The version that ran last.
    ran: String,
    /// The version an install was started for and has not settled.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    installing: Option<String>,
}

#[derive(Debug, Default, PartialEq)]
struct Outcome {
    /// This start is the first on a newer version.
    updated: bool,
    /// The version whose install did not happen.
    missed: Option<String>,
}

static OUTCOME: Mutex<Outcome> = Mutex::new(Outcome { updated: false, missed: None });

fn parse(version: &str) -> Option<(u64, u64, u64)> {
    let mut parts = version.split(['-', '+']).next()?.split('.').map(|p| p.parse().ok());
    Some((parts.next()??, parts.next()??, parts.next()??))
}

fn outcome(record: Option<Record>, current: &str) -> Outcome {
    // No record: the first start ever, or of the first version that keeps one.
    let Some(record) = record else { return Outcome::default() };
    let newer = |a: &str, b: &str| matches!((parse(a), parse(b)), (Some(a), Some(b)) if a > b);
    Outcome {
        updated: newer(current, &record.ran),
        missed: record.installing.filter(|version| newer(version, current)),
    }
}

fn read(path: &Path) -> Option<Record> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

/// A record that cannot be written costs a notice, never the update.
fn write(path: &Path, record: &Record) {
    let written = path
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        .and_then(|()| serde_json::to_vec(record).map_err(Into::into))
        .and_then(|json| std::fs::write(path, json));
    if let Err(e) = written {
        log::warn!("update record not written: {e}");
    }
}

fn path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_config_dir().ok()?.join("update.json"))
}

/// Read what the last run left, once, as the app starts.
pub fn settle(app: &AppHandle) {
    let Some(path) = path(app) else { return };
    let found = outcome(read(&path), CURRENT);
    if found != Outcome::default() {
        log::info!("last update: updated={} missed={:?}", found.updated, found.missed);
    }
    *OUTCOME.lock().unwrap_or_else(|e| e.into_inner()) = found;
    write(&path, &Record { ran: CURRENT.into(), installing: None });
}

/// An install of `version` starts (`None`: it failed and this version goes
/// on, which the user was told).
pub fn installing(app: &AppHandle, version: Option<&str>) {
    if let Some(path) = path(app) {
        write(&path, &Record { ran: CURRENT.into(), installing: version.map(Into::into) });
    }
}

/// Whether the last try to install `version` did not happen.
pub fn missed(version: &str) -> bool {
    OUTCOME.lock().unwrap_or_else(|e| e.into_inner()).missed.as_deref() == Some(version)
}

/// The version this app was just updated to: told once, to the first window
/// that asks.
#[tauri::command]
pub fn updater_updated() -> Option<String> {
    let mut outcome = OUTCOME.lock().unwrap_or_else(|e| e.into_inner());
    std::mem::take(&mut outcome.updated).then(|| CURRENT.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(ran: &str, installing: Option<&str>) -> Option<Record> {
        Some(Record { ran: ran.into(), installing: installing.map(Into::into) })
    }

    #[test]
    fn the_next_start_knows_whether_the_update_happened() {
        let updated = Outcome { updated: true, missed: None };
        let missed = Outcome { updated: false, missed: Some("4.10.0".into()) };
        assert_eq!(outcome(None, "4.10.0"), Outcome::default(), "a first install is no update");
        assert_eq!(outcome(record("4.10.0", None), "4.10.0"), Outcome::default());
        assert_eq!(outcome(record("4.9.0", Some("4.10.0")), "4.10.0"), updated);
        assert_eq!(outcome(record("4.9.0", None), "4.10.0"), updated, "installed by hand or by Homebrew");
        assert_eq!(outcome(record("4.9.0", Some("4.10.0")), "4.9.0"), missed);
        assert_eq!(outcome(record("4.10.0", None), "4.9.0"), Outcome::default(), "going back is no update");
    }

    #[test]
    fn a_record_survives_a_restart_and_a_broken_one_reads_as_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new-folder/update.json");
        assert_eq!(read(&path), None);
        let kept = Record { ran: "4.9.0".into(), installing: Some("4.10.0".into()) };
        write(&path, &kept);
        assert_eq!(read(&path), Some(kept));
        std::fs::write(&path, "{").unwrap();
        assert_eq!(read(&path), None);
    }
}
