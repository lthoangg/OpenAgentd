//! Plugin API 1: what a plugin folder adds to the app (palette commands, a
//! dock panel, a settings page), served over HTTP and updated on reload.
//!
//! Settings, the kernel and the plugin registry are process-global, so this
//! file is its own test binary and its tests run one at a time.

use appv3_api::{create_app, AppState, ConnInfo, Policy};
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{HeaderMap, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;
use tower::ServiceExt;

struct Env {
    root: tempfile::TempDir,
    plugins: PathBuf,
    app: Router,
}

async fn env() -> &'static Env {
    static ENV: tokio::sync::OnceCell<Env> = tokio::sync::OnceCell::const_new();
    ENV.get_or_init(|| async {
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
        for k in ["OPENAGENTD_DESKTOP_TOKEN", "OPENAGENTD_ACCESS_KEY", "DATABASE_URL", "OPENAGENTD_DATABASE_URL", "OPENAGENTD_FS_WATCH"] {
            std::env::remove_var(k);
        }
        std::fs::create_dir_all(r.join("plugins")).unwrap();
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        let s = appv3_core::settings();
        std::fs::create_dir_all(s.database_path.parent().unwrap()).unwrap();
        let pool = appv3_db::create_pool(&s.database_path).await.unwrap();
        appv3_db::migrations::run_migrations(&pool).await.unwrap();
        let app = create_app(AppState { pool }, Policy::from_env());
        Env { plugins: r.join("plugins"), root, app }
    })
    .await
}

fn serial() -> &'static tokio::sync::Mutex<()> {
    static M: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    M.get_or_init(Default::default)
}

impl Env {
    async fn raw(&self, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, HeaderMap, String) {
        let mut req = Request::builder().method(method).uri(uri);
        if body.is_some() {
            req = req.header("content-type", "application/json");
        }
        let mut req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
        let local: SocketAddr = "127.0.0.1:8000".parse().unwrap();
        req.extensions_mut().insert(ConnectInfo(ConnInfo { local: Some(local), remote: Some("127.0.0.1:50000".parse().unwrap()) }));
        let resp = self.app.clone().oneshot(req).await.unwrap();
        let (parts, body) = resp.into_parts();
        let bytes = tokio::time::timeout(Duration::from_secs(20), body.collect()).await.expect("response body ended").unwrap().to_bytes();
        (parts.status, parts.headers, String::from_utf8_lossy(&bytes).into_owned())
    }

    async fn call(&self, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let (status, _, text) = self.raw(method, uri, body).await;
        (status, serde_json::from_str(&text).unwrap_or(Value::Null))
    }

    async fn fresh(&self) {
        for e in std::fs::read_dir(&self.plugins).unwrap().flatten() {
            std::fs::remove_dir_all(e.path()).unwrap();
        }
        let _ = std::fs::remove_dir_all(self.root.path().join("config/plugin-settings"));
        let _ = std::fs::remove_file(self.root.path().join("config/plugins.json"));
        appv3_api::plugins::reload().await;
    }
}

fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

fn manifest(ext: Value) -> String {
    json!({"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "release-notes", "extensions": {"dev.openagentd": ext}}).to_string()
}

fn contributes() -> Value {
    json!({
        "api": 1,
        "contributes": {
            "commands": [{"id": "draft", "title": "Draft release notes", "keywords": ["changelog"], "run": "draftNotes"}],
            "panels": [{"id": "notes", "title": "Release notes", "icon": "scroll-text", "entry": "panels/notes.html", "csp": {"connectDomains": ["https://api.github.com"]}}],
            "settings": {"type": "object", "properties": {
                "repo": {"type": "string", "title": "Repository", "default": "acme/default"},
                "token": {"type": "string", "title": "GitHub token", "format": "secret"}}}
        }
    })
}

const CODE: &str = r#"import { defineTool, settings } from "openagentd";
export default {
  tools: [
    defineTool({ name: "repo", description: "The configured repository.", readOnly: true, input: { type: "object", properties: {} },
                 run: () => String(settings().repo) }),
    defineTool({ name: "boom", description: "Fails.", input: { type: "object", properties: {} }, run: () => { throw new Error("no notes yet"); } }),
  ],
  commands: {
    draftNotes(ctx: any) {
      ctx.toast(`Drafting ${ctx.settings.repo}`, "success");
      ctx.openPanel("notes");
      return { hasToken: Boolean(ctx.settings.token) };
    },
  },
};
"#;

fn release_notes(e: &Env) -> PathBuf {
    let dir = e.plugins.join("release-notes");
    write(&dir.join("plugin.json"), &manifest(contributes()));
    write(&dir.join("dev.openagentd/plugin.ts"), CODE);
    write(&dir.join("dev.openagentd/panels/notes.html"), "<!doctype html><html><head><title>Notes</title></head><body>Release notes</body></html>");
    dir
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_plugin_adds_a_command_a_panel_and_settings_that_follow_reload() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    let dir = release_notes(e);
    let (st, list) = e.call("POST", "/api/plugins/reload", None).await;
    assert_eq!(st, StatusCode::OK);
    let bundle = list["bundles"].as_array().unwrap().iter().find(|b| b["name"] == "release-notes").unwrap().clone();
    assert_eq!((bundle["state"].as_str(), bundle["api"].as_u64()), (Some("running"), Some(1)), "{bundle}");
    assert_eq!(bundle["contributes"], json!({"commands": 1, "panels": 1, "settings": true}));
    assert_eq!(bundle["warnings"], json!([]), "{bundle}");

    let (_, c) = e.call("GET", "/api/plugins/contributions", None).await;
    assert_eq!(
        c,
        json!({"api": appv3_plugins::PLUGIN_API, "plugins": [{
            "plugin": "release-notes", "description": null,
            "commands": [{"id": "draft", "title": "Draft release notes", "keywords": ["changelog"]}],
            "panels": [{"id": "notes", "title": "Release notes", "icon": "scroll-text"}],
            "settings": true,
        }]})
    );

    // Settings: defaults until saved; a secret is write-only and kept when left out.
    let (st, s) = e.call("GET", "/api/plugins/bundles/release-notes/settings", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!((&s["values"], &s["secrets"]), (&json!({}), &json!({"token": false})));
    assert_eq!(s["schema"]["properties"]["token"]["format"], "secret");
    let (_, tool) = e.call("POST", "/api/plugins/bundles/release-notes/tools/repo", Some(json!({"arguments": {}}))).await;
    assert_eq!(tool, json!({"result": {"content": [{"type": "text", "text": "acme/default"}]}}));
    let (st, s) = e.call("PUT", "/api/plugins/bundles/release-notes/settings", Some(json!({"values": {"repo": "acme/app", "token": "s3cret"}}))).await;
    assert_eq!(st, StatusCode::OK, "{s}");
    assert_eq!((&s["values"], &s["secrets"]), (&json!({"repo": "acme/app"}), &json!({"token": true})));
    let (_, s) = e.call("PUT", "/api/plugins/bundles/release-notes/settings", Some(json!({"values": {"repo": "acme/web"}}))).await;
    assert_eq!(s["secrets"], json!({"token": true}), "a secret left out is kept");
    assert!(!s.to_string().contains("s3cret"), "the app never gets a secret back: {s}");
    let (st, bad) = e.call("PUT", "/api/plugins/bundles/release-notes/settings", Some(json!({"values": {"repo": 5}}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let file = e.root.path().join("config/plugin-settings/release-notes.json");
        assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }

    // The code reads the saved settings at once, with no reload.
    let (_, tool) = e.call("POST", "/api/plugins/bundles/release-notes/tools/repo", Some(json!({"arguments": {}}))).await;
    assert_eq!(tool["result"]["content"][0]["text"], "acme/web");
    let (_, failed) = e.call("POST", "/api/plugins/bundles/release-notes/tools/boom", Some(json!({"arguments": {}}))).await;
    assert_eq!(failed["result"], json!({"content": [{"type": "text", "text": "no notes yet"}], "isError": true}));
    let (st, _) = e.call("POST", "/api/plugins/bundles/release-notes/tools/other", Some(json!({"arguments": {}}))).await;
    assert_eq!(st, StatusCode::NOT_FOUND, "a panel reaches only its plugin's own tools");

    // The command runs with the settings and says what the app should do.
    let (st, out) = e.call("POST", "/api/plugins/bundles/release-notes/commands/draft", Some(json!({"workspace": "/w"}))).await;
    assert_eq!(st, StatusCode::OK, "{out}");
    assert_eq!(
        out,
        json!({"result": {"hasToken": true}, "actions": [{"type": "toast", "message": "Drafting acme/web", "kind": "success"}, {"type": "open_panel", "panel": "notes"}]})
    );

    // The panel's page loads once, sandboxed, under the policy it declares.
    let (st, frame) = e.call("POST", "/api/plugins/bundles/release-notes/panels/notes/frame", Some(json!({"head": "<script>/*host*/</script>"}))).await;
    assert_eq!(st, StatusCode::OK, "{frame}");
    let url = frame["url"].as_str().unwrap().to_string();
    let (st, headers, html) = e.raw("GET", &url, None).await;
    assert_eq!(st, StatusCode::OK);
    let csp = headers["content-security-policy"].to_str().unwrap();
    assert!(csp.contains("connect-src https://api.github.com") && csp.contains("sandbox allow-scripts allow-forms") && csp.contains("default-src 'none'"), "{csp}");
    assert!(html.contains("<head><script>/*host*/</script><title>Notes</title>") && html.contains("Release notes"), "{html}");
    assert_eq!(e.raw("GET", &url, None).await.0, StatusCode::NOT_FOUND, "a frame address opens once");

    // An edited manifest shows after a reload, with no restart.
    let mut ext = contributes();
    ext["contributes"]["commands"].as_array_mut().unwrap().push(json!({"id": "publish", "title": "Publish notes", "run": "publish"}));
    write(&dir.join("plugin.json"), &manifest(ext));
    write(&dir.join("dev.openagentd/plugin.ts"), &CODE.replace("  commands: {\n", "  commands: {\n    publish() { return 1; },\n"));
    e.call("POST", "/api/plugins/reload", None).await;
    let (_, c) = e.call("GET", "/api/plugins/contributions", None).await;
    let ids: Vec<&str> = c["plugins"][0]["commands"].as_array().unwrap().iter().map(|c| c["id"].as_str().unwrap()).collect();
    assert_eq!(ids, ["draft", "publish"]);

    // Turned off, it contributes nothing and its endpoints refuse.
    let (st, _) = e.call("PUT", "/api/plugins/bundles/release-notes", Some(json!({"enabled": false}))).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(e.call("GET", "/api/plugins/contributions", None).await.1["plugins"], json!([]));
    assert_eq!(e.call("POST", "/api/plugins/bundles/release-notes/commands/draft", None).await.0, StatusCode::NOT_FOUND);
    assert_eq!(e.call("GET", "/api/plugins/bundles/release-notes/settings", None).await.0, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_plugin_for_a_newer_api_is_refused_and_a_command_without_a_handler_is_left_out() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    let future_api = appv3_plugins::PLUGIN_API + 1;
    write(&e.plugins.join("future/plugin.json"), &manifest(json!({"api": future_api})).replace("release-notes", "future"));
    let dir = release_notes(e);
    write(&dir.join("dev.openagentd/plugin.ts"), "export default { commands: {} };");
    let (_, list) = e.call("POST", "/api/plugins/reload", None).await;
    let by = |n: &str| list["bundles"].as_array().unwrap().iter().find(|b| b["name"] == n).unwrap().clone();
    let future = by("future");
    assert_eq!(future["state"], "failed");
    assert_eq!(
        future["errors"],
        json!([format!(
            "plugin.json: this plugin needs plugin API {future_api}, but this OpenAgentd supports plugin API {}. Update OpenAgentd to use it.",
            appv3_plugins::PLUGIN_API
        )])
    );
    let notes = by("release-notes");
    assert!(notes["warnings"].as_array().unwrap().iter().any(|w| w.as_str().unwrap().contains("command 'draft' runs 'draftNotes'")), "{notes}");
    let (_, c) = e.call("GET", "/api/plugins/contributions", None).await;
    assert_eq!(c["plugins"][0]["commands"], json!([]), "{c}");
    assert_eq!(c["plugins"][0]["panels"][0]["id"], "notes", "a panel needs no code");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn ui_v2_status_items_page_panel_custom_settings_frame_and_tool_card_work_in_luau() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    let dir = e.plugins.join("studio-kit");
    write(
        &dir.join("plugin.json"),
        &json!({
            "$schema": appv3_plugins::PLUGIN_SCHEMA,
            "name": "studio-kit",
            "extensions": {
                "dev.openagentd": {
                    "api": 2,
                    "contributes": {
                        "commands": [{ "id": "refresh", "title": "Refresh Studio", "run": "refresh" }],
                        "panels": [{ "id": "dash", "title": "Studio", "icon": "plug", "entry": "dash.html", "placement": "page" }],
                        "statusItems": [{ "id": "conn", "title": "Studio", "icon": "plug", "command": "refresh" }],
                        "settings": { "entry": "settings.html" }
                    }
                }
            }
        })
        .to_string(),
    );
    write(&dir.join("dev.openagentd/dash.html"), "<!doctype html><h1>Dash</h1>");
    write(&dir.join("dev.openagentd/settings.html"), "<!doctype html><h1>Settings</h1>");
    write(&dir.join("dev.openagentd/card.html"), "<!doctype html><div>Card</div>");
    write(
        &dir.join("dev.openagentd/plugin.luau"),
        r#"
local oad = require("@openagentd")
return {
    tools = {
        oad.defineTool({
            name = "inspect",
            description = "Inspect studio.",
            readOnly = true,
            input = { type = "object", properties = {} },
            run = function()
                return { text = "Connected", ui = { entry = "card.html", data = { count = 3 } } }
            end,
        }),
    },
    commands = {
        refresh = function(ctx)
            oad.ui.setStatus("conn", { label = "Studio: Live", tone = "ok", tooltip = "3 instances" })
            oad.ui.emit("dash", "updated", { count = 3 })
            ctx.toast("Synced", "success")
            return { ok = true }
        end,
    },
}
"#,
    );
    let (st, _) = e.call("POST", "/api/plugins/reload", None).await;
    assert_eq!(st, StatusCode::OK);

    // Contributions expose placement="page", settings_page=true, and status_items.
    let (st, c) = e.call("GET", "/api/plugins/contributions", None).await;
    assert_eq!(st, StatusCode::OK);
    let p = &c["plugins"][0];
    assert_eq!(p["panels"][0]["placement"], "page");
    assert_eq!(p["settings_page"], true);
    assert_eq!(p["status_items"][0]["id"], "conn");

    // Custom HTML settings frame works.
    let (st, frame) = e.call("POST", "/api/plugins/bundles/studio-kit/settings/frame", Some(json!({}))).await;
    assert_eq!(st, StatusCode::OK, "{frame}");
    assert!(frame["ticket"].as_str().is_some_and(|t| !t.is_empty()));

    // Running the command updates live status via ui.setStatus.
    let (st, cmd) = e.call("POST", "/api/plugins/bundles/studio-kit/commands/refresh", Some(json!({}))).await;
    assert_eq!(st, StatusCode::OK, "{cmd}");
    let (_, c2) = e.call("GET", "/api/plugins/contributions", None).await;
    assert_eq!(c2["plugins"][0]["status_items"][0]["label"], "Studio: Live");
    assert_eq!(c2["plugins"][0]["status_items"][0]["tone"], "ok");

    // Tool returning `{ text, ui }` produces `ToolOutput::Parts { mcp_app: Some(...) }`.
    let tool = appv3_agent::plugins::extra_tools().into_iter().find(|t| t.plugin == "studio-kit" && t.name == "inspect").expect("inspect tool");
    let tctx = appv3_tools::ToolContext {
        session_id: None,
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        denied: std::sync::Arc::new(appv3_tools::DeniedPaths::new(&std::env::temp_dir(), None)),
        workspace: None,
        output: None,
        metadata: Default::default(),
        messages: None,
    };
    let out = tool.runner.run(&tctx, json!({})).await.unwrap();
    match out {
        appv3_tools::ToolOutput::Parts { parts, mcp_app } => {
            assert!(!parts.is_empty());
            let app = mcp_app.expect("expected mcp_app card");
            assert_eq!(app["plugin"], true);
            assert_eq!(app["server"], "studio-kit");
            assert_eq!(app["data"]["count"], 3);
            assert!(app["html"].as_str().unwrap().contains("<div>Card</div>"));
        }
        other => panic!("expected Parts with mcp_app, got {other:?}"),
    }
}
