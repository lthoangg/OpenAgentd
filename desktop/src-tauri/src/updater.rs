//! Update checks, the download, and the install.
//!
//! `install()` (tauri-plugin-updater >= 2.14) checks the bytes it is given
//! against the published signature, so the download goes in exactly as it
//! came: never re-sign or repack it here. What phase the update is in, and
//! which moves are allowed, is [`crate::update_phase`]; see
//! [`crate::update_install`] for the order and why the app restarts only once.
//!
//! The shell owns the update: it checks on its own schedule
//! ([`crate::update_watch`]), downloads what it finds once for everyone, and
//! says so in `updater-status` events. Windows only show it, and read
//! `updater_state` when they open, so a reload or a second window never
//! loses or repeats an update.

use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Mutex as StdMutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

use crate::update_phase::{UpdateEvent, UpdatePhase};
use crate::{AppState, CachedUpdateState};
use crate::menu::update_tray_status;
use crate::window::show_target_window;

/// The release the last check found. It carries the signature its download is
/// checked against, so a quit can install without asking the feed again.
static OFFER: StdMutex<Option<tauri_plugin_updater::Update>> = StdMutex::new(None);

pub(crate) fn offer() -> Option<tauri_plugin_updater::Update> {
    OFFER.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// Minimum spacing between download-progress updates.
///
/// `tauri-plugin-updater` invokes the progress callback once per network
/// chunk (`updater.rs:705`, `while let Some(chunk) = stream.next()`),
/// which is thousands of calls for a 200 MB bundle. Each one was an IPC
/// round-trip to every window *plus* an `update_tray_status` task that
/// blocks on the main thread to set the menu text. 250ms is well past
/// what a human can read and cuts the traffic by two to three orders of
/// magnitude.
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(250);

/// Whether a progress update should be emitted now. `elapsed` is the time
/// since the last emit, or `None` for the first chunk. The chunk that
/// completes the download always emits so the bar reaches 100%.
pub fn should_emit_progress(elapsed: Option<Duration>, downloaded: u64, total: Option<u64>) -> bool {
    if total.is_some_and(|total| downloaded >= total) {
        return true;
    }
    elapsed.is_none_or(|elapsed| elapsed >= PROGRESS_EMIT_INTERVAL)
}

#[derive(Clone, Serialize)]
pub struct UpdateStatus {
    pub status: String,
    pub version: Option<String>,
    pub current_version: String,
    pub notes: Option<String>,
    pub downloaded_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
    pub message: Option<String>,
    /// Ready, and quitting installs it ([`crate::quit_install`]).
    pub installs_on_quit: bool,
    /// Ready, and the last try to install this version did not happen.
    pub missed: bool,
}

impl UpdateStatus {
    pub fn new(status: &str, version: Option<String>) -> Self {
        let downloaded = status == "downloaded";
        Self {
            missed: downloaded && version.as_deref().is_some_and(crate::update_outcome::missed),
            status: status.into(),
            version,
            current_version: env!("CARGO_PKG_VERSION").into(),
            notes: None,
            downloaded_bytes: None,
            total_bytes: None,
            message: None,
            installs_on_quit: downloaded && crate::quit_install::available(),
        }
    }
}

#[derive(Serialize)]
pub struct ReleaseNotesResponse {
    pub version: String,
    pub url: String,
    pub body: String,
}

#[derive(Deserialize)]
pub struct GitHubRelease {
    pub html_url: String,
    pub body: Option<String>,
}

/// Manual "Check for Updates…" flow triggered from the menu bar.
///
/// The React shell owns updater UI. Rust keeps the menu working by focusing
/// the main window and asking React to start a visible check.
pub fn request_update_check(app: &AppHandle) {
    show_target_window(app);
    let _ = app.emit("updater-check-requested", ());
}

/// A check the user asked for. What it finds starts downloading; how that
/// ends is an `updater-status` event (`downloaded` or `error`).
#[tauri::command]
pub async fn updater_check(app: AppHandle) -> Result<UpdateStatus, String> {
    let status = run_update_check(&app).await?;
    if status.status == "available" {
        tauri::async_runtime::spawn(async move {
            if let Err(message) = run_update_download(app.clone()).await {
                emit_update_status(&app, &UpdateStatus { message: Some(message), ..UpdateStatus::new("error", None) });
            }
        });
    }
    Ok(status)
}

/// Where the update is now, for a window that opens or reloads.
#[tauri::command]
pub fn updater_state(state: tauri::State<'_, AppState>) -> UpdateStatus {
    status_of(&state.update.phase(), offer().and_then(|u| u.body))
}

fn status_of(phase: &UpdatePhase, notes: Option<String>) -> UpdateStatus {
    let (status, version) = match phase {
        UpdatePhase::Idle => ("idle", None),
        UpdatePhase::Downloading { version } => ("downloading", Some(version.clone())),
        UpdatePhase::Downloaded(c) => ("downloaded", Some(c.version.clone())),
        UpdatePhase::Installing(c) => ("installing", Some(c.version.clone())),
        UpdatePhase::Restarting => ("installing", None),
    };
    UpdateStatus { notes: notes.filter(|_| version.is_some()), ..UpdateStatus::new(status, version) }
}

#[tauri::command]
pub async fn updater_download(app: AppHandle) -> Result<UpdateStatus, String> {
    run_update_download(app).await
}

#[tauri::command]
pub async fn updater_install(app: AppHandle) -> Result<(), String> {
    // The error otherwise only reaches the UI: v3.19 → v3.20 install
    // failures left no trace in desktop.log.
    run_update_install(app)
        .await
        .inspect_err(|e| log::error!("updater install failed: {e}"))
}

#[tauri::command]
pub async fn updater_release_notes(version: String) -> Result<ReleaseNotesResponse, String> {
    fetch_release_notes(&version).await
}

/// Ask the feed once, and tell every window what is there.
pub async fn run_update_check(app: &AppHandle) -> Result<UpdateStatus, String> {
    log::info!("updater check started");
    let found = app
        .updater()
        .map_err(|e| format!("Updater unavailable: {e}"))?
        .check()
        .await
        .map_err(|e| {
            log::warn!("updater check failed: {e}");
            format!("Couldn't check for updates: {e}")
        })?;
    let state: tauri::State<'_, AppState> = app.state();
    forget_other_downloads(app, found.as_ref().map(|u| u.version.as_str()), &state.update.phase());
    let status = match &found {
        Some(update) => {
            log::info!("updater check found version={}", update.version);
            let downloaded = state.update.bundle().is_some_and(|c| c.version == update.version && c.bytes_path.is_file());
            let kind = if downloaded { "downloaded" } else { "available" };
            UpdateStatus { notes: update.body.clone(), ..UpdateStatus::new(kind, Some(update.version.clone())) }
        }
        None => {
            log::info!("updater check found no update");
            UpdateStatus { message: Some("OpenAgentd is up to date.".into()), ..UpdateStatus::new("up_to_date", None) }
        }
    };
    *OFFER.lock().unwrap_or_else(|e| e.into_inner()) = found;
    emit_update_status(app, &status);
    Ok(status)
}

pub async fn run_update_download(app: AppHandle) -> Result<UpdateStatus, String> {
    log::info!("updater download started");
    let updater = app
        .updater()
        .map_err(|e| format!("Updater unavailable: {e}"))?;
    let update = updater
        .check()
        .await
        .map_err(|e| format!("Couldn't check for updates: {e}"))?
        .ok_or_else(|| "OpenAgentd is already up to date.".to_string())?;

    let state: tauri::State<'_, AppState> = app.state();
    let downloaded = download_once(&DOWNLOADING, &state.update, &update.version, || download_and_cache(&app, &update)).await;
    if let Err(error) = downloaded {
        update_tray_status(&app, "Status: Running");
        return Err(error);
    }
    let status = UpdateStatus { notes: update.body.clone(), ..UpdateStatus::new("downloaded", Some(update.version.clone())) };
    *OFFER.lock().unwrap_or_else(|e| e.into_inner()) = Some(update);
    emit_update_status(&app, &status);
    Ok(status)
}

/// Held by the download that runs.
static DOWNLOADING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Download `version` with `fetch`, or wait for the download that already
/// runs and take its result. One update is asked for by every open window,
/// Settings and another device at once: refusing all but the first told the
/// others the update had failed.
///
/// The phase still refuses a download while an install is under way. An
/// install reads the bytes once and verifies and installs exactly those
/// (`update_install`), so it never sees a half-written cache.
async fn download_once<F>(
    downloading: &tokio::sync::Mutex<()>,
    update: &crate::update_phase::UpdateLifecycle,
    version: &str,
    fetch: impl FnOnce() -> F,
) -> Result<(), String>
where
    F: std::future::Future<Output = Result<CachedUpdateState, String>>,
{
    let _running = match downloading.try_lock() {
        Ok(guard) => guard,
        Err(_) => {
            log::info!("updater download already running; waiting for it version={version}");
            let guard = downloading.lock().await;
            if update.bundle().is_some_and(|b| b.version == version) {
                return Ok(());
            }
            guard
        }
    };
    update.apply(UpdateEvent::DownloadStart { version: version.into() })?;
    match fetch().await {
        Ok(cached) => {
            update.settle(UpdateEvent::Downloaded(cached));
            Ok(())
        }
        Err(error) => {
            update.settle(UpdateEvent::DownloadFailed);
            Err(error)
        }
    }
}

/// The bundle an earlier run downloaded and nobody installed, if it is still
/// the one the feed signed. Anything else at `path` is downloaded over.
async fn kept_download(path: &Path, verify: impl FnOnce(&[u8]) -> bool + Send + 'static) -> bool {
    let path = path.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || std::fs::read(path).is_ok_and(|bytes| verify(&bytes))).await.unwrap_or(false)
}

/// Download `update` and write it to the cache as one file, unless it is
/// there from an earlier run.
async fn download_and_cache(app: &AppHandle, update: &tauri_plugin_updater::Update) -> Result<CachedUpdateState, String> {
    let path = cached_update_path(app, &update.version).map_err(|e| format!("Cache update: {e}"))?;
    let signed = update.clone();
    if kept_download(&path, move |bytes| signed.verify(bytes).is_ok()).await {
        log::info!("updater download reused version={}", update.version);
        return Ok(CachedUpdateState { version: update.version.clone(), bytes_path: path });
    }
    update_tray_status(app, "Status: Downloading update…");
    let version = update.version.clone();
    log::info!("updater download available version={version}");
    let mut downloaded: u64 = 0;
    let mut last_emit: Option<std::time::Instant> = None;
    let app_for_progress = app.clone();
    let bytes = update
        .download(
            move |chunk, total| {
                downloaded = downloaded.saturating_add(chunk as u64);
                if !should_emit_progress(last_emit.map(|at| at.elapsed()), downloaded, total) {
                    return;
                }
                last_emit = Some(std::time::Instant::now());
                let progress = UpdateStatus {
                    downloaded_bytes: Some(downloaded),
                    total_bytes: total,
                    ..UpdateStatus::new("downloading", Some(version.clone()))
                };
                emit_update_status(&app_for_progress, &progress);
                update_tray_status(
                    &app_for_progress,
                    &format_download_progress((downloaded / (1024 * 1024)) as usize, total),
                );
            },
            {
                let app_for_finish = app.clone();
                move || update_tray_status(&app_for_finish, "Status: Update downloaded")
            },
        )
        .await
        .map_err(|e| format!("Failed to download update: {e}"))?;

    // Tens of MB: write on the blocking pool, not an async worker.
    let write_path = path.clone();
    tauri::async_runtime::spawn_blocking(move || write_atomically(&write_path, &bytes))
        .await
        .map_err(|e| format!("Write cached update: {e}"))?
        .map_err(|e| format!("Write cached update: {e}"))?;
    log::info!("updater download cached version={} path={}", update.version, path.display());
    Ok(CachedUpdateState { version: update.version.clone(), bytes_path: path })
}

pub async fn run_update_install(app: AppHandle) -> Result<(), String> {
    log::info!("updater install started");
    let state: tauri::State<'_, AppState> = app.state();

    // A second "Install & Restart" (another window, a double tap) while an
    // install is checking, verifying or tearing the app down must not run
    // another one: it queued a redundant restart that fired *after* the new
    // binary had launched, re-opening the old version on top of the fresh
    // one. The phase moves to `Installing` here, before any await; the
    // `quitting` flag is only set once the bytes are verified.
    if state.quitting.load(Ordering::SeqCst) {
        log::info!("updater install skipped: already quitting");
        return Ok(());
    }
    let cached = match state.update.apply(UpdateEvent::InstallBegin) {
        Ok(phase) => phase.bundle().cloned(),
        // Ok, so the frontend doesn't show an error toast: the owning
        // install is in progress and restarts the app on its own.
        Err(_) if matches!(state.update.phase().kind(), "installing" | "restarting") => {
            log::info!("updater install skipped: another install is in progress");
            return Ok(());
        }
        Err(reason) => return Err(reason.into()),
    };

    let installed = match crate::update_install::run(&app, cached).await {
        Ok(installed) => installed,
        Err(error) => {
            state.update.settle(UpdateEvent::InstallFailed);
            return Err(error);
        }
    };
    if !installed {
        // A Quit pressed during the check, the read or the verify owns the
        // app's teardown: the install stopped before the server or the
        // bundle was touched. Settle back to the cached download — the only
        // way out of `Installing` — and answer without an error: the quit
        // exits the app, and the download stays for the next install.
        state.update.settle(UpdateEvent::InstallFailed);
        return Ok(());
    }

    update_tray_status(&app, "Status: Restarting…");
    log::info!("updater install complete; dispatching app restart");
    let handle = app.clone();
    let dispatched = restart_dispatched(app.run_on_main_thread(move || {
        log::info!("updater restart executing on main thread");
        handle.restart();
    }));
    match dispatched {
        Ok(()) => state.update.settle(UpdateEvent::RestartDispatched),
        Err(error) => {
            state.update.settle(UpdateEvent::InstallFailed);
            return Err(error);
        }
    }

    // Keep the command pending while restart is in flight so the frontend
    // stays on "Installing / Restarting…" rather than resolving prematurely.
    loop {
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

/// Whether the restart was handed to the main thread. If it was not, the
/// update is installed but nothing will restart the app: say so, so the phase
/// leaves `Installing` and the UI stops showing "Restarting…" for ever.
fn restart_dispatched<E: std::fmt::Display>(dispatched: Result<(), E>) -> Result<(), String> {
    dispatched.map_err(|e| format!("The update is installed, but OpenAgentd could not restart itself ({e}). Quit it and open it again."))
}

/// Write `bytes` to `path` as one step: a temporary file beside it, then a
/// rename. Two downloads of the same version never interleave their bytes in
/// one file, and a reader never sees a half-written update.
fn write_atomically(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let tmp = path.with_file_name(format!(".{name}.{}.{}.part", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
    let result = std::fs::write(&tmp, bytes).and_then(|()| std::fs::rename(&tmp, path));
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

pub async fn fetch_release_notes(version: &str) -> Result<ReleaseNotesResponse, String> {
    let tag = if version.starts_with('v') {
        version.to_string()
    } else {
        format!("v{version}")
    };
    let url = format!("https://api.github.com/repos/lthoangg/openagentd/releases/tags/{tag}");
    // Shared process-wide client (see `usage::shared_client`) — reuses the
    // warm connection pool and, unlike a bare `Client::new()`, carries a
    // 10s total timeout so a stalled GitHub API call can't pend forever.
    let release = crate::usage::shared_client()
        .get(&url)
        .header(reqwest::header::USER_AGENT, "OpenAgentd updater")
        .send()
        .await
        .map_err(|e| format!("Fetch release notes: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Fetch release notes: {e}"))?
        .json::<GitHubRelease>()
        .await
        .map_err(|e| format!("Read release notes: {e}"))?;
    Ok(ReleaseNotesResponse {
        version: version.to_string(),
        url: release.html_url,
        body: release
            .body
            .unwrap_or_else(|| "No release notes published for this version.".into()),
    })
}

pub fn emit_update_status(app: &AppHandle, status: &UpdateStatus) {
    let _ = app.emit("updater-status", status);
}

pub fn cached_update_path(app: &AppHandle, version: &str) -> Result<PathBuf> {
    let dir = app.path().app_cache_dir()?.join("updater");
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join(format!("openagentd-{version}.update")))
}

/// Delete every download but `wanted`'s, returning how many were removed: a
/// version nobody installed before the next one came, and the parts of a
/// download the app was killed in.
fn purge_update_bundles(dir: &Path, wanted: Option<&Path>) -> usize {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut removed = 0;
    for path in entries.flatten().map(|entry| entry.path()) {
        if Some(path.as_path()) != wanted && path.extension().is_some_and(|ext| ext == "update" || ext == "part") {
            match std::fs::remove_file(&path) {
                Ok(()) => {
                    log::info!("removed stale cached update {}", path.display());
                    removed += 1;
                }
                Err(e) => log::warn!("failed to remove {}: {e}", path.display()),
            }
        }
    }
    removed
}

/// After a check: keep only the download of the version it listed. Not while
/// a download writes or an install reads.
fn forget_other_downloads(app: &AppHandle, listed: Option<&str>, phase: &UpdatePhase) {
    if !matches!(phase, UpdatePhase::Idle | UpdatePhase::Downloaded(_)) {
        return;
    }
    let Ok(dir) = app.path().app_cache_dir() else { return };
    let wanted = listed.and_then(|version| cached_update_path(app, version).ok());
    purge_update_bundles(&dir.join("updater"), wanted.as_deref());
}

/// Format the tray status string shown during a bundle download.
///
/// ``total == Some(0)`` is treated the same as ``None`` — some HTTP
/// responses omit ``Content-Length`` and our caller passes whatever it
/// has — so we never produce a misleading ``"5/0 MB"`` label.
pub fn format_download_progress(downloaded_mb: usize, total_bytes: Option<u64>) -> String {
    match total_bytes {
        Some(total) if total > 0 => {
            let total_mb = total / (1024 * 1024);
            format!("Status: Downloading {downloaded_mb}/{total_mb} MB")
        }
        _ => format!("Status: Downloading {downloaded_mb} MB"),
    }
}

#[cfg(test)]
mod download_tests {
    use super::*;

    #[test]
    fn two_writers_of_one_cached_update_leave_one_whole_file() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("openagentd-9.9.9.update");
        let a = vec![b'a'; 1 << 20];
        let b = vec![b'b'; 1 << 20];
        std::thread::scope(|s| {
            s.spawn(|| write_atomically(&path, &a).unwrap());
            s.spawn(|| write_atomically(&path, &b).unwrap());
        });
        let got = std::fs::read(&path).unwrap();
        assert!(got == a || got == b, "the file mixes two downloads");
        let names: Vec<_> = std::fs::read_dir(d.path()).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, ["openagentd-9.9.9.update"], "a temporary file was left: {names:?}");
    }

    #[test]
    fn a_window_that_opens_late_reads_where_the_update_is() {
        let cached = CachedUpdateState { version: "1.2.0".into(), bytes_path: "/tmp/x.update".into() };
        let at = |phase: UpdatePhase| {
            let s = status_of(&phase, Some("notes".into()));
            (s.status, s.version, s.notes)
        };
        let v = Some("1.2.0".to_string());
        assert_eq!(at(UpdatePhase::Idle), ("idle".into(), None, None));
        assert_eq!(at(UpdatePhase::Downloading { version: "1.2.0".into() }), ("downloading".into(), v.clone(), Some("notes".into())));
        assert_eq!(at(UpdatePhase::Downloaded(cached.clone())), ("downloaded".into(), v.clone(), Some("notes".into())));
        assert_eq!(at(UpdatePhase::Installing(cached)), ("installing".into(), v, Some("notes".into())));
    }

    #[tokio::test]
    async fn requests_for_one_update_at_once_share_one_download() {
        let (gate, life) = (tokio::sync::Mutex::new(()), crate::update_phase::UpdateLifecycle::default());
        let runs = std::sync::atomic::AtomicUsize::new(0);
        let ask = || {
            download_once(&gate, &life, "1.2.0", || async {
                runs.fetch_add(1, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(20)).await;
                Ok(CachedUpdateState { version: "1.2.0".into(), bytes_path: "/tmp/x.update".into() })
            })
        };
        let (window, settings, phone) = tokio::join!(ask(), ask(), ask());
        assert_eq!((window, settings, phone), (Ok(()), Ok(()), Ok(())));
        assert_eq!(runs.load(Ordering::SeqCst), 1);
        assert_eq!(life.phase().kind(), "downloaded");
    }

    #[tokio::test]
    async fn a_request_that_waited_for_a_failed_download_tries_itself() {
        let (gate, life) = (tokio::sync::Mutex::new(()), crate::update_phase::UpdateLifecycle::default());
        let first = download_once(&gate, &life, "1.2.0", || async {
            tokio::time::sleep(Duration::from_millis(20)).await;
            Err("offline".to_string())
        });
        let second = download_once(&gate, &life, "1.2.0", || async { Ok(CachedUpdateState { version: "1.2.0".into(), bytes_path: "/tmp/x.update".into() }) });
        let (first, second) = tokio::join!(first, second);
        assert_eq!((first, second), (Err("offline".into()), Ok(())));
        assert_eq!(life.phase().kind(), "downloaded");
    }

    #[test]
    fn a_restart_that_could_not_be_dispatched_is_reported_so_the_install_can_be_retried() {
        assert!(restart_dispatched::<String>(Ok(())).is_ok());
        let msg = restart_dispatched(Err("event loop closed")).unwrap_err();
        assert!(msg.contains("installed") && msg.contains("event loop closed"), "{msg}");
    }
}

#[cfg(test)]
mod cache_tests {
    use super::purge_update_bundles;

    // A production cache held a 205 MB bundle for the version already running.

    #[tokio::test]
    async fn a_download_from_an_earlier_run_is_used_only_when_it_verifies() {
        let dir = tempfile::tempdir().expect("create cache dir");
        let path = dir.path().join("openagentd-1.2.0.update");
        let signed = |bytes: &[u8]| bytes == b"signed bundle";
        assert!(!super::kept_download(&path, signed).await, "nothing was downloaded");
        std::fs::write(&path, b"signed bun").unwrap();
        assert!(!super::kept_download(&path, signed).await, "cut short or changed");
        std::fs::write(&path, b"signed bundle").unwrap();
        assert!(super::kept_download(&path, signed).await);
    }

    #[test]
    fn stale_bundles_are_removed_and_other_files_are_left_alone() {
        let wanted = "openagentd-1.134.0.update";
        let dir = tempfile::tempdir().expect("create cache dir");
        let stale = dir.path().join("openagentd-1.133.0.update");
        let older = dir.path().join("openagentd-1.132.0.update");
        let unrelated = dir.path().join("notes.txt");
        std::fs::write(&stale, b"bundle").expect("write stale bundle");
        std::fs::write(&older, b"bundle").expect("write older bundle");
        std::fs::write(&unrelated, b"keep me").expect("write unrelated file");
        std::fs::write(dir.path().join(wanted), b"bundle").expect("write wanted bundle");
        std::fs::write(dir.path().join(".openagentd-1.134.0.update.12.0.part"), b"bun").expect("write part");

        assert_eq!(purge_update_bundles(dir.path(), Some(&dir.path().join(wanted))), 3);

        assert!(dir.path().join(wanted).exists(), "the listed version's download is kept");
        assert!(!stale.exists());
        assert!(!older.exists());
        assert!(unrelated.exists(), "only .update bundles are purged");
    }

    #[test]
    fn a_missing_cache_directory_is_not_an_error() {
        let dir = tempfile::tempdir().expect("create temp root");

        assert_eq!(purge_update_bundles(&dir.path().join("updater"), None), 0);
    }
}
