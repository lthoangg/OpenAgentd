//! Installing a downloaded update: the order of the steps, and the app's own.
//!
//! See [`install_verified`] for what may fail before anything is stopped, and
//! [`InstallSteps::REPLACES_RUNNING_APP`] for why Linux stops the app last.

#[cfg(any(target_os = "linux", all(test, unix)))]
use std::path::Path;
use std::path::PathBuf;
use std::sync::atomic::Ordering;

use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

use crate::menu::update_tray_status;
use crate::{persist_active_window_state, shutdown_sidecar_now, AppState, CachedUpdateState};

/// Install `cached` over this app. See [`install_verified`].
pub async fn run(app: &AppHandle, cached: Option<CachedUpdateState>) -> Result<bool, String> {
    install_verified(&mut AppInstall { app: app.clone() }, cached).await
}

/// Pure precondition check extracted from `run_update_install` so it can be
/// unit-tested without a live AppHandle or network.
///
/// Returns `Ok(())` when the cached state is consistent with `server_version`
/// and the bytes file exists, or `Err(message)` for every failure case that
/// would abort the install before touching the filesystem.
pub fn validate_install_preconditions(
    cached: Option<&CachedUpdateState>,
    server_version: Option<&str>,
) -> Result<(), String> {
    let cached = cached.ok_or_else(|| "Update has not been downloaded yet.".to_string())?;

    if !cached.bytes_path.is_file() {
        return Err("Downloaded update file is missing. Download the update again.".into());
    }

    let server_version =
        server_version.ok_or_else(|| "The downloaded update is no longer listed as available. Try downloading again.".to_string())?;

    if cached.version != server_version {
        return Err(format!(
            "Downloaded version {} no longer matches the available version {}. Download the update again.",
            cached.version, server_version
        ));
    }

    Ok(())
}

/// The effects of one install, in the order [`install_verified`] runs them.
/// The app's are `AppInstall`; tests record them.
pub(crate) trait InstallSteps {
    type Update;
    /// The installer replaces a running app safely, so it runs before the
    /// teardown: while someone is asked for a password, or answers No, the
    /// app and its server go on.
    const REPLACES_RUNNING_APP: bool;
    fn version(update: &Self::Update) -> &str;
    /// The live listing (`None`: nothing available any more).
    async fn check(&mut self) -> Result<Option<Self::Update>, String>;
    async fn read(&mut self, path: PathBuf) -> Result<Vec<u8>, String>;
    fn verify(&mut self, update: &Self::Update, bytes: &[u8]) -> Result<(), String>;
    /// Claim the app teardown and stop the backend. `None`: a Quit already
    /// owns the teardown — stop before the server or the bundle is touched.
    /// `Some`: whether a bundled backend was running, starting or awaiting
    /// crash recovery.
    async fn teardown(&mut self) -> Option<bool>;
    async fn install(&mut self, update: Self::Update, bytes: Vec<u8>) -> Result<(), String>;
    /// Undo `teardown` after a failed install: the old version still runs.
    async fn recover(&mut self, had_sidecar: bool);
}

/// Check, read and verify the downloaded bytes while the app and backend
/// keep running; only then tear down and install those same bytes. A
/// failure before teardown changes nothing; one after it is recovered.
/// `Ok(false)`: the teardown was refused because a Quit already owns the
/// app — nothing was stopped or installed, and the bytes stay cached.
pub(crate) async fn install_verified<S: InstallSteps>(
    steps: &mut S,
    cached: Option<CachedUpdateState>,
) -> Result<bool, String> {
    // Re-check to obtain a live `Update` object whose `install()` carries
    // the correct `extract_path` for this platform, and to catch a manifest
    // that moved on since the download.
    let update = steps.check().await?;
    validate_install_preconditions(cached.as_ref(), update.as_ref().map(S::version))?;
    let (Some(update), Some(cached)) = (update, cached) else {
        unreachable!("validate_install_preconditions requires both");
    };
    log::info!(
        "updater install preconditions ok version={} path={}",
        cached.version,
        cached.bytes_path.display()
    );
    let bytes = steps.read(cached.bytes_path).await?;
    // `install()` checks the bytes against the published signature
    // (tauri-plugin-updater >= 2.14.0), so they go in exactly as downloaded.
    // Check them now, while the backend still runs, so a bad download fails
    // without taking the app down.
    steps.verify(&update, &bytes).map_err(|e| {
        format!("The downloaded update failed verification ({e}). Download it again.")
    })?;
    if S::REPLACES_RUNNING_APP {
        log::info!("updater install applying version={}", S::version(&update));
        steps.install(update, bytes).await?;
        return Ok(steps.teardown().await.is_some());
    }
    // A refused teardown: the Quit owns the app. Stop before the server or
    // the bundle is touched, run no recovery, and leave the bytes cached.
    let Some(had_sidecar) = steps.teardown().await else {
        log::info!("updater install stopped: the app is quitting");
        return Ok(false);
    };
    log::info!("updater install applying version={}", S::version(&update));
    if let Err(error) = steps.install(update, bytes).await {
        steps.recover(had_sidecar).await;
        return Err(error);
    }
    Ok(true)
}

/// The app's install effects for [`install_verified`].
struct AppInstall {
    app: AppHandle,
}

impl InstallSteps for AppInstall {
    type Update = tauri_plugin_updater::Update;
    const REPLACES_RUNNING_APP: bool = cfg!(target_os = "linux");

    fn version(update: &Self::Update) -> &str {
        update.version.as_str()
    }

    async fn check(&mut self) -> Result<Option<Self::Update>, String> {
        self.app
            .updater()
            .map_err(|e| format!("Updater unavailable: {e}"))?
            .check()
            .await
            .map_err(|e| format!("Couldn't check for updates: {e}"))
    }

    async fn read(&mut self, path: PathBuf) -> Result<Vec<u8>, String> {
        tauri::async_runtime::spawn_blocking(move || std::fs::read(path))
            .await
            .map_err(|e| format!("Read cached update: {e}"))?
            .map_err(|e| format!("Read cached update: {e}"))
    }

    fn verify(&mut self, update: &Self::Update, bytes: &[u8]) -> Result<(), String> {
        update.verify(bytes).map_err(|e| e.to_string())
    }

    async fn teardown(&mut self) -> Option<bool> {
        let state: tauri::State<'_, AppState> = self.app.state();
        // The first teardown claim owns it: a Quit pressed while this install
        // was checking or verifying owns the app's exit. Stop here — no
        // window-state write, no server stop, no bundle touch — and leave
        // `quitting` to the Quit; the downloaded bytes stay cached.
        if !crate::claim_teardown(&state.quitting) {
            log::info!("updater teardown refused: the app is quitting");
            return None;
        }
        // The claim set the quit guard before the relaunch sequence, so the
        // window `CloseRequested` handler stops calling `prevent_close()`.
        // If it did not, the bundle swap could leave a hidden window alive
        // and trap the exit half-way, which is one way the relaunch silently
        // fails.
        persist_active_window_state(&self.app);
        // Shut the backend sidecar down *before* the bundle swap so the child
        // receives SIGTERM while we still own a clean process tree. Doing it
        // after `install()` races the relaunch.
        let had_sidecar = shutdown_sidecar_now(&self.app).await;
        update_tray_status(&self.app, "Status: Installing update…");
        Some(had_sidecar)
    }

    async fn install(&mut self, update: Self::Update, bytes: Vec<u8>) -> Result<(), String> {
        // On macOS and Linux `install()` swaps the bundle and returns; on
        // Windows it launches the installer and exits. So restart exactly
        // once, after it returns: a second restart re-opened the old version
        // on top of the new one. Off-load to `spawn_blocking` so the runtime
        // stays responsive during decompression.
        crate::update_outcome::installing(&self.app, Some(&update.version));
        let installed = tokio::task::spawn_blocking(move || apply(&update, bytes))
            .await
            .map_err(|e| format!("Install task panicked: {e}"))
            .and_then(|result| result);
        if installed.is_err() {
            // The user is told now; the next start has nothing to add.
            crate::update_outcome::installing(&self.app, None);
        }
        installed
    }

    async fn recover(&mut self, had_sidecar: bool) {
        recover_from_failed_install(&self.app, had_sidecar).await;
    }
}

#[cfg(not(target_os = "linux"))]
fn apply(update: &tauri_plugin_updater::Update, bytes: Vec<u8>) -> Result<(), String> {
    update.install(bytes).map_err(|e| format!("Failed to install update: {e}"))
}

/// The plugin asks for the password up to three times (pkexec, a dialog of
/// its own, `sudo`), so answering No asks again. This asks once. The bytes
/// were verified by [`install_verified`].
#[cfg(target_os = "linux")]
fn apply(_: &tauri_plugin_updater::Update, bytes: Vec<u8>) -> Result<(), String> {
    install_deb(Path::new("pkexec"), &bytes)
}

/// Install a verified `.deb` through apt, which also brings in a package the
/// new version depends on. `pkexec` shows the system's password prompt.
#[cfg(any(target_os = "linux", all(test, unix)))]
fn install_deb(pkexec: &Path, bytes: &[u8]) -> Result<(), String> {
    let dir = std::env::temp_dir().join(format!("openagentd-update-{}", std::process::id()));
    let package = dir.join("openagentd.deb");
    let run = || {
        let _ = std::fs::remove_dir_all(&dir);
        // Only this user may put a file where apt reads the package.
        std::os::unix::fs::DirBuilderExt::mode(&mut std::fs::DirBuilder::new(), 0o700).create(&dir)?;
        std::fs::write(&package, bytes)?;
        std::process::Command::new(pkexec).args(["/usr/bin/apt-get", "install", "-y"]).arg(&package).stdin(std::process::Stdio::null()).output()
    };
    let result = run();
    let _ = std::fs::remove_dir_all(&dir);
    match result {
        Ok(out) if out.status.success() => Ok(()),
        // pkexec: 126 when the prompt was dismissed, 127 when not authorized.
        Ok(out) if matches!(out.status.code(), Some(126 | 127)) => Err("The update was not installed: the password was not given.".into()),
        Ok(out) => {
            let said = String::from_utf8_lossy(&out.stderr).into_owned();
            log::error!("apt could not install the update ({}): {said}", out.status);
            let last = said.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("no message");
            Err(format!("apt could not install the update: {last}"))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            Err("The system's password prompt (pkexec) is not installed. Run the install command again to update.".into())
        }
        Err(e) => Err(format!("Failed to install update: {e}")),
    }
}

/// Undo the teardown after `install()` failed: the old version is still in
/// place, so keep running it. Before this, the app stayed up with its
/// backend stopped and the quit guard set until the user reloaded it.
async fn recover_from_failed_install(app: &AppHandle, had_sidecar: bool) {
    let state: tauri::State<'_, AppState> = app.state();
    state.quitting.store(false, Ordering::SeqCst);
    update_tray_status(app, "Status: Running");
    if !had_sidecar {
        return;
    }
    match crate::commands::start_bundled_sidecar(app).await {
        Ok(ready) => {
            log::info!("bundled backend restarted after a failed update on port {}", ready.port);
            crate::watchdog::notify_bundled_windows(app, ready);
        }
        Err(e) => {
            log::error!("bundled backend restart after a failed update failed: {e}");
            update_tray_status(app, crate::menu::TRAY_STATUS_FAILED);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Records the effects of an install, in order.
    #[derive(Default)]
    struct Recorder {
        events: Vec<String>,
        listed: Option<&'static str>,
        bytes_on_disk: Vec<u8>,
        verify_ok: bool,
        install_ok: bool,
        had_sidecar: bool,
        /// The quit already owns the teardown: `teardown` refuses.
        refuse_teardown: bool,
        installed: Option<Vec<u8>>,
    }

    /// [`Recorder`], where the installer replaces the running app (Linux).
    #[derive(Default)]
    struct Live(Recorder);

    impl InstallSteps for Live {
        type Update = &'static str;
        const REPLACES_RUNNING_APP: bool = true;
        fn version(update: &Self::Update) -> &str {
            update
        }
        async fn check(&mut self) -> Result<Option<&'static str>, String> {
            self.0.check().await
        }
        async fn read(&mut self, path: PathBuf) -> Result<Vec<u8>, String> {
            self.0.read(path).await
        }
        fn verify(&mut self, update: &&'static str, bytes: &[u8]) -> Result<(), String> {
            self.0.verify(update, bytes)
        }
        async fn teardown(&mut self) -> Option<bool> {
            self.0.teardown().await
        }
        async fn install(&mut self, update: &'static str, bytes: Vec<u8>) -> Result<(), String> {
            self.0.install(update, bytes).await
        }
        async fn recover(&mut self, had_sidecar: bool) {
            self.0.recover(had_sidecar).await;
        }
    }

    #[tokio::test]
    async fn where_a_password_is_asked_the_app_runs_until_it_was_given() {
        let dir = tempfile::tempdir().unwrap();
        let mut steps = Live(recorder("1.2.0"));
        assert_eq!(install_verified(&mut steps, Some(cached(&dir, "1.2.0"))).await, Ok(true));
        assert_eq!(steps.0.events, ["check", "read", "verify", "install", "teardown"]);

        let mut steps = Live(Recorder { install_ok: false, ..recorder("1.2.0") });
        install_verified(&mut steps, Some(cached(&dir, "1.2.0"))).await.unwrap_err();
        assert_eq!(steps.0.events, ["check", "read", "verify", "install"], "answered No: nothing was stopped");
    }

    #[cfg(unix)]
    #[test]
    fn a_deb_is_handed_to_apt_once_and_a_refusal_says_so() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let pkexec = dir.path().join("pkexec");
        let log = dir.path().join("calls");
        let answer = |script: &str| {
            std::fs::write(&pkexec, format!("#!/bin/sh\necho \"$1 $2 $3 $(cat \"$4\")\" >> '{}'\n{script}\n", log.display())).unwrap();
            std::fs::set_permissions(&pkexec, std::fs::Permissions::from_mode(0o755)).unwrap();
            install_deb(&pkexec, b"deb bytes")
        };
        assert_eq!(answer("exit 0"), Ok(()));
        assert!(answer("exit 126").unwrap_err().contains("password was not given"));
        assert!(answer("echo 'E: Could not get lock' >&2; exit 100").unwrap_err().ends_with("E: Could not get lock"));
        assert_eq!(std::fs::read_to_string(&log).unwrap(), "/usr/bin/apt-get install -y deb bytes\n".repeat(3), "asked once each time");
        assert!(install_deb(&dir.path().join("none"), b"x").unwrap_err().contains("pkexec"));
    }

    impl InstallSteps for Recorder {
        type Update = &'static str;
        const REPLACES_RUNNING_APP: bool = false;
        fn version(update: &Self::Update) -> &str {
            update
        }
        async fn check(&mut self) -> Result<Option<&'static str>, String> {
            self.events.push("check".into());
            Ok(self.listed)
        }
        async fn read(&mut self, _path: PathBuf) -> Result<Vec<u8>, String> {
            self.events.push("read".into());
            Ok(self.bytes_on_disk.clone())
        }
        fn verify(&mut self, _update: &&'static str, _bytes: &[u8]) -> Result<(), String> {
            self.events.push("verify".into());
            if self.verify_ok { Ok(()) } else { Err("bad signature".into()) }
        }
        async fn teardown(&mut self) -> Option<bool> {
            self.events.push("teardown".into());
            if self.refuse_teardown {
                None
            } else {
                Some(self.had_sidecar)
            }
        }
        async fn install(&mut self, _update: &'static str, bytes: Vec<u8>) -> Result<(), String> {
            self.events.push("install".into());
            self.installed = Some(bytes);
            if self.install_ok { Ok(()) } else { Err("Failed to install update: disk full".into()) }
        }
        async fn recover(&mut self, had_sidecar: bool) {
            self.events.push(format!("recover had_sidecar={had_sidecar}"));
        }
    }

    fn cached(dir: &tempfile::TempDir, version: &str) -> CachedUpdateState {
        let bytes_path = dir.path().join(format!("openagentd-{version}.update"));
        std::fs::write(&bytes_path, b"bundle").expect("write bundle");
        CachedUpdateState { version: version.into(), bytes_path }
    }

    fn recorder(listed: &'static str) -> Recorder {
        Recorder {
            listed: Some(listed),
            bytes_on_disk: b"signed bundle bytes".to_vec(),
            verify_ok: true,
            install_ok: true,
            had_sidecar: true,
            ..Default::default()
        }
    }

    #[tokio::test]
    async fn the_bytes_are_verified_before_the_app_is_torn_down_and_installed_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let mut steps = recorder("1.2.0");

        install_verified(&mut steps, Some(cached(&dir, "1.2.0"))).await.expect("install");

        assert_eq!(steps.events, ["check", "read", "verify", "teardown", "install"]);
        assert_eq!(steps.installed.as_deref(), Some(&b"signed bundle bytes"[..]));
    }

    #[tokio::test]
    async fn bytes_that_fail_verification_leave_the_app_and_backend_running() {
        let dir = tempfile::tempdir().unwrap();
        let mut steps = Recorder { verify_ok: false, ..recorder("1.2.0") };

        let err = install_verified(&mut steps, Some(cached(&dir, "1.2.0"))).await.unwrap_err();

        assert!(err.contains("failed verification"), "{err}");
        assert_eq!(steps.events, ["check", "read", "verify"], "no teardown, no install");
    }

    #[tokio::test]
    async fn a_listing_that_moved_on_stops_before_reading_the_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let mut steps = recorder("1.3.0");

        let err = install_verified(&mut steps, Some(cached(&dir, "1.2.0"))).await.unwrap_err();

        assert!(err.contains("no longer matches"), "{err}");
        assert_eq!(steps.events, ["check"]);
    }

    #[tokio::test]
    async fn a_refused_teardown_stops_before_the_server_and_the_bundle_are_touched() {
        let dir = tempfile::tempdir().unwrap();
        let mut steps = Recorder { refuse_teardown: true, ..recorder("1.2.0") };

        let installed = install_verified(&mut steps, Some(cached(&dir, "1.2.0"))).await.expect("no error: the quit owns the app");

        assert!(!installed, "the install did not run");
        assert_eq!(steps.events, ["check", "read", "verify", "teardown"], "no install, no recover");
        assert!(steps.installed.is_none());
    }

    #[tokio::test]
    async fn a_failed_install_after_teardown_recovers_the_previous_runtime() {
        let dir = tempfile::tempdir().unwrap();
        let mut steps = Recorder { install_ok: false, had_sidecar: false, ..recorder("1.2.0") };

        let err = install_verified(&mut steps, Some(cached(&dir, "1.2.0"))).await.unwrap_err();

        assert!(err.contains("disk full"), "{err}");
        assert_eq!(
            steps.events,
            ["check", "read", "verify", "teardown", "install", "recover had_sidecar=false"]
        );
    }
}
