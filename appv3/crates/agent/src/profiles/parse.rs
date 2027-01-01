//! Reading one profile file: the header's keys and their aliases, and the
//! warnings for what this app does not take.

use super::{Profile, Source, MAX_FILE_BYTES};
use serde_json::{Map, Value};
use std::path::Path;

/// Header keys read, by the field they set; the first is the canonical one.
const NAME: &[&str] = &["name"];
const DESCRIPTION: &[&str] = &["description"];
const MODEL: &[&str] = &["model"];
const THINKING: &[&str] = &["thinking_level", "thinking-level", "effort", "reasoning-effort", "reasoning_effort"];
const SKILLS: &[&str] = &["skills"];
const USER_INVOCABLE: &[&str] = &["user-invocable", "user_invocable", "userInvocable"];
const DISABLE_MODEL: &[&str] = &["disable-model-invocation", "disable_model_invocation", "disableModelInvocation"];

const KNOWN_KEYS: [&[&str]; 7] = [NAME, DESCRIPTION, MODEL, THINKING, SKILLS, USER_INVOCABLE, DISABLE_MODEL];

/// Keys that limit an agent's tools in other apps. Every agent here has
/// every tool, skill, plugin and connector, so they are read as notes.
const LIMITS: &[&str] =
    &["tools", "allowed-tools", "allowed_tools", "disallowed-tools", "disallowed_tools", "disallowedTools", "connectors", "mcpServers", "mcp-servers", "mcp_servers"];

/// Thinking levels a provider takes; another value is dropped.
pub(super) const THINKING_LEVELS: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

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

/// Read the profile in `path`. `Err` is why the file is not a profile.
pub fn parse_file(path: &Path, source: Source, plugin: Option<&str>) -> Result<Profile, String> {
    let meta_len = std::fs::metadata(path).map_err(|e| format!("cannot be read: {e}"))?.len();
    if meta_len > MAX_FILE_BYTES {
        return Err(format!("larger than {} KB", MAX_FILE_BYTES / 1024));
    }
    let text = std::fs::read_to_string(path).map_err(|e| format!("cannot be read: {e}"))?;
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or_default();
    parse_text(&text, stem, path, source, plugin)
}

pub(super) fn parse_text(text: &str, stem: &str, path: &Path, source: Source, plugin: Option<&str>) -> Result<Profile, String> {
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

    // Whether the provider is there is checked when a session runs: a
    // plugin's provider registers after the files are first read.
    let model = pick(&meta, MODEL)
        .and_then(scalar)
        .filter(|m| !m.is_empty() && !m.eq_ignore_ascii_case("inherit"))
        .ok_or("no model: every agent names its own, as `model: <provider>:<model>`")?;
    if !model.split_once(':').is_some_and(|(p, n)| !p.trim().is_empty() && !n.trim().is_empty()) {
        return Err(format!("model `{model}` is not `<provider>:<model>`"));
    }
    let thinking_level = pick(&meta, THINKING).and_then(scalar).map(|t| t.to_ascii_lowercase()).filter(|t| !t.is_empty());
    let thinking_level = match thinking_level {
        Some(t) if !THINKING_LEVELS.contains(&t.as_str()) => {
            warnings.push(format!("`{t}` is not a thinking level here, so it is ignored."));
            None
        }
        other => other,
    };

    let skills = pick(&meta, SKILLS).map(names).unwrap_or_default();

    for key in meta.keys() {
        if LIMITS.contains(&key.as_str()) {
            warnings.push(format!("`{key}` is ignored: every agent has every tool, skill, plugin and connector."));
        } else if !KNOWN_KEYS.iter().any(|aliases| aliases.contains(&key.as_str())) {
            warnings.push(format!("`{key}` is not supported here, so it is ignored."));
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
        skills,
        user_invocable: flag(pick(&meta, USER_INVOCABLE), true),
        model_invocable: !flag(pick(&meta, DISABLE_MODEL), false),
        instructions: body.trim().to_string(),
        overrides: None,
        is_default: false,
        warnings,
    })
}
