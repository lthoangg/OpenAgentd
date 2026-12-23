//! The Automations list says, per task, whether one of its runs works or
//! waits on the user now (`runs`), from the run sessions marked as its own.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use serde_json::{json, Value};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_task_says_whether_a_run_works_or_waits() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    appv3_agent::scheduler::init(pool.clone());
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let dir = root.path().join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = appv3_agent::manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let body = json!({"name": "Nightly", "workspace": ws, "schedule_type": "every", "every_seconds": 3600, "prompt": "p", "enabled": false});
    let (st, v) = local_app::call(&app, "POST", "/api/scheduler/tasks", Some(body)).await;
    assert_eq!(st, 201, "{v}");
    let runs = |v: &Value| v["tasks"][0]["runs"].clone();

    let (_, v) = local_app::call(&app, "GET", "/api/scheduler/tasks", None).await;
    assert_eq!(runs(&v), json!({"running": false, "needs_you": false}));

    let run = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: ws.clone(), scheduled_task_name: Some("Nightly".into()), ..Default::default() }).await.unwrap();
    appv3_db::create_pending_question(&pool, &run.id, "t1", &[json!({"question": "Which?"})]).await.unwrap();
    let (_, v) = local_app::call(&app, "GET", "/api/scheduler/tasks", None).await;
    assert_eq!(runs(&v)["needs_you"], json!(true), "{v}");
}

/// A task that runs in a session goes when that session is deleted, and the
/// list says so beforehand (`deleted_with`: the session and those above it).
/// A task with its own sessions, or in another session, stays.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deleting_a_session_deletes_the_tasks_that_run_in_it() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    appv3_agent::manager::init(pool.clone(), appv3_agent::loader::default_provider_factory());
    appv3_agent::scheduler::init(pool.clone());
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let dir = root.path().join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = appv3_agent::manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let session = |parent: Option<String>| {
        let new = appv3_db::NewSession { workspace: ws.clone(), parent_session_id: parent, ..Default::default() };
        let pool = pool.clone();
        async move { appv3_db::codec::api_uuid(&appv3_db::create_session(&pool, new).await.unwrap().id) }
    };
    let lead = session(None).await;
    let agent = session(Some(lead.clone())).await;
    let other = session(None).await;
    for (name, sid) in [("in-lead", json!(lead)), ("in-agent", json!(agent)), ("in-other", json!(other)), ("own", json!("auto")), ("fresh", Value::Null)] {
        let body = json!({"name": name, "workspace": ws, "schedule_type": "every", "every_seconds": 3600, "prompt": "p", "session_id": sid});
        let (st, v) = local_app::call(&app, "POST", "/api/scheduler/tasks", Some(body)).await;
        assert_eq!(st, 201, "{v}");
    }
    let (_, v) = local_app::call(&app, "GET", "/api/scheduler/tasks", None).await;
    let with = |name: &str| v["tasks"].as_array().unwrap().iter().find(|t| t["name"] == name).unwrap()["deleted_with"].clone();
    assert_eq!(with("in-lead"), json!([lead]));
    assert_eq!(with("in-agent"), json!([agent, lead]));
    assert_eq!((with("own"), with("fresh")), (json!([]), json!([])));

    let (st, _) = local_app::call(&app, "DELETE", &format!("/api/agent/sessions/{lead}"), None).await;
    assert_eq!(st, 204);
    let (_, v) = local_app::call(&app, "GET", "/api/scheduler/tasks", None).await;
    let left: Vec<&str> = v["tasks"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(left, ["in-other", "own", "fresh"]);
}
