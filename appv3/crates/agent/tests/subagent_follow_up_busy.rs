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

use appv3_agent::manager;
use appv3_providers::mock::MockProvider;
use appv3_providers::ChatMessage;
use std::sync::Arc;
use std::time::Duration;

use common::lead::{quota_429, start_lead};
use common::wait_until;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_follow_up_to_a_working_delegate_joins_its_running_turn() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let release = root.join("release");
    let build = common::wait_for_file(&release, "built");
    let args = serde_json::json!({ "command": build }).to_string();
    // The delegate: its blocking build, then whatever model call comes next
    // parks on a quota wait, and a last plain reply that must never be used.
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let worker_mock = Arc::new(MockProvider::new(vec![MockProvider::tool_call("call_1", "shell", &args), quota_429(), MockProvider::text("build finished")]));
    let lead = start_lead(root, common::CopyRouter::factory(lead_mock.clone(), worker_mock.clone())).await;
    let (pool, sid) = (&lead.pool, &lead.sid);
    let call = |args: serde_json::Value| lead.team(args);

    let started = call(serde_json::json!({"message": "run the build"})).await;
    assert!(started.starts_with("agent#1 started"), "{started}");
    let child = lead.delegate_sid("agent#1").await;
    let member = manager::find_live_session_serving_session(&child).expect("the delegate is live");
    wait_until("the delegate's build to start", || !worker_mock.calls.lock().unwrap().is_empty()).await;
    tokio::time::sleep(Duration::from_millis(100)).await;

    // The sender follows up while the delegate is still building.
    let busy = call(serde_json::json!({"target": "agent#1", "message": "also run the tests"})).await;
    assert!(busy.starts_with("agent#1 is busy: it reads your message before its next step"), "{busy}");
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert_eq!(worker_mock.calls.lock().unwrap().len(), 1, "the follow-up started a second model call beside the running turn");

    // The build finishes; the delegate's own turn makes the next model call,
    // which parks on the quota wait.
    std::fs::write(&release, "").unwrap();
    wait_until("the delegate's next model call", || worker_mock.calls.lock().unwrap().len() >= 2).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(member.is_busy(), "the delegate is parked in the quota wait");
    assert_eq!(worker_mock.calls.lock().unwrap().len(), 2, "a second turn made a model call beside the first");
    // The running turn read the follow-up before that call.
    let read_mid_turn = worker_mock.calls.lock().unwrap()[1].0.iter().any(|m| matches!(m, ChatMessage::User { content: Some(c), .. } if c.contains("also run the tests")));
    assert!(read_mid_turn, "the delegate's running turn did not read the steered follow-up");
    // Stop reaches the only turn there is.
    appv3_agent::delegation::stop_all(pool, sid).await;
    wait_until("the delegate's turn to end", || !member.is_busy()).await;
    tokio::time::sleep(Duration::from_millis(150)).await;
    assert!(!member.is_busy(), "a turn kept running after Stop");
    assert_eq!(worker_mock.calls.lock().unwrap().len(), 2, "a stopped delegate went on to another model call");
    assert_eq!(lead.link_status("agent#1").await, "stopped");
    assert!(!appv3_agent::delegation::has_waiting(pool, sid).await, "a stopped delegate still holds its sender");
}
