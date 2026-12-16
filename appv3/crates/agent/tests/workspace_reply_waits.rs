//! A reply to another workspace goes out once the session doing the work
//! has really finished: not while a background command it waits for still
//! runs, nor while that command's report waits in its queue. The manager is
//! process-wide, so every test here needs its own process (nextest gives it
//! one).

use crate::common;

use appv3_agent::workspace_messages::{self as wm, SendRequest};
use appv3_agent::{background_commands, delegation, manager};
use appv3_db::DbPool;
use appv3_providers::mock::{MockProvider, MockTurn};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::wait_until_async;

/// Two grouped workspaces, `app` (A, the sender) and `infra` (where B, the
/// copy a send starts, works), with the real `shell` tool. A's model
/// answers from `lead`, B's from `copy`.
struct Pair {
    pool: DbPool,
    lead: Arc<MockProvider>,
    copy: Arc<MockProvider>,
    app_ws: String,
    infra_ws: String,
    a: String,
}

async fn pair(root: &Path) -> Pair {
    common::setup_roots(root);
    crate::common::set_default_model("mock:mock");
    let lead = Arc::new(MockProvider::new(vec![]));
    let copy = Arc::new(MockProvider::new(vec![]));
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), common::CopyRouter::factory(lead.clone(), copy.clone()));
    background_commands::install();
    let (app, infra) = (root.join("app"), root.join("infra"));
    for d in [&app, &infra] {
        std::fs::create_dir_all(d).unwrap();
    }
    let app_ws = manager::validate_workspace(&app.display().to_string(), true).unwrap();
    let infra_ws = manager::validate_workspace(&infra.display().to_string(), true).unwrap();
    let group = appv3_db::create_workspace_group(&pool, "acme", None, None).await.unwrap();
    for ws in [&app_ws, &infra_ws] {
        appv3_db::upsert_coding_workspace(&pool, ws, "repo", None, None, false, false).await.unwrap();
        appv3_db::set_workspace_groups(&pool, ws, std::slice::from_ref(&group.id)).await.unwrap();
    }
    let id = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: app_ws.clone(), ..Default::default() }).await.unwrap();
    Pair { pool, lead, copy, app_ws, infra_ws, a: id.to_string() }
}

impl Pair {
    /// A sends B's workspace `message` with `reply=true`; returns B's id.
    async fn send(&self, message: &str) -> String {
        let req = SendRequest {
            source_session_id: self.a.clone(),
            source_workspace: self.app_ws.clone(),
            workspace: "infra".into(),
            message: message.into(),
            reply: true,
            ..Default::default()
        };
        wm::send(&self.pool, req).await.unwrap().session_id
    }

    async fn turn_ends(&self, ws: &str, sid: &str) {
        // A reply's row is saved before its session starts
        // (`deliver_agent_message`), so A can be seen replied-to a moment
        // before it is live.
        common::wait_until("the session to be live", || manager::find_live_session(ws, Some(sid)).is_some()).await;
        let s = manager::find_live_session(ws, Some(sid)).expect("live session");
        tokio::time::timeout(Duration::from_secs(20), s.wait_turn_finished()).await.expect("the turn finishes");
    }

    /// The replies A holds from B, as (text, status).
    async fn replies(&self) -> Vec<(String, String)> {
        let rows: Vec<(Option<String>, Option<String>)> = sqlx::query_as("SELECT content, extra FROM session_messages WHERE session_id = ? AND role = 'user' ORDER BY seq, id")
            .bind(appv3_db::codec::db_id(&self.a))
            .fetch_all(&self.pool)
            .await
            .unwrap();
        rows.into_iter()
            .filter_map(|(c, e)| {
                let e: Value = serde_json::from_str(&e?).ok()?;
                let status = e.get("reply_from")?.get("status")?.as_str()?.to_string();
                Some((c.unwrap_or_default(), status))
            })
            .collect()
    }

    async fn link_status(&self, b: &str) -> String {
        appv3_db::get_delegation(&self.pool, &self.a, b).await.unwrap().expect("a link").status
    }

    fn background(id: &str, release: &Path, says: &str, wait: bool) -> MockTurn {
        MockProvider::tool_call(id, "shell", &json!({"command": common::wait_for_file(release, says), "background": true, "wait": wait}).to_string())
    }

    fn script(mock: &MockProvider, turn: MockTurn) {
        mock.turns.lock().unwrap().push_back(turn);
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_reply_waits_for_the_command_the_session_waits_for() {
    let tmp = tempfile::tempdir().unwrap();
    let release = tmp.path().join("release");
    let p = pair(tmp.path()).await;
    Pair::script(&p.copy, Pair::background("c1", &release, "built", true));
    Pair::script(&p.copy, MockProvider::text("Build started, waiting for it."));
    Pair::script(&p.copy, MockProvider::text("The build passed."));
    Pair::script(&p.lead, MockProvider::text("Thanks."));

    let b = p.send("Run the build and tell me how it went.").await;
    p.turn_ends(&p.infra_ws, &b).await;
    // B's turn is over, but its build still runs: nothing goes to A yet.
    assert_eq!(background_commands::running(&b).len(), 1, "B's command did not start");
    assert!(background_commands::has_waited(&b), "B does not wait for its command");
    assert!(p.replies().await.is_empty(), "A heard from B before its command ended: {:?}", p.replies().await);
    assert_eq!(p.link_status(&b).await, "working");
    assert!(delegation::has_waiting(&p.pool, &p.a).await, "A no longer waits for B");

    // The command ends: its report starts B's next turn, and the reply
    // carries both answers.
    std::fs::write(&release, "").unwrap();
    wait_until_async("A to get B's reply", async || !p.replies().await.is_empty()).await;
    p.turn_ends(&p.app_ws, &p.a).await;
    assert_eq!(p.replies().await, vec![("Build started, waiting for it.\n\n---\n\nThe build passed.".to_string(), "completed".to_string())]);
    assert_eq!(p.link_status(&b).await, "answered");
    let read = format!("{:?}", p.copy.calls.lock().unwrap()[2].0);
    assert!(read.contains("[Background command 1 succeeded after"), "B's last turn did not read the result: {read}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_reply_goes_out_at_once_beside_a_command_nobody_waits_for() {
    let tmp = tempfile::tempdir().unwrap();
    let never = tmp.path().join("never");
    let p = pair(tmp.path()).await;
    Pair::script(&p.copy, Pair::background("c1", &never, "served", false));
    Pair::script(&p.copy, MockProvider::text("The server is up."));
    Pair::script(&p.lead, MockProvider::text("Thanks."));

    let b = p.send("Start the server.").await;
    p.turn_ends(&p.infra_ws, &b).await;
    wait_until_async("A to get B's reply", async || !p.replies().await.is_empty()).await;
    assert_eq!(p.replies().await, vec![("The server is up.".to_string(), "completed".to_string())]);
    assert_eq!(background_commands::running(&b).len(), 1, "the server stopped");
    p.turn_ends(&p.app_ws, &p.a).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stopping_a_session_that_only_waits_for_a_command_tells_the_sender() {
    let tmp = tempfile::tempdir().unwrap();
    let never = tmp.path().join("never");
    let p = pair(tmp.path()).await;
    Pair::script(&p.copy, Pair::background("c1", &never, "built", true));
    Pair::script(&p.copy, MockProvider::text("Build started, waiting for it."));
    Pair::script(&p.lead, MockProvider::text("Noted."));

    let b = p.send("Run the build.").await;
    p.turn_ends(&p.infra_ws, &b).await;
    assert!(p.replies().await.is_empty());
    let session = manager::find_live_session(&p.infra_ws, Some(&b)).unwrap();
    appv3_agent::service::interrupt_agent(&session, Some(&b)).await;
    assert!(background_commands::running(&b).is_empty(), "Stop left the waited command running");
    wait_until_async("A to hear that B stopped", async || !p.replies().await.is_empty()).await;
    let replies = p.replies().await;
    assert_eq!(replies.len(), 1, "{replies:?}");
    assert_eq!(replies[0].1, "stopped");
    assert!(replies[0].0.contains("was stopped before it finished"), "{}", replies[0].0);
    assert_eq!(p.link_status(&b).await, "notified");
    p.turn_ends(&p.app_ws, &p.a).await;
}

/// A turn that ends with its own work's report already queued (a command
/// that ended, or its own delegate's reply) is not the last one: the turn
/// that reads the report answers.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_queued_report_of_its_own_work_holds_the_reply() {
    let tmp = tempfile::tempdir().unwrap();
    let p = pair(tmp.path()).await;
    let b = uuid::Uuid::now_v7().to_string();
    appv3_db::create_session(&p.pool, appv3_db::NewSession { id: Some(b.parse().unwrap()), workspace: p.infra_ws.clone(), ..Default::default() }).await.unwrap();
    delegation::link(&p.pool, &p.a, &b, true).await.unwrap();
    // A command's end report.
    let row = appv3_db::save_queued_user_message(
        &p.pool,
        &b,
        "[Background command 1 succeeded]",
        json!({"from_agent": "shell", background_commands::EXIT_KEY: {"number": 1}}).as_object().cloned(),
    )
    .await
    .unwrap();
    assert!(!wm::on_turn_closed(&p.pool, &b, delegation::state::TurnOutcome::Completed, None).await, "a final answer went out");
    assert_eq!(p.link_status(&b).await, "working");
    sqlx::query("DELETE FROM session_messages WHERE id = ?").bind(&row.id).execute(&p.pool).await.unwrap();

    // Its own delegate's reply, from a link B opened.
    let c = uuid::Uuid::now_v7().to_string();
    appv3_db::create_session(&p.pool, appv3_db::NewSession { id: Some(c.parse().unwrap()), workspace: p.infra_ws.clone(), ..Default::default() }).await.unwrap();
    delegation::link(&p.pool, &b, &c, true).await.unwrap();
    appv3_db::save_queued_user_message(&p.pool, &b, "done", json!({"from_agent": "agent#1", "reply_from": {"session_id": c, "status": "completed"}}).as_object().cloned())
        .await
        .unwrap();
    // The delegate already answered, so only the queued reply is left of it.
    let link = appv3_db::get_delegation(&p.pool, &b, &c).await.unwrap().unwrap();
    let ended = delegation::state::DelegationEvent::TurnEnded { outcome: delegation::state::TurnOutcome::Completed, then: delegation::state::AfterTurn::Done, error: None };
    delegation::state::transition(&p.pool, &link, &ended).await.unwrap();
    assert!(!delegation::has_waiting(&p.pool, &b).await);
    assert!(!wm::on_turn_closed(&p.pool, &b, delegation::state::TurnOutcome::Completed, None).await, "a final answer went out");
    assert_eq!(p.link_status(&b).await, "working");
    assert!(p.replies().await.is_empty());
}

/// A second request that arrives while the answer to the first is held for
/// a command does not drop that answer: the one reply carries every answer.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_held_answer_still_goes_out_after_a_second_request() {
    let tmp = tempfile::tempdir().unwrap();
    let release = tmp.path().join("release");
    let p = pair(tmp.path()).await;
    Pair::script(&p.copy, Pair::background("c1", &release, "built", true));
    Pair::script(&p.copy, MockProvider::text("Build started, waiting for it."));
    Pair::script(&p.copy, MockProvider::text("Lint is clean."));
    Pair::script(&p.copy, MockProvider::text("The build passed."));
    Pair::script(&p.lead, MockProvider::text("Thanks."));

    let b = p.send("Run the build and tell me how it went.").await;
    p.turn_ends(&p.infra_ws, &b).await;
    let again = SendRequest {
        source_session_id: p.a.clone(),
        source_workspace: p.app_ws.clone(),
        workspace: "infra".into(),
        session_id: Some(b.clone()),
        message: "Also run the linter.".into(),
        reply: true,
        ..Default::default()
    };
    wm::send(&p.pool, again).await.unwrap();
    p.turn_ends(&p.infra_ws, &b).await;
    assert!(p.replies().await.is_empty(), "A heard from B before its command ended: {:?}", p.replies().await);

    std::fs::write(&release, "").unwrap();
    wait_until_async("A to get B's reply", async || !p.replies().await.is_empty()).await;
    p.turn_ends(&p.app_ws, &p.a).await;
    let want = "Build started, waiting for it.\n\n---\n\nLint is clean.\n\n---\n\nThe build passed.";
    assert_eq!(p.replies().await, vec![(want.to_string(), "completed".to_string())]);
}
