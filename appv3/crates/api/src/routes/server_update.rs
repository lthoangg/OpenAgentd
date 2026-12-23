//! `GET|POST /api/server/update`: update this server to the latest release
//! from a client (`api.server_update` in the health capabilities).
//!
//! Only a server `agentd server start` launched (the CLI background server)
//! updates itself: the CLI knows how to stop, upgrade and start that one. A
//! foreground server (`server serve`, systemd, Docker) has nobody to start it
//! again, so it reports a `reason` and the client says what to do instead.
//!
//! The desktop app's sidecar is updated by the app, never by this server. An
//! app that installs its own updates says so at launch;
//! POST then only records the request, the app collects it on its private
//! route (`/api/desktop/update-request`) and runs the updater it already
//! has, which installs the signed release from the app's own feed. Nothing
//! in the request chooses what is installed. An app that cannot (Linux
//! before 4.6) reports `desktop_sidecar`.
//!
//! POST takes no input. For the CLI background server it starts `agentd
//! upgrade --from-server`, which
//! leaves this server's process tree, stops the server, installs the
//! release (`brew upgrade`, or the sha256-verified archive) and starts the
//! server again; restart-resume then continues the turns it cut off. The
//! helper records how it went in `upgrade-status.json`, which the server that
//! comes back reports as `last`.

use crate::error::{ApiError, ApiResult};
use crate::util::{json, json_code, Qs};
use crate::AppState;
use appv3_core::release::{self, InstallMethod};
use appv3_core::update_run::{self, Actor, RunEvent, UpdateRun};
use appv3_core::VERSION;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use serde_json::{json as j, Value};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

mod state;
use state::{UpdateEvent, UpdateState};

pub fn router() -> Router<AppState> {
    Router::new().route("/update", get(status).post(start))
}

/// How this server was launched, set once by `server serve`.
#[derive(Debug, Clone, Default)]
pub struct Launch {
    pub kind: LaunchKind,
    /// The access key from the environment, read before the child-env
    /// scrub: the restarted server needs it when server.yaml lacks it.
    pub access_key: Option<String>,
}

/// Who started this server, and so who can start it again after an update.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum LaunchKind {
    /// `server serve` by hand, systemd or Docker: nobody restarts it.
    #[default]
    Foreground,
    /// Started by `agentd server start`.
    CliDaemon,
    /// The desktop app's sidecar (session token or parent watch);
    /// `updates_itself` when the app installs its own updates.
    DesktopSidecar { updates_itself: bool },
}

impl LaunchKind {
    /// From what `server serve` can see. A sidecar is the app's even when
    /// started like a daemon, and only a sidecar's app can update it.
    pub fn new(cli_daemon: bool, desktop_sidecar: bool, desktop_updates: bool) -> Self {
        match (desktop_sidecar, cli_daemon) {
            (true, _) => Self::DesktopSidecar { updates_itself: desktop_updates },
            (false, true) => Self::CliDaemon,
            (false, false) => Self::Foreground,
        }
    }
}

static LAUNCH: OnceLock<Launch> = OnceLock::new();
/// The update this server is starting (`state.rs`). After the POST the status
/// file says `running` until the helper writes how it went, so a helper that
/// fails without stopping this server does not block the next try.
static UPDATE: Mutex<UpdateState> = Mutex::new(UpdateState::Idle);

/// Lets the POST go of its `Starting` however it returns.
struct StartGuard;

impl Drop for StartGuard {
    fn drop(&mut self) {
        state::apply(&mut UPDATE.lock().unwrap(), UpdateEvent::Release);
    }
}

/// Settle a desktop request the app did not collect in time: it never
/// started, and the client says so with Retry instead of "Updating…".
fn expire_overdue_request() {
    let mut update = UPDATE.lock().unwrap();
    if !update.overdue(Instant::now()) {
        return;
    }
    state::apply(&mut update, UpdateEvent::Expire);
    drop(update);
    // Refused for a run the helper writes the outcome of.
    let _ = update_run::record(RunEvent::NotCollected { at: now_rfc3339() });
    tracing::warn!("server_update_request_not_collected within_secs={}", state::PICKUP_WITHIN.as_secs());
}

pub fn set_launch(launch: Launch) {
    if matches!(launch.kind, LaunchKind::DesktopSidecar { .. }) {
        // The app started this server, so an update it was running is over.
        let _ = update_run::record(RunEvent::AppRestarted { version: VERSION.into(), at: now_rfc3339() });
    }
    let _ = LAUNCH.set(launch);
}

fn launch() -> Launch {
    LAUNCH.get().cloned().unwrap_or_default()
}

/// The desktop app updates this server, by updating itself.
fn by_desktop_app(launch: &Launch) -> bool {
    launch.kind == LaunchKind::DesktopSidecar { updates_itself: true }
}

/// Why this server cannot update itself, if it cannot.
fn blocker(launch: &Launch, method: InstallMethod, target: &str) -> Option<&'static str> {
    match launch.kind {
        LaunchKind::DesktopSidecar { updates_itself: true } => None,
        LaunchKind::DesktopSidecar { updates_itself: false } => Some("desktop_sidecar"),
        _ if method == InstallMethod::DesktopBundled => Some("desktop_sidecar"),
        LaunchKind::Foreground => Some("foreground"),
        LaunchKind::CliDaemon if method == InstallMethod::Release && target == "unsupported" => Some("unsupported_platform"),
        LaunchKind::CliDaemon => None,
    }
}

fn install_method() -> InstallMethod {
    static M: OnceLock<InstallMethod> = OnceLock::new();
    *M.get_or_init(|| release::install_method(&release::current_exe()))
}

// ── latest release (cached) ─────────────────────────────────────────────────

const FRESH_FOR: Duration = Duration::from_secs(60 * 60);
const FAILED_FRESH_FOR: Duration = Duration::from_secs(5 * 60);

type Cached = (Instant, Result<String, String>);

fn cache() -> &'static Mutex<Option<Cached>> {
    static C: OnceLock<Mutex<Option<Cached>>> = OnceLock::new();
    C.get_or_init(|| Mutex::new(None))
}

async fn fetch_latest() -> Result<String, String> {
    let client = reqwest::Client::builder().user_agent(format!("openagentd/{VERSION}")).timeout(Duration::from_secs(10)).build().map_err(|e| e.to_string())?;
    let resp = client.get(format!("{}/latest", release::releases_base())).send().await.map_err(|e| format!("could not reach the release feed: {e}"))?;
    let resp = resp.error_for_status().map_err(|e| format!("the release feed answered {e}"))?;
    release::version_from_tag_url(resp.url().path()).ok_or_else(|| format!("unexpected latest release URL: {}", resp.url().path()))
}

async fn latest(refresh: bool) -> Result<String, String> {
    if !refresh {
        if let Some((at, hit)) = cache().lock().unwrap().as_ref() {
            let ttl = if hit.is_ok() { FRESH_FOR } else { FAILED_FRESH_FOR };
            if at.elapsed() < ttl {
                return hit.clone();
            }
        }
    }
    let got = fetch_latest().await;
    if let Err(e) = &got {
        tracing::warn!("server_update_check_failed error={}", e);
    }
    *cache().lock().unwrap() = Some((Instant::now(), got.clone()));
    got
}

// ── status file ─────────────────────────────────────────────────────────────

fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}

// ── the desktop app's update ────────────────────────────────────────────────

const BY_DESKTOP_APP: &str = "desktop_app";

/// Hand the pending request (`{target, started_at}`) to the desktop app, once.
pub fn take_desktop_request() -> Option<Value> {
    expire_overdue_request();
    let mut update = UPDATE.lock().unwrap();
    let UpdateState::Requested { request, .. } = &*update else { return None };
    let request = request.clone();
    state::apply(&mut update, UpdateEvent::Collect);
    Some(request)
}

/// The desktop app says how its update went. It only ever reports a failure
/// in practice: after an install the app restarts, and the next server
/// settles the run (`RunEvent::AppRestarted`). `false` when no desktop-app
/// update is running.
pub fn finish_desktop_update(ok: bool, message: &str) -> bool {
    if update_run::record(RunEvent::AppReported { ok, message: message.into(), at: now_rfc3339() }).is_err() {
        return false;
    }
    tracing::info!("server_update_desktop_finished ok={}", ok);
    true
}

// ── handlers ────────────────────────────────────────────────────────────────

fn method_name(launch: &Launch, method: InstallMethod) -> Option<&'static str> {
    if by_desktop_app(launch) {
        Some(BY_DESKTOP_APP)
    } else {
        (method != InstallMethod::DesktopBundled).then(|| method.as_str())
    }
}

/// `starting`: this server is starting an update (the POST runs, or the
/// desktop app has not collected its request yet).
fn body(launch: &Launch, method: InstallMethod, latest: &Result<String, String>, last: &UpdateRun, starting: bool) -> Value {
    let reason = blocker(launch, method, release::target_triple());
    let latest_v = latest.as_ref().ok();
    let available = latest_v.is_some_and(|l| release::is_newer(l, VERSION));
    let in_progress = starting || last.is_live(chrono::Utc::now());
    j!({
        "current": VERSION,
        "latest": latest_v,
        "available": available,
        "can_upgrade": reason.is_none(),
        "method": method_name(launch, method),
        // Windows and Linux ask someone at the computer before they install.
        "confirm_on_computer": by_desktop_app(launch) && !cfg!(target_os = "macos"),
        "reason": reason,
        "check_error": latest.as_ref().err(),
        "in_progress": in_progress,
        "release_url": latest_v.map(|v| release::release_page(v)),
        "log": release::upgrade_log_path().display().to_string(),
        "last": last.to_json(),
    })
}

async fn status(q: Qs) -> ApiResult<Response> {
    let refresh = q.bool("refresh", false)?;
    let launch = launch();
    let method = tokio::task::spawn_blocking(install_method).await.unwrap_or(InstallMethod::Release);
    let latest = latest(refresh).await;
    expire_overdue_request();
    let starting = *UPDATE.lock().unwrap() != UpdateState::Idle;
    Ok(json(body(&launch, method, &latest, &update_run::read(), starting)))
}

async fn start() -> ApiResult<Response> {
    let launch = launch();
    let method = tokio::task::spawn_blocking(install_method).await.unwrap_or(InstallMethod::Release);
    if let Some(reason) = blocker(&launch, method, release::target_triple()) {
        return Err(ApiError::with_detail(422, j!({"message": "This server cannot update itself.", "reason": reason})));
    }
    let target = latest(true).await.map_err(|e| ApiError::new(502, e))?;
    if !release::is_newer(&target, VERSION) {
        return Err(ApiError::conflict(format!("Already on the latest release (v{VERSION}).")));
    }
    expire_overdue_request();
    if !state::try_begin(&mut UPDATE.lock().unwrap()) {
        return Err(ApiError::conflict("An update is already running."));
    }
    let _guard = StartGuard;
    let started_at = now_rfc3339();
    let by = by_desktop_app(&launch).then_some(Actor::DesktopApp);
    let begin = RunEvent::Begin { by, from: VERSION.into(), to: target.clone(), started_at: started_at.clone(), now: chrono::Utc::now() };
    // A helper (this server's or the one before it) still working refuses it.
    if update_run::record(begin).is_err() {
        return Err(ApiError::conflict("An update is already running."));
    }
    if by.is_some() {
        state::apply(&mut UPDATE.lock().unwrap(), UpdateEvent::Request { request: j!({"target": target, "started_at": started_at}), at: Instant::now() });
        tracing::info!("server_update_requested from={} to={} method={}", VERSION, target, BY_DESKTOP_APP);
        return Ok(json_code(202, j!({"status": "started", "from": VERSION, "target": target, "started_at": started_at, "method": BY_DESKTOP_APP})));
    }
    if let Err(e) = spawn_helper(&launch) {
        let message = format!("could not start the updater: {e}");
        let _ = update_run::record(RunEvent::Outcome { ok: false, from: VERSION.into(), to: Some(target.clone()), message: message.clone(), at: now_rfc3339() });
        return Err(ApiError::internal(message));
    }
    tracing::info!("server_update_started from={} to={} method={}", VERSION, target, method.as_str());
    Ok(json_code(202, j!({"status": "started", "from": VERSION, "target": target, "started_at": started_at, "method": method.as_str()})))
}

/// Start stage one of `agentd upgrade --from-server`, which starts stage two
/// outside this process tree and exits.
fn spawn_helper(launch: &Launch) -> std::io::Result<()> {
    let log_path = release::upgrade_log_path();
    if let Some(dir) = log_path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let log = std::fs::OpenOptions::new().create(true).append(true).open(&log_path)?;
    let mut cmd = std::process::Command::new(release::current_exe());
    cmd.args(["upgrade", "--from-server"])
        .env(appv3_core::settings::MODE_ENV, &appv3_core::settings().app_env)
        .env_remove(release::UPGRADE_STAGE_ENV)
        .stdin(std::process::Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log);
    if let Some(key) = launch.access_key.as_deref().filter(|k| !k.is_empty()) {
        cmd.env(appv3_core::auth::ACCESS_KEY_ENV, key);
    }
    appv3_core::proctree::hide_window_std(&mut cmd);
    let mut child = cmd.spawn()?;
    // Reap stage one; it exits as soon as stage two is running.
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::Machine;

    fn daemon() -> Launch {
        Launch { kind: LaunchKind::CliDaemon, ..Default::default() }
    }

    #[test]
    fn a_sidecar_is_the_apps_however_it_was_started() {
        assert_eq!(LaunchKind::new(true, true, false), LaunchKind::DesktopSidecar { updates_itself: false });
        assert_eq!(LaunchKind::new(false, true, true), LaunchKind::DesktopSidecar { updates_itself: true });
        assert_eq!(LaunchKind::new(true, false, true), LaunchKind::CliDaemon, "only the app's sidecar uses the app's updater");
        assert_eq!(LaunchKind::new(false, false, true), LaunchKind::Foreground);
    }

    #[test]
    fn only_the_cli_background_server_updates_itself() {
        let target = "x86_64-unknown-linux-gnu";
        assert_eq!(blocker(&daemon(), InstallMethod::Release, target), None);
        assert_eq!(blocker(&daemon(), InstallMethod::Brew, target), None);
        assert_eq!(blocker(&Launch::default(), InstallMethod::Release, target), Some("foreground"));
        let sidecar = Launch { kind: LaunchKind::new(true, true, false), ..Default::default() };
        assert_eq!(blocker(&sidecar, InstallMethod::Release, target), Some("desktop_sidecar"));
        assert_eq!(blocker(&daemon(), InstallMethod::DesktopBundled, target), Some("desktop_sidecar"));
        assert_eq!(blocker(&daemon(), InstallMethod::Release, "unsupported"), Some("unsupported_platform"));
        assert_eq!(blocker(&daemon(), InstallMethod::Brew, "unsupported"), None, "brew builds from source");
    }

    #[test]
    fn the_desktop_apps_server_updates_only_through_an_app_that_can() {
        let target = "aarch64-apple-darwin";
        let app = |updates_itself| Launch { kind: LaunchKind::DesktopSidecar { updates_itself }, ..Default::default() };
        assert_eq!(blocker(&app(true), InstallMethod::DesktopBundled, target), None);
        assert_eq!(blocker(&app(false), InstallMethod::DesktopBundled, target), Some("desktop_sidecar"), "an app from before it could");
        let by_hand = Launch { kind: LaunchKind::new(true, false, true), ..Default::default() };
        assert_eq!(blocker(&by_hand, InstallMethod::DesktopBundled, target), Some("desktop_sidecar"), "the app is not running it");

        let v = body(&app(true), InstallMethod::DesktopBundled, &Ok("99.0.0".into()), &UpdateRun::NoRun, false);
        assert_eq!((v["can_upgrade"].as_bool(), v["method"].as_str(), v["reason"].is_null()), (Some(true), Some("desktop_app"), true));
        assert_eq!(v["confirm_on_computer"], !cfg!(target_os = "macos"));
        let v = body(&app(false), InstallMethod::DesktopBundled, &Ok("99.0.0".into()), &UpdateRun::NoRun, false);
        assert_eq!((v["can_upgrade"].as_bool(), v["method"].is_null(), v["confirm_on_computer"].as_bool()), (Some(false), true, Some(false)));
    }

    #[test]
    fn a_request_the_app_never_collects_reads_as_not_in_progress() {
        let run = UpdateRun::parse(&j!({"state": "running", "by": "desktop_app", "from": "3.1.0", "to": "3.2.0", "started_at": chrono::Utc::now().to_rfc3339()}).to_string());
        let v = body(&daemon(), InstallMethod::Release, &Ok("99.0.0".into()), &run, false);
        assert_eq!(v["in_progress"], true, "the app has until the pickup window ends");
        let done = update_run::RunMachine::step(&run, &RunEvent::NotCollected { at: now_rfc3339() }).unwrap();
        let v = body(&daemon(), InstallMethod::Release, &Ok("99.0.0".into()), &done, false);
        assert_eq!(v["in_progress"], false, "the client offers Retry, not Updating…");
        assert_eq!(v["last"]["ok"], false);
    }

    #[test]
    fn status_says_what_is_available_and_why_not() {
        let v = body(&daemon(), InstallMethod::Release, &Ok("99.0.0".into()), &UpdateRun::NoRun, false);
        assert_eq!((v["available"].as_bool(), v["can_upgrade"].as_bool(), v["reason"].is_null()), (Some(true), Some(true), true));
        assert_eq!(v["latest"], "99.0.0");
        assert_eq!(v["method"], "release");
        assert!(v["release_url"].as_str().unwrap().ends_with("/tag/v99.0.0"));

        let v = body(&Launch::default(), InstallMethod::Brew, &Ok(VERSION.into()), &UpdateRun::NoRun, false);
        assert_eq!((v["available"].as_bool(), v["can_upgrade"].as_bool(), v["reason"].as_str()), (Some(false), Some(false), Some("foreground")));

        let v = body(&daemon(), InstallMethod::Release, &Err("offline".into()), &UpdateRun::NoRun, false);
        assert_eq!((v["latest"].is_null(), v["available"].as_bool(), v["check_error"].as_str()), (true, Some(false), Some("offline")));
    }

    #[test]
    fn a_live_helper_counts_as_in_progress_until_it_is_stale() {
        let now = chrono::Utc::now();
        let running = |at: chrono::DateTime<chrono::Utc>| UpdateRun::parse(&j!({"state": "running", "started_at": at.to_rfc3339()}).to_string());
        let in_progress = |run: &UpdateRun| body(&daemon(), InstallMethod::Release, &Ok("99.0.0".into()), run, false)["in_progress"].as_bool();
        assert_eq!(in_progress(&running(now)), Some(true));
        assert_eq!(in_progress(&running(now - chrono::TimeDelta::minutes(20))), Some(false));
        assert_eq!(in_progress(&UpdateRun::NoRun), Some(false));
    }
}
