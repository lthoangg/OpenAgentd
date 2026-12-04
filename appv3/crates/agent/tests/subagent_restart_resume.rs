//! A delegate a server restart cut off is continued like any other session:
//! the same session (its transcript) goes on, its link answers the sender,
//! and the sender can message the same handle again. Before, the lead got
//! "Member 'worker#1' not found" and had to start a new member from nothing.
//! The manager is process-wide, so this file is its own test binary.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::restart_resume::{self, CONTINUE_NOTE};
use appv3_agent::tools::team::TeamTool;
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::denied::DeniedPaths;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use std::path::Path;
use std::sync::Arc;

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
    std::fs::create_dir_all(root.join("config")).unwrap();
    std::fs::write(root.join("config").join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let agents = appv3_core::settings::settings().agents_dir.clone();
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("code.md"), "---\nname: code\nmodel: mock:lead\ntools: []\n---\nYou are the coding agent.\n").unwrap();
    std::fs::write(agents.join("worker.md"), "---\nname: worker\nrole: member\ndescription: Runs builds.\nmodel: mock:worker\ntools:\n  - shell\n---\nYou run builds.\n").unwrap();
}

fn sent_text(messages: &[ChatMessage]) -> String {
    messages.iter().filter_map(|m| m.content()).collect::<Vec<_>>().join("\n")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delegate_cut_off_by_a_restart_continues_and_answers_its_sender() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    // The delegate runs one step, then hangs on its next model call until the
    // server stops. After the restart it continues, reports, and answers a
    // follow-up. The sender answers "mock" to whatever it reads.
    let worker_mock = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("call_1", "shell", &serde_json::json!({"command": "echo step-one-done"}).to_string()),
        MockProvider::hang(),
        MockProvider::text("worker finished"),
        MockProvider::text("worker finished again"),
    ]));
    let lead_mock = Arc::new(MockProvider::new(vec![]));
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
    let calls = || worker_mock.calls.lock().unwrap().len();

    let started = call(serde_json::json!({"profile": "worker", "message": "run the build"})).await;
    assert!(started.starts_with("worker#1 started"), "{started}");
    let link = appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().expect("a link");
    let member_sid = appv3_db::codec::api_uuid(&link.session_id);
    wait_until_async("the delegate's hanging model call", async || calls() >= 2).await;

    // The server shuts down mid-task, and the next process starts with nothing in memory.
    manager::stop().await;
    let marked = appv3_db::list_inflight_turns(&pool).await.unwrap();
    assert!(marked.iter().any(|r| appv3_db::codec::api_uuid(&r.session_id) == member_sid), "the shutdown left the delegate's turn marked");
    // A shutdown is not a stop: the link still works and the sender heard nothing.
    assert_eq!(appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().unwrap().status, "working");
    let told = appv3_db::llm_window_rows(&pool, &sid, false).await.unwrap().iter().any(|r| r.extra_json().is_some_and(|e| e["from_agent"] == "worker#1"));
    assert!(!told, "the shutdown sent the sender a status update");

    // The delegate is continued like any other session, with the note.
    let report = restart_resume::resume_after_restart(&pool).await;
    assert!(report.continued.contains(&member_sid), "{report:?}");
    wait_until_async("the delegate's continued model call", async || calls() >= 3).await;
    let seen = sent_text(&worker_mock.calls.lock().unwrap()[2].0);
    assert!(seen.contains("run the build"), "{seen}");
    assert!(seen.contains("step-one-done"), "the delegate lost its earlier work: {seen}");
    assert!(seen.ends_with(CONTINUE_NOTE), "{seen}");

    // Its report reaches the sender through the link.
    wait_until_async("the delegate's report on the sender", async || {
        appv3_db::llm_window_rows(&pool, &sid, false)
            .await
            .unwrap()
            .iter()
            .any(|r| r.content.as_deref() == Some("worker finished") && r.extra_json().is_some_and(|e| e["from_agent"] == "worker#1" && e["reply_from"]["status"] == "completed"))
    })
    .await;
    wait_until_async("the link to answer", async || !appv3_agent::delegation::has_waiting(&pool, &sid).await).await;
    assert_eq!(appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().unwrap().status, "answered");
    wait_until("the sender's turn on the report", || {
        manager::find_live_session_serving_session(&sid).is_none_or(|l| !l.is_busy())
            && lead_mock.calls.lock().unwrap().iter().any(|(m, _, _)| sent_text(m).contains("worker finished"))
    })
    .await;

    // The sender messages the same handle: the same session goes on, with its transcript.
    let out = call(serde_json::json!({"target": "worker#1", "message": "continue"})).await;
    assert!(out.starts_with("Message delivered to worker#1"), "{out}");
    wait_until_async("the delegate's follow-up model call", async || calls() >= 4).await;
    let seen = sent_text(&worker_mock.calls.lock().unwrap()[3].0);
    assert!(seen.contains("run the build") && seen.contains("step-one-done") && seen.contains("worker finished"), "the delegate lost its transcript: {seen}");
    assert!(seen.contains("continue"), "{seen}");
    assert_eq!(appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().unwrap().session_id, link.session_id, "a new session was started");
    wait_until_async("the follow-up's report on the sender", async || {
        appv3_db::llm_window_rows(&pool, &sid, false)
            .await
            .unwrap()
            .iter()
            .any(|r| r.content.as_deref() == Some("worker finished again") && r.extra_json().is_some_and(|e| e["from_agent"] == "worker#1"))
    })
    .await;

    // A handle the sender never had is still unknown.
    let err = call(serde_json::json!({"target": "worker#9", "message": "continue"})).await;
    assert!(err.starts_with("Error: No agent called 'worker#9' works for this session (yours: worker#1)."), "{err}");
}
