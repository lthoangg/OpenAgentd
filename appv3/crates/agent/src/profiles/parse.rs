//! Reading one profile file: the header's keys and their aliases, the tool
//! name mapping, and the warnings for what this app does not take.

use super::{Env, Profile, Source, MAX_FILE_BYTES};
use serde_json::{Map, Value};
use std::path::Path;

/// Header keys read, by the field they set. The first is the canonical one
/// (the one a save writes).
const NAME: &[&str] = &["name"];
const DESCRIPTION: &[&str] = &["description"];
const MODEL: &[&str] = &["model"];
const THINKING: &[&str] = &["thinking_level", "thinking-level", "effort", "reasoning-effort", "reasoning_effort"];
const TOOLS: &[&str] = &["tools"];
const DISALLOWED: &[&str] = &["disallowed-tools", "disallowed_tools", "disallowedTools"];
const SKILLS: &[&str] = &["skills"];
const CONNECTORS: &[&str] = &["connectors", "mcpServers", "mcp-servers", "mcp_servers"];
const USER_INVOCABLE: &[&str] = &["user-invocable", "user_invocable", "userInvocable"];
const DISABLE_MODEL: &[&str] = &["disable-model-invocation", "disable_model_invocation", "disableModelInvocation"];

const KNOWN_KEYS: [&[&str]; 10] = [NAME, DESCRIPTION, MODEL, THINKING, TOOLS, DISALLOWED, SKILLS, CONNECTORS, USER_INVOCABLE, DISABLE_MODEL];

/// Thinking levels a provider takes; another value is dropped.
pub(super) const THINKING_LEVELS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// A tool name another app uses, mapped to this app's.
fn mapped_tool(lower: &str) -> &str {
    match lower {
        "write" | "edit" => "patch",
        "bash" => "shell",
        "webfetch" => "web_fetch",
        "websearch" => "web_search",
        other => other,
    }
}

/// Whether `name` is a profile name: lowercase letters, digits and `-`.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && !name.starts_with('-') && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

fn pick<'a>(meta: &'a Map<String, Value>, keys: &[&str]) -> Option<&'a Value> {
    keys.iter().find_map(|k| meta.get(*k).filter(|v| !v.is_null()))
}

fn scalar(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.trim().to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        _ => None,
    }
}

/// A list given as a YAML list or as a comma-separated string.
fn names(v: &Value) -> Vec<String> {
    let items: Vec<String> = match v {
        Value::Array(a) => a.iter().filter_map(scalar).collect(),
        Value::String(s) => s.split(',').map(|p| p.trim().to_string()).collect(),
        _ => vec![],
    };
    items.into_iter().filter(|s| !s.is_empty()).collect()
}

fn flag(v: Option<&Value>, default: bool) -> bool {
    match v {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "true" | "yes" | "on" => true,
            "false" | "no" | "off" => false,
            _ => default,
        },
        _ => default,
    }
}

/// Map `raw` tool names to this app's, dropping and warning about the rest.
fn map_tools(raw: &[String], field: &str, env: &Env, warnings: &mut Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = vec![];
    for item in raw {
        let (base, limited) = match item.split_once('(') {
            Some((b, _)) => (b.trim(), true),
            None => (item.trim(), false),
        };
        let mapped = mapped_tool(&base.to_ascii_lowercase()).to_string();
        if !env.tools.contains(&mapped.as_str()) {
            warnings.push(format!("{field}: `{item}` is not a tool here; ignored"));
            continue;
        }
        if limited {
            warnings.push(format!("{field}: the limit in `{item}` is ignored; `{mapped}` is allowed whole"));
        }
        if !out.contains(&mapped) {
            out.push(mapped);
        }
    }
    out
}

/// Connector names; a whole server definition is ignored with a warning.
fn connectors(v: &Value, warnings: &mut Vec<String>) -> Vec<String> {
    let mut inline = |name: &str| warnings.push(format!("connectors: `{name}` is defined inside this file, which is ignored: add the server in Settings, then name it here"));
    let mut out = vec![];
    match v {
        Value::Object(map) => map.keys().for_each(|k| inline(k)),
        Value::Array(items) => {
            for item in items {
                match item {
                    Value::Object(map) => map.keys().for_each(|k| inline(k)),
                    other => out.extend(scalar(other).filter(|s| !s.is_empty())),
                }
            }
        }
        Value::String(_) => out = names(v),
        _ => {}
    }
    out.dedup();
    out
}

/// Read the profile in `path`. `Err` is why the file is not a profile.
pub fn parse_file(path: &Path, source: Source, plugin: Option<&str>, env: &Env) -> Result<Profile, String> {
    let meta_len = std::fs::metadata(path).map_err(|e| format!("cannot be read: {e}"))?.len();
    if meta_len > MAX_FILE_BYTES {
        return Err(format!("larger than {} KB", MAX_FILE_BYTES / 1024));
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("cannot be read: {e}"))?;
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
    parse_text(&text, stem, path, source, plugin, env)
}

pub(super) fn parse_text(text: &str, stem: &str, path: &Path, source: Source, plugin: Option<&str>, env: &Env) -> Result<Profile, String> {
    let (header, body, _) = crate::loader::split_frontmatter(text).ok_or("no header: the file must start with a --- block")?;
    let meta = match appv3_core::pyyaml::safe_load(&header) {
        Ok(Value::Object(m)) => m,
        Ok(_) => return Err("the header is not a list of fields".into()),
        Err(e) => return Err(format!("the header is not valid YAML: {e}")),
    };
    let mut warnings = vec![];
    let name = pick(&meta, NAME).and_then(scalar).filter(|n| !n.is_empty()).unwrap_or_else(|| stem.to_string());
    if !valid_name(&name) {
        return Err(format!("name `{name}` must be lowercase letters, digits and -"));
    }
    let description = pick(&meta, DESCRIPTION).and_then(scalar).filter(|d| !d.is_empty()).ok_or("no description: it says what the agent is for")?;

    let model = pick(&meta, MODEL).and_then(scalar).filter(|m| !m.is_empty() && !m.eq_ignore_ascii_case("inherit"));
    let model = match model {
        Some(m) if !(env.known_model)(&m) => {
            warnings.push(format!("model: `{m}` is not a model here; your default model is used"));
            None
        }
        other => other,
    };
    let thinking_level = pick(&meta, THINKING).and_then(scalar).map(|t| t.to_ascii_lowercase()).filter(|t| !t.is_empty());
    let thinking_level = match thinking_level {
        Some(t) if !THINKING_LEVELS.contains(&t.as_str()) => {
            warnings.push(format!("thinking_level: `{t}` is not a level here; ignored"));
            None
        }
        other => other,
    };

    let listed = pick(&meta, TOOLS).map(names).filter(|l| !l.is_empty());
    let tools = match listed {
        Some(raw) => {
            let mapped = map_tools(&raw, "tools", env, &mut warnings);
            if mapped.is_empty() {
                return Err("none of its tools exist here".into());
            }
            Some(mapped)
        }
        None => None,
    };
    let disallowed_tools = pick(&meta, DISALLOWED).map(|v| map_tools(&names(v), "disallowed-tools", env, &mut warnings)).unwrap_or_default();
    let skills = pick(&meta, SKILLS).map(names).unwrap_or_default();
    let connectors = pick(&meta, CONNECTORS).map(|v| connectors(v, &mut warnings));

    for key in meta.keys() {
        if !KNOWN_KEYS.iter().any(|aliases| aliases.contains(&key.as_str())) {
            warnings.push(format!("{key}: not supported here; ignored"));
        }
    }

    Ok(Profile {
        name,
        description,
        source,
        plugin: plugin.map(String::from),
        path: path.to_path_buf(),
        model,
        thinking_level,
        tools,
        disallowed_tools,
        skills,
        connectors,
        user_invocable: flag(pick(&meta, USER_INVOCABLE), true),
        model_invocable: !flag(pick(&meta, DISABLE_MODEL), false),
        instructions: body.trim().to_string(),
        overrides: None,
        is_default: false,
        warnings,
    })
}
