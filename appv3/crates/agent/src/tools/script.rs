//! `script`: run JavaScript / TypeScript that calls the agent's own tools
//! (`await tools.shell({...})`), so a chain of calls costs one model round
//! trip and only what the script logs or returns reaches the context.
//!
//! The code runs in a fresh QuickJS sandbox (`appv3_jsplugin::script`) with
//! no I/O of its own. Each `tools.x(args)` is a nested call the agent loop
//! runs through the same path as a direct call (plugin hooks,
//! OTEL), handed to this tool as the task-local [`NESTED`]
//! runner. Tools that wait on a person, delegate, or run scripts themselves
//! are refused inside a script.
//!
//! Scripts are reusable: `save_as` stores a script that ran without error
//! under `.agents/scripts/` (or the personal `<config>/scripts/`), `list`
//! shows them, and `path` or `name` runs one again with new `args`.

use appv3_jsplugin::script::{run_script, HostCallFn, HostFuture, ScriptLimits, ScriptOutcome, ScriptSource};
use appv3_providers::ContentBlock;
use appv3_tools::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use async_trait::async_trait;
use serde_json::{json, Map, Value};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

pub const SCRIPT_TOOL: &str = "script";

/// Wall-clock limit of one script: a margin under the provider prompt-cache
/// lifetime, so the model call after a script still reads a warm cache (a
/// chain of direct calls refreshes it at every model call; a script has none
/// inside it). The same as `shell`'s longest timeout.
pub const SCRIPT_TIME_LIMIT: Duration = Duration::from_secs(crate::idle_compaction::PROMPT_CACHE_TTL.as_secs() - 30);
/// Most nested calls one script may make.
pub const MAX_SCRIPT_CALLS: usize = 200;
/// Most characters of logs and return value.
pub const MAX_SCRIPT_OUTPUT: usize = 50_000;
/// Most nested calls listed in the result; the rest are counted.
const MAX_TRACE_LINES: usize = 30;
/// Most media blocks (images) one script returns to the model; when a script
/// produces more, the latest are kept in call order.
pub const MAX_SCRIPT_IMAGES: usize = 10;

/// Result of one nested tool call inside `script`.
pub struct NestedOutput {
    pub text: String,
    pub parts: Option<Vec<ContentBlock>>,
}

/// Future returned by [`NestedCallFn`].
pub type NestedFuture = Pin<Box<dyn Future<Output = Result<NestedOutput, String>> + Send>>;
/// Runs one nested tool call for `script` through the agent loop.
pub type NestedCallFn = Arc<dyn Fn(String, Value) -> NestedFuture + Send + Sync>;

/// `extra` key of a script's row: what it ran, each a [`ran_record`].
pub const RAN_KEY: &str = "ran";
/// Most of a command and of its result's first line a [`ran_record`] keeps.
const RAN_TEXT_CHARS: usize = 400;

/// What a nested `shell` or `patch` call did, for the script's row: nested
/// calls have no rows of their own, and the goal check judges by what ran.
/// `None` for other tools and for a patch that changed nothing.
pub fn ran_record(tc: &appv3_providers::ToolCall, result: &str, failed: bool) -> Option<Value> {
    let args: Value = serde_json::from_str(&tc.function.arguments).ok()?;
    match tc.function.name.as_str() {
        "shell" => {
            let mut kept = Map::new();
            kept.insert("command".into(), json!(crate::util::head_chars(args.get("command").and_then(Value::as_str).unwrap_or(""), RAN_TEXT_CHARS)));
            for key in ["background", "stop"] {
                if let Some(v) = args.get(key) {
                    kept.insert(key.into(), v.clone());
                }
            }
            let first = crate::util::head_chars(result.lines().next().unwrap_or(""), RAN_TEXT_CHARS);
            Some(json!({"shell": kept, "result": first, "failed": failed}))
        }
        "patch" if !failed => {
            let files = patched_files(&args);
            (!files.is_empty()).then(|| json!({ "changed": files }))
        }
        _ => None,
    }
}

/// The files a `patch` call's arguments name, as they are after it.
pub fn patched_files(args: &Value) -> Vec<String> {
    let files = args.get("patch_text").and_then(Value::as_str).and_then(|t| appv3_tools::patch::parse_patch(t).ok()).unwrap_or_default();
    files.into_iter().map(|f| f.move_to.unwrap_or(f.path)).collect()
}

/// Tools a script may not call, and why.
pub fn refused_in_script(name: &str, args: &Value) -> Option<&'static str> {
    match name {
        SCRIPT_TOOL => Some("a script cannot start another script"),
        "ask_human" | "plan" | "update_goal" => Some("it waits on a person or changes the session; call it directly"),
        "team" => Some("delegating runs for longer than a script may; call it directly"),
        _ if crate::confirm::opens(name, &args.to_string()) => Some("it opens a confirmation card; call it directly"),
        _ => None,
    }
}

tokio::task_local! {
    /// Runs one nested call for the `script` call being executed: set by the
    /// agent loop around that call (see `Agent::run_tool_inner`).
    pub static NESTED: NestedCallFn;
}

pub struct ScriptTool;

/// Where saved scripts live.
#[derive(Debug, Clone, PartialEq)]
pub struct ScriptDirs {
    /// `<workspace>/.agents/scripts`, in a coding workspace.
    pub project: Option<PathBuf>,
    /// `<config>/scripts`.
    pub personal: PathBuf,
}

impl ScriptDirs {
    pub fn for_ctx(ctx: &ToolContext) -> Self {
        let project = ctx.workspace.as_ref().filter(|w| !w.is_empty()).map(|_| ctx.workspace_root().join(".agents").join("scripts"));
        Self { project, personal: appv3_core::settings().config_dir.join("scripts") }
    }
    fn in_order(&self) -> Vec<&Path> {
        self.project.iter().map(PathBuf::as_path).chain(std::iter::once(self.personal.as_path())).collect()
    }
    /// The file a saved script `name` is in: project first.
    pub fn find(&self, name: &str) -> Option<PathBuf> {
        self.in_order().into_iter().flat_map(|d| [d.join(format!("{name}.ts")), d.join(format!("{name}.js"))]).find(|p| p.is_file())
    }
    /// Where `save_as` writes.
    fn save_dir(&self) -> &Path {
        self.project.as_deref().unwrap_or(&self.personal)
    }
}

/// A saved script's header: `// @description …` and `// @arg name …` lines.
#[derive(Debug, Default, PartialEq)]
pub struct Header {
    pub description: Option<String>,
    pub args: Vec<String>,
}

/// Read the header from the comment lines at the top of `code`.
pub fn parse_header(code: &str) -> Header {
    let mut h = Header::default();
    for line in code.lines().map(str::trim) {
        if line.is_empty() {
            continue;
        }
        let Some(c) = line.strip_prefix("//") else { break };
        let c = c.trim();
        if let Some(d) = c.strip_prefix("@description") {
            h.description = Some(d.trim().to_string()).filter(|d| !d.is_empty());
        } else if let Some(a) = c.strip_prefix("@arg") {
            let a = a.split_whitespace().collect::<Vec<_>>().join(" ");
            if !a.is_empty() {
                h.args.push(a);
            }
        }
    }
    h
}

/// A name `save_as` and `name` accept: 1 to 64 of `a-z`, `0-9` and `-`, not starting with `-`.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && !name.starts_with('-') && name.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

fn list_scripts(dirs: &ScriptDirs) -> String {
    let mut seen = std::collections::HashSet::new();
    let mut out = vec![];
    for (dir, label) in dirs.project.iter().map(|d| (d.as_path(), "project")).chain(std::iter::once((dirs.personal.as_path(), "personal"))) {
        let Ok(rd) = std::fs::read_dir(dir) else { continue };
        let mut files: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.is_file() && matches!(p.extension().and_then(|e| e.to_str()), Some("ts" | "js"))).collect();
        files.sort();
        for f in files {
            let Some(name) = f.file_stem().and_then(|s| s.to_str()).map(String::from) else { continue };
            if !valid_name(&name) || !seen.insert(name.clone()) {
                continue;
            }
            let h = parse_header(&std::fs::read_to_string(&f).unwrap_or_default());
            let shown = if label == "project" { format!(".agents/scripts/{}", f.file_name().unwrap_or_default().to_string_lossy()) } else { f.display().to_string() };
            let mut entry = format!("- {name} ({label}, {shown}): {}", h.description.as_deref().unwrap_or("no description"));
            for a in &h.args {
                entry.push_str(&format!("\n    arg {a}"));
            }
            out.push(entry);
        }
    }
    if out.is_empty() {
        "No saved scripts. Save one with save_as after it runs without error.".into()
    } else {
        format!("Saved scripts (run with name or path, and args):\n{}", out.join("\n"))
    }
}

/// One nested call, as the trace shows it.
#[derive(Debug, Clone)]
struct CallRecord {
    name: String,
    target: String,
    /// `None` while running.
    end: Option<CallEnd>,
}

#[derive(Debug, Clone)]
enum CallEnd {
    Ok { ms: u128, size: String },
    Failed { error: String },
}

fn clip(s: &str, n: usize) -> String {
    let one_line = s.split_whitespace().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= n {
        one_line
    } else {
        format!("{}…", one_line.chars().take(n.saturating_sub(1)).collect::<String>())
    }
}

/// What a nested call works on, in a few words (`rg -n TODO crates/agent`).
pub fn call_target(name: &str, args: &Value) -> String {
    let s = |k: &str| args.get(k).and_then(Value::as_str).filter(|v| !v.is_empty());
    let t = match name {
        "mcp" => {
            let action = s("action").unwrap_or("call");
            match (s("server"), s("tool"), s("query")) {
                (Some(srv), Some(tool), _) => format!("{action} {srv}/{tool}"),
                (_, _, Some(q)) => format!("{action} \"{q}\""),
                (Some(srv), None, _) => format!("{action} {srv}"),
                _ => action.to_string(),
            }
        }
        _ => ["command", "path", "pattern", "query", "url", "action", "name", "content"].iter().find_map(|k| s(k)).unwrap_or("").to_string(),
    };
    clip(&t, 60)
}

/// `14 lines` / `52 chars`, with `, 1 image` / `, 2 images` when media came back.
fn result_size(text: &str, images: usize) -> String {
    let lines = text.lines().filter(|l| !l.trim().is_empty()).count();
    let text_size = if lines > 1 { format!("{lines} lines") } else { format!("{} chars", text.chars().count()) };
    match images {
        0 => text_size,
        1 => format!("{text_size}, 1 image"),
        n => format!("{text_size}, {n} images"),
    }
}

fn is_media(block: &ContentBlock) -> bool {
    match block {
        ContentBlock::Text { .. } => false,
        ContentBlock::ImageData { .. } | ContentBlock::ImageUrl { .. } | ContentBlock::MediaFile { .. } => true,
    }
}

/// Collects non-text blocks from nested calls in deterministic `(call_idx, part_idx)`
/// order, keeping at most `limit` latest blocks so memory and context stay bounded.
struct ImageCollector {
    limit: usize,
    total: usize,
    kept: Vec<(usize, usize, ContentBlock)>,
}

impl ImageCollector {
    fn new(limit: usize) -> Self {
        Self { limit, total: 0, kept: Vec::new() }
    }

    /// Record media blocks from nested call `call_idx`; returns how many were found.
    fn push(&mut self, call_idx: usize, parts: Option<Vec<ContentBlock>>) -> usize {
        let Some(parts) = parts else { return 0 };
        let mut count = 0;
        for (part_idx, block) in parts.into_iter().filter(is_media).enumerate() {
            count += 1;
            self.total += 1;
            if self.limit == 0 {
                continue;
            }
            let pos = self.kept.partition_point(|(ci, pi, _)| (*ci, *pi) <= (call_idx, part_idx));
            self.kept.insert(pos, (call_idx, part_idx, block));
            if self.kept.len() > self.limit {
                self.kept.remove(0);
            }
        }
        count
    }

    fn into_parts(self) -> (Vec<ContentBlock>, usize) {
        let images = self.kept.into_iter().map(|(_, _, b)| b).collect();
        (images, self.total)
    }
}

impl CallRecord {
    /// The line in the result: `→ shell rg -n TODO · 41 ms · 11 lines`.
    fn line(&self) -> String {
        let head = if self.target.is_empty() { format!("→ {}", self.name) } else { format!("→ {} {}", self.name, self.target) };
        match &self.end {
            None => format!("{head} · cancelled"),
            Some(CallEnd::Ok { ms, size }) => format!("{head} · {ms} ms · {size}"),
            Some(CallEnd::Failed { error, .. }) => format!("{head} · error: {}", clip(error, 160)),
        }
    }
}

/// The text the model gets: the call trace, then output, then any error.
fn render(outcome: &ScriptOutcome, calls: &[CallRecord], elapsed: Duration, saved: Option<&str>, kept_images: usize, total_images: usize) -> String {
    let mut out = format!("calls ({}, {:.1} s):", calls.len(), elapsed.as_secs_f64());
    for c in calls.iter().take(MAX_TRACE_LINES) {
        out.push('\n');
        out.push_str(&c.line());
    }
    if calls.len() > MAX_TRACE_LINES {
        out.push_str(&format!("\n… {} more", calls.len() - MAX_TRACE_LINES));
    }
    out.push_str("\noutput:");
    let body: Vec<&str> = [outcome.logs.as_str(), outcome.value.as_deref().unwrap_or("")].into_iter().filter(|s| !s.is_empty()).collect();
    if body.is_empty() {
        if kept_images == 0 && total_images == 0 {
            out.push_str("\n(nothing logged or returned)");
        } else if kept_images == total_images {
            let noun = if kept_images == 1 { "image" } else { "images" };
            out.push_str(&format!("\n[{kept_images} {noun} attached]"));
        }
    } else {
        out.push('\n');
        out.push_str(&body.join("\n"));
    }
    if outcome.truncated {
        out.push_str(&format!("\n[output cut at {MAX_SCRIPT_OUTPUT} characters: log less]"));
    }
    if total_images > kept_images {
        let omitted = total_images - kept_images;
        out.push_str(&format!("\n[{kept_images} of {total_images} images attached; {omitted} earlier omitted]"));
    }
    if let Some(e) = &outcome.error {
        out.push_str("\nerror: ");
        out.push_str(e);
        if outcome.timed_out {
            out.push_str(". The limit keeps the prompt cache warm. Split the work into smaller scripts, or run long commands with shell background=true and wait=true: their result arrives as a message.");
        }
    }
    if let Some(s) = saved {
        out.push('\n');
        out.push_str(s);
    }
    out
}

enum Source {
    Inline(String),
    File(PathBuf),
    List,
}

fn parse_source(ctx: &ToolContext, args: &Value, dirs: &ScriptDirs) -> Result<Source, ToolError> {
    let s = |k: &str| args.get(k).and_then(Value::as_str).map(str::trim).filter(|v| !v.is_empty());
    let list = args.get("list").and_then(crate::tools::lax_bool).unwrap_or(false);
    let given = [s("code").is_some(), s("path").is_some(), s("name").is_some(), list].iter().filter(|b| **b).count();
    if given != 1 {
        return Err(ToolError::Argument("Give exactly one of code, path, name or list.".into()));
    }
    if list {
        return Ok(Source::List);
    }
    if let Some(code) = args.get("code").and_then(Value::as_str).filter(|c| !c.trim().is_empty()) {
        return Ok(Source::Inline(code.to_string()));
    }
    if let Some(name) = s("name") {
        if !valid_name(name) {
            return Err(ToolError::Argument(format!("'{name}' is not a script name: use lowercase letters, digits and '-'.")));
        }
        return dirs.find(name).map(Source::File).ok_or_else(|| ToolError::Execution(format!("No saved script named '{name}'. Call script with list: true to see them.")));
    }
    let raw = s("path").unwrap_or_default();
    let resolved = ctx.paths.resolve_input(raw)?;
    if !resolved.starts_with(&ctx.paths.workspace_root) {
        return Err(ToolError::Execution(format!("'{raw}' is outside the workspace: path runs workspace files only (use name for a personal script).")));
    }
    if !matches!(resolved.extension().and_then(|e| e.to_str()), Some("ts" | "js" | "mts" | "mjs")) {
        return Err(ToolError::Execution(format!("'{raw}' is not a .ts or .js file.")));
    }
    if !resolved.is_file() {
        return Err(ToolError::Execution(format!("File not found: {}", ctx.paths.display_path(&resolved))));
    }
    Ok(Source::File(resolved))
}

/// Shorten a nested `shell` call's timeout to the time the script has left.
fn clamp_shell_timeout(args: &mut Value, left: Duration) {
    let left_s = left.as_secs().max(1);
    let asked = ["timeout", "timeout_seconds"].iter().find_map(|k| args.get(*k).and_then(Value::as_u64)).unwrap_or(appv3_tools::shell::DEFAULT_TIMEOUT_SECONDS);
    if asked > left_s {
        if let Some(o) = args.as_object_mut() {
            o.remove("timeout_seconds");
            o.insert("timeout".into(), Value::from(left_s));
        }
    }
}

#[async_trait]
impl Tool for ScriptTool {
    fn name(&self) -> &str {
        SCRIPT_TOOL
    }

    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let dirs = ScriptDirs::for_ctx(ctx);
        let source = parse_source(ctx, &args, &dirs)?;
        let (code, file) = match source {
            Source::List => return Ok(ToolOutput::text(list_scripts(&dirs))),
            Source::Inline(code) => (code, None),
            Source::File(f) => (std::fs::read_to_string(&f).map_err(|e| ToolError::Execution(format!("Cannot read {}: {e}", f.display())))?, Some(f)),
        };
        let save_as = args.get("save_as").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
        if let Some(n) = save_as {
            if file.is_some() {
                return Err(ToolError::Argument("save_as works with code only; the script is already a file.".into()));
            }
            if !valid_name(n) {
                return Err(ToolError::Argument(format!("save_as '{n}' is not a script name: use 1 to 64 lowercase letters, digits and '-'.")));
            }
        }
        let Ok(runner) = NESTED.try_with(Arc::clone) else {
            return Err(ToolError::Execution("script runs only inside an agent turn".into()));
        };
        let script_args = match args.get("args") {
            None | Some(Value::Null) => Value::Object(Map::new()),
            Some(v @ Value::Object(_)) => v.clone(),
            Some(_) => return Err(ToolError::Argument("args must be an object.".into())),
        };

        let started = Instant::now();
        let deadline = started + SCRIPT_TIME_LIMIT;
        let calls: Arc<Mutex<Vec<CallRecord>>> = Arc::default();
        let images: Arc<Mutex<ImageCollector>> = Arc::new(Mutex::new(ImageCollector::new(MAX_SCRIPT_IMAGES)));
        let sink = ctx.output.clone();
        let trace = calls.clone();
        let collected = images.clone();
        let host: HostCallFn = Arc::new(move |name: String, mut call_args: Value| -> HostFuture {
            let target = call_target(&name, &call_args);
            let idx = {
                let mut c = trace.lock().unwrap();
                c.push(CallRecord { name: name.clone(), target: target.clone(), end: None });
                c.len()
            };
            if let Some(s) = &sink {
                s(format!("▸ {idx} {name} {target}\n"));
            }
            let (runner, trace, sink, collected) = (runner.clone(), trace.clone(), sink.clone(), collected.clone());
            Box::pin(async move {
                let t = Instant::now();
                if name == "shell" {
                    clamp_shell_timeout(&mut call_args, deadline.saturating_duration_since(Instant::now()));
                }
                let result = runner(name, call_args).await;
                let ms = t.elapsed().as_millis();
                let (end, js_result) = match result {
                    Ok(out) => {
                        let img_count = collected.lock().unwrap().push(idx, out.parts);
                        (CallEnd::Ok { ms, size: result_size(&out.text, img_count) }, Ok(out.text))
                    }
                    Err(e) => (CallEnd::Failed { error: e.clone() }, Err(e)),
                };
                let line = match &end {
                    CallEnd::Ok { ms, size } => format!("✓ {idx} {ms} ms · {size}\n"),
                    CallEnd::Failed { error, .. } => format!("✗ {idx} error: {}\n", clip(error, 160)),
                };
                if let Some(rec) = trace.lock().unwrap().get_mut(idx - 1) {
                    rec.end = Some(end);
                }
                if let Some(s) = &sink {
                    s(line);
                }
                js_result
            })
        });
        let limits = ScriptLimits { timeout: SCRIPT_TIME_LIMIT, max_calls: MAX_SCRIPT_CALLS, max_output: MAX_SCRIPT_OUTPUT, ..Default::default() };
        let outcome = run_script(ScriptSource { code: code.clone(), file, args: script_args }, limits, host).await;

        let mut saved = None;
        if let Some(name) = save_as {
            saved = Some(if outcome.error.is_some() {
                "not saved: the script failed".to_string()
            } else {
                match save_script(&dirs, name, &code, args.get("description").and_then(Value::as_str)) {
                    Ok(p) => format!("saved as {name} ({})", p),
                    Err(e) => format!("not saved: {e}"),
                }
            });
        }
        let records = calls.lock().unwrap().clone();
        let (kept_images, total_images) = std::mem::replace(&mut *images.lock().unwrap(), ImageCollector::new(0)).into_parts();
        let rendered = render(&outcome, &records, started.elapsed(), saved.as_deref(), kept_images.len(), total_images);
        if kept_images.is_empty() {
            Ok(ToolOutput::text(rendered))
        } else {
            let mut parts = Vec::with_capacity(1 + kept_images.len());
            parts.push(ContentBlock::text(rendered));
            parts.extend(kept_images);
            Ok(ToolOutput::Parts { parts, mcp_app: None })
        }
    }
}

/// Write `code` as script `name`, adding a `@description` line when it has none.
fn save_script(dirs: &ScriptDirs, name: &str, code: &str, description: Option<&str>) -> Result<String, String> {
    let dir = dirs.save_dir();
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    // A TypeScript script keeps working as a `.ts` file, and plain JavaScript is valid TypeScript.
    let path = dir.join(format!("{name}.ts"));
    let mut text = String::new();
    if parse_header(code).description.is_none() {
        if let Some(d) = description.map(str::trim).filter(|d| !d.is_empty()) {
            text.push_str(&format!("// @description {}\n", d.replace('\n', " ")));
        }
    }
    text.push_str(code.trim_end());
    text.push('\n');
    let stale_js = dir.join(format!("{name}.js"));
    appv3_core::secret_files::write_atomic(&path, &text).map_err(|e| format!("cannot write {}: {e}", path.display()))?;
    if stale_js.is_file() {
        let _ = std::fs::remove_file(stale_js);
    }
    Ok(if Some(dir) == dirs.project.as_deref() { format!(".agents/scripts/{name}.ts") } else { path.display().to_string() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn headers_come_from_the_leading_comments() {
        let h = parse_header("\n// @description Count TODOs per crate.\n// @arg pattern   Regex to count.\n// plain note\nconst a = 1;\n// @arg late ignored");
        assert_eq!(h, Header { description: Some("Count TODOs per crate.".into()), args: vec!["pattern Regex to count.".into()] });
        assert_eq!(parse_header("const a = 1;"), Header::default());
    }

    #[test]
    fn names_are_plain() {
        for ok in ["count-todos", "a", "x1-2"] {
            assert!(valid_name(ok), "{ok}");
        }
        for no in ["", "-a", "A", "a_b", "a/b", "../x", "a.ts", &"a".repeat(65)] {
            assert!(!valid_name(no), "{no}");
        }
    }

    #[test]
    fn targets_are_short() {
        assert_eq!(call_target("shell", &json!({"command": "rg -n TODO crates/agent"})), "rg -n TODO crates/agent");
        assert_eq!(call_target("mcp", &json!({"action": "call", "server": "github", "tool": "list_issues"})), "call github/list_issues");
        assert_eq!(call_target("read", &json!({"path": "a.txt"})), "a.txt");
        assert_eq!(call_target("schedule", &json!({})), "");
        assert_eq!(call_target("shell", &json!({"command": "x".repeat(100)})).chars().count(), 60);
    }

    #[test]
    fn refusals_cover_people_delegation_and_recursion() {
        for (name, args) in [("script", json!({})), ("ask_human", json!({})), ("plan", json!({})), ("team", json!({})), ("update_goal", json!({}))] {
            assert!(refused_in_script(name, &args).is_some(), "{name}");
        }
        assert!(refused_in_script("shell", &json!({})).is_none());
    }

    #[test]
    fn shell_timeouts_shrink_to_the_time_left() {
        let mut a = json!({"command": "sleep 1000"});
        clamp_shell_timeout(&mut a, Duration::from_secs(30));
        assert_eq!(a["timeout"], 30);
        let mut a = json!({"command": "x", "timeout": 5});
        clamp_shell_timeout(&mut a, Duration::from_secs(30));
        assert_eq!(a["timeout"], 5);
        // The old name is read too, and replaced when shortened.
        let mut a = json!({"command": "x", "timeout_seconds": 1000});
        clamp_shell_timeout(&mut a, Duration::from_secs(30));
        assert_eq!(a, json!({"command": "x", "timeout": 30}));
    }

    #[test]
    fn the_result_lists_calls_then_output_then_the_error() {
        let calls = vec![
            CallRecord { name: "shell".into(), target: "ls *.toml".into(), end: Some(CallEnd::Ok { ms: 8, size: "14 lines".into() }) },
            CallRecord { name: "read".into(), target: "x".into(), end: Some(CallEnd::Failed { error: "File not found: x".into() }) },
            CallRecord { name: "mcp".into(), target: "call a/b".into(), end: None },
        ];
        let o = ScriptOutcome {
            logs: "hi".into(),
            value: Some("42".into()),
            error: Some("stopped after 270 s, the time limit of a script".into()),
            timed_out: true,
            ..Default::default()
        };
        let text = render(&o, &calls, Duration::from_millis(1800), None, 0, 0);
        assert!(
            text.starts_with(
                "calls (3, 1.8 s):\n→ shell ls *.toml · 8 ms · 14 lines\n→ read x · error: File not found: x\n→ mcp call a/b · cancelled\noutput:\nhi\n42\nerror: stopped after 270 s"
            ),
            "{text}"
        );
        assert!(text.contains("shell background=true"), "{text}");
        // The closed row's summary is read back from this text.
        assert_eq!(appv3_db::api::script_run("script", &text), Some(serde_json::json!({"calls": 3, "stopped": true})));
        let many: Vec<CallRecord> = (0..35).map(|i| CallRecord { name: "read".into(), target: i.to_string(), end: Some(CallEnd::Ok { ms: 1, size: "1 chars".into() }) }).collect();
        let text = render(&ScriptOutcome::default(), &many, Duration::ZERO, Some("saved as x (.agents/scripts/x.ts)"), 0, 0);
        assert!(text.contains("\n… 5 more\noutput:\n(nothing logged or returned)\nsaved as x"), "{text}");
        assert_eq!(appv3_db::api::script_run("script", &text), Some(serde_json::json!({"calls": 35, "saved": "x"})));
    }

    #[test]
    fn image_collector_orders_by_call_and_keeps_latest_within_limit() {
        let img = |s: &str| ContentBlock::ImageData { data: s.into(), media_type: "image/png".into() };
        let mut c = ImageCollector::new(3);
        // Out-of-order completion: call 3 finishes before call 1 and call 2.
        assert_eq!(c.push(3, Some(vec![ContentBlock::text("ignored"), img("c")])), 1);
        assert_eq!(c.push(1, Some(vec![img("a1"), img("a2")])), 2);
        assert_eq!(c.push(2, Some(vec![img("b")])), 1);
        assert_eq!(c.push(4, Some(vec![ContentBlock::text("only text")])), 0);
        let (kept, total) = c.into_parts();
        assert_eq!(total, 4);
        // Dropped earliest ("a1"), kept "a2", "b", "c" in call order.
        assert_eq!(kept, vec![img("a2"), img("b"), img("c")]);
    }

    #[test]
    fn render_notes_attached_and_omitted_images_while_preserving_script_run() {
        let calls = vec![CallRecord { name: "read".into(), target: "a.png".into(), end: Some(CallEnd::Ok { ms: 5, size: result_size("[Image: a.png]", 1) }) }];
        let one = render(&ScriptOutcome::default(), &calls, Duration::from_millis(100), None, 1, 1);
        assert!(one.contains("→ read a.png · 5 ms · 14 chars, 1 image\noutput:\n[1 image attached]"), "{one}");
        assert_eq!(appv3_db::api::script_run("script", &one), Some(serde_json::json!({"calls": 1})));

        let capped =
            render(&ScriptOutcome { value: Some("ok".into()), ..Default::default() }, &calls, Duration::from_millis(200), Some("saved as snap (.agents/scripts/snap.ts)"), 10, 14);
        assert!(capped.contains("output:\nok\n[10 of 14 images attached; 4 earlier omitted]\nsaved as snap"), "{capped}");
        assert_eq!(appv3_db::api::script_run("script", &capped), Some(serde_json::json!({"calls": 1, "saved": "snap"})));
    }

    #[test]
    fn the_time_limit_stays_under_the_prompt_cache_lifetime() {
        assert!(SCRIPT_TIME_LIMIT < crate::idle_compaction::PROMPT_CACHE_TTL);
        assert_eq!(SCRIPT_TIME_LIMIT.as_secs(), appv3_tools::shell::MAX_TIMEOUT_SECONDS);
    }
}
