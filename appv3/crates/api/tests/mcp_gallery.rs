//! The connector gallery over HTTP: the marketplace list served from "the
//! cloud" (a local fake), no list before one is published, what turning an
//! entry on writes, a new entry published later, a broken list, the cloud
//! going away, a key entry and an address move.
//!
//! Settings and managers are process-global, so everything runs in one test.

use crate::local_app;

use appv3_api::{create_app, AppState, Policy};
use axum::extract::State;
use axum::http::{StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::{Json, Router};
use local_app::call;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};

/// What the fake cloud serves: the list's bytes.
#[derive(Clone, Default)]
struct Cloud {
    list: Arc<Mutex<String>>,
}

async fn handle(State(c): State<Cloud>, uri: Uri, body: String) -> Response {
    match uri.path() {
        // Nothing published (or the cloud gone): the fetch fails.
        "/v1/connectors" if c.list.lock().unwrap().is_empty() => StatusCode::NOT_FOUND.into_response(),
        "/v1/connectors" => c.list.lock().unwrap().clone().into_response(),
        "/mcp" | "/mcp2" => {
            let m: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let Some(id) = m.get("id").cloned() else { return StatusCode::ACCEPTED.into_response() };
            let result = match m["method"].as_str() {
                Some("initialize") => json!({"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "docs", "version": "1"}}),
                _ => json!({"tools": [{"name": "lookup", "description": "Look up", "inputSchema": {"type": "object"}}]}),
            };
            Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

fn publish(c: &Cloud, entries: Value) {
    *c.list.lock().unwrap() = json!({"version": 1, "connectors": entries}).to_string();
}

fn entry<'a>(v: &'a Value, id: &str) -> Option<&'a Value> {
    v["entries"].as_array().unwrap().iter().find(|e| e["id"] == id)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_gallery_comes_from_the_marketplace_list() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &["OPENAGENTD_GALLERY", "OPENAGENTD_MARKETPLACE"]);
    std::env::set_var("OPENAGENTD_SNAPSHOT_MAINTENANCE_ENABLED", "false");
    let cloud = Cloud::default();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(any(handle)).with_state(cloud.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    std::env::set_var("OPENAGENTD_MARKETPLACE_URL", format!("{base}/v1"));

    let pool = local_app::migrated_pool().await;
    let s = appv3_core::settings();
    appv3_api::startup::startup(&pool).await.unwrap();
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());

    // ── nothing published and no cache: an empty gallery ──────────────────
    let (st, v) = call(&app, "GET", "/api/mcp/gallery", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["source"].as_str(), v["entries"].as_array().map(Vec::len)), (Some("none"), Some(0)), "{v}");

    let docs = json!({"id": "docs", "name": "Docs", "category": "docs", "description": "Free docs.", "url": format!("{base}/mcp"), "auth": "none"});
    publish(&cloud, json!([docs]));

    // ── the cloud list, and turning an entry on ──────────────────────────
    let (st, v) = call(&app, "GET", "/api/mcp/gallery?refresh=1", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["source"], "cloud", "{v}");
    assert_eq!(entry(&v, "docs").unwrap()["server"], Value::Null);

    let (st, v) = call(&app, "POST", "/api/mcp/gallery/docs/enable", None).await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    assert_eq!((v["name"].as_str(), v["state"].as_str()), (Some("docs"), Some("ready")), "{v}");
    let saved: Value = serde_json::from_str(&std::fs::read_to_string(s.mcp_config_path()).unwrap()).unwrap();
    assert_eq!(saved["servers"]["docs"]["url"], format!("{base}/mcp"), "an ordinary mcp.json entry: {saved}");
    let (st, v) = call(&app, "POST", "/api/mcp/gallery/docs/enable", None).await;
    assert_eq!(st, StatusCode::OK, "turning it on again keeps the one connector: {v}");
    let (_, v) = call(&app, "GET", "/api/mcp/gallery", None).await;
    assert_eq!(entry(&v, "docs").unwrap()["server"]["state"], "ready", "{v}");

    // ── a connector published later shows up without an update ───────────
    let github_like = json!({"id": "keyed", "name": "Keyed", "description": "Needs a key.", "url": format!("{base}/mcp2"),
        "auth": {"header": "Authorization", "template": "Bearer {key}", "key_url": "https://example.com/tokens"}});
    publish(&cloud, json!([docs, github_like]));
    let (_, v) = call(&app, "GET", "/api/mcp/gallery", None).await;
    assert!(entry(&v, "keyed").is_none(), "a fresh cache is used for 15 minutes: {v}");
    let (_, v) = call(&app, "GET", "/api/mcp/gallery?refresh=1", None).await;
    assert_eq!(v["source"], "cloud");
    assert!(entry(&v, "keyed").is_some(), "opening the gallery fetches it: {v}");

    // ── a key entry stores the key as a secret ───────────────────────────
    let (st, v) = call(&app, "POST", "/api/mcp/gallery/keyed/enable", Some(json!({}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = call(&app, "POST", "/api/mcp/gallery/keyed/enable", Some(json!({"key": "ghp_secret"}))).await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    let raw = std::fs::read_to_string(s.mcp_config_path()).unwrap();
    assert!(!raw.contains("ghp_secret"), "mcp.json keeps a reference, not the key: {raw}");
    assert!(raw.contains("Bearer ${KEYED_MCP_API_KEY}"), "{raw}");

    // ── a broken list is ignored; the last good one stays ────────────────
    *cloud.list.lock().unwrap() = r#"{"version": 1, "connectors": [{"id": "half"#.into();
    let (_, v) = call(&app, "GET", "/api/mcp/gallery?refresh=1", None).await;
    assert_eq!(v["source"], "cache", "{v}");
    assert!(entry(&v, "keyed").is_some(), "{v}");

    // ── the cloud is unreachable: the last good list stays ───────────────
    cloud.list.lock().unwrap().clear();
    let (_, v) = call(&app, "GET", "/api/mcp/gallery?refresh=1", None).await;
    assert_eq!(v["source"], "cache", "{v}");
    assert!(entry(&v, "keyed").is_some(), "{v}");

    // ── the provider moves: the connector on the old address is offered the update
    let moved = json!({"id": "docs", "name": "Docs", "description": "Free docs.", "url": format!("{base}/mcp2"), "previous_urls": [format!("{base}/mcp")], "auth": "none"});
    let notes = json!({"id": "notes", "name": "Notes", "description": "Your notes.", "url": "https://notes.example/mcp", "auth": "oauth"});
    let wiki = json!({"id": "wiki", "name": "Wiki", "description": "A free wiki.", "url": "https://wiki.example/mcp", "auth": "none"});
    publish(&cloud, json!([moved, notes, wiki]));
    let (_, v) = call(&app, "GET", "/api/mcp/gallery?refresh=1", None).await;
    let docs = entry(&v, "docs").unwrap();
    assert_eq!(docs["update_for"], "docs", "{v}");
    let (st, v) = call(&app, "POST", "/api/mcp/gallery/docs/update", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["config"]["url"], format!("{base}/mcp2"), "{v}");

    // ── the agent's `mcp servers`: added servers by default, the gallery on request
    let hub = appv3_mcp::hub::McpHubTool::new(appv3_mcp::mcp_manager());
    let servers = |status: Value| {
        let hub = &hub;
        async move {
            use appv3_tools::Tool;
            let ctx = appv3_tools::ToolContext {
                session_id: None,
                agent_name: "t".into(),
                tool_call_id: "c".into(),
                paths: Arc::new(appv3_tools::WorkspacePaths::new(&std::env::temp_dir(), None)),
                workspace: None,
                output: None,
                metadata: Arc::new(Mutex::new(serde_json::Map::new())),
                messages: None,
            };
            match hub.run(&ctx, json!({"action": "servers", "status": status})).await {
                Ok(appv3_tools::ToolOutput::Text(t)) => Ok(t),
                Ok(other) => Ok(format!("{other:?}")),
                Err(e) => Err(e.to_string()),
            }
        }
    };
    let default = servers(Value::Null).await.unwrap();
    assert!(default.contains("- docs (http, ready)") && default.contains("- keyed (http,"), "{default}");
    assert!(!default.contains("- Notes (notes)"), "the gallery is not listed unasked: {default}");
    assert!(default.trim_end().ends_with("ready-made connectors are not added yet (Settings → Connectors shows them too): list them with status=['available']."), "{default}");
    let available = servers(json!("available")).await.unwrap();
    assert!(available.starts_with("Ready-made connectors the human can turn on") && available.contains("- Notes (notes) — signs in"), "{available}");
    assert!(!available.contains("- docs (http"), "{available}");
    assert_eq!(servers(json!(["disabled"])).await.unwrap().lines().next(), Some("No disabled MCP servers in mcp.json."));
    let both = servers(json!(["active", "available"])).await.unwrap();
    assert!(both.contains("- docs (http, ready)") && both.contains("- Notes (notes)"), "{both}");
    assert!(servers(json!(["all"])).await.unwrap_err().contains("unknown value 'all'"));

    // ── off: an empty gallery, no call out ───────────────────────────────
    std::env::set_var("OPENAGENTD_MARKETPLACE", "off");
    let (_, v) = call(&app, "GET", "/api/mcp/gallery?refresh=1", None).await;
    assert_eq!((v["source"].as_str(), v["entries"].as_array().map(Vec::len)), (Some("none"), Some(0)), "{v}");
}
