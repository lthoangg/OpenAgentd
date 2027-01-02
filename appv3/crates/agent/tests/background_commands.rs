//! Background `shell` commands report back: the lead is told when one ends,
//! and a command it waits for holds its goal, keeps it on the active list,
//! and starts its next turn. The manager is process-wide, so every test
//! here needs its own process (nextest gives it one).

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{background_commands, delegation, manager};
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::jobs;
use serde_json::json;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::{wait_until, wait_until_async};

struct Lead {
    pool: appv3_db::DbPool,
    session: Arc<AgentSession>,
    mock: Arc<MockProvider>,
    sid: String,
}

/// A lead with the real `shell` tool, on a scripted model.
async fn lead(root: &Path, turns: Vec<MockTurn>) -> Lead {
    common::setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    lead_on(pool, root, turns).await
}

/// [`lead`] on a database the test opened, after `common::setup_roots`.
async fn lead_on(pool: appv3_db::DbPool, root: &Path, turns: Vec<MockTurn>) -> Lead {
    crate::common::set_default_model("mock:mock");
    let mock = Arc::new(MockProvider::new(turns));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    manager::init(pool.clone(), factory);
    background_commands::install();
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), ..Default::default() }).await.unwrap();
    let session = manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
    Lead { pool, session, mock, sid }
}

impl Lead {
    async fn send(&self, text: &str) {
        self.session.handle_user_message(UserMessage { content: text.into(), session_id: self.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    }

    async fn turn_ends(&self) {
        tokio::time::timeout(Duration::from_secs(20), self.session.wait_turn_finished()).await.expect("the turn finishes");
    }

    /// Add the model's next answer.
    fn script(&self, turn: MockTurn) {
        self.mock.turns.lock().unwrap().push_back(turn);
    }

    fn calls(&self) -> usize {
        self.mock.calls.lock().unwrap().len()
    }

    /// Every message the model was sent in call `n` (from 0), as text.
    fn sent(&self, n: usize) -> Vec<String> {
        self.mock.calls.lock().unwrap()[n]
            .0
            .iter()
            .filter_map(|m| match m {
                ChatMessage::User { content, .. } | ChatMessage::Tool { content, .. } => content.clone(),
                _ => None,
            })
            .collect()
    }

    /// A call the model made that carried a message containing `text`.
    fn read(&self, text: &str) -> bool {
        (0..self.calls()).any(|n| self.sent(n).iter().any(|m| m.contains(text)))
    }

    /// A background `shell` call for a command that ends once `release` exists.
    fn background(&self, id: &str, release: &Path, says: &str, wait: bool) -> MockTurn {
        MockProvider::tool_call(id, "shell", &json!({"command": common::wait_for_file(release, says), "background": true, "wait": wait}).to_string())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_waited_command_brings_the_lead_back_with_its_result() {
    let tmp = tempfile::tempdir().unwrap();
    let release = tmp.path().join("release");
    let l = lead(tmp.path(), vec![]).await;
    l.script(l.background("c1", &release, "built", true));
    l.script(MockProvider::text("The build is running."));
    l.script(MockProvider::text("It passed."));
    l.send("run the build").await;
    l.turn_ends().await;

    // The call returned at once with the command's number and log.
    assert_eq!(l.calls(), 2, "the lead started the command, then ended its turn");
    let result = l.sent(1).into_iter().find(|m| m.starts_with("[Started in the background: command 1]")).expect("the call's result");
    let log = appv3_core::settings::settings().data_dir.join("sessions").join(&l.sid).join("commands").join("1.log");
    assert!(result.contains(&format!("Output: {}", log.display())) && result.contains("arrives as a message when it exits"), "{result}");

    // Its turn is over, and the session still counts as working.
    assert_eq!(l.session.state(), "idle");
    assert!(delegation::has_pending_work(&l.pool, &l.sid).await && delegation::sessions_with_pending_work(&l.pool).await.contains(&l.sid), "a waited command is work coming back");
    assert_eq!(background_commands::running(&l.sid).len(), 1);

    // The command ends; nothing polled for it, and its result starts a turn.
    std::fs::write(&release, "").unwrap();
    wait_until("the lead to read the command's result", || l.read("[Background command 1 succeeded after")).await;
    l.turn_ends().await;
    assert_eq!(l.calls(), 3, "one more call, started by the result");
    let report = l.sent(2).into_iter().find(|m| m.contains("[Background command 1 succeeded after")).unwrap();
    assert!(report.contains("built") && report.contains(&log.display().to_string()), "{report}");
    assert!(!delegation::has_pending_work(&l.pool, &l.sid).await && background_commands::running(&l.sid).is_empty());
    assert_eq!(std::fs::read_to_string(&log).unwrap().trim(), "built");

    // The report is a row from `shell`, not a prompt the user wrote.
    let rows = appv3_db::llm_window_rows(&l.pool, &l.sid, false).await.unwrap();
    let row = rows.iter().find(|r| r.extra_json().is_some_and(|e| e["from_agent"] == "shell")).expect("the report's row");
    let exit = &row.extra_json().unwrap()[background_commands::EXIT_KEY];
    assert_eq!((exit["number"].as_u64(), exit["exit_code"].as_i64(), exit["succeeded"].as_bool(), exit["end"].as_str()), (Some(1), Some(0), Some(true), Some("exited")), "{exit}");
}

/// In production a report met a database another process held for longer
/// than the busy timeout, and the session never heard that its command ended.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_report_that_meets_a_locked_database_arrives_once_it_is_free() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let db = tmp.path().join("oad.db");
    appv3_db::create_pool(&db).await.unwrap().close().await;
    // Gives up on a lock at once, so the test need not hold it for 5 s.
    let opts = sqlx::sqlite::SqliteConnectOptions::new().filename(&db).foreign_keys(true).busy_timeout(Duration::from_millis(20));
    let pool = sqlx::SqlitePool::connect_with(opts.clone()).await.unwrap();
    let other = sqlx::SqlitePool::connect_with(opts).await.unwrap();
    let l = lead_on(pool, tmp.path(), vec![]).await;

    for (number, wait) in [(1, true), (2, false)] {
        let release = tmp.path().join(format!("release-{number}"));
        l.script(l.background("c", &release, "built", wait));
        l.script(MockProvider::text("It is running."));
        l.script(MockProvider::text("It passed."));
        l.send("run it").await;
        l.turn_ends().await;

        let lock = other.begin_with("BEGIN IMMEDIATE").await.unwrap();
        std::fs::write(&release, "").unwrap();
        wait_until("the command to end", || background_commands::running(&l.sid).is_empty()).await;
        // Long enough for the first save to have failed.
        tokio::time::sleep(Duration::from_millis(300)).await;
        lock.rollback().await.unwrap();

        let head = format!("[Background command {number} succeeded after");
        let reports = async || {
            let rows = appv3_db::llm_window_rows(&l.pool, &l.sid, false).await.unwrap();
            rows.iter().filter(|r| r.content.as_deref().is_some_and(|c| c.contains(&head))).count()
        };
        wait_until_async("the report's row", async || reports().await > 0).await;
        if wait {
            wait_until("the lead to read the report", || l.read(&head)).await;
            l.turn_ends().await;
        }
        assert_eq!(reports().await, 1, "the report is saved once");
    }
}

/// From the command's end to the start of the turn its report brings, no
/// look at the session finds it idle: `agentd run` ends at the first one.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_never_reads_idle_between_its_commands_end_and_the_next_turn() {
    use appv3_agent::session_activity::{current, SessionActivity};
    let tmp = tempfile::tempdir().unwrap();
    let l = lead(tmp.path(), vec![]).await;
    for round in 1..=20 {
        let release = tmp.path().join(format!("release-{round}"));
        l.script(l.background("c", &release, "built", true));
        l.script(MockProvider::text("The build is running."));
        l.script(MockProvider::text("It passed."));
        l.send("run the build").await;
        l.turn_ends().await;
        std::fs::write(&release, "").unwrap();
        while l.calls() < round * 3 {
            let seen = current(&l.pool, &l.sid).await;
            assert!(seen != SessionActivity::Idle || l.calls() == round * 3, "round {round}: read idle before the report's turn");
            assert!(l.session.is_active() || l.calls() == round * 3, "round {round}: could be unloaded before the report's turn");
        }
        l.turn_ends().await;
    }
}

/// The user's case: the final answer is in, but the build the lead waits
/// for still runs. Every client is told the session is `waiting` (it keeps
/// its spinner and no Done is drawn); the turn its report starts ends `idle`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_waiting_for_its_command_reads_as_waiting_until_the_report_turn_ends() {
    use appv3_agent::session_activity::{current, SessionActivity};
    let tmp = tempfile::tempdir().unwrap();
    let release = tmp.path().join("release");
    let l = lead(tmp.path(), vec![]).await;
    let mut global = appv3_agent::broadcaster::broadcaster().attach();
    l.script(l.background("c1", &release, "built", true));
    l.script(MockProvider::text("The build is running."));
    l.script(MockProvider::text("It passed."));
    l.send("run the build").await;
    l.turn_ends().await;
    assert_eq!(current(&l.pool, &l.sid).await, SessionActivity::Waiting);

    std::fs::write(&release, "").unwrap();
    wait_until("the lead to read the command's result", || l.read("[Background command 1 succeeded after")).await;
    l.turn_ends().await;
    wait_until_async("the session to be idle", || async { current(&l.pool, &l.sid).await == SessionActivity::Idle }).await;

    let mut seen = vec![];
    while let Ok(Some(e)) = tokio::time::timeout(Duration::from_millis(300), global.next()).await {
        let data: serde_json::Value = serde_json::from_str(&e.data).unwrap_or_default();
        if data["session_id"] == json!(l.sid) && matches!(e.event.as_str(), "session_turn_started" | "session_turn_completed") {
            seen.push(format!("{}:{}", e.event, data["activity"].as_str().unwrap_or("")));
        }
    }
    assert_eq!(
        seen,
        ["session_turn_started:working", "session_turn_completed:waiting", "session_turn_started:working", "session_turn_completed:idle"],
        "the first turn ends waiting on its build; the report's turn ends it"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_command_not_waited_for_never_starts_a_turn_and_is_read_by_the_next() {
    let tmp = tempfile::tempdir().unwrap();
    let release = tmp.path().join("release");
    let l = lead(tmp.path(), vec![]).await;
    l.script(l.background("c1", &release, "served", false));
    l.script(MockProvider::text("The server is up."));
    l.script(MockProvider::text("It exited; restarting it."));
    l.send("start the server").await;
    l.turn_ends().await;
    assert!(l.sent(1).iter().any(|m| m.contains("If it exits, a message says so")), "{:?}", l.sent(1));
    assert!(!delegation::has_pending_work(&l.pool, &l.sid).await, "a server does not hold the session as working");
    assert_eq!(background_commands::running(&l.sid).len(), 1);

    std::fs::write(&release, "").unwrap();
    let reported = async || appv3_db::llm_window_rows(&l.pool, &l.sid, false).await.unwrap().iter().any(|r| r.extra_json().is_some_and(|e| e["from_agent"] == "shell"));
    wait_until_async("the server's exit to be saved", reported).await;
    assert!(!appv3_db::has_queued_user_messages(&l.pool, &l.sid).await.unwrap(), "its exit queued a message on an idle session");
    assert_eq!((l.calls(), l.session.state().as_str()), (2, "idle"));

    // The next turn reads the exit before the user's message (the model
    // gets two user rows in a row as one message).
    l.send("is it still up?").await;
    l.turn_ends().await;
    let sent = l.sent(2).join("\n");
    let exit = sent.find("[Background command 1 succeeded after").expect("the exit report");
    assert!(sent[exit..].contains("is it still up?"), "{sent}");
}

/// A waited command that runs long is never ended for it: each check-in
/// starts a turn that says it still runs, and the agent decides. Here it
/// waits once, then ends the command with what the check-in told it: a
/// `shell` `stop`, whose result says how it ended, so no report starts
/// another turn after the agent's answer.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_long_waited_command_checks_in_and_the_lead_decides_to_end_it() {
    let tmp = tempfile::tempdir().unwrap();
    let never = tmp.path().join("never");
    let l = lead(tmp.path(), vec![]).await;
    // The shell tool starts a waited command checking in every 30 minutes;
    // the same start here checks in every 400 ms.
    let script = format!("echo building; {}", common::wait_for_file(&never, "built"));
    let mut cmd = tokio::process::Command::new("sh"); // posix-only: this test is unix-only
    cmd.args(["-c", &script]).stdin(std::process::Stdio::null()).process_group(0);
    let dir = appv3_core::settings::settings().data_dir.join("sessions").join(&l.sid).join(jobs::DIR);
    let spec = jobs::Start { session_id: &l.sid, dir, command: "make build", description: "", wait: true, reports: true, check_in: Some(Duration::from_millis(400)) };
    let job = jobs::start(cmd, spec).unwrap();
    l.script(MockProvider::text("Still building; I will keep waiting."));
    l.script(MockProvider::tool_call("k1", "shell", &json!({"stop": job.number}).to_string()));
    l.script(MockProvider::text("I ended the stuck build."));

    // The first check-in starts a turn on the idle lead; the command runs on.
    wait_until("the lead to read the first check-in", || l.read("[Background command 1 is still running after")).await;
    l.turn_ends().await;
    let check_in = l.sent(0).into_iter().find(|m| m.contains("is still running after")).unwrap();
    assert!(check_in.contains("make build") && check_in.contains("building") && check_in.contains("call shell with stop=1"), "{check_in}");
    assert_eq!(background_commands::running(&l.sid).len(), 1, "a check-in ended the command");
    assert!(jobs::has_waited(&l.sid) && delegation::has_pending_work(&l.pool, &l.sid).await, "the lead no longer waits for it");
    let rows = appv3_db::llm_window_rows(&l.pool, &l.sid, false).await.unwrap();
    let row = rows.iter().find(|r| r.extra_json().is_some_and(|e| e.get(background_commands::RUNNING_KEY).is_some())).expect("the check-in's row");
    let running = &row.extra_json().unwrap()[background_commands::RUNNING_KEY];
    assert_eq!((running["number"].as_u64(), running["lines"].as_u64()), (Some(1), Some(1)), "{running}");

    // The next check-in: the lead stops the command, and its call says how it ended.
    wait_until("the lead to read its stop's result", || l.read("[Stopped background command 1]")).await;
    l.turn_ends().await;
    assert!(background_commands::running(&l.sid).is_empty() && !jobs::has_waited(&l.sid));
    let stopped = l.sent(2).into_iter().find(|m| m.starts_with("[Stopped background command 1]")).unwrap();
    assert!(stopped.contains("make build") && stopped.contains("building"), "{stopped}");
    let record: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(job.log_path.with_extension("json")).unwrap()).unwrap();
    assert_eq!(record["end"].as_str(), Some("stopped_by_agent"));
    // No end report (decided before the stop returned): nothing is queued,
    // and no turn follows the answer.
    assert!(!appv3_db::has_queued_user_messages(&l.pool, &l.sid).await.unwrap());
    assert_eq!((l.calls(), l.session.state().as_str()), (3, "idle"), "the stop's end started another turn");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_command_that_ends_while_the_lead_works_is_read_in_the_same_turn() {
    let tmp = tempfile::tempdir().unwrap();
    let (crash, go_on) = (tmp.path().join("crash"), tmp.path().join("go-on"));
    let l = lead(tmp.path(), vec![]).await;
    l.script(l.background("c1", &crash, "crashed", false));
    // A foreground command keeps the turn open while the server dies.
    l.script(MockProvider::tool_call("c2", "shell", &json!({"command": common::wait_for_file(&go_on, "checked")}).to_string()));
    l.script(MockProvider::text("The server died; fixing it."));
    l.send("start the server and check it").await;
    wait_until("the foreground command to start", || l.calls() == 2).await;
    std::fs::write(&crash, "").unwrap();
    wait_until_async("the exit to be queued for the running turn", async || appv3_db::has_queued_steers(&l.pool, &l.sid).await.unwrap()).await;
    std::fs::write(&go_on, "").unwrap();
    l.turn_ends().await;
    assert_eq!(l.calls(), 3);
    assert!(l.sent(2).iter().any(|m| m.contains("[Background command 1 succeeded after") && m.contains("crashed")), "{:?}", l.sent(2));
}

/// A model started "Wait for scoring to finish" without `wait`; it read as
/// "do not wake me", and the session stayed silent once the command ended.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_background_command_that_does_not_say_whether_to_wait_is_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let l = lead(tmp.path(), vec![]).await;
    l.script(MockProvider::tool_call("c1", "shell", r#"{"command": "echo built", "background": true}"#));
    l.script(MockProvider::text("ok"));
    l.send("run the build").await;
    l.turn_ends().await;
    let told = l.sent(1).join("\n");
    assert!(told.contains("background=true also needs wait") && told.contains("nothing was started"), "{told}");
    assert!(!appv3_core::settings::settings().data_dir.join("sessions").join(&l.sid).join("commands").join("1.log").exists());
}

/// A command the lead waits for ends while the turn's last model call is
/// failing, past the turn's last look at the queue. The report started no
/// turn, though one that came a moment later did, and the session stayed
/// silent until the user wrote. What the user queued still waits for them.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_waited_command_that_ends_as_the_turn_fails_brings_the_lead_back() {
    let tmp = tempfile::tempdir().unwrap();
    let release = tmp.path().join("release");
    let l = lead(tmp.path(), vec![]).await;
    let refused = || MockTurn::Error(appv3_providers::ProviderError::http(400, "https://api.example.test", "refused".into(), vec![]));
    let gate = Arc::new(tokio::sync::Notify::new());
    l.script(l.background("c1", &release, "built", true));
    l.script(MockProvider::gated(gate.clone(), refused()));
    l.script(MockProvider::text("It passed."));
    l.send("run the build").await;
    wait_until("the call that will fail", || l.calls() == 2).await;
    std::fs::write(&release, "").unwrap();
    wait_until_async("the report to be queued for the running turn", async || appv3_db::has_queued_user_messages(&l.pool, &l.sid).await.unwrap()).await;
    gate.notify_one();
    wait_until("the lead to read the command's result", || l.read("[Background command 1 succeeded after")).await;
    l.turn_ends().await;
    assert_eq!((l.calls(), l.session.state().as_str()), (3, "idle"));

    let gate = Arc::new(tokio::sync::Notify::new());
    l.script(MockProvider::gated(gate.clone(), refused()));
    l.send("go on").await;
    wait_until("the second call that will fail", || l.calls() == 4).await;
    appv3_db::save_queued_user_message(&l.pool, &l.sid, "and then this", None).await.unwrap();
    gate.notify_one();
    l.turn_ends().await;
    assert_eq!((l.calls(), l.session.state().as_str()), (4, "error"), "the user's own message started a turn after a failure");
    assert!(appv3_db::has_queued_user_messages(&l.pool, &l.sid).await.unwrap());
}

/// The report was saved, but the database was locked when its turn was to
/// start: read as an empty queue, it left the session idle with the report.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_queued_report_starts_its_turn_once_a_locked_database_is_free() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let db = tmp.path().join("oad.db");
    appv3_db::create_pool(&db).await.unwrap().close().await;
    let opts = sqlx::sqlite::SqliteConnectOptions::new().filename(&db).foreign_keys(true).busy_timeout(Duration::from_millis(20));
    let pool = sqlx::SqlitePool::connect_with(opts.clone()).await.unwrap();
    let other = sqlx::SqlitePool::connect_with(opts).await.unwrap();
    let l = lead_on(pool, tmp.path(), vec![MockProvider::text("It passed.")]).await;
    appv3_db::save_queued_user_message(&l.pool, &l.sid, "the report", None).await.unwrap();

    let lock = other.begin_with("BEGIN IMMEDIATE").await.unwrap();
    let (session, sid) = (l.session.clone(), l.sid.clone());
    let start = tokio::spawn(async move { session.activate_queued_user_messages(&sid).await });
    tokio::time::sleep(Duration::from_millis(300)).await;
    lock.rollback().await.unwrap();
    assert!(start.await.unwrap(), "the report started no turn");
    l.turn_ends().await;
    assert!(l.read("the report"));
}

/// The user's case: a server ends while the lead writes its final answer,
/// past its last look at the queue. The report waits for the next turn; no
/// turn of its own follows the answer the user is reading.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_server_that_ends_during_the_final_answer_starts_no_turn() {
    let tmp = tempfile::tempdir().unwrap();
    let crash = tmp.path().join("crash");
    let l = lead(tmp.path(), vec![]).await;
    let gate = Arc::new(tokio::sync::Notify::new());
    l.script(l.background("c1", &crash, "crashed", false));
    l.script(MockProvider::gated(gate.clone(), MockProvider::text("The server is up.")));
    l.script(MockProvider::text("It crashed; restarting it."));
    l.send("start the server").await;
    wait_until("the final answer's call", || l.calls() == 2).await;
    std::fs::write(&crash, "").unwrap();
    let queued = async || !appv3_db::list_queued_messages(&l.pool, &l.sid).await.unwrap().is_empty();
    wait_until_async("the exit to be queued for the running turn", queued).await;
    gate.notify_one();
    l.turn_ends().await;

    assert_eq!((l.calls(), l.session.state().as_str()), (2, "idle"), "the exit report started a turn after the final answer");
    assert!(appv3_db::list_queued_messages(&l.pool, &l.sid).await.unwrap().is_empty(), "the report stayed queued");
    let rows = appv3_db::llm_window_rows(&l.pool, &l.sid, false).await.unwrap();
    let at = |pred: &dyn Fn(&appv3_db::SessionMessage) -> bool| rows.iter().position(pred).unwrap();
    let answer = at(&|r| r.content.as_deref() == Some("The server is up."));
    let report = at(&|r| r.extra_json().is_some_and(|e| e["from_agent"] == "shell"));
    assert!(report > answer, "the report sits before the answer it came after");

    // The next turn reads it before the user's message.
    l.send("is it still up?").await;
    l.turn_ends().await;
    let sent = l.sent(2).join("\n");
    let exit = sent.find("[Background command 1 succeeded after").expect("the exit report");
    assert!(sent[exit..].contains("is it still up?"), "{sent}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_goal_holds_its_next_turn_until_a_waited_command_ends() {
    let tmp = tempfile::tempdir().unwrap();
    let release = tmp.path().join("release");
    let l = lead(tmp.path(), vec![]).await;
    l.script(l.background("c1", &release, "0 failed", true));
    l.script(MockProvider::text("Waiting for the tests."));
    l.script(MockProvider::text("They pass."));
    l.session.start_goal_from_plan(&l.sid, "The tests pass.", Some(2)).await.unwrap();
    l.send("The tests pass.").await;
    l.turn_ends().await;

    // The goal's first turn ended without a claim, and no second turn began.
    let goal = appv3_db::latest_session_goal(&l.pool, &l.sid).await.unwrap().expect("goal stored");
    assert_eq!((goal.status.as_str(), goal.turns_used), ("active", 1));
    assert_eq!((l.calls(), l.session.state().as_str()), (2, "idle"), "the goal went on while its command still ran");
    assert!(!appv3_db::has_queued_user_messages(&l.pool, &l.sid).await.unwrap(), "a goal reminder was queued behind the running command");

    // The command's result is the goal's next turn.
    std::fs::write(&release, "").unwrap();
    wait_until("the goal's next turn to read the result", || l.read("[Background command 1 succeeded after")).await;
    l.turn_ends().await;
    let goal = appv3_db::latest_session_goal(&l.pool, &l.sid).await.unwrap().unwrap();
    assert_eq!(goal.turns_used, 2, "the result's turn counted as the goal's second");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_ends_the_commands_the_session_waits_for_and_leaves_its_servers() {
    let tmp = tempfile::tempdir().unwrap();
    let never = tmp.path().join("never");
    let l = lead(tmp.path(), vec![]).await;
    l.script(l.background("c1", &never, "served", false));
    l.script(l.background("c2", &never, "built", true));
    l.script(MockProvider::text("Both are running."));
    l.send("start the server and the build").await;
    l.turn_ends().await;
    assert_eq!(background_commands::running(&l.sid).len(), 2);

    // The turn is over, and Stop still ends what the session waits for.
    appv3_agent::service::interrupt_agent(&l.session, Some(&l.sid)).await;
    let left: Vec<u64> = background_commands::running(&l.sid).iter().map(|j| j.number).collect();
    assert_eq!(left, [1], "Stop left the waited command running, or ended the server");
    assert!(!delegation::has_pending_work(&l.pool, &l.sid).await);
    assert!(!appv3_db::has_queued_user_messages(&l.pool, &l.sid).await.unwrap(), "a stopped command reported back");
    assert_eq!((l.calls(), l.session.state().as_str()), (3, "idle"), "Stop started a turn");

    // Stopping one command from the list tells the agent, if it is working.
    assert!(background_commands::stop(&l.sid, 1).await);
    assert!(background_commands::running(&l.sid).is_empty());
    assert!(!jobs::has_waited(&l.sid));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_waited_command_the_user_stops_tells_the_lead() {
    let tmp = tempfile::tempdir().unwrap();
    let never = tmp.path().join("never");
    let l = lead(tmp.path(), vec![]).await;
    l.script(l.background("c1", &never, "built", true));
    l.script(MockProvider::text("The build is running."));
    l.script(MockProvider::text("You stopped it; what next?"));
    l.send("run the build").await;
    l.turn_ends().await;
    assert!(background_commands::stop(&l.sid, 1).await);
    wait_until("the lead to read that its command was stopped", || l.read("[Background command 1 was stopped by the human after")).await;
    l.turn_ends().await;
    assert_eq!(l.calls(), 3);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn commands_cut_off_by_a_restart_are_reported_once() {
    let tmp = tempfile::tempdir().unwrap();
    let l = lead(tmp.path(), vec![MockProvider::text("I will run it again.")]).await;
    // What a server that stopped mid-command leaves behind.
    let dir = appv3_core::settings::settings().data_dir.join("sessions").join(&l.sid).join("commands");
    std::fs::create_dir_all(&dir).unwrap();
    let record = |n: u64, wait: bool, state: &str| {
        let v = json!({"number": n, "pid": 1, "command": format!("make step-{n}"), "wait": wait, "reports": true, "started_at": 0, "state": state});
        std::fs::write(dir.join(format!("{n}.json")), v.to_string()).unwrap();
    };
    record(1, false, "shutdown");
    record(2, true, "running");
    record(3, true, "exited");

    assert_eq!(background_commands::report_cut_off(&l.pool).await, 1);
    wait_until("the lead to read which commands were cut off", || l.read("OpenAgentd restarted")).await;
    l.turn_ends().await;
    let note = l.sent(0).into_iter().find(|m| m.contains("OpenAgentd restarted")).unwrap();
    assert!(note.contains("command 1 (`make step-1`)") && note.contains("command 2 (`make step-2`)") && !note.contains("step-3"), "{note}");
    assert!(note.contains(&dir.join("2.log").display().to_string()), "{note}");
    assert_eq!(background_commands::report_cut_off(&l.pool).await, 0, "a second start reported them again");
    assert_eq!(l.calls(), 1);
}
