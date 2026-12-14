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

/// The active list says what each session does now: the running call, the
/// question it asks, nothing for an idle one (the dashboard's second line).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_active_list_says_what_each_session_does_now() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = "/r/now";
    let new = || appv3_db::NewSession { workspace: ws.into(), ..Default::default() };
    let busy = appv3_db::create_session(&pool, new()).await.unwrap();
    let asking = appv3_db::create_session(&pool, new()).await.unwrap();
    let busy_id = appv3_db::codec::api_uuid(&busy.id);
    let asking_id = appv3_db::codec::api_uuid(&asking.id);
    let store = appv3_agent::store();
    store.init_turn(&busy_id, false);
    store.push_event(&busy_id, &appv3_agent::events::tool_call("a", Some("t1"), "shell", None), false);
    store.push_event(&busy_id, &appv3_agent::events::tool_start("a", Some("t1"), "shell", Some("{\"command\":\"make verify-v3\"}")), false);
    store.push_event(&busy_id, &appv3_agent::events::tool_output_delta("a", Some("t1"), "shell", "test a ... ok\n", 1), false);
    appv3_db::create_pending_question(&pool, &asking.id, "t2", &[json!({"question": "Which dates work for you?"})]).await.unwrap();

    let (_, list) = local_app::call(&app, "GET", &format!("/api/agent/sessions?active=true&workspaces={ws}"), None).await;
    let now_of = |id: &str| list["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(id)).map(|r| r["now"].clone()).unwrap_or(Value::Null);
    assert_eq!(now_of(&busy_id), json!({"kind": "tool", "label": "shell · make verify-v3", "tail": "test a ... ok"}), "{list}");
    assert_eq!(now_of(&asking_id), json!({"kind": "question", "label": "Asks: Which dates work for you?"}), "{list}");

    // An agent with no call running is thinking.
    let lead = appv3_db::create_session(&pool, new()).await.unwrap();
    let agent = appv3_db::create_session(&pool, appv3_db::NewSession { parent_session_id: Some(lead.id.clone()), ..new() }).await.unwrap();
    let agent_id = appv3_db::codec::api_uuid(&agent.id);
    store.init_turn(&agent_id, false);
    let (_, list2) = local_app::call(&app, "GET", &format!("/api/agent/sessions?active=true&workspaces={ws}"), None).await;
    let now2 = |id: &str| list2["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(id)).map(|r| r["now"].clone()).unwrap_or(Value::Null);
    assert_eq!(now2(&agent_id), json!({"kind": "tool", "label": "Thinking"}), "{list2}");
    store.mark_done(&agent_id);

    // A plain page carries no `now`: only the dashboard's list reads it.
    let (_, page) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}"), None).await;
    assert!(page["data"].as_array().unwrap().iter().all(|r| r.get("now").is_none()), "{page}");
    store.mark_done(&busy_id);
}
