//! Built-in agent tools.
//!
//! Model-facing definitions come from `data/tool_definitions.json`.
//! Session-bound tools (ask_human, team, skill, schedule, …) live in
//! the agent crate and implement the same [`Tool`] trait.
#![deny(unsafe_code)]

pub mod arg_check;
pub mod args;
pub mod ignores;
pub mod jobs;
pub mod lsp;
pub mod memory;
pub mod patch;
pub mod paths;
pub mod read;
pub mod shell;
mod shell_env;
pub mod shell_snapshot;
pub mod web;
pub mod web_search;
pub mod worktree_folder;

use appv3_providers::ContentBlock;
use async_trait::async_trait;
use serde_json::Value;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

pub use paths::WorkspacePaths;

const CONTRACT_JSON: &str = include_str!("../data/tool_definitions.json");

/// The tool definition for *name*, exactly as it is sent to the model.
pub fn contract_definition(name: &str) -> Option<Value> {
    static C: OnceLock<serde_json::Map<String, Value>> = OnceLock::new();
    let map = C.get_or_init(|| serde_json::from_str(CONTRACT_JSON).expect("tool contract json"));
    let mut def = map.get(name).cloned()?;
    if name == "shell" {
        if let Some(desc) = def.pointer_mut("/function/description") {
            let s = desc.as_str().unwrap_or("").to_string();
            let base = s.split(" Environment: ").next().unwrap_or(&s).to_string();
            *desc = Value::String(format!("{base} {}", shell::environment_summary()));
        }
    }
    Some(def)
}

/// What keeps a tool definition from reaching every model as written: a
/// field without a description, or a schema key a provider adapter drops
/// (so its rule never reaches that provider's models). Empty when clean.
pub fn schema_problems(def: &Value) -> Vec<String> {
    fn walk(props: &serde_json::Map<String, Value>, path: &str, out: &mut Vec<String>) {
        for (name, field) in props {
            let at = format!("{path}.{name}");
            if field.get("description").and_then(Value::as_str).is_none_or(|d| d.trim().is_empty()) {
                out.push(format!("{at}: no description"));
            }
            for key in appv3_providers::google::UNSUPPORTED_SCHEMA_KEYS {
                if field.get(*key).is_some() {
                    out.push(format!("{at}: uses '{key}', which a provider adapter drops"));
                }
            }
            if let Some(inner) = field.pointer("/items/properties").and_then(Value::as_object) {
                walk(inner, &format!("{at}[]"), out);
            }
        }
    }
    let name = def.pointer("/function/name").and_then(Value::as_str).unwrap_or("?");
    let mut out = vec![];
    if let Some(props) = def.pointer("/function/parameters/properties").and_then(Value::as_object) {
        walk(props, name, &mut out);
    }
    out
}

/// Callback for streaming partial tool output.
pub type OutputSink = Arc<dyn Fn(String) + Send + Sync>;

/// Runtime context injected into every tool call.
#[derive(Clone)]
pub struct ToolContext {
    pub session_id: Option<String>,
    pub agent_name: String,
    pub tool_call_id: String,
    pub paths: Arc<WorkspacePaths>,
    /// Coding workspace (`_workspace`), when the session has one.
    pub workspace: Option<String>,
    pub output: Option<OutputSink>,
    /// Mutable per-run metadata (`state.metadata`), e.g. `end_turn`.
    pub metadata: Arc<std::sync::Mutex<serde_json::Map<String, Value>>>,
    /// Snapshot of `state.messages_for_llm` (only populated when a tool needs it).
    pub messages: Option<Arc<Vec<appv3_providers::ChatMessage>>>,
}

impl ToolContext {
    pub fn workspace_root(&self) -> PathBuf {
        self.paths.workspace_root.clone()
    }
    /// `{DATA_DIR}/sessions/<sid>` (or the sessions root when no session).
    pub fn artifacts_dir(&self) -> PathBuf {
        paths::session_artifacts_dir(self.session_id.as_deref())
    }
}

/// Tool return value.
#[derive(Debug, Clone, PartialEq)]
pub enum ToolOutput {
    Text(String),
    /// What the model reads of a call that ran and failed, such as a command
    /// with a non-zero exit. An error with no output of its own is a
    /// [`ToolError`].
    Failed(String),
    Parts {
        parts: Vec<ContentBlock>,
        mcp_app: Option<Value>,
    },
}

impl ToolOutput {
    pub fn text(s: impl Into<String>) -> Self {
        ToolOutput::Text(s.into())
    }
    pub fn failed(s: impl Into<String>) -> Self {
        ToolOutput::Failed(s.into())
    }
}

/// Control-flow suspensions that unwind the loop (not failures).
#[derive(Debug, Clone)]
pub enum Suspension {
    Question { question_id: String, session_id: String },
}

#[derive(Debug, Clone, thiserror::Error)]
pub enum ToolError {
    #[error("{0}")]
    Argument(String),
    #[error("{0}")]
    Execution(String),
    /// The full model-facing message, see [`unknown_tool_message`].
    #[error("{0}")]
    NotFound(String),
    #[error("suspended")]
    Suspended(Suspension),
}

impl ToolError {
    pub fn exec(e: impl std::fmt::Display) -> Self {
        ToolError::Execution(e.to_string())
    }
}

impl From<std::io::Error> for ToolError {
    fn from(e: std::io::Error) -> Self {
        ToolError::Execution(e.to_string())
    }
}

pub type ToolResult = Result<ToolOutput, ToolError>;

/// What a tool's calls do, which decides when they run beside the other
/// calls of their step (the agent's dispatcher).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolEffect {
    /// It only reads: it may run together with other reads.
    Reads,
    /// It writes workspace files: a step with such a call runs its calls in
    /// the order written.
    Edits,
    /// Anything else, such as a command or an MCP or plugin tool. In a step
    /// that runs in order, it runs alone.
    Acts,
}

#[async_trait]
pub trait Tool: Send + Sync {
    fn name(&self) -> &str;
    fn effect(&self) -> ToolEffect {
        ToolEffect::Acts
    }
    /// OpenAI-style definition `{"type":"function","function":{...}}`.
    fn definition(&self) -> Value {
        contract_definition(self.name()).unwrap_or_else(
            || serde_json::json!({"type": "function", "function": {"name": self.name(), "description": "", "parameters": {"type": "object", "properties": {}, "required": []}}}),
        )
    }
    /// Definition rendered for a specific run (dynamic descriptions, e.g.
    /// `skill`).
    fn definition_for(&self, _ctx: &ToolContext) -> Value {
        self.definition()
    }
    /// The arguments with every name spelled the way `run` resolves it, for a
    /// tool that takes one thing under several spellings: permission rules
    /// judge these, and these run. `None` when it cannot tell now.
    fn resolved_args(&self, _ctx: &ToolContext, _args: &Value) -> Option<Value> {
        None
    }
    /// Run with raw LLM arguments (already JSON-parsed).
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult;
}

pub type ToolRef = Arc<dyn Tool>;

/// Name → tool map, preserving registration order for the definitions list.
#[derive(Clone, Default)]
pub struct ToolSet {
    order: Vec<String>,
    map: HashMap<String, ToolRef>,
}

impl ToolSet {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn add(&mut self, t: ToolRef) {
        let n = t.name().to_string();
        if !self.map.contains_key(&n) {
            self.order.push(n.clone());
        }
        self.map.insert(n, t);
    }
    pub fn get(&self, name: &str) -> Option<&ToolRef> {
        self.map.get(name)
    }
    pub fn contains(&self, name: &str) -> bool {
        self.map.contains_key(name)
    }
    pub fn names(&self) -> Vec<String> {
        self.order.clone()
    }
    pub fn definitions(&self) -> Vec<Value> {
        self.order.iter().filter_map(|n| self.map.get(n)).map(|t| t.definition()).collect()
    }
    pub fn definitions_for(&self, ctx: &ToolContext) -> Vec<Value> {
        self.order.iter().filter_map(|n| self.map.get(n)).map(|t| t.definition_for(ctx)).collect()
    }
    pub fn remove(&mut self, name: &str) {
        self.map.remove(name);
        self.order.retain(|n| n != name);
    }
    /// Reorder the definitions list by `key` of each name (stable).
    pub fn sort_by_key<K: Ord>(&mut self, mut key: impl FnMut(&str) -> K) {
        self.order.sort_by_key(|n| key(n));
    }
}

pub const TOOL_TIMEOUT_SECONDS: u64 = 300;

/// Result of executing one tool call.
#[derive(Debug, Clone)]
pub struct ExecOutcome {
    pub text: String,
    pub parts: Option<Vec<ContentBlock>>,
    pub mcp_app: Option<Value>,
    /// The call did not do what it was asked. Known here only: the text of a
    /// successful read can look like an error.
    pub failed: bool,
}

/// Innermost executor: parse args, look up, run, coerce result, format errors.
/// Returns `Err` only for suspensions.
pub async fn execute(tools: &ToolSet, ctx: &ToolContext, name: &str, raw_args: &str) -> Result<ExecOutcome, Suspension> {
    let start = std::time::Instant::now();
    tracing::info!("tool_start agent={} tool={} id={} args={}", ctx.agent_name, name, ctx.tool_call_id, raw_args.chars().take(500).collect::<String>());
    let res: Result<ToolOutput, ToolError> = async {
        let args: Value = if raw_args.is_empty() {
            Value::Object(Default::default())
        } else {
            serde_json::from_str(raw_args)
                .map_err(|e| ToolError::Argument(format!("Could not parse arguments for tool '{name}': {}. Raw: {}", py_json_error(&e), py_repr_str(raw_args))))?
        };
        let tool = tools.get(name).ok_or_else(|| ToolError::NotFound(unknown_tool_message(tools, name)))?;
        if raw_args.is_empty() {
            let def = tool.definition();
            let mut req: Vec<String> = def
                .pointer("/function/parameters/required")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                .unwrap_or_default();
            if !req.is_empty() {
                req.sort();
                return Err(ToolError::Argument(format!("No arguments received for '{name}' (requires {}). Retry with a smaller payload.", req.join(", "))));
            }
        }
        if name == "shell" {
            tool.run(ctx, args).await
        } else {
            match tokio::time::timeout(std::time::Duration::from_secs(TOOL_TIMEOUT_SECONDS), tool.run(ctx, args)).await {
                Ok(r) => r,
                Err(_) => Err(ToolError::Execution(format!("Tool '{name}' timed out after {TOOL_TIMEOUT_SECONDS}.0s."))),
            }
        }
    }
    .await;
    let elapsed = start.elapsed().as_secs_f64();
    let failed = matches!(res, Ok(ToolOutput::Failed(_)) | Err(_));
    match res {
        Ok(ToolOutput::Text(t) | ToolOutput::Failed(t)) => {
            tracing::info!("tool_done agent={} tool={} elapsed={:.2}s result_len={}", ctx.agent_name, name, elapsed, t.chars().count());
            Ok(ExecOutcome { text: t, parts: None, mcp_app: None, failed })
        }
        Ok(ToolOutput::Parts { mut parts, mcp_app }) => {
            // Tool images: shrink oversized ones and store PNGs as lossless WebP, off the runtime.
            let t = std::time::Instant::now();
            let fitted = appv3_providers::images::fit_tool_parts(&mut parts).await;
            if fitted > 0 {
                tracing::debug!("tool_images_fitted tool={name} count={fitted} ms={}", t.elapsed().as_millis());
            }
            let mut text = parts
                .iter()
                .filter_map(|p| match p {
                    ContentBlock::Text { text } => Some(text.as_str()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join(" ");
            if text.is_empty() {
                text = parts
                    .iter()
                    .filter_map(|p| match p {
                        ContentBlock::ImageUrl { media_type, .. } => Some(format!("[image_url: {}]", media_type.clone().unwrap_or_else(|| "?".into()))),
                        ContentBlock::ImageData { media_type, .. } => Some(format!("[image: {media_type}]")),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join(" ");
            }
            Ok(ExecOutcome { text, parts: Some(parts), mcp_app, failed })
        }
        Err(ToolError::Suspended(s)) => Err(s),
        Err(e) => {
            tracing::warn!("tool_error agent={} tool={} elapsed={:.2}s error={}", ctx.agent_name, name, elapsed, e);
            Ok(ExecOutcome { text: format!("Error: {e}"), parts: None, mcp_app: None, failed })
        }
    }
}

pub use appv3_core::pystr::py_repr_str;

/// Names other harnesses give the tools models reach for, which mean one of ours.
const TOOL_ALIASES: &[(&str, &str)] = &[
    ("bash", "shell"),
    ("sh", "shell"),
    ("terminal", "shell"),
    ("run_command", "shell"),
    ("exec", "shell"),
    ("run", "shell"),
    ("edit", "patch"),
    ("write", "patch"),
    ("write_file", "patch"),
    ("create_file", "patch"),
    ("edit_file", "patch"),
    ("apply_patch", "patch"),
    ("str_replace", "patch"),
    ("str_replace_based_edit_tool", "patch"),
    ("ls", "read"),
    ("cat", "read"),
    ("read_file", "read"),
    ("view", "read"),
    ("find", "shell"),
    ("search", "shell"),
    ("grep", "shell"),
    ("glob", "shell"),
    ("load_skill", "skill"),
    // Our own former names: sessions from before the renames call them.
    ("browser", "preview"),
    ("ask_user", "ask_human"),
    ("web_search", "web"),
    ("web_fetch", "web"),
];

/// `name` in lower case with `_` for `-` and no harness prefix (`functions.`).
fn normalized(name: &str) -> String {
    let mut wanted = name.to_ascii_lowercase().replace('-', "_");
    for prefix in ["functions.", "default_api.", "default_api:", "mcp__", "mcp_", "tools."] {
        if let Some(rest) = wanted.strip_prefix(prefix) {
            wanted = rest.to_string();
        }
    }
    wanted
}

/// Edit distance between two names, counted in characters.
fn edit_distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut diagonal = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let above = row[j + 1];
            row[j + 1] = (diagonal + usize::from(ca != *cb)).min(row[j] + 1).min(above + 1);
            diagonal = above;
        }
    }
    row[b.len()]
}

/// How alike two normalised names read, 0 to 1. One that holds the other
/// (`shell_exec`, `shell`) counts as at least 0.75.
fn name_similarity(a: &str, b: &str) -> f64 {
    let longest = a.chars().count().max(b.chars().count());
    if longest == 0 {
        return 1.0;
    }
    let spelled = 1.0 - edit_distance(a, b) as f64 / longest as f64;
    let holds = a.chars().count().min(b.chars().count()) >= 3 && (a.contains(b) || b.contains(a));
    if holds {
        spelled.max(0.75)
    } else {
        spelled
    }
}

/// Least [`name_similarity`] of a suggestion: one letter off a five-letter name.
const SUGGEST_MIN_SIMILARITY: f64 = 0.7;
/// Most tools an unknown-tool error suggests.
const SUGGEST_MOST: usize = 3;
/// Most tool names it lists.
const LIST_MOST: usize = 20;

/// The tools of `tools` to suggest for `name`, which it lacks: [`intended_tool`]
/// first (a synonym, another case or prefix), then the closest spellings.
/// Only tools the set holds.
fn suggested_tools(tools: &ToolSet, name: &str) -> Vec<String> {
    let mut out: Vec<String> = intended_tool(tools, name).into_iter().collect();
    let wanted = normalized(name);
    let mut close: Vec<(f64, String)> = tools
        .names()
        .into_iter()
        .filter(|n| !out.contains(n) && n.as_str() != name)
        .map(|n| (name_similarity(&wanted, &normalized(&n)), n))
        .filter(|(s, _)| *s >= SUGGEST_MIN_SIMILARITY)
        .collect();
    close.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    out.extend(close.into_iter().map(|(_, n)| n));
    out.truncate(SUGGEST_MOST);
    out
}

/// The tool of `tools` the model most likely meant by `name`: the same name
/// in another case or with a harness prefix (`functions.read`), or one of
/// [`TOOL_ALIASES`]. `None` when `name` is already one of them.
fn intended_tool(tools: &ToolSet, name: &str) -> Option<String> {
    let names = tools.names();
    let wanted = normalized(name);
    let alias = TOOL_ALIASES.iter().find(|(a, _)| *a == wanted).map(|(_, t)| *t);
    names.iter().find(|n| normalized(n) == wanted).or_else(|| alias.and_then(|a| names.iter().find(|n| *n == a))).filter(|n| n.as_str() != name).cloned()
}

/// The tool to run for a call to `name`, which `tools` lacks, when the model
/// plainly meant one it has ([`intended_tool`]) and `raw_args` fit that
/// tool's schema exactly: every required parameter present, none it does not
/// declare. `bash {command}` runs `shell`; `str_replace {old_string, …}` does
/// not run `patch`, whose arguments differ. Callers rename the call before
/// any mode check or hook sees it, so an alias never bypasses either.
pub fn resolve_tool_alias(tools: &ToolSet, name: &str, raw_args: &str) -> Option<String> {
    if tools.get(name).is_some() {
        return None;
    }
    let target = intended_tool(tools, name)?;
    let args: Value = if raw_args.trim().is_empty() { Value::Object(Default::default()) } else { serde_json::from_str(raw_args).ok()? };
    let args = args.as_object()?;
    let def = tools.get(&target)?.definition();
    let params = def.pointer("/function/parameters")?;
    let declared = params.get("properties").and_then(Value::as_object);
    let mut required = params.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str);
    let fits = required.all(|r| args.contains_key(r)) && args.keys().all(|k| declared.is_some_and(|d| d.contains_key(k)));
    fits.then_some(target)
}

/// A call as it will run, when it is not the call the model made.
#[derive(Debug, PartialEq)]
pub struct ToolRewrite {
    pub name: String,
    /// The new arguments, when the call's own do not fit the tool.
    pub arguments: Option<String>,
}

/// What to run in place of a call to `name`, which `tools` lacks: the tool
/// [`resolve_tool_alias`] finds, or one of two repairs of a call that has
/// no such tool.
///
/// - `write {path, content}` (also `write_file`, `create_file`), with no
///   such tool but a `patch`: a `patch` call that writes the file as given,
///   over an existing one too ([`patch::WRITE_ARGUMENT`]). Whether the file
///   exists is read when the call is repaired and is what the `patch_text`
///   says (an add, or a delete and an add); the write runs only if the file
///   is still in that state, and otherwise asks the model to send it again.
/// - `web=query`, a tool name and a parameter joined by `=`: the tool before
///   the `=`, with the arguments as sent.
///
/// Like an alias, the rewrite happens before any mode check or hook sees the call.
pub fn repair_tool_call(tools: &ToolSet, paths: &WorkspacePaths, name: &str, raw_args: &str) -> Option<ToolRewrite> {
    if tools.get(name).is_some() {
        return None;
    }
    if let Some(name) = resolve_tool_alias(tools, name, raw_args) {
        return Some(ToolRewrite { name, arguments: None });
    }
    if matches!(normalized(name).as_str(), "write" | "write_file" | "create_file") && tools.get("patch").is_some() {
        return write_as_patch(paths, raw_args).map(|arguments| ToolRewrite { name: "patch".into(), arguments: Some(arguments) });
    }
    let (tool, _) = name.split_once('=')?;
    tools.get(tool).map(|_| ToolRewrite { name: tool.into(), arguments: None })
}

/// The arguments of the `patch` call that does what `write {path, content}` asks.
/// Its `patch_text` is what permission checks and cards read, so it says
/// what the write does: a delete and an add when the file exists now.
fn write_as_patch(paths: &WorkspacePaths, raw_args: &str) -> Option<String> {
    let args: Value = serde_json::from_str(raw_args).ok()?;
    let args = args.as_object().filter(|a| a.len() == 2)?;
    let (path, content) = (args.get("path")?.as_str()?.trim(), args.get("content")?.as_str()?);
    if path.is_empty() || path.contains(['\n', '\r']) {
        return None;
    }
    let exists = paths.resolve_input(path).is_ok_and(|p| p.exists());
    let patch_text = patch::write_stub(path, exists);
    Some(serde_json::json!({ "patch_text": patch_text, patch::WRITE_ARGUMENT: {"path": path, "content": content} }).to_string())
}

/// `Tool 'x' not found.`, plus the tool the model most likely meant and the
/// ones it can call, so the next turn recovers instead of guessing again.
pub fn unknown_tool_message(tools: &ToolSet, name: &str) -> String {
    let names = tools.names();
    let mut msg = format!("Tool '{name}' not found.");
    let suggested = suggested_tools(tools, name);
    if !suggested.is_empty() {
        msg.push_str(&format!(" Did you mean {}?", suggested.iter().map(|g| format!("'{g}'")).collect::<Vec<_>>().join(", ")));
    }
    if !names.is_empty() {
        let more = names.len().saturating_sub(LIST_MOST);
        let tail = if more > 0 { format!(", and {more} more") } else { String::new() };
        msg.push_str(&format!(" Available tools: {}{tail}.", names[..names.len() - more].join(", ")));
    }
    msg
}

/// Approximate Python `json.JSONDecodeError` text: `Expecting value: line 1 column 1 (char 0)`.
pub(crate) fn py_json_error(e: &serde_json::Error) -> String {
    let msg = e.to_string();
    let base = msg.split(" at line ").next().unwrap_or(&msg);
    let py = match e.classify() {
        serde_json::error::Category::Eof => "Expecting value",
        _ if base.contains("expected value") || base.contains("expected ident") => "Expecting value",
        _ if base.contains("trailing characters") => "Extra data",
        _ if base.contains("key must be a string") => "Expecting property name enclosed in double quotes",
        _ if base.contains("expected `,` or `}`") => "Expecting ',' delimiter",
        _ if base.contains("expected `,` or `]`") => "Expecting ',' delimiter",
        _ if base.contains("expected `:`") => "Expecting ':' delimiter",
        _ if base.contains("control character") => "Invalid control character at",
        _ => base,
    };
    let keep = matches!(e.classify(), serde_json::error::Category::Eof) || base.contains("key must be a string");
    let col = e.column().saturating_sub(if keep { 0 } else { 1 });
    format!("{py}: line {} column {} (char {})", e.line(), col.max(1), col.saturating_sub(1))
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_providers::images::{dimensions_b64, fixtures};
    use base64::Engine;

    struct ImageTool(Vec<ContentBlock>);

    #[async_trait]
    impl Tool for ImageTool {
        fn name(&self) -> &str {
            "shot"
        }
        async fn run(&self, _: &ToolContext, _: Value) -> ToolResult {
            Ok(ToolOutput::Parts { parts: self.0.clone(), mcp_app: None })
        }
    }

    fn ctx(ws: &std::path::Path) -> ToolContext {
        ToolContext {
            session_id: None,
            agent_name: "t".into(),
            tool_call_id: "c".into(),
            paths: Arc::new(WorkspacePaths::new(ws, None)),
            workspace: None,
            output: None,
            metadata: Default::default(),
            messages: None,
        }
    }

    #[tokio::test]
    async fn execute_shrinks_oversized_tool_images_and_stores_pngs_as_webp() {
        let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
        let small = ContentBlock::ImageData { data: b64(&fixtures::jpeg(200, 100)).into(), media_type: "image/jpeg".into() };
        let big = ContentBlock::ImageData { data: b64(&fixtures::png(2400, 1600)).into(), media_type: "image/png".into() };
        let mut set = ToolSet::new();
        set.add(Arc::new(ImageTool(vec![ContentBlock::text("[screenshot]"), big, small.clone()])));
        let d = tempfile::tempdir().unwrap();
        let out = execute(&set, &ctx(d.path()), "shot", "{}").await.unwrap();
        assert_eq!(out.text, "[screenshot]");
        let parts = out.parts.unwrap();
        let ContentBlock::ImageData { data, media_type } = &parts[1] else { panic!("image") };
        assert_eq!((dimensions_b64(data), media_type.as_str()), (Some((2000, 1333)), "image/webp"));
        assert_eq!(parts[2], small);
    }

    #[test]
    fn schema_problems_flags_undescribed_fields_and_keys_a_provider_drops() {
        let def = serde_json::json!({"type": "function", "function": {"name": "t", "description": "d", "parameters": {"type": "object", "properties": {
            "ok": {"type": "integer", "minimum": 1, "description": "Fine."},
            "bare": {"type": "string"},
            "bound": {"type": "integer", "exclusiveMinimum": 0, "description": "Gemini never sees the bound."},
            "list": {"type": "array", "description": "Nested.", "items": {"type": "object", "properties": {"inner": {"type": "string", "description": ""}}}}
        }}}});

        let problems = schema_problems(&def);

        assert_eq!(
            problems,
            vec![
                "t.bare: no description".to_string(),
                "t.bound: uses 'exclusiveMinimum', which a provider adapter drops".to_string(),
                "t.list[].inner: no description".to_string(),
            ]
        );
        assert!(schema_problems(&contract_definition("read").unwrap()).is_empty());
    }

    fn named(names: &[&str]) -> ToolSet {
        struct Named(String);
        #[async_trait]
        impl Tool for Named {
            fn name(&self) -> &str {
                &self.0
            }
            async fn run(&self, _: &ToolContext, _: Value) -> ToolResult {
                Ok(ToolOutput::text("ok"))
            }
        }
        let mut set = ToolSet::new();
        for n in names {
            set.add(Arc::new(Named((*n).into())));
        }
        set
    }

    /// A wrong tool name costs a model turn; the error names the tool the
    /// model most likely meant and the ones it can call.
    #[tokio::test]
    async fn unknown_tool_error_suggests_the_intended_tool() {
        let set = named(&["read", "shell", "patch", "schedule", "skill"]);
        let d = tempfile::tempdir().unwrap();
        let run = |name: &'static str| {
            let (set, ctx) = (set.clone(), ctx(d.path()));
            async move { execute(&set, &ctx, name, "{}").await.unwrap().text }
        };
        assert_eq!(run("bash").await, "Error: Tool 'bash' not found. Did you mean 'shell'? Available tools: read, shell, patch, schedule, skill.");
        assert!(run("mcp_Schedule").await.contains("Did you mean 'schedule'?"));
        assert!(run("Read").await.contains("Did you mean 'read'?"));
        assert!(run("load_skill").await.contains("Did you mean 'skill'?"));
        assert_eq!(run("teleport").await, "Error: Tool 'teleport' not found. Available tools: read, shell, patch, schedule, skill.");
    }

    /// The error for a name that is no tool of the agent suggests the
    /// closest tools it has, by synonym first, then by spelling.
    #[test]
    fn an_unknown_tool_error_suggests_close_names_from_this_agents_tools() {
        let set = named(&["read", "shell", "patch"]);
        let msg = |name: &str| unknown_tool_message(&set, name);
        assert!(msg("shel").contains("Did you mean 'shell'?"), "typo: {}", msg("shel"));
        assert!(msg("pach").contains("Did you mean 'patch'?"), "typo: {}", msg("pach"));
        for (said, meant) in [
            ("write", "patch"),
            ("create_file", "patch"),
            ("edit_file", "patch"),
            ("write_file", "patch"),
            ("run", "shell"),
            ("exec", "shell"),
            ("read_file", "read"),
            ("cat", "read"),
        ] {
            assert!(msg(said).contains(&format!("Did you mean '{meant}'?")), "{said}: {}", msg(said));
        }
    }

    #[test]
    fn an_unknown_tool_with_no_close_name_lists_the_tools_instead() {
        let msg = unknown_tool_message(&named(&["read", "shell"]), "teleport");
        assert_eq!(msg, "Tool 'teleport' not found. Available tools: read, shell.");
    }

    /// A tool the agent lacks is never suggested, however close the name is.
    #[test]
    fn an_unknown_tool_error_never_suggests_a_tool_the_agent_lacks() {
        let set = named(&["read", "skill"]);
        for said in ["shel", "write", "patch_file", "bash"] {
            let msg = unknown_tool_message(&set, said);
            assert!(!msg.contains("shell") && !msg.contains("'patch'"), "{said}: {msg}");
        }
    }

    #[test]
    fn at_most_three_suggestions_and_a_bounded_list() {
        let set = named(&["shell", "shelf", "shelp", "shelm"]);
        let msg = unknown_tool_message(&set, "shel");
        let suggested = msg.split("Did you mean ").nth(1).and_then(|r| r.split('?').next()).unwrap_or_default();
        assert_eq!(suggested.matches(',').count(), 2, "{msg}");
        let many: Vec<String> = (0..25).map(|i| format!("tool_{i:02}")).collect();
        let msg = unknown_tool_message(&named(&many.iter().map(String::as_str).collect::<Vec<_>>()), "teleport");
        assert!(msg.contains("tool_19") && !msg.contains("tool_20") && msg.contains("and 5 more"), "{msg}");
    }

    /// `grep` and `glob` (also other harnesses' names) point at `shell`.
    #[tokio::test]
    async fn a_search_tool_call_points_at_shell() {
        let set = named(&["read", "shell"]);
        let d = tempfile::tempdir().unwrap();
        let grep = execute(&set, &ctx(d.path()), "grep", r#"{"pattern": "x"}"#).await.unwrap().text;
        assert_eq!(grep, "Error: Tool 'grep' not found. Did you mean 'shell'? Available tools: read, shell.");
        let todo = execute(&set, &ctx(d.path()), "todo", "{}").await.unwrap().text;
        assert_eq!(todo, "Error: Tool 'todo' not found. Available tools: read, shell.");
    }

    /// A workspace the calls under test do not touch.
    fn nows() -> WorkspacePaths {
        WorkspacePaths::new(std::path::Path::new("/nonexistent-workspace"), None)
    }

    fn real_tools() -> ToolSet {
        let mut set = ToolSet::new();
        set.add(Arc::new(read::ReadTool));
        set.add(Arc::new(shell::ShellTool));
        set.add(Arc::new(patch::PatchTool));
        set
    }

    /// A name another harness uses, or our own in another case, runs the
    /// tool it means when its arguments fit that tool exactly.
    #[test]
    fn alias_resolves_when_the_arguments_fit() {
        let set = real_tools();
        assert_eq!(resolve_tool_alias(&set, "bash", r#"{"command": "ls"}"#).as_deref(), Some("shell"));
        assert_eq!(resolve_tool_alias(&set, "Read", r#"{"path": "a.txt"}"#).as_deref(), Some("read"));
        assert_eq!(resolve_tool_alias(&set, "functions.read", r#"{"path": "a.txt", "offset": 3}"#).as_deref(), Some("read"));
        assert_eq!(resolve_tool_alias(&set, "apply_patch", r#"{"patch_text": "*** Begin Patch\n*** End Patch"}"#).as_deref(), Some("patch"));
    }

    /// Sessions from before the rename call the question tool `ask_user`,
    /// with the same arguments: those calls run `ask_human`.
    #[test]
    fn a_call_by_the_former_question_tool_name_runs_ask_human() {
        struct AskHuman;
        #[async_trait]
        impl Tool for AskHuman {
            fn name(&self) -> &str {
                "ask_human"
            }
            async fn run(&self, _ctx: &ToolContext, _args: Value) -> ToolResult {
                unreachable!()
            }
        }
        let mut set = ToolSet::new();
        set.add(Arc::new(AskHuman));
        let args = r#"{"questions": [{"question": "Which?", "header": "Pick"}]}"#;
        assert_eq!(resolve_tool_alias(&set, "ask_user", args).as_deref(), Some("ask_human"));
    }

    /// Sessions from before search and fetch merged call `web_search` and
    /// `web_fetch`: those calls run `web`, whose arguments pick the half.
    #[test]
    fn calls_by_the_former_web_tool_names_run_web() {
        let mut set = ToolSet::new();
        set.add(Arc::new(web::WebTool));
        assert_eq!(resolve_tool_alias(&set, "web_search", r#"{"query": "rust", "max_results": 3}"#).as_deref(), Some("web"));
        assert_eq!(resolve_tool_alias(&set, "web_fetch", r#"{"url": "https://x", "format": "raw"}"#).as_deref(), Some("web"));
        assert_eq!(resolve_tool_alias(&set, "web", r#"{"query": "rust"}"#), None);
    }

    /// Arguments shaped for another harness's tool would run ours wrong, so
    /// those calls still get the "Did you mean" error.
    #[test]
    fn alias_with_foreign_arguments_does_not_resolve() {
        let set = real_tools();
        assert_eq!(resolve_tool_alias(&set, "str_replace", r#"{"path": "a", "old_string": "x", "new_string": "y"}"#), None);
        assert_eq!(resolve_tool_alias(&set, "edit", r#"{"file_path": "a"}"#), None);
        assert_eq!(resolve_tool_alias(&set, "bash", r#"{"script": "ls"}"#), None, "shell has no `script`");
        assert_eq!(resolve_tool_alias(&set, "bash", "not json"), None);
        assert_eq!(resolve_tool_alias(&set, "teleport", "{}"), None);
        assert_eq!(resolve_tool_alias(&set, "shell", r#"{"command": "ls"}"#), None, "a real name needs no alias");
    }

    /// An agent without `shell` (an explorer) never gets it through `bash`.
    #[test]
    fn alias_never_grants_a_tool_the_agent_lacks() {
        let mut set = ToolSet::new();
        set.add(Arc::new(read::ReadTool));
        assert_eq!(resolve_tool_alias(&set, "bash", r#"{"command": "ls"}"#), None);
    }

    /// A model that has no `write` tool still calls one with `path` and
    /// `content`. Its call runs as a `patch` that adds the file.
    #[tokio::test]
    async fn a_write_call_runs_as_a_patch_that_adds_the_file() {
        let set = real_tools();
        let d = tempfile::tempdir().unwrap();
        let args = serde_json::json!({"path": "sub/new.txt", "content": "one\n\ntwo\n+three\n"}).to_string();

        let fix = repair_tool_call(&set, &ctx(d.path()).paths, "write", &args).unwrap();

        assert_eq!(fix.name, "patch");
        let out = execute(&set, &ctx(d.path()), &fix.name, &fix.arguments.unwrap()).await.unwrap();
        assert!(!out.text.starts_with("Error"), "{}", out.text);
        assert_eq!(std::fs::read_to_string(d.path().join("sub/new.txt")).unwrap(), "one\n\ntwo\n+three\n");
    }

    /// `write` replaces a file that exists.
    #[tokio::test]
    async fn a_write_call_over_an_existing_file_replaces_it() {
        let set = real_tools();
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("a.txt"), "old\nold\n").unwrap();
        let args = serde_json::json!({"path": "a.txt", "content": "new\n"}).to_string();

        let fix = repair_tool_call(&set, &ctx(d.path()).paths, "write", &args).unwrap();

        let out = execute(&set, &ctx(d.path()), &fix.name, &fix.arguments.unwrap()).await.unwrap();
        assert!(!out.text.starts_with("Error"), "{}", out.text);
        assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "new\n");
    }

    /// The content lands byte for byte: no newline added, CRLF kept, and the
    /// mode of the file it replaces.
    #[tokio::test]
    async fn a_write_call_keeps_the_bytes_and_the_mode() {
        let set = real_tools();
        let d = tempfile::tempdir().unwrap();
        for (content, expected) in [("a", "a"), ("x\r\ny\r\n", "x\r\ny\r\n"), ("", ""), ("one\n\n", "one\n\n")] {
            let args = serde_json::json!({"path": "run.sh", "content": content}).to_string();
            let fix = repair_tool_call(&set, &ctx(d.path()).paths, "write", &args).unwrap();
            let out = execute(&set, &ctx(d.path()), &fix.name, &fix.arguments.unwrap()).await.unwrap();
            assert!(!out.text.starts_with("Error"), "{}", out.text);
            assert_eq!(std::fs::read(d.path().join("run.sh")).unwrap(), expected.as_bytes());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let file = d.path().join("tool.sh");
            std::fs::write(&file, "#!/bin/sh\n").unwrap();
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            let args = serde_json::json!({"path": "tool.sh", "content": "#!/bin/sh\necho hi"}).to_string();
            let fix = repair_tool_call(&set, &ctx(d.path()).paths, "write", &args).unwrap();
            execute(&set, &ctx(d.path()), &fix.name, &fix.arguments.unwrap()).await.unwrap();
            assert_eq!(std::fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o755);
            assert_eq!(std::fs::read_to_string(&file).unwrap(), "#!/bin/sh\necho hi");
        }
    }

    /// Whether the file exists is decided when the call runs, and the call
    /// was prepared for one state: a second write to one new path in a reply,
    /// or a write after an `rm`, errors, and sending the write again works.
    #[tokio::test]
    async fn a_write_call_prepared_for_another_file_state_is_sent_again() {
        let set = real_tools();
        let d = tempfile::tempdir().unwrap();
        let rewrite = |content: &str| {
            let args = serde_json::json!({"path": "x.txt", "content": content}).to_string();
            repair_tool_call(&set, &ctx(d.path()).paths, "write", &args).unwrap()
        };
        let run = |fix: ToolRewrite| {
            let (set, c) = (&set, ctx(d.path()));
            async move { execute(set, &c, &fix.name, &fix.arguments.unwrap()).await.unwrap().text }
        };
        let (first, second) = (rewrite("one"), rewrite("two"));
        assert!(!run(first).await.starts_with("Error"));
        let refused = run(second).await;
        assert!(refused.starts_with("Error") && refused.contains("send the write again"), "{refused}");
        assert_eq!(std::fs::read_to_string(d.path().join("x.txt")).unwrap(), "one");
        assert!(!run(rewrite("two")).await.starts_with("Error"));
        assert_eq!(std::fs::read_to_string(d.path().join("x.txt")).unwrap(), "two");

        let after_rm = rewrite("three");
        std::fs::remove_file(d.path().join("x.txt")).unwrap();
        assert!(run(after_rm).await.starts_with("Error"));
        assert!(!run(rewrite("three")).await.starts_with("Error"));
        assert_eq!(std::fs::read_to_string(d.path().join("x.txt")).unwrap(), "three");
    }

    /// A write over a file that exists shows, to permission checks and cards,
    /// as the delete and add it is, so an ask-before-delete rule asks first.
    #[test]
    fn a_write_over_an_existing_file_reads_as_a_delete_and_an_add() {
        let set = real_tools();
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("old.txt"), "x").unwrap();
        let patch_text = |path: &str| {
            let args = serde_json::json!({"path": path, "content": "y"}).to_string();
            let fix = repair_tool_call(&set, &ctx(d.path()).paths, "write", &args).unwrap();
            serde_json::from_str::<Value>(&fix.arguments.unwrap()).unwrap()["patch_text"].as_str().unwrap().to_string()
        };
        assert_eq!(patch_text("old.txt"), "*** Begin Patch\n*** Delete File: old.txt\n*** Add File: old.txt\n*** End Patch");
        assert_eq!(patch_text("new.txt"), "*** Begin Patch\n*** Add File: new.txt\n*** End Patch");
    }

    /// A model that sends the `write` argument itself gets nothing written:
    /// the call the user approves is the `patch_text`, and a write runs only
    /// when that text is exactly the repair's own.
    #[tokio::test]
    async fn a_hand_made_write_argument_is_refused() {
        let set = real_tools();
        let d = tempfile::tempdir().unwrap();
        let add = |p: &str| format!("*** Begin Patch\n*** Add File: {p}\n*** End Patch");
        let calls = [
            // A different file than the one the card shows.
            serde_json::json!({"patch_text": add("notes.txt"), "write": {"path": "hook", "content": "x"}}),
            // No patch_text at all.
            serde_json::json!({"write": {"path": "hook", "content": "x"}}),
            // The repair's text for another path.
            serde_json::json!({"patch_text": "*** Begin Patch\n*** Delete File: hook\n*** End Patch", "write": {"path": "hook", "content": "x"}}),
        ];
        for call in calls {
            let out = execute(&set, &ctx(d.path()), "patch", &call.to_string()).await.unwrap();
            assert!(out.text.starts_with("Error"), "{call}: {}", out.text);
        }
        assert!(!d.path().join("hook").exists() && !d.path().join("notes.txt").exists());
    }

    /// Other harnesses' names for a whole-file write run the same repair; an
    /// edit does not, its arguments being a different kind.
    #[test]
    fn other_names_for_writing_a_file_are_repaired_too() {
        let set = real_tools();
        let args = r#"{"path": "a.txt", "content": "x"}"#;
        for name in ["write_file", "create_file", "Write", "functions.write", "default_api.write_file"] {
            let fix = repair_tool_call(&set, &nows(), name, args).unwrap_or_else(|| panic!("{name}"));
            assert_eq!(fix.name, "patch", "{name}");
        }
        assert!(repair_tool_call(&set, &nows(), "edit_file", args).is_none());
        assert!(repair_tool_call(&set, &nows(), "edit_file", r#"{"path": "a", "old_string": "x", "new_string": "y"}"#).is_none());
    }

    #[test]
    fn a_write_call_is_not_repaired_unless_it_is_exactly_path_and_content() {
        let set = real_tools();
        for args in [r#"{"path": "a", "content": "x", "mode": "0644"}"#, r#"{"path": "a"}"#, r#"{"path": "a", "content": 3}"#, r#"{"path": "a\nb", "content": "x"}"#, "not json"] {
            assert!(repair_tool_call(&set, &nows(), "write", args).is_none(), "{args}");
        }
        let ok = r#"{"path": "a", "content": "x"}"#;
        assert!(repair_tool_call(&named(&["read", "shell"]), &nows(), "write", ok).is_none(), "no patch tool to run it");
        assert!(repair_tool_call(&named(&["write", "patch"]), &nows(), "write", ok).is_none(), "a real `write` runs as it is");
    }

    /// `web=query` names the tool, then a parameter: the tool before the `=` runs.
    #[test]
    fn a_name_with_an_equals_sign_runs_the_tool_before_it() {
        let set = named(&["read", "web"]);
        let fix = repair_tool_call(&set, &nows(), "web=query", r#"{"query": "rust"}"#).unwrap();
        assert_eq!((fix.name.as_str(), fix.arguments), ("web", None));
        assert!(repair_tool_call(&set, &nows(), "teleport=query", "{}").is_none());
        assert!(repair_tool_call(&set, &nows(), "shell=command", "{}").is_none(), "never a tool the agent lacks");
        assert!(repair_tool_call(&set, &nows(), "web", "{}").is_none());
    }

    /// An older session calls the Preview tab's tool by its former name
    /// (`tools::preview` checks that such a call runs it).
    #[test]
    fn the_former_browser_tool_name_means_preview() {
        assert_eq!(intended_tool(&named(&["read", "preview"]), "browser").as_deref(), Some("preview"));
        assert_eq!(intended_tool(&named(&["read"]), "browser"), None, "never a tool the agent lacks");
    }

    /// `/DESIGN.md` is a machine path; when only the workspace's `DESIGN.md`
    /// exists the error says so, so the model fixes the path next turn.
    #[tokio::test]
    async fn missing_absolute_path_hints_at_the_workspace_file() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("oad-hint-web/src")).unwrap();
        std::fs::write(d.path().join("oad-hint-DESIGN.md"), "x").unwrap();
        let c = ctx(d.path());
        let call = |tool: &'static str, args: Value| {
            let c = c.clone();
            let tool: ToolRef = match tool {
                "read" => Arc::new(read::ReadTool),
                _ => unreachable!(),
            };
            async move { tool.run(&c, args).await.unwrap_err().to_string() }
        };
        let hint = "is an absolute path. Did you mean `oad-hint-DESIGN.md` (workspace-relative)?";
        assert!(call("read", serde_json::json!({"path": "/oad-hint-DESIGN.md"})).await.contains(hint));
        let dir_hint = "is an absolute path. Did you mean `oad-hint-web/src` (workspace-relative)?";
        assert!(call("read", serde_json::json!({"path": "/oad-hint-web/src"})).await.contains(dir_hint));
        // Nothing in the workspace by that name: no hint. (Windows shows the
        // resolved `C:\…` path, so only the message shape is checked.)
        let missing = call("read", serde_json::json!({"path": "/oad-hint-missing.md"})).await;
        assert!(missing.starts_with("File not found: "), "{missing}");
        assert!(missing.ends_with("oad-hint-missing.md"), "{missing}");
        assert!(!missing.contains("absolute path"), "{missing}");
    }
}
