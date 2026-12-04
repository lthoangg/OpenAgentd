//! Idle eviction must not stop a session's delegates, and the report of one
//! still reaches an evicted sender.
//!
//! A sender's turn ends right after it delegates, so it sits `idle` while
//! its delegates run. Eviction once stopped the sender's members with it, and
//! a cancelled member skips its report, so the sender never heard back. A
//! delegate is now a session of its own and what it owes is a database row:
//! the sender may leave memory, and the report loads it again from its row. The manager is process-wide, so this file
//! is its own test binary.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::UserMessage;
use appv3_agent::tools::team::TeamTool;
use appv3_agent::{delegation, manager};
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::denied::DeniedPaths;
use appv3_tools::{Tool, ToolContext};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{wait_until, wait_until_async};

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
    // Title generation would take scripted turns off the mock provider.
    std::fs::create_dir_all(root.join("config")).unwrap();
    std::fs::write(root.join("config").join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let agents = appv3_core::settings::settings().agents_dir.clone();
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("code.md"), "---\nname: code\nmodel: mock:mock\ntools: []\n---\nYou are the coding agent.\n").unwrap();
    std::fs::write(agents.join("worker.md"), "---\nname: worker\nrole: member\ndescription: Runs builds.\nmodel: mock:mock\ntools:\n  - shell\n---\nYou run builds.\n").unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_evicted_lead_still_hears_from_its_working_delegate() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let release = root.join("release");
    let build = common::wait_for_file(&release, "built");
    let args = serde_json::json!({ "command": build }).to_string();
    // Lead turn, delegate tool call, delegate report, then the lead's turn on that report.
    let mock = Arc::new(MockProvider::new(vec![
        MockProvider::text("delegated"),
        MockProvider::tool_call("call_1", "shell", &args),
        MockProvider::text("build finished"),
        MockProvider::text("thanks"),
    ]));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory.clone());

    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), ..Default::default() }).await.unwrap();

    let lead = manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
    lead.handle_user_message(UserMessage { content: "build it".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), lead.wait_turn_finished()).await.expect("lead turn finishes");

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
    TeamTool::new(sid.clone(), pool.clone()).run(&ctx, serde_json::json!({"profile": "worker", "message": "run the build"})).await.expect("delegated");
    // The delegate's first model call asked for the build, which now blocks.
    wait_until("the delegate's build to start", || mock.calls.lock().unwrap().len() >= 2).await;
    assert_eq!(lead.state(), "idle");
    assert!(delegation::has_waiting(&pool, &sid).await);
    // The active-sessions list (and the notch) keep the idle lead as busy.
    assert!(delegation::has_pending_work(&pool, &sid).await);
    assert!(delegation::sessions_with_pending_work(&pool).await.contains(&sid));

    // Idle for the full cutoff while the delegate is still building. The idle
    // lead leaves memory, but its delegate is its own session: evicting the
    // lead must not stop it, and the link (in the database) still owes the
    // lead its report.
    let cutoff = Duration::from_secs(manager::SESSION_IDLE_SECONDS);
    manager::evict_idle_sessions(Some(Instant::now() + cutoff)).await;
    assert!(manager::find_live_session(&ws, Some(&sid)).is_none(), "an idle lead was kept");
    assert!(delegation::has_waiting(&pool, &sid).await, "eviction stopped the working delegate");
    assert!(delegation::sessions_with_pending_work(&pool).await.contains(&sid), "the active list lost a lead whose delegate still works");
    let link = appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().expect("a link");
    let delegate = manager::find_live_session_serving_session(&appv3_db::codec::api_uuid(&link.session_id)).expect("the delegate was evicted");
    assert!(delegate.is_busy(), "eviction cut off the delegate's turn");
    drop(lead);

    // The delegate finishes; its report rebuilds the lead from its row and runs it again.
    std::fs::write(&release, "").unwrap();
    let report_read = || {
        mock.calls.lock().unwrap().iter().any(|(messages, _, _)| messages.iter().any(|m| matches!(m, ChatMessage::User { content: Some(c), .. } if c.contains("build finished"))))
    };
    wait_until("the lead to read the delegate's report", report_read).await;
    let rebuilt = manager::find_live_session(&ws, Some(&sid)).expect("the report did not bring the lead back");
    tokio::time::timeout(Duration::from_secs(20), rebuilt.wait_turn_finished()).await.expect("lead turn on the report finishes");
    wait_until_async("the link to answer", async || !delegation::has_waiting(&pool, &sid).await).await;
    assert!(!delegation::sessions_with_pending_work(&pool).await.contains(&sid));

    // With no delegate working, the idle lead is evicted again.
    manager::evict_idle_sessions(Some(Instant::now() + cutoff)).await;
    assert!(manager::find_live_session(&ws, Some(&sid)).is_none(), "an idle lead was kept");
}
