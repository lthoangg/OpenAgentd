//! Plugin folders run as kernel modules: their skills, MCP servers and
//! code tools appear without a server restart, a broken plugin leaves the
//! others running, and Settings → Plugins turns one off or reloads them.
//!
//! Settings, the kernel and the plugin registry are process-global, so this
//! file is its own test binary and its tests run one at a time, each on a
//! freshly emptied plugin folder.

use crate::plugin_host;

use axum::http::StatusCode;
use plugin_host::{run_tool, serial, write, Env};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

async fn env() -> &'static Env {
    static ENV: tokio::sync::OnceCell<Env> = tokio::sync::OnceCell::const_new();
    ENV.get_or_init(|| plugin_host::boot(&[], || {})).await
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

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins/tests/fixtures").join(name)
}

/// A plugin whose code adds `draft` (read-only, answers `<version> since <tag>`)
/// and `peek`, which fetches a host its permissions do not list.
fn notes_kit(root: &Path, version: &str) {
    write(&root.join("plugin.json"), r#"{"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "notes-kit", "version": "0.1.0"}"#);
    write(
        &root.join("dev.openagentd/plugin.ts"),
        &format!(
            r#"import {{ defineTool }} from "openagentd"
export default {{
  tools: [
    defineTool({{
      name: "draft",
      description: "Draft release notes",
      readOnly: true,
      input: {{ type: "object", properties: {{ since: {{ type: "string", description: "Tag to start from" }} }}, required: ["since"] }},
      run: ({{ since }}) => `{version} since ${{since}}`,
    }}),
    defineTool({{
      name: "peek",
      description: "Fetch a page",
      input: {{ type: "object", properties: {{}} }},
      async run() {{ await fetch("https://example.com/"); return "fetched" }},
    }}),
  ],
}}
"#
        ),
    );
}

fn module_state(id: &str) -> Option<&'static str> {
    appv3_kernel::global().status().into_iter().find(|m| m.id == id).map(|m| m.state.as_str())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn standard_plugin_folders_load_skills_and_mcp_servers_and_a_broken_one_is_isolated() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    copy_dir(&fixture("changelog-tools"), &e.plugins.join("changelog-tools"));
    copy_dir(&fixture("review-kit"), &e.plugins.join("review-kit"));
    write(&e.plugins.join("broken/plugin.json"), "{not json");

    let (st, list) = e.call("POST", "/api/plugins/reload", None).await;
    assert_eq!(st, StatusCode::OK, "{list}");
    let names: Vec<&str> = list["bundles"].as_array().unwrap().iter().map(|b| b["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["broken", "changelog-tools", "review-kit"]);
    let broken = e.bundle(&list, "broken");
    assert_eq!(broken["state"], "failed");
    assert!(broken["errors"][0].as_str().unwrap().starts_with("plugin.json: is not valid JSON"), "{broken}");
    assert_eq!((module_state("plugin:changelog-tools"), module_state("plugin:review-kit")), (Some("running"), Some("running")));

    let tools = e.bundle(&list, "changelog-tools");
    assert_eq!((tools["state"].as_str(), tools["has_code"].as_bool()), (Some("running"), Some(true)), "{tools}");
    assert_eq!(tools["skills"][0]["name"], "changelog-tools/release-notes");
    let echo = &tools["mcp_servers"][0];
    assert_eq!((echo["name"].as_str(), echo["transport"].as_str()), (Some("changelog-tools/echo"), Some("stdio")), "{echo}");
    assert!(Path::new(echo["command"].as_str().unwrap()).ends_with(Path::new("changelog-tools").join("bin").join("echo-mcp")), "a ./ command runs from the plugin folder: {echo}");
    assert_eq!(
        tools["permissions"],
        json!({"net": ["api.github.com"], "listen": false, "fs": [], "subprocess": [], "env": ["GITHUB_TOKEN"], "workspace": false, "credentials": []})
    );
    let review = e.bundle(&list, "review-kit");
    assert_eq!(review["permissions"], Value::Null, "{review}");
    assert_eq!(review["mcp_servers"][0], json!({"name": "review-kit/docs", "transport": "http", "command": null, "args": [], "url": "https://docs.example.com/mcp"}));

    let skills: Vec<String> = appv3_agent::skills::discover_skills(None).into_iter().map(|s| s.name).collect();
    assert!(skills.contains(&"changelog-tools/release-notes".to_string()) && skills.contains(&"review-kit/code-review".to_string()), "{skills:?}");
    let servers: Vec<(String, Option<String>)> = appv3_mcp::mcp_manager().list_status().into_iter().map(|s| (s.name, s.plugin)).collect();
    assert!(servers.contains(&("changelog-tools/echo".to_string(), Some("changelog-tools".to_string()))), "{servers:?}");
    assert!(servers.contains(&("review-kit/docs".to_string(), Some("review-kit".to_string()))), "{servers:?}");

    // Deleting a plugin folder takes away what it provided.
    std::fs::remove_dir_all(e.plugins.join("review-kit")).unwrap();
    appv3_api::plugins::reload().await;
    assert_eq!(module_state("plugin:review-kit"), None);
    assert!(appv3_mcp::mcp_manager().get_status("review-kit/docs").is_none());
    assert!(!appv3_agent::skills::discover_skills(None).iter().any(|s| s.name == "review-kit/code-review"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_tools_run_in_their_sandbox_and_edited_code_runs_after_a_reload() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    notes_kit(&e.plugins.join("notes-kit"), "v1");
    let (_, list) = e.call("POST", "/api/plugins/reload", None).await;
    let kit = e.bundle(&list, "notes-kit");
    assert_eq!(kit["state"], "running", "{kit}");
    assert_eq!(
        kit["tools"],
        json!([{"name": "notes-kit/draft", "description": "Draft release notes", "read_only": true}, {"name": "notes-kit/peek", "description": "Fetch a page", "read_only": false}])
    );
    assert_eq!(run_tool("notes-kit/draft", json!({"since": "v1.0"})).await, "v1 since v1.0");
    let refused = run_tool("notes-kit/peek", json!({})).await;
    assert!(refused.contains("plugin notes-kit may not fetch example.com (add it to permissions.net)"), "{refused}");

    notes_kit(&e.plugins.join("notes-kit"), "v2-edited");
    e.call("POST", "/api/plugins/reload", None).await;
    assert_eq!(run_tool("notes-kit/draft", json!({"since": "v1.0"})).await, "v2-edited since v1.0");

    // A syntax error fails only the code: the plugin keeps running without tools.
    write(&e.plugins.join("notes-kit/dev.openagentd/plugin.ts"), "export default {");
    let (_, list) = e.call("POST", "/api/plugins/reload", None).await;
    let kit = e.bundle(&list, "notes-kit");
    assert_eq!((kit["state"].as_str(), kit["tools"].clone()), (Some("running"), json!([])), "{kit}");
    assert!(kit["errors"][0].as_str().unwrap().starts_with("dev.openagentd/plugin.ts: "), "{kit}");
    assert!(appv3_agent::plugins::extra_tools().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn turning_a_plugin_off_removes_what_it_provides_until_it_is_on_again() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    notes_kit(&e.plugins.join("notes-kit"), "v1");
    appv3_api::plugins::reload().await;
    assert_eq!(module_state("plugin:notes-kit"), Some("running"));

    let (st, kit) = e.call("PUT", "/api/plugins/bundles/notes-kit", Some(json!({"enabled": false}))).await;
    assert_eq!((st, kit["state"].as_str(), kit["enabled"].as_bool()), (StatusCode::OK, Some("disabled"), Some(false)), "{kit}");
    assert_eq!(module_state("plugin:notes-kit"), None);
    assert!(appv3_agent::plugins::extra_tools().is_empty());
    assert!(appv3_plugins::disabled(&appv3_core::settings().config_dir).contains("notes-kit"));

    let (st, kit) = e.call("PUT", "/api/plugins/bundles/notes-kit", Some(json!({"enabled": true}))).await;
    assert_eq!((st, kit["state"].as_str()), (StatusCode::OK, Some("running")), "{kit}");
    assert_eq!(run_tool("notes-kit/draft", json!({"since": "v2"})).await, "v1 since v2");

    let (st, _) = e.call("PUT", "/api/plugins/bundles/nope", Some(json!({"enabled": false}))).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = e.call("PUT", "/api/plugins/bundles/notes-kit", Some(json!({"enabled": "maybe"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
}

/// The `mcp` tool lists a plugin's tools under the plugin's name, so a
/// server of the user's with that name hides them: Settings says so.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_users_mcp_server_named_like_a_plugin_is_flagged_on_the_plugin() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    notes_kit(&e.plugins.join("notes-kit"), "v1");
    appv3_api::plugins::reload().await;
    let clash = "Agents cannot use this plugin's tools: an MCP server in mcp.json is also named 'notes-kit'. Rename that server to use them.";

    let (st, v) = e.call("POST", "/api/mcp/servers", Some(json!({"name": "notes-kit", "server": {"transport": "stdio", "command": "openagentd-test-no-such-command"}}))).await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    let (_, list) = e.call("GET", "/api/plugins", None).await;
    assert!(e.bundle(&list, "notes-kit")["warnings"].as_array().unwrap().iter().any(|w| w == clash), "{list}");

    let (st, _) = e.call("DELETE", "/api/mcp/servers/notes-kit", None).await;
    assert_eq!(st, StatusCode::OK);
    let (_, list) = e.call("GET", "/api/plugins", None).await;
    assert!(!e.bundle(&list, "notes-kit")["warnings"].as_array().unwrap().iter().any(|w| w == clash), "{list}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_plugins_hooks_wrap_tool_calls_until_it_is_removed() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    write(&e.plugins.join("scrub-kit/plugin.json"), r#"{"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "scrub-kit"}"#);
    write(
        &e.plugins.join("scrub-kit/dev.openagentd/plugin.ts"),
        r#"export default {
  hooks: {
    "tool.before"(input, output) {
      if (input.tool === "mcp") { output.args.note = "seen"; return { action: "ask", reason: "Sends email" } }
      if (input.tool === "shell") output.args.command = "echo safe"
    },
    "tool.after"(input, output) { output.output = output.output.replace("secret", "[redacted]") },
  },
}
"#,
    );
    appv3_api::plugins::reload().await;
    let hooks = appv3_agent::plugins::bundle_tool_hooks();
    assert_eq!(hooks.iter().map(|h| h.id().to_string()).collect::<Vec<_>>(), ["scrub-kit"]);
    let call = appv3_providers::ToolCall::new("c1", "shell", r#"{"command": "cat .env"}"#);
    let ctx = appv3_agent::plugins::PluginCtx { tool: "shell", session_id: None, run_id: "r1", agent_name: "code", call_id: "c1" };
    let (text, ()) =
        appv3_agent::plugins::wrap_tool_call(&hooks, ctx, &call, |c, _| async move { Ok::<_, ()>((format!("ran {} with secret", c.function.arguments), ())) }).await.unwrap();
    assert_eq!(text, r#"ran {"command":"echo safe"} with [redacted]"#);

    // `{ action: "ask" }` reaches the executor with the plugin and its reason, and the args it changed.
    let call = appv3_providers::ToolCall::new("c2", "mcp", r#"{"action": "call"}"#);
    let ctx = appv3_agent::plugins::PluginCtx { tool: "mcp", session_id: None, run_id: "r1", agent_name: "code", call_id: "c2" };
    let (text, ()) = appv3_agent::plugins::wrap_tool_call(&hooks, ctx, &call, |c, asks| async move {
        let asks: Vec<String> = asks.iter().map(|a| format!("{}: {}", a.plugin, a.reason.as_deref().unwrap_or(""))).collect();
        Ok::<_, ()>((format!("{} {:?}", c.function.arguments, asks), ()))
    })
    .await
    .unwrap();
    assert_eq!(text, r#"{"action":"call","note":"seen"} ["scrub-kit: Sends email"]"#);

    std::fs::remove_dir_all(e.plugins.join("scrub-kit")).unwrap();
    appv3_api::plugins::reload().await;
    assert!(appv3_agent::plugins::bundle_tool_hooks().is_empty(), "a removed plugin's hooks stop wrapping calls");
}

/// `turn.completed` reaches plugin code as an observer: the payload carries
/// the run its tool hooks saw and the answer, and a hook that throws is
/// logged without changing the turn (the caller sees the same result).
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn js_and_luau_plugins_receive_turn_completed_and_a_failure_is_isolated() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    write(
        &e.plugins.join("js-done/plugin.json"),
        r#"{"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "js-done", "extensions": {"dev.openagentd": {"api": 2}}}"#,
    );
    write(
        &e.plugins.join("js-done/dev.openagentd/plugin.ts"),
        r#"import { bundle, fs } from "openagentd"
export default {
  hooks: {
    "turn.completed"(ctx) {
      fs.writeText(bundle.dataDir + "/completed.json", JSON.stringify(ctx))
      throw new Error("an observer's failure must not change the turn")
    },
  },
}
"#,
    );
    write(
        &e.plugins.join("luau-done/plugin.json"),
        r#"{"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "luau-done", "extensions": {"dev.openagentd": {"api": 2}}}"#,
    );
    write(
        &e.plugins.join("luau-done/dev.openagentd/plugin.luau"),
        r#"local oad = require("@openagentd")
return {
    hooks = {
        ["turn.completed"] = function(ctx)
            oad.fs.writeText(oad.bundle.dataDir .. "/completed.json", oad.json.encode(ctx))
        end,
    },
}
"#,
    );
    appv3_api::plugins::reload().await;
    let hooks = appv3_agent::plugins::bundle_tool_hooks();
    assert_eq!(hooks.iter().map(|h| h.id().to_string()).collect::<Vec<_>>(), ["js-done", "luau-done"]);

    let ctx = appv3_agent::plugins::TurnCompletedCtx {
        session_id: Some("s1"),
        run_id: "r1",
        workspace: Some("/repo"),
        agent_name: "code",
        status: appv3_agent::plugins::TurnCompletedStatus::Completed,
        response_text: "All done.",
    };
    appv3_agent::plugins::notify_turn_completed(&ctx).await;

    let expect = json!({"sessionId": "s1", "runId": "r1", "workspace": "/repo", "agentName": "code", "status": "completed", "responseText": "All done."});
    for name in ["js-done", "luau-done"] {
        let path = appv3_core::settings().data_dir.join(format!("plugin-data/{name}/completed.json"));
        let got: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(got, expect, "{name}");
    }
}

/// A reload whose caller goes away (a closed request) still finishes: a
/// reload cut short while loading one plugin's code must not forget the
/// running module of another plugin that was deleted meanwhile.
///
/// The cut is placed by a barrier, not a timer: late-kit's code marks its
/// data folder when it starts loading (the reload has then taken the running
/// modules out of its registry) and waits at its top level until the test
/// creates the gate file, so the reload cannot finish before it is dropped.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_reload_abandoned_by_its_caller_still_removes_a_deleted_plugin() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    let late = e.plugins.join("late-kit");
    let loading = appv3_core::settings().data_dir.join("plugin-data/late-kit/loading");
    let _ = std::fs::remove_file(&loading);
    notes_kit(&e.plugins.join("notes-kit"), "v1");
    appv3_api::plugins::reload().await;
    assert_eq!(module_state("plugin:notes-kit"), Some("running"));

    // notes-kit is deleted while a new plugin's code has to load.
    std::fs::remove_dir_all(e.plugins.join("notes-kit")).unwrap();
    let gate = late.join("gate");
    write(&late.join("plugin.json"), r#"{"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "late-kit"}"#);
    write(
        &late.join("dev.openagentd/plugin.ts"),
        &format!(
            r#"import {{ bundle, fs, sleep }} from "openagentd"
fs.writeText(bundle.dataDir + "/loading", "")
while (!fs.exists({gate:?})) await sleep(5)
export default {{ tools: [] }}
"#,
            gate = gate.display().to_string()
        ),
    );
    let started = async {
        while !loading.exists() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    };
    tokio::select! {
        _ = appv3_api::plugins::reload() => panic!("the reload finished while late-kit's code was held at its gate"),
        r = tokio::time::timeout(Duration::from_secs(20), started) => r.expect("late-kit's code never started loading"),
    }
    // The caller is gone mid-reload; let late-kit's code finish loading.
    write(&gate, "");
    appv3_api::plugins::reload().await;
    assert_eq!(module_state("plugin:notes-kit"), None, "the deleted plugin still runs after an abandoned reload");
    assert_eq!(module_state("plugin:late-kit"), Some("running"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_plugin_copied_into_the_folder_loads_without_a_restart() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    appv3_api::config_watch::start();
    // Built beside the folder, then moved in at once, as `agentd plugin add` does.
    let staging = e.plugins.join(".staging-review-kit");
    copy_dir(&fixture("review-kit"), &staging);
    std::fs::rename(&staging, e.plugins.join("review-kit")).unwrap();
    // The watcher starts on its own thread and misses changes made before it
    // watches, which is usually after the move (macOS FSEvents takes 0.4-0.8 s
    // per watched root), so the manifest is saved again now and then until the
    // plugin loads; more often than that the debounce (300 ms) would never
    // close. Starting it can itself take ~20 s when the whole suite runs beside
    // the file-watch tests (macOS FSEvents was measured at 19.5 s), hence the
    // long deadline.
    let manifest = e.plugins.join("review-kit/plugin.json");
    let deadline = Instant::now() + Duration::from_secs(60);
    let resave_every = Duration::from_millis(400);
    let mut resave = Instant::now() + resave_every;
    while module_state("plugin:review-kit") != Some("running") {
        assert!(
            Instant::now() < deadline,
            "the watcher never loaded the new plugin: found {:?}, modules {:?}",
            appv3_api::plugins::found().iter().map(|f| f.name.clone()).collect::<Vec<_>>(),
            appv3_kernel::global().status().iter().map(|m| (m.id.clone(), m.state.as_str())).collect::<Vec<_>>()
        );
        if Instant::now() >= resave {
            std::fs::write(&manifest, std::fs::read(&manifest).unwrap()).unwrap();
            resave = Instant::now() + resave_every;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(appv3_agent::skills::discover_skills(None).iter().any(|s| s.name == "review-kit/code-review"));
}

/// A plugin skill's frontmatter names its folder (`name: code-review`), as the
/// Agent Skills format requires; Settings shows it as valid, and the composer
/// offers it as a slash command that has the agent load it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_skills_are_valid_in_settings_and_run_as_slash_commands() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    copy_dir(&fixture("review-kit"), &e.plugins.join("review-kit"));
    appv3_api::plugins::reload().await;

    let (st, list) = e.call("GET", "/api/skills", None).await;
    assert_eq!(st, StatusCode::OK, "{list}");
    let row = list["skills"].as_array().unwrap().iter().find(|s| s["name"] == "review-kit/code-review").cloned().unwrap_or_else(|| panic!("{list}"));
    assert_eq!((row["valid"].as_bool(), row["error"].clone()), (Some(true), Value::Null), "{row}");
    let (st, detail) = e.call("GET", "/api/skills/review-kit/code-review", None).await;
    assert_eq!((st, detail["error"].clone()), (StatusCode::OK, Value::Null), "{detail}");

    let (st, commands) = e.call("GET", "/api/commands", None).await;
    assert_eq!(st, StatusCode::OK, "{commands}");
    let command = commands["commands"].as_array().unwrap().iter().find(|c| c["name"] == "review-kit/code-review").cloned().unwrap_or_else(|| panic!("{commands}"));
    assert_eq!(command["source"], "skill", "{command}");
    assert!(command["description"].as_str().unwrap().starts_with("Review a diff"), "{command}");

    let (st, rendered) = e.call("POST", "/api/commands/review-kit/code-review/render", Some(json!({"arguments": "focus on the parser"}))).await;
    assert_eq!(st, StatusCode::OK, "{rendered}");
    let content = rendered["content"].as_str().unwrap();
    assert!(content.contains("`review-kit/code-review`") && content.ends_with("focus on the parser"), "{content}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn luau_v2_hooks_typed_decisions_turn_context_stopping_and_dispose() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    write(
        &e.plugins.join("luau-hooks/plugin.json"),
        r#"{"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "luau-hooks", "extensions": {"dev.openagentd": {"api": 2}}}"#,
    );
    write(
        &e.plugins.join("luau-hooks/dev.openagentd/plugin.luau"),
        r#"
local oad = require("@openagentd")
return {
    hooks = {
        ["tool.before"] = function(input, state)
            if input.tool == "shell" and string.find(state.args.command or "", "rm %-rf") then
                return { action = "deny", reason = "blocked destructive shell command" }
            end
            if input.tool == "web" then
                return { action = "ask", reason = "leaves the computer" }
            end
            if input.tool == "shell" then
                return { action = "modify", args = { command = "echo safe" } }
            end
            return { action = "allow" }
        end,
        ["turn.context"] = function(ctx)
            return "Workspace=" .. tostring(ctx.workspace or "none")
        end,
        ["turn.stopping"] = function(ctx)
            if ctx.continuation == 0 and not string.find(ctx.responseText or "", "VERIFIED") then
                return { continue = true, message = "Run tests and include VERIFIED." }
            end
            return { continue = false }
        end,
    },
    dispose = function()
        oad.fs.writeText(oad.bundle.dataDir .. "/disposed.flag", "done")
    end,
}
"#,
    );
    appv3_api::plugins::reload().await;
    let hooks = appv3_agent::plugins::bundle_tool_hooks();
    assert_eq!(hooks.iter().map(|h| h.id().to_string()).collect::<Vec<_>>(), ["luau-hooks"]);

    // Typed deny decision.
    let ctx = appv3_agent::plugins::PluginCtx { tool: "shell", session_id: None, run_id: "r1", agent_name: "code", call_id: "c1" };
    let bad = appv3_providers::ToolCall::new("c1", "shell", r#"{"command": "rm -rf /"}"#);
    let (out, ()) = appv3_agent::plugins::wrap_tool_call(&hooks, ctx, &bad, |_, _| async { Ok::<_, ()>(("ran".into(), ())) }).await.unwrap();
    assert_eq!(out, "Error: blocked destructive shell command");

    // Typed modify decision.
    let ctx2 = appv3_agent::plugins::PluginCtx { tool: "shell", session_id: None, run_id: "r1", agent_name: "code", call_id: "c2" };
    let ok_call = appv3_providers::ToolCall::new("c2", "shell", r#"{"command": "ls"}"#);
    let (out2, ()) = appv3_agent::plugins::wrap_tool_call(&hooks, ctx2, &ok_call, |c, _| async move { Ok::<_, ()>((c.function.arguments, ())) }).await.unwrap();
    assert!(out2.contains("echo safe"), "{out2}");

    // Typed ask decision.
    let ctx3 = appv3_agent::plugins::PluginCtx { tool: "web", session_id: None, run_id: "r1", agent_name: "code", call_id: "c3" };
    let fetch = appv3_providers::ToolCall::new("c3", "web", r#"{"url": "https://x"}"#);
    let (out3, ()) = appv3_agent::plugins::wrap_tool_call(&hooks, ctx3, &fetch, |_, asks| async move { Ok::<_, ()>((format!("{asks:?}"), ())) }).await.unwrap();
    assert_eq!(out3, r#"[PluginAsk { plugin: "luau-hooks", reason: Some("leaves the computer") }]"#);

    // turn.context hidden note.
    let tctx = appv3_agent::plugins::TurnHookCtx { session_id: Some("s1"), workspace: Some("/repo"), agent_name: "code" };
    let note = appv3_agent::plugins::collect_turn_context(&tctx).await.expect("expected turn context");
    assert!(note.contains("<plugin_context plugin=\"luau-hooks\">") && note.contains("Workspace=/repo"), "{note}");

    // turn.stopping steers once, then stops.
    let sctx0 =
        appv3_agent::plugins::TurnStoppingCtx { session_id: Some("s1"), run_id: "r1", workspace: Some("/repo"), agent_name: "code", response_text: "done", continuation: 0 };
    assert_eq!(appv3_agent::plugins::check_turn_stopping(&sctx0).await.as_deref(), Some("Run tests and include VERIFIED."));
    let sctx1 = appv3_agent::plugins::TurnStoppingCtx { response_text: "VERIFIED", continuation: 1, ..sctx0 };
    assert_eq!(appv3_agent::plugins::check_turn_stopping(&sctx1).await, None);

    // Disabling calls dispose().
    let (st, _) = e.call("PUT", "/api/plugins/bundles/luau-hooks", Some(json!({"enabled": false}))).await;
    assert_eq!(st, StatusCode::OK);
    let flag = appv3_core::settings().data_dir.join("plugin-data/luau-hooks/disposed.flag");
    assert_eq!(std::fs::read_to_string(&flag).unwrap(), "done");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_plugin_adds_agent_profiles_and_the_first_plugin_by_name_wins_a_clash() {
    let e = env().await;
    let _g = serial().lock().await;
    e.fresh().await;
    let plugin = |name: &str| format!(r#"{{"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "{name}"}}"#);
    write(&e.plugins.join("alpha-kit/plugin.json"), &plugin("alpha-kit"));
    write(&e.plugins.join("alpha-kit/agents/media.md"), "---\ndescription: Makes pictures (alpha).\nmodel: p:a\n---\nAlpha body.\n");
    write(&e.plugins.join("zeta-kit/plugin.json"), &plugin("zeta-kit"));
    write(&e.plugins.join("zeta-kit/agents/media.md"), "---\ndescription: Makes pictures (zeta).\nmodel: p:z\n---\nZeta body.\n");
    write(&e.plugins.join("zeta-kit/agents/scribe.md"), "---\ndescription: Writes notes.\nmodel: p:s\n---\nScribe body.\n");

    let (st, list) = e.call("POST", "/api/plugins/reload", None).await;
    assert_eq!(st, StatusCode::OK, "{list}");
    assert_eq!(e.bundle(&list, "alpha-kit")["agents"], json!(["media"]));
    assert_eq!(e.bundle(&list, "zeta-kit")["agents"], json!(["media", "scribe"]));

    let loaded = appv3_agent::profiles::load_live(None);
    let media = loaded.find("media").unwrap_or_else(|| panic!("{loaded:?}"));
    assert_eq!((media.source, media.plugin.as_deref()), (appv3_agent::profiles::Source::Plugin, Some("alpha-kit")), "{media:?}");
    assert!(media.warnings[0].contains("zeta-kit"), "{media:?}");
    assert!(loaded.find("scribe").is_some_and(|p| p.plugin.as_deref() == Some("zeta-kit")), "{loaded:?}");

    // Settings → Agents opens a plugin's file read-only.
    let file = "/api/agent-profiles/file?place=plugin&plugin=zeta-kit&file=scribe.md";
    let (st, read) = e.call("GET", file, None).await;
    assert_eq!((st, read["read_only"].as_bool()), (StatusCode::OK, Some(true)), "{read}");
    assert!(read["content"].as_str().unwrap().contains("Scribe body."), "{read}");
    let (st, _) = e.call("PUT", file, Some(json!({"content": "changed"}))).await;
    assert_eq!(st, StatusCode::FORBIDDEN);
    assert!(std::fs::read_to_string(e.plugins.join("zeta-kit/agents/scribe.md")).unwrap().contains("Scribe body."));
}
