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
