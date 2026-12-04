//! A delegate stuck on its model tells its sender once, and the sender can
//! stop it and later resume it with its context.
//!
//! A delegate whose provider is out of quota waits for the reset (up to a
//! day) and one whose network is down retries without limit; the sender
//! heard nothing and stayed waiting on it the whole time. The manager is
//! process-wide, so this file is its own test binary.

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

fn user_texts(mock: &MockProvider) -> Vec<String> {
    mock.calls
        .lock()
        .unwrap()
        .iter()
        .flat_map(|(messages, _, _)| messages.iter())
        .filter_map(|m| match m {
            ChatMessage::User { content: Some(c), .. } => Some(c.clone()),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delegate_out_of_quota_alerts_its_sender_and_can_be_stopped_and_resumed() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let worker_mock = Arc::new(MockProvider::new(vec![quota_429(), MockProvider::text("resumed report")]));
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
    let lead = manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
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

    // The delegate parks in the quota wait; the sender hears about it at once.
    let notified = || user_texts(&lead_mock).iter().any(|t| t.contains("worker#1 is stalled"));
    wait_until("the sender to read the stall notice", notified).await;
    let notice = user_texts(&lead_mock).into_iter().find(|t| t.contains("worker#1 is stalled")).unwrap();
    assert!(notice.contains("mock:worker is out of quota, and it is waiting 1h 00m for the reset"), "{notice}");
    assert!(notice.contains("team(action='stop', target='worker#1')"), "{notice}");
    assert!(member.is_busy(), "the delegate keeps waiting for the reset");
    assert!(appv3_agent::delegation::has_waiting(&pool, &sid).await, "a stalled delegate still works for its sender");
    assert_eq!(appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().unwrap().status, "stalled");
    let listed = call(serde_json::json!({"action": "list"})).await;
    assert!(listed.contains("- worker#1 (worker) in 'project': stalled: mock:worker is out of quota"), "{listed}");
    tokio::time::timeout(Duration::from_secs(20), lead.wait_turn_finished()).await.expect("the sender's turn on the notice ends");

    // The sender stops it: no report follows, and it no longer holds the sender.
    let stopped = call(serde_json::json!({"action": "stop", "target": "worker#1"})).await;
    assert!(stopped.starts_with("worker#1 stopped. It sends no report."), "{stopped}");
    wait_until("the delegate's turn to end", || member.active_task_done() && !member.is_busy()).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!appv3_agent::delegation::has_waiting(&pool, &sid).await);
    assert_eq!(appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().unwrap().status, "stopped");
    let listed = call(serde_json::json!({"action": "list"})).await;
    assert!(listed.contains("- worker#1 (worker) in 'project': stopped (a message resumes it)"), "{listed}");
    let reports =
        user_texts(&lead_mock).into_iter().filter(|t| t.contains("Reply from worker#1") || t.contains("Status update from worker#1") || t.contains("no text answer")).count();
    assert_eq!(reports, 0, "a stopped delegate reported to its sender");

    // A later message resumes it with its earlier context, and its report arrives.
    let resumed = call(serde_json::json!({"target": "worker#1", "message": "try again"})).await;
    assert!(resumed.starts_with("Message delivered to worker#1"), "{resumed}");
    wait_until("the sender to read the resumed report", || user_texts(&lead_mock).iter().any(|t| t.contains("resumed report"))).await;
    let resumed_call = worker_mock.calls.lock().unwrap().last().unwrap().0.clone();
    let seen: Vec<String> = resumed_call
        .iter()
        .filter_map(|m| match m {
            ChatMessage::User { content: Some(c), .. } => Some(c.clone()),
            _ => None,
        })
        .collect();
    assert!(seen.iter().any(|c| c.contains("run the build")), "the resumed delegate lost its task: {seen:?}");
    assert!(seen.iter().any(|c| c.contains("try again")), "{seen:?}");
}
