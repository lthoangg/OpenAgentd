//! Background `shell` commands in a session: what the session is told when
//! one ends, and what it still waits for. The commands themselves (their
//! processes, logs and records) are `appv3_tools::jobs`.
//!
//! A command the session waits for is work coming back to it, like a
//! subagent: its end report starts the session's next turn. One it does not
//! wait for (a server) never starts a turn: a running turn reads the report
//! before its next step, an idle session at the start of its next turn.

use crate::delegation::report::deliver_agent_message;
use appv3_db::{self as db, DbPool};
use appv3_tools::jobs::{self, End, Ended, Event, Job, Progress};
use serde_json::{json, Map, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, OnceLock};

/// The sender of an end report (`extra.from_agent`).
pub const SENDER: &str = "shell";
/// `extra` key of an end report: the command and how it ended.
pub const EXIT_KEY: &str = "command_exit";
/// `extra` key of a check-in: a command the session waits for still runs.
pub const RUNNING_KEY: &str = "command_running";
/// `extra` key of the note a restart leaves: the numbers it cut off.
pub const CUT_OFF_KEY: &str = "commands_cut_off";
const COMMAND_CHARS: usize = 300;
/// Tags of the notes that list running commands, which a command's text
/// must not open or close.
const NOTE_TAGS: [&str; 2] = ["background_commands", "goal_reminder"];

/// Tell sessions when their background commands end. Call once at startup.
pub fn install() {
    jobs::set_event_handler(on_event);
}

/// End reports of waited commands not saved yet, by [`jobs::key`]: the
/// command has left the registry, but the row whose turn reads its result
/// is not queued yet, so the session still waits for it.
fn in_flight() -> &'static Mutex<HashMap<String, usize>> {
    static M: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

/// Counts one report of `session_id` in flight until dropped.
struct InFlight(String);

impl InFlight {
    fn new(session_id: &str) -> InFlight {
        let key = jobs::key(session_id);
        *in_flight().lock().unwrap().entry(key.clone()).or_default() += 1;
        InFlight(key)
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        let mut m = in_flight().lock().unwrap();
        if let Some(n) = m.get_mut(&self.0) {
            *n -= 1;
            if *n == 0 {
                m.remove(&self.0);
            }
        }
    }
}

fn on_event(event: Event) {
    match event {
        Event::Started(job) => publish_status(&job.session_id, false),
        Event::StillRunning(progress) => {
            // The session that waits for a command decides what to do with one that runs long.
            let Some(pool) = crate::manager::try_pool().filter(|_| progress.job.reports && progress.job.wait) else { return };
            tokio::spawn(async move {
                let content = crate::tool_mask::masked(still_running_text(&progress));
                if let Err(e) = deliver_agent_message(&progress.job.session_id, &content, still_running_extra(&progress), &pool).await {
                    tracing::warn!("background_command_check_in_failed session_id={} number={} error={}", progress.job.session_id, progress.job.number, e);
                }
            });
        }
        Event::Ended(ended) => {
            let pool = crate::manager::try_pool().filter(|_| ended.job.reports && ended.end.tells_agent());
            let Some(pool) = pool else {
                return publish_status(&ended.job.session_id, true);
            };
            // Before the registry's change is seen: until its report is
            // queued, the session still waits for this one.
            let held = ended.job.wait.then(|| InFlight::new(&ended.job.session_id));
            tokio::spawn(async move {
                if let Err(e) = report(&pool, &ended).await {
                    tracing::warn!("background_command_report_failed session_id={} number={} error={}", ended.job.session_id, ended.job.number, e);
                }
                drop(held);
                // After the report is saved: a client that reads the
                // session on this event finds the report's row.
                publish_status(&ended.job.session_id, true);
            });
        }
    }
}

/// A command of `session_id` started or (`ended`) is no longer running:
/// clients read again what the session waits for.
fn publish_status(session_id: &str, ended: bool) {
    let running = jobs::running(session_id);
    let payload = json!({"session_id": session_id, "running": running.len(), "waited": running.iter().filter(|j| j.wait).count(), "ended": ended});
    // With the session's `activity` once read (a waited command's start or
    // end moves it between `waiting` and `idle`); without a database (tests
    // of the job registry alone) the event goes out as it is.
    let Some(pool) = crate::manager::try_pool() else {
        return crate::broadcaster::publish("command_status", payload);
    };
    let sid = session_id.to_string();
    tokio::spawn(async move {
        let payload = crate::session_activity::with_activity(&pool, &sid, payload).await;
        crate::broadcaster::publish("command_status", payload);
    });
}

/// The commands of `session_id` still running, oldest first.
pub fn running(session_id: &str) -> Vec<Job> {
    jobs::running(session_id)
}

/// Whether `session_id` waits for a command still running: its result
/// starts the session's next turn, so the session is not finished. A
/// command that just ended counts until its report is queued.
pub fn has_waited(session_id: &str) -> bool {
    jobs::has_waited(session_id) || in_flight().lock().unwrap().contains_key(&jobs::key(session_id))
}

/// Every session that [`has_waited`], as API ids.
pub fn sessions_waiting() -> Vec<String> {
    let mut keys = jobs::sessions_waiting();
    keys.extend(in_flight().lock().unwrap().keys().cloned());
    keys.sort();
    keys.dedup();
    keys.iter().map(|k| db::codec::api_uuid(k)).collect()
}

/// The user stopped command `number` of `session_id` from its list. `false`
/// when it was not running.
pub async fn stop(session_id: &str, number: u64) -> bool {
    jobs::stop(session_id, number, End::StoppedByUser).await
}

/// The user stopped the session's run: end what it waits for, without a
/// report. Servers keep running. Returns how many ended.
pub async fn stop_waited(session_id: &str) -> usize {
    jobs::stop_session(session_id, End::TurnStopped, true).await
}

/// What a client showing command `number` of `session_id` (its API id)
/// reads: what the command is, whether it still runs, how it ended, and
/// its output from byte `from` (see [`jobs::read_log`]). `None` when the
/// session has no such command. A log that is gone reads `"output": null`.
/// Stored credentials are masked, as everywhere a command is shown.
pub fn output(session_id: &str, number: u64, from: Option<u64>) -> Option<Value> {
    let live = running(session_id).into_iter().find(|j| j.number == number);
    let dir = live.as_ref().and_then(|j| j.log_path.parent().map(|p| p.to_path_buf())).unwrap_or_else(|| jobs::session_dir(session_id));
    let record = jobs::record(&dir, number);
    if live.is_none() && record.is_none() {
        return None;
    }
    let field = |k: &str| record.as_ref().and_then(|r| r.get(k)).cloned().unwrap_or(Value::Null);
    let text = |k: &str| field(k).as_str().unwrap_or("").to_string();
    let (command, description, started_at, waited) = match &live {
        Some(j) => (j.command.clone(), j.description.clone(), json!(j.started_at), j.wait),
        None => (text("command"), text("description"), field("started_at"), field("wait").as_bool().unwrap_or(false)),
    };
    // A record that still reads running belongs to an earlier server run.
    let outcome = match (&live, record.as_ref().map(jobs::JobState::of_record)) {
        (Some(_), _) => Value::Null,
        (None, Some(jobs::JobState::Ended { end })) => {
            json!({"end": end.as_str(), "exit_code": field("exit_code"), "signal": field("signal"), "ran_seconds": field("ran_seconds")})
        }
        (None, _) => json!({"end": "cut_off", "exit_code": null, "signal": null, "ran_seconds": null}),
    };
    let piece = jobs::read_log(&dir.join(format!("{number}.log")), from, jobs::READ_MAX, live.is_some()).ok();
    let output =
        piece.map(|p| json!({"text": crate::tool_mask::masked(p.text), "from": p.from, "next": p.next, "size": p.size, "earlier_hidden": p.earlier_hidden, "reset": p.reset}));
    Some(json!({
        "number": number,
        "command": shown(&command),
        "description": shown(&description),
        "started_at": started_at,
        "waited": waited,
        "running": live.is_some(),
        "outcome": outcome,
        "output": output,
    }))
}

/// The session is deleted: end all its commands.
pub async fn stop_for_deleted_session(session_id: &str) -> usize {
    jobs::stop_session(session_id, End::SessionDeleted, false).await
}

/// The server shuts down: end every command. The next start reports them
/// ([`report_cut_off`]).
pub async fn stop_all() -> usize {
    jobs::stop_all(End::Shutdown).await
}

/// One line per command still running: its number, the command, how long
/// it has run, whether the session waits for it, and its log.
fn running_lines(jobs: &[Job], now: u64) -> String {
    let line = |j: &Job| {
        let ran = crate::retry::format_duration(now.saturating_sub(j.started_at) as f64);
        let waited = if j.wait { "waited for" } else { "not waited for" };
        format!("- command {} (`{}`), started {ran} ago, {waited}, output: {}", j.number, shown(&j.command).replace('`', "'"), j.log_path.display())
    };
    crate::goal::fence(&jobs.iter().map(line).collect::<Vec<_>>().join("\n"), &NOTE_TAGS)
}

fn unix_now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// What a goal's reminder says about the commands of `session_id` still
/// running; `None` when none is.
pub fn reminder_line(session_id: &str) -> Option<String> {
    let jobs = running(session_id);
    (!jobs.is_empty()).then(|| crate::prompts::s("goal_reminder_commands").replace("{commands}", &running_lines(&jobs, unix_now())))
}

/// The note compaction places after its summary while commands of
/// `session_id` run, so the agent neither forgets nor restarts them.
pub fn carry_note(session_id: &str) -> Option<String> {
    let jobs = running(session_id);
    (!jobs.is_empty()).then(|| crate::prompts::s("background_commands_note").replace("{commands}", &running_lines(&jobs, unix_now())))
}

/// A command as text for the transcript, the model and clients: one line,
/// cut to a length, with stored credentials masked. A command the model
/// typed a credential into must not show it here either.
pub fn shown(command: &str) -> String {
    one_line(&crate::tool_mask::masked(command.to_string()))
}

fn one_line(command: &str) -> String {
    let line = command.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut = crate::util::head_chars(&line, COMMAND_CHARS);
    if cut.len() < line.len() {
        format!("{cut}…")
    } else {
        line
    }
}

/// What the model reads when a command ends.
pub fn report_text(e: &Ended) -> String {
    let n = e.job.number;
    let ran = crate::retry::format_duration(e.ran.as_secs_f64());
    let head = match e.end {
        End::TimedOut => format!("[Background command {n} timed out: it was ended after {ran}, the limit for a command the session waits for]"),
        End::StoppedByUser => format!("[Background command {n} was stopped by the user after {ran}]"),
        _ if e.succeeded() => format!("[Background command {n} succeeded after {ran}]"),
        _ => format!("[Background command {n} failed: exit code {} after {ran}]", appv3_tools::shell::format_exit_code(e.code, e.signal)),
    };
    let log = e.job.log_path.display();
    let tail_lines = shown_lines(e);
    let output = if e.lines == 0 {
        "No output.".to_string()
    } else if tail_lines >= e.lines {
        format!("Output ({} {}, also in {log}):\n{}", e.lines, if e.lines == 1 { "line" } else { "lines" }, e.tail)
    } else {
        format!("Last {tail_lines} of {} lines (full output: {log}):\n{}", appv3_core::pystr::thousands(e.lines), e.tail)
    };
    format!("{head}\n{}\n{output}", shown(&e.job.command))
}

fn shown_lines(e: &Ended) -> usize {
    tail_lines(&e.tail)
}

fn tail_lines(tail: &str) -> usize {
    if tail.is_empty() {
        0
    } else {
        tail.split('\n').count()
    }
}

/// What the model reads when a command it waits for still runs at a
/// check-in. Laid out as an end report (a head line, the command, a
/// caption, the output) so clients draw both the same way.
pub fn still_running_text(p: &Progress) -> String {
    let n = p.job.number;
    let ran = crate::retry::format_duration(p.ran.as_secs_f64());
    let every = crate::retry::format_duration(jobs::check_in_every().as_secs_f64());
    let head = format!(
        "[Background command {n} is still running after {ran}, with no result yet. It keeps running: you hear again when it exits, or in {every}. If it is stuck or no longer needed, end it: {}]",
        jobs::end_command(&p.job)
    );
    let log = p.job.log_path.display();
    let quoted = tail_lines(&p.tail);
    let output = if p.lines == 0 {
        "No output yet.".to_string()
    } else if quoted >= p.lines {
        format!("Output so far ({} {}, also in {log}):\n{}", p.lines, if p.lines == 1 { "line" } else { "lines" }, p.tail)
    } else {
        format!("Last {quoted} of {} lines so far (full output: {log}):\n{}", appv3_core::pystr::thousands(p.lines), p.tail)
    };
    format!("{head}\n{}\n{output}", shown(&p.job.command))
}

fn still_running_extra(p: &Progress) -> Map<String, Value> {
    let mut extra = Map::new();
    extra.insert("from_agent".into(), json!(SENDER));
    extra.insert(
        RUNNING_KEY.into(),
        json!({
            "number": p.job.number,
            "command": shown(&p.job.command),
            "description": shown(&p.job.description),
            "ran_seconds": p.ran.as_secs(),
            "lines": p.lines,
            "shown_lines": tail_lines(&p.tail),
            "log_path": p.job.log_path.display().to_string(),
        }),
    );
    extra
}

fn report_extra(e: &Ended) -> Map<String, Value> {
    let mut extra = Map::new();
    extra.insert("from_agent".into(), json!(SENDER));
    extra.insert(
        EXIT_KEY.into(),
        json!({
            "number": e.job.number,
            "command": shown(&e.job.command),
            "description": shown(&e.job.description),
            "end": e.end.as_str(),
            "succeeded": e.succeeded(),
            "exit_code": e.code,
            "signal": e.signal,
            "ran_seconds": e.ran.as_secs(),
            "lines": e.lines,
            "shown_lines": shown_lines(e),
            "log_path": e.job.log_path.display().to_string(),
        }),
    );
    extra
}

async fn report(pool: &DbPool, e: &Ended) -> anyhow::Result<()> {
    // Stored credentials never leave a tool call; nor this, its late result.
    let content = crate::tool_mask::masked(report_text(e));
    tell(pool, &e.job.session_id, &content, report_extra(e), e.job.wait).await
}

/// Give `session_id` a message from `shell`. With `starts_turn`, an idle
/// session starts a turn on it. Without, it never starts one: a running
/// turn reads it before its next step, and an idle session keeps it as the
/// row its next turn begins after.
async fn tell(pool: &DbPool, session_id: &str, content: &str, extra: Map<String, Value>, starts_turn: bool) -> anyhow::Result<()> {
    if starts_turn {
        return deliver_agent_message(session_id, content, extra, pool).await;
    }
    let live = crate::manager::find_live_session_serving_session(session_id);
    // Under the lock a turn's last look at the queue takes, so a row queued
    // for a running turn is read by it or starts the turn after it.
    let _guard = match &live {
        Some(s) => Some(s.user_message_lock.lock().await),
        None => None,
    };
    let row = if live.as_ref().is_some_and(|s| s.has_active_user_turn()) {
        db::save_queued_user_message(pool, session_id, content, Some(extra)).await?
    } else {
        db::save_message(pool, session_id, db::NewMessage { extra: Some(extra), ..db::NewMessage::user(content) }).await?
    };
    crate::broadcaster::publish_session_activity(session_id, &row.created_at);
    Ok(())
}

/// What the model reads about the commands a restart cut off.
fn cut_off_text(jobs: &[Job]) -> String {
    let mut out = vec!["[OpenAgentd restarted while background commands of this session were running. It no longer tracks them, and their results are unknown.]".to_string()];
    out.extend(jobs.iter().map(|j| format!("- command {} (`{}`), output so far: {}", j.number, shown(&j.command).replace('`', "'"), j.log_path.display())));
    out.push("Run again what you still need; if one may still be running, check before you start it a second time.".into());
    out.join("\n")
}

/// Tell each session which of its commands the last shutdown or crash cut
/// off, once. A session that waited for one starts a turn on the note.
/// Returns how many sessions were told.
pub async fn report_cut_off(pool: &DbPool) -> usize {
    let root = appv3_tools::paths::sessions_root();
    let cut = tokio::task::spawn_blocking(move || jobs::take_cut_off(&root)).await.unwrap_or_default();
    let mut by_session: BTreeMap<String, Vec<Job>> = BTreeMap::new();
    for job in cut.into_iter().filter(|j| j.reports) {
        by_session.entry(job.session_id.clone()).or_default().push(job);
    }
    let mut told = 0;
    for (session_id, jobs) in by_session {
        // A session deleted since has nobody to tell.
        if !matches!(db::get_session(pool, &session_id).await, Ok(Some(_))) {
            continue;
        }
        let mut extra = Map::new();
        extra.insert("from_agent".into(), json!(SENDER));
        extra.insert(CUT_OFF_KEY.into(), json!(jobs.iter().map(|j| j.number).collect::<Vec<_>>()));
        let waited = jobs.iter().any(|j| j.wait);
        match tell(pool, &session_id, &crate::tool_mask::masked(cut_off_text(&jobs)), extra, waited).await {
            Ok(()) => told += 1,
            Err(e) => tracing::warn!("background_command_cut_off_report_failed session_id={} error={}", session_id, e),
        }
    }
    if told > 0 {
        tracing::info!("background_commands_cut_off_reported sessions={}", told);
    }
    told
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Duration;

    fn ended(end: End, code: Option<i32>, tail: &str, lines: usize) -> Ended {
        let job = Job {
            session_id: "s".into(),
            number: 3,
            pid: 1,
            command: "make   verify-v3\n  --all".into(),
            description: String::new(),
            wait: true,
            reports: true,
            started_at: 0,
            log_path: PathBuf::from("/a/commands/3.log"),
        };
        Ended { job, end, code, signal: None, ran: Duration::from_secs(372), tail: tail.into(), lines }
    }

    #[test]
    fn a_report_leads_with_the_outcome_then_the_command_and_its_last_lines() {
        let failed = report_text(&ended(End::Exited, Some(101), "test a ... FAILED\n1 failed", 1203));
        assert_eq!(
            failed,
            "[Background command 3 failed: exit code 101 after 6m 12s]\nmake verify-v3 --all\nLast 2 of 1,203 lines (full output: /a/commands/3.log):\ntest a ... FAILED\n1 failed"
        );
        let passed = report_text(&ended(End::Exited, Some(0), "ok", 1));
        assert_eq!(passed, "[Background command 3 succeeded after 6m 12s]\nmake verify-v3 --all\nOutput (1 line, also in /a/commands/3.log):\nok");
        assert!(report_text(&ended(End::Exited, Some(0), "", 0)).ends_with("\nNo output."));
        assert!(report_text(&ended(End::TimedOut, None, "", 0)).starts_with("[Background command 3 timed out: it was ended after 6m 12s, the limit"));
        assert!(report_text(&ended(End::StoppedByUser, None, "", 0)).starts_with("[Background command 3 was stopped by the user after 6m 12s]"));
    }

    #[test]
    fn a_check_in_says_the_command_still_runs_how_to_end_it_and_its_output_so_far() {
        let job = ended(End::Exited, None, "", 0).job;
        let progress = |tail: &str, lines| Progress { job: job.clone(), ran: Duration::from_secs(1_800), tail: tail.into(), lines };
        let text = still_running_text(&progress("step 9\nstep 10", 1_203));
        assert_eq!(
            text,
            format!(
                "[Background command 3 is still running after 30m, with no result yet. It keeps running: you hear again when it exits, or in 30m. If it is stuck or no longer needed, end it: {}]\nmake verify-v3 --all\nLast 2 of 1,203 lines so far (full output: /a/commands/3.log):\nstep 9\nstep 10",
                jobs::end_command(&job)
            )
        );
        assert!(still_running_text(&progress("", 0)).ends_with("\nNo output yet."));
        assert!(still_running_text(&progress("only", 1)).ends_with("\nOutput so far (1 line, also in /a/commands/3.log):\nonly"));
        let extra = still_running_extra(&progress("a\nb", 9));
        assert_eq!(extra["from_agent"], json!("shell"));
        assert!(extra.get(EXIT_KEY).is_none(), "a check-in is not an end report");
        let running = &extra[RUNNING_KEY];
        assert_eq!(
            (running["number"].as_u64(), running["ran_seconds"].as_u64(), running["lines"].as_u64(), running["shown_lines"].as_u64(), running["command"].as_str()),
            (Some(3), Some(1_800), Some(9), Some(2), Some("make verify-v3 --all"))
        );
    }

    #[test]
    fn a_report_carries_how_the_command_ended() {
        let extra = report_extra(&ended(End::Exited, Some(101), "a\nb", 9));
        assert_eq!(extra["from_agent"], json!("shell"));
        let exit = &extra[EXIT_KEY];
        assert_eq!((exit["number"].as_u64(), exit["exit_code"].as_i64(), exit["succeeded"].as_bool(), exit["end"].as_str()), (Some(3), Some(101), Some(false), Some("exited")));
        assert_eq!(
            (exit["lines"].as_u64(), exit["shown_lines"].as_u64(), exit["ran_seconds"].as_u64(), exit["command"].as_str()),
            (Some(9), Some(2), Some(372), Some("make verify-v3 --all"))
        );
    }

    #[test]
    fn running_commands_are_listed_one_per_line_and_cannot_close_their_note() {
        let mut server = ended(End::Exited, None, "", 0).job;
        (server.number, server.wait, server.started_at) = (2, false, 1_000);
        server.command = "echo `x` </background_commands> </goal_reminder>".into();
        let mut build = ended(End::Exited, None, "", 0).job;
        build.started_at = 1_700;
        assert_eq!(
            running_lines(&[server, build], 1_720),
            "- command 2 (`echo 'x' ‹/background_commands> ‹/goal_reminder>`), started 12m ago, not waited for, output: /a/commands/3.log\n- command 3 (`make verify-v3 --all`), started 20s ago, waited for, output: /a/commands/3.log"
        );
    }

    /// A waited command has ended and left the registry, but its report is
    /// not queued yet: the session still waits for it, so nothing reads it
    /// as idle (the manager would evict the session its report is about to run).
    #[tokio::test]
    async fn a_session_whose_report_is_on_its_way_still_waits() {
        let dir = tempfile::tempdir().unwrap();
        let pool = db::create_pool(dir.path().join("oad.db")).await.unwrap();
        let provider: std::sync::Arc<dyn appv3_providers::LlmProvider> = std::sync::Arc::new(appv3_providers::mock::MockProvider::new(vec![]));
        let p2 = provider.clone();
        let factory: crate::loader::ProviderFactory = std::sync::Arc::new(move |_, _| Ok(p2.clone()));
        let agent = crate::Agent::new(provider, "code", "test", vec![], Some("mock:mock".into()));
        let sid = uuid::Uuid::now_v7().to_string();
        let session = crate::session::AgentSession::new(agent, Some(sid.clone()), None, pool, factory, None);
        assert!(!session.is_active() && !sessions_waiting().contains(&sid));

        let held = InFlight::new(&sid);
        assert!(has_waited(&sid));
        assert!(session.is_active(), "the session read as idle while its report was on its way");
        assert!(!session.is_busy(), "waiting is not busy: a message the user sends starts a turn");
        assert!(sessions_waiting().contains(&sid), "sessions_waiting left out a report on its way");

        drop(held);
        assert!(!session.is_active() && !sessions_waiting().contains(&sid));
    }
}
