//! `GET /api/agent/workspace/files/list` through the router: the listing
//! shape, its ETag / 304 revalidation, and the refusals for a workspace
//! that is missing or not named.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_workspace_listing_answers_and_revalidates() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = root.path().join("listing-ws");
    std::fs::create_dir_all(ws.join("src")).unwrap();
    std::fs::write(ws.join("a.txt"), "a\n").unwrap();
    std::fs::write(ws.join("src/m.rs"), "m\n").unwrap();
    let enc = |p: &str| form_urlencoded::byte_serialize(p.as_bytes()).collect::<String>();
    let uri = format!("/api/agent/workspace/files/list?workspace={}", enc(&ws.display().to_string()));

    let (st, h, text) = local_app::send(&app, "GET", &uri, None, &[]).await;
    assert_eq!(st, 200, "{text}");
    let v: serde_json::Value = serde_json::from_str(&text).unwrap();
    assert_eq!(v["workspace"], appv3_agent::manager::validate_workspace(&ws.display().to_string(), true).unwrap(), "{v}");
    let paths: Vec<&str> = v["files"].as_array().unwrap().iter().map(|f| f["path"].as_str().unwrap()).collect();
    assert_eq!(paths, ["a.txt", "src/m.rs"], "{v}");
    assert_eq!(v["truncated"], false, "{v}");

    // Unchanged: 304 with the same ETag and no body.
    let etag = h["etag"].to_str().unwrap().to_string();
    let (st, _, text) = local_app::send(&app, "GET", &uri, None, &[("if-none-match", etag.as_str())]).await;
    assert_eq!(st, 304, "{text}");
    assert!(text.is_empty());

    // Refusals: no workspace at all, and one that is not there.
    let (st, v) = local_app::call(&app, "GET", "/api/agent/workspace/files/list", None).await;
    assert_eq!((st.as_u16(), v["detail"][0]["type"].clone()), (422, serde_json::json!("missing")), "{v}");
    let (st, v) = local_app::call(&app, "GET", &format!("/api/agent/workspace/files/list?workspace={}", enc(&root.path().join("gone").display().to_string())), None).await;
    assert_eq!(st, 422, "{v}");
}
