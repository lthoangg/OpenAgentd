//! End-to-end HTTP tests: the real `create_app` router (full middleware
//! stack) driven with `tower::ServiceExt::oneshot` against a temp DB, temp
//! XDG roots and a local mock OpenAI-compatible provider.
//!
//! Settings and managers are process-global, so everything runs in one test.

use crate::local_app;

use appv3_api::{create_app, AppState, ConnInfo, Policy};
use axum::body::Body;
use axum::extract::{ConnectInfo, State};
use axum::http::{header, HeaderValue, Request, StatusCode};
use axum::routing::post;
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::Arc;
use tower::ServiceExt;

fn setup_env(root: &std::path::Path, mock: SocketAddr) {
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(k, root.join(d));
    }
    std::env::set_var("HOME", root.join("home"));
    local_app::quick_tls_roots();
    std::env::set_var("OPENAGENTD_ENV", "production");
    std::env::set_var("OPENAGENTD_MODEL_REGISTRY_REFRESH", "false");
    std::env::set_var("OPENAGENTD_SNAPSHOT_MAINTENANCE_ENABLED", "false");
    std::env::set_var("LOCALAI_BASE_URL", format!("http://{mock}/v1"));
    for k in ["OPENAGENTD_DESKTOP_TOKEN", "OPENAGENTD_ACCESS_KEY", "DATABASE_URL", "OPENAGENTD_DATABASE_URL"] {
        std::env::remove_var(k);
    }
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
}

/// The mock's hold on its first reply other than a [`HOLD`] one: the turn
/// cannot finish before the test attaches to the session's stream, so the
/// attach always sees a live turn (issue #629).
type Gate = Arc<tokio::sync::Mutex<Option<tokio::sync::oneshot::Receiver<()>>>>;

/// Streaming chat-completions mock: plain text reply, or none at all to a
/// message that says [`HOLD`].
async fn mock_openai(gate: Gate) -> SocketAddr {
    async fn chat(State(gate): State<Gate>, axum::Json(req): axum::Json<Value>) -> axum::response::Response {
        if req.to_string().contains(HOLD) {
            std::future::pending::<()>().await;
        }
        let release = {
            let mut held = gate.lock().await;
            held.take()
        };
        if let Some(release) = release {
            let _ = release.await;
        }
        let chunk = |delta: Value, finish: Value| {
            format!(
                "data: {}\n\n",
                json!({"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "mock-1",
                       "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]})
            )
        };
        let mut body = chunk(json!({"role": "assistant", "content": "Hello "}), Value::Null);
        body += &chunk(json!({"content": "from mock."}), Value::Null);
        body += &chunk(json!({}), json!("stop"));
        body += &format!(
            "data: {}\n\ndata: [DONE]\n\n",
            json!({"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "mock-1", "choices": [],
                   "usage": {"prompt_tokens": 7, "completion_tokens": 3, "total_tokens": 10}})
        );
        axum::response::Response::builder().header("content-type", "text/event-stream").body(Body::from(body)).unwrap()
    }
    let app = Router::new().route("/v1/chat/completions", post(chat));
    let app = app.with_state(gate);
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    addr
}

const HOLD: &str = "never answer this";

struct Client {
    app: Router,
    /// Address the connection arrived on (uvicorn's `scope["server"]`).
    local: SocketAddr,
}

impl Client {
    fn new(app: Router) -> Self {
        Client { app, local: "127.0.0.1:8000".parse().unwrap() }
    }
    async fn send(&self, mut req: Request<Body>) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
        req.extensions_mut().insert(ConnectInfo(ConnInfo { local: Some(self.local), remote: Some("127.0.0.1:50000".parse().unwrap()) }));
        let resp = self.app.clone().oneshot(req).await.unwrap();
        let (parts, body) = resp.into_parts();
        let bytes = body.collect().await.unwrap().to_bytes().to_vec();
        (parts.status, parts.headers, bytes)
    }
    /// Runs `req` and returns once the router has answered, without reading
    /// the body: a streaming response's body ends only when the stream
    /// does, so the caller acts on the answered response first.
    async fn respond(&self, mut req: Request<Body>) -> axum::response::Response<Body> {
        req.extensions_mut().insert(ConnectInfo(ConnInfo { local: Some(self.local), remote: Some("127.0.0.1:50000".parse().unwrap()) }));
        self.app.clone().oneshot(req).await.unwrap()
    }
    async fn json(&self, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let mut b = Request::builder().method(method).uri(uri);
        let body = match body {
            Some(v) => {
                b = b.header("content-type", "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let (s, _, bytes) = self.send(b.body(body).unwrap()).await;
        (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
    async fn form(&self, uri: &str, fields: &[(&str, &str)]) -> (StatusCode, Value) {
        let boundary = "XBOUNDARYX";
        let mut body = String::new();
        for (k, v) in fields {
            body += &format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n");
        }
        body += &format!("--{boundary}--\r\n");
        let req = Request::post(uri).header("content-type", format!("multipart/form-data; boundary={boundary}")).body(Body::from(body)).unwrap();
        let (s, _, bytes) = self.send(req).await;
        (s, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
    }
}

fn sse_events(raw: &[u8]) -> Vec<(String, Value)> {
    let text = String::from_utf8_lossy(raw);
    let mut out = vec![];
    for block in text.replace("\r\n", "\n").split("\n\n") {
        let mut ev = "message".to_string();
        let mut data = String::new();
        for line in block.lines() {
            if let Some(e) = line.strip_prefix("event:") {
                ev = e.trim().to_string();
            } else if let Some(d) = line.strip_prefix("data:") {
                data += d.trim_start();
            }
        }
        if !data.is_empty() {
            out.push((ev, serde_json::from_str(&data).unwrap_or(Value::String(data))));
        }
    }
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn http_api_end_to_end() {
    let root = tempfile::tempdir().unwrap();
    // The mock holds its first answer until the test attaches to the
    // session's stream below, so the turn cannot finish before the attach.
    let (release, held) = tokio::sync::oneshot::channel();
    let mock = mock_openai(Arc::new(tokio::sync::Mutex::new(Some(held)))).await;
    setup_env(root.path(), mock);
    let s = appv3_core::settings();
    std::fs::create_dir_all(s.database_path.parent().unwrap()).unwrap();
    let pool = appv3_db::create_pool(&s.database_path).await.unwrap();
    appv3_api::startup::startup(&pool).await.unwrap();
    let c = Client::new(create_app(AppState { pool: pool.clone() }, Policy::from_env()));

    // ── health + security headers ────────────────────────────────────────
    let (st, h, body) = c.send(Request::get("/api/health/live").body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");
    assert!(h.get("content-security-policy").unwrap().to_str().unwrap().contains("frame-src 'self' http://127.0.0.1:*"));
    assert!(h.get("access-control-allow-origin").is_none(), "no CORS headers without Origin");
    let (st, _) = c.json("GET", "/api/health/ready", None).await;
    assert_eq!(st, StatusCode::OK);
    let live: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert!(live["capabilities"].as_array().unwrap().iter().any(|c| c == "api.plugins"), "{live}");
    let (st, plugins) = c.json("GET", "/api/plugins", None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(plugins["bundles"].is_array() && plugins.get("plugins").is_none(), "{plugins}");

    // ── first-run workspace: the built-in agent waits for a model ─────────
    let (st, v) = c.json("GET", "/api/agent/settings", None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"model": null, "thinking_level": null})));
    assert!(!appv3_core::settings().agents_dir.join("openagentd.md").exists(), "the default agent's profile is written when a model is first chosen");
    let (st, _) = c.json("GET", "/api/agents", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "the agent file API is gone");

    // ── validation envelopes (pydantic shape) ────────────────────────────
    let (st, _) = c.json("GET", "/api/settings/denied-paths", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "the path denylist is gone");
    let (st, v) = c.json("POST", "/api/mcp/servers", Some(json!({"name": "1bad", "server": {"transport": "stdio", "command": "x"}}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("GET", "/api/nope", None).await;
    assert_eq!((st, v), (StatusCode::NOT_FOUND, json!({"detail": "Not Found"})));

    // ── skills CRUD ──────────────────────────────────────────────────────
    let (st, v) = c.json("POST", "/api/skills", Some(json!({"name": "my-skill", "content": "---\nname: my-skill\ndescription: d\n---\nbody\n"}))).await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    let (st, _) = c.json("GET", "/api/skills/my-skill", None).await;
    assert_eq!(st, StatusCode::OK);
    // A hand-written file with an unquoted `: ` lists as valid, with its
    // description and a lint note, since the agent reads it…
    let unquoted = "---\nname: my-skill\ndescription: Ship it safely: checks, push\n---\nbody\n";
    std::fs::write(v["path"].as_str().unwrap(), unquoted).unwrap();
    let (_, list) = c.json("GET", "/api/skills", None).await;
    let row = list["skills"].as_array().unwrap().iter().find(|s| s["name"] == "my-skill").cloned().unwrap();
    assert_eq!((&row["valid"], &row["description"], &row["error"]), (&json!(true), &json!("Ship it safely: checks, push"), &Value::Null), "{row}");
    assert!(row["warning"].as_str().is_some_and(|w| w.contains("quote")), "{row}");
    let (_, detail) = c.json("GET", "/api/skills/my-skill", None).await;
    assert!(detail["warning"].as_str().is_some(), "{detail}");
    assert_eq!((&detail["model_invocable"], &detail["user_invocable"]), (&json!(true), &json!(true)), "{detail}");
    // Both flags under `metadata` turn the skill off; it stays listed.
    let off = "---\nname: my-skill\ndescription: d\nmetadata:\n  disable-model-invocation: \"true\"\n  user-invocable: \"false\"\n---\nbody\n";
    std::fs::write(v["path"].as_str().unwrap(), off).unwrap();
    let (_, list) = c.json("GET", "/api/skills", None).await;
    let row = list["skills"].as_array().unwrap().iter().find(|s| s["name"] == "my-skill").cloned().unwrap();
    assert_eq!((&row["model_invocable"], &row["user_invocable"]), (&json!(false), &json!(false)), "{row}");
    let (_, detail) = c.json("GET", "/api/skills/my-skill", None).await;
    assert_eq!((&detail["model_invocable"], &detail["user_invocable"]), (&json!(false), &json!(false)), "{detail}");
    // …but saving one still requires standard YAML.
    let (st, v) = c.json("PUT", "/api/skills/my-skill", Some(json!({"name": "my-skill", "content": unquoted}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, _) = c.json("DELETE", "/api/skills/my-skill", None).await;
    assert_eq!(st, StatusCode::OK);

    // ── chat turn through the mock provider ──────────────────────────────
    let (st, _) = c.json("POST", "/api/settings/default-model", Some(json!({"provider_model": "local:mock-1"}))).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = c.json("PUT", "/api/settings/title-generation", Some(json!({"enabled": false, "model": "local:mock-1", "wait_timeout_seconds": 0}))).await;
    assert_eq!(st, StatusCode::OK);

    // ── retitle after compaction ───────────────────────────────
    let titles = "/api/settings/title-generation";
    let (_, v) = c.json("GET", titles, None).await;
    assert_eq!(v["update_after_compaction"], json!(false));
    let (st, v) = c.json("PUT", titles, Some(json!({"enabled": false, "model": "local:mock-1", "wait_timeout_seconds": 0, "update_after_compaction": true}))).await;
    assert_eq!((st, v["update_after_compaction"].clone()), (StatusCode::OK, json!(true)));
    // An older client omits the key and keeps the stored value.
    let (_, v) = c.json("PUT", titles, Some(json!({"enabled": false, "model": "local:mock-1", "wait_timeout_seconds": 0}))).await;
    assert_eq!(v["update_after_compaction"], json!(true));
    let (st, v) = c.json("PUT", titles, Some(json!({"enabled": false, "model": "local:mock-1", "wait_timeout_seconds": 0, "update_after_compaction": false}))).await;
    assert_eq!((st, v["update_after_compaction"].clone()), (StatusCode::OK, json!(false)));
    // Nothing waits for a title any more: an older client's wait is accepted
    // and ignored, and the settings no longer name it.
    let (st, v) = c.json("PUT", titles, Some(json!({"enabled": false, "model": "local:mock-1", "wait_timeout_seconds": 7}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v.get("wait_timeout_seconds").is_none(), "{v}");
    let (st, v) = c.json("PUT", titles, Some(json!({"enabled": false, "model": "local:mock-1"}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (_, v) = c.json("GET", titles, None).await;
    assert!(v.get("wait_timeout_seconds").is_none(), "{v}");

    // ── messages between workspaces have no switch ───────────────────────
    let (st, _) = c.json("GET", "/api/settings/workspace-messages", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // ── telemetry retention ────────────────────────────────────
    let tel = "/api/settings/telemetry";
    let (st, v) = c.json("GET", tel, None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"retention_days": 90, "default_retention_days": 90, "max_retention_days": 3650})));
    for bad in [json!({"retention_days": -1}), json!({"retention_days": 3651}), json!({"retention_days": "week"}), json!({"nope": 1})] {
        let (st, v) = c.json("PUT", tel, Some(bad.clone())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
    let (st, v) = c.json("PUT", tel, Some(json!({"retention_days": 14}))).await;
    assert_eq!((st, v["retention_days"].clone()), (StatusCode::OK, json!(14)));
    let (_, v) = c.json("GET", tel, None).await;
    assert_eq!(v["retention_days"], json!(14));
    // Omitting the key changes nothing; null restores the default.
    let (_, v) = c.json("PUT", tel, Some(json!({}))).await;
    assert_eq!(v["retention_days"], json!(14));
    // 0 keeps telemetry forever.
    let (st, v) = c.json("PUT", tel, Some(json!({"retention_days": 0}))).await;
    assert_eq!((st, v["retention_days"].clone()), (StatusCode::OK, json!(0)));
    let (_, v) = c.json("PUT", tel, Some(json!({"retention_days": null}))).await;
    assert_eq!(v["retention_days"], json!(90));

    // ── usage count ──────────────────────────────────────────────────────
    let uc = "/api/settings/usage-count";
    let (st, v) = c.json("GET", uc, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["enabled"], json!(true), "{v}");
    assert!(v.get("notice_seen").is_none(), "{v}");
    assert_eq!(v["counting_build"], json!(false), "a test build never counts: {v}");
    assert_eq!(v["sends"], json!(["install_id", "version", "os", "arch", "kind"]));
    for bad in [json!({"enabled": "maybe"}), json!({"nope": true})] {
        let (st, v) = c.json("PUT", uc, Some(bad.clone())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
    // Turning it off is saved in settings.yaml.
    let (st, v) = c.json("PUT", uc, Some(json!({"enabled": false}))).await;
    assert_eq!((st, v["enabled"].clone()), (StatusCode::OK, json!(false)));
    let yaml = std::fs::read_to_string(appv3_core::settings().runtime_settings_path()).unwrap();
    assert!(yaml.contains("usage_count: false"), "{yaml}");
    let (_, v) = c.json("PUT", uc, Some(json!({"enabled": true}))).await;
    assert_eq!(v["enabled"], json!(true));
    let yaml = std::fs::read_to_string(appv3_core::settings().runtime_settings_path()).unwrap();
    assert!(!yaml.contains("usage_count"), "on is the default, so nothing is written: {yaml}");

    // ── language servers (Settings → Tools → Code checks) ────────────────
    let lsp = "/api/settings/lsp";
    let (st, v) = c.json("GET", lsp, None).await;
    assert_eq!((st, v["enabled"].clone()), (StatusCode::OK, json!(true)), "on when unset: {v}");
    let ids: Vec<&str> = v["languages"].as_array().expect("languages").iter().filter_map(|l| l["id"].as_str()).collect();
    assert_eq!(ids, ["python", "typescript", "go", "c"], "{v}");
    assert!(v["languages"][0]["servers"].as_array().is_some_and(|s| !s.is_empty()), "{v}");
    for bad in [json!({}), json!({"enabled": "maybe"}), json!({"enabled": true, "nope": 1})] {
        let (st, v) = c.json("PUT", lsp, Some(bad.clone())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
    assert!(appv3_tools::lsp::enabled(), "a refused body saves nothing");
    let (st, v) = c.json("PUT", lsp, Some(json!({"enabled": false}))).await;
    assert_eq!((st, v["enabled"].clone()), (StatusCode::OK, json!(false)), "{v}");
    assert!(v["typescript"].is_object(), "the status comes back with it: {v}");
    let yaml = std::fs::read_to_string(appv3_core::settings().runtime_settings_path()).unwrap();
    assert!(yaml.contains("lsp_enabled: false"), "{yaml}");
    // Off: diagnostics are skipped before any server could start.
    let ws = tempfile::tempdir().unwrap();
    let file = ws.path().join("broken.py");
    std::fs::write(&file, "def f(:\n").unwrap();
    assert!(appv3_tools::lsp::lsp_manager().get_diagnostics(&file, ws.path()).await.is_empty());
    let (_, v) = c.json("GET", lsp, None).await;
    assert_eq!(v["enabled"], json!(false));
    let (_, v) = c.json("PUT", lsp, Some(json!({"enabled": true}))).await;
    assert_eq!(v["enabled"], json!(true));
    let yaml = std::fs::read_to_string(appv3_core::settings().runtime_settings_path()).unwrap();
    assert!(!yaml.contains("lsp_enabled"), "on is the default, so nothing is written: {yaml}");

    // ── idle compaction ────────────────────────────────────────
    let summ = "/api/settings/summarization";
    let (st, v) = c.json("GET", summ, None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"prompt_token_threshold": null, "idle_compaction": true, "idle_compaction_percent": null})));
    let (st, v) = c.json("PUT", summ, Some(json!({"prompt_token_threshold": null, "idle_compaction": true, "idle_compaction_percent": 60}))).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"prompt_token_threshold": null, "idle_compaction": true, "idle_compaction_percent": 60})));
    // A body without the idle keys (an older client) keeps them.
    let (st, v) = c.json("PUT", summ, Some(json!({"prompt_token_threshold": 5000}))).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"prompt_token_threshold": 5000, "idle_compaction": true, "idle_compaction_percent": 60})));
    for bad in [0, 101] {
        let (st, v) = c.json("PUT", summ, Some(json!({"idle_compaction_percent": bad}))).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    }
    let (_, v) = c.json("GET", summ, None).await;
    assert_eq!(v["idle_compaction_percent"], 60, "a rejected PUT changed the percent");
    let (st, v) = c.json("PUT", summ, Some(json!({"prompt_token_threshold": null, "idle_compaction": false, "idle_compaction_percent": null}))).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"prompt_token_threshold": null, "idle_compaction": false, "idle_compaction_percent": null})));

    let ws = root.path().join("proj");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("a.txt"), "x").unwrap();
    for args in [&["init", "-q"][..], &["add", "."], &["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-qm", "init"]] {
        assert!(std::process::Command::new("git").arg("-C").arg(&ws).args(args).status().unwrap().success(), "git {args:?}");
    }
    let wss = ws.display().to_string();
    let (st, v) = c.form("/api/agent/chat", &[("message", "  ")]).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.form("/api/agent/chat", &[("message", "hi"), ("workspace", &wss)]).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    assert_eq!(v["status"], "accepted");
    let sid = v["session_id"].as_str().unwrap().to_string();
    let (_, v) = c.json("GET", &format!("/api/agent/sessions/{sid}"), None).await;
    assert!(v.get("interaction_mode").is_none() && v.get("pending_interaction_mode").is_none(), "{v}");

    // ── session plan ───────────────────────────────────────────
    let plan_uri = format!("/api/agent/sessions/{sid}/plan");
    let (st, v) = c.json("GET", &plan_uri, None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"plan": null})));
    let plan_dir = root.path().join("data").join("sessions").join(&sid);
    std::fs::create_dir_all(&plan_dir).unwrap();
    std::fs::write(plan_dir.join("plan.md"), "## Summary\nShip it.\n").unwrap();
    let (st, v) = c.json("GET", &plan_uri, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["plan"]["content"], "## Summary\nShip it.");
    assert!(v["plan"]["updated_at"].is_string(), "{v}");
    // A data-dir plan from before v3.1.0 reads as revision 1, outside the workspace.
    assert_eq!((v["plan"]["revision"].clone(), v["plan"]["workspace_path"].clone()), (json!(1), Value::Null), "{v}");
    // The plan is read here, never edited or cleared.
    for method in ["PUT", "DELETE"] {
        let (st, _) = c.json(method, &plan_uri, Some(json!({"content": "x", "base_revision": 1}))).await;
        assert_eq!(st, StatusCode::METHOD_NOT_ALLOWED, "{method}");
    }
    for f in ["plan.md", "plan.state.json"] {
        let _ = std::fs::remove_file(plan_dir.join(f));
    }
    assert_eq!(c.json("GET", &plan_uri, None).await, (StatusCode::OK, json!({"plan": null})));
    // A malformed session id is refused like on every other session route.
    let (st, _) = c.json("GET", "/api/agent/sessions/not-a-uuid/plan", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);

    let req = Request::get(format!("/api/agent/{sid}/stream")).body(Body::empty()).unwrap();
    // The router answers once the session's stream is attached; only then
    // may the mock answer, so the turn is still live at the attach.
    let resp = tokio::time::timeout(std::time::Duration::from_secs(20), c.respond(req)).await.expect("the stream attaches");
    release.send(()).ok();
    let (parts, body) = resp.into_parts();
    let (st, h) = (parts.status, parts.headers);
    let raw = tokio::time::timeout(std::time::Duration::from_secs(20), body.collect()).await.expect("stream ends").unwrap().to_bytes().to_vec();
    assert_eq!(st, StatusCode::OK);
    assert!(h.get("content-type").unwrap().to_str().unwrap().starts_with("text/event-stream"));
    let events = sse_events(&raw);
    let names: Vec<&str> = events.iter().map(|(e, _)| e.as_str()).collect();
    assert_eq!(names.last(), Some(&"done"), "{names:?}");
    let text: String = events.iter().filter(|(e, _)| e == "message").filter_map(|(_, d)| d["text"].as_str()).collect();
    assert_eq!(text, "Hello from mock.", "{events:?}");

    // ── session streams multiplexed onto the global stream ──────────────
    let c_ref = &c;
    let put = |client: &str, body: Value| {
        let uri = format!("/api/events/subscriptions/{client}");
        async move { c_ref.json("PUT", &uri, Some(body)).await }
    };
    assert_eq!(put("e2e-gone", json!({"subs": []})).await.0, StatusCode::NOT_FOUND);
    let (mux, _guard) = appv3_api::mux::register("e2e-client");
    assert_eq!(put("e2e-client", json!({"subs": [{"id": "a b", "session_id": sid}]})).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(put("e2e-client", json!({"subs": [{"id": "s", "session_id": sid}, {"id": "s", "session_id": sid}]})).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(put("e2e-client", json!({})).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    let (st, v) = put("e2e-client", json!({"subs": [{"id": "s", "session_id": sid}]})).await;
    // The session's turn is over, so the subscription attaches and ends at
    // once, on its own task: `active` may already read 0, and the client is
    // told it ended.
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["active"] == json!(0) || v["active"] == json!(1), "{v}");
    let end = tokio::time::timeout(std::time::Duration::from_secs(5), mux.recv()).await.expect("the ended subscription says so").expect("the client stays open");
    assert_eq!((end.event.as_str(), serde_json::from_str::<Value>(&end.data).unwrap()["sub_id"].clone()), ("session_stream_end", json!("s")));
    let (st, v) = put("e2e-client", json!({"subs": []})).await;
    assert_eq!((st, v["active"].clone()), (StatusCode::OK, json!(0)), "{v}");
    let (st, _) = c.json("GET", "/api/events/stream?client_id=a%20b", None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let mut history = Value::Null;
    for _ in 0..50 {
        let (st, v) = c.json("GET", &format!("/api/agent/{sid}/history"), None).await;
        assert_eq!(st, StatusCode::OK);
        if v["lead"]["messages"].as_array().map(|m| m.len() >= 2).unwrap_or(false) {
            history = v;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let msgs = history["lead"]["messages"].as_array().expect("history persisted");
    assert_eq!(msgs[0]["role"], "user");
    assert_eq!(msgs[0]["content"], "hi");
    // The git snapshot stays on the server; the undo below proves it was recorded.
    assert!(msgs[0]["extra"].get("snapshot").is_none(), "{}", msgs[0]);
    assert_eq!(msgs[1]["role"], "assistant");
    assert_eq!(msgs[1]["content"], "Hello from mock.");
    assert_eq!(msgs[1]["extra"]["usage"], json!({"input": 7, "output": 3}));

    // The reply is saved before the turn lets the session go; undo needs it idle.
    wait_idle(&sid).await;
    std::fs::write(ws.join("b.txt"), "later").unwrap();
    // continue starts a turn on the history as it is: no new prompt
    let (st, v) = c.json("POST", "/api/agent/commands", Some(json!({"command": "continue", "session_id": sid}))).await;
    assert_eq!((st, v["command"].clone()), (StatusCode::ACCEPTED, json!("continue")), "{v}");
    wait_idle(&sid).await;
    let (_, h) = c.json("GET", &format!("/api/agent/{sid}/history"), None).await;
    let prompts = h["lead"]["messages"].as_array().unwrap().iter().filter(|m| m["role"] == "user" && m["extra"]["hidden_from_user"] != true).count();
    assert_eq!(prompts, 1, "{}", h["lead"]["messages"]);
    // undo with keep_files moves only the conversation; redo-all leaves files too
    let (st, v) = c.json("POST", "/api/agent/commands", Some(json!({"command": "redo", "session_id": sid, "keep_files": true}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", "/api/agent/commands", Some(json!({"command": "undo", "session_id": sid, "keep_files": "yes"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", "/api/agent/commands", Some(json!({"command": "undo", "session_id": sid, "keep_files": true}))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    assert_eq!(v["changed_paths"], json!({"added": [], "modified": [], "removed": []}));
    assert_eq!(v["keep_files"], json!(true));
    assert!(ws.join("b.txt").exists());
    let (_, h) = c.json("GET", &format!("/api/agent/{sid}/history"), None).await;
    assert_eq!(h["lead"]["revert"]["keep_files"], json!(true), "{}", h["lead"]["revert"]);
    let (st, v) = c.json("POST", "/api/agent/commands", Some(json!({"command": "redo-all", "session_id": sid}))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    assert!(ws.join("b.txt").exists());

    // undo restores the workspace snapshot and reports changed paths
    std::fs::write(ws.join("a.txt"), "changed").unwrap();
    let (st, v) = c.json("POST", "/api/agent/commands", Some(json!({"command": "undo", "session_id": sid}))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    assert_eq!(v["changed_paths"]["removed"], json!(["b.txt"]));
    assert_eq!(v["kept_folders"], json!([]));
    assert!(!ws.join("b.txt").exists());
    // The Changes tab is empty again, with no `git status` in between.
    assert_eq!(std::fs::read_to_string(ws.join("a.txt")).unwrap(), "x");
    let (st, v) = c.json("GET", &format!("/api/agent/workspace/git-diff/files?workspace={wss}"), None).await;
    assert_eq!((st, v["files"].clone()), (StatusCode::OK, json!([])), "{v}");
    let (st, v) = c.json("POST", "/api/agent/commands", Some(json!({"command": "redo-all", "session_id": sid}))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    assert!(ws.join("b.txt").exists());

    let (st, v) = c.json("GET", "/api/agent/sessions?limit=5", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["data"][0]["id"].as_str().or(v["sessions"][0]["id"].as_str()), Some(sid.as_str()), "{v}");

    // `active=true` lists only sessions running or waiting on the user
    let (st, v) = c.json("GET", "/api/agent/sessions?active=true", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v, json!({"data": [], "next_cursor": null, "has_more": false}));
    let asked = appv3_db::create_pending_question(&pool, &sid, "call-active", &[json!({"question": "Which?", "options": []})]).await.unwrap();
    // Both ways a client reloads an open question carry the event's deadline.
    let deadline = appv3_agent::question_expiry::expires_at(&asked).expect("a plain question expires");
    let (_, v) = c.json("GET", &format!("/api/agent/{sid}/question"), None).await;
    assert_eq!(v["question"]["expires_at"], json!(deadline), "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/{sid}/history"), None).await;
    assert_eq!(v["pending_question"]["expires_at"], json!(deadline), "{v}");
    let (st, v) = c.json("GET", "/api/agent/sessions?active=true&limit=1", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["data"].as_array().map(Vec::len), Some(1), "{v}");
    assert_eq!(v["data"][0]["id"], json!(sid));
    assert_eq!(v["data"][0]["needs_input"], json!(true));
    assert_eq!(v["has_more"], json!(false));

    // `q` matches titles case-insensitively; LIKE wildcards are literal
    let (st, v) = c.json("GET", "/api/agent/sessions?q=HI", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["data"][0]["id"], json!(sid), "{v}");
    for miss in ["zzz", "%25", "h_"] {
        let (_, v) = c.json("GET", &format!("/api/agent/sessions?q={miss}"), None).await;
        assert_eq!(v["data"], json!([]), "q={miss}: {v}");
    }

    // `workspaces` (repeatable) keeps sessions in any listed
    // path: one sidebar list across a repository and its worktrees.
    let tree = "/elsewhere/tree-a";
    let other = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: tree.into(), ..Default::default() }).await.unwrap();
    let other_id = appv3_db::codec::api_uuid(&other.id);
    // The stored path is canonical (`/private/var/…` on macOS), not `wss`.
    let (_, detail) = c.json("GET", &format!("/api/agent/sessions/{sid}"), None).await;
    let sid_ws = detail["workspace"].as_str().expect("session workspace").to_string();
    let enc = |p: &str| form_urlencoded::byte_serialize(p.as_bytes()).collect::<String>();
    let ids = |v: &Value| v["data"].as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap().to_string()).collect::<Vec<_>>();
    let (st, v) = c.json("GET", &format!("/api/agent/sessions?workspaces={}&workspaces={}", enc(&sid_ws), enc(tree)), None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(ids(&v), vec![other_id.clone(), sid.clone()], "newest first across both paths: {v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?workspaces={}", enc(tree)), None).await;
    assert_eq!(ids(&v), vec![other_id.clone()], "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?workspaces={}&limit=1", enc(&sid_ws)), None).await;
    assert_eq!((ids(&v), v["has_more"].clone()), (vec![sid.clone()], json!(false)), "{v}");
    let (_, v) = c.json("GET", "/api/agent/sessions?workspaces=%2Fnowhere", None).await;
    assert_eq!(v["data"], json!([]), "{v}");
    // `remaining` counts what is past a page with more to show.
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?workspaces={}&workspaces={}&limit=1", enc(&sid_ws), enc(tree)), None).await;
    assert_eq!((v["has_more"].clone(), v["remaining"].clone()), (json!(true), json!(1)), "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?workspaces={}&limit=1", enc(tree)), None).await;
    assert!(v.get("remaining").is_none(), "a last page has no count: {v}");
    // ...and narrows the active list the same way.
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?active=true&workspaces={}&workspaces={}", enc(tree), enc(&sid_ws)), None).await;
    assert_eq!(ids(&v), vec![sid.clone()], "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?active=true&workspaces={}", enc(tree)), None).await;
    assert_eq!(v["data"], json!([]), "{v}");

    // A first chat with no session id registers its folder as a sidebar
    // workspace (the web's lazy new-session draft).
    let (st, v) = c.json("GET", "/api/agent/workspace/tree", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["repositories"].as_array().unwrap().iter().any(|r| r["path"] == json!(sid_ws)), "{v}");
    // Each repository says when its sessions were last active.
    let repo = v["repositories"].as_array().unwrap().iter().find(|r| r["path"] == json!(sid_ws)).unwrap();
    assert!(repo["last_activity_at"].as_str().is_some_and(|at| at.ends_with('Z')), "{v}");

    // Workspace groups: tags on repositories, a worktree
    // tagging its repository, Chat refused, and the tree carrying them.
    let (st, g) = c.json("POST", "/api/agent/workspace/groups", Some(json!({"name": " acme ", "brief": "web = frontend", "color": "#F59E3B"}))).await;
    assert_eq!(st, StatusCode::OK, "{g}");
    assert_eq!((g["name"].clone(), g["brief"].clone(), g["color"].clone(), g["members"].clone()), (json!("acme"), json!("web = frontend"), json!("#f59e3b"), json!([])));
    let gid = g["id"].as_str().unwrap().to_string();
    let (st, v) = c.json("POST", "/api/agent/workspace/groups", Some(json!({"name": "ACME"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(v["detail"].as_str().unwrap().contains("already exists"), "{v}");
    let (st, v) = c.json("POST", "/api/agent/workspace/groups", Some(json!({"name": "teal", "color": "teal"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(v["detail"].as_str().unwrap().contains("green, orange, purple, pink or blue, or a hex colour"), "{v}");
    let (st, v) = c.json("POST", "/api/agent/workspace/groups", Some(json!({"name": "named", "color": "Green"}))).await;
    assert_eq!((st, v["color"].clone()), (StatusCode::OK, json!("green")), "{v}");
    let (st, _) = c.json("DELETE", &format!("/api/agent/workspace/groups/{}", v["id"].as_str().unwrap()), None).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = c.json("POST", "/api/agent/workspace/groups", Some(json!({"brief": "x"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let wt_dir = tempfile::tempdir().unwrap();
    let wt = appv3_db::resolve_path(&wt_dir.path().display().to_string());
    appv3_db::upsert_coding_workspace(&pool, &wt, "worktree", Some(&sid_ws), None, true, false).await.unwrap();
    let (st, v) = c.json("PUT", "/api/agent/workspace/groups/members", Some(json!({"workspace": wt, "group_ids": [gid]}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v, json!({"workspace": sid_ws, "group_ids": [gid]}), "a worktree tags its repository");
    let (st, v) = c.json("PUT", "/api/agent/workspace/groups/members", Some(json!({"workspace": sid_ws, "group_ids": ["not-a-uuid"]}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("PUT", "/api/agent/workspace/groups/members", Some(json!({"workspace": sid_ws, "group_ids": [uuid::Uuid::now_v7().to_string()]}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    // Chat is `~`, which this test has not created yet.
    std::fs::create_dir_all(appv3_core::settings::settings().chat_workspace_root()).unwrap();
    let chat_ws = appv3_core::settings::settings().chat_workspace_root().display().to_string();
    let (st, v) = c.json("PUT", "/api/agent/workspace/groups/members", Some(json!({"workspace": chat_ws, "group_ids": []}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (_, v) = c.json("GET", "/api/agent/workspace/groups", None).await;
    assert_eq!(v["groups"][0]["members"], json!([sid_ws]), "{v}");
    let (_, v) = c.json("GET", "/api/agent/workspace/tree", None).await;
    let repo = v["repositories"].as_array().unwrap().iter().find(|r| r["path"] == json!(sid_ws)).unwrap().clone();
    assert_eq!(repo["group_ids"], json!([gid]), "{v}");
    assert_eq!(v["groups"], json!([{"id": gid, "name": "acme", "brief": "web = frontend", "color": "#f59e3b"}]), "{v}");
    let (st, v) = c.json("PATCH", &format!("/api/agent/workspace/groups/{gid}"), Some(json!({"name": "Acme", "brief": null, "color": null}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["name"].clone(), v["brief"].clone(), v["color"].clone()), (json!("Acme"), Value::Null, Value::Null));
    let (st, v) = c.json("PATCH", &format!("/api/agent/workspace/groups/{gid}"), Some(json!({"color": 3}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, _) = c.json("PATCH", &format!("/api/agent/workspace/groups/{}", uuid::Uuid::now_v7()), Some(json!({"name": "x"}))).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, v) = c.json("DELETE", &format!("/api/agent/workspace/groups/{gid}"), None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"deleted": true})));
    let (st, _) = c.json("DELETE", &format!("/api/agent/workspace/groups/{gid}"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (_, v) = c.json("GET", "/api/agent/workspace/tree", None).await;
    let repo = v["repositories"].as_array().unwrap().iter().find(|r| r["path"] == json!(sid_ws)).unwrap().clone();
    assert_eq!((repo["group_ids"].clone(), v["groups"].clone()), (json!([]), json!([])), "{v}");
    appv3_db::mark_coding_workspace_deleted(&pool, &wt).await.unwrap();

    // Relocate: a repository whose folder is gone takes a new
    // folder, with its sessions; a dry run only counts.
    let gone_dir = tempfile::tempdir().unwrap();
    let gone = appv3_db::resolve_path(&gone_dir.path().join("agentd").display().to_string());
    std::fs::create_dir_all(&gone).unwrap();
    let gone = appv3_db::resolve_path(&gone);
    appv3_db::upsert_coding_workspace(&pool, &gone, "repo", None, None, false, false).await.unwrap();
    let moved_id = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(moved_id), workspace: gone.clone(), ..Default::default() }).await.unwrap();
    let renamed = std::path::Path::new(&gone).with_file_name("openagentd").display().to_string();
    let (st, v) = c.json("POST", "/api/agent/workspace/relocate", Some(json!({"from": gone, "to": renamed}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "the new folder does not exist yet: {v}");
    std::fs::rename(&gone, &renamed).unwrap();
    let (st, v) = c.json("POST", "/api/agent/workspace/relocate", Some(json!({"from": gone}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", "/api/agent/workspace/relocate", Some(json!({"from": gone, "to": renamed, "dry_run": true}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["sessions"].clone(), v["merge"].clone(), v["workspace"].clone()), (json!(1), json!(false), json!(renamed)), "{v}");
    assert!(appv3_db::get_workspace_by_path(&pool, &gone).await.unwrap().is_some(), "a dry run moves nothing");
    let (st, v) = c.json("POST", "/api/agent/workspace/relocate", Some(json!({"from": gone, "to": renamed}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (_, v) = c.json("GET", "/api/agent/workspace/tree", None).await;
    let repos = v["repositories"].as_array().unwrap();
    assert!(repos.iter().any(|r| r["path"] == json!(renamed) && r["name"] == json!("openagentd") && r["missing"] == json!(false)), "{v}");
    assert!(repos.iter().any(|r| r["path"] == json!(renamed) && r["git"] == json!(false)), "a plain folder is not a Git repository: {v}");
    assert!(!repos.iter().any(|r| r["path"] == json!(gone)), "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?workspaces={}", enc(&renamed)), None).await;
    assert_eq!(v["data"].as_array().unwrap().len(), 1, "{v}");
    appv3_db::delete_session_rows(&pool, &moved_id.to_string()).await.unwrap();
    appv3_db::hide_coding_workspace(&pool, &renamed).await.unwrap();

    // `sort`: `activity` orders by the newest message, `created`
    // (the default) by creation; anything else is rejected. A rename is not
    // activity.
    let (st, v) = c.json("GET", "/api/agent/sessions?sort=bogus", None).await;
    assert_eq!((st, v), (StatusCode::UNPROCESSABLE_ENTITY, json!({"detail": "Invalid 'sort'."})));
    appv3_db::save_message(&pool, &sid, appv3_db::NewMessage::user("touched")).await.unwrap();
    let (st, v) = c.json("PATCH", &format!("/api/agent/sessions/{other_id}"), Some(json!({"title": "Renamed"}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let both = format!("workspaces={}&workspaces={}", enc(&sid_ws), enc(tree));
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?{both}&sort=activity"), None).await;
    assert_eq!(ids(&v), vec![sid.clone(), other_id.clone()], "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?{both}&sort=created"), None).await;
    assert_eq!(ids(&v), vec![other_id.clone(), sid.clone()], "{v}");

    // `pinned`: PATCH pins without touching `updated_at`; the
    // list filter keeps only pinned or only unpinned sessions.
    let other_uri = format!("/api/agent/sessions/{other_id}");
    let (_, before) = c.json("GET", &other_uri, None).await;
    assert!(before.get("pinned_at").is_none(), "{before}");
    let (st, v) = c.json("PATCH", &other_uri, Some(json!({"pinned": "yes"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["type"], "bool_type", "{v}");
    let (st, v) = c.json("PATCH", &other_uri, Some(json!({}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("PATCH", &other_uri, Some(json!({"pinned": true}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v["pinned_at"].is_string(), "{v}");
    assert_eq!(v["updated_at"], before["updated_at"], "pinning bumped updated_at");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?{both}&pinned=true"), None).await;
    assert_eq!((ids(&v), v["has_more"].clone()), (vec![other_id.clone()], json!(false)), "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?{both}&pinned=false"), None).await;
    assert_eq!(ids(&v), vec![sid.clone()], "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?{both}"), None).await;
    assert_eq!(ids(&v).len(), 2, "no pinned filter lists both: {v}");
    // A delegated session is a row like any other: it lists, and it pins.
    let child = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: tree.into(), parent_session_id: Some(other.id.clone()), ..Default::default() }).await.unwrap();
    let child_id = appv3_db::codec::api_uuid(&child.id);
    let (st, v) = c.json("PATCH", &format!("/api/agent/sessions/{child_id}"), Some(json!({"pinned": true}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?{both}&pinned=true"), None).await;
    let row = v["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(child_id)).unwrap_or_else(|| panic!("the delegated session is not listed: {v}"));
    assert_eq!(row["parent_session_id"], json!(other_id), "{v}");
    assert!(row.get("subagents").is_none(), "{v}");
    let (st, v) = c.json("PATCH", &format!("/api/agent/sessions/{child_id}"), Some(json!({"pinned": false}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let (st, v) = c.json("PATCH", &other_uri, Some(json!({"pinned": false}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v.get("pinned_at").is_none(), "{v}");

    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{other_id}"), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    history_paging_flow(&c, &pool, &ws).await;
    history_member_running_flow(&c, &pool, &ws).await;
    history_missing_folder_flow(&c, &pool, root.path()).await;
    history_first_page_flow(&c, &pool, &ws).await;
    history_etag_flow(&c, &pool, &ws).await;
    tool_result_on_demand_flow(&c, &pool, &ws).await;
    tool_result_rules_stripped(&c, &pool, &ws).await;
    mcp_app_panel_flow(&pool, &ws).await;
    tool_arguments_on_demand_flow(&c, &pool, &ws).await;
    files_revalidate_flow(&c, &pool, &ws).await;
    plan_review_flow(&c, &pool, &ws).await;
    linked_sessions_flow(&c, &pool).await;
    waiting_flow(&c, &pool).await;
    #[cfg(unix)]
    background_commands_flow(&c, &pool).await;
    confirm_change_flow(&c, &pool, &ws).await;
    workspace_isolation_flow(&c, &pool, &ws, &root.path().join("other-ws")).await;
    worktree_tree_flow(&c, root.path()).await;
    side_question_flow(&c, &pool, &sid).await;
    workspace_picker_and_resolve_flow(&c, &pool, root.path()).await;
    delete_running_session_flow(&c, &ws).await;

    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{sid}"), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    assert_eq!(appv3_db::count_side_questions(&pool, &sid).await.unwrap(), 0, "side questions outlived their session");
    assert!(!appv3_agent::snapshot::snapshot_dir(&sid).exists());
    let (st, _) = c.json("GET", &format!("/api/agent/sessions/{sid}"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // ── desktop token middleware ─────────────────────────────────────────
    let authed = Client::new(create_app(AppState { pool: pool.clone() }, Policy { token: Arc::new("tok".into()), ..Policy::from_env() }));
    let (st, v) = authed.json("GET", "/api/agent/settings", None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    assert_eq!(v, json!({"detail": "Unauthorized — OpenAgentd access key required."}));
    let (st, _) = authed.json("GET", "/api/health/live", None).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _) = authed.json("GET", "/api/agent/settings?_token=tok", None).await;
    assert_eq!(st, StatusCode::OK);
    let (st, _, _) = authed.send(Request::get("/api/agent/settings").header("authorization", "Bearer tok").body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::OK);

    // ── CORS preflight (Starlette semantics) with an access key ──────────
    let (st, h, body) = authed
        .send(
            Request::builder()
                .method("OPTIONS")
                .uri("/api/agent/settings")
                .header("origin", "http://x")
                .header("access-control-request-method", "GET")
                .body(Body::empty())
                .unwrap(),
        )
        .await;
    assert_eq!((st, body.as_slice()), (StatusCode::OK, b"OK".as_slice()));
    assert_eq!(h.get("access-control-allow-origin").unwrap(), "http://x");
    assert_eq!(h.get("access-control-allow-methods").unwrap(), "DELETE, GET, HEAD, OPTIONS, PATCH, POST, PUT");

    // ── cross-origin guard without an access key ─────────────────────────
    // Without a key the loopback API trusts its callers, so a web page on
    // another origin must not be able to drive it (terminal tickets, chat).
    let preflight_at = |origin: &str, host: &str| {
        Request::builder()
            .method("OPTIONS")
            .uri("/api/terminal/ticket")
            .header("host", host)
            .header("origin", origin)
            .header("access-control-request-method", "POST")
            .header("access-control-request-headers", "content-type")
            .body(Body::empty())
            .unwrap()
    };
    let preflight = |origin: &str| preflight_at(origin, "localhost:8000");
    let (st, h, _) = c.send(preflight("https://evil.example")).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);
    assert!(h.get("access-control-allow-origin").is_none());
    for origin in ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://localhost:8000"] {
        let (st, h, _) = c.send(preflight(origin)).await;
        assert_eq!(st, StatusCode::OK, "{origin}");
        assert_eq!(h.get("access-control-allow-origin").unwrap(), origin);
    }
    let (st, _, _) = c.send(preflight_at("http://127.0.0.1:8000", "127.0.0.1:8000")).await;
    assert_eq!(st, StatusCode::OK);
    // A page on another loopback port (a workspace preview, any local dev
    // server) is not the server's own page.
    for origin in ["http://localhost:5173", "http://127.0.0.1:5999", "http://localhost:41234", "http://[::1]:7777"] {
        let (st, h, _) = c.send(preflight(origin)).await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{origin}");
        assert!(h.get("access-control-allow-origin").is_none(), "{origin}");
    }
    // A "simple" request skips the preflight, so the guard must refuse it outright.
    let ticket = |origin: &str| {
        Request::post("/api/terminal/ticket")
            .header("host", "localhost:8000")
            .header("origin", origin)
            .header("content-type", "text/plain")
            .body(Body::from(json!({"workspace": wss}).to_string()))
            .unwrap()
    };
    let (st, _, body) = c.send(ticket("https://evil.example")).await;
    assert_eq!(st, StatusCode::FORBIDDEN, "{}", String::from_utf8_lossy(&body));
    for origin in ["http://127.0.0.1:5999", "http://localhost:41234", "http://[::1]:7777"] {
        let (st, h, body) = c.send(ticket(origin)).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{origin}: {}", String::from_utf8_lossy(&body));
        assert!(h.get("access-control-allow-origin").is_none(), "{origin}");
    }
    let (st, _, body) = c.send(ticket("http://localhost:8000")).await;
    assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&body));
    // Without an Origin, a browser still names the request's site: a GET by
    // `<img>` or a link from another port or site is refused; a client that
    // is not a browser sends neither header and passes.
    for site in ["cross-site", "same-site"] {
        let (st, _, _) = c.send(Request::get("/api/agent/settings").header("host", "localhost:8000").header("sec-fetch-site", site).body(Body::empty()).unwrap()).await;
        assert_eq!(st, StatusCode::FORBIDDEN, "{site}");
    }
    for site in ["same-origin", "none"] {
        let (st, _, _) = c.send(Request::get("/api/agent/settings").header("host", "localhost:8000").header("sec-fetch-site", site).body(Body::empty()).unwrap()).await;
        assert_eq!(st, StatusCode::OK, "{site}");
    }
    let upgrade = Request::get("/api/terminal/ws?ticket=x")
        .header("origin", "https://evil.example")
        .header("connection", "upgrade")
        .header("upgrade", "websocket")
        .header("sec-websocket-version", "13")
        .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
        .body(Body::empty())
        .unwrap();
    let (st, _, _) = c.send(upgrade).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    // DNS rebinding: a same-origin GET carries no Origin, only a foreign Host.
    let (st, _, _) = c.send(Request::get("/api/agent/settings").header("host", "attacker.example:8000").body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    for host in ["localhost:8000", "127.0.0.1:8000", "[::1]:8000"] {
        let (st, _, _) = c.send(Request::get("/api/agent/settings").header("host", host).body(Body::empty()).unwrap()).await;
        assert_eq!(st, StatusCode::OK, "{host}");
    }

    // ── LAN server with an access key (mobile app) ───────────────────────
    // The key is the boundary there: any Host/Origin works once it matches.
    let lan =
        Client { app: create_app(AppState { pool: pool.clone() }, Policy { token: Arc::new("tok".into()), ..Policy::from_env() }), local: "192.168.1.100:4082".parse().unwrap() };
    let lan_get = |origin: &str, auth: Option<&str>| {
        let mut b = Request::get("/api/agent/settings").header("host", "192.168.1.100:4082").header("origin", origin);
        if let Some(a) = auth {
            b = b.header("authorization", a);
        }
        b.body(Body::empty()).unwrap()
    };
    for origin in ["tauri://localhost", "http://tauri.localhost"] {
        let (st, h, _) = lan.send(lan_get(origin, Some("Bearer tok"))).await;
        assert_eq!(st, StatusCode::OK, "{origin}");
        assert_eq!(h.get("access-control-allow-origin").unwrap(), origin);
    }
    let (st, _, _) = lan.send(lan_get("https://evil.example", None)).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);

    preview_routes(&c, root.path()).await;
    site_preview_routes(&c, root.path()).await;
    preview_tunnel(&c, &pool, root.path()).await;
    old_mode_fields_flow(&c, root.path()).await;
    skill_slash_command_flow(&c, &pool, root.path()).await;
    onboard_skill_flow(&c, &pool, root.path()).await;
    concurrent_first_chat_flow(&c, &pool, root.path()).await;
    client_handoff_flow(&c, &pool, root.path()).await;
    server_name_flow(&c).await;
    model_settings_flow(&c).await;
    provider_credentials_flow(&c, &pool, root.path()).await;
    goal_flow(&c, &pool, root.path()).await;
    question_settings_flow(&c).await;
    permission_settings_flow(&c).await;
    ask_first_permission_flow(&c).await;
    approval_routes_flow(&c).await;

    appv3_api::startup::shutdown().await;
}

/// Several keys per provider: add, list (no secret values), reorder,
/// disable, remove. Stored in `credentials.yaml`, never the process env.
/// This computer's name: its hostname until someone names it, from any
/// client that may use the server.
async fn server_name_flow(c: &Client) {
    let (s, v) = c.json("GET", "/api/health/live", None).await;
    assert_eq!(s, 200);
    assert!(v["capabilities"].as_array().unwrap().iter().any(|c| c == "api.server_name"), "{v}");
    assert!(v["capabilities"].as_array().unwrap().iter().any(|c| c == "chat.command_files"), "{v}");

    let (s, v) = c.json("GET", "/api/server/name", None).await;
    assert_eq!(s, 200, "{v}");
    let hostname = v["default"].as_str().expect("a hostname").to_string();
    assert!(!hostname.is_empty() && !hostname.contains('.'), "the short host name, no domain: {v}");
    assert_eq!((v["name"].as_str(), v["custom"].as_bool()), (Some(hostname.as_str()), Some(false)), "{v}");

    let (s, v) = c.json("PUT", "/api/server/name", Some(json!({"name": "  Work\u{7}  Mac\n"}))).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!((v["name"].as_str(), v["custom"].as_bool()), (Some("Work Mac"), Some(true)), "trimmed, no control characters: {v}");
    let (_, v) = c.json("GET", "/api/server/name", None).await;
    assert_eq!(v["name"], "Work Mac", "it is kept: {v}");

    let (s, v) = c.json("PUT", "/api/server/name", Some(json!({"name": "x".repeat(200)}))).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["name"].as_str().unwrap().chars().count(), 40, "capped: {v}");

    let (s, v) = c.json("PUT", "/api/server/name", Some(json!({"name": 7}))).await;
    assert_eq!(s, 422, "{v}");

    // An empty name gives the computer its own name back.
    let (s, v) = c.json("PUT", "/api/server/name", Some(json!({"name": "  "}))).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!((v["name"].as_str(), v["custom"].as_bool()), (Some(hostname.as_str()), Some(false)), "{v}");
}

/// A self-hosted model's Responses API toggle is saved per model and
/// decides the API the provider built for that model calls.
async fn model_settings_flow(c: &Client) {
    use appv3_providers::factory::local_provider;
    let base = "/api/settings/providers/local/model-settings";
    let built = |m: &str| local_provider("k", m, "http://127.0.0.1:1/v1", Default::default()).unwrap().use_responses;
    assert!(!built("org/served-model"), "chat completions by default");

    let (s, v) = c.json("PUT", base, Some(json!({"model": "org/served-model", "responses_api": true}))).await;
    assert_eq!(s, 200, "{v}");
    assert_eq!(v["responses_api"], true, "{v}");
    assert!(built("org/served-model"), "the saved choice reaches the provider");
    assert!(!built("other-model"), "only that model");

    let (s, v) = c.json("PUT", base, Some(json!({"model": "org/served-model", "responses_api": false}))).await;
    assert_eq!(s, 200, "{v}");
    assert!(!built("org/served-model"));

    let (s, _) = c.json("PUT", base, Some(json!({"model": "  ", "responses_api": true}))).await;
    assert_eq!(s, 400);
    let (s, _) = c.json("PUT", base, Some(json!({"model": "m"}))).await;
    assert_eq!(s, 422);
    let (s, _) = c.json("PUT", "/api/settings/providers/openrouter/model-settings", Some(json!({"model": "m", "responses_api": true}))).await;
    assert_eq!(s, 400, "only self-hosted models have the setting");
}

async fn provider_credentials_flow(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path) {
    std::env::remove_var("OPENROUTER_API_KEY");
    let base = "/api/settings/providers/openrouter/credentials";
    let (personal_key, work_key) = ("sk-or-test-personal-1111", "sk-or-test-work-2222");
    let (st, a) = c.json("POST", base, Some(json!({"label": "Personal", "api_key": personal_key}))).await;
    assert_eq!(st, StatusCode::CREATED, "{a}");
    let (st, b) = c.json("POST", base, Some(json!({"label": "Work", "api_key": work_key}))).await;
    assert_eq!(st, StatusCode::CREATED, "{b}");
    let (a, b) = (a["id"].as_str().unwrap().to_string(), b["id"].as_str().unwrap().to_string());

    let (st, v) = c.json("GET", base, None).await;
    assert_eq!(st, StatusCode::OK);
    let labels: Vec<&str> = v["credentials"].as_array().unwrap().iter().map(|c| c["label"].as_str().unwrap()).collect();
    assert_eq!(labels, ["Personal", "Work"]);
    assert_eq!(v["credentials"][0]["hint"], json!("…1111"));
    assert_eq!((v["credentials"][0]["next"].clone(), v["credentials"][0]["backup"].clone()), (json!(true), json!(false)));
    assert_eq!(v["env_pinned"], json!(false));
    let (_, providers) = c.json("GET", "/api/settings/providers", None).await;
    for body in [v.to_string(), providers.to_string()] {
        assert!(!body.contains(personal_key) && !body.contains(work_key), "secret leaked: {body}");
    }
    assert!(std::env::var("OPENROUTER_API_KEY").is_err(), "saving a key must not touch the process env");
    let store = root.join("config").join(appv3_core::credentials::FILE_NAME);
    let text = std::fs::read_to_string(&store).unwrap();
    assert!(text.contains(personal_key) && text.contains(work_key));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(std::fs::metadata(&store).unwrap().permissions().mode() & 0o777, 0o600);
    }

    // A session started on Personal, so the next one starts on Work ...
    let file = appv3_core::credentials::snapshot();
    appv3_core::credentials::claim("openrouter", "s1", &file.enabled("openrouter"));
    let next = |v: &Value| (v["credentials"][0]["next"].clone(), v["credentials"][1]["next"].clone());
    let (_, v) = c.json("GET", base, None).await;
    assert_eq!(next(&v), (json!(false), json!(true)));
    // ... unless Work is kept as a backup.
    let (st, v) = c.json("PATCH", &format!("{base}/{b}"), Some(json!({"backup": true}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["backup"].clone(), v["next"].clone()), (json!(true), json!(false)));
    let (_, v) = c.json("GET", base, None).await;
    assert_eq!(next(&v), (json!(true), json!(false)));
    let (_, v) = c.json("PATCH", &format!("{base}/{b}"), Some(json!({"backup": false}))).await;
    assert_eq!(v["backup"], json!(false));

    session_pin_flow(c, pool, root, base, &a, &b).await;

    let (st, v) = c.json("PATCH", &format!("{base}/{b}"), Some(json!({"label": "Team", "disabled": true}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["label"].clone(), v["status"].clone()), (json!("Team"), json!("disabled")));

    let (st, v) = c.json("POST", base, Some(json!({"extra": {"PATH": "/tmp"}}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "foreign value names are refused: {v}");
    let gone = json!({"api_key": "sk-or-test-gone-3333", "credential_id": "cred_gone"});
    let (st, v) = c.json("PUT", "/api/settings/providers/openrouter", Some(gone)).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "a removed credential is not recreated: {v}");

    let (st, _) = c.json("DELETE", &format!("{base}/{b}"), None).await;
    assert_eq!(st, StatusCode::OK);
    let (_, v) = c.json("GET", base, None).await;
    assert_eq!(v["credentials"].as_array().unwrap().len(), 1);
    assert!(!std::fs::read_to_string(&store).unwrap().contains(work_key));
    let (st, _) = c.json("DELETE", &format!("{base}/{b}"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = c.json("DELETE", &format!("{base}/{a}"), None).await;
    assert_eq!(st, StatusCode::OK);
}

/// A session pinned to one of the provider's credentials:
/// PATCH sets and clears it, it survives a reload, and a pin is refused for
/// a credential that is not the session model's provider's or not enabled.
async fn session_pin_flow(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path, base: &str, personal: &str, work: &str) {
    let new = appv3_db::NewSession { workspace: root.display().to_string(), model: Some("openrouter:test/model".into()), ..Default::default() };
    let s = appv3_db::create_session(pool, new).await.unwrap();
    let uri = format!("/api/agent/sessions/{}", appv3_db::codec::api_uuid(&s.id));
    let (_, v) = c.json("GET", &uri, None).await;
    assert!(v.get("credential_id").is_none(), "a new session is on Auto: {v}");

    let (st, v) = c.json("PATCH", &uri, Some(json!({"credential_id": work}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["credential_id"], json!(work));
    let (_, v) = c.json("GET", &uri, None).await;
    assert_eq!(v["credential_id"], json!(work), "the pin is stored: {v}");
    assert_eq!(v["credential_label"], json!("Work"), "the pinned account is named: {v}");
    let (_, list) = c.json("GET", "/api/agent/sessions?limit=100", None).await;
    let row = list["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(appv3_db::codec::api_uuid(&s.id))).cloned().unwrap();
    assert_eq!(row["credential_label"], json!("Work"), "lists name it too, for the desktop tray: {row}");
    let (_, v) = c.json("GET", base, None).await;
    assert!(v["credentials"].as_array().unwrap().iter().all(|c| c.get("pinned_sessions").is_none()), "no pinned counts: {v}");

    // Picking an account cooling after a 429 is the user forcing it: the
    // next request tries it instead of silently staying on another one.
    appv3_core::credentials::set_cooldown("openrouter", work, appv3_core::credentials::now_s() + 3600.0, "quota");
    let (st, v) = c.json("PATCH", &uri, Some(json!({"credential_id": work}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(appv3_core::credentials::cooldown("openrouter", work), None, "a picked account is tried again");

    // Thinking level and model are stored the same way.
    let (st, v) = c.json("PATCH", &uri, Some(json!({"thinking_level": "high"}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["thinking_level"].clone(), v["credential_id"].clone()), (json!("high"), json!(work)));

    let (st, v) = c.json("PATCH", &uri, Some(json!({"credential_id": "cred_missing"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "an unknown credential is refused: {v}");
    let other = appv3_db::NewSession { workspace: root.display().to_string(), model: Some("anthropic:claude-x".into()), ..Default::default() };
    let other = appv3_db::create_session(pool, other).await.unwrap();
    let other_uri = format!("/api/agent/sessions/{}", appv3_db::codec::api_uuid(&other.id));
    let (st, v) = c.json("PATCH", &other_uri, Some(json!({"credential_id": personal}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "another provider's credential is refused: {v}");

    let (st, v) = c.json("PATCH", &uri, Some(json!({"credential_id": null}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(v.get("credential_id").is_none(), "null returns the session to Auto: {v}");
    assert!(v.get("credential_label").is_none(), "Auto names no account: {v}");
    for id in [&s.id, &other.id] {
        let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{}", appv3_db::codec::api_uuid(id)), None).await;
        assert_eq!(st, StatusCode::NO_CONTENT);
    }
}

/// Poll a session's goal until `done` holds for it.
async fn wait_goal(c: &Client, sid: &str, done: impl Fn(&Value) -> bool) -> Value {
    let uri = format!("/api/agent/sessions/{sid}/goal");
    let mut last = Value::Null;
    for _ in 0..200 {
        let (st, v) = c.json("GET", &uri, None).await;
        assert_eq!(st, StatusCode::OK, "{v}");
        if done(&v["goal"]) {
            wait_idle(sid).await;
            return v["goal"].clone();
        }
        last = v;
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("goal never reached the expected state: {last}");
}

/// What an unanswered question does when it expires: "stop" by default, and
/// only the two known choices are accepted.
async fn question_settings_flow(c: &Client) {
    let uri = "/api/settings/questions";
    let (st, v) = c.json("GET", uri, None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"on_no_reply": "stop", "reply_window_seconds": 240})));
    for bad in [json!({"on_no_reply": "later"}), json!({"on_no_reply": true}), json!({}), json!({"on_no_reply": "stop", "nope": 1})] {
        let (st, v) = c.json("PUT", uri, Some(bad.clone())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
    let (st, v) = c.json("PUT", uri, Some(json!({"on_no_reply": "recommend"}))).await;
    assert_eq!((st, v["on_no_reply"].clone()), (StatusCode::OK, json!("recommend")));
    let (_, v) = c.json("GET", uri, None).await;
    assert_eq!(v["on_no_reply"], json!("recommend"));
    let (_, v) = c.json("PUT", uri, Some(json!({"on_no_reply": "stop"}))).await;
    assert_eq!(v["on_no_reply"], json!("stop"));
}

/// Permission rules: Developer with no rules by default; each preset keeps
/// its own list when the other is in use; Restricted resets to its defaults.
async fn permission_settings_flow(c: &Client) {
    let uri = "/api/settings/permissions";
    let (st, v) = c.json("GET", uri, None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["preset"], json!("developer"));
    assert_eq!(v["presets"]["developer"]["rules"], json!([]));
    assert_eq!(v["presets"]["restricted"]["rules"][0], json!({"tool": "shell", "action": "deny"}));
    assert_eq!(v["presets"]["restricted"]["edited"], json!(false));
    assert!(v["tools"].as_array().unwrap().iter().any(|t| t == "shell"), "{v}");
    for bad in [json!({"preset": "paranoid"}), json!({"rules": "x"}), json!({"rules": [1]}), json!({"nope": 1}), json!([])] {
        let (st, v) = c.json("PUT", uri, Some(bad.clone())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
    let (_, v) = c.json("PUT", uri, Some(json!({"preset": "restricted"}))).await;
    assert_eq!(v["preset"], json!("restricted"));
    let mut rules = v["presets"]["restricted"]["rules"].as_array().unwrap().clone();
    rules.insert(0, json!({"tool": "shell", "command": "git status*", "action": "allow"}));
    rules.push(json!({"tool": "shell", "action": "maybe"}));
    let (_, v) = c.json("PUT", uri, Some(json!({"rules": rules}))).await;
    assert_eq!(v["presets"]["restricted"]["edited"], json!(true));
    assert_eq!(v["presets"]["restricted"]["problems"], json!([{"index": 5, "message": "'maybe' is not allow, ask or deny"}]));
    let (_, v) = c.json("PUT", uri, Some(json!({"preset": "developer"}))).await;
    assert_eq!((v["preset"].clone(), v["presets"]["developer"]["rules"].clone()), (json!("developer"), json!([])));
    let (_, v) = c.json("PUT", uri, Some(json!({"preset": "restricted"}))).await;
    assert_eq!(v["presets"]["restricted"]["rules"].as_array().unwrap().len(), 6, "the edited list came back: {v}");
    let (_, v) = c.json("PUT", uri, Some(json!({"reset": true}))).await;
    assert_eq!((v["presets"]["restricted"]["edited"].clone(), v["presets"]["restricted"]["rules"].as_array().unwrap().len()), (json!(false), 4));
    let (_, v) = c.json("PUT", uri, Some(json!({"preset": "developer"}))).await;
    assert_eq!(v["preset"], json!("developer"));
}

/// Ask first: shell asks, its own list and reset, and Restricted's edits stay out of it.
async fn ask_first_permission_flow(c: &Client) {
    let uri = "/api/settings/permissions";
    let (_, v) = c.json("GET", uri, None).await;
    assert_eq!(v["presets"]["ask_first"]["rules"][0], json!({"tool": "shell", "action": "ask"}));
    assert_eq!(v["presets"]["ask_first"]["edited"], json!(false));
    let (_, v) = c.json("PUT", uri, Some(json!({"preset": "ask_first"}))).await;
    assert_eq!(v["preset"], json!("ask_first"));
    let mut rules = v["presets"]["ask_first"]["rules"].as_array().unwrap().clone();
    rules.insert(0, json!({"tool": "shell", "command": "ls*", "action": "allow"}));
    let (_, v) = c.json("PUT", uri, Some(json!({"rules": rules}))).await;
    assert_eq!((v["presets"]["ask_first"]["edited"].clone(), v["presets"]["restricted"]["edited"].clone()), (json!(true), json!(false)));
    let (_, v) = c.json("PUT", uri, Some(json!({"reset": true}))).await;
    assert_eq!(v["presets"]["ask_first"]["edited"], json!(false));
    let (_, v) = c.json("PUT", uri, Some(json!({"preset": "developer"}))).await;
    assert_eq!(v["preset"], json!("developer"));
}

/// The approval routes with no card open: nothing to show, nothing to answer.
async fn approval_routes_flow(c: &Client) {
    let sid = "0192f5a0-b1c2-7d3e-8f40-a1b2c3d4e5f6"; // gitleaks:allow (a session id)
    let (st, v) = c.json("GET", &format!("/api/agent/{sid}/approval"), None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"approval": null})));
    let uri = format!("/api/agent/{sid}/approval/0192f5a0-b1c2-7d3e-8f40-a1b2c3d4e5f7");
    let (st, _) = c.json("POST", &uri, Some(json!({"decision": "allow_once"}))).await;
    assert_eq!(st, StatusCode::CONFLICT);
    for bad in [json!({"decision": "maybe"}), json!({}), json!({"decision": "deny", "reason": "x".repeat(2001)}), json!({"decision": "deny", "extra": 1})] {
        let (st, v) = c.json("POST", &uri, Some(bad.clone())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
}

/// Session goals: settings, starting a goal by approving a plan
/// review with `keep_going`, the loop pausing on no progress, resume, pause,
/// clear, and a restart.
async fn goal_flow(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path) {
    use appv3_agent::plan::{self, PlanChange, PlanTarget};
    let uri = "/api/settings/goals";
    let (st, v) = c.json("GET", uri, None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"max_turns": 50, "default_max_turns": 50, "allow_questions": false, "keep_going_default": true})));
    // The check always runs on the session's own model, so there is no model to set.
    for bad in [
        json!({"max_turns": 0}),
        json!({"max_turns": 1001}),
        // Goals have no token budget.
        json!({"token_budget": 2_000_000}),
        json!({"keep_going_default": [true]}),
        json!({"check_model": "openai:gpt-5"}),
        json!({"nope": 1}),
    ] {
        let (st, v) = c.json("PUT", uri, Some(bad.clone())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
    let (st, v) = c.json("PUT", uri, Some(json!({"max_turns": 7, "allow_questions": true, "keep_going_default": false}))).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"max_turns": 7, "default_max_turns": 50, "allow_questions": true, "keep_going_default": false})));
    // Omitted fields keep their values; null restores the default.
    let (_, v) = c.json("PUT", uri, Some(json!({"max_turns": null, "allow_questions": false}))).await;
    assert_eq!((v["max_turns"].clone(), v["allow_questions"].clone(), v["keep_going_default"].clone()), (json!(50), json!(false), json!(false)));

    // A session with a plan under review.
    let ws = root.join("goal-ws");
    std::fs::create_dir_all(&ws).unwrap();
    let new = appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() };
    let sid = appv3_db::codec::api_uuid(&appv3_db::create_session(pool, new).await.unwrap().id);
    let dir = appv3_tools::paths::session_artifacts_dir(Some(&sid));
    let target = || PlanTarget::Workspace { root: &ws, session_id: &sid };
    plan::save_agent(&dir, target(), PlanChange::Write("# Tests\n\n## Approach\n1. Fix them")).unwrap();
    plan::submit(&dir, 1);
    let approve_uri = format!("/api/agent/sessions/{sid}/plan/approve");

    // Keeping going needs a Done when, and a sane turn count; the plan stays in review.
    let (st, v) = c.json("POST", &approve_uri, Some(json!({"revision": 1, "keep_going": true}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(v["detail"].as_str().unwrap_or_default().contains("no Done when"), "{v}");
    plan::save_agent(&dir, target(), PlanChange::Write("# Tests\n\n## Approach\n1. Fix them\n\n**Done when:** the tests pass")).unwrap();
    // The agent's revision is a draft until it submits it again.
    plan::submit(&dir, 2);
    let (_, v) = c.json("GET", &format!("/api/agent/sessions/{sid}/plan"), None).await;
    assert_eq!(v["plan"]["done_when"], "the tests pass", "{v}");
    for bad in [json!("yes"), json!({"max_turns": 0}), json!({"max_turns": "many"})] {
        let (st, v) = c.json("POST", &approve_uri, Some(json!({"revision": 2, "keep_going": bad}))).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
    assert_eq!(plan::sync(&dir).unwrap().approved_revision, None, "a refused approval approves nothing");

    // The mock replies without tool calls, so the goal pauses after two quiet turns.
    let (st, v) = c.json("POST", &approve_uri, Some(json!({"revision": 2, "keep_going": {"max_turns": 6}}))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    let g = wait_goal(c, &sid, |g| g["status"] == "paused").await;
    assert_eq!((g["pause_reason"].clone(), g["turns_used"].clone(), g["max_turns"].clone()), (json!("no_progress"), json!(2), json!(6)), "{g}");
    assert_eq!(g["objective"], "the tests pass");
    assert!(g.get("token_budget").is_none(), "goals have no token budget: {g}");
    assert!(g["tokens_used"].as_i64().unwrap() > 0, "{g}");
    let (_, v) = c.json("GET", &format!("/api/agent/{sid}/history"), None).await;
    let approval = v["lead"]["messages"].as_array().unwrap().iter().find(|m| m["extra"]["plan_decision"].is_object()).cloned().expect("the approval message");
    assert_eq!(approval["extra"]["plan_decision"], json!({"decision": "approve", "revision": 2, "keep_going": true}), "{approval}");
    assert!(approval["content"].as_str().unwrap().contains("keep going until done"), "{approval}");
    let (st, v) = c.json("PUT", uri, Some(json!({"keep_going_default": false}))).await;
    assert_eq!((st, v["keep_going_default"].clone()), (StatusCode::OK, json!(false)), "{v}");

    let (_, v) = c.json("GET", &format!("/api/agent/{sid}/history"), None).await;
    let msgs = v["lead"]["messages"].as_array().unwrap();
    let cont = msgs.iter().find(|m| m["extra"]["goal_turn"].is_object()).expect("continuation message");
    assert_eq!(cont["extra"]["goal_turn"]["turn"], 2, "{cont}");
    assert_eq!(cont["extra"]["goal_turn"]["why"], "unclaimed", "the divider says why the goal went on: {cont}");
    let text = cont["content"].as_str().unwrap();
    assert!(text.starts_with("<goal_reminder turn=\"2\" max_turns=\"6\""), "{cont}");
    assert!(text.contains("Follow the plan in `.agents/plans/tests-"), "the reminder points at the plan: {cont}");

    let (_, v) = c.json("GET", &format!("/api/agent/sessions/{sid}"), None).await;
    assert_eq!((v["goal_status"].clone(), v["goal_turns_used"].clone(), v["goal_max_turns"].clone()), (json!("paused"), json!(2), json!(6)), "{v}");
    let (_, v) = c.json("GET", "/api/agent/sessions?limit=50", None).await;
    let row = v["data"].as_array().unwrap().iter().find(|s| s["id"] == sid.as_str()).expect("listed");
    assert_eq!((row["goal_status"].clone(), row["goal_turns_used"].clone(), row["goal_max_turns"].clone()), (json!("paused"), json!(2), json!(6)), "{row}");

    // Resume starts the next turn with fresh no-progress counters.
    let (st, v) = c.json("POST", &format!("/api/agent/sessions/{sid}/goal/resume"), None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let g = wait_goal(c, &sid, |g| g["status"] == "paused" && g["turns_used"] == 4).await;
    assert_eq!(g["pause_reason"], "no_progress", "{g}");
    let (st, v) = c.json("POST", &format!("/api/agent/sessions/{sid}/goal/pause"), None).await;
    assert_eq!((st, v["status"].clone()), (StatusCode::OK, json!("paused")), "pausing a paused goal keeps it");

    let goal_uri = format!("/api/agent/sessions/{sid}/goal");
    let (st, _) = c.json("DELETE", &goal_uri, None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (_, v) = c.json("GET", &goal_uri, None).await;
    assert_eq!(v["goal"]["status"], "cleared", "{v}");
    let (st, _) = c.json("DELETE", &goal_uri, None).await;
    assert_eq!(st, StatusCode::NO_CONTENT, "clearing is idempotent");
    for action in ["pause", "resume"] {
        let (st, v) = c.json("POST", &format!("{goal_uri}/{action}"), None).await;
        assert_eq!(st, StatusCode::NOT_FOUND, "{action}: {v}");
    }
    let (_, v) = c.json("GET", &format!("/api/agent/sessions/{sid}"), None).await;
    assert!(v.get("goal_status").is_none(), "{v}");
    let (st, _) = c.json("GET", &format!("/api/agent/sessions/{}/goal", uuid::Uuid::now_v7()), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // A goal whose cut-off turn is not continued after a restart comes back paused.
    appv3_db::insert_session_goal(pool, &sid, "survive a restart", 5).await.unwrap();
    assert!(appv3_agent::goal::continue_after_restart(pool, &[], std::slice::from_ref(&sid)).await >= 1);
    let (_, v) = c.json("GET", &goal_uri, None).await;
    assert_eq!((v["goal"]["status"].clone(), v["goal"]["pause_reason"].clone()), (json!("paused"), json!("restart")), "{v}");
    let (st, _) = c.json("DELETE", &goal_uri, None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    // Running the approved plan as a goal, later: `POST /goal` takes the plan's
    // Done when and a turn limit, and refuses what a review would refuse.
    for bad in [json!({"max_turns": 0}), json!({"max_turns": "many"})] {
        let (st, v) = c.json("POST", &goal_uri, Some(bad.clone())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {v}");
    }
    let (st, v) = c.json("POST", &goal_uri, Some(json!({"max_turns": 3}))).await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    assert_eq!((v["status"].clone(), v["objective"].clone(), v["max_turns"].clone()), (json!("active"), json!("the tests pass"), json!(3)), "{v}");
    let g = wait_goal(c, &sid, |g| g["status"] == "paused").await;
    assert_eq!(g["pause_reason"], "no_progress", "the started goal takes turns on its own: {g}");
    let (st, v) = c.json("POST", &goal_uri, None).await;
    assert_eq!(st, StatusCode::CONFLICT, "a live goal is not replaced: {v}");
    let (st, _) = c.json("DELETE", &goal_uri, None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    // An edit since approval needs a new review.
    let revision = plan::sync(&dir).unwrap().revision;
    let path = plan::sync(&dir).unwrap().path;
    std::fs::write(path, "# Tests\n\n## Approach\n1. Fix them\n2. Again\n\n**Done when:** the tests pass").unwrap();
    assert!(plan::sync(&dir).unwrap().revision > revision);
    let (st, v) = c.json("POST", &goal_uri, None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(v["detail"].as_str().unwrap_or_default().contains("Approve the plan"), "{v}");
    // No plan at all, and no session.
    let bare = appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() };
    let bare_sid = appv3_db::codec::api_uuid(&appv3_db::create_session(pool, bare).await.unwrap().id);
    let (st, v) = c.json("POST", &format!("/api/agent/sessions/{bare_sid}/goal"), None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert!(v["detail"].as_str().unwrap_or_default().contains("no plan"), "{v}");
    let (st, _) = c.json("POST", &format!("/api/agent/sessions/{}/goal", uuid::Uuid::now_v7()), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

/// Clients from before the Build/Plan switch was removed still send
/// `interaction_mode`: the chat form ignores it, and a PATCH with nothing
/// else to change is refused.
async fn old_mode_fields_flow(c: &Client, root: &std::path::Path) {
    let ws = root.join("old-mode-fields-ws");
    std::fs::create_dir_all(&ws).unwrap();
    let wss = ws.display().to_string();
    let (st, v) = c.form("/api/agent/chat", &[("message", "plan it"), ("workspace", &wss), ("interaction_mode", "plan")]).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    let sid = v["session_id"].as_str().unwrap().to_string();
    wait_idle(&sid).await;
    let (st, v) = c.json("PATCH", &format!("/api/agent/sessions/{sid}"), Some(json!({"interaction_mode": "plan"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions/{sid}"), None).await;
    assert!(v.get("interaction_mode").is_none(), "{v}");
}

/// `/name args` runs that skill: the message stays as typed, and the
/// skill's text with `ARGUMENTS:` follows it in what the model reads. A
/// command file of the same name wins, and runs the same way with
/// `$ARGUMENTS` filled in. A skill's valid `form` is listed with it.
async fn skill_slash_command_flow(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path) {
    let ws = root.join("skill-slash-ws");
    let skill = ws.join(".agents/skills/polishy");
    std::fs::create_dir_all(&skill).unwrap();
    std::fs::write(skill.join("SKILL.md"), "---\nname: polishy\ndescription: Polish a UI\nargument-hint: \"[target]\"\n---\n## Commands\n\n| Command | Category | Description |\n|---|---|---|\n| `polish [target]` | Refine | Final pass |\n\nNo argument: show the menu.\n").unwrap();
    std::fs::create_dir_all(ws.join(".agents/commands")).unwrap();
    std::fs::write(ws.join(".agents/commands/shadowed.md"), "---\ndescription: mine\n---\nCommand body for $ARGUMENTS.").unwrap();
    let formy = ws.join(".agents/skills/formy");
    std::fs::create_dir_all(&formy).unwrap();
    std::fs::write(
        formy.join("SKILL.md"),
        "---\nname: formy\ndescription: Ask first\nform:\n  title: Draft notes\n  fields:\n    - id: version\n      label: Version\n      required: true\n---\nBody\n",
    )
    .unwrap();
    let shadowed = ws.join(".agents/skills/shadowed");
    std::fs::create_dir_all(&shadowed).unwrap();
    std::fs::write(shadowed.join("SKILL.md"), "---\nname: shadowed\ndescription: A skill\n---\nSkill body\n").unwrap();
    let wss = ws.display().to_string();

    let (st, list) = c.json("GET", &format!("/api/commands?workspace={}", urlencode(&wss)), None).await;
    assert_eq!(st, StatusCode::OK, "{list}");
    let row = list["commands"].as_array().unwrap().iter().find(|c| c["name"] == "polishy").cloned().unwrap_or_else(|| panic!("{list}"));
    assert_eq!((row["source"].as_str(), row["argument_hint"].as_str()), (Some("skill"), Some("[target]")), "{row}");
    assert_eq!(row["actions"], json!([{"name": "polish", "args": "[target]", "description": "Final pass", "group": "Refine"}]), "the Commands table: {row}");
    assert!(row.get("form").is_none(), "{row}");
    let row = list["commands"].as_array().unwrap().iter().find(|c| c["name"] == "formy").cloned().unwrap_or_else(|| panic!("{list}"));
    assert_eq!(row["form"], json!({"title": "Draft notes", "fields": [{"id": "version", "label": "Version", "type": "text", "required": true}]}), "{row}");
    let row = list["commands"].as_array().unwrap().iter().find(|c| c["name"] == "shadowed").cloned().unwrap_or_else(|| panic!("{list}"));
    assert_eq!(row["source"], "project-agents", "old clients still see the command as one: {row}");

    let (st, v) = c.form("/api/agent/chat", &[("message", "/polishy fix the header"), ("workspace", &wss)]).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    let sid = v["session_id"].as_str().unwrap().to_string();
    wait_idle(&sid).await;
    let window = appv3_agent::history::get_messages_for_llm(pool, &sid).await.unwrap();
    let at = window.iter().position(|m| m.content() == Some("/polishy fix the header")).unwrap_or_else(|| panic!("the message as typed: {window:?}"));
    let prompt = &window[at];
    assert_eq!(prompt.meta().extra.as_ref().and_then(|e| e.get("skill")).cloned(), Some(json!({"name": "polishy", "arguments": "fix the header"})));
    let note = window[at + 1].content().unwrap_or_default();
    assert!(note.contains("Skill directory:") && note.ends_with("No argument: show the menu.\n\nARGUMENTS: fix the header"), "{note}");
    assert_eq!(window[at + 1].meta().extra.as_ref().and_then(|e| e.get("skill_load")).cloned(), Some(json!("polishy")));

    // Run again in the same session: a short pointer to the first load, with the new arguments.
    let (st, v) = c.form("/api/agent/chat", &[("message", "/polishy audit nav"), ("workspace", &wss), ("session_id", &sid)]).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    wait_idle(&sid).await;
    let window = appv3_agent::history::get_messages_for_llm(pool, &sid).await.unwrap();
    let at = window.iter().position(|m| m.content() == Some("/polishy audit nav")).unwrap_or_else(|| panic!("{window:?}"));
    let again = window[at + 1].content().unwrap_or_default();
    assert!(again.contains("again") && again.ends_with("ARGUMENTS: audit nav") && !again.contains("show the menu"), "{again}");
    assert_eq!(window.iter().filter(|m| m.content().unwrap_or_default().contains("No argument: show the menu.")).count(), 1);

    let (_, v) = c.form("/api/agent/chat", &[("message", "/shadowed go"), ("workspace", &wss)]).await;
    let sid = v["session_id"].as_str().unwrap().to_string();
    wait_idle(&sid).await;
    let window = appv3_agent::history::get_messages_for_llm(pool, &sid).await.unwrap();
    assert!(window.iter().all(|m| !m.content().unwrap_or_default().contains("Skill body")), "a user command of that name wins: {window:?}");
    let at = window.iter().position(|m| m.content() == Some("/shadowed go")).unwrap_or_else(|| panic!("the message as typed: {window:?}"));
    assert_eq!(window[at].meta().extra.as_ref().and_then(|e| e.get("skill")).cloned(), Some(json!({"name": "shadowed", "arguments": "go"})));
    let note = window[at + 1].content().unwrap_or_default();
    assert!(note.starts_with("The human ran `/shadowed`") && note.ends_with("Command body for go."), "{note}");

    // An old client expands a command itself, as before.
    let (st, v) = c.json("POST", &format!("/api/commands/shadowed/render?workspace={}", urlencode(&wss)), Some(json!({"arguments": "go"}))).await;
    assert_eq!((st, v["content"].as_str()), (StatusCode::OK, Some("Command body for go.")), "{v}");
}

/// `/onboard` is a built-in skill: the form's message stays as typed, the
/// skill's text and the answers reach the model in a hidden note, and the
/// model's skill list does not offer it. The `/` menu still lists it as a
/// skill command.
async fn onboard_skill_flow(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path) {
    let ws = root.join("onboard-ws");
    std::fs::create_dir_all(&ws).unwrap();
    let wss = ws.display().to_string();

    let skill = appv3_agent::skills::discover_skills(Some(&ws)).into_iter().find(|s| s.name == "onboard").expect("built-in skill");
    assert!(skill.user_invocable && !skill.model_invocable, "only the user runs it: {skill:?}");

    let (st, list) = c.json("GET", &format!("/api/commands?workspace={}", urlencode(&wss)), None).await;
    assert_eq!(st, StatusCode::OK, "{list}");
    let rows: Vec<_> = list["commands"].as_array().unwrap().iter().filter(|c| c["name"] == "onboard").collect();
    assert_eq!(rows.len(), 1, "{list}");
    assert_eq!(rows[0]["source"], "skill", "{list}");

    let message = "/onboard\n- Call me: Alex\n- Work: Backend engineer, mostly Rust\n- Reply in: English\n- Replies: short\n- Always/never: Run the tests before saying it's done.";
    let (st, v) = c.form("/api/agent/chat", &[("message", message), ("workspace", &wss)]).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    let sid = v["session_id"].as_str().unwrap().to_string();
    wait_idle(&sid).await;
    let window = appv3_agent::history::get_messages_for_llm(pool, &sid).await.unwrap();
    let at = window.iter().position(|m| m.content() == Some(message)).unwrap_or_else(|| panic!("the message as typed: {window:?}"));
    assert_eq!(window[at].meta().extra.as_ref().and_then(|e| e.get("skill")).and_then(|s| s.get("name")).cloned(), Some(json!("onboard")));
    let note = window[at + 1].content().unwrap_or_default();
    assert!(note.contains("`memory` call per page") && note.ends_with(&format!("ARGUMENTS: {}", message.strip_prefix("/onboard\n").unwrap())), "{note}");
    assert_eq!(window[at + 1].meta().extra.as_ref().and_then(|e| e.get("skill_load")).cloned(), Some(json!("onboard")));
}

/// Two first messages at once into a folder the sidebar has not seen: both
/// register it, and both must start a session. The second registration used
/// to fail on the unique workspace path and answer 500.
async fn concurrent_first_chat_flow(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path) {
    let ws = root.join("concurrent-first-chat-ws");
    std::fs::create_dir_all(&ws).unwrap();
    let wss = ws.display().to_string();
    assert!(appv3_db::get_workspace_by_path(pool, &appv3_db::resolve_path(&wss)).await.unwrap().is_none(), "the folder must start unregistered");
    let wss = &wss;
    let send = async |message: &'static str| c.form("/api/agent/chat", &[("message", message), ("workspace", wss)]).await;
    let ((st_a, a), (st_b, b)) = tokio::join!(send("first"), send("second"));
    assert_eq!((st_a, st_b), (StatusCode::ACCEPTED, StatusCode::ACCEPTED), "{a} / {b}");
    let (sid_a, sid_b) = (a["session_id"].as_str().unwrap().to_string(), b["session_id"].as_str().unwrap().to_string());
    assert_ne!(sid_a, sid_b, "each first message starts its own session");
    for sid in [&sid_a, &sid_b] {
        let (st, v) = c.json("GET", &format!("/api/agent/sessions/{sid}"), None).await;
        assert_eq!(st, StatusCode::OK, "{v}");
        wait_idle(sid).await;
    }
    let row = appv3_db::get_workspace_by_path(pool, &appv3_db::resolve_path(wss)).await.unwrap().expect("registered");
    assert_eq!(row.state(), appv3_db::WorkspaceState::Live);
}

async fn client_handoff_flow(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path) {
    let ws = root.join("handoff");
    std::fs::create_dir_all(&ws).unwrap();
    let mut sid = String::new();
    for surface in ["desktop_app", "not a client", "mobile_app", "mobile_app", "desktop_app"] {
        let (status, v) = c.form("/api/agent/chat", &[("workspace", ws.to_str().unwrap()), ("session_id", &sid), ("message", "hello"), ("client_surface", surface)]).await;
        assert_eq!(status, StatusCode::ACCEPTED, "{v}");
        sid = v["session_id"].as_str().unwrap().to_owned();
        wait_idle(&sid).await;
    }
    let messages = appv3_agent::history::get_messages_for_llm(pool, &sid).await.unwrap();
    let notes: Vec<_> = messages.iter().filter_map(|m| m.content()).filter(|c| c.starts_with("The human switched")).collect();
    assert_eq!(notes.len(), 2);
    assert!(notes[0].contains("desktop app to the mobile app"));
    assert!(notes[1].contains("mobile app to the desktop app"));
}

async fn preview_routes(c: &Client, root: &std::path::Path) {
    let ws = root.join("preview-ws");
    std::fs::create_dir_all(ws.join("designs")).unwrap();
    std::fs::write(ws.join("designs/landing.html"), "<html><head></head><body>x</body></html>").unwrap();
    let ws = ws.to_string_lossy().to_string();
    let open = |body: Value| c.json("POST", "/api/preview", Some(body));

    let (st, p) = open(json!({"workspace": ws, "path": "designs/landing.html"})).await;
    assert_eq!(st, StatusCode::OK, "{p}");
    assert_eq!(p["kind"], "file");
    assert_eq!(p["path"], "/designs/landing.html");
    let url = p["url"].as_str().unwrap().to_string();
    assert!(url.starts_with("http://127.0.0.1:"), "{url}");
    let page = reqwest::Client::builder().no_proxy().build().unwrap().get(&url).send().await.unwrap().text().await.unwrap();
    assert!(page.contains("/__openagentd/inspector.js"), "{page}");

    let (_, again) = open(json!({"workspace": ws, "path": "designs/landing.html"})).await;
    assert_eq!(again["id"], p["id"], "the same workspace reuses its listener");

    let api_port = appv3_core::settings().api_port;
    for (body, why) in [
        (json!({"workspace": ws, "url": "ftp://example.com"}), "not a web page"),
        (json!({"workspace": ws, "url": format!("http://127.0.0.1:{api_port}")}), "the API itself"),
        (json!({"workspace": ws}), "no target"),
        (json!({"workspace": ws, "url": "http://localhost:5173", "path": "designs/landing.html"}), "two targets"),
        (json!({"workspace": ws, "path": "../outside.html"}), "traversal"),
        (json!({"workspace": ws, "path": "missing.html"}), "missing file"),
        (json!({"workspace": "/definitely/not/here", "url": "http://localhost:5173"}), "bad workspace"),
        (json!({"workspace": ws, "url": "http://localhost:5173", "extra": 1}), "unknown field"),
    ] {
        let (st, v) = open(body).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{why}: {v}");
    }

    let (st, list) = c.json("GET", &format!("/api/preview?workspace={}", urlencode(&ws)), None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(list["previews"].as_array().unwrap().iter().any(|x| x["id"] == p["id"]), "{list}");

    // The address bar's page suggestions.
    let (st, pages) = c.json("GET", &format!("/api/preview/pages?workspace={}", urlencode(&ws)), None).await;
    assert_eq!(st, StatusCode::OK, "{pages}");
    assert_eq!(pages["pages"][0]["path"], "designs/landing.html", "{pages}");
    assert!(pages["pages"][0]["mtime"].as_f64().unwrap() > 0.0 && pages["truncated"] == false, "{pages}");
    let (st, _) = c.json("GET", "/api/preview/pages?workspace=/definitely/not/here", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let (st, _) = c.json("GET", "/api/preview/pages", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "workspace is required");
    assert!(list["previews"].as_array().unwrap().iter().all(|x| x["agent_page"].is_null()), "the user opened it, not the agent: {list}");
    // The agent's page is its own, listed so any app window can keep it loaded.
    let landing = json!({"workspace": ws, "path": "designs/landing.html"});
    let agents = appv3_preview::global()
        .ensure(p["workspace"].as_str().unwrap(), appv3_preview::Audience::Agent, appv3_preview::static_backend(std::path::Path::new(&ws)), None)
        .await
        .unwrap();
    appv3_preview::global().get(&agents.id).unwrap().agent_opened("s1", json!({"kind": "file", "path": "designs/landing.html"}));
    let (_, list) = c.json("GET", "/api/preview", None).await;
    let row = |id: &str| list["previews"].as_array().unwrap().iter().find(|x| x["id"] == id).cloned().unwrap();
    assert_eq!((&row(&agents.id)["audience"], &row(&agents.id)["agent_page"]), (&json!("agent"), &json!({"kind": "file", "path": "designs/landing.html"})));
    assert_eq!(row(&agents.id)["url"], format!("{}/designs/landing.html", agents.origin), "ready to load");
    let (st, _, html) = c.send(Request::builder().uri(format!("/agent-page/{}", agents.id)).body(Body::empty()).unwrap()).await;
    let html = String::from_utf8(html).unwrap();
    assert!(st == StatusCode::OK && html.contains("/designs/landing.html"), "{html}");
    let id = p["id"].as_str().unwrap();
    let (st, _) = c.json("GET", &format!("/agent-page/{id}"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "the human's page is nobody else's to frame");
    assert_eq!((&row(id)["audience"], &row(id)["agent_page"]), (&json!("human"), &Value::Null));
    for (query, want) in [("?for=human", id), ("", agents.id.as_str())] {
        let (_, v) = c.json("POST", &format!("/api/preview{query}"), Some(landing.clone())).await;
        assert_eq!(v["id"], want, "{query:?}: an app that does not say shares the agent's page, as before");
    }

    // An older app closes the tab it shared with the agent: the page stays.
    let (st, kept) = c.json("DELETE", &format!("/api/preview/{}?keep_agent_page=1", agents.id), None).await;
    assert_eq!((st, kept), (StatusCode::OK, json!({"kept": true})));
    assert!(appv3_preview::global().close(&agents.id));
    let (st, _) = c.json("DELETE", &format!("/api/preview/{id}"), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (st, _) = c.json("DELETE", &format!("/api/preview/{id}"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

/// The Preview tab is local only: an address on another machine opens no
/// preview, and the routes that served public sites are gone.
async fn site_preview_routes(c: &Client, root: &std::path::Path) {
    let ws = root.join("preview-ws").to_string_lossy().to_string();
    for url in ["https://example.com", "https://shop.example/cart?x=1", "example.com", "http://192.168.1.20:3000/"] {
        let (st, v) = c.json("POST", "/api/preview", Some(json!({"workspace": ws, "url": url}))).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{url}: {v}");
        assert!(v.to_string().contains("Only local servers"), "{url}: {v}");
    }
    let (_, local) = c.json("POST", "/api/preview", Some(json!({"workspace": ws, "path": "designs/landing.html"}))).await;
    let local_id = local["id"].as_str().unwrap().to_string();
    for part in ["agent", "driver", "page", "console"] {
        let (st, _) = c.json("POST", &format!("/api/preview/{local_id}/{part}"), Some(json!({"url": "https://shop.example/"}))).await;
        assert!(st == StatusCode::NOT_FOUND || st == StatusCode::METHOD_NOT_ALLOWED, "{part}: {st}");
    }
    appv3_preview::global().close(&local_id);
    let (st, _) = c.json("GET", "/api/browser/sites", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
}

fn urlencode(s: &str) -> String {
    form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

/// `/api/preview/{id}/tunnel` over a real socket: a device relay's raw HTTP
/// reaches the preview listener only with an access key.
async fn preview_tunnel(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path) {
    use futures::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    use tokio_tungstenite::tungstenite::{Error as WsError, Message as M};

    let ws = root.join("tunnel-ws");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("index.html"), "<html><head></head><body>from the tunnel</body></html>").unwrap();
    let (st, p) = c.json("POST", "/api/preview", Some(json!({"workspace": ws.to_string_lossy(), "path": "index.html"}))).await;
    assert_eq!(st, StatusCode::OK, "{p}");
    let id = p["id"].as_str().unwrap().to_string();

    let upgrade = |path: &str| {
        Request::get(path)
            .header("connection", "upgrade")
            .header("upgrade", "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .body(Body::empty())
            .unwrap()
    };
    // A keyless server trusts only loopback callers: no tunnels at all.
    let (st, _, _) = c.send(upgrade(&format!("/api/preview/{id}/tunnel?port=50999"))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    let policy = Policy { token: Arc::new("tok".into()), ..Policy::from_env() };
    policy.set_network_key(Some("net".into()));
    let app = create_app(AppState { pool: pool.clone() }, policy);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app.into_make_service_with_connect_info::<ConnInfo>()).await.unwrap() });

    let connect = |path: String, key: Option<&'static str>| async move {
        let mut req = format!("ws://{addr}{path}").into_client_request().unwrap();
        if let Some(k) = key {
            req.headers_mut().insert("authorization", format!("Bearer {k}").parse().unwrap());
        }
        tokio_tungstenite::connect_async(req).await
    };
    let status = |r: Result<_, WsError>| match r {
        Err(WsError::Http(resp)) => resp.status().as_u16(),
        Err(e) => panic!("unexpected error {e}"),
        Ok(_) => 101,
    };
    let tunnel = format!("/api/preview/{id}/tunnel?port=50999");
    assert_eq!(status(connect(tunnel.clone(), None).await), 403, "no key");
    assert_eq!(status(connect(tunnel.clone(), Some("wrong")).await), 403, "wrong key");
    assert_eq!(status(connect("/api/preview/00000000-0000-0000-0000-000000000000/tunnel?port=50999".into(), Some("tok")).await), 404);
    assert_eq!(status(connect(format!("/api/preview/{id}/tunnel"), Some("tok")).await), 422, "no port");
    assert_eq!(status(connect(format!("/api/preview/{id}/tunnel?port=80"), Some("tok")).await), 422, "privileged port");
    let plain = reqwest::Client::builder().no_proxy().build().unwrap().get(format!("http://{addr}{tunnel}")).bearer_auth("tok").send().await.unwrap();
    assert_eq!(plain.status(), StatusCode::BAD_REQUEST, "not an upgrade");

    for key in ["tok", "net"] {
        let (mut sock, _) = connect(tunnel.clone(), Some(key)).await.unwrap();
        sock.send(M::binary(b"GET /index.html HTTP/1.1\r\nHost: 127.0.0.1:50999\r\nConnection: close\r\n\r\n".to_vec())).await.unwrap();
        let mut out = Vec::new();
        while let Ok(Some(Ok(m))) = tokio::time::timeout(std::time::Duration::from_secs(5), sock.next()).await {
            match m {
                M::Binary(b) => out.extend_from_slice(&b),
                M::Close(_) => break,
                _ => {}
            }
        }
        let resp = String::from_utf8_lossy(&out);
        assert!(resp.starts_with("HTTP/1.1 200"), "{key}: {resp}");
        assert!(resp.contains("/__openagentd/inspector.js") && resp.contains("from the tunnel"), "{key}: {resp}");
    }
    appv3_preview::global().close(&id);
}

/// A session whose folder was moved or deleted still reads its history: the
/// rows live in the database and only a new turn needs the folder.
async fn history_missing_folder_flow(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path) {
    let gone = root.join("moved-away");
    std::fs::create_dir_all(&gone).unwrap();
    let lead = appv3_db::create_session(pool, appv3_db::NewSession { workspace: gone.display().to_string(), ..Default::default() }).await.unwrap();
    appv3_db::save_message(pool, &lead.id, appv3_db::NewMessage::assistant(Some("kept".into()))).await.unwrap();
    std::fs::remove_dir_all(&gone).unwrap();
    let lid = appv3_db::codec::api_uuid(&lead.id);

    let (st, page) = c.json("GET", &format!("/api/agent/{lid}/history"), None).await;
    assert_eq!(st, StatusCode::OK, "{page}");
    assert_eq!(page["lead"]["messages"][0]["content"], json!("kept"), "{page}");

    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{lid}"), None).await;
    assert!(st == StatusCode::NO_CONTENT || st == StatusCode::NOT_FOUND, "{st}");
}

/// A member's `running` is its own session's turn. A copy started by `team`
/// carries its lead's agent name, so the lead's working status must not
/// mark it running, and the member works on while its lead is idle.
async fn history_member_running_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    let workspace = ws.display().to_string();
    let lead = appv3_db::create_session(pool, appv3_db::NewSession { workspace: workspace.clone(), agent_name: Some("code".into()), ..Default::default() }).await.unwrap();
    let member =
        appv3_db::create_session(pool, appv3_db::NewSession { workspace, parent_session_id: Some(lead.id.clone()), agent_name: Some("code".into()), ..Default::default() })
            .await
            .unwrap();
    let (lid, mid) = (appv3_db::codec::api_uuid(&lead.id), appv3_db::codec::api_uuid(&member.id));
    let store = appv3_agent::store();
    let running = |page: &Value| (page["lead"]["running"].clone(), page["members"][0]["running"].clone());

    store.init_turn(&lid, false);
    store.push_event(&lid, &appv3_agent::events::agent_status("code", "working", None), false);
    let (st, page) = c.json("GET", &format!("/api/agent/{lid}/history"), None).await;
    assert_eq!(st, StatusCode::OK, "{page}");
    assert_eq!(running(&page), (json!(true), json!(false)), "the lead works, its idle copy does not: {page}");
    store.clear(&lid);

    store.init_turn(&mid, false);
    let (st, page) = c.json("GET", &format!("/api/agent/{lid}/history"), None).await;
    assert_eq!(st, StatusCode::OK, "{page}");
    assert_eq!(running(&page), (json!(false), json!(true)), "the copy works while its lead is idle: {page}");
    store.clear(&mid);
}

/// History pages for a lead with a member: the newest page and the delta
/// carry each member's name, state and usage totals but none of its rows
/// (the lead's view never renders them; opening a member loads its own
/// session); older pages carry only older lead rows.
async fn history_paging_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    let workspace = ws.display().to_string();
    let lead = appv3_db::create_session(pool, appv3_db::NewSession { workspace: workspace.clone(), ..Default::default() }).await.unwrap();
    let member =
        appv3_db::create_session(pool, appv3_db::NewSession { workspace, parent_session_id: Some(lead.id.clone()), agent_name: Some("explorer".into()), ..Default::default() })
            .await
            .unwrap();
    let costed = |text: String, usd: f64| {
        let mut extra = serde_json::Map::new();
        extra.insert("usage".into(), json!({"cost": {"estimated_usd": usd}, "output": 2}));
        appv3_db::NewMessage { extra: Some(extra), ..appv3_db::NewMessage::assistant(Some(text)) }
    };
    for i in 0..150 {
        appv3_db::save_message(pool, &lead.id, costed(format!("lead {i}"), 0.01)).await.unwrap();
    }
    for i in 0..10 {
        appv3_db::save_message(pool, &member.id, costed(format!("member {i}"), 0.5)).await.unwrap();
    }
    let lid = appv3_db::codec::api_uuid(&lead.id);

    let (st, newest) = c.json("GET", &format!("/api/agent/{lid}/history"), None).await;
    assert_eq!(st, StatusCode::OK, "{newest}");
    assert_eq!(newest["lead"]["messages"].as_array().map(Vec::len), Some(100));
    assert_eq!(newest["has_more"], json!(true));
    let members = newest["members"].as_array().expect("members");
    assert_eq!(members.len(), 1, "{newest}");
    assert_eq!(members[0]["messages"], json!([]), "member rows load with the member");
    assert_eq!((&members[0]["name"], &members[0]["session_id"]), (&json!("explorer"), &json!(appv3_db::codec::api_uuid(&member.id))));
    assert_eq!(newest["lead"]["estimated_cost_usd"], json!(1.5), "lead total covers every page");
    assert_eq!(newest["lead"]["completion_tokens"], json!(300));
    assert_eq!(members[0]["estimated_cost_usd"], json!(5.0));
    assert_eq!(members[0]["completion_tokens"], json!(20));

    let cursor = newest["next_cursor"].as_str().expect("older page cursor");
    let (st, older) = c.json("GET", &format!("/api/agent/{lid}/history?before={}", urlencode(cursor)), None).await;
    assert_eq!(st, StatusCode::OK, "{older}");
    assert_eq!(older["lead"]["messages"].as_array().map(Vec::len), Some(50));
    assert_eq!(older["has_more"], json!(false));
    assert_eq!(older["members"], json!([]), "older pages must not re-send member rows");
    assert!(older["lead"]["estimated_cost_usd"].is_null(), "older pages skip the session-wide totals: {older}");

    // Cursors are `seq[|id]` and uuid7 ids; timestamp cursors are gone.
    let seq_only = cursor.split('|').next().unwrap();
    let (st, by_seq) = c.json("GET", &format!("/api/agent/{lid}/history?before={seq_only}"), None).await;
    assert_eq!(st, StatusCode::OK, "{by_seq}");
    let newest_id = newest["lead"]["messages"][99]["id"].as_str().unwrap();
    let (st, delta) = c.json("GET", &format!("/api/agent/{lid}/history?since={newest_id}"), None).await;
    assert_eq!(st, StatusCode::OK, "{delta}");
    assert_eq!(delta["lead"]["messages"], json!([]));
    assert_eq!(delta["members"][0]["messages"], json!([]), "{delta}");
    assert_eq!(delta["members"][0]["estimated_cost_usd"], json!(5.0));
    for i in 0..150 {
        appv3_db::save_message(pool, &member.id, costed(format!("member late {i}"), 0.5)).await.unwrap();
    }
    let (st, delta) = c.json("GET", &format!("/api/agent/{lid}/history?since={newest_id}"), None).await;
    assert_eq!(st, StatusCode::OK, "{delta}");
    assert_eq!(delta["truncated"], json!(false), "a busy member does not force a reload: {delta}");
    for q in ["before=2026-09-23T06:56:28Z", "since=2026-09-23T06:56:28Z", "before=2026-09-23T06:56:28Z|"] {
        let (st, body) = c.json("GET", &format!("/api/agent/{lid}/history?{}", q.replace(':', "%3A").replace('|', "%7C")), None).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{q}: {body}");
    }

    for id in [&member.id, &lead.id] {
        let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{}", appv3_db::codec::api_uuid(id)), None).await;
        assert!(st == StatusCode::NO_CONTENT || st == StatusCode::NOT_FOUND, "{st}");
    }
}

/// Reopening a session that has not changed costs a `304` and no body; a
/// new row changes the tag. The phone app is cross-origin, so CORS must let
/// it read `ETag`.
async fn history_etag_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    let lead = appv3_db::create_session(pool, appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
    appv3_db::save_message(pool, &lead.id, appv3_db::NewMessage::assistant(Some("first".into()))).await.unwrap();
    let lid = appv3_db::codec::api_uuid(&lead.id);
    let get = |tag: Option<HeaderValue>| {
        let mut b = Request::get(format!("/api/agent/{lid}/history")).header(header::ORIGIN, "tauri://localhost");
        if let Some(t) = tag {
            b = b.header(header::IF_NONE_MATCH, t);
        }
        c.send(b.body(Body::empty()).unwrap())
    };

    let (st, h, body) = get(None).await;
    assert_eq!(st, StatusCode::OK);
    assert!(!body.is_empty());
    let tag = h.get(header::ETAG).expect("history carries an ETag").clone();
    assert_eq!(h[header::CACHE_CONTROL], "private, no-cache");
    let exposed = h[header::ACCESS_CONTROL_EXPOSE_HEADERS].to_str().unwrap();
    assert!(exposed.split(',').any(|v| v.trim().eq_ignore_ascii_case("etag")), "{exposed}");

    let (st, h, body) = get(Some(tag.clone())).await;
    assert_eq!(st, StatusCode::NOT_MODIFIED);
    assert!(body.is_empty());
    assert_eq!(h[header::ETAG], tag);

    appv3_db::save_message(pool, &lead.id, appv3_db::NewMessage::assistant(Some("second".into()))).await.unwrap();
    let (st, h, _) = get(Some(tag.clone())).await;
    assert_eq!(st, StatusCode::OK);
    assert_ne!(h[header::ETAG], tag);

    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{lid}"), None).await;
    assert!(st == StatusCode::NO_CONTENT || st == StatusCode::NOT_FOUND, "{st}");
}

/// History leaves a read's text out; opening the call fetches it, from the
/// session or one of its members, by tool-call id.
/// An MCP app's panel: its page loads by a single-use ticket instead of the
/// access key, confined by its own policy, and what it reports for the model
/// waits for the session's next message.
async fn mcp_app_panel_flow(pool: &appv3_db::DbPool, ws: &std::path::Path) {
    let c = Client::new(create_app(AppState { pool: pool.clone() }, Policy { token: Arc::new("tok".into()), ..Policy::from_env() }));
    let session = appv3_db::create_session(pool, appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
    let sid = appv3_db::codec::api_uuid(&session.id);
    let page = "<html><head><script>app()</script></head><body>canvas</body></html>";
    let mut app = json!({
        "server": "canvas", "tool": "exec", "resourceUri": "ui://canvas/app.html", "html": page,
        "resourceMeta": {"ui": {"csp": {"connectDomains": ["https://api.canvas.example"]}}},
    });
    appv3_agent::mcp_apps::store_html(&mut app).await;
    assert!(app.get("html").is_none() && app["html_sha256"].is_string(), "the stored result names the page, it does not hold it: {app}");
    let mut result = appv3_db::NewMessage::tool("call_canvas", "mcp", "drawn");
    result.extra = Some(json!({"mcp_app": app}).as_object().unwrap().clone());
    appv3_db::save_message(pool, &session.id, result).await.unwrap();
    appv3_db::save_message(pool, &session.id, appv3_db::NewMessage::tool("call_plain", "read", "text")).await.unwrap();

    let post = |uri: &'static str, body: Value| {
        let c = &c;
        async move { c.send(Request::post(uri).header("authorization", "Bearer tok").header("content-type", "application/json").body(Body::from(body.to_string())).unwrap()).await }
    };
    let binding = json!({"session_id": sid, "tool_call_id": "call_canvas"});

    // Asking for a page's address needs the access key and a stored app result.
    let (st, _) = c.json("POST", "/api/mcp/app-frames", Some(binding.clone())).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _, _) = post("/api/mcp/app-frames", json!({"session_id": sid, "tool_call_id": "call_plain"})).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _, body) = post("/api/mcp/app-frames", json!({"session_id": sid, "tool_call_id": "call_canvas", "head": "<script>shim()</script>"})).await;
    assert_eq!(st, StatusCode::OK);
    let ticket = serde_json::from_slice::<Value>(&body).unwrap()["ticket"].as_str().unwrap().to_string();

    // The frame loads the page with the ticket alone.
    let (st, h, body) = c.send(Request::get(format!("/api/mcp/app-frames/{ticket}")).body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(String::from_utf8(body).unwrap(), "<html><head><script>shim()</script><script>app()</script></head><body>canvas</body></html>");
    assert_eq!(h.get("content-type").unwrap(), "text/html; charset=utf-8");
    assert_eq!(h.get("cache-control").unwrap(), "no-store");
    let csp = h.get("content-security-policy").unwrap().to_str().unwrap();
    assert!(csp.contains("connect-src https://api.canvas.example;") && csp.ends_with("sandbox allow-scripts allow-forms"), "{csp}");
    assert!(!csp.contains("'self'") && !csp.contains("frame-ancestors"), "{csp}");
    assert!(h.get("x-frame-options").is_none(), "the web UI frames this page from another origin");
    assert_eq!(h.get("x-content-type-options").unwrap(), "nosniff");

    // Once: the address is spent, and nothing else under it is open.
    let (st, _, _) = c.send(Request::get(format!("/api/mcp/app-frames/{ticket}")).body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _, _) = c.send(Request::get("/api/mcp/app-frames/x/y").body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _, _) = c.send(Request::post("/api/mcp/app-frames/x").body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, h, _) = c.send(Request::get("/api/agent/settings").header("authorization", "Bearer tok").body(Body::empty()).unwrap()).await;
    assert_eq!((st, h.get("x-frame-options").unwrap().to_str().unwrap()), (StatusCode::OK, "DENY"), "every other response stays unframeable");

    // The panel's report for the model is bound to the same stored result.
    let report = json!({"session_id": sid, "tool_call_id": "call_canvas", "content": [{"type": "text", "text": "2 shapes"}], "structuredContent": {"canvasId": "c1"}});
    let (st, _) = c.json("POST", "/api/mcp/app-context", Some(report.clone())).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _, _) = post("/api/mcp/app-context", json!({"session_id": sid, "tool_call_id": "call_plain", "content": []})).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _, _) = post("/api/mcp/app-context", report).await;
    assert_eq!(st, StatusCode::OK);
    // It waits in the session's own folder, so it outlives a restart...
    let waiting = appv3_core::settings::settings().data_dir.join("sessions").join(&sid).join("mcp-app-reports.json");
    assert!(std::fs::read_to_string(&waiting).unwrap().contains("2 shapes"));
    let note = appv3_agent::mcp_apps::take_model_context(&session.id).unwrap();
    assert!(note.contains("<mcp_app_context app=\"canvas · exec\">\n2 shapes\n{\"canvasId\":\"c1\"}\n</mcp_app_context>"), "{note}");

    // What the app keeps in its storage comes back with its next page, before the host's scripts.
    let kept = json!({"session_id": sid, "tool_call_id": "call_canvas", "remove": ["old"], "set": {"doc:latest": "3 shapes </script>", "n": 1}});
    let (st, _) = c.json("POST", "/api/mcp/app-storage", Some(kept.clone())).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED);
    let (st, _, _) = post("/api/mcp/app-storage", json!({"session_id": sid, "tool_call_id": "call_plain", "set": {"k": "v"}})).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _, _) = post("/api/mcp/app-storage", kept).await;
    assert_eq!(st, StatusCode::OK);
    let (_, _, body) = post("/api/mcp/app-frames", json!({"session_id": sid, "tool_call_id": "call_canvas", "head": "<script>shim()</script>"})).await;
    let ticket = serde_json::from_slice::<Value>(&body).unwrap()["ticket"].as_str().unwrap().to_string();
    let (_, _, body) = c.send(Request::get(format!("/api/mcp/app-frames/{ticket}")).body(Body::empty()).unwrap()).await;
    assert_eq!(
        String::from_utf8(body).unwrap(),
        "<html><head><script>window.__OA_APP_STORAGE__={\"doc:latest\":\"3 shapes \\u003c/script>\"};</script><script>shim()</script><script>app()</script></head><body>canvas</body></html>"
    );
    appv3_agent::mcp_apps::change_storage("canvas", appv3_agent::mcp_apps::StorageChange { clear: true, ..Default::default() }).await;

    // ...and goes with the session.
    let (st, _, _) = c.send(Request::delete(format!("/api/agent/sessions/{sid}")).header("authorization", "Bearer tok").body(Body::empty()).unwrap()).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    assert!(!waiting.exists());
    assert_eq!(appv3_agent::mcp_apps::take_model_context(&session.id), None);
}

async fn tool_result_on_demand_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    let workspace = ws.display().to_string();
    let lead = appv3_db::create_session(pool, appv3_db::NewSession { workspace: workspace.clone(), ..Default::default() }).await.unwrap();
    let member =
        appv3_db::create_session(pool, appv3_db::NewSession { workspace, parent_session_id: Some(lead.id.clone()), agent_name: Some("explorer".into()), ..Default::default() })
            .await
            .unwrap();
    appv3_db::save_message(pool, &lead.id, appv3_db::NewMessage::tool("call_lead", "read", "[1-1/1]\nlead file")).await.unwrap();
    appv3_db::save_message(pool, &member.id, appv3_db::NewMessage::tool("call_member", "shell", "[Succeeded]\nmember output")).await.unwrap();
    let lid = appv3_db::codec::api_uuid(&lead.id);

    let (st, page) = c.json("GET", &format!("/api/agent/{lid}/history"), None).await;
    assert_eq!(st, StatusCode::OK);
    let row = page["lead"]["messages"].as_array().unwrap().iter().find(|m| m["tool_call_id"] == "call_lead").unwrap().clone();
    assert_eq!((row.get("content"), &row["result_omitted"], &row["result_bytes"]), (None, &json!(true), &json!(17)));

    let (st, body) = c.json("GET", &format!("/api/agent/{lid}/tool-results/call_lead"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body, json!({"tool_call_id": "call_lead", "name": "read", "content": "[1-1/1]\nlead file"}));
    let (st, body) = c.json("GET", &format!("/api/agent/{lid}/tool-results/call_member"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body["content"], "[Succeeded]\nmember output");
    let (st, _) = c.json("GET", &format!("/api/agent/{lid}/tool-results/call_nope"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{lid}"), None).await;
    assert!(st == StatusCode::NO_CONTENT || st == StatusCode::NOT_FOUND, "{st}");
}

/// The folder rules a read's result carries are for the model, not the
/// reader: the endpoint shows the result without them, using the row's own
/// record. A result whose content carries the marker text without the
/// record is shown as it is — nothing is hidden without the record.
async fn tool_result_rules_stripped(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    let lead = appv3_db::create_session(pool, appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
    let rules = "\n\n<project_instructions source=\"crates/AGENTS.md\">\nCrates rule.\n</project_instructions>";
    let mut extra = serde_json::Map::new();
    extra.insert("nested_rules".into(), json!(["crates/AGENTS.md"]));
    extra.insert("nested_rules_bytes".into(), json!(rules.len()));
    appv3_db::save_message(pool, &lead.id, appv3_db::NewMessage { extra: Some(extra), ..appv3_db::NewMessage::tool("call_rules", "read", format!("[1-1/1]\nhello{rules}")) })
        .await
        .unwrap();
    appv3_db::save_message(
        pool,
        &lead.id,
        appv3_db::NewMessage::tool("call_marker", "read", "[1-1/1]\nsee <project_instructions source=\"x/AGENTS.md\">docs</project_instructions> inside"),
    )
    .await
    .unwrap();
    let lid = appv3_db::codec::api_uuid(&lead.id);

    let (st, body) = c.json("GET", &format!("/api/agent/{lid}/tool-results/call_rules"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body["content"], "[1-1/1]\nhello");
    let (st, body) = c.json("GET", &format!("/api/agent/{lid}/tool-results/call_marker"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body["content"], "[1-1/1]\nsee <project_instructions source=\"x/AGENTS.md\">docs</project_instructions> inside");

    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{lid}"), None).await;
    assert!(st == StatusCode::NO_CONTENT || st == StatusCode::NOT_FOUND, "{st}");
}

/// History sends a described shell call without its command; opening the
/// call fetches the full arguments, from the session or one of its members.
async fn tool_arguments_on_demand_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    let workspace = ws.display().to_string();
    let lead = appv3_db::create_session(pool, appv3_db::NewSession { workspace: workspace.clone(), ..Default::default() }).await.unwrap();
    let member =
        appv3_db::create_session(pool, appv3_db::NewSession { workspace, parent_session_id: Some(lead.id.clone()), agent_name: Some("explorer".into()), ..Default::default() })
            .await
            .unwrap();
    let shell = json!({"command": "cargo test --workspace", "description": "Run every test"}).to_string();
    let patch = json!({"patch_text": "*** Begin Patch\n*** Add File: a.txt\n+hi\n*** End Patch"}).to_string();
    let call = |id: &str, name: &str, args: &str| json!([{"id": id, "type": "function", "function": {"name": name, "arguments": args}}]);
    let with_calls = |calls| appv3_db::NewMessage { tool_calls: Some(calls), ..appv3_db::NewMessage::assistant(None) };
    appv3_db::save_message(pool, &lead.id, with_calls(call("call_shell", "shell", &shell))).await.unwrap();
    appv3_db::save_message(pool, &member.id, with_calls(call("call_patch", "patch", &patch))).await.unwrap();
    let lid = appv3_db::codec::api_uuid(&lead.id);

    let (st, page) = c.json("GET", &format!("/api/agent/{lid}/history"), None).await;
    assert_eq!(st, StatusCode::OK);
    let sent = page["lead"]["messages"].as_array().unwrap().iter().find_map(|m| m["tool_calls"].get(0).cloned()).unwrap();
    assert_eq!(sent["function"]["arguments"], r#"{"description":"Run every test"}"#);
    assert_eq!(sent["arguments_bytes"], json!(shell.len()));

    let (st, body) = c.json("GET", &format!("/api/agent/{lid}/tool-calls/call_shell/arguments"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body, json!({"tool_call_id": "call_shell", "name": "shell", "arguments": shell}));
    let (st, body) = c.json("GET", &format!("/api/agent/{lid}/tool-calls/call_patch/arguments"), None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(body["arguments"], json!(patch));
    let (st, _) = c.json("GET", &format!("/api/agent/{lid}/tool-calls/call_nope/arguments"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{lid}"), None).await;
    assert!(st == StatusCode::NO_CONTENT || st == StatusCode::NOT_FOUND, "{st}");
}

/// A reopened session shows its images again: an upload (a new name per
/// upload) is cached outright, a workspace file is revalidated, and an
/// unchanged file answers 304 with no body.
async fn files_revalidate_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    let lead = appv3_db::create_session(pool, appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
    let lid = appv3_db::codec::api_uuid(&lead.id);
    std::fs::create_dir_all(ws.join("uploads")).unwrap();
    std::fs::write(ws.join("uploads/shot.png"), b"png bytes").unwrap();
    std::fs::write(ws.join("chart.png"), b"chart bytes").unwrap();
    let get = |uri: String, etag: Option<String>| async move {
        let mut b = Request::get(uri);
        if let Some(tag) = etag {
            b = b.header("if-none-match", tag);
        }
        c.send(b.body(Body::empty()).unwrap()).await
    };
    for (uri, cache) in [(format!("/api/agent/{lid}/uploads/shot.png"), "private, max-age=31536000, immutable"), (format!("/api/agent/{lid}/media/chart.png"), "private, no-cache")]
    {
        let (st, h, body) = get(uri.clone(), None).await;
        assert_eq!(st, StatusCode::OK, "{uri}");
        assert!(!body.is_empty());
        assert_eq!(h["cache-control"], cache, "{uri}");
        let etag = h["etag"].to_str().unwrap().to_string();
        let (st, h, body) = get(uri.clone(), Some(etag.clone())).await;
        assert_eq!(st, StatusCode::NOT_MODIFIED, "{uri}");
        assert!(body.is_empty());
        assert_eq!((h["etag"].to_str().unwrap(), h["cache-control"].to_str().unwrap()), (etag.as_str(), cache), "{uri}");
        let (st, _, _) = get(uri.clone(), Some("\"other\"".into())).await;
        assert_eq!(st, StatusCode::OK, "a changed file comes back whole: {uri}");
    }
    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{lid}"), None).await;
    assert!(st == StatusCode::NO_CONTENT || st == StatusCode::NOT_FOUND, "{st}");
}

/// The newest page reaches back to the latest prompt the user wrote, so a
/// reopened run shows what it answers. A run longer than the cap comes back
/// as its newest rows plus the prompt, for the client to pin.
async fn history_first_page_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    let workspace = ws.display().to_string();
    let new_session = |parent: Option<String>| {
        let workspace = workspace.clone();
        async move {
            let agent_name = parent.as_ref().map(|_| "explorer".to_string());
            appv3_db::create_session(pool, appv3_db::NewSession { workspace, parent_session_id: parent, agent_name, ..Default::default() }).await.unwrap()
        }
    };
    let steps = |sid: String, n: usize| async move {
        for i in 0..n {
            appv3_db::save_message(pool, &sid, appv3_db::NewMessage::assistant(Some(format!("step {i}")))).await.unwrap();
        }
    };

    let run = new_session(None).await;
    let member = new_session(Some(run.id.clone())).await;
    steps(run.id.clone(), 30).await;
    let prompt = appv3_db::save_message(pool, &run.id, appv3_db::NewMessage::user("fix it")).await.unwrap();
    steps(run.id.clone(), 150).await;
    steps(member.id.clone(), 150).await;
    let rid = appv3_db::codec::api_uuid(&run.id);
    let (st, page) = c.json("GET", &format!("/api/agent/{rid}/history"), None).await;
    assert_eq!(st, StatusCode::OK, "{page}");
    assert_eq!(page["lead"]["messages"].as_array().map(Vec::len), Some(151));
    assert_eq!(page["lead"]["messages"][0]["id"], json!(appv3_db::codec::api_uuid(&prompt.id)));
    assert_eq!(page["has_more"], json!(true));
    assert!(page.get("latest_prompt").is_none(), "the prompt is in the page: {page}");
    assert_eq!(page["members"][0]["messages"], json!([]), "members come without their rows");

    let long = new_session(None).await;
    let prompt = appv3_db::save_message(pool, &long.id, appv3_db::NewMessage::user("keep going")).await.unwrap();
    steps(long.id.clone(), appv3_db::FIRST_PAGE_MAX as usize + 5).await;
    let lid = appv3_db::codec::api_uuid(&long.id);
    let (st, page) = c.json("GET", &format!("/api/agent/{lid}/history"), None).await;
    assert_eq!(st, StatusCode::OK, "{page}");
    assert_eq!(page["lead"]["messages"].as_array().map(Vec::len), Some(appv3_db::FIRST_PAGE_MAX as usize));
    assert_eq!(page["latest_prompt"]["id"], json!(appv3_db::codec::api_uuid(&prompt.id)));
    assert_eq!(page["latest_prompt"]["content"], json!("keep going"));
    let cursor = page["next_cursor"].as_str().expect("older page cursor");
    let (st, older) = c.json("GET", &format!("/api/agent/{lid}/history?before={}", urlencode(cursor)), None).await;
    assert_eq!(st, StatusCode::OK, "{older}");
    assert_eq!(older["lead"]["messages"].as_array().map(Vec::len), Some(6));
    assert!(older.get("latest_prompt").is_none(), "older pages never pin: {older}");

    for id in [&member.id, &run.id, &long.id] {
        let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{}", appv3_db::codec::api_uuid(id)), None).await;
        assert!(st == StatusCode::NO_CONTENT || st == StatusCode::NOT_FOUND, "{st}");
    }
}

async fn tool_result(pool: &appv3_db::DbPool, sid: &str, call: &str) -> String {
    let rows = appv3_db::llm_window_rows(pool, sid, true).await.unwrap();
    rows.iter().find(|r| r.tool_call_id.as_deref() == Some(call)).and_then(|r| r.content.clone()).expect("tool result")
}

async fn wait_idle(sid: &str) {
    if let Some(a) = appv3_agent::manager::find_live_session_serving_session(sid) {
        tokio::time::timeout(std::time::Duration::from_secs(20), a.wait_turn_finished()).await.expect("resumed turn ends");
    }
}

/// Deleting a session in the middle of a turn ends the turn too: left
/// running, it would write the deleted session's snapshots again.
async fn delete_running_session_flow(c: &Client, ws: &std::path::Path) {
    let (st, v) = c.form("/api/agent/chat", &[("message", HOLD), ("workspace", ws.to_str().unwrap())]).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    let sid = v["session_id"].as_str().unwrap().to_string();
    let agent = appv3_agent::manager::find_live_session_serving_session(&sid).expect("the turn is running");
    assert!(agent.is_busy());

    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{sid}"), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    assert!(!agent.is_busy(), "the turn outlived its session");
    assert!(appv3_agent::manager::find_live_session_serving_session(&sid).is_none(), "the deleted session is still loaded");
    assert!(!appv3_agent::snapshot::snapshot_dir(&sid).exists());
}

/// The UI can ask for a session's agents while showing another workspace
/// (it sent the previous chat's id). That must not start the session there,
/// or a later plan approval resumes that copy and runs tools in the wrong repo.
/// Opening a worktree made with `git worktree add`, or a subfolder, files it
/// under its repository in the tree; a worktree gone from disk drops off,
/// keeping its sessions as a former checkout; one git lists but no session
/// opened yet is listed too.
async fn worktree_tree_flow(c: &Client, root: &std::path::Path) {
    let git = |dir: &std::path::Path, args: &[&str]| {
        let o = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
        assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
    };
    let repo = root.join("tree-repo");
    std::fs::create_dir_all(repo.join("web")).unwrap();
    git(&repo, &["init", "-q"]);
    for (k, v) in [("user.name", "t"), ("user.email", "t@t"), ("commit.gpgsign", "false")] {
        git(&repo, &["config", k, v]);
    }
    std::fs::write(repo.join("web/a.txt"), "a\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-qm", "init"]);
    let outside = root.join("tree-repo-fix");
    git(&repo, &["worktree", "add", "-q", "-b", "fix", outside.to_str().unwrap()]);
    let gone = root.join("tree-repo-gone");
    git(&repo, &["worktree", "add", "-q", "-b", "gone", gone.to_str().unwrap()]);
    let path = |p: &std::path::Path| appv3_db::resolve_path(&p.display().to_string());
    for p in [&outside, &repo.join("web"), &gone] {
        let (st, v) = c.json("PATCH", "/api/agent/workspace/visibility", Some(json!({"workspace": path(p), "hidden": false}))).await;
        assert_eq!(st, StatusCode::OK, "{v}");
    }
    let gone_path = path(&gone);
    let (st, s) = c.json("POST", "/api/agent/sessions/resolve", Some(json!({"workspace": gone_path}))).await;
    assert_eq!(st, StatusCode::OK, "{s}");
    std::fs::remove_dir_all(&gone).unwrap();
    let unopened = root.join("tree-repo-new");
    git(&repo, &["worktree", "add", "-q", "-b", "new", unopened.to_str().unwrap()]);
    let (_, v) = c.json("GET", "/api/agent/workspace/tree", None).await;
    let repos = v["repositories"].as_array().unwrap();
    assert!(!repos.iter().any(|r| r["path"] == json!(path(&outside)) || r["path"] == json!(path(&repo.join("web")))), "no repository rows of their own: {v}");
    let r = repos.iter().find(|r| r["path"] == json!(path(&repo))).expect("the repository is listed");
    assert_eq!(r["missing"], json!(false));
    assert_eq!(r["git"], json!(true), "a folder with .git is a Git repository: {v}");
    let wts = r["worktrees"].as_array().unwrap();
    let entry = |p: &std::path::Path| wts.iter().find(|w| w["path"] == json!(path(p))).cloned().unwrap_or_else(|| panic!("{} under the repository: {v}", p.display()));
    assert_eq!(entry(&outside), json!({"path": path(&outside), "name": "tree-repo-fix", "managed": false, "kind": "worktree", "external": true, "missing": false}));
    assert_eq!(entry(&repo.join("web")), json!({"path": path(&repo.join("web")), "name": "web", "managed": false, "kind": "folder", "external": false, "missing": false}));
    assert_eq!(entry(&unopened), json!({"path": path(&unopened), "name": "tree-repo-new", "managed": false, "kind": "worktree", "external": true, "missing": false}));
    assert!(!wts.iter().any(|w| w["path"] == json!(gone_path)), "a worktree gone from disk drops off: {v}");
    assert_eq!(r["former_checkouts"], json!([{"path": gone_path, "name": "tree-repo-gone"}]), "its session stays with the repository: {v}");
}

async fn workspace_isolation_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path, other: &std::path::Path) {
    use appv3_agent::manager;
    use appv3_agent::plan::{self, PlanChange, PlanTarget};
    std::fs::create_dir_all(other).unwrap();
    let ws_a = manager::validate_workspace(&ws.display().to_string(), true).unwrap();
    let ws_b = manager::validate_workspace(&other.display().to_string(), true).unwrap();
    let new = appv3_db::NewSession { workspace: ws_a.clone(), ..Default::default() };
    let sid = appv3_db::codec::api_uuid(&appv3_db::create_session(pool, new).await.unwrap().id);
    let serving = || manager::all_sessions().iter().filter(|s| s.session_id() == sid).map(|s| s.workspace()).collect::<Vec<_>>();

    let (st, v) = c.json("GET", &format!("/api/agent/agents?workspace={}&session_id={sid}", urlencode(&ws_a)), None).await;
    assert_eq!((st, v["workspace"].as_str()), (StatusCode::OK, Some(ws_a.as_str())), "{v}");
    let (st, v) = c.json("GET", &format!("/api/agent/agents?workspace={}&session_id={sid}", urlencode(&ws_b)), None).await;
    assert_eq!((st, v["workspace"].as_str()), (StatusCode::OK, Some(ws_b.as_str())), "the registry still answers for b: {v}");
    assert_eq!(serving(), vec![ws_a.clone()], "no session for {sid} may start in b");

    let dir = appv3_tools::paths::session_artifacts_dir(Some(&sid));
    plan::save_agent(&dir, PlanTarget::Workspace { root: ws, session_id: &sid }, PlanChange::Write("# Isolate")).unwrap();
    plan::submit(&dir, 1);
    let (st, v) = c.json("POST", &format!("/api/agent/sessions/{sid}/plan/approve"), Some(json!({"revision": 1}))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    wait_idle(&sid).await;
    assert_eq!(manager::find_live_session_serving_session(&sid).expect("live").workspace(), ws_a, "plan approval ran outside a");
    assert_eq!(serving(), vec![ws_a], "exactly one session serves {sid}");
    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{sid}"), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
}

/// What a session whose turn ended still waits for: the
/// sessions in other workspaces that owe it a reply, each with where it runs
/// and whether it works or needs the user.
async fn waiting_flow(c: &Client, pool: &appv3_db::DbPool) {
    let new = |ws: &str, title: &str| appv3_db::NewSession { workspace: ws.into(), title: Some(title.into()), ..Default::default() };
    let lead = appv3_db::create_session(pool, new("/r/waiting-app", "Orders API")).await.unwrap();
    let target = appv3_db::create_session(pool, new("/r/waiting-infra", "Orders table")).await.unwrap();
    let id = |s: &appv3_db::ChatSession| appv3_db::codec::api_uuid(&s.id);
    let uri = format!("/api/agent/sessions/{}/waiting", id(&lead));

    let (st, v) = c.json("GET", &uri, None).await;
    assert_eq!((st, &v), (StatusCode::OK, &json!({"items": []})), "nothing owed");

    let mut extra = serde_json::Map::new();
    extra.insert("sent_from".into(), json!({"session_id": id(&lead), "reply": true, "hops": 1}));
    appv3_db::save_message(pool, &target.id, appv3_db::NewMessage { extra: Some(extra), ..appv3_db::NewMessage::user("Create the table.") }).await.unwrap();
    appv3_agent::delegation::link(pool, &lead.id, &target.id, true).await.unwrap();
    let (st, v) = c.json("GET", &uri, None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(
        v,
        json!({"items": [{"kind": "session", "session_id": id(&target), "title": "Orders table", "label": "agent#1", "task": "Create the table.", "workspace": "/r/waiting-infra", "state": "idle"}]}),
        "{v}"
    );
    // The list names it on the session row too, as before.
    let (_, list) = c.json("GET", "/api/agent/sessions?active=true", None).await;
    assert!(list["data"].as_array().unwrap().iter().any(|r| r["id"] == json!(id(&lead)) && r["background_work"] == json!(true)), "{list}");
    // Owed a reply, with no turn of its own: it waits, and every list says so.
    assert!(list["data"].as_array().unwrap().iter().any(|r| r["id"] == json!(id(&lead)) && r["activity"] == json!("waiting")), "{list}");

    // A session that was deleted answers nobody: the lead stops waiting.
    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{}", id(&target)), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (_, v) = c.json("GET", &uri, None).await;
    assert_eq!(v, json!({"items": []}), "{v}");
    let (_, list) = c.json("GET", "/api/agent/sessions?active=true", None).await;
    assert!(list["data"].as_array().unwrap().iter().all(|r| r["id"] != json!(id(&lead))), "{list}");
    let (_, detail) = c.json("GET", &format!("/api/agent/sessions/{}", id(&lead)), None).await;
    assert_eq!(detail["activity"], json!("idle"), "{detail}");
    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{}", id(&lead)), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);

    let (st, _) = c.json("GET", "/api/agent/sessions/not-a-uuid/waiting", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
}

/// Background `shell` commands on a session: the waiting list
/// names each one still running, the row is flagged only for one the session
/// waits for, one can be stopped by its number, and deleting the session
/// ends the rest.
#[cfg(unix)]
async fn background_commands_flow(c: &Client, pool: &appv3_db::DbPool) {
    use appv3_tools::jobs;
    let lead = appv3_db::create_session(pool, appv3_db::NewSession { workspace: "/r/commands".into(), title: Some("Build".into()), ..Default::default() }).await.unwrap();
    let sid = appv3_db::codec::api_uuid(&lead.id);
    let dir = appv3_core::settings::settings().data_dir.join("sessions").join(&sid).join(jobs::DIR);
    let start = |command: &'static str, description: &'static str, wait: bool| {
        let mut cmd = tokio::process::Command::new("sh"); // posix-only: this flow is unix-only
        cmd.args(["-c", command]).stdin(std::process::Stdio::null()).process_group(0);
        jobs::start(cmd, jobs::Start { session_id: &sid, dir: dir.clone(), command, description, wait, reports: true, check_in: None }).unwrap()
    };
    let server = start("sleep 600", "", false);
    let build = start("sleep 601", "run the build", true);
    let uri = format!("/api/agent/sessions/{sid}/waiting");

    // A command's output, read as it grows: the end first, then from an offset.
    let printer = start("printf 'one\\ntwo\\npart'; sleep 600", "printer", false);
    let out = |n: u64, from: &str| format!("/api/agent/sessions/{sid}/commands/{n}/output{from}");
    let mut v = Value::Null;
    for _ in 0..100 {
        v = c.json("GET", &out(printer.number, ""), None).await.1;
        if v["output"]["text"] == json!("one\ntwo\n") {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(
        (&v["running"], &v["outcome"], &v["description"], &v["waited"], &v["output"]["text"], &v["output"]["next"], &v["output"]["earlier_hidden"]),
        (&json!(true), &Value::Null, &json!("printer"), &json!(false), &json!("one\ntwo\n"), &json!(8), &json!(false)),
        "a running command's read ends after its last full line: {v}"
    );
    let (st, _) = c.json("POST", &format!("/api/agent/sessions/{sid}/commands/{}/stop", printer.number), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (st, v) = c.json("GET", &out(printer.number, "?from=8"), None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((&v["running"], &v["outcome"]["end"], &v["output"]["text"], &v["output"]["from"]), (&json!(false), &json!("stopped_by_user"), &json!("part"), &json!(8)), "{v}");
    let (st, v) = c.json("GET", &out(999, ""), None).await;
    assert_eq!((st, v), (StatusCode::NOT_FOUND, json!({"detail": "No such command in this session."})));
    let (st, _) = c.json("GET", &out(printer.number, "?from=-1"), None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let (st, _) = c.json("GET", &format!("/api/agent/sessions/{sid}/commands/abc/output"), None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);

    let (st, v) = c.json("GET", &uri, None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let item = |job: &jobs::Job, title: Value| json!({"kind": "command", "session_id": sid, "number": job.number, "title": title, "label": job.command, "workspace": "", "state": "working", "waited": job.wait, "started_at": job.started_at});
    assert_eq!(v, json!({"items": [item(&server, Value::Null), item(&build, json!("run the build"))]}), "{v}");
    let active = || async {
        c.json("GET", "/api/agent/sessions?active=true", None).await.1["data"].as_array().unwrap().iter().any(|r| r["id"] == json!(sid) && r["background_work"] == json!(true))
    };
    assert!(active().await, "a session that waits for a command is on the active list");
    // The final answer is in, but the build it waits for still runs: `waiting`.
    let row_activity = || async {
        let (_, list) = c.json("GET", "/api/agent/sessions?workspace=/r/commands", None).await;
        list["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(sid)).map(|r| r["activity"].clone())
    };
    assert_eq!(row_activity().await, Some(json!("waiting")));
    assert_eq!(c.json("GET", &format!("/api/agent/sessions/{sid}"), None).await.1["activity"], json!("waiting"));

    // Stop one by its number; a number that is not running is a 404.
    let stop = |n: u64| format!("/api/agent/sessions/{sid}/commands/{n}/stop");
    let (st, _) = c.json("POST", &stop(build.number), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (st, v) = c.json("POST", &stop(build.number), None).await;
    assert_eq!((st, v), (StatusCode::NOT_FOUND, json!({"detail": "The command is not running."})));
    let (st, _) = c.json("POST", &format!("/api/agent/sessions/{sid}/commands/abc/stop"), None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
    let (_, v) = c.json("GET", &uri, None).await;
    assert_eq!(v, json!({"items": [item(&server, Value::Null)]}), "{v}");
    // The stopped build's end report is in flight until its row is saved,
    // and the session rightly waits for it until then: wait for it to land.
    let mut settled = (true, None);
    for _ in 0..100 {
        settled = (active().await, row_activity().await);
        if settled == (false, Some(json!("idle"))) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(!settled.0, "a server alone does not keep a session on the active list");
    assert_eq!(settled.1, Some(json!("idle")), "nobody waits for a server");

    // Deleting the session ends what is left.
    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{sid}"), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    assert!(jobs::running(&sid).is_empty(), "a deleted session left a command running");
    assert!(!dir.exists(), "the session's logs outlived it");
}

/// Sessions a workspace send started: each is a row of its own
/// workspace's list and names its sender (`sent_from`), in the list and in its
/// detail. Nothing nests under the sender.
async fn linked_sessions_flow(c: &Client, pool: &appv3_db::DbPool) {
    let new = |ws: &str, title: &str| appv3_db::NewSession { workspace: ws.into(), title: Some(title.into()), ..Default::default() };
    let app = appv3_db::create_session(pool, new("/r/linked-app", "Orders API")).await.unwrap();
    let infra = appv3_db::create_session(pool, new("/r/linked-infra", "Orders table")).await.unwrap();
    let seed = appv3_db::create_session(pool, new("/r/linked-web", "Seed data")).await.unwrap();
    appv3_db::set_sent_from_session(pool, &infra.id, &app.id).await.unwrap();
    appv3_db::set_sent_from_session(pool, &seed.id, &infra.id).await.unwrap();
    let id = |s: &appv3_db::ChatSession| appv3_db::codec::api_uuid(&s.id);
    let enc = |p: &str| form_urlencoded::byte_serialize(p.as_bytes()).collect::<String>();

    let (st, v) = c.json("GET", &format!("/api/agent/sessions?workspaces={}", enc("/r/linked-app")), None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["data"].as_array().unwrap().len(), 1, "{v}");
    let row = &v["data"][0];
    assert_eq!(row["id"], json!(id(&app)), "{v}");
    assert!(row.get("sent_from").is_none() && row.get("linked_sessions").is_none(), "{v}");

    let (_, v) = c.json("GET", &format!("/api/agent/sessions?workspaces={}", enc("/r/linked-infra")), None).await;
    let row = &v["data"][0];
    assert_eq!(row["sent_from"], json!({"session_id": id(&app), "workspace": "/r/linked-app", "title": "Orders API"}), "{v}");
    assert!(row.get("linked_sessions").is_none(), "{v}");

    let (_, v) = c.json("GET", &format!("/api/agent/sessions/{}", id(&infra)), None).await;
    assert_eq!(v["sent_from"]["session_id"], json!(id(&app)), "{v}");
    // The chat view reads its sender from the history it opens with.
    let (st, v) = c.json("GET", &format!("/api/agent/{}/history", id(&infra)), None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["lead"]["sent_from"], json!({"session_id": id(&app), "workspace": "/r/linked-app", "title": "Orders API"}), "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/{}/history", id(&app)), None).await;
    assert!(v["lead"].get("sent_from").is_none(), "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/sessions/{}", id(&app)), None).await;
    assert!(v.get("sent_from").is_none() && v.get("linked_sessions").is_none(), "{v}");

    // Deleting the sender leaves the started session where it is, unlinked.
    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{}", id(&app)), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (_, v) = c.json("GET", &format!("/api/agent/sessions?workspaces={}", enc("/r/linked-infra")), None).await;
    assert_eq!(v["data"][0]["id"], json!(id(&infra)), "{v}");
    assert!(v["data"][0].get("sent_from").is_none(), "{v}");
}

async fn plan_review_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    use appv3_agent::plan::{self, PlanChange, PlanTarget};
    let new = appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() };
    let psid = appv3_db::codec::api_uuid(&appv3_db::create_session(pool, new).await.unwrap().id);
    let dir = appv3_tools::paths::session_artifacts_dir(Some(&psid));
    let saved = plan::save_agent(&dir, PlanTarget::Workspace { root: ws, session_id: &psid }, PlanChange::Write("# Ship it\n1. Build")).unwrap();
    let plan_uri = format!("/api/agent/sessions/{psid}/plan");
    let (st, v) = c.json("GET", &plan_uri, None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!((v["plan"]["revision"].clone(), v["plan"]["approved_revision"].clone()), (json!(1), Value::Null), "{v}");
    let rel = v["plan"]["workspace_path"].as_str().unwrap_or_default();
    assert!(rel.starts_with(".agents/plans/ship-it-") && rel.ends_with(".md"), "{v}");
    assert_eq!(v["plan"]["path"], json!(saved.doc.path.display().to_string()));

    // ── submitted outside the tool (as an older version left it): the
    //    plan waits for the user with no question holding the turn ───────
    plan::submit(&dir, 1);
    let (_, v) = c.json("GET", &plan_uri, None).await;
    assert_eq!(v["plan"]["review"], json!({"state": "in_review", "revision": 1}), "{v}");
    let (_, v) = c.json("GET", &format!("/api/agent/{psid}/question"), None).await;
    assert_eq!(v, json!({"question": null}));
    let (_, v) = c.json("GET", "/api/agent/sessions?limit=50", None).await;
    let row = v["data"].as_array().unwrap().iter().find(|s| s["id"] == psid.as_str()).cloned().expect("listed");
    assert_eq!((row["plan_review"].clone(), row["needs_input"].clone(), row["activity"].clone()), (json!(true), json!(true), json!("needs_input")), "{row}");

    // The user edits the plan file in an editor; it stays in review.
    std::fs::write(&saved.doc.path, "# Ship it\n1. Build\n2. Test\n").unwrap();
    let (st, v) = c.json("GET", &plan_uri, None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["plan"]["revision"].clone(), v["plan"]["review"]["state"].clone()), (json!(2), json!("in_review")), "{v}");

    // ── approval: a user message that starts the turn ────────────────────
    let approve_uri = format!("/api/agent/sessions/{psid}/plan/approve");
    let (st, v) = c.json("POST", &approve_uri, Some(json!({}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", &approve_uri, Some(json!({"revision": 1}))).await;
    assert_eq!((st, v), (StatusCode::CONFLICT, json!({"detail": "The plan is at revision 2 now; review that revision."})));
    let (st, v) = c.json("POST", &approve_uri, Some(json!({"revision": 2}))).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    wait_idle(&psid).await;
    let (_, v) = c.json("GET", &plan_uri, None).await;
    assert_eq!((v["plan"]["approved_revision"].clone(), v["plan"]["review"]["state"].clone()), (json!(2), json!("approved")), "{v}");
    let (st, _) = c.json("POST", &approve_uri, Some(json!({"revision": 2}))).await;
    assert_eq!(st, StatusCode::CONFLICT, "approved once");
    let (_, v) = c.json("GET", &format!("/api/agent/{psid}/history"), None).await;
    let approval = v["lead"]["messages"].as_array().unwrap().iter().find(|m| m["extra"]["plan_decision"].is_object()).cloned().expect("the approval message");
    assert_eq!((approval["role"].clone(), approval["extra"]["plan_decision"].clone()), (json!("user"), json!({"decision": "approve", "revision": 2})), "{approval}");
    assert!(approval["content"].as_str().unwrap().starts_with("Approved plan revision 2. Implement the plan in"), "{approval}");

    // ── comments from the chat send the plan back ────────────────────────
    plan::submit(&dir, 2);
    let ws_s = ws.display().to_string();
    let comments = "<plan-comments revision=\"2\">\n**Comment 1**\n> 1. Build\n\nSplit step 2.\n</plan-comments>";
    let (st, v) = c.form("/api/agent/chat", &[("workspace", ws_s.as_str()), ("session_id", psid.as_str()), ("message", comments)]).await;
    assert_eq!(st, StatusCode::ACCEPTED, "{v}");
    wait_idle(&psid).await;
    let (_, v) = c.json("GET", &plan_uri, None).await;
    assert_eq!(v["plan"]["review"], json!({"state": "changes_requested", "revision": 2}), "{v}");

    // ── every revision is kept for a diff ────────────────────────────────
    let (st, v) = c.json("GET", &format!("{plan_uri}/revisions"), None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["current"], json!(2), "{v}");
    let kept: Vec<Value> = v["revisions"].as_array().unwrap().iter().map(|r| json!([r["revision"], r["author"], r["submitted"], r["approved"]])).collect();
    assert_eq!(kept, vec![json!([1, "agent", true, false]), json!([2, "outside", true, true])], "{v}");
    let (st, v) = c.json("GET", &format!("{plan_uri}/revisions/1"), None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"revision": 1, "content": "# Ship it\n1. Build"})));
    let (st, _) = c.json("GET", &format!("{plan_uri}/revisions/9"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = c.json("GET", &format!("{plan_uri}/revisions/x"), None).await;
    assert_eq!(st, StatusCode::BAD_REQUEST);

    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{psid}"), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
}

/// A confirmation card (`appv3_agent::confirm`) answered through the route:
/// only Apply changes anything, and only once.
async fn confirm_change_flow(c: &Client, pool: &appv3_db::DbPool, ws: &std::path::Path) {
    use appv3_agent::confirm;
    let base = ws.parent().unwrap().join("confirm-repos");
    let mut repos = vec![];
    for name in ["front", "back"] {
        let p = base.join(name);
        std::fs::create_dir_all(&p).unwrap();
        let p = appv3_db::resolve_path(&p.display().to_string());
        appv3_db::upsert_coding_workspace(pool, &p, "repo", None, None, false, false).await.unwrap();
        repos.push(p);
    }
    let csid = appv3_db::codec::api_uuid(&appv3_db::create_session(pool, appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() }).await.unwrap().id);
    let open = |call: &'static str| {
        let repo = repos[0].clone();
        let csid = csid.clone();
        async move {
            let tool_calls = json!([{"id": call, "type": "function", "function": {"name": "team", "arguments": "{\"action\": \"set_groups\"}"}}]);
            appv3_db::save_message(pool, &csid, appv3_db::NewMessage { tool_calls: Some(tool_calls), ..appv3_db::NewMessage::assistant(None) }).await.unwrap();
            let p = appv3_agent::workspace_groups::propose(pool, &repo, &["duo".into()], &[], None).await.unwrap().expect("a change");
            let q = appv3_db::create_pending_question_with(pool, &csid, call, "team", &confirm::payload(&p)).await.unwrap();
            appv3_db::codec::api_uuid(&q.id)
        }
    };
    let in_duo = || async { appv3_db::list_group_memberships(pool).await.unwrap().iter().any(|(_, p)| *p == repos[0]) };

    let qid = open("call-confirm-1").await;
    let (_, v) = c.json("GET", &format!("/api/agent/{csid}/question"), None).await;
    assert_eq!(v["question"]["kind"], json!("confirm_change"), "{v}");
    assert!(v["question"].get("expires_at").is_none(), "a confirmation waits for the person: {v}");
    let answer_uri = format!("/api/agent/{csid}/question/{qid}/answer");
    let (st, v) = c.json("POST", &answer_uri, Some(json!({"answers": [["Apply", "Cancel"]]}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", &answer_uri, Some(json!({"answers": [["Cancel"]]}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(!in_duo().await, "Cancel changed the groups");
    assert!(tool_result(pool, &csid, "call-confirm-1").await.starts_with("The human cancelled the change"));
    wait_idle(&csid).await;

    let qid = open("call-confirm-2").await;
    let answer_uri = format!("/api/agent/{csid}/question/{qid}/answer");
    let (st, v) = c.json("POST", &answer_uri, Some(json!({"answers": [["Apply"]]}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert!(in_duo().await, "Apply did not change the groups");
    let result = tool_result(pool, &csid, "call-confirm-2").await;
    assert_eq!(
        result,
        "The human applied the change. 'front' is now in groups: duo. It shares a group with no other repository: to put another repository in it, call team(action='set_groups') again with that repository as workspace."
    );
    let (st, _) = c.json("POST", &answer_uri, Some(json!({"answers": [["Apply"]]}))).await;
    assert_eq!(st, StatusCode::CONFLICT);
    wait_idle(&csid).await;
    let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{csid}"), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
}

/// `/btw` side questions: streamed, listed beside the session, never in its
/// history. Leaves one behind so deleting the session must remove it.
async fn side_question_flow(c: &Client, pool: &appv3_db::DbPool, sid: &str) {
    wait_idle(sid).await;
    let uri = format!("/api/agent/sessions/{sid}/btw");
    let messages =
        || async { sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM session_messages WHERE session_id = ?").bind(appv3_db::codec::db_id(sid)).fetch_one(pool).await.unwrap() };
    let before = messages().await;

    let (st, v) = c.json("POST", &uri, Some(json!({"question": "   "}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", &uri, Some(json!({}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let missing = uuid::Uuid::now_v7();
    let (st, _) = c.json("POST", &format!("/api/agent/sessions/{missing}/btw"), Some(json!({"question": "q"}))).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = c.json("GET", &format!("/api/agent/sessions/{missing}/btw/count"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    let ask = |q: &str| Request::post(&uri).header("content-type", "application/json").body(Body::from(json!({"question": q}).to_string())).unwrap();
    let (st, h, raw) = tokio::time::timeout(std::time::Duration::from_secs(20), c.send(ask("what did you say?"))).await.expect("side question ends");
    assert_eq!(st, StatusCode::OK, "{}", String::from_utf8_lossy(&raw));
    assert!(h.get("content-type").unwrap().to_str().unwrap().starts_with("text/event-stream"));
    let events = sse_events(&raw);
    let names: Vec<&str> = events.iter().map(|(e, _)| e.as_str()).collect();
    assert_eq!((names.first(), names.last()), (Some(&"btw_start"), Some(&"btw_done")), "{names:?}");
    assert!(names.contains(&"btw_delta"), "{names:?}");
    let (_, done) = events.last().unwrap();
    assert_eq!(done["answer"], "Hello from mock.");
    let id = done["id"].as_str().unwrap().to_string();

    let (st, v) = c.json("GET", &uri, None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["total"], 1);
    let item = &v["items"][0];
    assert_eq!((item["id"].as_str(), item["question"].as_str(), item["status"].as_str()), (Some(id.as_str()), Some("what did you say?"), Some("done")), "{v}");
    assert_eq!(item["answer"], "Hello from mock.");
    let (_, v) = c.json("GET", &format!("{uri}/count"), None).await;
    assert_eq!(v, json!({"total": 1}));
    let (st, _) = c.json("POST", &format!("{uri}/{id}/stop"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "a finished side question is not running");
    assert_eq!(messages().await, before, "side question entered the history");

    let (st, _) = c.json("DELETE", &uri, None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (_, v) = c.json("GET", &format!("{uri}/count"), None).await;
    assert_eq!(v, json!({"total": 0}));

    let (st, _, _) = tokio::time::timeout(std::time::Duration::from_secs(20), c.send(ask("again?"))).await.expect("side question ends");
    assert_eq!(st, StatusCode::OK);
    assert_eq!(appv3_db::count_side_questions(pool, sid).await.unwrap(), 1);
}

/// The workspace pickers, `POST /sessions/resolve` and a session's team
/// listing: their status codes and bodies as they are.
async fn workspace_picker_and_resolve_flow(c: &Client, pool: &appv3_db::DbPool, root: &std::path::Path) {
    let ws = root.join("picker-ws");
    for d in ["Beta", "alpha", ".hidden"] {
        std::fs::create_dir_all(ws.join(d)).unwrap();
    }
    std::fs::write(ws.join("file.txt"), "x").unwrap();
    let enc = |p: &str| form_urlencoded::byte_serialize(p.as_bytes()).collect::<String>();
    let raw = ws.display().to_string();
    let canon = appv3_db::resolve_path(&raw);

    let (st, v) = c.json("GET", &format!("/api/agent/workspace/validate?workspace={}", enc(&raw)), None).await;
    assert_eq!((st, v), (StatusCode::OK, json!({"workspace": canon})));
    let (st, v) = c.json("GET", &format!("/api/agent/workspace/validate?workspace={}", enc(&format!("{raw}/missing"))), None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("GET", "/api/agent/workspace/validate?workspace=%2Fetc", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("GET", "/api/agent/workspace/validate", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");

    // Directories only, hidden ones left out, sorted case-insensitively.
    let (st, v) = c.json("GET", &format!("/api/agent/workspace/browse?path={}", enc(&raw)), None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let parent = std::path::Path::new(&canon).parent().unwrap().display().to_string();
    let dir = |n: &str| json!({"name": n, "path": std::path::Path::new(&canon).join(n).display().to_string()});
    assert_eq!(v, json!({"path": canon, "parent": parent, "directories": [dir("alpha"), dir("Beta")]}));
    let (st, v) = c.json("GET", &format!("/api/agent/workspace/browse?path={}", enc(&format!("{raw}/file.txt"))), None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");

    // `resolve` returns the workspace's latest session, or creates one.
    let resolve = "/api/agent/sessions/resolve";
    let (st, v) = c.json("POST", resolve, Some(json!({}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["type"], "missing", "{v}");
    let (st, v) = c.json("POST", resolve, Some(json!({"workspace": ""}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    assert_eq!(v["detail"][0]["type"], "string_too_short", "{v}");
    let (st, v) = c.json("POST", resolve, Some(json!([]))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", resolve, Some(json!({"workspace": format!("{raw}/missing")}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{v}");
    let (st, v) = c.json("POST", resolve, Some(json!({"workspace": raw, "worktree_name": "x"}))).await;
    assert_eq!((st, v), (StatusCode::UNPROCESSABLE_ENTITY, json!({"detail": "worktree_from and worktree_name are required for worktree sessions."})));
    let (st, first) = c.json("POST", resolve, Some(json!({"workspace": raw}))).await;
    assert_eq!(st, StatusCode::OK, "{first}");
    assert_eq!((first["created"].clone(), first["workspace"].clone(), first["agent_name"].clone()), (json!(true), json!(canon), json!("code")), "{first}");
    let (st, again) = c.json("POST", resolve, Some(json!({"workspace": raw}))).await;
    assert_eq!(st, StatusCode::OK, "{again}");
    assert_eq!((again["created"].clone(), again["id"].clone()), (json!(false), first["id"].clone()), "{again}");
    let (st, fresh) = c.json("POST", resolve, Some(json!({"workspace": raw, "create": true}))).await;
    assert_eq!(st, StatusCode::OK, "{fresh}");
    assert_eq!(fresh["created"], json!(true), "{fresh}");
    assert_ne!(fresh["id"], first["id"]);
    let (_, tree) = c.json("GET", "/api/agent/workspace/tree", None).await;
    assert!(tree["repositories"].as_array().unwrap().iter().any(|r| r["path"] == json!(canon)), "resolve registers the workspace: {tree}");

    // A session's team, from its delegation links.
    let lead = fresh["id"].as_str().unwrap().to_string();
    let lead_row = appv3_db::get_session(pool, &lead).await.unwrap().unwrap();
    let member = appv3_db::create_session(
        pool,
        appv3_db::NewSession { workspace: canon.clone(), parent_session_id: Some(lead_row.id.clone()), agent_name: Some("agent#1".into()), ..Default::default() },
    )
    .await
    .unwrap();
    appv3_agent::delegation::state::open(pool, &lead_row.id, &member.id, "agent#1", true).await.unwrap();
    let (st, v) = c.json("GET", &format!("/api/agent/sessions/{lead}/team"), None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    let m = &v["team"][0];
    assert_eq!(v["team"].as_array().map(Vec::len), Some(1), "{v}");
    assert!(m.get("profile").is_none(), "agent profiles are gone: {v}");
    assert_eq!(
        (m["handle"].clone(), m["session_id"].clone(), m["status"].clone(), m["running"].clone(), m["workspace"].clone()),
        (json!("agent#1"), json!(appv3_db::codec::api_uuid(&member.id)), json!("working"), json!(false), json!(canon)),
        "{v}"
    );
    let (st, _) = c.json("GET", "/api/agent/sessions/not-a-uuid/team", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);

    for id in [first["id"].as_str().unwrap(), lead.as_str()] {
        let (st, _) = c.json("DELETE", &format!("/api/agent/sessions/{id}"), None).await;
        assert_eq!(st, StatusCode::NO_CONTENT);
    }
    appv3_db::hide_coding_workspace(pool, &canon).await.unwrap();
}
