// size-ceiling: 1268 — move the inline tests (345 lines) to a sibling file
//! Backend sidecar supervisor for the native `agentd` binary.
//!
//! Spawns `<runtime> server serve --handshake --generate-token
//! --parent-pid <us>`, where `<runtime>` is the bundled `agentd`
//! (`sidecar/bin/agentd[.exe]` under the resources dir; the web UI is
//! Tauri's `frontendDist`). It parses the first JSON handshake line from
//! stdout and exposes the child for graceful shutdown.
//!
//! The handshake's token is the backend's bearer secret: logs redact it
//! (`redact_handshake_token`), overlays never get it, and a restart reuses
//! it so open windows stay signed in. The child must not outlive the shell,
//! even after a crash: `--parent-pid` on POSIX, a kill-on-close Job Object
//! on Windows; keep both paths when changing spawn or shutdown.
//!
//! Windows handshake delivery is dual-channel: stdout (primary) raced
//! against a JSON file the child writes via ``OPENAGENTD_HANDSHAKE_FILE``
//! (fallback), because the anonymous-pipe + tokio overlapped-I/O
//! combination has failed to deliver the stdout handshake line on real
//! user installs (v1.22.8). The spawn path also strips the verbatim
//! ``\\?\`` prefix from the resolved binary path (see ``strip_unc_prefix``).
//!
//! The app also holds the child's stdin — the approval-key pipe — open for
//! the child's life and closes it to ask for the server's normal shutdown
//! (Windows has no SIGTERM): the server watches the pipe with the
//! ``OPENAGENTD_STOP_ON_STDIN_CLOSE`` request (``crates/cli/src/cmd/serve.rs``).
//! The kill after the grace and the Job Object stay the backstop.

use anyhow::{anyhow, Context, Result};
use serde::Deserialize;
use std::fs::OpenOptions;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::time::timeout;

const HANDSHAKE_PREFIX: &str = "OPENAGENTD_HANDSHAKE ";
const SHUTDOWN_GRACE: Duration = Duration::from_secs(5);
/// Grace for reaping an attempt that failed its handshake or health check.
const FAILED_ATTEMPT_GRACE: Duration = Duration::from_millis(750);

/// How long a start attempt waits for the handshake and the health check.
struct StartLimits {
    handshake: Duration,
    health_attempts: u32,
    health_delay: Duration,
}

const START_LIMITS: StartLimits = StartLimits {
    handshake: crate::SIDECAR_HANDSHAKE_TIMEOUT,
    health_attempts: 60,
    health_delay: Duration::from_millis(250),
};

/// A spawned sidecar that sent its handshake and answers its health check.
pub struct Ready {
    pub sidecar: Sidecar,
    pub handshake: Handshake,
    pub base: String,
}

/// The step a start attempt failed at. Any child it spawned is already
/// shut down: a failed attempt is reaped before its result is published.
#[derive(Debug)]
pub enum StartFailure {
    Spawn(anyhow::Error),
    Handshake(anyhow::Error),
    Health(anyhow::Error),
}

impl StartFailure {
    /// The recovery-screen message of a failed launch.
    pub fn startup_message(&self) -> String {
        match self {
            Self::Spawn(e) => format!("Sidecar unavailable: {e:#}"),
            Self::Handshake(e) => format!("Sidecar handshake failed: {e:#}"),
            Self::Health(e) => format!("Sidecar health check failed: {e:#}"),
        }
    }
}

impl std::fmt::Display for StartFailure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Spawn(e) | Self::Handshake(e) | Self::Health(e) => write!(f, "{e:#}"),
        }
    }
}

/// Spawn the bundled sidecar (reusing `desktop_token` when given, so open
/// windows stay authenticated) and wait until it is ready: handshake, then
/// health. The one spawn path for launch, Retry, crash recovery, update
/// recovery and force reload.
///
/// `superseded` is the attempt's [`crate::lifecycle::Attempt::superseded`]:
/// once it resolves (a Stop, quit or update decided meanwhile) the child is
/// shut down at once and the result is `Ok(None)`.
pub async fn start_ready(
    app: &AppHandle,
    desktop_token: Option<&str>,
    superseded: impl Future<Output = ()>,
) -> Result<Option<Ready>, StartFailure> {
    let mut sidecar = Sidecar::spawn_with_desktop_token(app, desktop_token).map_err(StartFailure::Spawn)?;
    sidecar.deliver_approval_key().await;
    log::info!("sidecar spawned at_ms={}", crate::launch_ms());
    bring_up(sidecar, &START_LIMITS, superseded).await
}

/// Handshake, then health. A handshake alone is not readiness. On failure
/// or when `superseded` resolves first, the child is shut down before the
/// result is returned. If this future is dropped instead (its task aborted),
/// dropping the unpublished `Sidecar` kills the child.
async fn bring_up(
    mut sidecar: Sidecar,
    limits: &StartLimits,
    superseded: impl Future<Output = ()>,
) -> Result<Option<Ready>, StartFailure> {
    let outcome = tokio::select! {
        biased;
        () = superseded => None,
        result = handshake_and_health(&mut sidecar, limits) => Some(result),
    };
    match outcome {
        Some(Ok((handshake, base))) => Ok(Some(Ready { sidecar, handshake, base })),
        Some(Err(failure)) => {
            // Dropping a tokio Child does not end the process on Unix; reap it
            // so it neither lingers nor contends with the next attempt.
            sidecar.shutdown_with_grace(FAILED_ATTEMPT_GRACE).await;
            Err(failure)
        }
        None => {
            log::info!("sidecar start superseded; shutting the new child down");
            sidecar.shutdown_with_grace(FAILED_ATTEMPT_GRACE).await;
            Ok(None)
        }
    }
}

async fn handshake_and_health(
    sidecar: &mut Sidecar,
    limits: &StartLimits,
) -> Result<(Handshake, String), StartFailure> {
    let handshake = match sidecar.read_handshake(limits.handshake).await {
        Ok(handshake) => handshake,
        Err(e) => return Err(StartFailure::Handshake(e.context("read sidecar handshake"))),
    };
    log::info!(
        "sidecar handshake: port={} pid={} version={} at_ms={}",
        handshake.port,
        handshake.pid,
        handshake.version,
        crate::launch_ms()
    );
    let base = format!("http://127.0.0.1:{}", handshake.port);
    crate::commands::wait_for_health(&base, limits.health_attempts, limits.health_delay)
        .await
        .map_err(StartFailure::Health)?;
    Ok((handshake, base))
}

/// Roll `backend.log` over once it passes this size.
///
/// The sidecar's stderr is wired straight into the file via
/// `Stdio::from(File)` (see `spawn_with_desktop_token` for why that
/// matters for crash tracebacks), so nothing rotates it — a production
/// log had reached 12.6 MB across many restarts while `desktop.log` was
/// being truncated to 40 KB.
const MAX_BACKEND_LOG_BYTES: u64 = 5 * 1024 * 1024;

/// Rotate `path` to `<path>.1` when it exceeds [`MAX_BACKEND_LOG_BYTES`],
/// keeping exactly one previous generation.
///
/// Runs at spawn time, so growth is bounded per app launch rather than
/// continuously — enough for a log that accumulates across restarts,
/// and it keeps the child's stderr a plain inherited file descriptor.
fn rotate_backend_log(path: &Path) {
    let Ok(metadata) = std::fs::metadata(path) else {
        return; // no log yet — nothing to rotate
    };
    if metadata.len() < MAX_BACKEND_LOG_BYTES {
        return;
    }
    let rotated = path.with_extension("log.1");
    match std::fs::rename(path, &rotated) {
        Ok(()) => log::info!("rotated backend log to {}", rotated.display()),
        Err(e) => log::warn!("failed to rotate backend log {}: {e}", path.display()),
    }
}

#[derive(Debug, Deserialize, Clone)]
pub struct Handshake {
    pub port: u16,
    pub pid: u32,
    pub version: String,
    pub token: String,
}

pub struct Sidecar {
    child: Child,
    handshake: Option<Handshake>,
    stdout_reader: Option<BufReader<tokio::process::ChildStdout>>,
    log_path: PathBuf,
    /// The approval-key pipe, kept open after the key line: closing it asks
    /// the server for its normal shutdown (see the module docs). `None`
    /// once delivered or when the write failed.
    stdin: Option<tokio::process::ChildStdin>,
    /// Windows-only fallback channel: the child also writes the handshake
    /// JSON to this path (see ``OPENAGENTD_HANDSHAKE_FILE``). ``None`` on
    /// other platforms.
    #[cfg_attr(not(windows), allow(dead_code))]
    handshake_file: Option<PathBuf>,
    /// Still an attempt's child: not yet published to the slot. Dropping it
    /// then (an aborted start) kills the process; a published child is
    /// only ever ended by an explicit shutdown or the platform backstops
    /// (`--parent-pid`, the Windows Job Object).
    unpublished: bool,
}

impl Sidecar {
    pub fn spawn_with_desktop_token(app: &AppHandle, desktop_token: Option<&str>) -> Result<Self> {
        let resource_dir = app
            .path()
            .resource_dir()
            .context("locate resource dir")?;
        let sidecar_root = resource_dir.join("sidecar");

        let backend_bin = resolve_backend_bin(&sidecar_root)
            .with_context(|| format!("locate backend binary under {}", sidecar_root.display()))?;
        // Tauri's resource resolver can hand back a verbatim ``\\?\``
        // extended-length path on Windows; strip it before spawning —
        // see ``strip_unc_prefix`` for why.
        let backend_bin = strip_unc_prefix(&backend_bin);

        let log_dir = app
            .path()
            .app_log_dir()
            .context("resolve app log dir")?;
        std::fs::create_dir_all(&log_dir).context("create app log dir")?;
        let log_path = log_dir.join("backend.log");
        rotate_backend_log(&log_path);

        // Windows-only: prepare a handshake file path that the child can
        // write to as a fallback for the stdout-piped handshake line.
        // We delete any stale copy here so an old payload from a previous
        // (crashed) launch can't be mistaken for the new run.
        #[cfg(windows)]
        let handshake_file = {
            let path = log_dir.join("handshake.json");
            let _ = std::fs::remove_file(&path);
            Some(path)
        };
        #[cfg(not(windows))]
        let handshake_file: Option<PathBuf> = None;

        let parent_pid = std::process::id();

        log::info!(
            "spawning sidecar: {} (parent_pid={}, log={})",
            backend_bin.display(),
            parent_pid,
            log_path.display()
        );

        let mut cmd = Command::new(&backend_bin);
        cmd.arg("server")
            .arg("serve")
            .arg("--host")
            .arg("127.0.0.1")
            .arg("--port")
            .arg("0")
            .arg("--handshake");

        if let Some(token) = desktop_token {
            cmd.env("OPENAGENTD_DESKTOP_TOKEN", token);
        } else {
            cmd.arg("--generate-token");
        }
        // The server offers "Update to vX" to other devices only when this
        // app can install it (`remote_update`).
        if crate::remote_update::supported() {
            cmd.env("OPENAGENTD_DESKTOP_UPDATES", "1");
        }

        // The mode defaults to ``production`` (XDG dirs shared with a
        // terminal ``agentd`` install). Dev-bundled runs set
        // ``OPENAGENTD_ENV=development`` and explicit ``OPENAGENTD_*_DIR``
        // roots so local desktop testing does not share production state.
        let app_env = std::env::var("OPENAGENTD_ENV")
            .unwrap_or_else(|_| "production".to_string());
        // The dev identity (`OpenAgentd (dev).app`, opened from Finder with no
        // environment of its own) gets the same development state as
        // `make dev-bundled`, never the production database and agents.
        let dev_env = dev_identity_env(&app.config().identifier, |key| std::env::var_os(key).is_some());
        let app_env = dev_env
            .iter()
            .find(|(key, _)| *key == "OPENAGENTD_ENV")
            .map(|(_, value)| value.clone())
            .unwrap_or(app_env);

        // Open backend.log up-front and hand it to the child as stderr.
        // ``Stdio::from(File)`` causes the kernel to write child stderr
        // directly into the file with no intermediate buffer in our process,
        // so a crash within the first millisecond still leaves a useful
        // message on disk.  The previous design piped stderr and
        // copied bytes in a background task; if the child died before the
        // task was scheduled, ``backend.log`` ended up empty and we had
        // nothing to debug from.
        let stderr_log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&log_path)
            .with_context(|| format!("open backend log at {}", log_path.display()))?;
        // Clone the file handle so we can also append our own diagnostic
        // lines from this side (e.g. the spawn banner) without racing the
        // child for the write cursor.
        let stderr_for_child = stderr_log
            .try_clone()
            .context("clone backend log handle for child stderr")?;

        cmd.arg("--parent-pid")
            .arg(parent_pid.to_string())
            // The approval key arrives as one line on stdin (`approval.rs`).
            .arg("--approval-key-stdin")
            .env("OPENAGENTD_ENV", app_env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(stderr_for_child));
        for (key, value) in dev_env.iter().filter(|(key, _)| *key != "OPENAGENTD_ENV") {
            cmd.env(key, value);
        }

        // Windows-only: tell the child to also persist the handshake to
        // a file.  The backend's ``server serve`` checks this env var and
        // writes the JSON atomically (tmp+rename).
        #[cfg(windows)]
        if let Some(ref path) = handshake_file {
            cmd.env("OPENAGENTD_HANDSHAKE_FILE", path.as_os_str());
        }
        // The server watches the approval-key pipe for the app's close and
        // then runs its normal shutdown (Windows has no SIGTERM; see the
        // stop request in ``crates/cli/src/cmd/serve.rs``). Only the
        // desktop sets it.
        cmd.env("OPENAGENTD_STOP_ON_STDIN_CLOSE", "1");

        // Path resolution is delegated to the backend. It already
        // resolves the XDG-spec directories
        // — ~/.config/openagentd, ~/.local/share/openagentd, etc. — that
        // the CLI uses, with $OPENAGENTD_*_DIR env-var overrides for
        // anyone who wants different paths. Setting Tauri's per-app
        // app_data_dir / app_config_dir here would silently bifurcate
        // the desktop from a terminal ``agentd`` install — same
        // product, different data, different agents, different DB.
        // Keep them unified.

        #[cfg(windows)]
        {
            // ``tokio::process::Command`` exposes its own inherent
            // ``creation_flags`` on Windows; we don't need to bring the
            // ``std::os::windows::process::CommandExt`` trait into scope.
            // CREATE_NO_WINDOW | CREATE_SUSPENDED.
            //
            // ``CREATE_SUSPENDED`` is critical: it lets us attach the child
            // to our Job Object *before* it runs a single instruction. If we
            // skipped this and Tauri died between ``spawn()`` and
            // ``AssignProcessToJobObject``, the sidecar would orphan.
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            const CREATE_SUSPENDED: u32 = 0x0000_0004;
            cmd.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        }

        #[cfg_attr(not(windows), allow(unused_mut))]
        let mut child = cmd.spawn().context("spawn backend sidecar")?;

        #[cfg(windows)]
        {
            // Attach to the Job Object (kills the child on Tauri exit),
            // then resume the suspended primary thread. If anything in
            // this sequence fails we kill the child rather than leave a
            // suspended orphan.
            if let Err(e) = attach_to_job_object(&child) {
                let _ = child.start_kill();
                return Err(e.context("attach to job object"));
            }
            if let Err(e) = resume_primary_thread(&child) {
                let _ = child.start_kill();
                return Err(e.context("resume primary thread"));
            }
        }

        // Stderr was wired directly to ``backend.log`` via ``Stdio::from(File)``
        // above (see ``stderr_for_child``); there is nothing to drain here.
        // Keep ``stderr_log`` alive for the rest of this function — dropping
        // it would close one of the two duplicated file descriptors, which
        // is harmless but also pointless.  We let it drop naturally at the
        // end of ``spawn_with_desktop_token``.
        drop(stderr_log);

        Self::from_child(child, log_path, handshake_file)
    }

    fn from_child(mut child: Child, log_path: PathBuf, handshake_file: Option<PathBuf>) -> Result<Self> {
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("sidecar stdout missing"))?;
        Ok(Sidecar {
            child,
            handshake: None,
            stdout_reader: Some(BufReader::new(stdout)),
            log_path,
            stdin: None,
            handshake_file,
            unpublished: true,
        })
    }

    /// Hands the approval key to the server as one line on its stdin, then
    /// keeps the pipe open. The line fits a pipe's buffer, so this never
    /// waits on the child. A failed write drops the handle: the server sees
    /// end-of-file and, with the stop request, shuts down cleanly.
    async fn deliver_approval_key(&mut self) {
        let Some(mut stdin) = self.child.stdin.take() else {
            return;
        };
        use tokio::io::AsyncWriteExt;
        let line = crate::approval::key_line();
        match stdin.write_all(line.as_bytes()).await {
            Ok(()) => self.stdin = Some(stdin),
            Err(e) => log::warn!("sidecar approval key not delivered: {e}"),
        }
    }

    pub async fn read_handshake(&mut self, max_wait: Duration) -> Result<Handshake> {
        let reader = self
            .stdout_reader
            .take()
            .ok_or_else(|| anyhow!("stdout already consumed"))?;
        let log_path = self.log_path.clone();

        // Wrap the stdout reader in a shared Arc<Mutex<...>> so we can
        // pass it either to ``parse_task`` (which extracts the handshake
        // from a stdout line) or to the post-handshake drain task — even
        // when the file-handshake wins the race on Windows and parse_task
        // is dropped mid-await without ever spawning its own drain.
        let reader = std::sync::Arc::new(tokio::sync::Mutex::new(Some(reader)));

        let parse_log_path = log_path.clone();
        let parse_reader = reader.clone();
        let parse_task = async move {
            let mut guard = parse_reader.lock().await;
            let Some(reader) = guard.as_mut() else {
                // Drain task already took ownership — parse_task lost
                // the race, just park forever.
                std::future::pending::<()>().await;
                unreachable!();
            };
            let mut line = String::new();
            let mut line_count: u64 = 0;
            loop {
                line.clear();
                let n = reader
                    .read_line(&mut line)
                    .await
                    .context("read sidecar stdout")?;
                if n == 0 {
                    log::warn!(
                        "sidecar stdout EOF after {line_count} lines without handshake"
                    );
                    return Err(anyhow!("sidecar exited before handshake"));
                }
                line_count += 1;
                let trimmed = line.trim_end();
                // Diagnostic: log every stdout line we successfully read.
                // The Windows handshake-delivery bug (v1.22.8) manifests
                // as the child writing the handshake line but our tokio
                // reader never producing it; this log lets us tell "we
                // received non-handshake bytes but never the handshake"
                // from "we received nothing at all".
                log::info!(
                    "sidecar stdout line {line_count} ({n} bytes): {:?}",
                    redact_handshake_token(trimmed)
                );
                if !trimmed.starts_with(HANDSHAKE_PREFIX) {
                    append_log_line(&parse_log_path, trimmed).await;
                    continue;
                }
                let json = trimmed.trim_start_matches(HANDSHAKE_PREFIX);
                let hs: Handshake =
                    serde_json::from_str(json).context("parse handshake JSON")?;
                return Ok(hs);
            }
        };

        // Windows-only secondary channel: poll for the handshake file
        // the child writes via ``OPENAGENTD_HANDSHAKE_FILE``.  Races
        // against ``parse_task`` (stdout); whichever delivers first
        // wins.  This sidesteps the anonymous-pipe + tokio overlapped-I/O
        // combination that, on at least two user installs, failed to
        // deliver the stdout-piped handshake line even though the child
        // had clearly written it (verified by running the same spawn
        // command manually from PowerShell — which produced the line
        // instantly).
        #[cfg(windows)]
        let file_task = {
            let file_path = self.handshake_file.clone();
            let log_path_for_file = log_path.clone();
            async move {
                let Some(path) = file_path else {
                    std::future::pending::<()>().await;
                    unreachable!();
                };
                let mut interval = tokio::time::interval(Duration::from_millis(50));
                interval.set_missed_tick_behavior(
                    tokio::time::MissedTickBehavior::Delay,
                );
                loop {
                    interval.tick().await;
                    match tokio::fs::read_to_string(&path).await {
                        Ok(content) => {
                            let trimmed = content.trim();
                            log::info!(
                                "sidecar handshake file {} ({} bytes): {:?}",
                                path.display(),
                                content.len(),
                                redact_handshake_token(trimmed)
                            );
                            return serde_json::from_str::<Handshake>(trimmed)
                                .with_context(|| {
                                    format!(
                                        "parse handshake JSON from {}",
                                        path.display()
                                    )
                                });
                        }
                        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                            continue;
                        }
                        Err(err) => {
                            append_log_line(
                                &log_path_for_file,
                                &format!(
                                    "handshake file read error path={} error={err}",
                                    path.display()
                                ),
                            )
                            .await;
                        }
                    }
                }
            }
        };

        #[cfg(windows)]
        let race = async {
            tokio::select! {
                res = parse_task => {
                    log::info!("sidecar handshake delivered via stdout");
                    res
                }
                res = file_task => {
                    log::info!("sidecar handshake delivered via file");
                    res
                }
            }
        };

        #[cfg(not(windows))]
        let race = parse_task;

        let hs = timeout(max_wait, race)
            .await
            .map_err(|_| anyhow!("timed out waiting for handshake"))??;
        self.handshake = Some(hs.clone());

        // Drain remaining stdout into backend.log in the background.
        // On Windows when the file-handshake won the race, parse_task
        // was cancelled mid-read; we take the reader out of the shared
        // Mutex and resume draining here.  When parse_task won, it
        // released its lock cleanly and we still take ownership.
        let drain_reader = reader.clone();
        let drain_log_path = log_path.clone();
        tokio::spawn(async move {
            if let Some(reader) = drain_reader.lock().await.take() {
                pipe_lines_to_log(reader, drain_log_path).await;
            }
        });

        Ok(hs)
    }

    /// True iff the child process is still running.
    ///
    /// ``Child::id()`` is *not* a liveness check — it returns ``Some``
    /// for the lifetime of the ``Child`` struct, even after the process
    /// has exited. ``try_wait`` is the only correct probe.
    pub fn is_alive(&mut self) -> bool {
        match self.child.try_wait() {
            Ok(None) => true,     // still running
            Ok(Some(_)) => false, // exited (and reaped)
            Err(_) => false,      // can't query — treat as dead
        }
    }

    /// Exit status once the process has exited (reaping it), else `None`.
    pub fn exit_status(&mut self) -> Option<std::process::ExitStatus> {
        self.child.try_wait().ok().flatten()
    }

    pub async fn shutdown(&mut self) {
        self.shutdown_with_grace(SHUTDOWN_GRACE).await;
    }

    pub async fn shutdown_with_grace(&mut self, grace: Duration) {
        let Some(pid) = self.child.id() else {
            return;
        };
        log::info!("shutting down sidecar pid={pid}");
        #[cfg(unix)]
        {
            // SIGTERM starts the server's graceful shutdown: it finishes
            // in-flight requests and runs its shutdown steps before exiting.
            use nix::sys::signal::{kill, Signal};
            use nix::unistd::Pid;
            let _ = kill(Pid::from_raw(pid as i32), Signal::SIGTERM);
        }
        #[cfg(windows)]
        {
            // Windows has no SIGTERM equivalent: closing our end of the
            // approval-key pipe asks the server for its normal shutdown,
            // which finishes within the grace in the common case. The kill
            // after the grace and the Job Object's ``KILL_ON_JOB_CLOSE``
            // stay the backstop (an older server that does not watch the
            // pipe is killed once the grace runs out).
            drop(self.stdin.take());
        }
        match timeout(grace, self.child.wait()).await {
            Ok(Ok(status)) => log::info!("sidecar exited: {status}"),
            Ok(Err(e)) => log::warn!("sidecar wait error: {e}"),
            Err(_) => {
                log::warn!("sidecar did not exit in {grace:?}; force-killing");
                let _ = self.child.kill().await;
            }
        }
    }
}

impl crate::lifecycle::OwnedChild for Sidecar {
    fn is_alive(&mut self) -> bool {
        Sidecar::is_alive(self)
    }
    fn exit_status(&mut self) -> Option<std::process::ExitStatus> {
        Sidecar::exit_status(self)
    }
    fn published(&mut self) {
        self.unpublished = false;
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        // Normal paths shut the child down (and reap it) first, so this only
        // acts when a start was dropped mid-flight. It cannot wait; tokio
        // reaps the killed child in the background. Windows terminates it
        // the same way; it stays in the Job Object either way. The stdin
        // handle drops with it: the server sees end-of-file and, with the
        // stop request, shuts down cleanly.
        if self.unpublished && matches!(self.child.try_wait(), Ok(None)) {
            log::info!("killing the child of an abandoned sidecar start");
            let _ = self.child.start_kill();
        }
    }
}

/// Locate the bundled ``agentd`` backend binary.
fn resolve_backend_bin(sidecar_root: &Path) -> Result<PathBuf> {
    #[cfg(target_os = "windows")]
    let candidates = [
        sidecar_root.join("bin").join("agentd.exe"),
        sidecar_root.join("agentd.exe"),
    ];
    #[cfg(not(target_os = "windows"))]
    let candidates = [
        sidecar_root.join("bin").join("agentd"),
        sidecar_root.join("agentd"),
    ];
    for c in candidates.iter() {
        if c.is_file() {
            return Ok(c.clone());
        }
    }
    Err(anyhow!(
        "no agentd backend binary found in bundle (looked in: {:?})",
        candidates.iter().map(|p| p.display().to_string()).collect::<Vec<_>>()
    ))
}

/// The development state `make dev` and `make dev-bundled` share:
/// `<repo>/.openagentd/dev`, fixed when the shell is built from this checkout.
const DEV_DATA_ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../.openagentd/dev");

/// The environment the dev identity's sidecar runs with: development mode
/// and the repo's dev state, for each variable the caller has not set
/// (`is_set`). Empty for the production identity, which shares the XDG
/// state of a terminal `agentd` install.
fn dev_identity_env(identifier: &str, is_set: impl Fn(&str) -> bool) -> Vec<(&'static str, String)> {
    if !identifier.ends_with(".dev") {
        return Vec::new();
    }
    [
        ("OPENAGENTD_ENV", "development".to_string()),
        ("OPENAGENTD_DATA_DIR", format!("{DEV_DATA_ROOT}/data")),
        ("OPENAGENTD_CONFIG_DIR", format!("{DEV_DATA_ROOT}/config")),
        ("OPENAGENTD_STATE_DIR", format!("{DEV_DATA_ROOT}/state")),
        ("OPENAGENTD_CACHE_DIR", format!("{DEV_DATA_ROOT}/cache")),
        ("OPENAGENTD_WORKSPACE_DIR", format!("{DEV_DATA_ROOT}/workspace")),
    ]
    .into_iter()
    .filter(|(key, _)| !is_set(key))
    .collect()
}

/// Drop a Windows ``\\?\`` extended-length prefix from *path*, if present.
///
/// Tauri's resource resolver canonicalises paths through Windows APIs that
/// sometimes return the verbatim form (``\\?\C:\Program Files\...``).
/// ``CreateProcessW`` accepts it, but the child then sees it as its own
/// executable path, and launchers that derive paths from it have
/// mis-parsed it as a UNC share name and exited before their stderr was
/// wired up (v1.22.6): no handshake, no backend.log content.
///
/// No-op on paths without the prefix (and on macOS/Linux, where the
/// prefix never appears).
fn strip_unc_prefix(path: &Path) -> PathBuf {
    const VERBATIM: &str = r"\\?\";
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(VERBATIM) {
        // ``\\?\UNC\server\share`` is a UNC path; preserve the share form.
        if let Some(unc) = rest.strip_prefix("UNC\\") {
            return PathBuf::from(format!(r"\\{unc}"));
        }
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

/// Replace the ``token`` value in a handshake payload with a length
/// marker.
///
/// The raw handshake line is logged for delivery diagnostics (see the
/// module docs on the Windows stdout bug), but it carries the desktop
/// session bearer token — and ``desktop.log`` is a file the menu bar
/// invites users to open and share. Non-handshake lines are returned
/// unchanged.
fn redact_handshake_token(line: &str) -> String {
    const KEY: &str = "\"token\"";
    let Some(key_at) = line.find(KEY) else {
        return line.to_string();
    };
    let after_key = key_at + KEY.len();
    let Some(open_rel) = line[after_key..].find('"') else {
        return line.to_string();
    };
    let value_start = after_key + open_rel + 1;
    let Some(close_rel) = line[value_start..].find('"') else {
        return line.to_string();
    };
    let value_end = value_start + close_rel;
    format!(
        "{}<redacted {} chars>{}",
        &line[..value_start],
        value_end - value_start,
        &line[value_end..]
    )
}

async fn pipe_lines_to_log<R>(mut reader: BufReader<R>, log_path: PathBuf)
where
    R: tokio::io::AsyncRead + Unpin,
{
    use tokio::fs::OpenOptions;
    use tokio::io::AsyncWriteExt;
    let mut line = String::new();
    let Ok(mut file) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&log_path)
        .await
    else {
        return;
    };
    loop {
        line.clear();
        match reader.read_line(&mut line).await {
            Ok(0) => return,
            Ok(_) => {
                let _ = file.write_all(line.as_bytes()).await;
                let _ = file.flush().await;
            }
            Err(_) => return,
        }
    }
}

async fn append_log_line(log_path: &Path, line: &str) {
    use tokio::fs::OpenOptions;
    use tokio::io::AsyncWriteExt;
    if let Ok(mut f) = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .await
    {
        let _ = f.write_all(line.as_bytes()).await;
        let _ = f.write_all(b"\n").await;
    }
}

#[cfg(windows)]
fn attach_to_job_object(child: &Child) -> Result<()> {
    use once_cell::sync::OnceCell;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, SetInformationJobObject,
        JobObjectExtendedLimitInformation, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};

    // Single process-wide Job Object. ``KILL_ON_JOB_CLOSE`` means every
    // child attached here dies when Tauri exits — even on hard crash —
    // because closing the last handle to the job (which happens at
    // process teardown) terminates all members.
    //
    // ``HANDLE`` is ``*mut c_void`` under the hood and therefore not
    // ``Send`` / ``Sync`` by default — Rust has no way to know the Win32
    // kernel object behind the pointer is safe to use from any thread.
    // For a kernel job-object handle it *is* safe, so we wrap in a
    // newtype and assert it. Standard pattern for storing Win32 handles
    // in a ``static`` / ``OnceCell``.
    #[repr(transparent)]
    #[derive(Copy, Clone)]
    struct JobHandle(HANDLE);
    // SAFETY: Win32 job-object handles are kernel objects; the userland
    // pointer is just an opaque token whose dereferences happen inside
    // the kernel and are thread-safe by contract.
    unsafe impl Send for JobHandle {}
    unsafe impl Sync for JobHandle {}

    static JOB: OnceCell<JobHandle> = OnceCell::new();

    let job = JOB.get_or_try_init::<_, anyhow::Error>(|| unsafe {
        let h = CreateJobObjectW(None, None)?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            h,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )?;
        Ok(JobHandle(h))
    })?;

    let pid = child.id().ok_or_else(|| anyhow!("child pid missing"))?;
    unsafe {
        let process = OpenProcess(PROCESS_TERMINATE | PROCESS_SET_QUOTA, false, pid)?;
        AssignProcessToJobObject(job.0, process)?;
    }
    Ok(())
}

/// Resume the primary thread of a process spawned with ``CREATE_SUSPENDED``.
///
/// We snapshot the system's thread list and find the first thread whose
/// owner PID matches the child. That's deterministically the primary
/// thread because the child hasn't run yet (it's suspended) so it cannot
/// have created any secondary threads.
#[cfg(windows)]
fn resume_primary_thread(child: &Child) -> Result<()> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD, THREADENTRY32,
    };
    use windows::Win32::System::Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME};

    let pid = child.id().ok_or_else(|| anyhow!("child pid missing"))?;

    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0)
            .context("CreateToolhelp32Snapshot")?;
        let mut entry = THREADENTRY32 {
            dwSize: std::mem::size_of::<THREADENTRY32>() as u32,
            ..Default::default()
        };
        if Thread32First(snap, &mut entry).is_err() {
            let _ = CloseHandle(snap);
            return Err(anyhow!("Thread32First returned no threads"));
        }
        loop {
            if entry.th32OwnerProcessID == pid {
                let thread = OpenThread(THREAD_SUSPEND_RESUME, false, entry.th32ThreadID)
                    .context("OpenThread")?;
                let prev_count = ResumeThread(thread);
                let _ = CloseHandle(thread);
                let _ = CloseHandle(snap);
                if prev_count == u32::MAX {
                    return Err(anyhow!("ResumeThread failed"));
                }
                return Ok(());
            }
            if Thread32Next(snap, &mut entry).is_err() {
                let _ = CloseHandle(snap);
                return Err(anyhow!("no thread found for pid {}", pid));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{
        dev_identity_env, redact_handshake_token, rotate_backend_log, strip_unc_prefix, DEV_DATA_ROOT,
        MAX_BACKEND_LOG_BYTES,
    };
    use std::path::{Path, PathBuf};

    #[test]
    fn the_dev_app_runs_its_sidecar_on_the_repos_dev_state() {
        let env = dev_identity_env("com.openagentd.desktop.dev", |_| false);
        let get = |key: &str| env.iter().find(|(k, _)| *k == key).map(|(_, v)| v.clone());
        assert_eq!(get("OPENAGENTD_ENV").as_deref(), Some("development"));
        assert_eq!(get("OPENAGENTD_DATA_DIR"), Some(format!("{DEV_DATA_ROOT}/data")));
        assert_eq!(get("OPENAGENTD_WORKSPACE_DIR"), Some(format!("{DEV_DATA_ROOT}/workspace")));
        assert_eq!(env.len(), 6);
        // What the caller set (make dev-bundled, or a hand-picked dir) wins.
        let set = dev_identity_env("com.openagentd.desktop.dev", |key| key == "OPENAGENTD_DATA_DIR");
        assert!(set.iter().all(|(k, _)| *k != "OPENAGENTD_DATA_DIR"));
        // The production app keeps production state.
        assert!(dev_identity_env("com.openagentd.desktop", |_| false).is_empty());
    }

    // ``strip_unc_prefix`` is pure string manipulation, so these run on
    // every platform — the v1.22.6 regression (verbatim ``\\?\`` path
    // handed to the sidecar .exe, which mis-parsed it and died silently)
    // is guarded even by macOS/Linux CI.

    #[test]
    fn strip_local_path_verbatim_prefix() {
        let stripped = strip_unc_prefix(Path::new(r"\\?\C:\Program Files\OpenAgentd\openagentd.exe"));
        assert_eq!(
            stripped,
            PathBuf::from(r"C:\Program Files\OpenAgentd\openagentd.exe")
        );
    }

    #[test]
    fn strip_unc_share_verbatim_prefix() {
        let stripped = strip_unc_prefix(Path::new(r"\\?\UNC\server\share\openagentd.exe"));
        assert_eq!(stripped, PathBuf::from(r"\\server\share\openagentd.exe"));
    }

    #[test]
    fn unprefixed_local_path_is_unchanged() {
        let p = Path::new(r"C:\Program Files\OpenAgentd\openagentd.exe");
        assert_eq!(strip_unc_prefix(p), p.to_path_buf());
    }

    #[test]
    fn unprefixed_unc_path_is_unchanged() {
        let p = Path::new(r"\\server\share\openagentd.exe");
        assert_eq!(strip_unc_prefix(p), p.to_path_buf());
    }

    // ``redact_handshake_token`` guards a live secret leak: the handshake
    // line is logged verbatim for delivery diagnostics, and it carries the
    // desktop session bearer token.

    #[test]
    fn handshake_line_token_is_replaced_with_a_length_marker() {
        let line = r#"OPENAGENTD_HANDSHAKE {"port": 58255, "pid": 87612, "version": "1.133.0", "token": "oKffFTEMoFrCAdyNwZYnThXkVdzMKmI9lMpsR2nfB4o"}"#;

        let redacted = redact_handshake_token(line);

        assert!(!redacted.contains("oKffFTEMoFrCAdyNwZYnThXkVdzMKmI9lMpsR2nfB4o"));
        assert!(redacted.contains("<redacted 43 chars>"));
        // Everything else stays intact — the diagnostic value is the port,
        // pid and version, not the secret.
        assert!(redacted.contains("\"port\": 58255"));
        assert!(redacted.contains("\"version\": \"1.133.0\""));
    }

    #[test]
    fn handshake_without_space_after_the_colon_is_redacted() {
        let redacted = redact_handshake_token(r#"{"token":"abc123"}"#);

        assert_eq!(redacted, r#"{"token":"<redacted 6 chars>"}"#);
    }

    #[test]
    fn ordinary_stdout_lines_are_left_alone() {
        let line = "INFO server listening on http://127.0.0.1:58255";

        assert_eq!(redact_handshake_token(line), line);
    }

    #[test]
    fn truncated_handshake_line_is_left_alone() {
        // A partially-written line must not panic on slicing.
        assert_eq!(
            redact_handshake_token(r#"{"port": 1, "token"#),
            r#"{"port": 1, "token"#
        );
        assert_eq!(
            redact_handshake_token(r#"{"token": "unterminated"#),
            r#"{"token": "unterminated"#
        );
    }

    // ``rotate_backend_log`` bounds a file the sidecar appends to directly.
    // A production ``backend.log`` reached 12.6 MB with no rotation at all.

    #[test]
    fn an_oversized_backend_log_is_rolled_to_one_previous_generation() {
        let dir = tempfile::tempdir().expect("create log dir");
        let log = dir.path().join("backend.log");
        std::fs::write(&log, vec![b'x'; MAX_BACKEND_LOG_BYTES as usize + 1])
            .expect("write oversized log");

        rotate_backend_log(&log);

        assert!(!log.exists(), "the oversized log is moved aside");
        assert!(dir.path().join("backend.log.1").exists());
    }

    #[test]
    fn a_small_backend_log_is_left_in_place() {
        let dir = tempfile::tempdir().expect("create log dir");
        let log = dir.path().join("backend.log");
        std::fs::write(&log, b"recent traceback").expect("write small log");

        rotate_backend_log(&log);

        assert_eq!(std::fs::read(&log).expect("log still readable"), b"recent traceback");
        assert!(!dir.path().join("backend.log.1").exists());
    }

    #[test]
    fn a_missing_backend_log_is_not_an_error() {
        let dir = tempfile::tempdir().expect("create log dir");

        rotate_backend_log(&dir.path().join("backend.log"));
    }
}

/// The shared attempt path against a stand-in child (`sh`), so the cleanup
/// contract is checked on real processes. POSIX only: Windows spawns
/// through `CREATE_SUSPENDED` and a Job Object, which only the app's own
/// spawn sets up.
#[cfg(all(test, unix))]
mod start_tests {
    use super::{bring_up, Sidecar, StartFailure, StartLimits};
    use crate::lifecycle::OwnedChild;
    use std::future::pending;
    use std::process::Stdio;
    use std::time::{Duration, Instant};
    use tokio::process::Command;

    const QUICK: StartLimits = StartLimits {
        handshake: Duration::from_secs(5),
        health_attempts: 2,
        health_delay: Duration::from_millis(10),
    };

    fn stand_in(script: &str, log_dir: &std::path::Path) -> (Sidecar, u32) {
        let child = Command::new("/bin/sh")
            .arg("-c")
            .arg(script)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn stand-in");
        let pid = child.id().expect("pid");
        let sidecar = Sidecar::from_child(child, log_dir.join("backend.log"), None).expect("sidecar");
        (sidecar, pid)
    }

    /// The pid no longer names a process (reaped, not a zombie we own).
    fn gone(pid: u32) -> bool {
        use nix::sys::signal::kill;
        use nix::unistd::Pid;
        kill(Pid::from_raw(pid as i32), None).is_err()
    }

    /// The pid no longer runs: gone, or killed and awaiting tokio's
    /// background reaping (a zombie). Polls, since that reaping is async.
    async fn stops_running(pid: u32) -> bool {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            let state = std::process::Command::new("ps")
                .args(["-o", "stat=", "-p", &pid.to_string()])
                .output()
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .unwrap_or_default();
            if gone(pid) || state.is_empty() || state.starts_with('Z') {
                return true;
            }
            if Instant::now() > deadline {
                return false;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// A loopback port with nothing listening on it.
    fn closed_port() -> u16 {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        listener.local_addr().expect("addr").port()
    }

    /// A stand-in that hands over a port whose health check never answers:
    /// the test's listener accepts the request and stays silent.
    fn hanging_health(dir: &std::path::Path) -> (Sidecar, u32, std::net::TcpListener) {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let script = format!(
            r#"echo 'OPENAGENTD_HANDSHAKE {{"port":{port},"pid":1,"version":"t","token":"x"}}'; exec sleep 30"#
        );
        let (sidecar, pid) = stand_in(&script, dir);
        (sidecar, pid, listener)
    }

    /// Wait until the attempt's health request arrives; the returned
    /// connection is held open and never answered.
    async fn health_request(listener: std::net::TcpListener) -> std::net::TcpStream {
        tokio::task::spawn_blocking(move || listener.accept().expect("health request").0)
            .await
            .expect("accept task")
    }

    const SLOW_HEALTH: StartLimits = StartLimits {
        handshake: Duration::from_secs(5),
        health_attempts: 1000,
        health_delay: Duration::from_millis(50),
    };

    #[tokio::test]
    async fn a_handshake_without_health_is_not_ready_and_the_child_is_reaped() {
        let dir = tempfile::tempdir().expect("log dir");
        let port = closed_port();
        let script = format!(
            r#"echo 'OPENAGENTD_HANDSHAKE {{"port":{port},"pid":1,"version":"t","token":"x"}}'; exec sleep 30"#
        );
        let (sidecar, pid) = stand_in(&script, dir.path());

        let result = bring_up(sidecar, &QUICK, pending()).await;

        assert!(matches!(result, Err(StartFailure::Health(_))), "health failed, so not ready");
        assert!(gone(pid), "the attempt's child is shut down before the failure is returned");
    }

    #[tokio::test]
    async fn a_child_that_exits_before_its_handshake_fails_the_attempt() {
        let dir = tempfile::tempdir().expect("log dir");
        let (sidecar, pid) = stand_in("echo booting; exit 3", dir.path());

        let result = bring_up(sidecar, &QUICK, pending()).await;

        let Err(StartFailure::Handshake(e)) = result else { panic!("expected a handshake failure") };
        assert!(format!("{e:#}").contains("exited before handshake"));
        assert!(gone(pid));
    }

    #[tokio::test]
    async fn a_silent_child_is_reaped_when_the_handshake_times_out() {
        let dir = tempfile::tempdir().expect("log dir");
        let (sidecar, pid) = stand_in("exec sleep 30", dir.path());
        let limits = StartLimits { handshake: Duration::from_millis(100), ..QUICK };

        let result = bring_up(sidecar, &limits, pending()).await;

        assert!(matches!(result, Err(StartFailure::Handshake(_))));
        assert!(gone(pid));
    }

    #[tokio::test]
    async fn a_stop_during_the_health_wait_shuts_the_child_down_at_once() {
        let dir = tempfile::tempdir().expect("log dir");
        let (sidecar, pid, listener) = hanging_health(dir.path());
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let start = tokio::spawn(async move {
            bring_up(sidecar, &SLOW_HEALTH, async move {
                let _ = stopped.await;
            })
            .await
        });

        // The handshake is in and the health request is waiting on us.
        let _held = health_request(listener).await;
        stop.send(()).expect("start still running");
        let result = tokio::time::timeout(Duration::from_secs(5), start)
            .await
            .expect("the stop ends the start without waiting out the health budget")
            .expect("start task");

        assert!(matches!(result, Ok(None)), "superseded, not ready and not failed");
        assert!(gone(pid), "the child is shut down and reaped before the result");
    }

    #[tokio::test]
    async fn an_aborted_start_kills_its_child() {
        let dir = tempfile::tempdir().expect("log dir");
        let (sidecar, pid, listener) = hanging_health(dir.path());
        let start = tokio::spawn(async move { bring_up(sidecar, &SLOW_HEALTH, pending()).await });

        let _held = health_request(listener).await;
        start.abort();
        // `Ready` holds the backend's auth token, so it has no Debug impl.
        assert!(matches!(start.await, Err(e) if e.is_cancelled()));

        assert!(stops_running(pid).await, "dropping the attempt does not leave its child running");
    }

    #[tokio::test]
    async fn an_aborted_start_before_the_handshake_kills_its_child() {
        let dir = tempfile::tempdir().expect("log dir");
        let (sidecar, pid) = stand_in("exec sleep 30", dir.path());
        let mut start = Box::pin(bring_up(sidecar, &SLOW_HEALTH, pending()));
        assert!(futures_poll_once(&mut start).await, "still waiting for the handshake");

        drop(start);

        assert!(stops_running(pid).await);
    }

    #[tokio::test]
    async fn a_published_child_outlives_its_handle() {
        let dir = tempfile::tempdir().expect("log dir");
        let (mut sidecar, pid) = stand_in("exec sleep 30", dir.path());
        sidecar.published();

        drop(sidecar);

        assert!(!gone(pid), "only the platform backstops or a shutdown end a published child");
        let _ = nix::sys::signal::kill(nix::unistd::Pid::from_raw(pid as i32), nix::sys::signal::Signal::SIGKILL);
    }

    /// Poll `fut` once; true while it is still pending.
    async fn futures_poll_once<F: std::future::Future + Unpin>(fut: &mut F) -> bool {
        tokio::time::timeout(Duration::ZERO, fut).await.is_err()
    }

    #[test]
    fn launch_failures_keep_their_recovery_screen_wording() {
        let e = || anyhow::anyhow!("boom");
        assert_eq!(StartFailure::Spawn(e()).startup_message(), "Sidecar unavailable: boom");
        assert_eq!(StartFailure::Handshake(e()).startup_message(), "Sidecar handshake failed: boom");
        assert_eq!(StartFailure::Health(e()).startup_message(), "Sidecar health check failed: boom");
        assert_eq!(StartFailure::Health(e()).to_string(), "boom");
    }
}


