//! Two sessions that message each other asking for a reply do not wait on
//! each other forever: a session whose own report the other already waits
//! for sends its message without asking for one, and its report still goes
//! out when its turn ends.

use crate::common;

use appv3_agent::delegation;
use appv3_providers::mock::MockProvider;
use serde_json::json;
use std::sync::Arc;

use common::lead::start_lead;
use common::wait_until_async;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn two_sessions_asking_each_other_do_not_wait_in_a_circle() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let mock = Arc::new(MockProvider::new(vec![]));
    let a = start_lead(root, common::CopyRouter::factory(mock.clone(), mock.clone())).await;
    let pool = &a.pool;
    let b_id = uuid::Uuid::now_v7();
    let b = b_id.to_string();
    appv3_db::create_session(pool, appv3_db::NewSession { id: Some(b_id), workspace: a.ws.clone(), ..Default::default() }).await.unwrap();
    // B's first turn asks A back; every later turn of either just answers.
    let ask = json!({"target": a.sid, "message": "which crate first?"}).to_string();
    mock.turns.lock().unwrap().push_back(MockProvider::tool_call("call_q", "team", &ask));
    mock.turns.lock().unwrap().extend((0..6).map(|_| MockProvider::text("noted")));

    a.team(json!({"target": b, "message": "check every crate"})).await;
    wait_until_async("B to report to A", async || a.link_status("agent#1").await == "answered").await;
    let back = appv3_db::get_delegation(pool, &b, &a.sid).await.unwrap().expect("B messaged A");
    assert_eq!(back.status, "handed_off", "B's message to A, which waits on B, asks for no report");
    assert!(delegation::waiting_on(pool, &a.sid).await.is_empty());
    assert!(delegation::waiting_on(pool, &b).await.is_empty());
}
