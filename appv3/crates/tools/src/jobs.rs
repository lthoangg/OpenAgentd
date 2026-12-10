//! Background `shell` commands. Each gets a number, a log file and a record
//! file in its session's `commands/` folder, and stays in the session's
//! list until it ends. The agent crate installs a handler
//! ([`set_event_handler`]) that turns a start, a check-in or an end into an
//! event and, for a session that is told ([`REPORTS_META`]), a message to it.

mod state;

pub use state::{JobEvent, JobMachine, JobState};

use crate::shell::{strip_ansi_bytes, terminate};
use appv3_core::machine::{self, Machine};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncReadExt;
use tokio::sync::{mpsc, watch};

/// The folder under a session's artifacts that holds `<n>.log` and `<n>.json`.
pub const DIR: &str = "commands";
/// Turn metadata: `true` in a turn whose session is told when its commands
/// end. The agent crate sets it for every session: a delegated session's
/// reply waits for the commands it waits for, so their result starts the
/// turn that answers.
pub const REPORTS_META: &str = "command_reports";
/// How often the session hears that a command it waits for still runs. The
/// command is never ended for running long: the agent decides what to do.
/// Often enough that a stuck command does not hold the session for long.
pub const CHECK_IN_EVERY: Duration = Duration::from_secs(30 * 60);

/// [`CHECK_IN_EVERY`], or `OPENAGENTD_COMMAND_CHECK_IN_SECONDS` when that
/// is a whole number above 0 (a test instance sees a check-in in seconds).
pub fn check_in_every() -> Duration {
    std::env::var("OPENAGENTD_COMMAND_CHECK_IN_SECONDS").ok().and_then(|v| v.trim().parse::<u64>().ok()).filter(|s| *s > 0).map_or(CHECK_IN_EVERY, Duration::from_secs)
}
/// The log keeps at least this much of the newest output.
const LOG_KEEP_BYTES: u64 = 10 * 1024 * 1024;
const TAIL_BYTES: usize = 64 * 1024;
/// What an end report quotes from the end of the output.
pub const TAIL_LINES: usize = 40;
const TAIL_CHARS: usize = 8_000;
/// How long output is still read after the command itself ended: a process
/// it left behind may hold the pipe open for ever. This crate's unit tests
/// wait less for a test that leaves one behind.
pub(crate) const READER_GRACE: Duration = if cfg!(test) { Duration::from_millis(300) } else { Duration::from_secs(1) };

/// A background command, as started.
#[derive(Clone, Debug, PartialEq)]
pub struct Job {
    pub session_id: String,
    /// Counts from 1 within the session.
    pub number: u64,
    pub pid: u32,
    pub command: String,
    pub description: String,
    /// The session counts as working until this ends.
    pub wait: bool,
    /// The session is told when this ends (see [`REPORTS_META`]).
    pub reports: bool,
    /// Unix seconds.
    pub started_at: u64,
    pub log_path: PathBuf,
}

/// Why a command is no longer running.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    /// It ended by itself.
    Exited,
    /// It ran into the 2-hour limit an earlier version had and was ended.
    /// Nothing ends a command this way any more; old records still read it.
    TimedOut,
    /// The user stopped this command from the session's list.
    StoppedByUser,
    /// The agent stopped it with `shell` `stop`: the call's result already
    /// says how it ended, so no report follows.
    StoppedByAgent,
    /// The user stopped the session's turn.
    TurnStopped,
    SessionDeleted,
    /// The server shut down. The next start reports it ([`take_cut_off`]).
    Shutdown,
}

impl End {
    /// The end `word` names (see [`End::as_str`]).
    pub fn parse(word: &str) -> Option<End> {
        [End::Exited, End::TimedOut, End::StoppedByUser, End::StoppedByAgent, End::TurnStopped, End::SessionDeleted, End::Shutdown].into_iter().find(|e| e.as_str() == word)
    }

    pub fn as_str(self) -> &'static str {
        match self {
            End::Exited => "exited",
            End::TimedOut => "timed_out",
            End::StoppedByUser => "stopped_by_user",
            End::StoppedByAgent => "stopped_by_agent",
            End::TurnStopped => "turn_stopped",
            End::SessionDeleted => "session_deleted",
            End::Shutdown => "shutdown",
        }
    }

    /// Whether the agent hears of this end. Stopping the turn or deleting
    /// the session must not start another turn, a stop by the agent was
    /// answered by its own call, and a shutdown is reported by the next start.
    pub fn tells_agent(self) -> bool {
        matches!(self, End::Exited | End::TimedOut | End::StoppedByUser)
    }
}

/// A command that ended, with the end of its output.
#[derive(Clone, Debug)]
pub struct Ended {
    pub job: Job,
    pub end: End,
    pub code: Option<i32>,
    pub signal: Option<i32>,
    pub ran: Duration,
    /// The last [`TAIL_LINES`] lines of output, ANSI codes removed.
    pub tail: String,
    /// Lines of output in all.
    pub lines: usize,
}

impl Ended {
    pub fn succeeded(&self) -> bool {
        self.end == End::Exited && self.code == Some(0) && self.signal.is_none()
    }
}

/// A command the session waits for that still runs, at a check-in
/// ([`CHECK_IN_EVERY`]), with its output so far.
#[derive(Clone, Debug)]
pub struct Progress {
    pub job: Job,
    pub ran: Duration,
    /// The last [`TAIL_LINES`] lines of output so far, ANSI codes removed.
    pub tail: String,
    /// Lines of output so far.
    pub lines: usize,
}

#[derive(Clone, Debug)]
pub enum Event {
    Started(Job),
    /// It still runs: see [`Progress`].
    StillRunning(Arc<Progress>),
    Ended(Arc<Ended>),
}

type Handler = Box<dyn Fn(Event) + Send + Sync>;

static HANDLER: OnceLock<Handler> = OnceLock::new();

/// Wire starts and ends to the session runtime (lives in the agent crate).
pub fn set_event_handler(f: impl Fn(Event) + Send + Sync + 'static) {
    let _ = HANDLER.set(Box::new(f));
}

fn emit(event: Event) {
    if let Some(h) = HANDLER.get() {
        h(event);
    }
}

type Outcome = watch::Receiver<Option<Arc<Ended>>>;

/// A command of this process. `state` is the one answer to whether it runs
/// and whether the session waits for it; the supervisor moves it
/// ([`JobEvent::Finish`]) under the registry lock, before anyone hears.
struct Live {
    job: Job,
    state: JobState,
    stop: mpsc::UnboundedSender<End>,
    /// Resolves with the end's details once `state` says it ended.
    outcome: Outcome,
}

impl Live {
    fn running(&self) -> bool {
        self.state.is_running()
    }
}

#[derive(Default)]
struct Session {
    /// The last number given out; 0 until the folder was read.
    last: u64,
    live: BTreeMap<u64, Live>,
}

fn reg() -> &'static Mutex<HashMap<String, Session>> {
    static R: OnceLock<Mutex<HashMap<String, Session>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

/// The list's key for a session: its id without hyphens, so the stored
/// (hex) form and the API's hyphenated form name the same session.
pub fn key(session_id: &str) -> String {
    session_id.chars().filter(|c| *c != '-').collect::<String>().to_ascii_lowercase()
}

/// The commands of `session_id` still running, oldest first.
pub fn running(session_id: &str) -> Vec<Job> {
    reg().lock().unwrap().get(&key(session_id)).map(|s| s.live.values().filter(|l| l.running()).map(|l| l.job.clone()).collect()).unwrap_or_default()
}

/// Whether `session_id` waits for a command still running.
pub fn has_waited(session_id: &str) -> bool {
    reg().lock().unwrap().get(&key(session_id)).is_some_and(|s| s.live.values().any(|l| l.state.waits()))
}

/// Every session that [`has_waited`], by [`key`].
pub fn sessions_waiting() -> Vec<String> {
    reg().lock().unwrap().iter().filter(|(_, s)| s.live.values().any(|l| l.state.waits())).map(|(id, _)| id.clone()).collect()
}

/// Resolves to how command `number` of `session_id` ended; `None` when it
/// is not running.
pub fn outcome(session_id: &str, number: u64) -> Option<Outcome> {
    reg().lock().unwrap().get(&key(session_id)).and_then(|s| s.live.get(&number)).filter(|l| l.running()).map(|l| l.outcome.clone())
}

/// What [`start`] needs beside the prepared command.
pub struct Start<'a> {
    pub session_id: &'a str,
    /// The session's [`DIR`] folder.
    pub dir: PathBuf,
    pub command: &'a str,
    pub description: &'a str,
    pub wait: bool,
    pub reports: bool,
    /// Send [`Event::StillRunning`] this often while it runs
    /// ([`CHECK_IN_EVERY`] for a waited command).
    pub check_in: Option<Duration>,
}

/// Start `cmd` (program, arguments, directory and environment already set)
/// as a background command: its output goes to a log, and it is ended with
/// its process group when it is stopped.
pub fn start(mut cmd: tokio::process::Command, spec: Start<'_>) -> std::io::Result<Job> {
    std::fs::create_dir_all(&spec.dir)?;
    let (reader, writer) = os_pipe::pipe()?;
    let writer2 = writer.try_clone()?;
    // The task that supervises the child owns it: if that task is dropped
    // with its runtime, the command does not outlive it unwatched.
    cmd.stdout(writer).stderr(writer2).kill_on_drop(true);
    let output = output_reader(reader)?;
    launch(spec, output, b"", Duration::ZERO, move || {
        let mut cmd = cmd;
        let child = cmd.spawn();
        drop(cmd); // closes our copies of the pipe's write ends
        child
    })
}

/// Carry on a foreground command that already ran for `ran` as a
/// background command: `child` and the read end of its output are handed
/// over, and its log starts with `earlier`, the output read so far.
pub fn adopt(child: tokio::process::Child, output: OutputPipe, spec: Start<'_>, earlier: &[u8], ran: Duration) -> std::io::Result<Job> {
    std::fs::create_dir_all(&spec.dir)?;
    launch(spec, output, earlier, ran, move || Ok(child))
}

/// List a command, give it a log, and supervise the child `spawn` returns.
fn launch(spec: Start<'_>, output: OutputPipe, earlier: &[u8], ran: Duration, spawn: impl FnOnce() -> std::io::Result<tokio::process::Child>) -> std::io::Result<Job> {
    // The number is taken and the command listed under one lock, so two
    // calls of one turn never share a number.
    let mut r = reg().lock().unwrap();
    let session = r.entry(key(spec.session_id)).or_default();
    if session.last == 0 {
        session.last = last_recorded(&spec.dir);
    }
    let number = session.last.checked_add(1).ok_or_else(|| std::io::Error::other("this session has no command numbers left"))?;
    let log_path = spec.dir.join(format!("{number}.log"));
    let mut log = Log::create(log_path.clone(), LOG_KEEP_BYTES)?;
    if !earlier.is_empty() {
        log.add(earlier);
    }
    let child = spawn()?;
    session.last = number;
    let started = Instant::now().checked_sub(ran).unwrap_or_else(Instant::now);
    let job = Job {
        session_id: spec.session_id.to_string(),
        number,
        pid: child.id().unwrap_or(0),
        command: spec.command.to_string(),
        description: spec.description.to_string(),
        wait: spec.wait,
        reports: spec.reports,
        started_at: SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs().saturating_sub(ran.as_secs())).unwrap_or(0),
        log_path,
    };
    let record = spec.dir.join(format!("{number}.json"));
    let state = JobState::Running { wait: job.wait, reports: job.reports };
    write_record(&record, &job, &state, None);
    let (stop_tx, stop_rx) = mpsc::unbounded_channel();
    let (done_tx, done_rx) = watch::channel(None);
    session.live.insert(number, Live { job: job.clone(), state, stop: stop_tx, outcome: done_rx });
    drop(r);
    tracing::info!("shell_background_started session_id={} number={} pid={} wait={} command={}", job.session_id, number, job.pid, job.wait, crate::shell::clip(&job.command));
    let log = Arc::new(Mutex::new(log));
    let reading = tokio::spawn(read_output(output, log.clone()));
    tokio::spawn(supervise(Supervised { child, job: job.clone(), started, stop: stop_rx, check_in: spec.check_in, reading, log, done: done_tx, record }));
    emit(Event::Started(job.clone()));
    Ok(job)
}

/// What the model reads when its background call returns.
pub fn started_text(job: &Job) -> String {
    let report = match (job.reports, job.wait) {
        (true, true) => {
            "Its result arrives as a message when it exits, so do not poll for it: go on with other work or end your turn. While it runs, a message every 30 minutes says it still does."
        }
        (true, false) => {
            "It keeps running after your turn. If it exits, a message says so: at once while you are working, otherwise when your next turn starts. Read the log to check on it."
        }
        (false, _) => "No message arrives when it exits; read the log to check on it.",
    };
    format!("[Started in the background: command {}]\nOutput: {}\n{report} To end it early: {}.", job.number, job.log_path.display(), stop_hint(job))
}

/// How the model ends `job` itself: a `shell` call with `stop`, which waits
/// until it is gone and returns how it ended, so no report follows. A
/// `kill` of its own would read as a failure and send one.
pub fn stop_hint(job: &Job) -> String {
    format!("call shell with stop={}", job.number)
}

/// What a `shell` `stop` call returns: how the command ended and the end of
/// its output.
pub fn stopped_text(e: &Ended) -> String {
    let head = match e.end {
        End::StoppedByAgent => format!("[Stopped background command {}]", e.job.number),
        // It ended by itself before the stop reached it.
        _ if e.succeeded() => format!("[Background command {} had already succeeded]", e.job.number),
        _ => format!("[Background command {} had already ended: exit code {}]", e.job.number, crate::shell::format_exit_code(e.code, e.signal)),
    };
    format!("{head}\n{}\n{}", crate::shell::clip(&e.job.command), output_text(&e.tail, e.lines, &e.job.log_path))
}

/// The end of a command's output as a report quotes it: a caption that says
/// how much of it is shown and where the rest is, then the lines.
pub fn output_text(tail: &str, lines: usize, log: &Path) -> String {
    let shown = if tail.is_empty() { 0 } else { tail.split('\n').count() };
    let log = log.display();
    if lines == 0 {
        "No output.".to_string()
    } else if shown >= lines {
        format!("Output ({lines} {}, also in {log}):\n{tail}", if lines == 1 { "line" } else { "lines" })
    } else {
        format!("Last {shown} of {} lines (full output: {log}):\n{tail}", appv3_core::pystr::thousands(lines))
    }
}

/// The read end of a command's output, as [`output_reader`] opens it.
#[cfg(unix)]
pub type OutputPipe = tokio::net::unix::pipe::Receiver;
#[cfg(not(unix))]
pub type OutputPipe = tokio::fs::File;

/// The read end of the command's output. On Unix it is read without a
/// blocked thread, so giving up on it (a process the command left behind
/// keeps the pipe open) leaves nothing behind.
#[cfg(unix)]
pub(crate) fn output_reader(pipe: os_pipe::PipeReader) -> std::io::Result<OutputPipe> {
    tokio::net::unix::pipe::Receiver::from_owned_fd(pipe.into())
}

#[cfg(not(unix))]
pub(crate) fn output_reader(pipe: os_pipe::PipeReader) -> std::io::Result<OutputPipe> {
    Ok(tokio::fs::File::from_std(crate::shell::unsafe_file_from_reader(pipe)))
}

async fn read_output(mut pipe: impl tokio::io::AsyncRead + Unpin, log: Arc<Mutex<Log>>) {
    let mut buf = vec![0u8; 8192];
    loop {
        match pipe.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(n) => log.lock().unwrap().add(&buf[..n]),
        }
    }
}

struct Supervised {
    child: tokio::process::Child,
    job: Job,
    /// When the command started (before a foreground call handed it over).
    started: Instant,
    stop: mpsc::UnboundedReceiver<End>,
    check_in: Option<Duration>,
    reading: tokio::task::JoinHandle<()>,
    log: Arc<Mutex<Log>>,
    done: watch::Sender<Option<Arc<Ended>>>,
    record: PathBuf,
}

/// Owns the child until it ends. Only this task signals it, and only before
/// it is reaped, so a signal never reaches a process that reused its pid.
async fn supervise(s: Supervised) {
    let Supervised { mut child, job, started, mut stop, check_in, mut reading, log, done, record } = s;
    let mut ticks = check_in.map(|every| tokio::time::interval_at(tokio::time::Instant::now() + every, every));
    let (status, end) = loop {
        let tick = async {
            match ticks.as_mut() {
                Some(t) => {
                    t.tick().await;
                }
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            // An exit or a stop that is ready wins over a check-in.
            biased;
            st = child.wait() => break (st.ok(), End::Exited),
            Some(end) = stop.recv() => break (terminate(job.pid, &mut child).await, end),
            _ = tick => {
                let (tail, lines) = {
                    let l = log.lock().unwrap();
                    (l.tail_text(), l.lines())
                };
                tracing::info!("shell_background_check_in session_id={} number={} ran_s={} lines={}", job.session_id, job.number, started.elapsed().as_secs(), lines);
                emit(Event::StillRunning(Arc::new(Progress { job: job.clone(), ran: started.elapsed(), tail, lines })));
            }
        }
    };
    if tokio::time::timeout(READER_GRACE, &mut reading).await.is_err() {
        reading.abort();
    }
    let (code, signal) = crate::shell::exit_parts(status);
    let (tail, lines) = {
        let l = log.lock().unwrap();
        (l.tail_text(), l.lines())
    };
    let ended = Arc::new(Ended { job, end, code, signal, ran: started.elapsed(), tail, lines });
    // Ended before anyone hears of it: the session no longer waits, and a
    // reader of the registry finds the command gone. The record says how it
    // ended from the same state.
    let mut state = JobState::Running { wait: ended.job.wait, reports: ended.job.reports };
    {
        let mut r = reg().lock().unwrap();
        if let Some(live) = r.get_mut(&key(&ended.job.session_id)).and_then(|s| s.live.get_mut(&ended.job.number)) {
            let _ = machine::apply::<JobMachine>(&mut live.state, &JobEvent::Finish(end));
            state = live.state;
        }
        if let Some(session) = r.get_mut(&key(&ended.job.session_id)) {
            session.live.remove(&ended.job.number);
        }
    }
    write_record(&record, &ended.job, &state, Some(&ended));
    tracing::info!("shell_background_ended session_id={} number={} end={} exit_code={:?} lines={}", ended.job.session_id, ended.job.number, end.as_str(), code, lines);
    let _ = done.send(Some(ended.clone()));
    emit(Event::Ended(ended));
}

/// How long a stop waits for the command to be gone: past the shell tool's
/// SIGTERM grace, its wait after SIGKILL, and [`READER_GRACE`].
const STOP_LIMIT: Duration = Duration::from_secs(10);

async fn stop_these(targets: Vec<(mpsc::UnboundedSender<End>, Outcome)>, end: End) -> usize {
    for (stop, _) in &targets {
        let _ = stop.send(end);
    }
    let mut stopped = 0;
    for (_, mut outcome) in targets {
        if tokio::time::timeout(STOP_LIMIT, outcome.wait_for(Option::is_some)).await.is_ok_and(|r| r.is_ok()) {
            stopped += 1;
        }
    }
    stopped
}

/// End command `number` of `session_id` and wait until it is gone: how it
/// ended (by `end`, or by itself just before). `None` when it was not
/// running or did not go within [`STOP_LIMIT`].
pub async fn stop(session_id: &str, number: u64, end: End) -> Option<Arc<Ended>> {
    let (tx, mut outcome) = reg().lock().unwrap().get(&key(session_id)).and_then(|s| s.live.get(&number)).map(|l| (l.stop.clone(), l.outcome.clone()))?;
    let _ = tx.send(end);
    let ended = tokio::time::timeout(STOP_LIMIT, outcome.wait_for(Option::is_some)).await.ok()?.ok()?;
    ended.clone()
}

/// End the commands of `session_id` (only those it waits for with
/// `only_waited`) and wait until they are gone. Returns how many ended.
pub async fn stop_session(session_id: &str, end: End, only_waited: bool) -> usize {
    let targets: Vec<_> = reg()
        .lock()
        .unwrap()
        .get(&key(session_id))
        .map(|s| s.live.values().filter(|l| l.job.wait || !only_waited).map(|l| (l.stop.clone(), l.outcome.clone())).collect())
        .unwrap_or_default();
    stop_these(targets, end).await
}

/// End every command of every session (the server shuts down).
pub async fn stop_all(end: End) -> usize {
    let targets: Vec<_> = reg().lock().unwrap().values().flat_map(|s| s.live.values().map(|l| (l.stop.clone(), l.outcome.clone()))).collect();
    stop_these(targets, end).await
}

// ── records on disk ──────────────────────────────────────────────────────────

fn write_record(path: &Path, job: &Job, state: &JobState, ended: Option<&Ended>) {
    let mut v = json!({
        "number": job.number,
        "pid": job.pid,
        "command": job.command,
        "description": job.description,
        "wait": job.wait,
        "reports": job.reports,
        "started_at": job.started_at,
    });
    if let Some(end) = state.record_end() {
        v["end"] = json!(end);
    }
    if let Some(e) = ended {
        v["exit_code"] = json!(e.code);
        v["signal"] = json!(e.signal);
        v["ran_seconds"] = json!(e.ran.as_secs());
    }
    if let Err(e) = std::fs::write(path, v.to_string()) {
        tracing::warn!("shell_background_record_failed path={} error={}", path.display(), e);
    }
}

/// The highest command number recorded in `dir`.
fn last_recorded(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries.flatten().filter_map(|e| e.path().file_stem()?.to_str()?.parse::<u64>().ok()).max().unwrap_or(0)
}

/// The commands a server that shut down or crashed left behind, each taken
/// once: every record under `sessions_root` that still reads running (or
/// ended by the shutdown) and is not running in this process. Their
/// processes are not signalled: a pid from an earlier run may be anyone's.
pub fn take_cut_off(sessions_root: &Path) -> Vec<Job> {
    let mut out = vec![];
    let Ok(sessions) = std::fs::read_dir(sessions_root) else { return out };
    for session in sessions.flatten() {
        let session_id = session.file_name().to_string_lossy().into_owned();
        let dir = session.path().join(DIR);
        let Ok(records) = std::fs::read_dir(&dir) else { continue };
        for record in records.flatten().map(|r| r.path()).filter(|p| p.extension().is_some_and(|x| x == "json")) {
            let Some(mut v) = std::fs::read_to_string(&record).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { continue };
            let Some(number) = v.get("number").and_then(Value::as_u64) else { continue };
            // Only a record that never ended, or one the shutdown ended, and
            // that this process does not run: the table decides.
            let Some(lost) = JobMachine::step(&JobState::of_record(&v), &JobEvent::Lose) else { continue };
            if outcome(&session_id, number).is_some() {
                continue;
            }
            let text = |k: &str| v.get(k).and_then(Value::as_str).unwrap_or("").to_string();
            let flag = |k: &str| v.get(k).and_then(Value::as_bool).unwrap_or(false);
            out.push(Job {
                session_id: session_id.clone(),
                number,
                pid: v.get("pid").and_then(Value::as_u64).unwrap_or(0) as u32,
                command: text("command"),
                description: text("description"),
                wait: flag("wait"),
                reports: flag("reports"),
                started_at: v.get("started_at").and_then(Value::as_u64).unwrap_or(0),
                log_path: dir.join(format!("{number}.log")),
            });
            v["end"] = json!(lost.record_end());
            if let Some(o) = v.as_object_mut() {
                o.remove("state");
            }
            if let Err(e) = std::fs::write(&record, v.to_string()) {
                tracing::warn!("shell_background_record_failed path={} error={}", record.display(), e);
            }
        }
    }
    out.sort_by(|a, b| (&a.session_id, a.number).cmp(&(&b.session_id, b.number)));
    out
}

// ── the log ──────────────────────────────────────────────────────────────────

/// The most of a log one read returns: a client that opens a long log sees
/// its end, and one that follows it gets the rest over later reads.
pub const READ_MAX: u64 = 256 * 1024;

/// The `commands/` folder of `session_id` (its API id).
pub fn session_dir(session_id: &str) -> PathBuf {
    crate::paths::session_artifacts_dir(Some(session_id)).join(DIR)
}

/// The record of command `number` in `dir` (see [`write_record`]).
pub fn record(dir: &Path, number: u64) -> Option<Value> {
    std::fs::read_to_string(dir.join(format!("{number}.json"))).ok().and_then(|t| serde_json::from_str(&t).ok())
}

/// A piece of a command's log, for a client that shows it as it grows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LogPiece {
    pub text: String,
    /// Where `text` starts in the file.
    pub from: u64,
    /// Where the next read starts.
    pub next: u64,
    pub size: u64,
    /// Output before `from` was left out: the log is longer than one read.
    pub earlier_hidden: bool,
    /// The file got shorter than the asked offset (it was cut back), so
    /// this read starts over: the client drops what it showed.
    pub reset: bool,
}

/// Read the log at `path` from byte `from`, at most `max` bytes. Without
/// `from` (or past the end of a log that was cut back), the read takes its
/// last `max` bytes, from a line start. With `whole_lines` (the command
/// still writes), a read ends after its last full line, so a line arrives
/// in one piece; one longer than a read is the exception. A read never
/// ends inside a character.
pub fn read_log(path: &Path, from: Option<u64>, max: u64, whole_lines: bool) -> std::io::Result<LogPiece> {
    let mut file = std::fs::File::open(path)?;
    let size = file.metadata()?.len();
    let reset = from.is_some_and(|f| f > size);
    let follow = from.filter(|f| *f <= size);
    let mut start = follow.unwrap_or_else(|| size.saturating_sub(max));
    file.seek(SeekFrom::Start(start))?;
    let mut buf = Vec::new();
    file.take((size - start).min(max)).read_to_end(&mut buf)?;
    let earlier_hidden = follow.is_none() && start > 0;
    if earlier_hidden {
        if let Some(i) = buf.iter().position(|b| *b == b'\n') {
            buf.drain(..=i);
            start += i as u64 + 1;
        }
    }
    if whole_lines {
        if let Some(i) = buf.iter().rposition(|b| *b == b'\n') {
            buf.truncate(i + 1);
        }
    }
    if let Err(e) = std::str::from_utf8(&buf) {
        if e.error_len().is_none() {
            buf.truncate(e.valid_up_to());
        }
    }
    let next = start + buf.len() as u64;
    Ok(LogPiece { text: String::from_utf8_lossy(&buf).into_owned(), from: start, next, size, earlier_hidden, reset })
}

/// A command's output on disk, ANSI codes removed, with its end kept in
/// memory for the report. The file is cut back to its newest `keep` bytes
/// each time it reaches twice that.
struct Log {
    path: PathBuf,
    file: Option<std::fs::File>,
    size: u64,
    keep: u64,
    tail: VecDeque<u8>,
    newlines: usize,
    last: Option<u8>,
}

impl Log {
    fn create(path: PathBuf, keep: u64) -> std::io::Result<Self> {
        let file = std::fs::File::create(&path)?;
        Ok(Self { path, file: Some(file), size: 0, keep, tail: VecDeque::new(), newlines: 0, last: None })
    }

    fn add(&mut self, chunk: &[u8]) {
        let clean = strip_ansi_bytes(chunk);
        let Some(&last) = clean.last() else { return };
        self.newlines += clean.iter().filter(|b| **b == b'\n').count();
        self.last = Some(last);
        self.tail.extend(&clean);
        let over = self.tail.len().saturating_sub(TAIL_BYTES);
        self.tail.drain(..over);
        if let Some(f) = self.file.as_mut() {
            if f.write_all(&clean).is_err() {
                self.file = None;
                return;
            }
            self.size += clean.len() as u64;
            if self.size >= self.keep * 2 {
                self.cut_back();
            }
        }
    }

    /// Rewrite the file as its newest `keep` bytes, from a line start.
    fn cut_back(&mut self) {
        self.file = None;
        let Ok(all) = std::fs::read(&self.path) else { return };
        let cut = all.len().saturating_sub(self.keep as usize);
        let from = all[cut..].iter().position(|b| *b == b'\n').map_or(cut, |i| cut + i + 1);
        let mut kept = format!("...earlier output dropped ({from} bytes)...\n").into_bytes();
        kept.extend_from_slice(&all[from..]);
        if std::fs::write(&self.path, &kept).is_ok() {
            self.size = kept.len() as u64;
            self.file = std::fs::OpenOptions::new().append(true).open(&self.path).ok();
        }
    }

    /// Lines of output so far; an unfinished last line counts.
    fn lines(&self) -> usize {
        self.newlines + usize::from(self.last.is_some_and(|b| b != b'\n'))
    }

    /// The last [`TAIL_LINES`] lines, at most [`TAIL_CHARS`] characters.
    fn tail_text(&self) -> String {
        let bytes: Vec<u8> = self.tail.iter().copied().collect();
        let text = String::from_utf8_lossy(&bytes);
        let text = text.trim_start_matches('\u{FFFD}').trim_end_matches('\n');
        let lines: Vec<&str> = text.split('\n').collect();
        let text = lines[lines.len().saturating_sub(TAIL_LINES)..].join("\n");
        let n = text.chars().count();
        if n > TAIL_CHARS {
            text.chars().skip(n - TAIL_CHARS).collect()
        } else {
            text
        }
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    /// `stop_all` ends every command in the process. nextest runs each test
    /// in its own process; `cargo test` runs them as threads of one, where a
    /// shutdown would end the other tests' commands. Tests that start
    /// commands share this lock, and the shutdown test takes it alone.
    static COMMANDS: std::sync::LazyLock<tokio::sync::RwLock<()>> = std::sync::LazyLock::new(|| tokio::sync::RwLock::new(()));

    /// `sh -c script`, in its own process group as the shell tool starts it.
    fn sh(script: &str) -> tokio::process::Command {
        let mut cmd = tokio::process::Command::new("sh"); // posix-only: this module's tests are unix-only
        cmd.args(["-c", script]).stdin(std::process::Stdio::null()).process_group(0);
        cmd
    }

    fn spec<'a>(session_id: &'a str, dir: &Path, command: &'a str) -> Start<'a> {
        Start { session_id, dir: dir.join(DIR), command, description: "", wait: false, reports: true, check_in: None }
    }

    async fn ended(job: &Job) -> Arc<Ended> {
        let mut outcome = outcome(&job.session_id, job.number).expect("the command is listed while it runs");
        let got = tokio::time::timeout(Duration::from_secs(20), outcome.wait_for(Option::is_some)).await.expect("the command ends").unwrap().clone();
        got.unwrap()
    }

    fn log_with(text: &str) -> (tempfile::TempDir, PathBuf) {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("1.log");
        std::fs::write(&path, text).unwrap();
        (d, path)
    }

    #[test]
    fn a_log_is_read_from_an_offset_and_a_running_one_up_to_its_last_full_line() {
        let (_d, path) = log_with("one\ntwo\nthr");
        let first = read_log(&path, None, READ_MAX, true).unwrap();
        assert_eq!((first.text.as_str(), first.from, first.next, first.size, first.earlier_hidden, first.reset), ("one\ntwo\n", 0, 8, 11, false, false));
        let rest = read_log(&path, Some(first.next), READ_MAX, false).unwrap();
        assert_eq!((rest.text.as_str(), rest.next), ("thr", 11));
        let none = read_log(&path, Some(11), READ_MAX, true).unwrap();
        assert_eq!((none.text.as_str(), none.next), ("", 11));
        // A line with no end yet arrives as it is: nothing else would show it.
        let partial = read_log(&path, Some(8), READ_MAX, true).unwrap();
        assert_eq!(partial.text, "thr");
    }

    #[test]
    fn a_long_log_opens_at_its_end_from_a_line_start() {
        let (_d, path) = log_with("aaaa\nbbbb\ncccc\n");
        let piece = read_log(&path, None, 8, false).unwrap();
        assert_eq!((piece.text.as_str(), piece.from, piece.next, piece.earlier_hidden), ("cccc\n", 10, 15, true));
    }

    #[test]
    fn a_log_cut_back_below_the_offset_starts_over() {
        let (_d, path) = log_with("tail\n");
        let piece = read_log(&path, Some(900), READ_MAX, true).unwrap();
        assert_eq!((piece.text.as_str(), piece.from, piece.reset), ("tail\n", 0, true));
    }

    #[test]
    fn a_read_never_ends_inside_a_character() {
        let (_d, path) = log_with("é");
        let piece = read_log(&path, Some(0), 1, true).unwrap();
        assert_eq!((piece.text.as_str(), piece.next), ("", 0));
        let whole = read_log(&path, Some(0), READ_MAX, true).unwrap();
        assert_eq!((whole.text.as_str(), whole.next), ("é", 2));
        assert!(read_log(&path.with_file_name("9.log"), None, READ_MAX, true).is_err(), "a missing log is an error");
    }

    #[tokio::test]
    async fn a_command_gets_a_number_a_log_and_a_record() {
        let _commands = COMMANDS.read().await;
        let d = tempfile::tempdir().unwrap();
        let script = "echo one; echo two 1>&2; exit 3";
        let job = start(sh(script), spec("s-capture", d.path(), script)).unwrap();
        assert_eq!((job.number, job.log_path.clone()), (1, d.path().join("commands/1.log")));
        let e = ended(&job).await;
        assert_eq!((e.end, e.code, e.lines), (End::Exited, Some(3), 2));
        assert!(!e.succeeded());
        assert_eq!(e.tail, "one\ntwo");
        assert_eq!(std::fs::read_to_string(&job.log_path).unwrap(), "one\ntwo\n");
        let record: Value = serde_json::from_str(&std::fs::read_to_string(d.path().join("commands/1.json")).unwrap()).unwrap();
        assert_eq!((record["end"].as_str(), record["exit_code"].as_i64(), record["command"].as_str()), (Some("exited"), Some(3), Some(script)));
        assert!(record.get("state").is_none(), "the record keeps no state string beside `end`");
        assert!(running("s-capture").is_empty(), "an ended command leaves the list");
        // The next command of the session takes the next number, also after a restart cleared the list.
        reg().lock().unwrap().remove(&key("s-capture"));
        let next = start(sh("true"), spec("s-capture", d.path(), "true")).unwrap();
        assert_eq!(next.number, 2);
        assert!(ended(&next).await.succeeded());
    }

    #[tokio::test]
    async fn the_session_waits_only_for_a_waited_command() {
        let _commands = COMMANDS.read().await;
        let d = tempfile::tempdir().unwrap();
        let server = start(sh("sleep 30"), spec("s-wait", d.path(), "sleep 30")).unwrap();
        assert!(!has_waited("s-wait") && !sessions_waiting().contains(&key("s-wait")));
        let build = start(sh("sleep 30"), Start { wait: true, ..spec("s-wait", d.path(), "sleep 30") }).unwrap();
        assert!(has_waited("S-WAIT") && sessions_waiting().contains(&key("s-wait")), "the id's hyphenated and stored forms name one session");
        assert_eq!(running("s-wait").iter().map(|j| j.number).collect::<Vec<_>>(), [server.number, build.number]);
        // Stopping the turn ends what the session waits for and leaves the server.
        assert_eq!(stop_session("s-wait", End::TurnStopped, true).await, 1);
        assert_eq!(running("s-wait"), std::slice::from_ref(&server));
        assert!(!has_waited("s-wait"));
        // Deleting the session ends the rest.
        assert_eq!(stop_session("s-wait", End::SessionDeleted, false).await, 1);
        assert!(running("s-wait").is_empty());
    }

    #[tokio::test]
    async fn a_stop_ends_the_whole_process_group_and_says_why() {
        use nix::sys::signal::kill;
        use nix::unistd::Pid;
        let _commands = COMMANDS.read().await;
        let d = tempfile::tempdir().unwrap();
        let pidfile = d.path().join("child");
        let script = format!("sleep 60 & echo $! > '{}'; wait", pidfile.display());
        let job = start(sh(&script), spec("s-stop", d.path(), &script)).unwrap();
        while std::fs::read_to_string(&pidfile).map(|s| s.trim().is_empty()).unwrap_or(true) {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let child = Pid::from_raw(std::fs::read_to_string(&pidfile).unwrap().trim().parse().unwrap());
        let outcome = outcome("s-stop", job.number).unwrap();
        let stopped = stop("s-stop", job.number, End::StoppedByUser).await.expect("it was running");
        let e = outcome.borrow().clone().unwrap();
        assert_eq!((e.end, stopped.end), (End::StoppedByUser, End::StoppedByUser));
        assert!(kill(child, None).is_err(), "the command's child outlived the stop");
        assert!(stop("s-stop", job.number, End::StoppedByUser).await.is_none(), "a command that ended cannot be stopped again");
    }

    /// A stop and the command's own exit land together: the supervisor moves
    /// the state once, so the record, the end its waiters read and the list
    /// all agree on whichever came first.
    #[tokio::test]
    async fn a_stop_racing_the_exit_ends_the_command_once() {
        let _commands = COMMANDS.read().await;
        let d = tempfile::tempdir().unwrap();
        for i in 0..12u64 {
            let session = format!("s-race-{i}");
            let job = start(sh("sleep 0.05"), Start { wait: true, ..spec(&session, d.path(), "sleep 0.05") }).unwrap();
            let mut watching = outcome(&session, job.number).unwrap();
            tokio::time::sleep(Duration::from_millis(40 + i)).await;
            let stopped = stop(&session, job.number, End::StoppedByUser).await;
            let ended = tokio::time::timeout(Duration::from_secs(20), watching.wait_for(Option::is_some)).await.unwrap().unwrap().clone().unwrap();
            assert!(matches!(ended.end, End::Exited | End::StoppedByUser), "{:?}", ended.end);
            match &stopped {
                None => assert_eq!(ended.end, End::Exited, "a stop that found nothing running lost the race"),
                Some(s) => assert_eq!(s.end, ended.end, "the stop and the waiters read different ends"),
            }
            let record: Value = serde_json::from_str(&std::fs::read_to_string(job.log_path.with_extension("json")).unwrap()).unwrap();
            assert_eq!(record["end"].as_str(), Some(ended.end.as_str()), "the record and the outcome disagree");
            assert!(running(&session).is_empty() && !has_waited(&session));
            assert!(stop(&session, job.number, End::StoppedByUser).await.is_none(), "a command ends once");
        }
    }

    /// A waited command that runs long is never ended for it: the session
    /// hears that it still runs, with its output so far, until it exits.
    #[tokio::test]
    async fn a_waited_command_checks_in_while_it_runs_and_is_never_ended_for_it() {
        static SEEN: Mutex<Vec<(u64, usize, String)>> = Mutex::new(Vec::new());
        let _commands = COMMANDS.read().await;
        set_event_handler(|event| {
            if let Event::StillRunning(p) = event {
                if p.job.session_id == "s-check-in" {
                    SEEN.lock().unwrap().push((p.job.number, p.lines, p.tail.clone()));
                }
            }
        });
        let d = tempfile::tempdir().unwrap();
        let script = "echo started; sleep 0.7; echo done";
        let job = start(sh(script), Start { wait: true, check_in: Some(Duration::from_millis(200)), ..spec("s-check-in", d.path(), script) }).unwrap();
        let e = ended(&job).await;
        assert_eq!((e.end, e.code, e.tail.as_str()), (End::Exited, Some(0), "started\ndone"), "the command ran to its end");
        let seen = SEEN.lock().unwrap().clone();
        assert!(seen.len() >= 2, "{seen:?}");
        assert!(seen.iter().all(|s| *s == (job.number, 1, "started".to_string())), "{seen:?}");
        assert!(!has_waited("s-check-in"));
    }

    #[tokio::test]
    async fn a_command_that_leaves_a_process_holding_its_output_still_ends() {
        let _commands = COMMANDS.read().await;
        let d = tempfile::tempdir().unwrap();
        // The shell exits at once; `sleep` keeps the pipe open.
        let job = start(sh("sleep 30 & echo left"), spec("s-orphan", d.path(), "sleep 30 &")).unwrap();
        let e = ended(&job).await;
        assert_eq!((e.end, e.code, e.tail.as_str()), (End::Exited, Some(0), "left"));
        assert!(e.ran < Duration::from_secs(10), "the end waited for the process left behind");
    }

    /// Quitting ends what the server started; the next start finds each
    /// command recorded as ended by the shutdown and reports it. (It holds
    /// [`COMMANDS`] alone, so ending "every command" ends only this test's.)
    #[tokio::test]
    async fn a_shutdown_ends_every_command_and_the_next_start_takes_them() {
        let _commands = COMMANDS.write().await;
        let root = tempfile::tempdir().unwrap();
        let in_session = |id: &str| root.path().join(id);
        let build = start(sh("sleep 60"), Start { wait: true, ..spec("sess-a", &in_session("sess-a"), "make build") }).unwrap();
        let server = start(sh("sleep 60"), spec("sess-b", &in_session("sess-b"), "make dev")).unwrap();
        let (a, b) = (outcome("sess-a", build.number).unwrap(), outcome("sess-b", server.number).unwrap());
        assert_eq!(stop_all(End::Shutdown).await, 2);
        assert!(running("sess-a").is_empty() && running("sess-b").is_empty());
        assert_eq!((a.borrow().as_ref().unwrap().end, b.borrow().as_ref().unwrap().end), (End::Shutdown, End::Shutdown));
        assert!(!End::Shutdown.tells_agent(), "a shutdown is reported by the next start, not while the server goes down");
        let cut = take_cut_off(root.path());
        assert_eq!(cut.iter().map(|j| (j.session_id.as_str(), j.command.as_str(), j.wait)).collect::<Vec<_>>(), [("sess-a", "make build", true), ("sess-b", "make dev", false)]);
    }

    #[tokio::test]
    async fn records_left_running_are_taken_once_as_cut_off() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join("sess-1").join(DIR);
        std::fs::create_dir_all(&dir).unwrap();
        let record = |n: u64, state: &str| {
            std::fs::write(
                dir.join(format!("{n}.json")),
                json!({"number": n, "pid": 1, "command": format!("cmd {n}"), "wait": n == 1, "reports": true, "state": state}).to_string(),
            )
            .unwrap()
        };
        record(1, "running");
        record(2, "exited");
        record(3, "shutdown");
        let cut = take_cut_off(d.path());
        assert_eq!(
            cut.iter().map(|j| (j.session_id.as_str(), j.number, j.wait, j.command.as_str())).collect::<Vec<_>>(),
            [("sess-1", 1, true, "cmd 1"), ("sess-1", 3, false, "cmd 3")]
        );
        assert_eq!(cut[0].log_path, dir.join("1.log"));
        assert!(take_cut_off(d.path()).is_empty(), "a cut-off command is reported once");
    }

    #[test]
    fn the_log_keeps_the_newest_output_and_counts_every_line() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("1.log");
        let mut log = Log::create(path.clone(), 100).unwrap();
        for i in 0..60 {
            log.add(format!("\x1b[32mline {i:03}\x1b[0m\n").as_bytes());
        }
        log.add(b"unfinished");
        assert_eq!(log.lines(), 61);
        let on_disk = std::fs::read_to_string(&path).unwrap();
        assert!(on_disk.len() < 300, "the log grew past twice its limit: {} bytes", on_disk.len());
        assert!(on_disk.starts_with("...earlier output dropped (") && on_disk.ends_with("line 059\nunfinished"), "{on_disk}");
        assert!(!on_disk.contains('\x1b'));
        let tail = log.tail_text();
        assert_eq!(tail.lines().count(), TAIL_LINES);
        assert!(tail.starts_with("line 021\n") && tail.ends_with("line 059\nunfinished"), "{tail}");
    }

    #[test]
    fn the_start_text_says_whether_a_message_will_come() {
        let job = |wait, reports| Job {
            session_id: "s".into(),
            number: 3,
            pid: 48211,
            command: "make".into(),
            description: String::new(),
            wait,
            reports,
            started_at: 0,
            log_path: PathBuf::from("/a/commands/3.log"),
        };
        let waited = started_text(&job(true, true));
        assert!(waited.starts_with("[Started in the background: command 3]\nOutput: /a/commands/3.log\n"), "{waited}");
        assert!(waited.contains("arrives as a message when it exits") && waited.ends_with("To end it early: call shell with stop=3."), "{waited}");
        assert!(waited.contains("a message every 30 minutes says it still does") && !waited.contains("ended after"), "{waited}");
        assert!(started_text(&job(false, true)).contains("If it exits, a message says so"));
        assert!(started_text(&job(true, false)).contains("No message arrives"));
    }
}
