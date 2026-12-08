//! Built-in agent tools.
//!
//! Model-facing definitions come from `data/tool_definitions.json`.
//! Session-bound tools (ask_user, team, skill, schedule, …) live in
//! the agent crate and implement the same [`Tool`] trait.
#![deny(unsafe_code)]

pub mod arg_check;
pub mod args;
pub mod denied;
pub mod ignores;
pub mod jobs;
pub mod lsp;
pub mod patch;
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

pub use denied::DeniedPaths;

const CONTRACT_JSON: &str = include_str!("../data/tool_definitions.json");

/// v2 tool definition for *name*, exactly as v2 sends it to the LLM.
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
    pub denied: Arc<DeniedPaths>,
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
        self.denied.workspace_root.clone()
    }
    /// `{DATA_DIR}/sessions/<sid>` (or the sessions root when no session).
    pub fn artifacts_dir(&self) -> PathBuf {
        denied::session_artifacts_dir(self.session_id.as_deref())
    }
}

/// Tool return value.
#[derive(Debug, Clone, PartialEq)]
pub enum ToolOutput {
    Text(String),
    Parts { parts: Vec<ContentBlock>, mcp_app: Option<Value> },
}

impl ToolOutput {
    pub fn text(s: impl Into<String>) -> Self {
        ToolOutput::Text(s.into())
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

#[async_trait]
pub trait Tool: Send + Sync {
    fn name(&self) -> &str;
    /// OpenAI-style definition `{"type":"function","function":{...}}`.
    fn definition(&self) -> Value {
        contract_definition(self.name()).unwrap_or_else(
            || serde_json::json!({"type": "function", "function": {"name": self.name(), "description": "", "parameters": {"type": "object", "properties": {}, "required": []}}}),
        )
    }
    /// Definition rendered for a specific run (v2 dynamic descriptions that
    /// read the active `DeniedPathsConfig`, e.g. `skill`).
    fn definition_for(&self, _ctx: &ToolContext) -> Value {
        self.definition()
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
}

pub const TOOL_TIMEOUT_SECONDS: u64 = 300;

/// Result of executing one tool call.
#[derive(Debug, Clone)]
pub struct ExecOutcome {
    pub text: String,
    pub parts: Option<Vec<ContentBlock>>,
    pub mcp_app: Option<Value>,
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
    match res {
        Ok(ToolOutput::Text(t)) => {
            tracing::info!("tool_done agent={} tool={} elapsed={:.2}s result_len={}", ctx.agent_name, name, elapsed, t.chars().count());
            Ok(ExecOutcome { text: t, parts: None, mcp_app: None })
        }
        Ok(ToolOutput::Parts { mut parts, mcp_app }) => {
            // MCP/plugin images: header check inline, resize only oversized ones off the runtime.
            let t = std::time::Instant::now();
            let resized = appv3_providers::images::fit_tool_parts(&mut parts).await;
            if resized > 0 {
                tracing::debug!("tool_images_resized tool={name} count={resized} ms={}", t.elapsed().as_millis());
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
            Ok(ExecOutcome { text, parts: Some(parts), mcp_app })
        }
        Err(ToolError::Suspended(s)) => Err(s),
        Err(e) => {
            tracing::warn!("tool_error agent={} tool={} elapsed={:.2}s error={}", ctx.agent_name, name, elapsed, e);
            Ok(ExecOutcome { text: format!("Error: {e}"), parts: None, mcp_app: None })
        }
    }
}

pub use appv3_core::pystr::py_repr_str;

/// Names models reach for that mean one of ours: other harnesses' names,
/// and our own former names, which older sessions still have in history.
const TOOL_ALIASES: &[(&str, &str)] = &[
    ("bash", "shell"),
    ("sh", "shell"),
    ("terminal", "shell"),
    ("run_command", "shell"),
    ("exec", "shell"),
    ("edit", "patch"),
    ("write", "patch"),
    ("apply_patch", "patch"),
    ("str_replace", "patch"),
    ("str_replace_based_edit_tool", "patch"),
    ("ls", "read"),
    ("cat", "read"),
    ("view", "read"),
    ("find", "shell"),
    ("search", "shell"),
    ("load_skill", "skill"),
    ("schedule_task", "schedule"),
    ("send_to_workspace", "team"),
    ("workspace", "team"),
    ("delegate", "team"),
    ("submit_plan", "plan"),
    ("preview", "browser"),
];

/// The tool of `tools` the model most likely meant by `name`: the same name
/// in another case or with a harness prefix (`functions.read`), or one of
/// [`TOOL_ALIASES`]. `None` when `name` is already one of them.
fn intended_tool(tools: &ToolSet, name: &str) -> Option<String> {
    let names = tools.names();
    let norm = |s: &str| s.to_ascii_lowercase().replace('-', "_");
    let mut wanted = norm(name);
    for prefix in ["functions.", "default_api.", "default_api:", "mcp__", "mcp_", "tools."] {
        if let Some(rest) = wanted.strip_prefix(prefix) {
            wanted = rest.to_string();
        }
    }
    let alias = TOOL_ALIASES.iter().find(|(a, _)| *a == wanted).map(|(_, t)| *t);
    names.iter().find(|n| norm(n) == wanted).or_else(|| alias.and_then(|a| names.iter().find(|n| *n == a))).filter(|n| n.as_str() != name).cloned()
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

/// Built-in tools that no longer exist, with what to do instead. Older
/// sessions still call them from their history, and so do scripts.
const REMOVED_TOOLS: &[(&str, &str)] = &[
    ("grep", "Search file contents with `shell` instead: `rg -n PATTERN DIR` (or `grep -rn`; `Select-String` in PowerShell)."),
    ("glob", "Find files with `shell` instead: `rg --files -g 'GLOB' DIR` (or `find`; `Get-ChildItem -Recurse` in PowerShell)."),
    ("todo", "There is no task list: work through the steps in order and say in your reply which one you are on."),
    ("todo_manage", "There is no task list: work through the steps in order and say in your reply which one you are on."),
    ("secret", "Ask the user to make the key available to commands themselves (an environment variable or a file the project reads); never ask them to paste it in chat."),
];

/// `Tool 'x' not found.`, plus the tool the model most likely meant and the
/// ones it can call, so the next turn recovers instead of guessing again.
/// A removed built-in says so and what replaces it.
pub fn unknown_tool_message(tools: &ToolSet, name: &str) -> String {
    let names = tools.names();
    let mut msg = match REMOVED_TOOLS.iter().find(|(n, _)| *n == name) {
        Some((_, instead)) => format!("Tool '{name}' was removed. {instead}"),
        None => format!("Tool '{name}' not found."),
    };
    if let Some(g) = intended_tool(tools, name).filter(|_| !msg.contains("was removed")) {
        msg.push_str(&format!(" Did you mean '{g}'?"));
    }
    if !names.is_empty() {
        msg.push_str(&format!(" Available tools: {}.", names.join(", ")));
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
            denied: Arc::new(DeniedPaths::with(ws, None, Some(vec![]), Some(vec![]))),
            workspace: None,
            output: None,
            metadata: Default::default(),
            messages: None,
        }
    }

    #[tokio::test]
    async fn execute_shrinks_oversized_tool_images_and_keeps_small_ones() {
        let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
        let small = ContentBlock::ImageData { data: b64(&fixtures::png(200, 100)).into(), media_type: "image/png".into() };
        let big = ContentBlock::ImageData { data: b64(&fixtures::png(2400, 1600)).into(), media_type: "image/png".into() };
        let mut set = ToolSet::new();
        set.add(Arc::new(ImageTool(vec![ContentBlock::text("[screenshot]"), big, small.clone()])));
        let d = tempfile::tempdir().unwrap();
        let out = execute(&set, &ctx(d.path()), "shot", "{}").await.unwrap();
        assert_eq!(out.text, "[screenshot]");
        let parts = out.parts.unwrap();
        let ContentBlock::ImageData { data, media_type } = &parts[1] else { panic!("image") };
        assert_eq!((dimensions_b64(data), media_type.as_str()), (Some((2000, 1333)), "image/png"));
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

    /// `grep`, `glob` and `todo` are gone; a call from an old session's
    /// history or a script says so and what to do instead.
    #[tokio::test]
    async fn a_removed_tool_says_what_replaces_it() {
        let set = named(&["read", "shell"]);
        let d = tempfile::tempdir().unwrap();
        let grep = execute(&set, &ctx(d.path()), "grep", r#"{"pattern": "x"}"#).await.unwrap().text;
        assert!(grep.starts_with("Error: Tool 'grep' was removed. Search file contents with `shell` instead: `rg -n"), "{grep}");
        assert!(!grep.contains("Did you mean"), "{grep}");
        let glob = execute(&set, &ctx(d.path()), "glob", "{}").await.unwrap().text;
        assert!(glob.contains("was removed. Find files with `shell` instead"), "{glob}");
        assert!(glob.ends_with("Available tools: read, shell."), "{glob}");
        let todo = execute(&set, &ctx(d.path()), "todo", "{}").await.unwrap().text;
        assert!(todo.starts_with("Error: Tool 'todo' was removed. There is no task list"), "{todo}");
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

    /// Arguments shaped for another harness's tool would run ours wrong, so
    /// those calls still get the "Did you mean" error.
    #[test]
    fn alias_with_foreign_arguments_does_not_resolve() {
        let set = real_tools();
        assert_eq!(resolve_tool_alias(&set, "str_replace", r#"{"path": "a", "old_string": "x", "new_string": "y"}"#), None);
        assert_eq!(resolve_tool_alias(&set, "edit", r#"{"file_path": "a"}"#), None);
        assert_eq!(resolve_tool_alias(&set, "bash", "{}"), None, "shell requires command");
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

    /// A session from before the renames calls the old names from its
    /// history; the error points it to the new one.
    #[tokio::test]
    async fn a_former_tool_name_points_to_its_new_name() {
        let set = named(&["schedule", "team", "plan", "browser"]);
        let d = tempfile::tempdir().unwrap();
        for (old, new) in
            [("schedule_task", "schedule"), ("send_to_workspace", "team"), ("workspace", "team"), ("delegate", "team"), ("submit_plan", "plan"), ("preview", "browser")]
        {
            let text = execute(&set, &ctx(d.path()), old, "{}").await.unwrap().text;
            assert_eq!(text, format!("Error: Tool '{old}' not found. Did you mean '{new}'? Available tools: schedule, team, plan, browser."));
        }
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
