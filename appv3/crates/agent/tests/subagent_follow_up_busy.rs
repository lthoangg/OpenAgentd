//! A sender's follow-up to a delegate that is still working is read by the
//! delegate's running turn before its next step; it must not start a second
//! turn beside it.
//!
//! In production a follow-up started a second turn on a busy member. When the
//! first turn ended, the session read as idle while the second still ran, so
//! Stop, and later deleting the sender, skipped it: it ran on for an hour
//! against a deleted session. The manager is process-wide, so this file is
//! its own test binary.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, LlmProvider, ProviderError};
use appv3_tools::denied::DeniedPaths;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::wait_until;

fn setup_roots(root: &Path) {
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(k, root.join(d));
    }
    std::env::set_var("HOME", root.join("home"));
    std::env::set_var("USERPROFILE", root.join("home"));
    std::env::remove_var("CHAT_WORKSPACE_DIR");
    std::env::remove_var("AGENTS_DIR");
    std::env::set_var("OPENAGENTD_SHELL_SNAPSHOT", "false");
    std::fs::create_dir_all(root.join("home")).unwrap();
    std::fs::create_dir_all(root.join("config")).unwrap();
    std::fs::write(root.join("config").join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let agents = appv3_core::settings::settings().agents_dir.clone();
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("code.md"), "---\nname: code\nmodel: mock:lead\ntools: []\n---\nYou are the coding agent.\n").unwrap();
    std::fs::write(agents.join("worker.md"), "---\nname: worker\nrole: member\ndescription: Runs builds.\nmodel: mock:worker\ntools:\n  - shell\n---\nYou run builds.\n").unwrap();
}

/// A 429 whose reset is an hour away: the retry loop parks in the quota wait.
fn quota_429() -> MockTurn {
    MockTurn::Error(ProviderError::http(
        429,
        "https://api.example.test/v1/messages",
        r#"{"type":"error","error":{"type":"rate_limit_error","message":"Rate limited."}}"#.into(),
        vec![("retry-after".into(), "3600".into())],
    ))
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_follow_up_to_a_working_delegate_joins_its_running_turn() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let release = root.join("release");
    let build = common::wait_for_file(&release, "built");
    let args = serde_json::json!({ "command": build }).to_string();
    // The delegate: its blocking build, then whatever model call comes next
    // parks on a quota wait, and a last plain reply that must never be used.
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let worker_mock = Arc::new(MockProvider::new(vec![MockProvider::tool_call("call_1", "shell", &args), quota_429(), MockProvider::text("build finished")]));
    let (lead_p, worker_p): (Arc<dyn LlmProvider>, Arc<dyn LlmProvider>) = (lead_mock.clone(), worker_mock.clone());
    let factory: ProviderFactory = Arc::new(move |model, _| Ok(if model == Some("mock:worker") { worker_p.clone() } else { lead_p.clone() }));
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory.clone());

    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), ..Default::default() }).await.unwrap();
    manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
    let ctx = ToolContext {
        session_id: Some(sid.clone()),
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        denied: Arc::new(DeniedPaths::new(&dir, Some(sid.clone()))),
        workspace: Some(ws.clone()),
        output: None,
        metadata: Default::default(),
        messages: None,
    };
    let call = |args: serde_json::Value| {
        let (pool, sid, ctx) = (pool.clone(), sid.clone(), &ctx);
        async move {
            match TeamTool::new(sid, pool).run(ctx, args).await.expect("team ran") {
                ToolOutput::Text(t) => t,
                other => panic!("expected text, got {other:?}"),
            }
        }
    };

    let started = call(serde_json::json!({"profile": "worker", "message": "run the build"})).await;
    assert!(started.starts_with("worker#1 started"), "{started}");
    let link = appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().expect("a link");
    let child = appv3_db::codec::api_uuid(&link.session_id);
    let member = manager::find_live_session_serving_session(&child).expect("the delegate is live");
    wait_until("the delegate's build to start", || !worker_mock.calls.lock().unwrap().is_empty()).await;
    tokio::time::sleep(Duration::from_millis(200)).await;

    // The sender follows up while the delegate is still building.
    let busy = call(serde_json::json!({"target": "worker#1", "message": "also run the tests"})).await;
    assert!(busy.starts_with("worker#1 is busy: it reads your message before its next step"), "{busy}");
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(worker_mock.calls.lock().unwrap().len(), 1, "the follow-up started a second model call beside the running turn");

    // The build finishes; the delegate's own turn makes the next model call,
    // which parks on the quota wait.
    std::fs::write(&release, "").unwrap();
    wait_until("the delegate's next model call", || worker_mock.calls.lock().unwrap().len() >= 2).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(member.is_busy(), "the delegate is parked in the quota wait");
    assert_eq!(worker_mock.calls.lock().unwrap().len(), 2, "a second turn made a model call beside the first");
    // The running turn read the follow-up before that call.
    let read_mid_turn = worker_mock.calls.lock().unwrap()[1].0.iter().any(|m| matches!(m, ChatMessage::User { content: Some(c), .. } if c.contains("also run the tests")));
    assert!(read_mid_turn, "the delegate's running turn did not read the steered follow-up");
    // Stop reaches the only turn there is.
    appv3_agent::delegation::stop_all(&pool, &sid).await;
    wait_until("the delegate's turn to end", || member.active_task_done() && !member.is_busy()).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(member.active_task_done(), "a turn kept running after Stop");
    assert_eq!(worker_mock.calls.lock().unwrap().len(), 2, "a stopped delegate went on to another model call");
    let link = appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().unwrap();
    assert_eq!(link.status, "stopped");
    assert!(!appv3_agent::delegation::has_waiting(&pool, &sid).await, "a stopped delegate still holds its sender");
}
