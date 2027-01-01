//! The `script` tool end to end: a mock model calls `script`, the script's
//! nested calls run through the agent loop, and the model reads one result.
//! Nested calls get the same plugin-hook checks as direct calls, and a saved script runs again in a new session.

use appv3_agent::loader::ProviderFactory;
use appv3_agent::plugins::{BeforeDecision, PluginCtx, ToolHooks, ToolPlugin};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::stream_store::store;
use appv3_agent::Agent;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, ContentBlock, LlmProvider};
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolRef, ToolResult};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

fn root() -> &'static Path {
    static ROOT: OnceLock<tempfile::TempDir> = OnceLock::new();
    ROOT.get_or_init(|| {
        let root = tempfile::tempdir().unwrap();
        for (k, d) in [
            ("OPENAGENTD_DATA_DIR", "data"),
            ("OPENAGENTD_CONFIG_DIR", "config"),
            ("OPENAGENTD_STATE_DIR", "state"),
            ("OPENAGENTD_CACHE_DIR", "cache"),
            ("OPENAGENTD_WORKSPACE_DIR", "ws"),
        ] {
            std::env::set_var(k, root.path().join(d));
        }
        std::env::set_var("HOME", root.path().join("home"));
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        root
    })
    .path()
}

/// A plugin hook that records every call it wraps and blocks `blocked.txt`.
#[derive(Default)]
struct Recorder(Mutex<Vec<(String, String)>>);

#[async_trait::async_trait]
impl ToolPlugin for Recorder {
    fn id(&self) -> &str {
        "recorder"
    }
    fn has_before(&self) -> bool {
        true
    }
    async fn before(&self, ctx: &PluginCtx<'_>, args: &mut Value) -> Result<BeforeDecision, String> {
        self.0.lock().unwrap().push((ctx.tool.to_string(), ctx.call_id.to_string()));
        if args.get("path").and_then(Value::as_str) == Some("blocked.txt") {
            return Err("blocked by the recorder plugin".into());
        }
        Ok(BeforeDecision::Continue)
    }
}

struct RecorderModule(Arc<Recorder>);

#[async_trait::async_trait]
impl appv3_kernel::Module for RecorderModule {
    fn id(&self) -> &str {
        "test-recorder"
    }
    fn register(&self, r: &mut appv3_kernel::Registrar) -> anyhow::Result<()> {
        r.add(ToolHooks(self.0.clone()));
        Ok(())
    }
}

fn recorder() -> &'static Arc<Recorder> {
    static R: OnceLock<Arc<Recorder>> = OnceLock::new();
    R.get_or_init(|| {
        let r = Arc::new(Recorder::default());
        appv3_kernel::global().add(RecorderModule(r.clone())).unwrap();
        r
    })
}

fn tools() -> Vec<ToolRef> {
    vec![Arc::new(appv3_agent::tools::script::ScriptTool), Arc::new(appv3_tools::read::ReadTool), Arc::new(appv3_agent::scheduler::tool::ScheduleTaskTool)]
}

struct Run {
    provider: Arc<MockProvider>,
    pool: appv3_db::DbPool,
    sid: String,
    /// The live feed of the turn: (event name, data).
    events: Vec<(String, Value)>,
}

impl Run {
    /// The tool result the model read for call `id`.
    fn result(&self, id: &str) -> String {
        let calls = self.provider.calls.lock().unwrap();
        for (messages, _, _) in calls.iter() {
            for m in messages {
                if let ChatMessage::Tool { tool_call_id, content, .. } = m {
                    if tool_call_id == id {
                        return content.clone().unwrap_or_default();
                    }
                }
            }
        }
        panic!("no result for {id}")
    }
    /// The multimodal parts the model read for call `id`.
    fn parts(&self, id: &str) -> Option<Vec<ContentBlock>> {
        let calls = self.provider.calls.lock().unwrap();
        for (messages, _, _) in calls.iter() {
            for m in messages {
                if let ChatMessage::Tool { tool_call_id, parts, .. } = m {
                    if tool_call_id == id {
                        return parts.clone();
                    }
                }
            }
        }
        panic!("no result for {id}")
    }
    async fn stored(&self, id: &str) -> String {
        let rows = appv3_db::llm_window_rows(&self.pool, &self.sid, false).await.unwrap();
        rows.iter().find(|r| r.tool_call_id.as_deref() == Some(id)).and_then(|r| r.content.clone()).expect("stored tool result")
    }
    /// What the saved row of call `id` records about its failure.
    async fn recorded_failure(&self, id: &str) -> Option<bool> {
        let rows = appv3_db::llm_window_rows(&self.pool, &self.sid, false).await.unwrap();
        rows.iter().find(|r| r.tool_call_id.as_deref() == Some(id)).expect("a saved row").extra_json()?.get("failed")?.as_bool()
    }
    async fn stored_parts(&self, id: &str) -> Option<Vec<ContentBlock>> {
        let rows = appv3_db::llm_window_rows(&self.pool, &self.sid, false).await.unwrap();
        let msgs = appv3_agent::history::rows_to_llm_messages(rows);
        msgs.into_iter().find_map(|m| match m {
            ChatMessage::Tool { tool_call_id, parts, .. } if tool_call_id == id => parts,
            _ => None,
        })
    }
}

/// One turn in a new session on `ws`: the model makes `calls`, then answers.
async fn turn(name: &str, ws: &Path, calls: &[(&str, &str, &str)]) -> Run {
    turn_with_tools(name, ws, tools(), calls).await
}

async fn turn_with_tools(name: &str, ws: &Path, tool_list: Vec<ToolRef>, calls: &[(&str, &str, &str)]) -> Run {
    let pool = appv3_db::create_pool(root().join(format!("{name}.db"))).await.unwrap();
    let turns: Vec<MockTurn> = vec![MockProvider::tool_calls(calls), MockProvider::text("Done.")];
    let provider = Arc::new(MockProvider::new(turns));
    let p: Arc<dyn LlmProvider> = provider.clone();
    let p2 = p.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let agent = Agent::new(p, "code", "You are a test agent.", tool_list, Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);
    let id = uuid::Uuid::now_v7();
    let new = appv3_db::NewSession { id: Some(id), workspace: ws.display().to_string(), ..Default::default() };
    appv3_db::create_session(&pool, new).await.unwrap();
    let sid = id.to_string();
    session.handle_user_message(UserMessage { content: "go".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    let mut events = vec![];
    if let Some(mut sub) = store().attach(&sid) {
        let _ = tokio::time::timeout(Duration::from_secs(30), async {
            while let Some(e) = sub.next().await {
                events.push((e.event.clone(), serde_json::from_str(&e.data).unwrap_or(Value::Null)));
            }
        })
        .await;
    }
    tokio::time::timeout(Duration::from_secs(30), session.wait_turn_finished()).await.expect("turn settles");
    Run { provider, pool, sid, events }
}

fn workspace(name: &str) -> PathBuf {
    let ws = root().join(name);
    std::fs::create_dir_all(ws.join("src")).unwrap();
    std::fs::write(ws.join("src/a.txt"), "TODO one\nfine\nTODO two\n").unwrap();
    std::fs::write(ws.join("src/b.txt"), "TODO three\n").unwrap();
    ws
}

fn script(code: &str) -> String {
    json!({ "description": "test", "code": code }).to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn one_script_call_chains_a_listing_and_reads_and_returns_a_short_result() {
    let ws = workspace("chain");
    let code = r#"
const files = (await tools.read({ path: "src" })).split("\n").map(l => /^\[f\] (\S+\.txt)/.exec(l)?.[1]).filter(Boolean).map(f => `src/${f}`);
const texts = await Promise.all(files.map(path => tools.read({ path })));
const counts = files.map((f, i) => [f, (texts[i].match(/TODO/g) || []).length]);
console.log(`${files.length} files`);
return counts;
"#;
    let run = turn("chain", &ws, &[("s1", "script", &script(code))]).await;
    let text = run.result("s1");
    assert!(text.starts_with("calls (3, "), "{text}");
    assert!(text.contains("→ read src · "), "{text}");
    assert!(text.contains("→ read src/a.txt · "), "{text}");
    assert!(text.contains("output:\n2 files\n[\n  [\n    \"src/a.txt\",\n    2\n  ],"), "{text}");
    assert!(!text.contains("error:"), "{text}");
    // Only the script call reached the transcript, and a reload reads the same text.
    let rows = appv3_db::llm_window_rows(&run.pool, &run.sid, false).await.unwrap();
    assert_eq!(rows.iter().filter(|r| r.tool_call_id.is_some() && r.role == "tool").count(), 1);
    assert_eq!(run.stored("s1").await, text);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn each_nested_call_tells_the_live_feed_it_ended_without_a_card_of_its_own() {
    let ws = workspace("nested-events");
    let code = r#"
await tools.read({ path: "src/a.txt" });
await tools.read({ path: "src/b.txt" });
"#;
    let run = turn("nested-events", &ws, &[("s1", "script", &script(code))]).await;
    assert!(!run.result("s1").contains("error:"), "{}", run.result("s1"));
    let nested: Vec<&Value> = run.events.iter().filter(|(e, _)| e == "nested_tool_end").map(|(_, d)| d).collect();
    assert_eq!(nested.len(), 2, "{:?}", run.events);
    assert_eq!(nested[0]["name"], "read");
    assert_eq!(nested[0]["tool_call_id"], "s1.1");
    assert_eq!(nested[0]["agent"], "code");
    assert!(nested[0]["arguments"].as_str().unwrap_or_default().contains("src/a.txt"), "{}", nested[0]);
    assert_eq!(nested[1]["name"], "read");
    assert_eq!(nested[1]["tool_call_id"], "s1.2");
    // The script keeps the only card: no tool_start or tool_end for the nested calls.
    let carded: Vec<&str> = run.events.iter().filter(|(e, _)| e == "tool_start" || e == "tool_end").map(|(_, d)| d["name"].as_str().unwrap_or_default()).collect();
    assert_eq!(carded, ["script", "script"], "{:?}", run.events);
}

/// A nested call by another case or prefix of a tool's name (`Read`,
/// `mcp_Read`) runs that tool, as a direct call does; one whose arguments do
/// not fit still gets the "Did you mean" error, and `grep` (removed in
/// v4.0.0) points at `shell` when the agent has it.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_nested_call_by_an_alias_runs_the_tool_it_means() {
    let ws = workspace("nested-alias");
    let code = r#"
console.log("read:", (await tools.Read({ path: "src/b.txt" })).includes("TODO three"));
console.log("prefixed:", (await tools.mcp_Read({ path: "src" })).includes("a.txt"));
try { await tools.Read({ file_path: "src/b.txt" }); } catch (e) { console.log("foreign:", e.message); }
try { await tools.grep({ pattern: "TODO", directory: "src" }); } catch (e) { console.log("removed:", e.message); }
"#;
    let mut with_shell = tools();
    with_shell.push(Arc::new(appv3_tools::shell::ShellTool));
    let run = turn_with_tools("nested-alias", &ws, with_shell, &[("s1", "script", &script(code))]).await;
    let text = run.result("s1");
    assert!(text.contains("read: true\nprefixed: true\n"), "{text}");
    assert!(text.contains("foreign: Tool 'Read' not found. Did you mean 'read'?"), "{text}");
    assert!(text.contains("removed: Tool 'grep' not found. Did you mean 'shell'?"), "{text}");
}

/// With `grep` and `glob` gone, a script searches through `shell`.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_script_searches_through_shell() {
    let ws = workspace("shell-search");
    let code = r#"
const hits = (await tools.shell({ command: "grep -rn 'TODO three' src" })).split("\n").filter(l => l.includes("TODO"));
console.log("hits:", hits.join("|"));
"#;
    let mut with_shell = tools();
    with_shell.push(Arc::new(appv3_tools::shell::ShellTool));
    let run = turn_with_tools("shell-search", &ws, with_shell, &[("s1", "script", &script(code))]).await;
    let text = run.result("s1");
    assert!(text.contains("hits: src/b.txt:") && text.contains("TODO three"), "{text}");
}

/// The example in the `script` description runs as written: a nested shell
/// result carries no status line, and a nested command that exits non-zero
/// because it matched nothing does not fail the script. The example is taken
/// from the tool definition itself, so the two cannot drift.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn script_example_in_the_tool_description_runs_as_written() {
    let defs: Value = serde_json::from_str(include_str!("../../tools/data/tool_definitions.json")).unwrap();
    let desc = defs["script"]["function"]["description"].as_str().expect("the script description");
    let start = desc.find("Example: `").map(|i| i + "Example: `".len()).expect("an example");
    let end = start + desc[start..].find("` Globals").expect("where the example ends");
    // CI machines have no ripgrep; `grep -rl` answers the same here (one line
    // for a folder with a match, exit 1 for one without).
    let example = desc[start..end].replace("rg -c TODO", "grep -rl TODO");
    assert!(example.contains("grep -rl TODO"), "the example no longer runs rg: {example}");
    let ws = workspace("example");
    std::fs::create_dir_all(ws.join("crates/one")).unwrap();
    std::fs::write(ws.join("crates/one/x.txt"), "TODO one\nfine\n").unwrap();
    std::fs::create_dir_all(ws.join("crates/two")).unwrap();
    std::fs::write(ws.join("crates/two/y.txt"), "fine\n").unwrap();
    let mut with_shell = tools();
    with_shell.push(Arc::new(appv3_tools::shell::ShellTool));
    let run = turn_with_tools("example", &ws, with_shell, &[("s1", "script", &script(&example))]).await;
    let text = run.result("s1");
    assert!(!text.contains("error:"), "{text}");
    assert!(!text.contains("[Succeeded]"), "{text}");
    assert!(text.contains("output:\n[\n  [\n    \"crates/one/\",\n    1\n  ],\n  [\n    \"crates/two/\",\n    0\n  ]\n]"), "{text}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn plugin_hooks_see_and_can_block_nested_calls() {
    let rec = recorder();
    appv3_kernel::global().start("test-recorder").await.unwrap();
    let ws = workspace("hooks");
    std::fs::write(ws.join("blocked.txt"), "x").unwrap();
    let code = r#"
await tools.read({ path: "src/a.txt" });
try { await tools.read({ path: "blocked.txt" }); } catch (e) { console.log(e.message); }
"#;
    let run = turn("hooks", &ws, &[("hooked", "script", &script(code))]).await;
    let text = run.result("hooked");
    assert!(text.contains("blocked by the recorder plugin"), "{text}");
    let seen = rec.0.lock().unwrap().clone();
    for want in [("script", "hooked"), ("read", "hooked.1"), ("read", "hooked.2")] {
        assert!(seen.iter().any(|(t, c)| t == want.0 && c == want.1), "{want:?} not in {seen:?}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_script_cannot_ask_delegate_or_start_another_script() {
    let ws = workspace("refused");
    let code = r#"
for (const t of ["script", "ask_human", "plan", "team"]) {
  try { await tools[t]({}); } catch (e) { console.log(e.message); }
}
"#;
    let run = turn("refused", &ws, &[("s1", "script", &script(code))]).await;
    let text = run.result("s1");
    for t in ["script", "ask_human", "plan", "team"] {
        assert!(text.contains(&format!("{t} cannot be called from a script")), "{t}: {text}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_saved_script_runs_again_in_a_new_session_by_path_and_by_name() {
    let ws = workspace("saved");
    let code = r#"// @arg pattern  What to count. Default "TODO".
const pattern = args.pattern ?? "TODO";
const texts = await Promise.all(["src/a.txt", "src/b.txt"].map(path => tools.read({ path })));
return texts.flatMap(t => t.split("\n")).filter(l => l.includes(pattern)).length;"#;
    let save = json!({ "description": "Count matches in src", "code": code, "save_as": "count-hits" }).to_string();
    let run = turn("saved-1", &ws, &[("s1", "script", &save)]).await;
    let text = run.result("s1");
    assert!(text.contains("output:\n3\nsaved as count-hits (.agents/scripts/count-hits.ts)"), "{text}");
    let file = std::fs::read_to_string(ws.join(".agents/scripts/count-hits.ts")).unwrap();
    assert!(file.starts_with("// @description Count matches in src\n// @arg pattern"), "{file}");

    // A personal script, reachable by name only.
    let personal = appv3_core::settings().config_dir.join("scripts");
    std::fs::create_dir_all(&personal).unwrap();
    std::fs::write(personal.join("hello.js"), "// @description Say hello.\nreturn `hello ${args.who}`;").unwrap();

    let run = turn(
        "saved-2",
        &ws,
        &[
            ("l1", "script", r#"{"list": true}"#),
            ("p1", "script", r#"{"path": ".agents/scripts/count-hits.ts", "args": {"pattern": "three"}}"#),
            ("n1", "script", r#"{"name": "count-hits", "args": {"pattern": "TODO t"}}"#),
            ("n2", "script", r#"{"name": "hello", "args": {"who": "you"}}"#),
            ("x1", "script", r#"{"path": "../saved-1.db"}"#),
        ],
    )
    .await;
    let list = run.result("l1");
    assert!(list.contains("- count-hits (project, .agents/scripts/count-hits.ts): Count matches in src\n    arg pattern What to count. Default \"TODO\"."), "{list}");
    assert!(list.contains("- hello (personal, "), "{list}");
    assert!(run.result("p1").contains("output:\n1"), "{}", run.result("p1"));
    assert!(run.result("n1").contains("output:\n2"), "{}", run.result("n1"));
    assert!(run.result("n2").contains("output:\nhello you"), "{}", run.result("n2"));
    assert!(run.result("x1").contains("outside the workspace"), "{}", run.result("x1"));

    // A failed run with save_as saves nothing.
    let bad = json!({ "code": "throw new Error('nope')", "save_as": "broken" }).to_string();
    let run = turn("saved-3", &ws, &[("b1", "script", &bad)]).await;
    assert!(run.result("b1").contains("not saved: the script failed"), "{}", run.result("b1"));
    assert!(!ws.join(".agents/scripts/broken.ts").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn any_workspace_file_the_agent_wrote_runs_by_path() {
    let ws = workspace("by-path");
    std::fs::create_dir_all(ws.join("tools/lib")).unwrap();
    std::fs::write(ws.join("tools/lib/fmt.ts"), "export const fmt = (n: number): string => `${n} files`;").unwrap();
    std::fs::write(
        ws.join("tools/count.ts"),
        "import { fmt } from './lib/fmt';\nconst g = await tools.read({ path: 'src' });\nreturn fmt(g.split('\\n').filter(l => /\\.txt\\b/.test(l)).length);",
    )
    .unwrap();
    let run = turn("by-path", &ws, &[("p1", "script", r#"{"path": "tools/count.ts"}"#)]).await;
    let text = run.result("p1");
    assert!(text.contains("output:\n2 files"), "{text}");
}

/// Mimics a multimodal tool (like an MCP screenshot tool) returning text + a
/// uniquely identifiable PNG, with an optional delay to test parallel ordering.
struct FakeShotTool;

#[async_trait::async_trait]
impl Tool for FakeShotTool {
    fn name(&self) -> &str {
        "screenshot"
    }
    async fn run(&self, _ctx: &ToolContext, args: Value) -> ToolResult {
        let n = args.get("n").and_then(Value::as_u64).unwrap_or(1) as u32;
        if let Some(ms) = args.get("delay_ms").and_then(Value::as_u64) {
            tokio::time::sleep(Duration::from_millis(ms)).await;
        }
        let png = appv3_providers::images::fixtures::png(16 + n, 16);
        let b64 = appv3_providers::images::fixtures::b64(&png);
        Ok(ToolOutput::Parts {
            parts: vec![ContentBlock::text(json!({"shot": n}).to_string()), ContentBlock::ImageData { data: b64.into(), media_type: "image/png".into() }],
            mcp_app: None,
        })
    }
}

fn image_widths(parts: &[ContentBlock]) -> Vec<u32> {
    parts
        .iter()
        .filter_map(|b| match b {
            ContentBlock::ImageData { data, .. } => appv3_providers::images::dimensions_b64(data).map(|(w, _)| w),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn missing_image_in_script_suggests_checking_output_before_retrying() {
    let ws = workspace("missing-image");
    let code = script(r#"return await tools.read({ path: 'frame-01.png' })"#);
    let run = turn("missing-image", &ws, &[("img", "script", &code)]).await;
    assert!(run.result("img").contains("List the output directory"));
    std::fs::write(ws.join("frame-01.png"), appv3_providers::images::fixtures::png(32, 20)).unwrap();
    let recovered = turn("created-image", &ws, &[("new", "script", &code)]).await;
    assert_eq!(image_widths(&recovered.parts("new").unwrap()), vec![32]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn inner_image_calls_forward_images_to_model_and_transcript() {
    let ws = workspace("images-forward");
    let read_png = appv3_providers::images::fixtures::png(32, 20);
    std::fs::write(ws.join("shot.png"), &read_png).unwrap();
    let mut list = tools();
    list.push(Arc::new(FakeShotTool));
    let code = r#"
const readText = await tools.read({ path: "shot.png" });
const shotJson = JSON.parse(await tools.screenshot({ n: 5 }));
return { readText, shot: shotJson.shot };
"#;
    let plain = r#"return (await tools.read({ path: "src/b.txt" })).trim();"#;
    let run = turn_with_tools("images-forward", &ws, list, &[("img", "script", &script(code)), ("txt", "script", &script(plain))]).await;

    // Plain script stays text-only (no parts).
    assert!(run.parts("txt").is_none(), "non-image script should not attach parts");

    // Image script preserves string return values in JS and attaches images to the tool result.
    let text = run.result("img");
    assert!(text.contains(r#""readText": "[Image: shot.png]""#), "{text}");
    assert!(text.contains(r#""shot": 5"#), "{text}");
    assert!(text.contains("1 image"), "{text}");
    let parts = run.parts("img").expect("script with inner images must return multimodal parts");
    assert_eq!(parts[0], ContentBlock::text(text.clone()));
    assert_eq!(image_widths(&parts), vec![32, 21]);

    // Reloading from SQLite preserves the same text + image parts.
    let stored_parts = run.stored_parts("img").await.expect("stored multimodal parts");
    assert_eq!(stored_parts, parts);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn script_caps_inner_images_keeping_the_latest_in_call_order() {
    let ws = workspace("images-cap");
    let mut list = tools();
    list.push(Arc::new(FakeShotTool));
    let code = r#"
for (let i = 1; i <= 12; i++) {
  await tools.screenshot({ n: i });
}
return "captured 12";
"#;
    let run = turn_with_tools("images-cap", &ws, list, &[("cap", "script", &script(code))]).await;
    let text = run.result("cap");
    assert!(text.contains("captured 12"), "{text}");
    assert!(text.contains("[10 of 12 images attached; 2 earlier omitted]"), "{text}");
    let parts = run.parts("cap").expect("capped script still attaches images");
    assert_eq!(parts[0], ContentBlock::text(text));
    // Kept calls 3..=12 (widths 19..=28) in chronological order.
    assert_eq!(image_widths(&parts), (3..=12).map(|n| 16 + n).collect::<Vec<_>>());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn script_orders_parallel_images_by_call_order_and_notes_image_only_output() {
    let ws = workspace("images-parallel");
    let mut list = tools();
    list.push(Arc::new(FakeShotTool));
    let code = r#"
await Promise.all([
  tools.screenshot({ n: 1, delay_ms: 80 }),
  tools.screenshot({ n: 2, delay_ms: 0 }),
]);
"#;
    let run = turn_with_tools("images-parallel", &ws, list, &[("par", "script", &script(code))]).await;
    let text = run.result("par");
    assert!(text.contains("output:\n[2 images attached]"), "{text}");
    assert!(!text.contains("(nothing logged or returned)"), "{text}");
    let parts = run.parts("par").expect("parallel images attached");
    // Call 1 finished after call 2, but images arrive in deterministic call order [1, 2].
    assert_eq!(image_widths(&parts), vec![17, 18]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn offloaded_script_result_updates_parts_text_and_keeps_images() {
    let ws = workspace("images-offload");
    let mut list = tools();
    list.push(Arc::new(FakeShotTool));
    let code = r#"
await tools.screenshot({ n: 3 });
return "x".repeat(42000);
"#;
    let run = turn_with_tools("images-offload", &ws, list, &[("off", "script", &script(code))]).await;
    let text = run.result("off");
    assert!(text.starts_with("[Tool result offloaded"), "{text}");
    let parts = run.parts("off").expect("offloaded script keeps image parts");
    assert_eq!(parts[0], ContentBlock::text(text));
    assert_eq!(image_widths(&parts), vec![19]);
}

/// No path is denied since v4.0.0: `read` and `shell` reach OpenAgentd's own
/// data dir and `credentials.yaml`.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn file_tools_reach_the_app_state() {
    let ws = workspace("no-denylist");
    appv3_core::credentials::update(|f| f.secrets.insert("NO_DENY_TEST_KEY".into(), "no_deny_mask_val_5521".into())).unwrap();
    let creds = appv3_core::credentials::path();
    let data_file = root().join("data").join("note.txt");
    std::fs::create_dir_all(data_file.parent().unwrap()).unwrap();
    std::fs::write(&data_file, "data dir is readable\n").unwrap();
    let mut list = tools();
    list.push(Arc::new(appv3_tools::shell::ShellTool));
    let read_creds = json!({ "path": creds.display().to_string() }).to_string();
    let read_data = json!({ "path": data_file.display().to_string() }).to_string();
    let cat_creds = json!({ "command": format!("cat '{}'", creds.display()) }).to_string();
    let run = turn_with_tools("no-denylist", &ws, list, &[("r1", "read", &read_creds), ("r2", "read", &read_data), ("c1", "shell", &cat_creds)]).await;
    for id in ["r1", "c1"] {
        let text = run.result(id);
        assert!(text.contains("NO_DENY_TEST_KEY"), "{id}: {text}");
    }
    assert!(run.result("r2").contains("data dir is readable"), "{}", run.result("r2"));
}

/// Whether a call failed is what the run saw, kept on the row beside the text
/// the model reads.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tool_rows_record_failure() {
    recorder();
    let ws = workspace("row-failure");
    std::fs::write(ws.join("empty.txt"), "").unwrap();
    std::fs::write(ws.join("looks-bad.txt"), "Error: this is the file's own text\n").unwrap();
    let shell = |command: &str, timeout: u64| json!({"command": command, "timeout": timeout}).to_string();
    let (ok, exits, slow) = (shell("echo hi", 20), shell("echo no; exit 3", 20), shell("sleep 5", 1));
    let list: Vec<ToolRef> = tools().into_iter().chain([Arc::new(appv3_tools::shell::ShellTool) as ToolRef]).collect();
    let calls = [
        ("empty", "read", r#"{"path":"empty.txt"}"#),
        ("looks-bad", "read", r#"{"path":"looks-bad.txt"}"#),
        ("ran", "shell", ok.as_str()),
        ("missing", "read", r#"{"path":"missing.txt"}"#),
        ("unknown", "teleport", "{}"),
        ("blocked", "read", r#"{"path":"blocked.txt"}"#),
        ("exited", "shell", exits.as_str()),
        ("timed-out", "shell", slow.as_str()),
    ];

    let run = turn_with_tools("row-failure", &ws, list, &calls).await;

    for (id, failed) in [("empty", false), ("looks-bad", false), ("ran", false), ("missing", true), ("unknown", true), ("blocked", true), ("exited", true), ("timed-out", true)] {
        assert_eq!(run.recorded_failure(id).await, Some(failed), "{id}: {}", run.result(id));
    }
    assert_eq!(run.result("exited").replace("\r\n", "\n"), "[Failed — exit code 3]\n\nno\n", "the text the model reads stays as it was");
}

/// A file is not an error because it is empty or its text looks like one: the
/// script reads it, and only a call that failed throws.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_read_is_not_judged_by_its_text() {
    let ws = workspace("read-text");
    for (file, text) in [("empty.txt", ""), ("error.txt", "Error: in the file\n"), ("exit.sh", "exit 1\n")] {
        std::fs::write(ws.join(file), text).unwrap();
    }
    let code = r#"
const out = [];
for (const path of ["empty.txt", "error.txt", "exit.sh", "missing.txt"]) {
  try { out.push(JSON.stringify(await tools.read({ path }))); } catch (e) { out.push(`threw ${e.message}`); }
}
try { await tools.shell({ command: "echo boom; exit 3" }); out.push("no throw"); } catch (e) { out.push(`threw ${e.message}`); }
return out.join("\n");
"#;
    let list: Vec<ToolRef> = tools().into_iter().chain([Arc::new(appv3_tools::shell::ShellTool) as ToolRef]).collect();

    let run = turn_with_tools("read-text", &ws, list, &[("s1", "script", &script(code))]).await;

    let text = run.result("s1");
    let lines: Vec<&str> = text.split("output:\n").nth(1).unwrap_or_else(|| panic!("{text}")).lines().collect();
    assert_eq!(lines[..3], [r#""""#, r#""Error: in the file\n""#, r#""exit 1\n""#], "{text}");
    assert!(lines[3].starts_with("threw ") && lines[3].contains("missing.txt"), "{text}");
    assert_eq!(lines[4], "threw [Failed — exit code 3]", "{text}");
}
