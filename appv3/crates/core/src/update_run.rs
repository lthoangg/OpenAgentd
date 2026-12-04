//! The last server-started update, as `upgrade-status.json` records it
//! (`appv3/AGENTS.md` → State machines). The server's update API and the
//! `agentd upgrade --from-server` helper write the file from two programs,
//! so both go through [`record`]: one typed [`UpdateRun`], one table of moves.
//!
//! The file's shape is what an older binary reads and writes too: the same
//! `state` (`running` | `finished`) and `by` (`desktop_app`, absent for the
//! helper) strings, and the same field names. A run with no file, or one that
//! is not a run, is [`UpdateRun::NoRun`].

use crate::machine::{IllegalTransition, Machine};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;

/// A helper that has not finished within this long is taken for dead.
pub const RUNNING_FOR_AT_MOST: chrono::TimeDelta = chrono::TimeDelta::minutes(15);
/// The longest outcome message kept from the desktop app.
pub const MESSAGE_MAX_CHARS: usize = 500;
/// What a desktop request the app never collected settles as.
pub const NOT_COLLECTED: &str = "Couldn't start the update: OpenAgentd on the computer didn't pick up the request. Check that the app is open there, then retry.";
/// What an app restart that installed nothing settles as.
pub const RESTARTED_WITHOUT_INSTALLING: &str = "The app on the computer restarted without installing the update.";

/// Who runs the update, when it is not the CLI helper (`by` in the file).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Actor {
    DesktopApp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Running,
    Finished,
}

/// The file's JSON, field for field. Every field an older writer may leave
/// out is optional, so an older file still reads.
#[derive(Serialize, Deserialize)]
struct Wire {
    state: Phase,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    by: Option<Actor>,
    #[serde(default)]
    from: String,
    #[serde(default)]
    to: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ok: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    finished_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UpdateRun {
    /// No update was started (no file), or the file is not a run.
    NoRun,
    Running {
        by: Option<Actor>,
        from: String,
        to: Option<String>,
        started_at: Option<String>,
    },
    Finished {
        by: Option<Actor>,
        ok: bool,
        from: String,
        to: Option<String>,
        message: Option<String>,
        started_at: Option<String>,
        finished_at: Option<String>,
    },
}

impl From<Wire> for UpdateRun {
    fn from(w: Wire) -> Self {
        match w.state {
            Phase::Running => UpdateRun::Running { by: w.by, from: w.from, to: w.to, started_at: w.started_at },
            Phase::Finished => {
                UpdateRun::Finished { by: w.by, ok: w.ok.unwrap_or(false), from: w.from, to: w.to, message: w.message, started_at: w.started_at, finished_at: w.finished_at }
            }
        }
    }
}

impl UpdateRun {
    /// Reads the file's text; anything that is not a run reads as [`UpdateRun::NoRun`].
    pub fn parse(text: &str) -> UpdateRun {
        serde_json::from_str::<Wire>(text).map(UpdateRun::from).unwrap_or(UpdateRun::NoRun)
    }

    fn wire(&self) -> Option<Wire> {
        Some(match self {
            UpdateRun::NoRun => return None,
            UpdateRun::Running { by, from, to, started_at } => {
                Wire { state: Phase::Running, by: *by, from: from.clone(), to: to.clone(), ok: None, message: None, started_at: started_at.clone(), finished_at: None }
            }
            UpdateRun::Finished { by, ok, from, to, message, started_at, finished_at } => Wire {
                state: Phase::Finished,
                by: *by,
                from: from.clone(),
                to: to.clone(),
                ok: Some(*ok),
                message: message.clone(),
                started_at: started_at.clone(),
                finished_at: finished_at.clone(),
            },
        })
    }

    /// The JSON the API reports as `last` (`null` for no run).
    pub fn to_json(&self) -> serde_json::Value {
        self.wire().and_then(|w| serde_json::to_value(w).ok()).unwrap_or(serde_json::Value::Null)
    }

    pub fn started_at(&self) -> Option<&str> {
        match self {
            UpdateRun::NoRun => None,
            UpdateRun::Running { started_at, .. } | UpdateRun::Finished { started_at, .. } => started_at.as_deref(),
        }
    }

    pub fn by(&self) -> Option<Actor> {
        match self {
            UpdateRun::NoRun => None,
            UpdateRun::Running { by, .. } | UpdateRun::Finished { by, .. } => *by,
        }
    }

    /// A helper (this server's or the one before it) is still working at `now`:
    /// the run is `running` and began within [`RUNNING_FOR_AT_MOST`].
    pub fn is_live(&self, now: chrono::DateTime<chrono::Utc>) -> bool {
        let UpdateRun::Running { started_at, .. } = self else { return false };
        let started = started_at.as_deref().and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok());
        started.is_some_and(|t| now.signed_duration_since(t) < RUNNING_FOR_AT_MOST)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunEvent {
    /// The server starts an update (the helper, or a request for the desktop
    /// app). Over a run that is still live it is refused.
    Begin { by: Option<Actor>, from: String, to: String, started_at: String, now: chrono::DateTime<chrono::Utc> },
    /// The helper's own outcome (or the server's, when the helper could not
    /// start). The run that is on record keeps its `started_at`, which the
    /// device that asked recognises it by.
    Outcome { ok: bool, from: String, to: Option<String>, message: String, at: String },
    /// The desktop app says how its update went.
    AppReported { ok: bool, message: String, at: String },
    /// The app did not collect the request in time.
    NotCollected { at: String },
    /// The app started this server: its update worked when this version is
    /// newer than the one it began on.
    AppRestarted { version: String, at: String },
}

pub struct RunMachine;

impl Machine for RunMachine {
    const NAME: &'static str = "server update run";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("no_run", "begin", "running"),
        ("finished", "begin", "running"),
        // A helper that never finished (the server died under it) is taken for dead.
        ("running", "begin", "running"),
        // The helper is the authority on its own run, whatever the file says.
        ("no_run", "outcome", "finished"),
        ("running", "outcome", "finished"),
        ("finished", "outcome", "finished"),
        ("running", "app_reported", "finished"),
        ("running", "not_collected", "finished"),
        ("running", "app_restarted", "finished"),
    ];
    type State = UpdateRun;
    type Event = RunEvent;

    fn state_kind(s: &UpdateRun) -> &'static str {
        match s {
            UpdateRun::NoRun => "no_run",
            UpdateRun::Running { .. } => "running",
            UpdateRun::Finished { .. } => "finished",
        }
    }

    fn event_kind(e: &RunEvent) -> &'static str {
        match e {
            RunEvent::Begin { .. } => "begin",
            RunEvent::Outcome { .. } => "outcome",
            RunEvent::AppReported { .. } => "app_reported",
            RunEvent::NotCollected { .. } => "not_collected",
            RunEvent::AppRestarted { .. } => "app_restarted",
        }
    }

    fn step(s: &UpdateRun, e: &RunEvent) -> Option<UpdateRun> {
        let finished = |by, ok, from, to, message, started_at, finished_at| UpdateRun::Finished { by, ok, from, to, message, started_at, finished_at: Some(finished_at) };
        match (s, e) {
            (UpdateRun::Running { .. }, RunEvent::Begin { now, .. }) if s.is_live(*now) => None,
            (_, RunEvent::Begin { by, from, to, started_at, .. }) => {
                Some(UpdateRun::Running { by: *by, from: from.clone(), to: Some(to.clone()), started_at: Some(started_at.clone()) })
            }
            (_, RunEvent::Outcome { ok, from, to, message, at }) => {
                let (by, started_at) = match s {
                    UpdateRun::NoRun => (None, Some(at.clone())),
                    _ => (s.by(), s.started_at().map(String::from).or_else(|| Some(at.clone()))),
                };
                Some(finished(by, *ok, from.clone(), to.clone(), Some(message.clone()), started_at, at.clone()))
            }
            (UpdateRun::Running { by: Some(Actor::DesktopApp), from, to, started_at }, RunEvent::AppReported { ok, message, at }) => {
                let message: String = message.chars().filter(|c| !c.is_control()).take(MESSAGE_MAX_CHARS).collect();
                Some(finished(Some(Actor::DesktopApp), *ok, from.clone(), to.clone(), Some(message), started_at.clone(), at.clone()))
            }
            (UpdateRun::Running { by: Some(Actor::DesktopApp), from, to, started_at }, RunEvent::NotCollected { at }) => {
                Some(finished(Some(Actor::DesktopApp), false, from.clone(), to.clone(), Some(NOT_COLLECTED.into()), started_at.clone(), at.clone()))
            }
            (UpdateRun::Running { by: Some(Actor::DesktopApp), from, to, started_at }, RunEvent::AppRestarted { version, at }) => {
                let ok = !from.is_empty() && crate::release::is_newer(version, from);
                let (to, message) = if ok { (Some(version.clone()), None) } else { (to.clone(), Some(RESTARTED_WITHOUT_INSTALLING.to_string())) };
                Some(finished(Some(Actor::DesktopApp), ok, from.clone(), to, message, started_at.clone(), at.clone()))
            }
            _ => None,
        }
    }
}

/// A move the table does not allow here: an ordinary answer, since the file
/// can have been moved on by the other program meanwhile.
pub type Refused = IllegalTransition;

/// One writer at a time within this process; the other program is the
/// helper, which writes once, after the server has handed the run over.
static WRITES: Mutex<()> = Mutex::new(());

/// The run on record.
pub fn read() -> UpdateRun {
    read_at(&crate::release::upgrade_status_path())
}

fn read_at(path: &std::path::Path) -> UpdateRun {
    std::fs::read_to_string(path).map(|text| UpdateRun::parse(&text)).unwrap_or(UpdateRun::NoRun)
}

/// Moves the run on record by `event` and writes it; the file is replaced
/// whole, so a reader (the older binary included) never sees half of it.
/// Refused, nothing is written.
pub fn record(event: RunEvent) -> Result<UpdateRun, Refused> {
    record_at(&crate::release::upgrade_status_path(), event)
}

fn record_at(path: &std::path::Path, event: RunEvent) -> Result<UpdateRun, Refused> {
    let _one_writer = WRITES.lock().unwrap_or_else(|p| p.into_inner());
    let current = read_at(path);
    let Some(next) = RunMachine::step(&current, &event) else {
        return Err(Refused { machine: RunMachine::NAME, from: RunMachine::state_kind(&current), event: RunMachine::event_kind(&event) });
    };
    write(path, &next);
    Ok(next)
}

fn write(path: &std::path::Path, run: &UpdateRun) {
    let Some(wire) = run.wire() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, serde_json::to_vec_pretty(&wire).unwrap_or_default()).is_ok() && std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::machine::check_table;
    use chrono::{TimeZone, Utc};
    use serde_json::json;

    const START: &str = "2026-01-01T00:00:00+00:00";
    const NOW: &str = "2026-01-01T00:05:00+00:00";

    fn now() -> chrono::DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 1, 1, 0, 5, 0).unwrap()
    }

    fn running(by: Option<Actor>, from: &str, started_at: &str) -> UpdateRun {
        UpdateRun::Running { by, from: from.into(), to: Some("3.2.0".into()), started_at: Some(started_at.into()) }
    }

    fn finished(by: Option<Actor>, ok: bool) -> UpdateRun {
        UpdateRun::Finished { by, ok, from: "3.1.0".into(), to: None, message: Some("m".into()), started_at: Some(START.into()), finished_at: Some(NOW.into()) }
    }

    fn begin(by: Option<Actor>) -> RunEvent {
        RunEvent::Begin { by, from: "3.1.0".into(), to: "3.2.0".into(), started_at: NOW.into(), now: now() }
    }

    fn outcome() -> RunEvent {
        RunEvent::Outcome { ok: true, from: "3.1.0".into(), to: Some("3.2.0".into()), message: "Updated.".into(), at: NOW.into() }
    }

    #[test]
    fn step_allows_exactly_the_table() {
        // The running sample began 20 minutes before `now`: dead, so a new run may take over.
        let stale = running(Some(Actor::DesktopApp), "3.1.0", "2025-12-31T23:40:00+00:00");
        check_table::<RunMachine>(
            &[UpdateRun::NoRun, stale, finished(None, true)],
            &[
                begin(None),
                outcome(),
                RunEvent::AppReported { ok: false, message: "m".into(), at: NOW.into() },
                RunEvent::NotCollected { at: NOW.into() },
                RunEvent::AppRestarted { version: "3.2.0".into(), at: NOW.into() },
            ],
        );
    }

    #[test]
    fn a_second_update_cannot_begin_over_a_live_run() {
        let live = running(None, "3.1.0", START);
        assert!(live.is_live(now()));
        assert_eq!(RunMachine::step(&live, &begin(None)), None);
        let dead = running(None, "3.1.0", "2025-12-31T23:40:00+00:00");
        assert!(RunMachine::step(&dead, &begin(None)).is_some());
        // A start time nobody can read is not a live helper either.
        assert!(!running(None, "3.1.0", "garbage").is_live(now()));
    }

    #[test]
    fn only_the_desktop_apps_run_settles_by_the_apps_word() {
        let cli = running(None, "3.1.0", START);
        for e in [
            RunEvent::AppReported { ok: true, message: String::new(), at: NOW.into() },
            RunEvent::NotCollected { at: NOW.into() },
            RunEvent::AppRestarted { version: "3.2.0".into(), at: NOW.into() },
        ] {
            assert_eq!(RunMachine::step(&cli, &e), None, "the CLI helper writes its own outcome: {e:?}");
            assert_eq!(RunMachine::step(&finished(Some(Actor::DesktopApp), true), &e), None, "a finished run stays finished: {e:?}");
        }
    }

    #[test]
    fn an_app_restart_settles_the_update_it_was_running() {
        let run = |from: &str| running(Some(Actor::DesktopApp), from, START);
        let restarted = |version: &str| RunEvent::AppRestarted { version: version.into(), at: NOW.into() };
        let json = |s: &UpdateRun, e: &RunEvent| RunMachine::step(s, e).unwrap().to_json();

        let done = json(&run("3.1.0"), &restarted("3.2.0"));
        assert_eq!((done["state"].as_str(), done["ok"].as_bool(), done["to"].as_str()), (Some("finished"), Some(true), Some("3.2.0")));
        assert_eq!(done["started_at"], START, "the device that asked recognises its run");
        let done = json(&run("3.1.0"), &restarted("3.3.0"));
        assert_eq!((done["ok"].as_bool(), done["to"].as_str()), (Some(true), Some("3.3.0")), "the feed moved on meanwhile");
        let done = json(&run("3.2.0"), &restarted("3.2.0"));
        assert_eq!(done["ok"], false, "same version: nothing was installed");
        assert!(done["message"].as_str().unwrap().contains("without installing"));
    }

    #[test]
    fn a_request_the_app_never_collects_settles_as_not_started() {
        let done = RunMachine::step(&running(Some(Actor::DesktopApp), "3.1.0", START), &RunEvent::NotCollected { at: NOW.into() }).unwrap().to_json();
        assert_eq!((done["state"].as_str(), done["ok"].as_bool()), (Some("finished"), Some(false)));
        assert!(done["message"].as_str().unwrap().starts_with("Couldn't start the update"));
        assert_eq!(done["started_at"], START);
    }

    #[test]
    fn the_apps_report_keeps_the_run_and_cleans_the_message() {
        let long = format!("a\u{7}b{}", "x".repeat(600));
        let done = RunMachine::step(&running(Some(Actor::DesktopApp), "3.1.0", START), &RunEvent::AppReported { ok: false, message: long, at: NOW.into() }).unwrap().to_json();
        assert_eq!(done["by"], "desktop_app");
        assert_eq!(done["message"].as_str().unwrap().chars().count(), MESSAGE_MAX_CHARS);
        assert!(done["message"].as_str().unwrap().starts_with("ab"));
        assert_eq!((done["to"].as_str(), done["started_at"].as_str()), (Some("3.2.0"), Some(START)));
    }

    #[test]
    fn the_helpers_outcome_keeps_the_start_the_server_recorded() {
        let done = RunMachine::step(&running(None, "3.1.0", START), &outcome()).unwrap().to_json();
        assert_eq!(done, json!({"state": "finished", "ok": true, "from": "3.1.0", "to": "3.2.0", "message": "Updated.", "started_at": START, "finished_at": NOW}));
        let lost = RunMachine::step(&UpdateRun::NoRun, &outcome()).unwrap().to_json();
        assert_eq!(lost["started_at"], NOW, "no run on record: it began when it ended");
    }

    /// The status file is read by an older binary, and an older file by this
    /// one: the strings on disk are the ones that always were.
    #[test]
    fn the_file_keeps_its_field_names_and_values() {
        let helper_running = json!({"state": "running", "from": "3.1.0", "to": "3.2.0", "started_at": START});
        let app_running = json!({"state": "running", "by": "desktop_app", "from": "3.1.0", "to": "3.2.0", "started_at": START});
        let helper_failed = json!({"state": "finished", "ok": false, "from": "3.1.0", "to": null, "message": "boom", "started_at": START, "finished_at": NOW});
        for file in [helper_running, app_running, helper_failed] {
            assert_eq!(UpdateRun::parse(&file.to_string()).to_json(), file);
        }
        let begun = RunMachine::step(&UpdateRun::NoRun, &begin(Some(Actor::DesktopApp))).unwrap().to_json();
        assert_eq!(begun, json!({"state": "running", "by": "desktop_app", "from": "3.1.0", "to": "3.2.0", "started_at": NOW}));
        let begun = RunMachine::step(&UpdateRun::NoRun, &begin(None)).unwrap().to_json();
        assert!(begun.get("by").is_none(), "the helper's run has no `by`");
    }

    #[test]
    fn what_is_not_a_run_reads_as_no_run() {
        for text in ["", "null", "[]", r#"{"state": "paused"}"#, r#"{"state": "running", "by": "someone"}"#, "{"] {
            assert_eq!(UpdateRun::parse(text), UpdateRun::NoRun, "{text:?}");
        }
        assert_eq!(UpdateRun::NoRun.to_json(), serde_json::Value::Null);
    }

    /// The server's two request threads click Update together: one file, one
    /// run begun, the other refused (the API answers 409).
    #[test]
    fn two_updates_beginning_at_once_start_one_run() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state").join("upgrade-status.json");
        let wins = std::sync::atomic::AtomicUsize::new(0);
        std::thread::scope(|s| {
            for _ in 0..8 {
                s.spawn(|| {
                    if record_at(&path, begin(None)).is_ok() {
                        wins.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    }
                });
            }
        });
        assert_eq!(wins.into_inner(), 1);
        assert_eq!(read_at(&path).to_json()["state"], "running");
    }

    /// The helper's outcome lands on the run the server recorded, through the file.
    #[test]
    fn the_server_and_the_helper_share_one_run_through_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("upgrade-status.json");
        record_at(&path, begin(None)).unwrap();
        let done = record_at(&path, outcome()).unwrap();
        assert_eq!(read_at(&path), done);
        assert_eq!(done.started_at(), Some(NOW));
        assert!(!path.with_extension("json.tmp").exists());
        let err = record_at(&path, RunEvent::NotCollected { at: NOW.into() }).unwrap_err();
        assert_eq!((err.from, err.event), ("finished", "not_collected"));
        assert_eq!(read_at(&path), done, "a refused move writes nothing");
    }
}
