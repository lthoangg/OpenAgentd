//! A delegate whose model call fails tells its sender why.
//!
//! The sender used to read "Subagent turn failed with error." for every
//! cause: the turn's error was recorded on the delegate's session but never
//! passed on, so the sender could not tell a rate limit from a revoked key. The
//! manager is process-wide, so this file is its own test binary.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, LlmProvider, ProviderError};
use appv3_tools::denied::DeniedPaths;
use appv3_tools::{Tool, ToolContext};
use std::path::Path;
use std::sync::Arc;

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

fn lead_read(mock: &MockProvider, needle: &str) -> Option<String> {
    mock.calls.lock().unwrap().iter().flat_map(|(messages, _, _)| messages.iter()).find_map(|m| match m {
        ChatMessage::User { content: Some(c), .. } if c.contains(needle) => Some(c.clone()),
        _ => None,
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delegate_whose_key_is_rejected_tells_its_sender_why() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let unauthorized = ProviderError::http(401, "https://api.example.test/v1/messages", r#"{"error":{"message":"Invalid API key."}}"#.into(), vec![]);
    let worker_mock = Arc::new(MockProvider::new(vec![MockTurn::Error(unauthorized)]));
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
    let started = TeamTool::new(sid.clone(), pool.clone()).run(&ctx, serde_json::json!({"profile": "worker", "message": "run the build"})).await.expect("team ran");
    assert!(format!("{started:?}").contains("worker#1 started"), "{started:?}");

    // The failure arrives as a status update that names the cause.
    wait_until("the sender to read the delegate's failure", || lead_read(&lead_mock, "failed: ").is_some()).await;
    let report = lead_read(&lead_mock, "failed: ").unwrap();
    assert!(report.starts_with("[Status update from worker#1 in workspace 'project'"), "{report}");
    assert!(report.contains("rejected the request"), "{report}");
    assert!(report.contains("authentication failed (HTTP 401)"), "{report}");
    assert!(report.contains("Invalid API key"), "{report}");
    assert!(report.contains("If it is retried there, its final answer will follow."), "{report}");
    assert!(!report.contains("Subagent turn failed with error"), "{report}");

    // Its link and the team list carry the same reason.
    let link = appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().expect("a link");
    assert_eq!(link.status, "notified", "{link:?}");
    let listed = appv3_agent::tools::team::describe(&pool, &sid).await;
    assert!(listed.contains("- worker#1 (worker) in 'project': failed: mock:worker rejected the request"), "{listed}");
    assert!(listed.contains("(a message retries it)"), "{listed}");
}
