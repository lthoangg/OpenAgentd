//! A session's `activity` reads the same on the sidebar list as on its
//! detail (and its events): every reader derives it in `session_activity`.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use serde_json::{json, Value};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lead_reads_the_same_on_the_list_and_its_detail() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = "/r/activity";
    let new = |parent: Option<String>| appv3_db::NewSession { workspace: ws.into(), parent_session_id: parent, ..Default::default() };
    let lead = appv3_db::create_session(&pool, new(None)).await.unwrap();
    let child = appv3_db::create_session(&pool, new(Some(lead.id.clone()))).await.unwrap();
    let lead_id = appv3_db::codec::api_uuid(&lead.id);
    let child_id = appv3_db::codec::api_uuid(&child.id);
    let read = || async {
        let (_, list) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}"), None).await;
        let row = list["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(lead_id)).cloned().unwrap_or(Value::Null);
        let (_, detail) = local_app::call(&app, "GET", &format!("/api/agent/sessions/{lead_id}"), None).await;
        (row["activity"].clone(), detail["activity"].clone())
    };

    // The child runs a turn that has asked the user something: it needs
    // input, so it is not at work for its lead.
    appv3_agent::store().init_turn(&child_id, false);
    let question = appv3_db::create_pending_question(&pool, &child.id, "t1", &[json!({"question": "Which table?"})]).await.unwrap();
    assert_eq!(read().await, (json!("idle"), json!("idle")), "list and detail disagree, or count a child that waits on the user");

    // Answered, the child is at work again, and its lead waits for it.
    appv3_db::resolve_pending_question(&pool, &question.id, "answered", Some(&json!({}))).await.unwrap();
    assert_eq!(read().await, (json!("waiting"), json!("waiting")));

    appv3_agent::store().mark_done(&child_id);
    assert_eq!(read().await, (json!("idle"), json!("idle")));

    // The delegated session is a row of the same list, not nested in its lead's.
    let (_, list) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}"), None).await;
    let rows = list["data"].as_array().unwrap();
    let child_row = rows.iter().find(|r| r["id"] == json!(child_id)).expect("the delegated session is listed");
    assert_eq!(child_row["parent_session_id"], json!(lead_id));
    assert!(rows.iter().all(|r| r.get("subagents").is_none()), "{list}");
}
