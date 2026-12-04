//! A sender's follow-up to a working delegate must not cost it the
//! delegate's report: the sender gets the report of the task first, then the
//! reply to the follow-up, each as its own message.
//!
//! It used to lose the first: a follow-up sent while the delegate worked was
//! either read inside that same turn (one answer came back, to the
//! follow-up), or, queued at the turn's end, started the next turn before
//! the finished one reported. A follow-up held until the turn ends (`Queue`)
//! still has to behave so: the turn's answer goes out and the link stays
//! owed for the held message. The manager is process-wide, so this file is
//! its own test binary.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_agent::workspace_messages::{self as wm, Delivery, DeliveryMode, SendRequest};
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::denied::DeniedPaths;
use appv3_tools::{Tool, ToolContext};
use std::path::Path;
use std::sync::Arc;

use common::{wait_until, wait_until_async};

fn setup_roots(root: &Path) {
    common::setup_roots(root);
    let agents = appv3_core::settings::settings().agents_dir.clone();
    std::fs::write(agents.join("worker.md"), "---\nname: worker\nrole: member\ndescription: Runs builds.\nmodel: mock:member\ntools:\n  - shell\n---\nYou run builds.\n").unwrap();
}

/// Every user message text the provider was sent, call by call.
fn user_texts(mock: &MockProvider) -> Vec<String> {
    mock.calls
        .lock()
        .unwrap()
        .iter()
        .map(|(messages, _, _)| {
            messages
                .iter()
                .filter_map(|m| match m {
                    ChatMessage::User { content: Some(c), .. } => Some(c.to_string()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("\n")
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_follow_up_held_while_a_delegate_works_keeps_its_report() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let release = root.join("release");
    let build = serde_json::json!({ "command": common::wait_for_file(&release, "built") }).to_string();
    // The delegate: a build that waits, the task's report, then the follow-up's reply.
    let member = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("call_1", "shell", &build),
        MockProvider::text("REPORT-OF-THE-TASK"),
        MockProvider::text("REPLY-TO-THE-FOLLOW-UP"),
    ]));
    // The sender answers "mock" to everything it reads.
    let lead_model = Arc::new(MockProvider::new(vec![]));
    let (m, l): (Arc<dyn LlmProvider>, Arc<dyn LlmProvider>) = (member.clone(), lead_model.clone());
    let factory: ProviderFactory = Arc::new(move |model, _| Ok(if model.is_some_and(|m| m.ends_with("member")) { m.clone() } else { l.clone() }));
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
    TeamTool::new(sid.clone(), pool.clone()).run(&ctx, serde_json::json!({"profile": "worker", "message": "run the build"})).await.expect("delegated");
    wait_until("the delegate's build to start", || !member.calls.lock().unwrap().is_empty()).await;
    let link = appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().expect("a link");

    // The sender follows up while the delegate is still building, held
    // until the turn ends.
    let sent = wm::send(
        &pool,
        SendRequest {
            source_session_id: sid.clone(),
            source_workspace: ws.clone(),
            message: "ALSO-RUN-THE-TESTS".into(),
            session_id: Some(appv3_db::codec::api_uuid(&link.session_id)),
            reply: true,
            delivery: DeliveryMode::Queue,
            delegate: true,
            ..Default::default()
        },
    )
    .await
    .expect("follow-up accepted");
    assert_eq!((sent.delivery, sent.handle.as_str()), (Delivery::Held, "worker#1"));
    std::fs::write(&release, "").unwrap();

    wait_until("the sender to hear the follow-up's reply", || user_texts(&lead_model).iter().any(|t| t.contains("REPLY-TO-THE-FOLLOW-UP"))).await;

    // The delegate wrote its report before it saw the follow-up.
    let member_saw = user_texts(&member);
    assert_eq!(member_saw.len(), 3, "{member_saw:#?}");
    assert!(!member_saw[1].contains("ALSO-RUN-THE-TESTS"), "the follow-up was read inside the task's turn");
    assert!(member_saw[2].contains("ALSO-RUN-THE-TESTS"));
    // The sender got both messages, the report first.
    let lead_saw = user_texts(&lead_model).last().cloned().unwrap();
    let report = lead_saw.find("REPORT-OF-THE-TASK").expect("the task's report never reached the sender");
    let reply = lead_saw.find("REPLY-TO-THE-FOLLOW-UP").unwrap();
    assert!(report < reply, "{lead_saw}");
    assert!(lead_saw.contains("[Reply from worker#1 in workspace 'project'"), "{lead_saw}");
    wait_until_async("the link to settle", async || !appv3_agent::delegation::has_waiting(&pool, &sid).await).await;
    assert_eq!(appv3_db::get_delegation_by_handle(&pool, &sid, "worker#1").await.unwrap().unwrap().status, "answered");
}
