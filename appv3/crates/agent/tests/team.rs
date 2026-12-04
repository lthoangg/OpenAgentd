//! `team` end to end: a lead hands work to agent profiles in its checkout,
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
use appv3_providers::{ChatMessage, LlmProvider};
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
    std::fs::write(agents.join("code.md"), "---\nname: code\nmodel: mock:lead\ntools: []\n---\nYou are the coding agent.\n").unwrap();
    std::fs::write(
        agents.join("explorer.md"),
        "---\nname: explorer\nrole: member\ndescription: Reads code.\nmodel: mock:explorer\ntools:\n  - read\n  - grep\n---\nYou read code.\n",
    )
    .unwrap();
    std::fs::write(
        agents.join("worker.md"),
        "---\nname: worker\nrole: member\ndescription: Edits and runs.\nmodel: mock:worker\ntools:\n  - shell\n  - patch\n---\nYou run builds.\n",
    )
    .unwrap();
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
    let explorer_mock =
        Arc::new(MockProvider::new(vec![MockProvider::text("Found 3 callers."), MockProvider::text("Tests live in tests/."), MockProvider::text("Still here after a reload.")]));
    let worker_mock = Arc::new(MockProvider::new(vec![
        // Interrupted on its blocked command, then the redirected message.
        MockProvider::tool_call("call_w", "shell", &block("never-w")),
        MockProvider::text("redirected report"),
        // Stopped on its blocked command: no report.
        MockProvider::tool_call("call_s", "shell", &block("never-s")),
        // In Plan mode its edit is refused.
        MockProvider::tool_call("call_p", "patch", r#"{"patch_text": "*** Begin Patch\n*** Add File: x.txt\n+x\n*** End Patch"}"#),
        MockProvider::text("Could not edit in Plan mode."),
    ]));
    let (lead_p, explorer_p, worker_p): (Arc<dyn LlmProvider>, Arc<dyn LlmProvider>, Arc<dyn LlmProvider>) = (lead_mock.clone(), explorer_mock.clone(), worker_mock.clone());
    let factory: ProviderFactory = Arc::new(move |model, _| {
        Ok(match model {
            Some("mock:explorer") => explorer_p.clone(),
            Some("mock:worker") => worker_p.clone(),
            _ => lead_p.clone(),
        })
    });
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory.clone());

    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let lead = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), ..Default::default() }).await.unwrap();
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

    // ── a profile in this checkout reports back ──────────────────────────
    let started = call(json!({"profile": "explorer", "message": "Map every caller of parse()."}), "code").await;
    assert!(started.starts_with("explorer#1 started in 'project'") && started.contains("do not poll"), "{started}");
    wait_until("the explorer's report", || reports("explorer#1")().iter().any(|t| t.contains("Found 3 callers."))).await;
    let link = appv3_db::get_delegation_by_handle(&pool, &lead, "explorer#1").await.unwrap().unwrap();
    let child = appv3_db::get_session(&pool, &link.session_id).await.unwrap().unwrap();
    assert_eq!(child.parent_session_id.as_deref().map(appv3_db::codec::api_uuid), Some(lead.clone()), "it lists under its lead");
    assert_eq!((child.agent_name.as_deref(), child.title.as_deref()), (Some("explorer#1"), Some("explorer#1: Map every caller of parse().")));
    let tools = tool_names(&explorer_mock, 0);
    assert!(tools.contains(&"read".into()) && tools.contains(&"team".into()), "{tools:?}");
    for absent in ["patch", "shell", "ask_user", "ask_lead", "plan", "workspace"] {
        assert!(!tools.contains(&absent.to_string()), "an explorer has no {absent}: {tools:?}");
    }
    wait_until("the link to settle", || futures::executor::block_on(status(&pool, &lead, "explorer#1")) == "answered").await;

    // ── a follow-up keeps its context and its model ──────────────────────
    // `model` on a follow-up is ignored: switching would lose its prompt cache.
    let sent = call(json!({"target": "explorer#1", "message": "And where are the tests?", "model": "mock:worker"}), "code").await;
    assert!(sent.starts_with("Message delivered to explorer#1"), "{sent}");
    wait_until("the second report", || reports("explorer#1")().iter().any(|t| t.contains("Tests live in tests/."))).await;
    assert_eq!(appv3_db::get_session(&pool, &link.session_id).await.unwrap().unwrap().model.as_deref(), Some("mock:explorer"), "the follow-up switched its model");
    let seen = explorer_mock.calls.lock().unwrap().last().unwrap().0.clone();
    assert!(seen.iter().any(|m| matches!(m, ChatMessage::Assistant(_)) && format!("{m:?}").contains("Found 3 callers.")), "the follow-up lost its context");

    // ── out of memory, it comes back from its row ────────────────────────
    let child_sid = appv3_db::codec::api_uuid(&link.session_id);
    wait_until("the explorer to go idle", || manager::find_live_session_serving_session(&child_sid).is_some_and(|s| !s.is_busy())).await;
    manager::evict_sessions(&HashSet::from([child_sid.clone()])).await;
    assert!(manager::find_live_session_serving_session(&child_sid).is_none());
    call(json!({"target": child_sid, "message": "Still there?"}), "code").await;
    wait_until("the reloaded explorer's report", || reports("explorer#1")().iter().any(|t| t.contains("Still here after a reload."))).await;
    let tools = tool_names(&explorer_mock, 2);
    assert!(tools.contains(&"read".into()) && !tools.contains(&"patch".into()), "rebuilt with its profile: {tools:?}");

    // ── interrupt: the cut-off step reports nothing ──────────────────────
    call(json!({"profile": "worker", "message": "Check every crate."}), "code").await;
    wait_until("the worker's command to start", || !worker_mock.calls.lock().unwrap().is_empty()).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let interrupted = call(json!({"action": "interrupt", "target": "worker#1", "message": "Only check the API crate."}), "code").await;
    assert!(interrupted.starts_with("worker#1 was interrupted and is now working on your message"), "{interrupted}");
    wait_until("the redirected report", || reports("worker#1")().iter().any(|t| t.contains("redirected report"))).await;
    assert_eq!(reports("worker#1")().len(), 1, "the interrupted step sent a report too: {:?}", reports("worker#1")());

    // ── stop: no report, and a message resumes it ────────────────────────
    call(json!({"profile": "worker", "message": "Run the slow suite."}), "code").await;
    wait_until("the second worker's command to start", || worker_mock.calls.lock().unwrap().len() >= 3).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let stopped = call(json!({"action": "stop", "target": "worker#2"}), "code").await;
    assert!(stopped.starts_with("worker#2 stopped. It sends no report."), "{stopped}");
    let w2 = appv3_db::get_delegation_by_handle(&pool, &lead, "worker#2").await.unwrap().unwrap();
    let w2_sid = appv3_db::codec::api_uuid(&w2.session_id);
    wait_until("the stopped turn to end", || manager::find_live_session_serving_session(&w2_sid).is_some_and(|s| !s.is_busy())).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(status(&pool, &lead, "worker#2").await, "stopped");
    assert!(reports("worker#2")().is_empty(), "a stopped delegate reported: {:?}", reports("worker#2")());
    let again = call(json!({"action": "stop", "target": "worker#2"}), "code").await;
    assert!(again.contains("owed you nothing"), "{again}");

    let listed = call(json!({"action": "list"}), "code").await;
    for line in ["- explorer#1 (explorer) in 'project': done (report delivered)", "- worker#2 (worker) in 'project': stopped (a message resumes it)"] {
        assert!(listed.contains(line), "{line}\n{listed}");
    }

    // ── Plan mode: the delegate works read-only ──────────────────────────
    appv3_agent::interaction_mode::set_mode(&pool, &lead, "plan").await.unwrap();
    let e = call(json!({"profile": "worker", "worktree": "spike", "message": "Try it on a branch."}), "plan").await;
    assert!(e.starts_with("Error: a worktree cannot be created or used in Plan mode"), "{e}");
    // Every field filled in, as models write them: this workspace and its
    // own checkout mean here, which Plan mode allows.
    let filled = json!({"profile": "worker", "message": "Fix the typo.", "target": "", "workspace": ws, "worktree": "main", "model": ""});
    let started = call(filled, "plan").await;
    assert!(started.starts_with("worker#3 started in 'project'"), "{started}");
    wait_until("the read-only worker's report", || reports("worker#3")().iter().any(|t| t.contains("Could not edit in Plan mode."))).await;
    let w3 = appv3_db::get_delegation_by_handle(&pool, &lead, "worker#3").await.unwrap().unwrap();
    assert_eq!(appv3_db::get_session(&pool, &w3.session_id).await.unwrap().unwrap().interaction_mode, "plan");
    let results: Vec<String> =
        worker_mock.calls.lock().unwrap().last().unwrap().0.iter().filter_map(|m| if let ChatMessage::Tool { content, .. } = m { content.clone() } else { None }).collect();
    assert!(results.iter().any(|r| r.contains("In Plan mode, patch only writes plan attachments")), "{results:?}");
    assert!(!dir.join("x.txt").exists(), "a Plan-mode delegate wrote a file");
}
