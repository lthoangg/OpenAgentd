//! Plugin API 1: what a plugin folder adds to the app (palette commands, a
//! dock panel, a settings page), served over HTTP and updated on reload.
//!
//! Settings, the kernel and the plugin registry are process-global, so this
//! file is its own test binary and its tests run one at a time.

use crate::plugin_host;

use axum::http::StatusCode;
use plugin_host::{serial, write, Env};
use serde_json::{json, Value};
use std::path::PathBuf;

async fn env() -> &'static Env {
    static ENV: tokio::sync::OnceCell<Env> = tokio::sync::OnceCell::const_new();
    ENV.get_or_init(|| plugin_host::boot(&[], || {})).await
}

impl Env {
    /// [`Env::fresh`], with every plugin's settings and on/off choices forgotten too.
    async fn fresh_all(&self) {
        let _ = std::fs::remove_dir_all(self.root.path().join("config/plugin-settings"));
        let _ = std::fs::remove_file(self.root.path().join("config/plugins.json"));
        self.fresh().await;
    }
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
    e.fresh_all().await;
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
    e.fresh_all().await;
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
    e.fresh_all().await;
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
        paths: std::sync::Arc::new(appv3_tools::WorkspacePaths::new(&std::env::temp_dir(), None)),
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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn keybindings_save_versioned_and_plugins_contribute_default_shortcuts() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh_all().await;
    let dir = e.plugins.join("key-kit");
    write(
        &dir.join("plugin.json"),
        &json!({
            "$schema": appv3_plugins::PLUGIN_SCHEMA,
            "name": "key-kit",
            "extensions": { "dev.openagentd": { "api": 2, "contributes": {
                "commands": [{ "id": "next", "title": "Next", "run": "next" }],
                "keybindings": [{ "command": "next", "key": "alt+mod+t" }]
            } } }
        })
        .to_string(),
    );
    write(&dir.join("dev.openagentd/plugin.ts"), "export default { commands: { next() { return { ok: true } } } };\n");
    let (st, _) = e.call("POST", "/api/plugins/reload", None).await;
    assert_eq!(st, StatusCode::OK);
    let (_, c) = e.call("GET", "/api/plugins/contributions", None).await;
    let p = c["plugins"].as_array().unwrap().iter().find(|p| p["plugin"] == "key-kit").expect("key-kit");
    assert_eq!(p["keybindings"], json!([{ "command": "next", "key": "Mod+Alt+T" }]), "spelled canonically");

    let (st, k) = e.call("GET", "/api/settings/keybindings", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(k["bindings"], json!([]));
    let (st, k) = e
        .call(
            "PUT",
            "/api/settings/keybindings",
            Some(json!({ "bindings": [{ "command": "plugin.key-kit.next", "key": "mod+shift+t" }, { "command": "app.newTab", "key": null }] })),
        )
        .await;
    assert_eq!(st, StatusCode::OK, "{k}");
    assert_eq!(k["schema_version"], 1);
    assert_eq!(k["bindings"][0]["key"], "Mod+Shift+T");
    let (_, k) = e.call("GET", "/api/settings/keybindings", None).await;
    assert_eq!(k["bindings"][1], json!({ "command": "app.newTab", "key": null }));
    let (st, err) = e.call("PUT", "/api/settings/keybindings", Some(json!({ "bindings": [{ "command": "app.newTab", "key": "Alt+Shift+G" }] }))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{err}");
    let (st, _) = e.call("PUT", "/api/settings/keybindings", Some(json!({ "bindings": [] }))).await;
    assert_eq!(st, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn themes_come_from_the_user_folder_and_plugins_checked_against_the_token_list() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh_all().await;
    let dir = e.plugins.join("harbor-themes");
    write(
        &dir.join("plugin.json"),
        &json!({
            "$schema": appv3_plugins::PLUGIN_SCHEMA,
            "name": "harbor-themes",
            "extensions": { "dev.openagentd": { "api": 2, "contributes": {
                "themes": [{ "id": "harbor", "path": "themes/harbor.json" }, { "id": "outside", "path": "../plugin.json" }]
            } } }
        })
        .to_string(),
    );
    write(
        &dir.join("dev.openagentd/themes/harbor.json"),
        &json!({ "schema_version": 1, "name": "Harbor", "light": { "--bg-page": "#F6F8FB", "--made-up": "#000" }, "dark": { "--bg-page": "#0D1522" }, "effects": { "wash": { "stops": [[66, 133, 244], [52, 168, 83]], "drift": true } } }).to_string(),
    );
    let user = appv3_core::settings().config_dir.join("themes");
    std::fs::create_dir_all(&user).unwrap();
    std::fs::write(user.join("moss.json"), r##"{"name": "Moss", "dark": {"--bg-page": "#10140f"}}"##).unwrap();
    let (st, _) = e.call("POST", "/api/plugins/reload", None).await;
    assert_eq!(st, StatusCode::OK);

    let (st, t) = e.call("GET", "/api/plugins/themes", None).await;
    assert_eq!(st, StatusCode::OK);
    let themes = t["themes"].as_array().unwrap();
    let moss = themes.iter().find(|t| t["id"] == "user.moss").expect("the user's theme");
    assert_eq!(moss["source"], "You");
    let harbor = themes.iter().find(|t| t["id"] == "plugin.harbor-themes.harbor").expect("the plugin's theme");
    assert_eq!(harbor["light"], json!({ "--bg-page": "#F6F8FB" }));
    assert_eq!(harbor["dark"], json!({ "--bg-page": "#0D1522" }));
    assert_eq!(harbor["wash"]["stops"], json!([[66, 133, 244], [52, 168, 83]]));
    assert_eq!(harbor["wash"]["drift"], json!(true));
    assert!(harbor["warnings"][0].as_str().unwrap().contains("--made-up"));
    assert!(themes.iter().all(|t| t["id"] != "plugin.harbor-themes.outside"), "a path outside dev.openagentd/ is refused");
    std::fs::remove_dir_all(&user).unwrap();
}

#[tokio::test]
async fn update_records_and_the_automatic_update_switch_are_served() {
    let e = env().await;
    let _g = serial().lock().await;
    let config = appv3_core::settings().config_dir.clone();
    appv3_core::plugin_installs::update(&config, |all| {
        let pending = appv3_core::plugin_installs::Pending { rev: "c".repeat(40), asks: vec!["network access to api.example.com".into()] };
        all.plugins.insert("office".into(), appv3_core::plugin_installs::Install { rev: "a".repeat(40), marketplace: true, pending: Some(pending), ..Default::default() });
        let typed = "https://user:token@git.example.com/p.git".to_string();
        all.plugins.insert("pinned".into(), appv3_core::plugin_installs::Install { source: typed, rev: "b".repeat(40), ..Default::default() });
    })
    .unwrap();

    let (st, u) = e.call("GET", "/api/plugins/updates", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(u["auto"], true);
    assert_eq!(u["plugins"]["office"]["pending"]["asks"], json!(["network access to api.example.com"]));
    assert_eq!(u["plugins"]["office"].get("source"), None, "where it came from is not served");
    assert_eq!(u["plugins"].get("pinned"), None, "only marketplace records are served");

    let (st, u) = e.call("PUT", "/api/plugins/updates", Some(json!({"auto": false}))).await;
    assert_eq!((st, &u["auto"]), (StatusCode::OK, &json!(false)));
    assert!(std::fs::read_to_string(config.join("settings.yaml")).unwrap().contains("plugin_auto_update: false"));
    let (st, u) = e.call("PUT", "/api/plugins/updates", Some(json!({"auto": true}))).await;
    assert_eq!((st, &u["auto"]), (StatusCode::OK, &json!(true)));
    assert!(!std::fs::read_to_string(config.join("settings.yaml")).unwrap().contains("plugin_auto_update"), "written only when off");
    let (st, _) = e.call("PUT", "/api/plugins/updates", Some(json!({"auto": true, "extra": 1}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);

    let rev = |r: String| Some(json!({ "rev": r }));
    let (st, _) = e.call("POST", "/api/plugins/bundles/..%2Fx/update", rev("c".repeat(40))).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "only a plugin name is updated");
    let (st, _) = e.call("POST", "/api/plugins/bundles/office/update", rev("--yes".into())).await;
    assert_eq!(st, StatusCode::BAD_REQUEST, "only a commit id");
    // Only the commit the user saw: another one, or none waiting, installs nothing.
    let (st, v) = e.call("POST", "/api/plugins/bundles/office/update", rev("d".repeat(40))).await;
    assert_eq!(st, StatusCode::CONFLICT, "{v}");
    assert!(v["detail"].as_str().unwrap().contains("check what it asks for again"), "{v}");
    let (st, v) = e.call("POST", "/api/plugins/bundles/pinned/update", rev("b".repeat(40))).await;
    assert_eq!(st, StatusCode::CONFLICT, "{v}");
    std::fs::remove_file(appv3_core::plugin_installs::path(&config)).unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_update_that_does_not_load_is_put_back() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh_all().await;
    let config = appv3_core::settings().config_dir.clone();
    let folder = e.plugins.join("future");
    let good = manifest(json!({"api": 1})).replace("release-notes", "future");
    write(&appv3_core::plugin_installs::backup_of(&folder).join("plugin.json"), &good);
    write(&folder.join("plugin.json"), &manifest(json!({"api": appv3_plugins::PLUGIN_API + 1})).replace("release-notes", "future"));
    let record = |rev: &str| appv3_core::plugin_installs::Install { rev: rev.repeat(40), sha256: "s".repeat(64), marketplace: true, ..Default::default() };
    let before = appv3_core::plugin_installs::update(&config, |all| {
        all.plugins.insert("future".into(), record("a"));
        all.clone()
    })
    .unwrap();
    appv3_core::plugin_installs::update(&config, |all| {
        let r = all.plugins.get_mut("future").unwrap();
        *r = appv3_core::plugin_installs::Install { previous_rev: Some("a".repeat(40)), previous_sha256: Some("s".repeat(64)), ..record("b") };
    })
    .unwrap();

    appv3_api::plugin_updates::settle(&before).await;
    assert_eq!(std::fs::read_to_string(folder.join("plugin.json")).unwrap(), good, "the previous version is back");
    let r = &appv3_core::plugin_installs::load(&config).unwrap().plugins["future"];
    assert_eq!((r.rev.clone(), r.rolled_back.clone()), ("a".repeat(40), Some("b".repeat(40))));
    let (_, list) = e.call("GET", "/api/plugins", None).await;
    assert!(list["bundles"].as_array().unwrap().iter().any(|b| b["name"] == "future" && b["state"] != "failed"), "{list}");
    std::fs::remove_dir_all(&folder).unwrap();
    std::fs::remove_file(appv3_core::plugin_installs::path(&config)).unwrap();
}
