//! The sidebar folds agent sessions under their lead: `top_level=true`
//! leaves them out of the list, the lead's row carries an `agents` summary,
//! and `parent=<id>` lists them.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use serde_json::{json, Value};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agents_fold_under_their_lead() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = "/r/agents-fold";
    let new = |parent: Option<String>, title: &str| appv3_db::NewSession { workspace: ws.into(), parent_session_id: parent, title: Some(title.into()), ..Default::default() };
    let lead = appv3_db::create_session(&pool, new(None, "Lead")).await.unwrap();
    let first = appv3_db::create_session(&pool, new(Some(lead.id.clone()), "Scout one")).await.unwrap();
    let second = appv3_db::create_session(&pool, new(Some(lead.id.clone()), "Scout two")).await.unwrap();
    let lone = appv3_db::create_session(&pool, new(None, "Lone")).await.unwrap();
    let id = |s: &appv3_db::ChatSession| appv3_db::codec::api_uuid(&s.id);
    let ids = |v: &Value| v["data"].as_array().unwrap().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let lead_row = |v: &Value| v["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(id(&lead))).cloned().unwrap();

    // Top level only: the agents are left out, and paging counts none of them.
    let (_, v) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}&top_level=true&limit=1"), None).await;
    assert_eq!(ids(&v), vec![id(&lone)]);
    assert_eq!(v["remaining"], json!(1), "{v}");
    let (_, v) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}&top_level=true"), None).await;
    assert_eq!(ids(&v), vec![id(&lone), id(&lead)]);
    assert_eq!(lead_row(&v)["agents"], json!({"count": 2, "running": false, "needs_you": false}));
    assert!(v["data"][0].get("agents").is_none(), "a session without agents has no summary: {v}");

    // Without the parameter (an older client) every session is a row.
    let (_, v) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}"), None).await;
    assert_eq!(v["data"].as_array().unwrap().len(), 4);

    // A search still finds an agent.
    let (_, v) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}&top_level=true&q=scout%20two"), None).await;
    assert_eq!(ids(&v), vec![id(&second)]);

    // The lead's agents, oldest first.
    let (st, v) = local_app::call(&app, "GET", &format!("/api/agent/sessions?parent={}", id(&lead)), None).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(ids(&v), vec![id(&first), id(&second)]);
    assert_eq!(v["has_more"], json!(false));
    let (st, _) = local_app::call(&app, "GET", "/api/agent/sessions?parent=not-a-uuid", None).await;
    assert_eq!(st, 422);

    // An agent at work marks the summary running; one asking the user, needs_you.
    appv3_agent::store().init_turn(&id(&first), false);
    let (_, v) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}&top_level=true"), None).await;
    assert_eq!(lead_row(&v)["agents"], json!({"count": 2, "running": true, "needs_you": false}));
    appv3_db::create_pending_question(&pool, &second.id, "t1", &[json!({"question": "Which table?"})]).await.unwrap();
    let (_, v) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}&top_level=true"), None).await;
    assert_eq!(lead_row(&v)["agents"]["needs_you"], json!(true), "{v}");
    appv3_agent::store().mark_done(&id(&first));
}
