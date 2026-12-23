//! `server start|stop|restart|status|logs`. `start` runs this binary's
//! `server serve` as a background daemon.

use crate::cli::{LogsArgs, StartArgs, StatusArgs};
use crate::net::{display_host, http_get, is_port_reachable, require_loopback_or_auth, resolve_addr, server_addresses, server_settings};
use crate::paths::server_log;
use crate::server_process::{self, probe, Phase, ServerProcess, StartLock};
use crate::ui::{bold, dim, field, green, print_banner, red, yellow, Checks};
use anyhow::{Context, Result};
use serde_json::Value;
use std::borrow::Cow;
use std::process::{Child, ExitCode};
use std::time::{Duration, Instant};

/// Env marker telling the spawned `server serve` it runs as the CLI daemon,
/// so it skips the sidecar stdio line and keeps log records out of stderr.
pub const DAEMON_ENV: &str = "OPENAGENTD_CLI_DAEMON_CHILD";

const READY_TIMEOUT: Duration = Duration::from_secs(30);

fn env_set(k: &str) -> bool {
    std::env::var(k).is_ok_and(|v| !v.is_empty())
}

fn code(ok: bool) -> ExitCode {
    if ok {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

/// Bound to every interface, so LAN clients can connect.
fn all_interfaces(host: &str) -> bool {
    host == "0.0.0.0" || host == "::"
}

/// Something else already listens on `host:port`, so the server would die
/// at bind after this command had said where it runs.
fn port_in_use(host: &str, port: u16) -> bool {
    matches!(std::net::TcpListener::bind((host, port)), Err(e) if e.kind() == std::io::ErrorKind::AddrInUse)
}

/// The last lines the server wrote to `log` after byte `from`: why it stopped.
fn log_tail(log: &std::path::Path, from: u64) -> Vec<String> {
    use std::io::{Read, Seek, SeekFrom};
    let mut text = String::new();
    let read = std::fs::File::open(log).and_then(|mut f| {
        f.seek(SeekFrom::Start(from))?;
        f.read_to_string(&mut text)
    });
    if read.is_err() {
        return vec![];
    }
    let lines: Vec<String> = text.lines().map(str::trim_end).filter(|l| !l.trim().is_empty()).map(String::from).collect();
    lines[lines.len().saturating_sub(5)..].to_vec()
}

fn prompt_access_key() -> Result<String> {
    println!("At least 16 characters; `openssl rand -hex 16` generates one.");
    let key = crate::ui::read_secret("OpenAgentd LAN access key: ").context("read the access key")?.trim().to_string();
    checked_access_key(&key)
}

/// A newly typed key follows the shape rule the desktop and the sidecar
/// apply to theirs (16–512 characters, no spaces), with the generator
/// named in the refusal. A key already set through config or the
/// environment is not re-asked here; `serve` warns once at startup about
/// a short one.
fn checked_access_key(key: &str) -> Result<String> {
    appv3_api::routes::desktop::validate_access_key(key).map_err(|e| anyhow::anyhow!("{e} Generate one with `openssl rand -hex 16`."))?;
    Ok(key.to_string())
}

fn exe() -> std::path::PathBuf {
    std::env::current_exe().unwrap_or_else(|_| "agentd".into())
}

pub fn start(args: &StartArgs) -> Result<ExitCode> {
    let ok = start_daemon(args)?;
    after_start(args, ok)
}

/// `--cloud` signs in once the server answers (`agentd cloud login`, which
/// tells the running server); without it, a person not signed in is told
/// how, once.
fn after_start(args: &StartArgs, ok: bool) -> Result<ExitCode> {
    if !ok {
        return Ok(code(false));
    }
    if args.cloud {
        return super::cloud::login_after_start();
    }
    use std::io::IsTerminal;
    if cloud_hint(args.cloud, super::cloud::signed_in(), std::io::stdout().is_terminal()) {
        crate::ui::next("From anywhere:", "agentd remote login");
        println!();
    }
    crate::update_notice::show();
    Ok(code(true))
}

/// Whether to suggest `agentd cloud login` after a start: only to a person
/// at a terminal, not signed in, who did not ask for `--cloud`.
fn cloud_hint(cloud: bool, signed_in: bool, tty: bool) -> bool {
    !cloud && !signed_in && tty
}

/// Starts the server and waits for it to answer. `Ok(false)` when it died
/// or timed out. Holds the start lock throughout, so a second start at the
/// same time cannot spawn a server whose pid would replace this one's.
#[allow(unsafe_code)]
fn start_daemon(args: &StartArgs) -> Result<bool> {
    let Some(_lock) = StartLock::try_acquire().context("lock the server start")? else {
        return Err(crate::ui::hinted("another `agentd server start` is starting the server", "wait for it, then check with `agentd server status`"));
    };
    let process = probe();
    if let Some(live) = process.live() {
        let cfg = server_settings()?;
        let (host, port) = resolve_addr(None, None, &cfg);
        crate::ui::header("OpenAgentd server", &format!("v{}", appv3_core::VERSION));
        field("Status:", &format!("{}  pid {}", green("already running"), live.pid()));
        field("Local:", &bold(&server_addresses(&host, port).local));
        println!();
        crate::ui::next("Apply new options:", "agentd server restart");
        if args.qr {
            crate::ui::next("QR code:", "agentd server status --qr");
        }
        println!();
        return Ok(true);
    }
    if matches!(process, ServerProcess::Stale { .. }) {
        server_process::clear();
    }
    let mut cfg = server_settings()?;
    let host_arg = if args.public { Some("0.0.0.0") } else { args.addr.host.as_deref().filter(|h| !h.is_empty()) };
    if let Some(h) = host_arg {
        cfg.host = h.into();
    }
    if let Some(p) = args.addr.port {
        cfg.port = p.into();
    }
    if args.key {
        cfg.access_key = Some(prompt_access_key()?);
    }
    let (host, port) = resolve_addr(None, None, &cfg);
    let has_key = cfg.access_key.as_deref().is_some_and(|k| !k.is_empty());
    require_loopback_or_auth(&host, env_set("OPENAGENTD_DESKTOP_TOKEN") || env_set("OPENAGENTD_ACCESS_KEY") || has_key)?;
    if port_in_use(&host, port) {
        return Err(crate::ui::hinted(format!("port {port} is already in use"), "stop what is using it, or start on another port: `agentd server start --port <port>`"));
    }
    if host_arg.is_some() || args.addr.port.is_some() || args.key {
        appv3_core::server_yaml::save_server_settings(&cfg).context("save server.yaml")?;
    }

    let srv_log = server_log();
    print_banner(&host, port);
    if let Some(p) = srv_log.parent() {
        std::fs::create_dir_all(p).with_context(|| format!("create {}", p.display()))?;
    }
    let log = std::fs::OpenOptions::new().create(true).append(true).open(&srv_log).with_context(|| format!("open {}", srv_log.display()))?;
    let log_from = log.metadata().map(|m| m.len()).unwrap_or(0);
    let mut cmd = std::process::Command::new(exe());
    // Pass the mode on, so the daemon uses the same state dir as this
    // process's PID file and log.
    cmd.args(["server", "serve", "--host", &host, "--port", &port.to_string()]).env(DAEMON_ENV, "1").env(appv3_core::settings::MODE_ENV, &appv3_core::settings().app_env);
    if has_key && !env_set("OPENAGENTD_ACCESS_KEY") {
        cmd.env("OPENAGENTD_ACCESS_KEY", cfg.access_key.as_deref().unwrap_or(""));
    }
    if let Some(dir) = exe().parent() {
        cmd.current_dir(dir);
    }
    cmd.stdin(std::process::Stdio::null()).stdout(log.try_clone()?).stderr(log);
    // SAFETY: the pre-exec hook only calls `setsid`, which is async-signal-safe.
    #[cfg(unix)]
    unsafe {
        use std::os::unix::process::CommandExt;
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    // Windows: detach from the caller's console group, and give the server a
    // hidden console so the shells it spawns don't open windows.
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW);
    }
    let mut child = cmd.spawn().context("start the server process")?;
    let _ = server_process::write(child.id(), Phase::Starting);
    field("Logs:", &srv_log.display().to_string());
    // Nothing below is true until the server answers.
    if !wait_ready(&mut child, &host, port, &srv_log, log_from) {
        return Ok(false);
    }
    if all_interfaces(&host) {
        if let Some(lan) = server_addresses(&host, port).lan.first() {
            field("LAN:", &bold(lan));
            field("Mobile:", MOBILE_HINT);
        }
    }
    field("Stop:", &bold("agentd server stop"));
    println!();
    if args.qr {
        show_connect_qr(&host, port);
    }
    Ok(true)
}

const MOBILE_HINT: &str = "scan with --qr, or enter the LAN address in the mobile app";

fn warn(msg: &str) {
    println!("  {}: {msg}", bold(&yellow("warning")));
    println!();
}

/// The `openagentd://connect` QR code for the server on `bind_host:port`.
/// Problems are warnings: the server itself is fine either way.
fn show_connect_qr(bind_host: &str, port: u16) {
    if !all_interfaces(bind_host) {
        return warn(&format!("--qr needs a LAN host; start the server with {}", bold("--public")));
    }
    let lan = server_addresses(bind_host, port).lan;
    if lan.is_empty() {
        return warn("no LAN address found; QR code skipped");
    }
    // What the server enforces: desktop token > access-key env > server.yaml.
    let key = appv3_core::auth::configured_access_token();
    if key.is_empty() {
        return warn("the access key is unknown in this shell (set OPENAGENTD_ACCESS_KEY or start with --key); QR code skipped");
    }
    match crate::qr::render(&crate::qr::connect_link(&lan, &key), crate::ui::color()) {
        Ok(code) => {
            for line in code.lines() {
                println!("  {line}");
            }
            println!();
            println!("  {}", dim("Scan with your phone's camera to open OpenAgentd and connect. The code contains the access key."));
            println!();
        }
        Err(e) => warn(&format!("{e:#}")),
    }
}

/// Wait for the server to answer. `false` when it stopped (the reason is the
/// end of its log, from byte `log_from`) or did not answer in time.
fn wait_ready(child: &mut Child, host: &str, port: u16, log: &std::path::Path, log_from: u64) -> bool {
    let poll_host = display_host(host);
    let started = Instant::now();
    let ready = loop {
        if matches!(child.try_wait(), Ok(Some(_))) {
            server_process::clear();
            println!("  {}: the server stopped while starting", bold(&red("error")));
            for line in log_tail(log, log_from) {
                println!("     {}", dim(&line));
            }
            println!("  More: {}", bold("agentd server logs"));
            break false;
        }
        if matches!(http_get(&poll_host, port, "/api/health/ready", Duration::from_secs(1)), Some((200, _))) {
            field("Status:", &format!("{} (took {:.2}s)", green("started and ready"), started.elapsed().as_secs_f64()));
            break true;
        }
        if started.elapsed() >= READY_TIMEOUT {
            println!("  {}: the server was not ready within {}s; see {}", bold(&yellow("warning")), READY_TIMEOUT.as_secs(), bold("agentd server logs"));
            break false;
        }
        std::thread::sleep(Duration::from_millis(200));
    };
    if !ready {
        println!();
    }
    ready
}

#[cfg(unix)]
fn kill_pid(pid: i32, sig: nix::sys::signal::Signal) {
    use nix::unistd::Pid;
    let p = Pid::from_raw(pid);
    if let Ok(pgid) = nix::unistd::getpgid(Some(p)) {
        if pgid == p {
            let _ = nix::sys::signal::killpg(pgid, sig);
            return;
        }
    }
    let _ = nix::sys::signal::kill(p, sig);
}

pub fn stop() -> Result<()> {
    let Some(live) = probe().live() else {
        // A stale record goes too.
        stop_quietly()?;
        crate::ui::mark_line(&crate::ui::idle_mark(), "The server is not running");
        return Ok(());
    };
    stop_quietly()?;
    crate::ui::mark_line(&crate::ui::ok_mark(), &format!("Stopped the server  {}", dim(&format!("pid {}", live.pid()))));
    Ok(())
}

/// Stop the background server, printing nothing. `Ok(false)` when it was
/// not running. Signals only a process the record vouches for; a stale
/// record is removed unsignalled.
pub fn stop_quietly() -> Result<bool> {
    let live = match probe() {
        ServerProcess::Starting(live) | ServerProcess::Running(live) => live,
        ServerProcess::Stale { .. } => {
            server_process::clear();
            return Ok(false);
        }
        ServerProcess::NotRunning => return Ok(false),
    };
    let pid = live.pid();
    #[cfg(unix)]
    {
        use nix::sys::signal::Signal;
        kill_pid(pid, Signal::SIGTERM);
        let deadline = Instant::now() + Duration::from_secs(5);
        while live.is_alive() {
            if Instant::now() > deadline {
                kill_pid(pid, Signal::SIGKILL);
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    // Windows has no SIGTERM. `/T` also ends the server's children (shells,
    // MCP and LSP servers).
    #[cfg(windows)]
    {
        let _ = std::process::Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .status();
        let deadline = Instant::now() + Duration::from_secs(5);
        while live.is_alive() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(100));
        }
    }
    server_process::clear();
    Ok(true)
}

pub fn restart(args: &StartArgs) -> Result<ExitCode> {
    println!();
    if probe().live().is_none() {
        crate::ui::mark_line(&crate::ui::idle_mark(), "The server was not running; starting it");
    } else {
        stop()?;
    }
    let ok = start_daemon(args)?;
    after_start(args, ok)
}

/// `(status, JSON body)`; status 0 when the server did not answer.
fn fetch_json(host: &str, port: u16, path: &str) -> (u16, Option<Value>) {
    match http_get(host, port, path, Duration::from_secs(2)) {
        Some((status, body)) => (status, serde_json::from_slice(&body).ok()),
        None => (0, None),
    }
}

/// Process, addresses, and (when running) port / live / ready / LAN checks.
/// Exits 1 when the server is stopped or a check fails. `--qr` adds the
/// connect QR code at the end.
pub fn status(args: &StatusArgs) -> Result<ExitCode> {
    let addr = &args.addr;
    let cfg = server_settings()?;
    let (bind_host, port) = resolve_addr(addr.host.as_deref(), addr.port, &cfg);
    let host = display_host(&bind_host);
    let process = probe();
    crate::ui::header("OpenAgentd server", &format!("v{}", appv3_core::VERSION));
    let Some(live) = process.live() else {
        field("Status:", &yellow("stopped"));
        println!();
        crate::ui::next("Start it:      ", "agentd server start");
        crate::ui::next("For your phone:", "agentd server start --public --key --qr");
        println!();
        return Ok(ExitCode::FAILURE);
    };
    let state = if matches!(process, ServerProcess::Starting(_)) { "starting" } else { "running" };
    let lan_bound = all_interfaces(&bind_host);
    let addresses = server_addresses(&bind_host, port);
    field("Status:", &format!("{}  pid {}", green(state), live.pid()));
    field("Local:", &bold(&addresses.local));
    if lan_bound {
        for (i, url) in addresses.lan.iter().enumerate() {
            field(if i == 0 { "LAN:" } else { "" }, &green(url));
        }
        if !addresses.lan.is_empty() {
            field("Mobile:", MOBILE_HINT);
        }
    }
    field("Logs:", &server_log().display().to_string());
    if let Some(line) = super::cloud::server_status_line() {
        field("Cloud:", &line);
    }
    println!();

    let mut checks = Checks::default();
    let name = |n: &str, detail: &str| format!("{}  {}", bold(&format!("{n:<9}")), dim(detail));
    if is_port_reachable(&host, port) {
        checks.ok(&name("Port", &format!("{host}:{port} accepts connections")));
    } else {
        checks.fail(&name("Port", &format!("{host}:{port} is not reachable")));
    }
    match fetch_json(&host, port, "/api/health/live") {
        (200, payload) => {
            let version = payload.as_ref().and_then(|p| p.get("version")).and_then(Value::as_str).map(|v| format!(" · v{v}")).unwrap_or_default();
            checks.ok(&name("API live", &format!("answering{version}")));
        }
        _ => checks.fail(&name("API live", "no healthy /api/health/live response")),
    }
    match fetch_json(&host, port, "/api/health/ready") {
        (200, _) => checks.ok(&name("API ready", "database and runtime checks passed")),
        (0, _) => checks.fail(&name("API ready", "no /api/health/ready response")),
        (_, payload) => checks.warn(&name("API ready", &payload.map(|p| p.to_string()).unwrap_or_else(|| "readiness degraded".into()))),
    }
    if lan_bound {
        if addresses.lan.is_empty() {
            checks.warn(&name("LAN", "listening on all interfaces, but no LAN IP was found"));
        } else {
            checks.ok(&name("LAN", &addresses.lan.join(", ")));
        }
    }
    println!();
    println!("  {}", checks.summary());
    println!();
    if args.qr {
        show_connect_qr(&bind_host, port);
    }
    crate::update_notice::show();
    Ok(code(checks.failures == 0))
}

pub fn logs(args: &LogsArgs) -> Result<()> {
    let log = server_log();
    if !log.is_file() {
        return Err(crate::ui::hinted(format!("no server log at {}", crate::ui::tilde(&log)), "start the server with `agentd server start`"));
    }
    match follow_log(&log, args.lines) {
        Err(e) if e.kind() == std::io::ErrorKind::BrokenPipe => Ok(()),
        r => r.with_context(|| format!("read {}", log.display())),
    }
}

/// `tail -n <lines> -f`, rendering structured records. Runs until killed.
fn follow_log(path: &std::path::Path, lines: usize) -> std::io::Result<()> {
    use std::io::{Read, Seek, SeekFrom};
    let mut out = std::io::stdout().lock();
    let data = std::fs::read(path)?;
    let mut pending = Vec::new();
    emit_lines(&mut out, &data[tail_start(&data, lines)..], &mut pending)?;
    let mut pos = data.len() as u64;
    loop {
        std::thread::sleep(Duration::from_millis(250));
        let Ok(mut f) = std::fs::File::open(path) else { continue };
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        if len < pos {
            // Rotated or truncated: start over at the new file's beginning.
            pos = 0;
            pending.clear();
        }
        if len > pos && f.seek(SeekFrom::Start(pos)).is_ok() {
            let mut buf = Vec::new();
            if f.read_to_end(&mut buf).is_ok() {
                pos += buf.len() as u64;
                emit_lines(&mut out, &buf, &mut pending)?;
            }
        }
    }
}

/// Print every complete line of `pending + chunk`; keep the partial tail.
fn emit_lines(out: &mut impl std::io::Write, chunk: &[u8], pending: &mut Vec<u8>) -> std::io::Result<()> {
    pending.extend_from_slice(chunk);
    while let Some(i) = pending.iter().position(|&b| b == b'\n') {
        let line: Vec<u8> = pending.drain(..=i).collect();
        let text = String::from_utf8_lossy(&line[..i]);
        let record = render_log_line(text.trim_end_matches('\r'));
        match crate::ui::color().then(|| pretty_log_line(&record)).flatten() {
            Some(pretty) => writeln!(out, "{pretty}")?,
            None => writeln!(out, "{record}")?,
        }
    }
    out.flush()
}

/// A structured record (`{"text": ..., "record": ...}`) as its `text`;
/// anything else verbatim.
fn render_log_line(line: &str) -> Cow<'_, str> {
    if line.starts_with('{') {
        if let Ok(Value::Object(m)) = serde_json::from_str::<Value>(line) {
            if let Some(Value::String(t)) = m.get("text") {
                return Cow::Owned(t.trim_end_matches(['\r', '\n']).to_string());
            }
        }
    }
    Cow::Borrowed(line)
}

/// A `2026-09-29 09:56:04.022 | INFO     | appv3_agent.agent:<module>:481 -
/// msg` record for a terminal: dim `09-29 09:56:04`, a coloured level, the
/// crate dim, then the message. `None` for any other line (printed as is).
fn pretty_log_line(line: &str) -> Option<String> {
    let mut parts = line.splitn(3, " | ");
    let (stamp, level, rest) = (parts.next()?, parts.next()?.trim(), parts.next()?);
    let (origin, msg) = rest.split_once(" - ")?;
    let (date, time) = stamp.split_once(' ')?;
    let when = format!("{} {}", date.get(5..)?, time.split('.').next()?);
    let target = origin.split(':').next()?.split('.').next()?;
    let lvl = match level {
        "ERROR" | "CRITICAL" => red(&bold(&format!("{level:<5}"))),
        "WARNING" => yellow("WARN "),
        "INFO" => green("INFO "),
        _ => dim(&format!("{:<5}", level.get(..5).unwrap_or(level))),
    };
    Some(format!("{} {lvl} {} {msg}", dim(&when), dim(target)))
}

/// Byte offset where the last `lines` lines of `data` begin (`tail -n`).
fn tail_start(data: &[u8], lines: usize) -> usize {
    if lines == 0 {
        return data.len();
    }
    let body = data.strip_suffix(b"\n").unwrap_or(data);
    let mut seen = 0;
    for (i, &b) in body.iter().enumerate().rev() {
        if b == b'\n' {
            seen += 1;
            if seen == lines {
                return i + 1;
            }
        }
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggests_the_account_only_to_a_person_not_signed_in() {
        assert!(cloud_hint(false, false, true));
        assert!(!cloud_hint(true, false, true), "--cloud signs in instead");
        assert!(!cloud_hint(false, true, true), "already signed in");
        assert!(!cloud_hint(false, false, false), "a script reads the output");
    }

    #[test]
    fn tail_start_matches_tail_n() {
        let d = b"a\nb\nc\n";
        assert_eq!(&d[tail_start(d, 2)..], b"b\nc\n");
        assert_eq!(&d[tail_start(d, 5)..], b"a\nb\nc\n");
        assert_eq!(&d[tail_start(d, 0)..], b"");
        let e = b"a\nb";
        assert_eq!(&e[tail_start(e, 1)..], b"b");
    }

    #[test]
    fn structured_records_render_as_their_text() {
        let rec = r#"{"text": "2026-09-29 09:56:04.022 | INFO     | appv3_agent:<module>:481 - llm_response agent=code\n", "record": {"line": 481}}"#;
        assert_eq!(render_log_line(rec), "2026-09-29 09:56:04.022 | INFO     | appv3_agent:<module>:481 - llm_response agent=code");
        assert_eq!(render_log_line("error: address already in use"), "error: address already in use");
        assert_eq!(render_log_line(r#"{"no_text": 1}"#), r#"{"no_text": 1}"#);
        assert_eq!(render_log_line("{not json"), "{not json");
    }

    #[test]
    fn records_read_short_on_a_terminal() {
        let line = "2026-09-29 09:56:04.022 | WARNING  | appv3_agent.agent:<module>:481 - llm_response agent=code - done";
        // No terminal under test, so no colour codes.
        assert_eq!(pretty_log_line(line).as_deref(), Some("09-29 09:56:04 WARN  appv3_agent llm_response agent=code - done"));
        assert_eq!(pretty_log_line("error: address already in use"), None);
    }

    #[test]
    fn partial_lines_wait_for_their_newline() {
        let mut out = Vec::new();
        let mut pending = Vec::new();
        emit_lines(&mut out, b"{\"text\": \"one\\n\"}\r\ntw", &mut pending).unwrap();
        assert_eq!(out, b"one\n");
        emit_lines(&mut out, b"o\n", &mut pending).unwrap();
        assert_eq!(out, b"one\ntwo\n");
        assert!(pending.is_empty());
    }

    /// A newly typed LAN key follows the desktop's rule: at least 16
    /// characters, and the refusal names the generator.
    #[test]
    fn a_new_access_key_needs_16_characters() {
        assert!(checked_access_key(&"x".repeat(15)).is_err());
        assert!(checked_access_key(&"x".repeat(16)).is_ok());
        let err = checked_access_key("short").unwrap_err().to_string();
        assert!(err.contains("openssl rand -hex 16"), "{err}");
    }
}
