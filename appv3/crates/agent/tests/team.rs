//! `team` end to end: a lead hands work to copies of itself in its checkout,
//! follows up, finds a delegate rebuilt from its row after it left memory,
//! interrupts one and stops another, and hands out read-only work from Plan
//! mode. Every delegate is an ordinary session whose parent is the lead; its
//! link (`delegations`) says what it still owes. The manager is
//! process-wide, so this file is its own test binary.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_providers::mock::MockProvider;
use appv3_providers::ChatMessage;
use appv3_tools::denied::DeniedPaths;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use serde_json::json;
use std::collections::HashSet;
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
    std::fs::write(agents.join("code.md"), "---\nname: code\nmodel: mock:lead\ntools:\n  - read\n  - grep\n  - shell\n  - patch\n---\nYou are the coding agent.\n").unwrap();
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
        .collect::<HashSet<_>>()
        .into_iter()
        .collect()
}

fn tool_names(mock: &MockProvider, call: usize) -> Vec<String> {
    let calls = mock.calls.lock().unwrap();
    calls[call].1.clone().unwrap_or_default().iter().filter_map(|t| t["function"]["name"].as_str().map(String::from)).collect()
}

fn text(out: ToolOutput) -> String {
    match out {
        ToolOutput::Text(t) => t,
        other => panic!("expected text, got {other:?}"),
    }
}

async fn status(pool: &appv3_db::DbPool, lead: &str, handle: &str) -> String {
    appv3_db::get_delegation_by_handle(pool, lead, handle).await.unwrap().expect("a link").status
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_lead_delegates_follows_up_interrupts_stops_and_plans() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let block = |name: &str| json!({ "command": common::wait_for_file(&root.join(name), "done") }).to_string();
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    // Every copy runs the lead's model, so one mock answers them all, in the
    // order the copies ask.
    let copy_mock = Arc::new(MockProvider::new(vec![
        MockProvider::text("Found 3 callers."),
        MockProvider::text("Tests live in tests/."),
        MockProvider::text("Still here after a reload."),
        // Interrupted on its blocked command, then the redirected message.
        MockProvider::tool_call("call_w", "shell", &block("never-w")),
        MockProvider::text("redirected report"),
        // Stopped on its blocked command: no report.
        MockProvider::tool_call("call_s", "shell", &block("never-s")),
        // In Plan mode its edit is refused.
        MockProvider::tool_call("call_p", "patch", r#"{"patch_text": "*** Begin Patch\n*** Add File: x.txt\n+x\n*** End Patch"}"#),
        MockProvider::text("Could not edit in Plan mode."),
    ]));
    let factory: ProviderFactory = common::CopyRouter::factory(lead_mock.clone(), copy_mock.clone());
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory.clone());

    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let lead = id.to_string();
    appv3_db::create_session(
        &pool,
        appv3_db::NewSession { id: Some(id), workspace: ws.clone(), model: Some("mock:sender".into()), thinking_level: Some("high".into()), ..Default::default() },
    )
    .await
    .unwrap();
    manager::get_or_start_agent_session(&ws, Some(&lead)).await.unwrap().expect("agent configured");
    let ctx = |mode: &str| {
        let mut meta = serde_json::Map::new();
        meta.insert("interaction_mode".into(), json!(mode));
        ToolContext {
            session_id: Some(lead.clone()),
            agent_name: "code".into(),
            tool_call_id: "c1".into(),
            denied: Arc::new(DeniedPaths::new(&dir, Some(lead.clone()))),
            workspace: Some(ws.clone()),
            output: None,
            metadata: Arc::new(std::sync::Mutex::new(meta)),
            messages: None,
        }
    };
    let call = |args: serde_json::Value, mode: &'static str| {
        let (pool, lead, ctx) = (pool.clone(), lead.clone(), ctx(mode));
        async move { text(TeamTool::new(lead, pool).run(&ctx, args).await.expect("team ran")) }
    };
    let reports = |handle: &'static str| {
        let lead_mock = lead_mock.clone();
        move || user_texts(&lead_mock).into_iter().filter(|t| t.contains(&format!("from {handle} in workspace"))).collect::<Vec<_>>()
    };

    // ── a copy in this checkout reports back ─────────────────────────────
    let started = call(json!({"message": "Map every caller of parse()."}), "code").await;
    assert!(started.starts_with("agent#1 started in 'project'") && started.contains("do not poll"), "{started}");
    wait_until("the copy's report", || reports("agent#1")().iter().any(|t| t.contains("Found 3 callers."))).await;
    let link = appv3_db::get_delegation_by_handle(&pool, &lead, "agent#1").await.unwrap().unwrap();
    let child = appv3_db::get_session(&pool, &link.session_id).await.unwrap().unwrap();
    assert_eq!(child.parent_session_id.as_deref().map(appv3_db::codec::api_uuid), Some(lead.clone()), "it lists under its lead");
    assert_eq!((child.agent_name.as_deref(), child.title.as_deref()), (Some("agent#1"), Some("agent#1: Map every caller of parse().")));
    // A copy is its sender: its model and thinking level, its tools, its
    // first request says it is a copy, and it is not the lead's session.
    assert_eq!((child.model.as_deref(), child.thinking_level.as_deref()), (Some("mock:sender"), Some("high")));
    let (lead_tools, copy_tools) = (tool_names(&lead_mock, 0), tool_names(&copy_mock, 0));
    assert!(copy_tools.contains(&"read".into()) && copy_tools.contains(&"team".into()), "{copy_tools:?}");
    assert_eq!(copy_tools, lead_tools, "a copy has its sender's tools");
    wait_until("the link to settle", || futures::executor::block_on(status(&pool, &lead, "agent#1")) == "answered").await;

    // ── a follow-up keeps its context and its model ──────────────────────
    // `model` on a follow-up is ignored: switching would lose its prompt cache.
    let sent = call(json!({"target": "agent#1", "message": "And where are the tests?", "model": "mock:worker"}), "code").await;
    assert!(sent.starts_with("Message delivered to agent#1"), "{sent}");
    wait_until("the second report", || reports("agent#1")().iter().any(|t| t.contains("Tests live in tests/."))).await;
    assert_eq!(appv3_db::get_session(&pool, &link.session_id).await.unwrap().unwrap().model.as_deref(), Some("mock:sender"), "the follow-up switched its model");
    let seen = copy_mock.calls.lock().unwrap().last().unwrap().0.clone();
    assert!(seen.iter().any(|m| matches!(m, ChatMessage::Assistant(_)) && format!("{m:?}").contains("Found 3 callers.")), "the follow-up lost its context");

    // ── out of memory, it comes back from its row ────────────────────────
    let child_sid = appv3_db::codec::api_uuid(&link.session_id);
    wait_until("the copy to go idle", || manager::find_live_session_serving_session(&child_sid).is_some_and(|s| !s.is_busy())).await;
    manager::evict_sessions(&HashSet::from([child_sid.clone()])).await;
    assert!(manager::find_live_session_serving_session(&child_sid).is_none());
    call(json!({"target": child_sid, "message": "Still there?"}), "code").await;
    wait_until("the reloaded copy's report", || reports("agent#1")().iter().any(|t| t.contains("Still here after a reload."))).await;
    assert_eq!(tool_names(&copy_mock, 2), lead_tools, "rebuilt from its row with its sender's tools");

    // ── interrupt: the cut-off step reports nothing ──────────────────────
    call(json!({"message": "Check every crate.", "fork": false}), "code").await;
    wait_until("the copy's command to start", || copy_mock.calls.lock().unwrap().len() >= 4).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let interrupted = call(json!({"action": "interrupt", "target": "agent#2", "message": "Only check the API crate."}), "code").await;
    assert!(interrupted.starts_with("agent#2 was interrupted and is now working on your message"), "{interrupted}");
    wait_until("the redirected report", || reports("agent#2")().iter().any(|t| t.contains("redirected report"))).await;
    assert_eq!(reports("agent#2")().len(), 1, "the interrupted step sent a report too: {:?}", reports("agent#2")());

    // ── stop: no report, and a message resumes it ────────────────────────
    call(json!({"message": "Run the slow suite."}), "code").await;
    wait_until("the second copy's command to start", || copy_mock.calls.lock().unwrap().len() >= 6).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let stopped = call(json!({"action": "stop", "target": "agent#3"}), "code").await;
    assert!(stopped.starts_with("agent#3 stopped. It sends no report."), "{stopped}");
    let w2 = appv3_db::get_delegation_by_handle(&pool, &lead, "agent#3").await.unwrap().unwrap();
    let w2_sid = appv3_db::codec::api_uuid(&w2.session_id);
    wait_until("the stopped turn to end", || manager::find_live_session_serving_session(&w2_sid).is_some_and(|s| !s.is_busy())).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(status(&pool, &lead, "agent#3").await, "stopped");
    assert!(reports("agent#3")().is_empty(), "a stopped delegate reported: {:?}", reports("agent#3")());
    let again = call(json!({"action": "stop", "target": "agent#3"}), "code").await;
    assert!(again.contains("owed you nothing"), "{again}");

    let listed = call(json!({"action": "list"}), "code").await;
    assert!(listed.starts_with("Your team (handle in workspace: status):"), "{listed}");
    for line in ["- agent#1 in 'project': done (report delivered)", "- agent#3 in 'project': stopped (a message resumes it)"] {
        assert!(listed.contains(line), "{line}\n{listed}");
    }

    // ── Plan mode: the delegate works read-only ──────────────────────────
    appv3_agent::interaction_mode::set_mode(&pool, &lead, "plan").await.unwrap();
    let e = call(json!({"worktree": "spike", "message": "Try it on a branch."}), "plan").await;
    assert!(e.starts_with("Error: a worktree cannot be created or used in Plan mode"), "{e}");
    // Every field filled in, as models write them (a `profile` or `model` is
    // ignored): this workspace and its own checkout mean here, which Plan
    // mode allows.
    let filled = json!({"profile": "worker", "message": "Fix the typo.", "target": "", "workspace": ws, "worktree": "main", "model": ""});
    let started = call(filled, "plan").await;
    assert!(started.starts_with("agent#4 started in 'project'"), "{started}");
    wait_until("the read-only copy's report", || reports("agent#4")().iter().any(|t| t.contains("Could not edit in Plan mode."))).await;
    let w3 = appv3_db::get_delegation_by_handle(&pool, &lead, "agent#4").await.unwrap().unwrap();
    assert_eq!(appv3_db::get_session(&pool, &w3.session_id).await.unwrap().unwrap().interaction_mode, "plan");
    let results: Vec<String> =
        copy_mock.calls.lock().unwrap().last().unwrap().0.iter().filter_map(|m| if let ChatMessage::Tool { content, .. } = m { content.clone() } else { None }).collect();
    assert!(results.iter().any(|r| r.contains("In Plan mode, patch only writes plan attachments")), "{results:?}");
    assert!(!dir.join("x.txt").exists(), "a Plan-mode delegate wrote a file");
}
