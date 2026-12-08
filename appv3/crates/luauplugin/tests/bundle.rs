use appv3_luauplugin::LuauPlugin;
use appv3_plugin_host::{set_settings_source, CommandCtx, Limits, LoadOptions, LoadedPlugin, Mode, Sandbox, Target, ToolCtx};
use appv3_plugins::Permissions;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;

fn write(path: &Path, text: &str) {
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p).unwrap();
    }
    std::fs::write(path, text).unwrap();
}

fn load_bundle(dir: &Path, name: &str, code: &str, permissions: Permissions) -> Result<Arc<LuauPlugin>, String> {
    load_bundle_with(dir, name, code, permissions, Limits::default())
}

fn load_bundle_with(dir: &Path, name: &str, code: &str, permissions: Permissions, limits: Limits) -> Result<Arc<LuauPlugin>, String> {
    let root = dir.join(name);
    let entry = root.join("dev.openagentd/plugin.luau");
    write(&entry, code);
    let data_dir = dir.join("data").join(name);
    LuauPlugin::load_with(&entry, LoadOptions { sandbox: Some(Sandbox { plugin: name.into(), root, data_dir, permissions }), limits })
}

#[tokio::test]
async fn tools_hooks_commands_and_relative_require_work_in_luau() {
    let d = tempfile::tempdir().unwrap();
    let root = d.path().join("demo");
    write(
        &root.join("dev.openagentd/helper.luau"),
        r#"
return {
    greet = function(who: string): string
        return "hello, " .. who
    end,
}
"#,
    );
    let entry = root.join("dev.openagentd/plugin.luau");
    write(
        &entry,
        r#"
local oad = require("@openagentd")
local helper = require("./helper")

return {
    tools = {
        oad.defineTool({
            name = "say_hi",
            description = "Greet someone.",
            readOnly = true,
            input = {
                type = "object",
                properties = {
                    who = { type = "string", description = "Name to greet." },
                    extra = { type = "string" },
                },
            },
            run = function(args, ctx)
                return helper.greet(args.who or "world") .. " (" .. ctx.agentName .. ")"
            end,
        }),
    },
    hooks = {
        ["tool.before"] = function(input, state)
            state.args.injected = true
        end,
        ["tool.after"] = function(input, state)
            state.output = state.output .. "!"
        end,
    },
    commands = {
        ping = function(ctx)
            ctx.toast("hi " .. tostring(ctx.settings.greeting or "default"), "success")
            ctx.openPanel("dash")
            return { ok = true }
        end,
    },
}
"#,
    );
    set_settings_source(Arc::new(|plugin| if plugin == "demo" { json!({"greeting": "luau"}) } else { json!({}) }));
    let data_dir = d.path().join("data/demo");
    let p =
        LuauPlugin::load_with(&entry, LoadOptions { sandbox: Some(Sandbox { plugin: "demo".into(), root, data_dir, permissions: Permissions::default() }), ..Default::default() })
            .unwrap();

    assert_eq!(p.tools().len(), 1);
    assert_eq!(p.tools()[0].name, "say_hi");
    assert!(p.tools()[0].read_only);
    assert_eq!(p.warnings(), ["tool say_hi: input property 'extra' has no description"]);
    assert_eq!(p.commands(), ["ping"]);

    let out = p.run_tool("say_hi", json!({"who": "Hoang"}), ToolCtx { agent_name: "code".into(), ..Default::default() }).await.unwrap();
    assert_eq!(out, json!("hello, Hoang (code)"));

    let before = p.call(&Target::export("default.hooks"), "tool.before", &[json!({"tool": "read"}), json!({"args": {"path": "a"}})], Mode::Args).await.unwrap();
    assert_eq!(before.args.unwrap()[1]["args"]["injected"], json!(true));

    let after = p.call(&Target::export("default.hooks"), "tool.after", &[json!({"tool": "read"}), json!({"output": "done"})], Mode::Args).await.unwrap();
    assert_eq!(after.args.unwrap()[1]["output"], json!("done!"));

    let cmd = p.run_command("ping", CommandCtx { settings: json!({"greeting": "luau"}), ..Default::default() }).await.unwrap();
    assert_eq!(cmd["result"], json!({"ok": true}));
    assert_eq!(cmd["actions"][0], json!({"type": "toast", "message": "hi luau", "kind": "success"}));
    assert_eq!(cmd["actions"][1], json!({"type": "open_panel", "panel": "dash"}));
}

#[tokio::test]
async fn sandbox_enforces_fs_env_net_and_import_jail() {
    let d = tempfile::tempdir().unwrap();
    let secret_outside = d.path().join("outside.luau");
    write(&secret_outside, "return { leaked = true }");

    // Escape via require("../...") is refused.
    let err = load_bundle(d.path(), "escaper", r#"local x = require("../../outside"); return { tools = {} }"#, Permissions::default()).unwrap_err();
    assert!(err.contains("outside its folder") || err.contains("may not import"), "{err}");

    // Sandbox permissions: dataDir writable, outside fs and env denied with PermissionError.
    let p = load_bundle(
        d.path(),
        "jailed",
        r#"
local oad = require("@openagentd")
return {
    tools = {
        oad.defineTool({
            name = "check",
            description = "Check sandbox rules.",
            input = { type = "object", properties = {} },
            run = function()
                local dataFile = oad.bundle.dataDir .. "/note.txt"
                oad.fs.writeText(dataFile, "saved")
                local got = oad.fs.readText(dataFile)
                local okEnv, errEnv = pcall(function() return oad.env.get("PATH") end)
                local okNet, errNet = pcall(function() return oad.fetch("https://example.com") end)
                return got .. "|env=" .. tostring(okEnv) .. ":" .. tostring(errEnv.name) .. "|net=" .. tostring(okNet) .. ":" .. tostring(errNet.name)
            end,
        }),
    },
}
"#,
        Permissions::default(),
    )
    .unwrap();
    let out = p.run_tool("check", json!({}), ToolCtx::default()).await.unwrap();
    assert_eq!(out, json!("saved|env=false:PermissionError|net=false:PermissionError"));
}

#[tokio::test]
async fn provider_handles_structured_errors_and_dispose_work() {
    let d = tempfile::tempdir().unwrap();
    let p = load_bundle(
        d.path(),
        "prov",
        r#"
local oad = require("@openagentd")
return {
    provider = oad.definePlugin({
        id = "luau-mock",
        label = "Luau Mock",
        kind = "api_key",
        build = function(ctx)
            return {
                base = "http",
                request = function() return { url = "https://example.com", method = "POST" } end,
                streamParser = function() return { event = function() return {} end } end,
                parseResponse = function() return { content = "ok" } end,
                failAuth = function() error(oad.AuthError("bad key"), 0) end,
            }
        end,
    }),
    dispose = function()
        oad.fs.writeText(oad.bundle.dataDir .. "/disposed.txt", "yes")
    end,
}
"#,
        Permissions::default(),
    )
    .unwrap();

    assert_eq!(p.describe().pointer("/default/provider/id"), Some(&json!("luau-mock")));
    let built = p.call(&Target::export("default.provider"), "build", &[json!({"model": "m"})], Mode::Keep).await.unwrap();
    let handle = built.handle.expect("build returned a handle");
    assert!(built.methods.contains(&"request".to_string()));

    let err = p.call(&Target::Handle(handle), "failAuth", &[], Mode::Value).await.unwrap_err();
    assert_eq!(err.name, "AuthError");
    assert_eq!(err.prop_str("kind"), Some("auth"));
    assert_eq!(err.message, "bad key");
    p.release(handle);

    p.dispose().await;
    assert_eq!(std::fs::read_to_string(d.path().join("data/prov/disposed.txt")).unwrap(), "yes");
}

#[tokio::test]
async fn busy_luau_loop_is_interrupted_even_inside_pcall() {
    let d = tempfile::tempdir().unwrap();
    let limits = Limits { busy: std::time::Duration::from_millis(400), ..Default::default() };
    let p = load_bundle_with(
        d.path(),
        "spin",
        r#"
local oad = require("@openagentd")
return {
    tools = {
        oad.defineTool({
            name = "spin",
            description = "Busy loop.",
            input = { type = "object", properties = {} },
            run = function()
                pcall(function()
                    while true do end
                end)
                return "escaped"
            end,
        }),
    },
}
"#,
        Permissions::default(),
        limits,
    )
    .unwrap();
    let started = std::time::Instant::now();
    let err = p.run_tool("spin", Value::Null, ToolCtx::default()).await.unwrap_err();
    assert_eq!(err.name, "TimeoutError", "{err:?}");
    assert!(started.elapsed() < limits.busy * 2, "took {:?}", started.elapsed());
}

struct Folder(std::path::PathBuf);

impl appv3_plugin_host::CallWorkspace for Folder {
    fn resolve(&self, raw: &str, _write: bool) -> Result<std::path::PathBuf, String> {
        Ok(self.0.join(raw))
    }
    fn display(&self, resolved: &Path) -> String {
        resolved.strip_prefix(&self.0).unwrap().display().to_string()
    }
}

#[tokio::test]
async fn luau_tools_write_to_the_calling_workspace_and_need_listed_credentials() {
    let d = tempfile::tempdir().unwrap();
    let ws = d.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let permissions = Permissions { workspace: appv3_plugins::WorkspaceAccess::Write, credentials: vec!["openai".into()], ..Default::default() };
    let p = load_bundle(
        d.path(),
        "media-luau",
        r#"
local oad = require("@openagentd")
return {
    tools = {
        oad.defineTool({
            name = "save",
            description = "Save a file.",
            input = { type = "object", properties = {} },
            run = function(args, ctx)
                local r = ctx.files.write("pic.bin", "AP8=", { encoding = "base64" })
                return r.path .. ":" .. tostring(r.bytes) .. ":" .. ctx.files.read("pic.bin", { encoding = "base64" })
            end,
        }),
        oad.defineTool({
            name = "key",
            description = "Read a key.",
            input = { type = "object", properties = {} },
            run = function(args)
                local ok, err = pcall(function() return oad.credentials.get(args.provider) end)
                return if ok then "ok" else tostring(err.message or err)
            end,
        }),
    },
}
"#,
        permissions,
    )
    .unwrap();
    let _g = appv3_plugin_host::register_call_workspace("lc1", "media-luau", Arc::new(Folder(ws.clone())));
    let ctx = ToolCtx { call_id: "lc1".into(), ..Default::default() };
    assert_eq!(p.run_tool("save", json!({}), ctx.clone()).await.unwrap(), json!("pic.bin:2:AP8="));
    assert_eq!(std::fs::read(ws.join("pic.bin")).unwrap(), [0, 255]);
    let refused = p.run_tool("key", json!({"provider": "anthropic"}), ctx).await.unwrap();
    assert!(refused.as_str().unwrap().contains("add it to permissions.credentials"), "{refused}");
}
