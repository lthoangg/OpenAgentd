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
    // The child got the signal with its group, but the stop returns once
    // the shell is gone: the child exits, and its new parent reaps it, a
    // moment later. A zombie has ended.
    let alive = || {
        kill(child, None).is_ok()
            && std::fs::read_to_string(format!("/proc/{child}/stat")).map(|s| !s.rsplit(')').next().unwrap_or("").trim_start().starts_with('Z')).unwrap_or(true)
    };
    let deadline = std::time::Instant::now() + Duration::from_secs(5);
    while alive() && std::time::Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!alive(), "the command's child outlived the stop");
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
        std::fs::write(dir.join(format!("{n}.json")), json!({"number": n, "pid": 1, "command": format!("cmd {n}"), "wait": n == 1, "reports": true, "state": state}).to_string())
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
