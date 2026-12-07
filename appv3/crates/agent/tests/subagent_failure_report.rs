//! A delegate whose model call fails tells its sender why.
//!
//! The sender used to read "Subagent turn failed with error." for every
//! cause: the turn's error was recorded on the delegate's session but never
//! passed on, so the sender could not tell a rate limit from a revoked key. The
//! manager is process-wide, so this file is its own test binary.

use crate::common;

use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, ProviderError};
use std::sync::Arc;

use common::lead::start_lead;
use common::wait_until;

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
    common::setup_roots_on(root, "mock:lead");
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let unauthorized = ProviderError::http(401, "https://api.example.test/v1/messages", r#"{"error":{"message":"Invalid API key."}}"#.into(), vec![]);
    let worker_mock = Arc::new(MockProvider::new(vec![MockTurn::Error(unauthorized)]));
    let lead = start_lead(root, common::CopyRouter::factory(lead_mock.clone(), worker_mock.clone())).await;
    let (pool, sid) = (&lead.pool, &lead.sid);
    let started = lead.team(serde_json::json!({"message": "run the build"})).await;
    assert!(started.contains("agent#1 started"), "{started}");

    // The failure arrives as a status update that names the cause.
    wait_until("the sender to read the delegate's failure", || lead_read(&lead_mock, "failed: ").is_some()).await;
    let report = lead_read(&lead_mock, "failed: ").unwrap();
    assert!(report.starts_with("[Status update from agent#1 in workspace 'project'"), "{report}");
    assert!(report.contains("rejected the request"), "{report}");
    assert!(report.contains("authentication failed (HTTP 401)"), "{report}");
    assert!(report.contains("Invalid API key"), "{report}");
    assert!(report.contains("If it is retried there, its final answer will follow."), "{report}");
    assert!(!report.contains("Subagent turn failed with error"), "{report}");

    // Its link and the team list carry the same reason.
    let link = appv3_db::get_delegation_by_handle(pool, sid, "agent#1").await.unwrap().expect("a link");
    assert_eq!(link.status, "notified", "{link:?}");
    let listed = appv3_agent::tools::team::describe(pool, sid).await;
    assert!(listed.contains("- agent#1 in 'project': failed: mock:lead rejected the request"), "{listed}");
    assert!(listed.contains("(a message retries it)"), "{listed}");
}
