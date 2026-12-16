//! The background server's pid file against the real binary: `server stop`
//! signals only the process the file can vouch for, and the daemon records
//! itself and removes the record when it shuts down.
#![cfg(unix)]

use crate::common;

use std::path::Path;
use std::process::{Command, Output, Stdio};
use std::time::{Duration, Instant};

fn agentd(root: &Path, args: &[&str]) -> Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_agentd"));
    cmd.args(args).current_dir(root).stdin(Stdio::null());
    common::sandbox_cli(&mut cmd, root);
    cmd.output().expect("run agentd")
}

fn text(o: &Output) -> String {
    format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr))
}

fn pid_file(root: &Path) -> std::path::PathBuf {
    root.join("state/openagentd.pid")
}

fn write_pid_file(root: &Path, content: &str) {
    std::fs::create_dir_all(root.join("state")).unwrap();
    std::fs::write(pid_file(root), content).unwrap();
}

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// After a crash or a reboot the file can name a pid that now belongs to
/// someone else; `stop` used to SIGTERM (then SIGKILL) whatever ran there.
#[test]
fn stop_leaves_alone_a_process_the_pid_file_cannot_vouch_for() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let mut stranger = Command::new("sleep").arg("30").spawn().unwrap();
    let pid = stranger.id();
    for content in [
        // A record without a start time, for a process that is no agentd.
        format!("pid={pid} state=running\n"),
        // A record whose start time is not that process's.
        format!("pid={pid} start=1 state=running\n"),
    ] {
        write_pid_file(root, &content);
        let o = agentd(root, &["server", "stop"]);
        assert!(o.status.success(), "{}", text(&o));
        assert!(text(&o).contains("not running"), "{content:?}: {}", text(&o));
        assert!(stranger.try_wait().unwrap().is_none(), "{content:?}: stop signalled an unrelated process");
        assert!(!pid_file(root).exists(), "{content:?}: the stale record is removed");
        let o = agentd(root, &["server", "status"]);
        assert!(text(&o).contains("stopped"), "{content:?}: {}", text(&o));
    }
    stranger.kill().unwrap();
    stranger.wait().unwrap();
}

#[test]
fn the_daemon_records_itself_and_removes_the_record_when_it_shuts_down() {
    let root = tempfile::tempdir().unwrap();
    let root = root.path();
    let port = common::free_port().to_string();
    let o = agentd(root, &["server", "start", "--port", &port]);
    assert!(o.status.success(), "{}", text(&o));
    let record = std::fs::read_to_string(pid_file(root)).unwrap();
    assert!(record.contains(" start=") && record.contains("state=running"), "{record:?}");
    let pid: i32 = record.split_whitespace().find_map(|w| w.strip_prefix("pid=")).and_then(|p| p.parse().ok()).expect("a pid");
    let _cleanup = KillOnDrop(pid);

    let o = agentd(root, &["server", "status", "--port", &port]);
    assert!(text(&o).contains(&format!("pid {pid}")), "{}", text(&o));

    // Stopped from outside the CLI (a person's `kill`, a service manager).
    nix::sys::signal::kill(nix::unistd::Pid::from_raw(pid), nix::sys::signal::Signal::SIGTERM).unwrap();
    wait_until("the daemon to remove its record", || !pid_file(root).exists());
    let o = agentd(root, &["server", "status", "--port", &port]);
    assert!(text(&o).contains("stopped"), "{}", text(&o));
}

/// Ends the daemon if an assertion fails before the test stops it.
struct KillOnDrop(i32);

impl Drop for KillOnDrop {
    fn drop(&mut self) {
        if std::thread::panicking() {
            let _ = nix::sys::signal::kill(nix::unistd::Pid::from_raw(self.0), nix::sys::signal::Signal::SIGKILL);
        }
    }
}
