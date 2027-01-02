//! The `shell` tool and its runtime.

use crate::args::Args;
use crate::jobs;
use crate::shell_env;
use crate::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use async_trait::async_trait;
use regex::bytes::Regex as BRegex;
use serde_json::Value;
use std::collections::VecDeque;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::AsyncReadExt;

pub const DEFAULT_TIMEOUT_SECONDS: u64 = 120;
/// Ceiling for a foreground call (4m30s). Provider prompt caches (Anthropic,
/// OpenAI/Codex) expire after ~5 minutes idle, so a turn blocked longer than
/// that re-pays the whole prompt. Anything slower must run with
/// `background=true`. Applies to every provider.
pub const MAX_TIMEOUT_SECONDS: u64 = 270;
pub(crate) const POST_KILL_WAIT: Duration = Duration::from_secs(5);
#[cfg(unix)]
const TERM_GRACE: Duration = Duration::from_secs(2);
const OUTPUT_MAX_LINES: usize = 300;
const OUTPUT_MAX_BYTES: usize = 131_072;
const SPILL_MAX_BYTES: usize = 10 * 1024 * 1024;
/// Joins the cut-output notice to the spill file's path in a result.
const SPILL_NOTE: &str = " — full output saved to ";
const STREAM_INTERVAL: Duration = Duration::from_millis(500);
const LIVE_MAX_CHARS: usize = 100_000;
const LIVE_MAX_LINES: usize = 100;
const LIVE_TRUNCATED: &str = "... [truncated live output] ...\n";
/// Server auth variables that must never reach commands the agent or the
/// user runs. `server serve` already drops them from its own environment;
/// this also covers embedders that do not. Children are scrubbed with the
/// wider [`appv3_core::env::child_env_blocklist`], which adds provider keys
/// and other `.env` / API-saved values. Python/venv variables are not
/// stripped: the server sets none, so a user's venv passes through
/// consistently with `PATH`.
pub const LEAK_KEYS: &[&str] = &appv3_core::auth::CHILD_ENV_SECRETS;
const BLACKLIST: &[&str] = &["fish", "nu", "nushell"];

pub fn shell_name_of(path: &str) -> String {
    let base = path.rsplit(['/', '\\']).next().unwrap_or(path);
    base.split('.').next().unwrap_or(base).to_lowercase()
}

fn which(name: &str) -> Option<String> {
    appv3_core::which::which(name).map(|p| p.display().to_string())
}

/// Path of the shell commands run with (cached).
pub fn acceptable() -> String {
    static S: OnceLock<String> = OnceLock::new();
    S.get_or_init(|| {
        if cfg!(windows) {
            // Wine ships a do-nothing powershell.exe; its cmd.exe is real.
            let candidates: &[&str] = if appv3_core::platform::under_wine() { &["cmd"] } else { &["pwsh", "powershell", "cmd"] };
            return candidates.iter().find_map(|n| which(n)).unwrap_or_else(|| "cmd.exe".into());
        }
        if let Ok(env_shell) = std::env::var("SHELL") {
            if !env_shell.is_empty() && !BLACKLIST.contains(&shell_name_of(&env_shell).as_str()) {
                let usable = if Path::new(&env_shell).is_absolute() { Path::new(&env_shell).is_file() } else { which(&env_shell).is_some() };
                if usable {
                    return env_shell;
                }
            }
        }
        if cfg!(target_os = "macos") {
            return "/bin/zsh".into();
        }
        ["zsh", "bash", "sh"].iter().find_map(|n| which(n)).unwrap_or_else(|| "/bin/sh".into())
    })
    .clone()
}

pub fn environment_summary() -> String {
    let os = match std::env::consts::OS {
        "macos" => "Darwin",
        "linux" => "Linux",
        "windows" => "Windows",
        o => o,
    };
    let arch = match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "arm64",
        ("windows", "x86_64") => "AMD64",
        (_, a) => a,
    };
    format!("Environment: {os} {arch}, shell={}.", shell_name_of(&acceptable()))
}

pub fn build_argv(shell_bin: &str, command: &str) -> Vec<String> {
    match shell_name_of(shell_bin).as_str() {
        "pwsh" | "powershell" => vec!["-NoLogo".into(), "-NoProfile".into(), "-NonInteractive".into(), "-Command".into(), command.into()],
        "cmd" => vec!["/d".into(), "/s".into(), "/c".into(), command.into()],
        "zsh" => vec![
            "-l".into(),
            "-c".into(),
            // `nonomatch` after the rc files: an unmatched glob (`--include=*.ts`) is passed
            // through like bash does instead of aborting the whole command.
            "[[ -f ~/.zshenv ]] && source ~/.zshenv >/dev/null 2>&1 || true; [[ -f \"${ZDOTDIR:-$HOME}/.zshrc\" ]] && source \"${ZDOTDIR:-$HOME}/.zshrc\" >/dev/null 2>&1 || true; unset HISTFILE; HISTSIZE=0; SAVEHIST=0; unsetopt appendhistory incappendhistory sharehistory 2>/dev/null; setopt nonomatch 2>/dev/null; eval \"$1\"".into(),
            "openagentd".into(),
            command.into(),
        ],
        "bash" => vec![
            "-l".into(),
            "-c".into(),
            "shopt -s expand_aliases; [[ -f ~/.bashrc ]] && source ~/.bashrc >/dev/null 2>&1 || true; unset HISTFILE; HISTSIZE=0; HISTFILESIZE=0; set +o history 2>/dev/null; eval \"$1\"".into(),
            "openagentd".into(),
            command.into(),
        ],
        _ => vec!["-c".into(), command.into()],
    }
}

fn ansi_rx() -> &'static BRegex {
    static R: OnceLock<BRegex> = OnceLock::new();
    R.get_or_init(|| BRegex::new(r"(?s-u)\x1b(?:\[[0-?]*[ -/]*[@-~]|\].*?(?:\x07|\x1b\\)|[@-Z\\-_])").unwrap())
}

pub fn strip_ansi_bytes(b: &[u8]) -> Vec<u8> {
    ansi_rx().replace_all(b, &b""[..]).into_owned()
}

pub fn strip_ansi(s: &str) -> String {
    String::from_utf8_lossy(&strip_ansi_bytes(s.as_bytes())).into_owned()
}

fn decode_ignore(b: &[u8]) -> String {
    // utf-8 decode with errors="ignore" at the cut edges
    let s = String::from_utf8_lossy(b);
    s.trim_start_matches('\u{FFFD}').trim_end_matches('\u{FFFD}').to_string()
}

/// Tail of `text` limited to `max_lines` / `max_bytes`.
pub fn tail_text(text: &str, max_lines: usize, max_bytes: usize) -> (String, bool) {
    let lines: Vec<&str> = text.split('\n').collect();
    if lines.len() <= max_lines && text.len() <= max_bytes {
        return (text.to_string(), false);
    }
    let mut text = text.to_string();
    if lines.len() > max_lines {
        let head = max_lines / 2;
        let tail = max_lines - head;
        let omitted = lines.len() - head - tail;
        let mut v: Vec<String> = lines[..head].iter().map(|s| s.to_string()).collect();
        v.push(format!("...output truncated ({omitted} lines omitted)..."));
        v.extend(lines[lines.len() - tail..].iter().map(|s| s.to_string()));
        text = v.join("\n");
    }
    let enc = text.as_bytes();
    if enc.len() <= max_bytes {
        return (text, true);
    }
    let probe = b"\n...output truncated (000000000 bytes omitted)...\n".len();
    if max_bytes <= probe {
        return (decode_ignore(&enc[enc.len() - max_bytes..]), true);
    }
    let content = max_bytes - probe;
    let hb = content / 2;
    let tb = content - hb;
    let omitted = enc.len() - hb - tb;
    (format!("{}\n...output truncated ({omitted} bytes omitted)...\n{}", decode_ignore(&enc[..hb]), decode_ignore(&enc[enc.len() - tb..])), true)
}

/// Appends `bytes` decoded lossily, holding back an incomplete trailing
/// UTF-8 sequence in `carry` so a character split across pipe reads is not
/// shown as two U+FFFD.
fn push_utf8_lossy(out: &mut String, carry: &mut Vec<u8>, bytes: &[u8]) {
    carry.extend_from_slice(bytes);
    let cut = carry.len() - incomplete_utf8_tail(carry);
    out.push_str(&String::from_utf8_lossy(&carry[..cut]));
    carry.drain(..cut);
}

/// Length of a valid-looking but unfinished UTF-8 sequence at the end of `b`.
fn incomplete_utf8_tail(b: &[u8]) -> usize {
    for back in 1..=b.len().min(3) {
        let c = b[b.len() - back];
        if c & 0xC0 == 0x80 {
            continue;
        }
        let need = match c {
            0xF0..=0xF4 => 4,
            0xE0..=0xEF => 3,
            0xC2..=0xDF => 2,
            _ => 1,
        };
        return if need > back { back } else { 0 };
    }
    0
}

fn live_window(text: &str) -> (String, bool) {
    let mut t = text.to_string();
    let mut cut = false;
    if t.matches('\n').count() > LIVE_MAX_LINES {
        let mut idx = t.len();
        let mut found = true;
        for _ in 0..LIVE_MAX_LINES {
            match t[..idx].rfind('\n') {
                Some(i) => idx = i,
                None => {
                    found = false;
                    break;
                }
            }
        }
        if found {
            t = t[idx + 1..].to_string();
            cut = true;
        }
    }
    let n = t.chars().count();
    if n > LIVE_MAX_CHARS {
        t = t.chars().skip(n - LIVE_MAX_CHARS).collect();
        cut = true;
    }
    (t, cut)
}

struct Collector {
    total: usize,
    head: Vec<u8>,
    tail: VecDeque<Vec<u8>>,
    tail_bytes: usize,
    spill_dir: PathBuf,
    spill_path: Option<PathBuf>,
    file: Option<std::fs::File>,
    spill_bytes: usize,
    capped: bool,
    failed: bool,
}

impl Collector {
    fn new(spill_dir: PathBuf) -> Self {
        Self { total: 0, head: vec![], tail: VecDeque::new(), tail_bytes: 0, spill_dir, spill_path: None, file: None, spill_bytes: 0, capped: false, failed: false }
    }
    fn dest(&self) -> std::io::Result<PathBuf> {
        std::fs::create_dir_all(&self.spill_dir)?;
        Ok(self.spill_dir.join(format!("{}.txt", &uuid::Uuid::new_v4().to_string()[..8])))
    }
    fn write_spill(&mut self, payload: &[u8]) {
        let remaining = SPILL_MAX_BYTES.saturating_sub(self.spill_bytes);
        if remaining == 0 {
            self.capped = true;
            return;
        }
        let take = payload.len().min(remaining);
        if let Some(f) = self.file.as_mut() {
            if f.write_all(&payload[..take]).is_err() {
                self.file = None;
                self.failed = true;
                return;
            }
        }
        self.spill_bytes += take;
        if payload.len() > remaining {
            self.capped = true;
        }
    }
    fn add(&mut self, chunk: &[u8]) {
        self.total += chunk.len();
        let mut rest = chunk;
        if self.head.len() < OUTPUT_MAX_BYTES {
            let take = chunk.len().min(OUTPUT_MAX_BYTES - self.head.len());
            self.head.extend_from_slice(&chunk[..take]);
            rest = &chunk[take..];
        }
        if rest.is_empty() {
            return;
        }
        if self.file.is_none() && !self.failed {
            match self.dest().and_then(|d| std::fs::File::create(&d).map(|f| (d, f))) {
                Ok((d, f)) => {
                    self.file = Some(f);
                    self.spill_path = Some(d);
                    let h = strip_ansi_bytes(&self.head);
                    self.write_spill(&h);
                }
                Err(_) => self.failed = true,
            }
        }
        if self.file.is_some() {
            let p = strip_ansi_bytes(rest);
            self.write_spill(&p);
        }
        self.tail.push_back(rest.to_vec());
        self.tail_bytes += rest.len();
        while self.tail_bytes > OUTPUT_MAX_BYTES && self.tail.len() > 1 {
            self.tail_bytes -= self.tail.pop_front().unwrap().len();
        }
    }
    fn inline(&self) -> (String, bool) {
        let tail: Vec<u8> = self.tail.iter().flatten().copied().collect();
        let dropped = self.total as i64 - self.head.len() as i64 - self.tail_bytes as i64;
        if dropped <= 0 {
            let mut all = self.head.clone();
            all.extend_from_slice(&tail);
            return tail_text(&strip_ansi(&String::from_utf8_lossy(&all)), OUTPUT_MAX_LINES, OUTPUT_MAX_BYTES);
        }
        let combined =
            format!("{}\n...output truncated ({dropped} bytes omitted)...\n{}", strip_ansi(&String::from_utf8_lossy(&self.head)), strip_ansi(&String::from_utf8_lossy(&tail)));
        (tail_text(&combined, OUTPUT_MAX_LINES, OUTPUT_MAX_BYTES).0, true)
    }
    /// Everything collected, for a log that carries on from here, and the
    /// spill file is removed: the log replaces it. Only output past what the
    /// spill file may hold, or that it could not be written to, is missing
    /// between the start and the end.
    fn take_all(&mut self) -> Vec<u8> {
        self.file = None;
        let tail = self.tail.iter().flatten();
        let spilled = self.spill_path.take().and_then(|p| {
            let all = std::fs::read(&p).ok();
            let _ = std::fs::remove_file(&p);
            all
        });
        let (mut all, whole) = match spilled {
            Some(all) if !self.failed => (all, !self.capped),
            _ => (self.head.clone(), false),
        };
        if !whole {
            let missing = self.total.saturating_sub(all.len() + self.tail_bytes);
            if missing > 0 {
                all.extend_from_slice(format!("\n...about {missing} bytes of output dropped...\n").as_bytes());
            }
            all.extend(tail);
        }
        all
    }
    fn finalize(&mut self) -> (String, bool) {
        self.file = None;
        let (inline, cut) = self.inline();
        if cut && self.spill_path.is_none() && !self.failed {
            if let Ok(d) = self.dest() {
                let mut all = self.head.clone();
                all.extend(self.tail.iter().flatten());
                let payload = strip_ansi_bytes(&all);
                if std::fs::write(&d, &payload[..payload.len().min(SPILL_MAX_BYTES)]).is_ok() {
                    self.capped = payload.len() > SPILL_MAX_BYTES;
                    self.spill_path = Some(d);
                }
            }
        }
        (inline, cut)
    }
}

#[cfg(unix)]
fn descendants(root: i32) -> Vec<i32> {
    let out = std::process::Command::new("ps").args(["-Ao", "pid=,ppid="]).output();
    let Ok(out) = out else { return vec![] };
    let text = String::from_utf8_lossy(&out.stdout);
    let mut children: std::collections::HashMap<i32, Vec<i32>> = Default::default();
    for line in text.lines() {
        let p: Vec<&str> = line.split_whitespace().collect();
        if p.len() == 2 {
            if let (Ok(a), Ok(b)) = (p[0].parse(), p[1].parse()) {
                children.entry(b).or_default().push(a);
            }
        }
    }
    let mut res = vec![];
    let mut frontier = vec![root];
    while !frontier.is_empty() {
        let mut next = vec![];
        for pid in frontier {
            for c in children.get(&pid).cloned().unwrap_or_default() {
                res.push(c);
                next.push(c);
            }
        }
        frontier = next;
    }
    res
}

#[cfg(unix)]
async fn kill_group(pid: u32, sig: nix::sys::signal::Signal) {
    use nix::sys::signal::{kill, killpg};
    use nix::unistd::Pid;
    let pid = pid as i32;
    let desc = tokio::task::spawn_blocking(move || descendants(pid)).await.unwrap_or_default();
    let _ = killpg(Pid::from_raw(pid), sig);
    for d in desc {
        let _ = kill(Pid::from_raw(d), sig);
    }
    let _ = kill(Pid::from_raw(pid), sig);
}

#[cfg(not(unix))]
async fn kill_group(pid: u32, _sig: ()) {
    let _ = appv3_core::proctree::hide_window(&mut tokio::process::Command::new("taskkill"))
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .stdin(std::process::Stdio::null())
        .status()
        .await;
}

/// End the process group of `child`: SIGTERM, then SIGKILL after
/// [`TERM_GRACE`] so a command can clean up first. Returns its exit status
/// when it is gone within [`POST_KILL_WAIT`].
pub(crate) async fn terminate(pid: u32, child: &mut tokio::process::Child) -> Option<std::process::ExitStatus> {
    #[cfg(unix)]
    {
        kill_group(pid, nix::sys::signal::Signal::SIGTERM).await;
        if tokio::time::timeout(TERM_GRACE, child.wait()).await.is_err() {
            kill_group(pid, nix::sys::signal::Signal::SIGKILL).await;
        }
    }
    #[cfg(not(unix))]
    kill_group(pid, ()).await;
    tokio::time::timeout(POST_KILL_WAIT, child.wait()).await.ok().and_then(|r| r.ok())
}

/// A status's exit code and, on Unix, the signal that ended it. A command
/// whose status was never read counts as exit code 0.
pub(crate) fn exit_parts(status: Option<std::process::ExitStatus>) -> (Option<i32>, Option<i32>) {
    let Some(s) = status else { return (Some(0), None) };
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt;
        (s.code(), s.signal())
    }
    #[cfg(not(unix))]
    {
        (s.code(), None)
    }
}

/// The start of `command`, for a log line.
pub(crate) fn clip(command: &str) -> String {
    command.chars().take(200).collect()
}

/// The file a shell result says its full output was saved to: the notice
/// sits on the line after the status line.
pub fn spill_path(result: &str) -> Option<&str> {
    let notice = result.lines().take(3).find(|l| l.starts_with("...output truncated"))?;
    let (_, path) = notice.split_once(SPILL_NOTE)?;
    Some(path).filter(|p| !p.is_empty())
}

pub fn format_exit_code(code: Option<i32>, signal: Option<i32>) -> String {
    if let Some(s) = signal {
        let name = match s {
            1 => "SIGHUP",
            2 => "SIGINT",
            3 => "SIGQUIT",
            6 => "SIGABRT",
            9 => "SIGKILL",
            11 => "SIGSEGV",
            13 => "SIGPIPE",
            15 => "SIGTERM",
            _ => "",
        };
        return if name.is_empty() { format!("{}", 128 + s) } else { format!("{} ({name})", 128 + s) };
    }
    code.map(|c| c.to_string()).unwrap_or_else(|| "unknown".into())
}

fn snapshot_cache() -> &'static crate::shell_snapshot::Cache {
    static C: OnceLock<crate::shell_snapshot::Cache> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// argv that sources a cached rc snapshot instead of the rc files
/// themselves (see `shell_snapshot`); `None` = use [`build_argv`].
async fn snapshot_argv(shell_bin: &str, command: &str) -> Option<Vec<String>> {
    use crate::shell_snapshot as snap;
    if !cfg!(unix) || !snap::enabled() {
        return None;
    }
    let kind = snap::Kind::of(&shell_name_of(shell_bin))?;
    // The plain argv's rc-sourcing prelude, so the snapshot sees what that shell sees.
    let prefix = build_argv(shell_bin, "").get(2)?.strip_suffix(shell_env::RUN_COMMAND)?.to_string();
    let blocked = appv3_core::env::child_env_blocklist();
    let env: std::collections::HashMap<String, String> =
        std::env::vars_os().filter_map(|(k, v)| Some((k.into_string().ok()?, v.into_string().ok()?))).filter(|(k, _)| !blocked.contains(k)).collect();
    let dir = appv3_core::settings().cache_dir.join("shell-snapshots");
    let path = snapshot_cache().get(kind, shell_bin, &prefix, &env, LEAK_KEYS, &dir).await?;
    Some(snap::argv(kind, &path, command))
}

/// Build the rc snapshot in the background so the first `shell` call does not pay for it.
pub fn prewarm_snapshot() {
    if let Ok(rt) = tokio::runtime::Handle::try_current() {
        rt.spawn(async {
            let _ = snapshot_argv(&acceptable(), "true").await;
        });
    }
}

/// Stops the foreground process group if the tool future is cancelled (the
/// user stopped the turn): SIGTERM first and SIGKILL after [`TERM_GRACE`], like the timeout
/// path, so commands can clean up: git removes `.git/index.lock` on
/// SIGTERM, while SIGKILL strands it and blocks every later git command.
struct GroupGuard {
    pid: u32,
    armed: bool,
}

impl Drop for GroupGuard {
    fn drop(&mut self) {
        if !self.armed || self.pid == 0 {
            return;
        }
        #[cfg(unix)]
        {
            use nix::sys::signal::{killpg, Signal};
            let pgid = nix::unistd::Pid::from_raw(self.pid as i32);
            let _ = killpg(pgid, Signal::SIGTERM);
            // Drop cannot await, so a thread waits out the grace period.
            let escalate = std::thread::Builder::new().name("oad-shell-stop".into()).spawn(move || {
                std::thread::sleep(TERM_GRACE);
                let _ = killpg(pgid, Signal::SIGKILL);
            });
            if escalate.is_err() {
                let _ = killpg(pgid, Signal::SIGKILL);
            }
        }
        #[cfg(not(unix))]
        {
            let _ = appv3_core::proctree::hide_window_std(&mut std::process::Command::new("taskkill"))
                .args(["/PID", &self.pid.to_string(), "/T", "/F"])
                .stdin(std::process::Stdio::null())
                .status();
        }
    }
}

/// Streams pending live output to the sink every [`STREAM_INTERVAL`].
/// Dropping it stops the timer and hands over what is still pending, both
/// when the command ends and when the call is dropped because the user
/// stopped the turn (the timer task would otherwise outlive the call).
struct LiveFlusher<F: Fn()> {
    task: tokio::task::JoinHandle<()>,
    flush: F,
}

impl<F: Fn()> Drop for LiveFlusher<F> {
    fn drop(&mut self) {
        self.task.abort();
        (self.flush)();
    }
}

pub struct ShellTool;

#[async_trait]
impl Tool for ShellTool {
    fn name(&self) -> &str {
        "shell"
    }
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let mut a = Args::new("shell", &args);
        let stop = a.opt_int(&["stop"], Some(1), None).map(|n| n as u64);
        let command = if stop.is_some() { a.str_or(&["command", "cmd"], "") } else { a.req_str(&["command", "cmd"]) };
        let description = a.str_or(&["description"], "");
        let workdir = a.opt_str(&["workdir", "cwd", "dir"]);
        // `timeout_seconds` was the name until 2026-12; older transcripts and scripts still send it.
        let timeout_s = a.opt_int(&["timeout", "timeout_seconds"], Some(1), None).map(|n| n as u64).unwrap_or(DEFAULT_TIMEOUT_SECONDS).min(MAX_TIMEOUT_SECONDS);
        let background = a.bool_or(&["background"], false);
        let wait = a.bool_or(&["wait"], false);
        a.finish()?;
        // A command to run wins: some models fill every field, `stop` included.
        if let Some(number) = stop.filter(|_| command.trim().is_empty()) {
            if background {
                return Err(ToolError::Argument("shell: stop=<number> ends a background command; leave background false.".into()));
            }
            return stop_background(ctx, number).await;
        }
        // Left out, it read as "do not wake me", and a session whose model
        // forgot it stayed silent after the very command it waited for.
        if background && reports_ends(ctx) && args.get("wait").is_none_or(Value::is_null) {
            return Err(ToolError::Argument(WAIT_MISSING.into()));
        }
        let cwd = match &workdir {
            None => ctx.paths.workspace_root.clone(),
            Some(w) => {
                let home = appv3_core::home::home_dir_opt().map(|h| h.to_string_lossy().into_owned()).unwrap_or_default();
                ctx.paths.resolve_input(&expand_home(w, &home))?
            }
        };
        let shell_bin = acceptable();
        let desc_tag = if description.is_empty() { String::new() } else { format!(" ({description})") };
        tracing::info!(
            "shell_execute_start shell={} command={} cwd={} timeout={} background={}{}",
            shell_name_of(&shell_bin),
            clip(&command),
            cwd.display(),
            timeout_s,
            background,
            desc_tag
        );
        if command.trim().is_empty() {
            return Ok(ToolOutput::text("[Succeeded]\n\n"));
        }
        let mut argv = match snapshot_argv(&shell_bin, &command).await {
            Some(a) => a,
            None => build_argv(&shell_bin, &command),
        };
        let path = shell_env::use_own_cli(&mut argv);
        let mut cmd = tokio::process::Command::new(&shell_bin);
        appv3_core::proctree::hide_window(&mut cmd).args(&argv).current_dir(&cwd).stdin(std::process::Stdio::null());
        shell_env::scrubbed_env(&mut cmd, ctx.session_id.as_deref());
        if let Some(p) = path {
            cmd.env("PATH", p);
        }
        #[cfg(unix)]
        cmd.process_group(0);
        if background {
            // Only a session that is told of the end can wait for it.
            let reports = ctx.metadata.lock().unwrap().get(jobs::REPORTS_META).is_some_and(|v| v == &Value::Bool(true));
            let wait = wait && reports;
            let spec = jobs::Start {
                session_id: ctx.session_id.as_deref().unwrap_or(""),
                dir: ctx.artifacts_dir().join(jobs::DIR),
                command: &command,
                description: &description,
                wait,
                reports,
                check_in: wait.then(jobs::check_in_every),
            };
            let job = jobs::start(cmd, spec).map_err(|e| ToolError::Execution(format!("Command execution failed: {e}")))?;
            return Ok(ToolOutput::Text(jobs::started_text(&job)));
        }
        // stdout+stderr merged via a single pipe
        let (reader, writer) = os_pipe::pipe().map_err(|e| ToolError::Execution(format!("Command execution failed: {e}")))?;
        let writer2 = writer.try_clone().map_err(|e| ToolError::Execution(format!("Command execution failed: {e}")))?;
        cmd.stdout(writer).stderr(writer2);
        let mut child = cmd.spawn().map_err(|e| ToolError::Execution(format!("Command execution failed: {e}")))?;
        drop(cmd); // closes our copies of the write ends
        let pid = child.id().unwrap_or(0);
        let mut group_guard = GroupGuard { pid, armed: true };
        let mut out = jobs::output_reader(reader).map_err(|e| ToolError::Execution(format!("Command execution failed: {e}")))?;
        let spill_dir = ctx.artifacts_dir().join(".tool_results").join("shell");
        let collector = Arc::new(Mutex::new(Collector::new(spill_dir)));
        let pending = Arc::new(Mutex::new(String::new()));
        let detached = Arc::new(AtomicBool::new(false));
        // Asks the reader to stop and give the pipe back (a hand-off to the background).
        let give_back = Arc::new(tokio::sync::Notify::new());
        let sink = ctx.output.clone();
        let flush = {
            let pending = pending.clone();
            let sink = sink.clone();
            move || {
                let text = std::mem::take(&mut *pending.lock().unwrap());
                if let (Some(s), false) = (&sink, text.is_empty()) {
                    let t = strip_ansi(&text);
                    if !t.is_empty() {
                        let (w, cut) = live_window(&t);
                        s(if cut { format!("{LIVE_TRUNCATED}{w}") } else { w });
                    }
                }
            }
        };
        let live = LiveFlusher {
            task: {
                let flush = flush.clone();
                tokio::spawn(async move {
                    loop {
                        tokio::time::sleep(STREAM_INTERVAL).await;
                        flush();
                    }
                })
            },
            flush,
        };
        let read_all = {
            let collector = collector.clone();
            let pending = pending.clone();
            let detached = detached.clone();
            let give_back = give_back.clone();
            async move {
                let mut buf = vec![0u8; 8192];
                let mut carry: Vec<u8> = vec![];
                let mut handed = false;
                loop {
                    let read = tokio::select! {
                        r = out.read(&mut buf) => r,
                        _ = give_back.notified() => {
                            handed = true;
                            break;
                        }
                    };
                    match read {
                        Ok(0) | Err(_) => break,
                        // The call returned: drain for the process left holding the pipe, so its writes do not fail.
                        Ok(_) if detached.load(Ordering::Relaxed) => {}
                        Ok(n) => {
                            collector.lock().unwrap().add(&buf[..n]);
                            let mut p = pending.lock().unwrap();
                            push_utf8_lossy(&mut p, &mut carry, &buf[..n]);
                            if p.chars().count() > 2 * LIVE_MAX_CHARS {
                                let (kept, _) = live_window(&p);
                                *p = format!("{LIVE_TRUNCATED}{kept}");
                            }
                        }
                    }
                }
                if !carry.is_empty() {
                    pending.lock().unwrap().push_str(&String::from_utf8_lossy(&carry));
                }
                handed.then_some(out)
            }
        };
        let mut reading = tokio::spawn(read_all);
        // The call ends when the shell does. A process it left running in
        // the background (`server &`) may hold the pipe open for ever: after
        // a short grace, its output is no longer collected and it runs on.
        let mut ending = Ending::TimedOut;
        let status = match tokio::time::timeout(Duration::from_secs(timeout_s), child.wait()).await {
            Ok(st) => {
                // Only the command had the time limit; this wait for the pipe is its own.
                ending = Ending::Exited { left_running: tokio::time::timeout(jobs::READER_GRACE, &mut reading).await.is_err() };
                st.ok()
            }
            Err(_) if timeout_s >= hand_off_at() && reports_ends(ctx) => {
                give_back.notify_one();
                if let Ok(Some(out)) = reading.await {
                    drop(live);
                    let ((mut inline, cut), so_far) = {
                        let mut c = collector.lock().unwrap();
                        (c.inline(), c.take_all())
                    };
                    if cut {
                        inline = format!("...output truncated, the log below has more of it...\n\n{inline}");
                    }
                    let spec = jobs::Start {
                        session_id: ctx.session_id.as_deref().unwrap_or(""),
                        dir: ctx.artifacts_dir().join(jobs::DIR),
                        command: &command,
                        description: &description,
                        wait: true,
                        reports: true,
                        check_in: Some(jobs::check_in_every()),
                    };
                    // Until the job owns the process the guard still ends its group, so a failed hand-off leaves nothing running.
                    let job = jobs::adopt(child, out, spec, &so_far, Duration::from_secs(timeout_s)).map_err(|e| ToolError::Execution(format!("Command execution failed: {e}")))?;
                    group_guard.armed = false;
                    tracing::info!("shell_execute_handed_off number={} after_s={}{}", job.number, timeout_s, desc_tag);
                    return Ok(ToolOutput::Text(handed_off_text(&job, timeout_s, &inline)));
                }
                // The reader had already ended: nothing to hand over.
                terminate(pid, &mut child).await
            }
            Err(_) => {
                let st = terminate(pid, &mut child).await;
                if tokio::time::timeout(jobs::READER_GRACE, &mut reading).await.is_err() {
                    reading.abort();
                }
                st
            }
        };
        detached.store(true, Ordering::Relaxed);
        drop(live);
        group_guard.armed = false;
        let (code, signal) = exit_parts(status);
        let mut col = collector.lock().unwrap();
        tracing::info!("shell_execute_complete exit_code={:?} output_bytes={}{}", code, col.total, desc_tag);
        let ok = code == Some(0) && signal.is_none();
        let aborted = ending == Ending::TimedOut;
        let status_line = if !aborted && ok {
            "[Succeeded]".to_string()
        } else if aborted {
            format!("[Timed out after {timeout_s}s]")
        } else {
            format!("[Failed — exit code {}]", format_exit_code(code, signal))
        };
        let (inline, cut) = col.finalize();
        let mut result = if cut {
            match &col.spill_path {
                Some(p) => {
                    format!("{status_line}\n\n...output truncated{}{SPILL_NOTE}{}\n\n{inline}", if col.capped { " (spill file capped)" } else { "" }, p.display())
                }
                None => format!("{status_line}\n\n...output truncated\n\n{inline}"),
            }
        } else if aborted && inline.trim().is_empty() {
            format!("{status_line}\n\n(No output before timeout)")
        } else if inline.is_empty() {
            status_line
        } else {
            format!("{status_line}\n\n{inline}")
        };
        if aborted {
            result.push_str(&timeout_hint(timeout_s, &command));
        }
        if ending == (Ending::Exited { left_running: true }) {
            result.push_str(
                "\n\n<shell_metadata>\nThe command exited, but a process it started is still running in the background and holds its output; that output is not shown. Send a long-running process's output to a file (`cmd > out.log 2>&1 &`), or start it with background=true.\n</shell_metadata>",
            );
        }
        Ok(if ok && !aborted { ToolOutput::Text(result) } else { ToolOutput::Failed(result) })
    }
}

/// `~` and `~/rest` name the home folder; `~name` is another user's and is
/// left for `resolve_input` to refuse.
fn expand_home(path: &str, home: &str) -> String {
    match path.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') || rest.starts_with(std::path::MAIN_SEPARATOR) => format!("{home}{rest}"),
        _ => path.to_string(),
    }
}

/// How a foreground call ended, when it was not handed to the background.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Ending {
    /// The shell exited by itself. A process it started may still hold the
    /// output pipe; that output is no longer collected.
    Exited { left_running: bool },
    /// It ran past the time limit and was ended.
    TimedOut,
}

/// `stop`: end background command `number` of this session, wait until it
/// is gone, and say how it ended. Its end is [`jobs::End::StoppedByAgent`],
/// so no report message follows this result.
async fn stop_background(ctx: &ToolContext, number: u64) -> ToolResult {
    let session = ctx.session_id.as_deref().unwrap_or("");
    tracing::info!("shell_stop session_id={} number={}", session, number);
    if let Some(ended) = jobs::stop(session, number, jobs::End::StoppedByAgent).await {
        return Ok(ToolOutput::Text(jobs::stopped_text(&ended)));
    }
    let dir = ctx.artifacts_dir().join(jobs::DIR);
    let log = dir.join(format!("{number}.log"));
    match jobs::record(&dir, number).map(|r| jobs::JobState::of_record(&r)) {
        None => Err(ToolError::Execution(format!("There is no background command {number} in this session."))),
        Some(state) if jobs::outcome(session, number).is_some() || state.is_running() => {
            Err(ToolError::Execution(format!("Background command {number} did not end within the stop's limit; it may still be running. Output: {}", log.display())))
        }
        Some(_) => Ok(ToolOutput::Text(format!("[Background command {number} was not running: it had already ended]\nOutput: {}", log.display()))),
    }
}

/// A background call that does not say whether its end starts a turn.
const WAIT_MISSING: &str = "shell: background=true also needs wait; nothing was started. wait=true: the command ends by itself and its result starts your next turn (a build, tests, a download, a wait loop). wait=false: a server or watcher that keeps running; its end does not wake you.";

/// A foreground call that runs this long is handed to the background
/// instead of ended: [`MAX_TIMEOUT_SECONDS`], or
/// `OPENAGENTD_SHELL_HAND_OFF_SECONDS` when that is a whole number above 0
/// (a test does not wait 270 s).
fn hand_off_at() -> u64 {
    std::env::var("OPENAGENTD_SHELL_HAND_OFF_SECONDS").ok().and_then(|v| v.trim().parse::<u64>().ok()).filter(|s| *s > 0).unwrap_or(MAX_TIMEOUT_SECONDS)
}

/// Whether the session hears when a background command ends (see [`jobs::REPORTS_META`]).
fn reports_ends(ctx: &ToolContext) -> bool {
    ctx.session_id.is_some() && ctx.metadata.lock().unwrap().get(jobs::REPORTS_META).is_some_and(|v| v == &Value::Bool(true))
}

/// What the model reads when a command at the ceiling carries on in the background.
fn handed_off_text(job: &jobs::Job, after_s: u64, so_far: &str) -> String {
    let so_far = if so_far.trim().is_empty() { "(No output yet)" } else { so_far };
    let started = jobs::started_text(job);
    let rest = started.split_once('\n').map_or("", |(_, r)| r);
    format!(
        "[Moved to the background after {after_s}s: command {}]\n\n{so_far}\n\n<shell_metadata>\nIt was still running at the {after_s}s foreground ceiling, so it was not stopped: it carries on as background command {}. Do not run it again.\n{rest}\n</shell_metadata>",
        job.number, job.number
    )
}

/// Model-facing advice after a foreground timeout: raise the timeout while
/// under [`MAX_TIMEOUT_SECONDS`], otherwise move the command to the background.
fn timeout_hint(timeout_s: u64, command: &str) -> String {
    let advice = if timeout_s < MAX_TIMEOUT_SECONDS {
        format!(
            "If this command legitimately takes longer, retry with a higher timeout value (at most {MAX_TIMEOUT_SECONDS}), or run it with background=true and wait=true if it may exceed {MAX_TIMEOUT_SECONDS}s."
        )
    } else {
        format!(
            "{MAX_TIMEOUT_SECONDS}s is the foreground ceiling. Rerun it with background=true and wait=true: its result arrives as a message when it exits, and its output is saved to a log you can read meanwhile."
        )
    };
    let search = if walks_every_folder(command) {
        " A recursive grep or find reads every folder, build output and dependencies included: search with `rg PATTERN DIR` or list with `rg --files -g 'GLOB' DIR`, which skip what .gitignore ignores, and give a folder rather than ~ or /."
    } else {
        ""
    };
    format!("\n\n<shell_metadata>\nCommand timed out after {timeout_s}s. {advice}{search}\n</shell_metadata>")
}

/// Whether `command` runs a recursive `grep` or a `find` (not `git grep` or `rg`).
fn walks_every_folder(command: &str) -> bool {
    static R: OnceLock<regex::Regex> = OnceLock::new();
    R.get_or_init(|| regex::Regex::new(r"(?:^|[;&|(\n])\s*(?:\w+=\S*\s+)*(?:grep\b[^|;&\n]*\s-[a-zA-Z]*[rR]|find\s)").unwrap()).is_match(command)
}

#[cfg(windows)]
#[allow(unsafe_code)]
pub(crate) fn unsafe_file_from_reader(r: os_pipe::PipeReader) -> std::fs::File {
    use std::os::windows::io::{FromRawHandle, IntoRawHandle};
    // SAFETY: `into_raw_handle` hands over sole ownership of an open handle.
    unsafe { std::fs::File::from_raw_handle(r.into_raw_handle()) }
}

#[cfg(test)]
mod tests;
