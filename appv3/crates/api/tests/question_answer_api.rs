//! `POST /api/agent/{sid}/question/{qid}/answer` through the router: the
//! refusals before an answer is stored, and the shape of one that is. The
//! session has no workspace, so an accepted answer cannot resume an agent
//! and ends the turn instead.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use axum::http::StatusCode;
use axum::Router;
use serde_json::{json, Value};

async fn answer(app: &Router, sid: &str, qid: &str, answers: Value) -> (StatusCode, Value) {
    local_app::call(app, "POST", &format!("/api/agent/{sid}/question/{qid}/answer"), Some(json!({"answers": answers}))).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn answering_a_question_answers_gone_or_ok() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    // No workspace on the row: `resume_agent` refuses to start one for a
    // session that never had one, so the answer deterministically ends the
    // turn without reaching the agent manager.
    let s = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: String::new(), ..Default::default() }).await.unwrap();
    let sid = appv3_db::codec::api_uuid(&s.id);

    // No question is open: 409, whatever the id.
    let (st, v) = answer(&app, &sid, &uuid::Uuid::now_v7().to_string(), json!([])).await;
    assert_eq!((st.as_u16(), v["detail"].clone()), (409, json!("Question is not open.")), "{v}");

    // One open: an id that is not its is 404, and a missing `answers` is
    // 422 before anything is stored.
    let q = appv3_db::create_pending_question(&pool, &s.id, "call-1", &[json!({"question": "Which?", "options": []})]).await.unwrap();
    let qid = appv3_db::codec::api_uuid(&q.id);
    let (st, v) = answer(&app, &sid, &uuid::Uuid::now_v7().to_string(), json!([])).await;
    assert_eq!((st.as_u16(), v["detail"].clone()), (404, json!("Question is not open.")), "{v}");
    let (st, v) = local_app::call(&app, "POST", &format!("/api/agent/{sid}/question/{qid}/answer"), Some(json!({}))).await;
    assert_eq!(st, 422, "{v}");

    // The answer lands: 200, not resumed (no live agent), and the card is
    // closed for good.
    let (st, v) = answer(&app, &sid, &qid, json!([["A"]])).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v, json!({"status": "ok", "resumed": false}), "{v}");
    let (st, v) = answer(&app, &sid, &qid, json!([["A"]])).await;
    assert_eq!((st.as_u16(), v["detail"].clone()), (409, json!("Question is not open.")), "{v}");
}
