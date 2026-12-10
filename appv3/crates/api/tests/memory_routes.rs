//! `/api/agent/memory`: the page list says how much of a pinned page each
//! session is shown. Agent edits have no undo route.

use crate::local_app;

use appv3_api::{create_app, AppState, Policy};
use appv3_memory::edit::{self, Action};
use axum::http::StatusCode;
use local_app::call;
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn memory_pages_report_their_room_and_agent_edits_have_no_undo() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    std::env::set_var("OPENAGENTD_SNAPSHOT_MAINTENANCE_ENABLED", "false");
    let pool = local_app::migrated_pool().await;
    appv3_api::startup::startup(&pool).await.unwrap();
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let mem = appv3_memory::global_memory_root();
    std::fs::create_dir_all(mem.join("projects")).unwrap();
    std::fs::write(mem.join("projects/tv.md"), "---\nworkspaces: [~/Documents/tv-setup]\n---\n# TV\n").unwrap();

    let save = Action::Save { text: "- Use Bun, not npm.".into(), replaces: None };
    let out = edit::apply(&mem, "preferences.md", &save).unwrap();
    assert!(out.starts_with("Saved to preferences.md ("), "{out}");

    let (st, v) = call(&app, "GET", "/api/agent/memory/tree", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let page = |p: &str| v["pages"].as_array().unwrap().iter().find(|x| x["path"] == p).cloned().unwrap();
    let prefs = page("preferences.md");
    assert_eq!((prefs["limit"].clone(), prefs["chars"].as_u64().is_some_and(|n| n > 0)), (json!(1500), true), "{prefs}");
    assert!(prefs["updated_at"].as_str().is_some_and(|t| t.ends_with('Z')), "{prefs}");
    let tv = page("projects/tv.md");
    assert_eq!((tv["limit"].clone(), tv["chars"].clone(), tv["workspaces"].clone()), (json!(null), json!(null), json!(["~/Documents/tv-setup"])), "{tv}");

    let (st, _) = call(&app, "POST", "/api/agent/memory/undo", Some(json!({"tool_call_id": "call-1"}))).await;
    assert!(st == StatusCode::NOT_FOUND || st == StatusCode::METHOD_NOT_ALLOWED, "{st}");
    assert!(std::fs::read_to_string(mem.join("preferences.md")).unwrap().contains("Use Bun"));
}
