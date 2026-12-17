//! `GET /api/plugins/marketplace`: the plugins list served from "the cloud"
//! (a local fake), each entry marked installed when a plugin of its name is
//! in the plugin folder, its last good copy when the cloud is gone, and
//! nothing with the marketplace off.

use crate::local_app;

use appv3_api::{create_app, AppState, Policy};
use axum::extract::State;
use axum::http::{StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::Router;
use local_app::call;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Clone, Default)]
struct Cloud {
    list: Arc<Mutex<String>>,
}

async fn handle(State(c): State<Cloud>, uri: Uri) -> Response {
    let list = c.list.lock().unwrap().clone();
    match uri.path() {
        "/v1/plugins" if !list.is_empty() => list.into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

fn copy_dir(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for e in std::fs::read_dir(from).unwrap().flatten() {
        let dest = to.join(e.file_name());
        if e.file_type().unwrap().is_dir() {
            copy_dir(&e.path(), &dest);
        } else {
            std::fs::copy(e.path(), dest).unwrap();
        }
    }
}

fn plugin(id: &str) -> Value {
    json!({"id": id, "name": id, "description": "A plugin.", "source": "https://github.com/openagentd/plugins.git", "path": id,
        "rev": "8ed688b10c0ed65d3d6126ceeafd77a5fb65b1a7", "sha256": "a3f1c2d4e5b6978877665544332211ffeeddccbbaa99887766554433221100ff", "installs": 7})
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_marketplace_lists_plugins_and_marks_the_installed_ones() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &["OPENAGENTD_GALLERY", "OPENAGENTD_MARKETPLACE", "OPENAGENTD_PLUGINS_DIRS"]);
    std::env::set_var("OPENAGENTD_SNAPSHOT_MAINTENANCE_ENABLED", "false");
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins/tests/fixtures/review-kit");
    copy_dir(&fixture, &root.path().join("config/plugins/review-kit"));
    let cloud = Cloud::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(any(handle)).with_state(cloud.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    std::env::set_var("OPENAGENTD_MARKETPLACE_URL", format!("{base}/v1"));

    let pool = local_app::migrated_pool().await;
    appv3_api::startup::startup(&pool).await.unwrap();
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());

    // ── nothing published and no cache ───────────────────────────────────
    let (st, v) = call(&app, "GET", "/api/plugins/marketplace", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v, json!({"source": "none", "plugins": []}));

    // ── the list, with the installed plugin marked ───────────────────────
    *cloud.list.lock().unwrap() = json!({"version": 1, "plugins": [plugin("review-kit"), plugin("release-notes"), {"id": "broken"}]}).to_string();
    let (_, v) = call(&app, "GET", "/api/plugins/marketplace?refresh=1", None).await;
    assert_eq!(v["source"], "cloud", "{v}");
    let rows: Vec<(String, bool)> = v["plugins"].as_array().unwrap().iter().map(|p| (p["id"].as_str().unwrap().to_string(), p["installed"].as_bool().unwrap())).collect();
    assert_eq!(rows, [("review-kit".to_string(), true), ("release-notes".to_string(), false)], "a malformed entry is dropped: {v}");
    let notes = &v["plugins"][1];
    assert_eq!(notes["installs"], 7);
    assert!(notes["install_command"].as_str().unwrap().starts_with("agentd plugin add https://github.com/openagentd/plugins.git --path release-notes --rev 8ed688b"), "{notes}");

    // ── install and remove refuse before anything runs ───────────────────
    let install = |id: &str, rev: &str| {
        let (app, path, body) = (app.clone(), format!("/api/plugins/marketplace/{id}/install"), json!({ "rev": rev }));
        async move { call(&app, "POST", &path, Some(body)).await }
    };
    let pin = "8ed688b10c0ed65d3d6126ceeafd77a5fb65b1a7";
    assert_eq!(install("..%2Fx", pin).await.0, StatusCode::BAD_REQUEST, "only a plugin name");
    assert_eq!(install("release-notes", "--yes").await.0, StatusCode::BAD_REQUEST, "only a commit id");
    assert_eq!(install("nope-kit", pin).await.0, StatusCode::NOT_FOUND);
    let (st, v) = install("review-kit", pin).await;
    assert_eq!((st, v["detail"].as_str()), (StatusCode::CONFLICT, Some("review-kit is already installed.")));
    let (st, v) = install("release-notes", &"c".repeat(40)).await;
    assert_eq!(st, StatusCode::CONFLICT, "another commit than the list's: {v}");
    assert!(v["detail"].as_str().unwrap().contains("Check what it adds again"), "{v}");
    assert!(!root.path().join("config/plugins/release-notes").exists());
    assert_eq!(call(&app, "DELETE", "/api/plugins/bundles/nope-kit", None).await.0, StatusCode::NOT_FOUND);
    let (_, list) = call(&app, "GET", "/api/plugins", None).await;
    assert_eq!(list["bundles"][0]["link"], json!(false), "{list}");

    // ── the cloud is gone: the last good list stays ──────────────────────
    cloud.list.lock().unwrap().clear();
    let (_, v) = call(&app, "GET", "/api/plugins/marketplace?refresh=1", None).await;
    assert_eq!((v["source"].as_str(), v["plugins"].as_array().map(Vec::len)), (Some("cache"), Some(2)), "{v}");

    // ── off: nothing, and no call out ────────────────────────────────────
    std::env::set_var("OPENAGENTD_MARKETPLACE", "off");
    let (_, v) = call(&app, "GET", "/api/plugins/marketplace?refresh=1", None).await;
    assert_eq!(v, json!({"source": "none", "plugins": []}));
}
