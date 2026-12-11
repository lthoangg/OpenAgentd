//! The lifecycle of an app update: one phase, one lock.
//!
//! ```text
//! Idle ─download_start→ Downloading ─downloaded→ Downloaded ─install_begin→ Installing
//!   ↑                       │                        │  ↑                       │   │
//!   └──────download_failed──┘                        │  └──────install_failed───┘   │
//!                  (also from Downloaded: download_start)             restart_dispatched
//!                                                                                   ↓
//!                                                                              Restarting
//! ```
//!
//! What used to be a flag for "an install is running" beside an optional
//! cached bundle is the phase itself: a bundle exists only in `Downloaded`
//! and `Installing`, a second download or install is refused by the table,
//! and `Restarting` is final (the app is on its way out; an install that
//! reached it is never retried in this process). The status string the UI
//! reads is derived from the phase ([`UpdatePhase::kind`]), never stored
//! beside it. Whole-app intent (`quitting`, force reload) is not an update
//! phase and stays in `AppState`.

use crate::CachedUpdateState;
use std::sync::Mutex;

#[derive(Clone, Debug)]
pub enum UpdatePhase {
    Idle,
    Downloading { version: String },
    /// The signed bundle is on disk and waiting for the user.
    Downloaded(CachedUpdateState),
    /// Checking, verifying, tearing the app down and installing.
    Installing(CachedUpdateState),
    /// Installed; the app is restarting (or could not and must be reopened by hand).
    Restarting,
}

#[derive(Clone, Debug)]
pub enum UpdateEvent {
    DownloadStart { version: String },
    Downloaded(CachedUpdateState),
    DownloadFailed,
    InstallBegin,
    InstallFailed,
    RestartDispatched,
}

impl UpdatePhase {
    pub fn kind(&self) -> &'static str {
        match self {
            UpdatePhase::Idle => "idle",
            UpdatePhase::Downloading { .. } => "downloading",
            UpdatePhase::Downloaded(_) => "downloaded",
            UpdatePhase::Installing(_) => "installing",
            UpdatePhase::Restarting => "restarting",
        }
    }

    /// The downloaded bundle, while there is one.
    pub fn bundle(&self) -> Option<&CachedUpdateState> {
        match self {
            UpdatePhase::Downloaded(c) | UpdatePhase::Installing(c) => Some(c),
            _ => None,
        }
    }
}

impl UpdateEvent {
    pub fn kind(&self) -> &'static str {
        match self {
            UpdateEvent::DownloadStart { .. } => "download_start",
            UpdateEvent::Downloaded(_) => "downloaded",
            UpdateEvent::DownloadFailed => "download_failed",
            UpdateEvent::InstallBegin => "install_begin",
            UpdateEvent::InstallFailed => "install_failed",
            UpdateEvent::RestartDispatched => "restart_dispatched",
        }
    }
}

pub fn step(phase: &UpdatePhase, event: &UpdateEvent) -> Option<UpdatePhase> {
    use UpdateEvent as E;
    use UpdatePhase as P;
    match (phase, event) {
        (P::Idle | P::Downloaded(_), E::DownloadStart { version }) => Some(P::Downloading { version: version.clone() }),
        (P::Downloading { .. }, E::Downloaded(cached)) => Some(P::Downloaded(cached.clone())),
        (P::Downloading { .. }, E::DownloadFailed) => Some(P::Idle),
        (P::Downloaded(cached), E::InstallBegin) => Some(P::Installing(cached.clone())),
        (P::Installing(cached), E::InstallFailed) => Some(P::Downloaded(cached.clone())),
        (P::Installing(_), E::RestartDispatched) => Some(P::Restarting),
        _ => None,
    }
}

/// Why an event was refused, in words for the person using the app.
pub fn refusal(phase: &UpdatePhase, event: &UpdateEvent) -> &'static str {
    match (phase, event) {
        (UpdatePhase::Installing(_) | UpdatePhase::Restarting, _) => "An update is being installed.",
        (UpdatePhase::Downloading { .. }, UpdateEvent::DownloadStart { .. }) => "The update is already downloading.",
        (_, UpdateEvent::InstallBegin) => "Update has not been downloaded yet.",
        _ => "That is not possible while the update is in this state.",
    }
}

/// The app's one update, behind one lock. Check and move happen together.
pub struct UpdateLifecycle(Mutex<UpdatePhase>);

impl Default for UpdateLifecycle {
    fn default() -> Self {
        Self(Mutex::new(UpdatePhase::Idle))
    }
}

impl UpdateLifecycle {
    /// Moves by `event`, or says why not.
    pub fn apply(&self, event: UpdateEvent) -> Result<UpdatePhase, &'static str> {
        let mut phase = self.0.lock().unwrap_or_else(|e| e.into_inner());
        match step(&phase, &event) {
            Some(next) => {
                log::info!("update phase {} → {} ({})", phase.kind(), next.kind(), event.kind());
                *phase = next.clone();
                Ok(next)
            }
            None => Err(refusal(&phase, &event)),
        }
    }

    /// Moves by `event` where it is allowed; where it is not, nothing
    /// happens, which is the ordinary answer for a late failure report.
    pub fn settle(&self, event: UpdateEvent) {
        let _ = self.apply(event);
    }

    pub fn phase(&self) -> UpdatePhase {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// The downloaded bundle, while there is one.
    pub fn bundle(&self) -> Option<CachedUpdateState> {
        self.phase().bundle().cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `(from, event, to)` by kind: every move there is.
    const TRANSITIONS: &[(&str, &str, &str)] = &[
        ("idle", "download_start", "downloading"),
        // Downloading again replaces the bundle that waited.
        ("downloaded", "download_start", "downloading"),
        ("downloading", "downloaded", "downloaded"),
        ("downloading", "download_failed", "idle"),
        ("downloaded", "install_begin", "installing"),
        // A failed install leaves the old version running and the bundle in place.
        ("installing", "install_failed", "downloaded"),
        ("installing", "restart_dispatched", "restarting"),
    ];

    fn bundle() -> CachedUpdateState {
        CachedUpdateState { version: "1.2.0".into(), bytes_path: "/tmp/x.update".into() }
    }

    fn phases() -> Vec<UpdatePhase> {
        vec![UpdatePhase::Idle, UpdatePhase::Downloading { version: "1.2.0".into() }, UpdatePhase::Downloaded(bundle()), UpdatePhase::Installing(bundle()), UpdatePhase::Restarting]
    }

    fn events() -> Vec<UpdateEvent> {
        vec![
            UpdateEvent::DownloadStart { version: "1.2.0".into() },
            UpdateEvent::Downloaded(bundle()),
            UpdateEvent::DownloadFailed,
            UpdateEvent::InstallBegin,
            UpdateEvent::InstallFailed,
            UpdateEvent::RestartDispatched,
        ]
    }

    /// `step` allows exactly the moves the table above lists, to the phase it names.
    #[test]
    fn transitions_follow_the_table() {
        for phase in phases() {
            for event in events() {
                let listed = TRANSITIONS.iter().find(|(from, ev, _)| *from == phase.kind() && *ev == event.kind());
                match (step(&phase, &event), listed) {
                    (Some(next), Some((_, _, to))) => assert_eq!(next.kind(), *to, "{} / {}", phase.kind(), event.kind()),
                    (None, None) => {}
                    (got, listed) => panic!("{} / {}: step {:?}, table {:?}", phase.kind(), event.kind(), got.map(|p| p.kind()), listed),
                }
            }
        }
        for (from, event, to) in TRANSITIONS {
            assert!(phases().iter().any(|p| p.kind() == *from) && events().iter().any(|e| e.kind() == *event) && phases().iter().any(|p| p.kind() == *to), "{from} {event} {to}");
        }
    }

    #[test]
    fn a_bundle_exists_only_while_downloaded_or_installing() {
        let with: Vec<&str> = phases().iter().filter(|p| p.bundle().is_some()).map(UpdatePhase::kind).collect();
        assert_eq!(with, ["downloaded", "installing"]);
    }

    #[test]
    fn a_second_install_is_refused_while_the_first_runs_and_a_failed_one_can_be_retried() {
        let life = UpdateLifecycle::default();
        life.apply(UpdateEvent::DownloadStart { version: "1.2.0".into() }).unwrap();
        life.apply(UpdateEvent::Downloaded(bundle())).unwrap();
        life.apply(UpdateEvent::InstallBegin).unwrap();
        assert_eq!(life.apply(UpdateEvent::InstallBegin).unwrap_err(), "An update is being installed.");
        life.apply(UpdateEvent::InstallFailed).unwrap();
        assert!(life.bundle().is_some(), "the bundle stays for another try");
        life.apply(UpdateEvent::InstallBegin).unwrap();
    }

    #[test]
    fn a_download_is_refused_while_another_runs_or_an_install_is_under_way() {
        let life = UpdateLifecycle::default();
        life.apply(UpdateEvent::DownloadStart { version: "1.2.0".into() }).unwrap();
        assert_eq!(life.apply(UpdateEvent::DownloadStart { version: "1.2.0".into() }).unwrap_err(), "The update is already downloading.");
        life.apply(UpdateEvent::Downloaded(bundle())).unwrap();
        life.apply(UpdateEvent::InstallBegin).unwrap();
        assert_eq!(life.apply(UpdateEvent::DownloadStart { version: "1.3.0".into() }).unwrap_err(), "An update is being installed.");
    }

    #[test]
    fn nothing_installs_before_a_download_finished() {
        let life = UpdateLifecycle::default();
        assert_eq!(life.apply(UpdateEvent::InstallBegin).unwrap_err(), "Update has not been downloaded yet.");
        life.apply(UpdateEvent::DownloadStart { version: "1.2.0".into() }).unwrap();
        assert_eq!(life.apply(UpdateEvent::InstallBegin).unwrap_err(), "Update has not been downloaded yet.");
    }

    #[test]
    fn restarting_is_final() {
        let life = UpdateLifecycle::default();
        life.apply(UpdateEvent::DownloadStart { version: "1.2.0".into() }).unwrap();
        life.apply(UpdateEvent::Downloaded(bundle())).unwrap();
        life.apply(UpdateEvent::InstallBegin).unwrap();
        life.apply(UpdateEvent::RestartDispatched).unwrap();
        for event in events() {
            assert!(life.apply(event).is_err());
        }
        assert_eq!(life.phase().kind(), "restarting");
    }
}
