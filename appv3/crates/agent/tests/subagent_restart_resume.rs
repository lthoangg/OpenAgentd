//! A delegate a server restart cut off is continued like any other session:
//! the same session (its transcript) goes on, its link answers the sender,
//! and the sender can message the same handle again. Before, the lead got
//! "Member 'agent#1' not found" and had to start a new member from nothing.
//! The manager is process-wide, so this file is its own test binary.

use crate::common;

use appv3_agent::manager;
use appv3_agent::restart_resume::{self, CONTINUE_NOTE};
use appv3_providers::mock::MockProvider;
use appv3_providers::ChatMessage;
use std::sync::Arc;

use common::lead::start_lead;
use common::{wait_until, wait_until_async};

fn sent_text(messages: &[ChatMessage]) -> String {
    messages.iter().filter_map(|m| m.content()).collect::<Vec<_>>().join("\n")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delegate_cut_off_by_a_restart_continues_and_answers_its_sender() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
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
    let lead = start_lead(root, common::CopyRouter::factory(lead_mock.clone(), worker_mock.clone())).await;
    let (pool, sid) = (&lead.pool, &lead.sid);
    let call = |args: serde_json::Value| lead.team(args);
    let calls = || worker_mock.calls.lock().unwrap().len();

    let started = call(serde_json::json!({"message": "run the build"})).await;
    assert!(started.starts_with("agent#1 started"), "{started}");
    let link = appv3_db::get_delegation_by_handle(pool, sid, "agent#1").await.unwrap().expect("a link");
    let member_sid = appv3_db::codec::api_uuid(&link.session_id);
    wait_until_async("the delegate's hanging model call", async || calls() >= 2).await;

    // The server shuts down mid-task, and the next process starts with nothing in memory.
    manager::stop().await;
    let marked = appv3_db::list_inflight_turns(pool).await.unwrap();
    assert!(marked.iter().any(|r| appv3_db::codec::api_uuid(&r.session_id) == member_sid), "the shutdown left the delegate's turn marked");
    // A shutdown is not a stop: the link still works and the sender heard nothing.
    assert_eq!(lead.link_status("agent#1").await, "working");
    let told = appv3_db::llm_window_rows(pool, sid, false).await.unwrap().iter().any(|r| r.extra_json().is_some_and(|e| e["from_agent"] == "agent#1"));
    assert!(!told, "the shutdown sent the sender a status update");

    // The delegate is continued like any other session, with the note.
    let report = restart_resume::resume_after_restart(pool).await;
    assert!(report.continued.contains(&member_sid), "{report:?}");
    wait_until_async("the delegate's continued model call", async || calls() >= 3).await;
    let seen = sent_text(&worker_mock.calls.lock().unwrap()[2].0);
    assert!(seen.contains("run the build"), "{seen}");
    assert!(seen.contains("step-one-done"), "the delegate lost its earlier work: {seen}");
    assert!(seen.ends_with(CONTINUE_NOTE), "{seen}");

    // Its report reaches the sender through the link.
    wait_until_async("the delegate's report on the sender", async || {
        appv3_db::llm_window_rows(pool, sid, false)
            .await
            .unwrap()
            .iter()
            .any(|r| r.content.as_deref() == Some("worker finished") && r.extra_json().is_some_and(|e| e["from_agent"] == "agent#1" && e["reply_from"]["status"] == "completed"))
    })
    .await;
    wait_until_async("the link to answer", async || !appv3_agent::delegation::has_waiting(pool, sid).await).await;
    assert_eq!(lead.link_status("agent#1").await, "answered");
    wait_until("the sender's turn on the report", || {
        manager::find_live_session_serving_session(sid).is_none_or(|l| !l.is_busy())
            && lead_mock.calls.lock().unwrap().iter().any(|(m, _, _)| sent_text(m).contains("worker finished"))
    })
    .await;

    // The sender messages the same handle: the same session goes on, with its transcript.
    let out = call(serde_json::json!({"target": "agent#1", "message": "continue"})).await;
    assert!(out.starts_with("Message delivered to agent#1"), "{out}");
    wait_until_async("the delegate's follow-up model call", async || calls() >= 4).await;
    let seen = sent_text(&worker_mock.calls.lock().unwrap()[3].0);
    assert!(seen.contains("run the build") && seen.contains("step-one-done") && seen.contains("worker finished"), "the delegate lost its transcript: {seen}");
    assert!(seen.contains("continue"), "{seen}");
    assert_eq!(appv3_db::get_delegation_by_handle(pool, sid, "agent#1").await.unwrap().unwrap().session_id, link.session_id, "a new session was started");
    wait_until_async("the follow-up's report on the sender", async || {
        appv3_db::llm_window_rows(pool, sid, false)
            .await
            .unwrap()
            .iter()
            .any(|r| r.content.as_deref() == Some("worker finished again") && r.extra_json().is_some_and(|e| e["from_agent"] == "agent#1"))
    })
    .await;

    // A handle the sender never had is still unknown.
    let err = call(serde_json::json!({"target": "agent#9", "message": "continue"})).await;
    assert!(err.starts_with("Error: No agent called 'agent#9' works for this session (yours: agent#1)."), "{err}");
}
