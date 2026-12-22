//! The tests of `sidecar.rs` against a stand-in child (`sh`), so the cleanup
//! contract is checked on real processes. POSIX only: Windows spawns
//! through `CREATE_SUSPENDED` and a Job Object, which only the app's own
//! spawn sets up.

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
