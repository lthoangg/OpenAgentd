//! A delegate stuck on its model tells its sender once, and the sender can
//! stop it and later resume it with its context.
//!
//! A delegate whose provider is out of quota waits for the reset (up to a
//! day) and one whose network is down retries without limit; the sender
//! heard nothing and stayed waiting on it the whole time. The manager is
//! process-wide, so this file is its own test binary.

use crate::common;

use appv3_agent::manager;
use appv3_providers::mock::MockProvider;
use appv3_providers::ChatMessage;
use std::sync::Arc;
use std::time::Duration;

use common::lead::{quota_429, start_lead, user_texts};
use common::wait_until;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_delegate_out_of_quota_alerts_its_sender_and_can_be_stopped_and_resumed() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let worker_mock = Arc::new(MockProvider::new(vec![quota_429(), MockProvider::text("resumed report")]));
    let lead = start_lead(root, common::CopyRouter::factory(lead_mock.clone(), worker_mock.clone())).await;
    let (pool, sid) = (&lead.pool, &lead.sid);
    let call = |args: serde_json::Value| lead.team(args);

    let started = call(serde_json::json!({"message": "run the build"})).await;
    assert!(started.starts_with("agent#1 started"), "{started}");
    let child = lead.delegate_sid("agent#1").await;
    let member = manager::find_live_session_serving_session(&child).expect("the delegate is live");

    // The delegate parks in the quota wait; the sender hears about it at once.
    let notified = || user_texts(&lead_mock).iter().any(|t| t.contains("agent#1 is stalled"));
    wait_until("the sender to read the stall notice", notified).await;
    let notice = user_texts(&lead_mock).into_iter().find(|t| t.contains("agent#1 is stalled")).unwrap();
    assert!(notice.contains("mock:lead is out of quota, and it is waiting 1h 00m for the reset"), "{notice}");
    assert!(notice.contains("team(action='stop', target='agent#1')"), "{notice}");
    assert!(member.is_busy(), "the delegate keeps waiting for the reset");
    assert!(appv3_agent::delegation::has_waiting(pool, sid).await, "a stalled delegate still works for its sender");
    assert_eq!(lead.link_status("agent#1").await, "stalled");
    let listed = call(serde_json::json!({"action": "list"})).await;
    assert!(listed.contains("- agent#1 in 'project': stalled: mock:lead is out of quota"), "{listed}");
    tokio::time::timeout(Duration::from_secs(20), lead.session.wait_turn_finished()).await.expect("the sender's turn on the notice ends");

    // The sender stops it: no report follows, and it no longer holds the sender.
    let stopped = call(serde_json::json!({"action": "stop", "target": "agent#1"})).await;
    assert!(stopped.starts_with("agent#1 stopped. It sends no report."), "{stopped}");
    wait_until("the delegate's turn to end", || !member.is_busy()).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(!appv3_agent::delegation::has_waiting(pool, sid).await);
    assert_eq!(lead.link_status("agent#1").await, "stopped");
    let listed = call(serde_json::json!({"action": "list"})).await;
    assert!(listed.contains("- agent#1 in 'project': stopped (a message resumes it)"), "{listed}");
    let reports =
        user_texts(&lead_mock).into_iter().filter(|t| t.contains("Reply from agent#1") || t.contains("Status update from agent#1") || t.contains("no text answer")).count();
    assert_eq!(reports, 0, "a stopped delegate reported to its sender");

    // A later message resumes it with its earlier context, and its report arrives.
    let resumed = call(serde_json::json!({"target": "agent#1", "message": "try again"})).await;
    assert!(resumed.starts_with("Message delivered to agent#1"), "{resumed}");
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
