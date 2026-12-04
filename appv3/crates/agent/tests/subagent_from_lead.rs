//! The sender's messages to a delegate (the first task, a follow-up queued
//! behind a running turn, a follow-up to an idle delegate) carry
//! `extra.sent_from`, so the UI can link a delegate's transcript back to its
//! sender and the model reads who wrote it (a header built from that extra
//! when the history is rendered). The stored rows stay the plain message.
//! The manager is process-wide, so this file is its own test binary.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::denied::DeniedPaths;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use serde_json::{json, Value};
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

fn text(out: ToolOutput) -> String {
    match out {
        ToolOutput::Text(t) => t,
        other => panic!("expected text, got {other:?}"),
    }
}

/// The user rows a member's transcript holds that start with `prefix`.
async fn rows_starting(pool: &appv3_db::DbPool, sid: &str, prefix: &str) -> Vec<appv3_db::SessionMessage> {
    let (rows, _, _) = appv3_db::history_page(pool, sid, None).await.unwrap();
    rows.into_iter().filter(|r| r.role == "user" && r.content.as_deref().is_some_and(|c| c.starts_with(prefix))).collect()
}

fn sent_from(row: &appv3_db::SessionMessage) -> Option<Value> {
    row.extra_json().and_then(|e| e.get("sent_from").cloned())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_lead_tags_every_message_it_sends_a_member() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let release = root.join("release");
    let block = serde_json::json!({ "command": common::wait_for_file(&release, "done") }).to_string();
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let worker_mock = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("call_w", "shell", &block),
        MockProvider::text("first report"),
        MockProvider::text("second report"),
        MockProvider::text("third report"),
    ]));
    let (lead_p, worker_p): (Arc<dyn LlmProvider>, Arc<dyn LlmProvider>) = (lead_mock.clone(), worker_mock.clone());
    let factory: ProviderFactory = Arc::new(move |model, _| {
        Ok(match model {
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
    let call = |args: Value| {
        let (pool, sid, ctx) = (pool.clone(), sid.clone(), &ctx);
        async move { text(TeamTool::new(sid, pool).run(ctx, args).await.expect("team ran")) }
    };
    // The id the HTTP API gives as `parent_session_id`, which the web client navigates to.
    let lead_api_id = appv3_db::codec::api_uuid(&sid);
    let tag = |row: &appv3_db::SessionMessage| {
        let tag = sent_from(row).unwrap_or_else(|| panic!("no sent_from on {:?}", row.extra));
        assert_eq!(tag["session_id"], json!(lead_api_id), "{tag}");
        assert_eq!((&tag["workspace_name"], &tag["reply"], &tag["hops"], &tag["v"]), (&json!("project"), &json!(true), &json!(1), &json!(2)), "{tag}");
        assert!(row.extra_json().is_some_and(|e| e.get("from_lead").is_none()), "the former tag is gone: {:?}", row.extra);
    };

    // The first task.
    call(json!({"profile": "worker", "message": "check every crate"})).await;
    let link = appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().expect("a link");
    let child = appv3_db::codec::api_uuid(&link.session_id);
    let worker = manager::find_live_session_serving_session(&child).expect("the delegate is live");
    wait_until("the command to start", || !worker_mock.calls.lock().unwrap().is_empty()).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    let tasks = rows_starting(&pool, &child, "check every crate").await;
    assert_eq!(tasks.len(), 1);
    tag(&tasks[0]);

    // A follow-up to the running turn is tagged while it waits, and after the
    // turn reads it before its next step.
    let queued = call(json!({"target": "worker#1", "message": "queued follow-up"})).await;
    assert!(queued.starts_with("worker#1 is busy: it reads your message before its next step"), "{queued}");
    let waiting = appv3_db::list_queued_messages(&pool, &child).await.unwrap();
    let waiting: Vec<_> = waiting.iter().filter(|r| r.content.as_deref() == Some("queued follow-up")).collect();
    assert_eq!(waiting.len(), 1);
    tag(waiting[0]);
    std::fs::write(&release, "").unwrap();
    wait_until("the turn to end", || worker.active_task_done() && !worker.is_busy()).await;
    let read = rows_starting(&pool, &child, "queued follow-up").await;
    assert_eq!(read.len(), 1);
    assert_eq!(read[0].kind, "chat", "the follow-up was not promoted");
    tag(&read[0]);

    // A follow-up to an idle delegate.
    let sent = call(json!({"target": "worker#1", "message": "idle follow-up"})).await;
    assert!(sent.starts_with("Message delivered to worker#1; it is working on it."), "{sent}");
    wait_until("the idle follow-up's turn to end", || worker.active_task_done() && !worker.is_busy() && worker_mock.calls.lock().unwrap().len() >= 3).await;
    let idle = rows_starting(&pool, &child, "idle follow-up").await;
    assert_eq!(idle.len(), 1);
    tag(&idle[0]);

    // The model reads each message under a header that says who sent it, and
    // never the stored tag.
    let header = format!("[Message from the agent in workspace 'project' ({}), session {lead_api_id}.", ws);
    let mut seen = 0;
    for (messages, _, _) in worker_mock.calls.lock().unwrap().iter() {
        for m in messages {
            if let ChatMessage::User { content: Some(c), .. } = m {
                seen += 1;
                assert!(c.starts_with(&header), "a message of the sender lacks its header: {c}");
                assert!(!c.contains("sent_from") && !c.contains("from_lead"), "the tag reached the model: {c}");
                assert!(!c.contains("[Task from Lead]") && !c.contains("[Lead]:"), "the former prefixes are back: {c}");
            }
        }
    }
    assert!(seen >= 4, "{seen}");
}
