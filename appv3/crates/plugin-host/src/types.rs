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

/// Tools at `default.tools`, in order. A missing list, or one that is not an array, is empty.
/// An entry with no string `name` is skipped. Both language runtimes read the same shape.
pub fn tools_of(describe: &Value) -> Vec<ToolSpec> {
    let Some(list) = describe.pointer("/default/tools").and_then(Value::as_array) else { return vec![] };
    list.iter()
        .filter_map(|t| {
            Some(ToolSpec {
                name: t.get("name")?.as_str()?.to_string(),
                description: t.get("description").and_then(Value::as_str).unwrap_or("").to_string(),
                input_schema: t.get("input").cloned().unwrap_or(Value::Null),
                read_only: t.get("readOnly").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect()
}

/// Strings at `pointer` (an array under `default`), in order. Anything else is empty.
pub fn describe_strings(describe: &Value, pointer: &str) -> Vec<String> {
    describe.pointer(pointer).and_then(Value::as_array).map(|items| items.iter().filter_map(|item| item.as_str().map(String::from)).collect()).unwrap_or_default()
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tools_and_strings_follow_the_describe_shape() {
        let describe = json!({
            "default": {
                "tools": [
                    {"name": "search", "description": "Look", "input": {"type": "object"}, "readOnly": true},
                    {"description": "no name"},
                    {"name": "write"}
                ],
                "commands": ["open", 1, "close"],
                "warnings": "not a list"
            }
        });
        let tools = tools_of(&describe);
        assert_eq!(tools.len(), 2);
        assert_eq!(tools[0].name, "search");
        assert_eq!(tools[0].description, "Look");
        assert_eq!(tools[0].input_schema, json!({"type": "object"}));
        assert!(tools[0].read_only);
        assert_eq!(tools[1].name, "write");
        assert_eq!(tools[1].description, "");
        assert_eq!(tools[1].input_schema, Value::Null);
        assert!(!tools[1].read_only);
        assert_eq!(describe_strings(&describe, "/default/commands"), vec!["open".to_string(), "close".to_string()]);
        assert!(describe_strings(&describe, "/default/warnings").is_empty());
        assert!(tools_of(&json!({})).is_empty());
    }
}
