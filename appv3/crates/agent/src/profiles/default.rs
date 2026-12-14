//! The default agent's profile file, `openagentd.md`: the agent every new
//! session runs, and the one place its model is set. Its header's `model:`
//! and `thinking_level:` are what new sessions start with; without a model
//! the app is not set up yet.
//!
//! The file is written when a model is first chosen ([`set_model_if_unset`])
//! or found by the upgrade step ([`migrate_model`]), from the starting
//! template ([`DEFAULT_PROFILE`]) when it does not exist. An older install's
//! model lives in `settings.yaml` (`agent:`) or the pre-v4 `agents/code.md`;
//! the upgrade step reads both and changes neither.

use super::DEFAULT_NAME;
use appv3_core::runtime_settings::{self as rs, AgentSettings};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// The file as first written, before its model line.
pub const DEFAULT_PROFILE: &str = include_str!("../../data/openagentd.md");

/// Models older installs stored to mean "not chosen yet": the placeholder
/// and the free models they seeded. None of them is carried over.
const LEGACY_UNSET: [&str; 3] = [appv3_providers::factory::UNCONFIGURED_TOKEN, "opencode:big-pickle", "opencode:deepseek-v4-flash-free"];

/// `<agents_dir>/openagentd.md`.
pub fn default_file(agents_dir: &Path) -> PathBuf {
    agents_dir.join(format!("{DEFAULT_NAME}.md"))
}

/// The header of `text` as a map; `None` without a readable header.
fn header(text: &str) -> Option<serde_json::Map<String, Value>> {
    let (block, _, _) = crate::loader::split_frontmatter(text)?;
    match appv3_core::pyyaml::safe_load(&block) {
        Ok(Value::Object(m)) => Some(m),
        _ => None,
    }
}

fn text_field(meta: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    meta.get(key).and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// A model value that names one: `<provider>:<model>`, not a placeholder.
fn usable(model: Option<String>) -> Option<String> {
    model.filter(|m| {
        m.split_once(':').is_some_and(|(p, n)| !p.trim().is_empty() && !n.trim().is_empty()) && !LEGACY_UNSET.contains(&m.as_str()) && !m.contains(rs::PROVIDER_MODEL_PLACEHOLDER)
    })
}

/// The default agent's model and thinking level from the header of the file
/// at `path`: unset while the file, its header or its model is missing.
pub fn settings_of(path: &Path) -> AgentSettings {
    let Some(meta) = std::fs::read_to_string(path).ok().as_deref().and_then(header) else { return AgentSettings::default() };
    let model = usable(text_field(&meta, "model"));
    let thinking_level = model.as_ref().and(text_field(&meta, "thinking_level"));
    AgentSettings { model, thinking_level }
}

/// [`settings_of`] the global `openagentd.md`.
pub fn default_settings() -> AgentSettings {
    settings_of(&default_file(&super::global_dir()))
}

/// `value` as a YAML scalar: plain when that reads back the same, else
/// double-quoted (a JSON string is a valid one).
fn scalar(value: &str) -> String {
    let plain = !value.is_empty() && value.chars().all(|c| c.is_ascii_alphanumeric() || "._/@:+-".contains(c)) && !value.ends_with(':');
    if plain {
        value.to_string()
    } else {
        serde_json::to_string(value).expect("a string serializes")
    }
}

/// `text` with `key: value` set in its header: the line replaced where the
/// key is, else added at the end of the header. Text without a header gets
/// the template's header first.
fn with_field(text: &str, key: &str, value: &str) -> String {
    let line = format!("{key}: {}", scalar(value));
    let Some((_, _, range)) = crate::loader::split_frontmatter(text) else {
        let (head, _, _) = crate::loader::split_frontmatter(DEFAULT_PROFILE).expect("the template has a header");
        return format!("---\n{head}\n{line}\n---\n{text}");
    };
    let block = &text[range.clone()];
    let prefix = format!("{key}:");
    let mut lines: Vec<String> = block.lines().map(String::from).collect();
    match lines.iter().position(|l| l.starts_with(&prefix)) {
        Some(i) => lines[i] = line,
        None => lines.push(line),
    }
    format!("{}{}{}", &text[..range.start], lines.join("\n"), &text[range.end..])
}

/// Give the default agent `model` (and `thinking_level`, when given) unless
/// it has a model already. A missing file is written from the template; an
/// existing one keeps its body and other fields. Returns whether it wrote.
pub fn set_model_if_unset(agents_dir: &Path, model: &str, thinking_level: Option<&str>) -> anyhow::Result<bool> {
    let file = default_file(agents_dir);
    if settings_of(&file).model.is_some() {
        return Ok(false);
    }
    let text = match std::fs::read_to_string(&file) {
        Ok(t) => t,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => DEFAULT_PROFILE.to_string(),
        Err(e) => return Err(e.into()),
    };
    let mut text = with_field(&text, "model", model);
    if let Some(level) = thinking_level.filter(|l| !l.is_empty()) {
        let has_level = header(&text).is_some_and(|m| text_field(&m, "thinking_level").is_some());
        if !has_level {
            text = with_field(&text, "thinking_level", level);
        }
    }
    std::fs::create_dir_all(agents_dir)?;
    let tmp = agents_dir.join(format!(".{DEFAULT_NAME}.md.tmp"));
    std::fs::write(&tmp, &text)?;
    std::fs::rename(&tmp, &file)?;
    Ok(true)
}

/// The model and thinking level an older install chose: `agent:` in
/// `settings.yaml`, else the pre-v4 `<agents_dir>/code.md`.
pub fn legacy_settings(agents_dir: &Path, settings_path: &Path) -> AgentSettings {
    if let Ok(a) = rs::agent_settings_from(settings_path) {
        if let Some(model) = usable(a.model) {
            return AgentSettings { model: Some(model), thinking_level: a.thinking_level };
        }
    }
    let Some(meta) = std::fs::read_to_string(agents_dir.join("code.md")).ok().as_deref().and_then(header) else { return AgentSettings::default() };
    let model = usable(text_field(&meta, "model"));
    AgentSettings { thinking_level: model.as_ref().and(text_field(&meta, "thinking_level")), model }
}

/// The upgrade step: while `openagentd.md` has no model, give it the one an
/// older install chose. Returns whether it wrote.
pub fn migrate_model(agents_dir: &Path, settings_path: &Path) -> anyhow::Result<bool> {
    if settings_of(&default_file(agents_dir)).model.is_some() {
        return Ok(false);
    }
    let old = legacy_settings(agents_dir, settings_path);
    let Some(model) = old.model else { return Ok(false) };
    set_model_if_unset(agents_dir, &model, old.thinking_level.as_deref())
}
