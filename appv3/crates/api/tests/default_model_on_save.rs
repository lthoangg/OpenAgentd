//! Connecting the first provider gives the default agent, when it has no
//! model yet, the provider's suggested one, so a saved key alone is enough
//! to chat. A model the user chose is never replaced. The model lives in the
//! default agent's profile (`agents/openagentd.md`), which is where it is
//! changed; `GET /api/agent/settings` reports it.
//!
//! Settings and the plugin registry are process-global, so this file is its
//! own test binary with one test and a fixture plugin written to a temp dir.

use appv3_api::{create_app, AppState, ConnInfo, Policy};
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::time::Duration;
use tower::ServiceExt;

// A key provider that lists two models once a key is stored.
const KEYONLY: &str = r#"
export default { provider: {
  id: "keyonly", label: "Key only", description: "key", kind: "api_key",
  credentials: [{ name: "KEYONLY_KEY", label: "Key", secret: true, required: true }],
  build() { throw new Error("fixture does not build"); },
  isConfigured(c) { return !!c.get("KEYONLY_KEY"); },
  discoverModels(c) { return c.get("KEYONLY_KEY") ? ["model-a", "model-b"] : []; },
} };
"#;

// Fixture values, not real keys.
const FIRST_KEY: &str = concat!("fixture", "-one");
const SECOND_KEY: &str = concat!("fixture", "-two");

struct Client {
    app: Router,
}

impl Client {
    async fn json(&self, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
        let mut req = Request::builder().method(method).uri(uri).header("content-type", "application/json").body(Body::from(body.to_string())).unwrap();
        let local: SocketAddr = "127.0.0.1:8000".parse().unwrap();
        req.extensions_mut().insert(ConnectInfo(ConnInfo { local: Some(local), remote: Some("127.0.0.1:50000".parse().unwrap()) }));
        let resp = self.app.clone().oneshot(req).await.unwrap();
        let (parts, body) = resp.into_parts();
        let bytes = tokio::time::timeout(Duration::from_secs(20), body.collect()).await.expect("response body ended").unwrap().to_bytes();
        (parts.status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
}

fn model_of(path: &std::path::Path) -> Option<String> {
    appv3_agent::profiles::default::settings_of(path).model
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn saving_the_first_key_sets_the_suggested_model_when_none_is_chosen() {
    let root = tempfile::tempdir().unwrap();
    let r = root.path();
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(k, r.join(d));
    }
    std::env::set_var("HOME", r.join("home"));
    std::env::set_var("OPENAGENTD_ENV", "production");
    std::env::set_var("OPENAGENTD_MODEL_REGISTRY_REFRESH", "false");
    std::env::set_var("OPENAGENTD_PLUGINS_DIRS", r.join("plugins"));
    for k in ["OPENAGENTD_DESKTOP_TOKEN", "OPENAGENTD_ACCESS_KEY", "DATABASE_URL", "OPENAGENTD_DATABASE_URL", "OPENAGENTD_AGENTS_DIR", "AGENTS_DIR", "KEYONLY_KEY"] {
        std::env::remove_var(k);
    }
    std::fs::create_dir_all(r.join("plugins")).unwrap();
    crate::plugin_host::plugin_folder(&r.join("plugins"), "keyonly", &["KEYONLY_KEY"], KEYONLY);
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let s = appv3_core::settings();
    std::fs::create_dir_all(s.database_path.parent().unwrap()).unwrap();
    // A fresh install: no openagentd.md, so no model is chosen.
    let profile = appv3_agent::profiles::default::default_file(&s.agents_dir);
    let pool = appv3_db::create_pool(&s.database_path).await.unwrap();
    appv3_db::migrations::run_migrations(&pool).await.unwrap();
    appv3_agent::manager::init(pool.clone(), appv3_agent::loader::default_provider_factory());
    let c = Client { app: create_app(AppState { pool }, Policy::from_env()) };
    appv3_api::plugins::reload().await;
    let ws = r.join("ws").join("proj");
    std::fs::create_dir_all(&ws).unwrap();
    let registry = format!("/api/agent/agents?workspace={}", form_urlencoded::byte_serialize(ws.display().to_string().as_bytes()).collect::<String>());
    let lead_model = |v: &Value| v["agents"][0]["model"].clone();

    // An idle agent session is already serving the registry.
    let (st, v) = c.json("GET", &registry, Value::Null).await;
    assert_eq!((st, lead_model(&v)), (StatusCode::OK, Value::Null), "{v}");

    // ── the first saved key gives waiting agents a model ─────────────────
    let (st, v) = c.json("PUT", "/api/settings/providers/keyonly", json!({"api_key": FIRST_KEY})).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["default_model"], json!("keyonly:model-a"), "{v}");
    assert!(std::fs::read_to_string(&profile).unwrap().contains("Work on the user's code"), "written from the template");
    assert_eq!(model_of(&profile).as_deref(), Some("keyonly:model-a"));
    let (st, v) = c.json("GET", "/api/agent/settings", Value::Null).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"model": "keyonly:model-a", "thinking_level": null})));
    // The idle session picks the change up without waiting for a turn.
    let (_, v) = c.json("GET", &registry, Value::Null).await;
    assert_eq!(lead_model(&v), json!("keyonly:model-a"), "{v}");

    // ── once every agent has a model, a later save changes nothing ───────
    let (st, v) = c.json("PUT", "/api/settings/providers/keyonly", json!({"api_key": SECOND_KEY})).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["default_model"], Value::Null, "{v}");
    assert_eq!(model_of(&profile).as_deref(), Some("keyonly:model-a"));

    // ── the model is changed in the file; there is no settings route ─────
    let text = std::fs::read_to_string(&profile).unwrap().replace("model: keyonly:model-a", "model: keyonly:model-b");
    std::fs::write(&profile, text).unwrap();
    let (_, v) = c.json("GET", &registry, Value::Null).await;
    assert_eq!(lead_model(&v), json!("keyonly:model-b"), "the idle session follows the edited file: {v}");
    let (st, _) = c.json("PUT", "/api/agent/settings", json!({"model": "keyonly:model-a"})).await;
    assert_eq!(st, StatusCode::METHOD_NOT_ALLOWED);
    std::fs::remove_file(&profile).unwrap();
    let (st, v) = c.json("GET", "/api/agent/settings", Value::Null).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"model": null, "thinking_level": null})), "without the file the app waits for a model");

    // ── "Use" for a detected provider: the server picks the model ────────
    let (st, v) = c.json("POST", "/api/settings/default-model", json!({"provider": "keyonly"})).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["provider_model"].clone(), v["set"].clone()), (json!("keyonly:model-a"), json!(true)), "{v}");
    assert_eq!(model_of(&profile).as_deref(), Some("keyonly:model-a"));

    // An explicit model still works, and bad bodies are refused.
    let (st, v) = c.json("POST", "/api/settings/default-model", json!({"provider_model": "keyonly:model-b"})).await;
    assert_eq!((st, v["set"].clone()), (StatusCode::OK, json!(false)), "a model is set already: {v}");
    let (st, v) = c.json("POST", "/api/settings/default-model", json!({})).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", "/api/settings/default-model", json!({"provider_model": "no-colon"})).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", "/api/settings/default-model", json!({"provider": "nope"})).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "{v}");
}
