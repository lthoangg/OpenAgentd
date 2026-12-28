//! `agentd server serve`: the foreground server. The desktop sidecar,
//! `make run`, and the `server start` daemon all run this.

use crate::cli::ServeArgs;
use crate::cmd::server::DAEMON_ENV;
use appv3_api::{create_app, AppState, ConnInfo, NoDelayTcpListener, Policy};
use serde_json::json;
use std::io::Write;
use std::sync::OnceLock;
use tokio::sync::Notify;

/// How long open requests may take to finish once the server is asked to
/// quit. The sessions stop after this, and whoever asked kills the server
/// 5 s after asking, so most of that time is theirs.
const REQUEST_DRAIN: std::time::Duration = std::time::Duration::from_secs(1);

/// The desktop app's stop request. With it set, closing the server's stdin
/// — the approval-key pipe the desktop holds open — asks for the normal
/// graceful shutdown, so Windows gets a clean stop instead of a kill
/// (Windows has no SIGTERM). Only the desktop sets it, together with
/// `--approval-key-stdin`: a server started by a person in a terminal, by
/// a service manager, or with stdin closed never stops because of it.
const STOP_ON_STDIN_CLOSE_ENV: &str = "OPENAGENTD_STOP_ON_STDIN_CLOSE";

/// Whether the server watches its stdin for the desktop's close. Only with
/// the desktop's own stop request and its approval-key pipe: the key read
/// then leaves a close-on-exec copy of the pipe for the watcher, and no
/// child inherits it.
fn stdin_close_watch_requested(args: &crate::cli::ServeArgs, stop_on_stdin_close: bool) -> bool {
    stop_on_stdin_close && args.approval_key_stdin
}

/// Reads the watched stdin until the desktop closes its end; false when
/// there is nothing to watch or the read fails (the platform backstops —
/// `--parent-pid`, the desktop's kill — remain).
#[cfg(unix)]
fn wait_for_stdin_close(pipe: Option<std::fs::File>) -> bool {
    use std::io::Read;
    let Some(mut file) = pipe else { return false };
    let mut buf = [0u8; 256];
    loop {
        match file.read(&mut buf) {
            Ok(0) => return true,
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return false,
        }
    }
}

/// The Windows path: the process stdin handle, drained past the approval
/// key and kept open by the desktop until it asks for the stop.
#[cfg(not(unix))]
fn wait_for_stdin_close(_pipe: Option<std::fs::File>) -> bool {
    use std::io::Read;
    let mut stdin = std::io::stdin();
    let mut buf = [0u8; 256];
    loop {
        match stdin.read(&mut buf) {
            Ok(0) => return true,
            Ok(_) => {}
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => return false,
        }
    }
}

/// Asks for the graceful shutdown when the desktop closes its end of the
/// stdin pipe. The approval key was read before this thread starts, so the
/// watcher never sees it; whatever else arrives is dropped.
fn start_stdin_close_watch(pipe: Option<std::fs::File>) {
    std::thread::Builder::new()
        .name("stdin-watch".into())
        .spawn(move || {
            if !wait_for_stdin_close(pipe) {
                return;
            }
            eprintln!("stdin-watch: the desktop closed its end of stdin; shutting down");
            parent_gone().notify_one();
            // The desktop kills a server that outlives its grace; this is
            // the backstop for a shutdown that hangs.
            std::thread::sleep(std::time::Duration::from_secs(15));
            std::process::exit(1);
        })
        .expect("spawn stdin watch");
}

/// A close-on-exec copy of the process's stdin pipe, made before the
/// approval-key read points fd 0 at `/dev/null`. Only a pipe is watched:
/// `/dev/null`, a terminal or a closed descriptor answer end-of-file at
/// once and must never stop the server. `None` when there is nothing to
/// watch; the desktop's kill remains the stop.
#[cfg(unix)]
#[allow(unsafe_code)]
fn duplicate_stdin() -> Option<std::fs::File> {
    use std::os::fd::{FromRawFd, OwnedFd};
    let mut stat: libc::stat = unsafe { std::mem::zeroed() };
    // SAFETY: fd 0 is open for the life of the process.
    if unsafe { libc::fstat(0, &mut stat) } != 0 {
        return None;
    }
    if stat.st_mode & libc::S_IFMT != libc::S_IFIFO {
        return None;
    }
    // SAFETY: fd 0 is open; `dup` returns a new descriptor for the same
    // pipe.
    let fd = unsafe { libc::dup(0) };
    if fd < 0 {
        return None;
    }
    // SAFETY: the fresh descriptor; close-on-exec keeps every child the
    // server starts from inheriting the pipe. A failure here would leave
    // it inheritable, so the copy is closed instead.
    if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
        unsafe { libc::close(fd) };
        return None;
    }
    // SAFETY: `fd` is a valid descriptor this process owns; `OwnedFd`
    // takes ownership and closes it when dropped.
    Some(unsafe { std::fs::File::from(OwnedFd::from_raw_fd(fd)) })
}

/// Stops `CreateProcess` from implicitly handing the desktop's stdin pipe to
/// the server's children on Windows: `bInheritHandles` duplicates every
/// inheritable handle, and clearing this flag takes the pipe's out of that
/// set. It does not stop a child explicitly given the handle — Rust's
/// `Command::spawn` with stdin unset passes the parent's stdin handle as
/// inheritable whatever this flag says — so callers that must not hold the
/// pipe pass `Stdio::null()` themselves. The watcher keeps reading; the flag
/// governs only `CreateProcess` inheritance.
#[cfg(windows)]
#[allow(unsafe_code)]
fn make_stdin_non_inheritable() {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{SetHandleInformation, HANDLE_FLAG_INHERIT};
    // SAFETY: the process's own stdin handle; clearing the inherit flag
    // affects child processes, not this process's reads.
    unsafe {
        SetHandleInformation(std::io::stdin().as_raw_handle() as _, HANDLE_FLAG_INHERIT, 0);
    }
}

/// stderr at `OPENAGENTD_LOG_LEVEL`, `app.log` at `OPENAGENTD_FILE_LOG_LEVEL`. The daemon's stderr
/// is appended to `app.log` too, so it keeps log records off stderr (the
/// file sink already has them) and only stray output such as a fatal
/// error lands there.
fn init_logging(daemon: bool) {
    let file_level = appv3_core::settings().file_log_level.clone();
    let stderr_level = if daemon { "CRITICAL" } else { appv3_core::settings().log_level.as_str() };
    crate::logging::setup(stderr_level, &file_level, true);
    crate::logging::install_panic_hook();
}

/// Shutdown request from the parent-watch thread. A stored permit, so it
/// also works if the parent dies before the server awaits it.
fn parent_gone() -> &'static Notify {
    static N: OnceLock<Notify> = OnceLock::new();
    N.get_or_init(Notify::new)
}

/// Shut down gracefully when the parent dies, and exit hard if shutdown has
/// not finished within the grace period. Waits on the kernel's exit
/// notification; polls only where that isn't available.
fn start_parent_watch(parent: i32) {
    std::thread::Builder::new()
        .name("parent-watch".into())
        .spawn(move || {
            if crate::paths::wait_pid_exit(parent).is_none() {
                while crate::paths::pid_alive(parent) {
                    std::thread::sleep(std::time::Duration::from_millis(500));
                }
            }
            eprintln!("parent-watch: parent pid {parent} no longer alive; shutting down");
            parent_gone().notify_one();
            std::thread::sleep(std::time::Duration::from_secs(15));
            std::process::exit(1);
        })
        .expect("spawn parent watch");
}

fn emit_handshake(port: u16, token: Option<&str>, handshake_file: Option<&str>) {
    let mut payload = json!({"port": port, "pid": std::process::id(), "version": appv3_core::VERSION});
    if let Some(t) = token {
        payload["token"] = json!(t);
    }
    let line = appv3_core::pyjson::dumps(&payload);
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "OPENAGENTD_HANDSHAKE {line}");
    let _ = out.flush();
    if let Some(path) = handshake_file {
        let tmp = format!("{path}.tmp");
        let res = std::fs::write(&tmp, &line).and_then(|_| std::fs::rename(&tmp, path));
        if let Err(e) = res {
            eprintln!("handshake file write failed path={path} error={e}");
        }
    }
}

/// Resolves on SIGTERM, Ctrl-C, or the parent's exit. The handlers are
/// installed by the call, not by the first poll: axum polls the shutdown
/// future from a task it spawns, and a signal arriving before that task
/// first runs would kill the process with nothing shut down.
#[cfg(unix)]
fn shutdown_signal() -> impl std::future::Future<Output = ()> {
    use tokio::signal::unix::{signal, SignalKind};
    let mut term = signal(SignalKind::terminate()).expect("sigterm handler");
    let mut interrupt = signal(SignalKind::interrupt()).expect("sigint handler");
    async move {
        tokio::select! {
            _ = interrupt.recv() => {}
            _ = term.recv() => {}
            _ = parent_gone().notified() => {}
        }
    }
}

/// Resolves on Ctrl-C or the parent's exit.
#[cfg(not(unix))]
async fn shutdown_signal() {
    let parent = parent_gone().notified();
    tokio::select! {
        _ = tokio::signal::ctrl_c() => {}
        _ = parent => {}
    }
}

pub fn serve(args: &ServeArgs) -> anyhow::Result<()> {
    // First, before any thread exists: the desktop's stop request (read and
    // dropped from the environment), its approval key, then stdin is
    // detached — on Unix pointed at /dev/null, on Windows stripped of its
    // inherit flag. With the stop request, a close-on-exec copy of the pipe
    // is kept for the watcher started after the key read.
    let stop_on_stdin_close = std::env::var_os(STOP_ON_STDIN_CLOSE_ENV).is_some_and(|value| value == "1");
    std::env::remove_var(STOP_ON_STDIN_CLOSE_ENV);
    #[cfg(unix)]
    let stdin_copy = stdin_close_watch_requested(args, stop_on_stdin_close).then(duplicate_stdin).flatten();
    let approval_key = args.approval_key_stdin.then(appv3_api::cloud::approval::read_key_from_stdin);
    if stdin_close_watch_requested(args, stop_on_stdin_close) {
        #[cfg(windows)]
        make_stdin_non_inheritable();
        #[cfg(unix)]
        start_stdin_close_watch(stdin_copy);
        #[cfg(not(unix))]
        start_stdin_close_watch(None);
    }
    // The desktop shell captures stderr into backend.log, and this line
    // marks the sidecar start there. The `server start` daemon skips it.
    let daemon = std::env::var_os(DAEMON_ENV).is_some();
    if !daemon {
        eprintln!("agentd: sidecar bootstrap");
    }
    std::env::remove_var(DAEMON_ENV);
    let host = args.host.clone();
    let port = args.port;
    // Token must be in env before the middleware policy is built.
    let token = if args.generate_token {
        let t = appv3_api::util::token_urlsafe();
        std::env::set_var("OPENAGENTD_DESKTOP_TOKEN", &t);
        Some(t)
    } else {
        std::env::var("OPENAGENTD_DESKTOP_TOKEN").ok().filter(|t| !t.is_empty())
    };
    appv3_core::env::init_env();
    let has_auth =
        token.is_some() || std::env::var("OPENAGENTD_ACCESS_KEY").is_ok_and(|v| !v.is_empty()) || crate::net::server_settings()?.access_key.is_some_and(|k| !k.is_empty());
    crate::net::require_loopback_or_auth(&host, has_auth)?;
    appv3_core::env::load_config_env(&appv3_core::settings().config_dir);
    appv3_core::credentials::enable_shared_cooldowns();
    init_logging(daemon);
    for n in appv3_core::env::env_notices() {
        tracing::warn!("env_notice {n}");
    }
    appv3_providers::credentials_migration::warn_ignored_dotenv_credentials();
    if let Some(p) = args.parent_pid {
        start_parent_watch(p);
    }
    let handshake = args.handshake;
    // Read the token and handshake path, then drop them from the process
    // environment before any thread or child process can inherit them.
    let policy = Policy::from_env();
    // A key already set through config or the environment stays accepted,
    // but a short one is weak: warn once at startup, naming the generator
    // and never the key itself.
    let configured_key = appv3_core::auth::configured_access_token();
    if !configured_key.is_empty() && configured_key.chars().count() < 16 {
        tracing::warn!("access_key_short: generate a new one with `openssl rand -hex 16`");
    }
    let handshake_file = std::env::var(appv3_core::auth::HANDSHAKE_FILE_ENV).ok().filter(|p| !p.is_empty());
    // The update API needs to know who can start this server again, and the
    // env access key the scrub below removes (the restart must present it).
    use appv3_api::routes::server_update::{set_launch, Launch, LaunchKind};
    set_launch(Launch {
        kind: LaunchKind::new(
            daemon,
            args.generate_token || args.parent_pid.is_some() || token.is_some(),
            // Set by a desktop app that installs its own updates (macOS, Windows).
            std::env::var("OPENAGENTD_DESKTOP_UPDATES").is_ok_and(|v| v == "1"),
        ),
        access_key: std::env::var(appv3_core::auth::ACCESS_KEY_ENV).ok().filter(|k| !k.is_empty()),
    });
    appv3_core::auth::scrub_child_env_secrets();
    // Everything this server starts may be driven by an agent.
    appv3_core::auth::mark_agent_process();
    match approval_key {
        Some(Some(key)) => appv3_api::cloud::approval::install_key(key),
        Some(None) => tracing::warn!("cloud_approval_key_missing"),
        None => {}
    }

    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    rt.block_on(async move {
        let s = appv3_core::settings();
        // Runs the migrations too.
        let pool = appv3_db::pool::create_pool(&s.database_path).await?;
        appv3_api::startup::startup(&pool).await?;

        let app = create_app(AppState { pool: pool.clone() }, policy.clone());
        let listener = tokio::net::TcpListener::bind((host.as_str(), port)).await?;
        let port = listener.local_addr()?.port();
        tracing::info!("server_listening host={} port={}", host, port);
        // The `server start` daemon vouches for itself in the pid file once
        // it listens (`server_process`).
        if daemon {
            if let Err(e) = crate::server_process::write(std::process::id(), crate::server_process::Phase::Running) {
                tracing::warn!("pid_file_write_failed error={e}");
            }
        }
        // A preview must never proxy back to this API from loopback.
        appv3_preview::block_port(port);
        // OpenAgentd Cloud serves relay streams with this router, in-process.
        appv3_api::cloud::install(app.clone(), port);
        // The desktop shell can open a LAN listener on demand ("Network access").
        if token.is_some() {
            appv3_api::network_access::install(app.clone(), policy, port);
        }
        // Before the handshake: whoever reads it may signal straight away.
        let shutdown = shutdown_signal();
        if handshake {
            emit_handshake(port, token.as_deref(), handshake_file.as_deref());
        }
        // SSE streams never finish on their own, so end them as soon as the
        // signal arrives (sse-starlette does the same); the timeout only
        // bounds requests that are still running.
        let (tx, mut rx) = tokio::sync::watch::channel(false);
        let server = axum::serve(NoDelayTcpListener(listener), app.into_make_service_with_connect_info::<ConnInfo>()).with_graceful_shutdown(async move {
            shutdown.await;
            tracing::info!("server_shutdown_requested");
            appv3_api::network_access::shutdown().await;
            appv3_api::startup::close_event_streams();
            let _ = tx.send(true);
        });
        tokio::select! {
            r = server => r?,
            _ = async {
                let _ = rx.wait_for(|v| *v).await;
                tokio::time::sleep(REQUEST_DRAIN).await;
            } => tracing::info!("graceful_shutdown_timeout"),
        }
        appv3_api::startup::shutdown().await;
        appv3_db::close_pool(&pool).await;
        if daemon {
            crate::server_process::clear_own();
        }
        anyhow::Ok(())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(approval_key_stdin: bool) -> ServeArgs {
        ServeArgs { host: "127.0.0.1".into(), port: 0, handshake: false, generate_token: false, parent_pid: None, approval_key_stdin }
    }

    #[test]
    fn the_desktop_stop_request_watches_stdin_only_with_its_own_pipe() {
        assert!(stdin_close_watch_requested(&args(true), true));
        assert!(!stdin_close_watch_requested(&args(false), true), "without the approval-key pipe there is nothing to watch");
        assert!(!stdin_close_watch_requested(&args(true), false), "a terminal, a service manager or a plain start never stops on input close");
        assert!(!stdin_close_watch_requested(&args(false), false));
    }
}
