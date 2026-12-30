//! `agentd upgrade`: get the new version ready, stop the server, swap, start
//! it again. Homebrew installs run `brew upgrade`; every other install updates
//! itself from the GitHub release archives (`self_update`).
//!
//! The server runs until the new version is downloaded and checked, so a slow
//! or failed download never takes it down. When the new version's server does
//! not start, the old version is put back and started. Homebrew keeps its own
//! versions, so there a release that does not start is only reported.
//!
//! `--from-server` is the server's update API (`/api/server/update`) asking:
//! the first stage starts a second one outside the server's process tree
//! (which `server stop` may end) and exits; the second waits for the API's
//! answer to go out, upgrades, starts the server and waits for it, and records
//! the outcome in `upgrade-status.json` for the server that comes back.

use crate::cli::UpgradeArgs;
use crate::cmd::self_update::{self, Installed, Prepared, Staged};
use crate::ui::{self, bold, dim};
use anyhow::{Context, Result};
use appv3_core::release::{self, InstallMethod};
use appv3_core::update_run::{self, RunEvent};
use appv3_core::which::which;
use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode, Stdio};
use std::time::Duration;

/// What one upgrade did.
struct Report {
    from: String,
    /// The version installed now (`from` when already up to date).
    to: Option<String>,
    ok: bool,
    message: String,
}

pub fn upgrade(args: &UpgradeArgs) -> Result<ExitCode> {
    if args.from_server {
        return from_server();
    }
    let exe = release::current_exe();
    if release::is_desktop_bundled(&exe) {
        ui::header("Upgrade agentd", &format!("v{}", appv3_core::VERSION));
        ui::mark_line(&ui::idle_mark(), "This agentd ships inside the desktop app, which updates it: Settings → About OpenAgentd → Check for updates.");
        println!();
        return Ok(ExitCode::SUCCESS);
    }
    let report = run(&exe)?;
    Ok(if report.ok { ExitCode::SUCCESS } else { ExitCode::FAILURE })
}

impl Report {
    fn failed(from: &str, message: String) -> Self {
        Report { from: from.into(), to: None, ok: false, message }
    }

    fn up_to_date(from: &str) -> Self {
        ui::mark_line(&ui::ok_mark(), &format!("Already up to date  {}", dim(&format!("v{from}"))));
        Report { from: from.into(), to: Some(from.into()), ok: true, message: "Already on the latest release.".into() }
    }
}

/// A new version ready to swap in.
enum Ready {
    Brew,
    Release(Staged),
}

/// Prepare, stop (if running), swap, start again. Prints each step.
fn run(exe: &Path) -> Result<Report> {
    let from = appv3_core::VERSION.to_string();
    let method = release::install_method(exe);
    let via = if method == InstallMethod::Brew { "Homebrew" } else { "GitHub releases" };
    ui::header("Upgrade agentd", &format!("v{from} · {via}"));

    let prepared = match method {
        InstallMethod::Brew => prepare_brew(),
        _ => prepare_release(exe, &from),
    };
    let ready = match prepared {
        Ok(Some(ready)) => ready,
        Ok(None) => {
            let report = Report::up_to_date(&from);
            println!();
            return Ok(report);
        }
        Err(e) => {
            ui::mark_line(&ui::fail_mark(), &format!("Update failed: {e:#}"));
            println!();
            return Ok(Report::failed(&from, format!("{e:#}")));
        }
    };

    let was_running = crate::server_process::probe().live().is_some();
    if was_running {
        crate::cmd::server::stop_quietly()?;
        ui::mark_line(&ui::ok_mark(), "Stopped the server");
    }
    let (mut report, installed) = match ready {
        Ready::Brew => (brew_upgrade(&from)?, None),
        Ready::Release(staged) => install_release(&staged, &from),
    };
    if was_running {
        start_again(&restart_command(exe, method), installed.as_ref(), &mut report);
    }
    if let Some(installed) = installed {
        installed.finish();
    }
    if let Some(to) = report.to.as_deref().filter(|to| *to != from && report.ok) {
        ui::hint(&format!("What's new: {}", release::release_page(to)));
    }
    println!();
    Ok(report)
}

/// `server start`: `Ok` once it answers, else the exit code and what it said.
fn start_server(command: &[String]) -> std::result::Result<(), (String, String)> {
    match run_captured(command) {
        Ok((0, _)) => Ok(()),
        Ok((code, output)) => Err((format!("exit {code}"), output)),
        Err(e) => Err((format!("{e:#}"), String::new())),
    }
}

/// Start the server after the swap. A new version whose server stops while
/// starting is taken out again and the old one started.
fn start_again(command: &[String], installed: Option<&Installed>, report: &mut Report) {
    let Err((why, output)) = start_server(command) else {
        let what = if report.ok { "Server running again" } else { "Server running again on the old version" };
        ui::mark_line(&ui::ok_mark(), &format!("{what}{}", server_address()));
        return;
    };
    let new = report.to.clone().unwrap_or_else(|| report.from.clone());
    let from = report.from.clone();
    report.ok = false;
    // Not ready in time but still running: a long database upgrade must not
    // be cut off, and its server answers when it is done.
    if crate::server_process::probe().live().is_some() {
        ui::mark_line(&ui::idle_mark(), &format!("v{new} is still starting"));
        ui::next("Check it:", "agentd server status");
        report.message = format!("{} The server is still starting.", report.message);
        return;
    }
    ui::mark_line(&ui::fail_mark(), &format!("The v{new} server did not start ({why})"));
    for line in output.lines().filter(|l| !l.trim().is_empty()).take(12) {
        println!("     {}", dim(line.trim_end()));
    }
    let Some(installed) = installed else {
        ui::next("Start it:", "agentd server start");
        report.message = format!("{} The server did not start again ({why}).", report.message);
        return;
    };
    report.to = None;
    if let Err(e) = installed.undo() {
        ui::mark_line(&ui::fail_mark(), &format!("Could not put v{from} back: {e:#}"));
        report.message = format!("The v{new} server did not start, and v{from} could not be put back: {e:#}");
        return;
    }
    if start_server(command).is_ok() {
        ui::mark_line(&ui::ok_mark(), &format!("Put v{from} back; server running again{}", server_address()));
        report.message = format!("The v{new} server did not start ({why}), so v{from} is running again.");
        return;
    }
    // An older version refuses a database the newer one has upgraded. The
    // database is the user's: say where the copy is, never put it back here.
    let back = installed.redo();
    ui::mark_line(&ui::fail_mark(), &format!("v{from} did not start either"));
    ui::next("Why:", "agentd server logs");
    let copy = appv3_db::migrations::copy_before_upgrade(&appv3_core::settings().database_path);
    if copy.is_file() {
        ui::hint(&format!("The database as it was before the upgrade: {}", copy.display()));
    }
    report.message = match back {
        Ok(()) => format!("The v{new} server did not start ({why}), and v{from} did not start either. v{new} is installed; the server is stopped."),
        Err(e) => format!("Neither v{new} nor v{from} started, and v{new} could not be installed again: {e:#}"),
    };
}

/// The server's address after a "running again" line.
fn server_address() -> String {
    let addr = crate::net::server_settings().map(|cfg| crate::net::resolve_addr(None, None, &cfg)).ok();
    addr.map(|(h, p)| format!("  {}", dim(&format!("http://{}:{p}", crate::net::display_host(&h))))).unwrap_or_default()
}

/// Download and check the newest release. `None`: already on it.
fn prepare_release(exe: &Path, from: &str) -> Result<Option<Ready>> {
    let dir = exe.parent().context("cannot tell where agentd is installed")?;
    self_update::cleanup_old(dir);
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build()?;
    let found = |version: &str| ui::mark_line(&ui::idle_mark(), &format!("Downloading v{version}"));
    match rt.block_on(self_update::prepare(&self_update::releases_base(), from, dir, found))? {
        Prepared::UpToDate => Ok(None),
        Prepared::Ready(staged) => {
            ui::mark_line(&ui::ok_mark(), &format!("Downloaded and checked v{}", staged.to));
            Ok(Some(Ready::Release(staged)))
        }
    }
}

/// Swap the prepared release in.
fn install_release(staged: &Staged, from: &str) -> (Report, Option<Installed>) {
    match staged.install() {
        Ok(installed) => {
            let to = &staged.to;
            ui::mark_line(&ui::ok_mark(), &format!("Updated {} → {}", dim(&format!("v{from}")), bold(&format!("v{to}"))));
            (Report { from: from.into(), to: Some(to.clone()), ok: true, message: format!("Updated v{from} → v{to}.") }, Some(installed))
        }
        Err(e) => {
            ui::mark_line(&ui::fail_mark(), &format!("Update failed: {e:#}"));
            (Report::failed(from, format!("{e:#}")), None)
        }
    }
}

const BREW_FORMULA: &str = "lthoangg/tap/openagentd";

/// Run `brew args`, its output showing as it runs.
fn brew(args: &[&str]) -> Result<()> {
    println!("  {}  {}", ui::idle_mark(), dim(&format!("brew {}", args.join(" "))));
    // `prepare_brew` updated the tap already.
    let status = Command::new("brew").args(args).env("HOMEBREW_NO_AUTO_UPDATE", "1").status().context("run brew")?;
    anyhow::ensure!(status.success(), "brew {} failed (exit {})", args[0], status.code().unwrap_or(1));
    Ok(())
}

/// Read the tap and download the new version. `None`: already on it.
fn prepare_brew() -> Result<Option<Ready>> {
    brew(&["update"])?;
    let (_, outdated) = run_captured_stdout(&["brew", "outdated", "--formula", "--quiet", BREW_FORMULA])?;
    if outdated.trim().is_empty() {
        return Ok(None);
    }
    brew(&["fetch", "--formula", BREW_FORMULA])?;
    Ok(Some(Ready::Brew))
}

/// `brew upgrade`, with what it needs already downloaded.
fn brew_upgrade(from: &str) -> Result<Report> {
    if let Err(e) = brew(&["upgrade", "--formula", BREW_FORMULA]) {
        ui::mark_line(&ui::fail_mark(), &format!("{e:#}"));
        return Ok(Report::failed(from, format!("{e:#}")));
    }
    let to = installed_version().unwrap_or_else(|| from.to_string());
    if to == from {
        return Ok(Report::up_to_date(from));
    }
    ui::mark_line(&ui::ok_mark(), &format!("Updated {} → {}", dim(&format!("v{from}")), bold(&format!("v{to}"))));
    Ok(Report { from: from.to_string(), message: format!("Updated v{from} → v{to}."), to: Some(to), ok: true })
}

/// `agentd --version` of the agentd on PATH (`agentd v3.1.0` → `3.1.0`).
fn installed_version() -> Option<String> {
    let agentd = which("agentd")?;
    let (code, out) = run_captured(&[agentd.to_string_lossy().into_owned(), "--version".into()]).ok()?;
    (code == 0).then(|| out.split_whitespace().last().map(|v| v.trim_start_matches('v').to_string())).flatten()
}

/// `agentd server start` with the new binary: the same path for a release
/// install (it was replaced in place), the one on PATH for Homebrew (the
/// Cellar path carries the old version). It returns once the server answers.
fn restart_command(exe: &Path, method: InstallMethod) -> Vec<String> {
    let bin: PathBuf = match method {
        InstallMethod::Brew => which("agentd").unwrap_or_else(|| exe.to_path_buf()),
        _ => exe.to_path_buf(),
    };
    vec![bin.to_string_lossy().into_owned(), "server".into(), "start".into()]
}

/// Run → `(exit code, stdout + stderr)`; 1 when killed by a signal. The
/// output goes to a file, not a pipe: `server start` leaves a server running
/// that can hold a pipe open (on Windows it inherits it), and reading one to
/// its end would wait for that server.
fn run_captured(cmd: &[String]) -> Result<(i32, String)> {
    use std::io::{Read, Seek};
    let run = || format!("run {}", cmd[0]);
    let mut out = tempfile::tempfile().with_context(run)?;
    let status = Command::new(&cmd[0])
        .args(&cmd[1..])
        .stdin(Stdio::null())
        .stdout(out.try_clone().with_context(run)?)
        .stderr(out.try_clone().with_context(run)?)
        .status()
        .with_context(run)?;
    out.rewind().with_context(run)?;
    let mut said = vec![];
    out.read_to_end(&mut said).with_context(run)?;
    Ok((status.code().unwrap_or(1), String::from_utf8_lossy(&said).into_owned()))
}

/// Run → `(exit code, stdout)`.
fn run_captured_stdout(cmd: &[&str]) -> Result<(i32, String)> {
    let out = Command::new(cmd[0]).args(&cmd[1..]).stdin(Stdio::null()).stderr(Stdio::inherit()).output().with_context(|| format!("run {}", cmd[0]))?;
    Ok((out.status.code().unwrap_or(1), String::from_utf8_lossy(&out.stdout).into_owned()))
}

// ── --from-server ───────────────────────────────────────────────────────────

fn from_server() -> Result<ExitCode> {
    if std::env::var(release::UPGRADE_STAGE_ENV).as_deref() != Ok("2") {
        spawn_detached_stage()?;
        return Ok(ExitCode::SUCCESS);
    }
    // Let the API's 202 reach the client before the server stops.
    std::thread::sleep(grace());
    println!("── {} upgrade requested by the server (pid {}) ──", chrono::Utc::now().to_rfc3339(), std::process::id());
    let exe = release::current_exe();
    let report = run(&exe).unwrap_or_else(|e| Report { from: appv3_core::VERSION.into(), to: None, ok: false, message: format!("{e:#}") });
    // The run the server recorded keeps its `started_at`, which the device that asked recognises it by.
    let _ = update_run::record(RunEvent::Outcome { ok: report.ok, from: report.from, to: report.to, message: report.message, at: chrono::Utc::now().to_rfc3339() });
    Ok(if report.ok { ExitCode::SUCCESS } else { ExitCode::FAILURE })
}

/// How long stage two lets the API's answer go out: 1.5 s, or
/// `OPENAGENTD_UPGRADE_GRACE_MS` in debug builds, so a test against a local
/// server need not wait it out (release builds compile it out).
fn grace() -> Duration {
    #[cfg(debug_assertions)]
    if let Some(ms) = std::env::var("OPENAGENTD_UPGRADE_GRACE_MS").ok().and_then(|v| v.parse().ok()) {
        return Duration::from_millis(ms);
    }
    Duration::from_millis(1500)
}

/// Start stage two in a session of its own (no parent the server's stop
/// reaches), keeping this process's stdout/stderr (upgrade.log).
#[allow(unsafe_code)]
fn spawn_detached_stage() -> Result<()> {
    let mut cmd = Command::new(release::current_exe());
    cmd.args(["upgrade", "--from-server"]).env(release::UPGRADE_STAGE_ENV, "2").stdin(Stdio::null());
    // SAFETY: the pre-exec hook only calls `setsid`, which is async-signal-safe.
    #[cfg(unix)]
    unsafe {
        use std::os::unix::process::CommandExt;
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB);
        if let Ok(child) = cmd.spawn() {
            drop(child);
            return Ok(());
        }
        // The job does not allow breakaway: stay in it (the server is no job's).
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    cmd.spawn().context("start the upgrade")?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `server start` ends while the server it started runs on, holding the
    /// output it was given. On Windows every child inherits it.
    #[test]
    fn a_command_is_done_when_it_exits_though_what_it_started_holds_its_output() {
        let command: Vec<String> = if cfg!(windows) {
            vec!["cmd".into(), "/C".into(), "echo up& start /B ping -n 20 127.0.0.1".into()]
        } else {
            vec!["sh".into(), "-c".into(), "echo up; sleep 20 &".into()]
        };
        let started = std::time::Instant::now();
        let (code, output) = run_captured(&command).unwrap();
        assert!(started.elapsed() < Duration::from_secs(10), "waited {:?} for what the command left running", started.elapsed());
        assert_eq!(code, 0, "{output}");
        assert!(output.contains("up"), "{output}");
    }

    #[test]
    fn a_failed_command_says_what_it_printed_on_both_streams() {
        let line = if cfg!(windows) { "echo one& echo two>&2& exit 3" } else { "echo one; echo two >&2; exit 3" };
        let shell = if cfg!(windows) { ["cmd", "/C", line] } else { ["sh", "-c", line] };
        let (code, output) = run_captured(&shell.map(String::from)).unwrap();
        assert_eq!(code, 3);
        assert!(output.contains("one") && output.contains("two"), "{output}");
    }
}
