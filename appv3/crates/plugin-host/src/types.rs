//! Shared types across every plugin language runtime (QuickJS, Luau, …).

use serde_json::{Map, Value};
use std::time::Duration;

/// Longest plugin code may run on its worker thread without yielding.
pub const BUSY_LIMIT: Duration = Duration::from_secs(5);
/// Longest loading a plugin module may take.
pub const LOAD_TIMEOUT: Duration = Duration::from_secs(30);
/// Longest a synchronous `call_blocking` waits for a reply.
pub const BLOCKING_CALL_TIMEOUT: Duration = Duration::from_secs(10);

/// Which scripting engine runs a loaded plugin.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RuntimeKind {
    Js,
    Luau,
}

impl RuntimeKind {
    pub fn as_str(self) -> &'static str {
        match self {
            RuntimeKind::Js => "js",
            RuntimeKind::Luau => "luau",
        }
    }
}

/// What a call is made on.
#[derive(Debug, Clone)]
pub enum Target {
    /// A module export, by property path (`[]` = the module namespace itself).
    Export(Vec<String>),
    /// An object kept from an earlier `Mode::Keep` call.
    Handle(u64),
}

impl Target {
    pub fn export(path: &str) -> Self {
        Target::Export(if path.is_empty() { vec![] } else { path.split('.').map(String::from).collect() })
    }

    pub fn json(&self) -> String {
        match self {
            Target::Export(p) => serde_json::json!({"path": p}).to_string(),
            Target::Handle(h) => serde_json::json!({"handle": h}).to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    /// Return the (JSON-serialised) result.
    Value,
    /// Keep the returned object alive on the runtime side and return a handle
    /// plus its method names and JSON-serialisable fields.
    Keep,
    /// Also return the arguments as they are after the call (for hooks that
    /// mutate their arguments in place).
    Args,
}

impl Mode {
    pub fn as_str(self) -> &'static str {
        match self {
            Mode::Value => "value",
            Mode::Keep => "keep",
            Mode::Args => "args",
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct CallResult {
    pub value: Value,
    pub handle: Option<u64>,
    pub methods: Vec<String>,
    pub args: Option<Vec<Value>>,
}

/// An exception thrown (or a promise rejected) by plugin code.
#[derive(Debug, Clone, Default)]
pub struct PluginError {
    pub name: String,
    pub message: String,
    pub stack: Option<String>,
    /// Own enumerable properties of the error object (`kind`, `status`, …).
    pub props: Map<String, Value>,
}

impl PluginError {
    pub fn new(message: impl Into<String>) -> Self {
        Self { name: "Error".into(), message: message.into(), ..Default::default() }
    }

    pub fn prop_str(&self, key: &str) -> Option<&str> {
        self.props.get(key).and_then(|v| v.as_str())
    }
}

impl std::fmt::Display for PluginError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for PluginError {}

/// A tool of a plugin bundle (`export default { tools: [...] }` or Luau equivalent),
/// as the host sees it.
#[derive(Debug, Clone, PartialEq)]
pub struct ToolSpec {
    /// Matches `^[a-z][a-z0-9_]{0,63}$`; unique within the plugin.
    pub name: String,
    pub description: String,
    /// The tool's `input` JSON Schema (`"type": "object"`).
    pub input_schema: Value,
    /// The tool only reads (shown in `mcp` search results).
    pub read_only: bool,
}

/// The `ctx` argument of a tool's `run(args, ctx)`.
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolCtx {
    pub session_id: Option<String>,
    pub agent_name: String,
    pub workspace: Option<String>,
    pub call_id: String,
}

/// The `ctx` data of a palette command's handler, `commands[name](ctx)`.
#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandCtx {
    /// The plugin's settings, with defaults.
    pub settings: Value,
    /// The workspace the app had open.
    pub workspace: Option<String>,
    pub session_id: Option<String>,
}
