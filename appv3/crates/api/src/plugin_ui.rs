//! What plugin folders add to the app's UI (plugin API 1): palette commands,
//! dock panels and a settings page, declared in `plugin.json` under
//! `extensions["dev.openagentd"].contributes`.
//!
//! Only enabled plugins contribute. A command shows once the plugin's code
//! has loaded and has the handler it names; a panel and a settings page need
//! no code.
//!
//! **Settings** are kept per plugin in `{config_dir}/plugin-settings/<name>.json`
//! (owner-only, like the other secret files), outside the plugin's data
//! folder so its code cannot rewrite them. A secret field is write-only: the
//! app is told whether it is set, and only the plugin's own code reads it,
//! through `settings()` or a command's `ctx.settings`.

use crate::plugins::{found, Found};
use appv3_plugins::{data_dir_name, settings, Bundle};
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

fn settings_file(name: &str) -> PathBuf {
    appv3_core::settings().config_dir.join("plugin-settings").join(format!("{}.json", data_dir_name(name)))
}

/// Serialises read-modify-write of settings files in this process.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// The saved values of plugin `name`; empty when none are saved or the file is unreadable.
pub fn saved(name: &str) -> Map<String, Value> {
    std::fs::read(settings_file(name)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()).unwrap_or_default()
}

/// Applies `changes` (see [`settings::apply`]) and saves the result.
pub fn save(name: &str, schema: &Value, changes: &Map<String, Value>) -> Result<Map<String, Value>, SaveError> {
    let _g = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let next = settings::apply(schema, &saved(name), changes).map_err(SaveError::Invalid)?;
    let text = serde_json::to_string_pretty(&Value::Object(next.clone())).unwrap_or_default();
    appv3_core::secret_files::write_secret_file(&settings_file(name), &text).map_err(|e| SaveError::Io(e.to_string()))?;
    Ok(next)
}

pub enum SaveError {
    Invalid(String),
    Io(String),
}

/// The enabled, loaded bundle named `name`.
pub fn enabled_bundle(name: &str) -> Option<Bundle> {
    found().into_iter().find(|f| f.name == name && f.enabled).and_then(|f| f.bundle.ok())
}

/// What the plugin's code sees as its settings: defaults, then saved values.
pub fn effective(name: &str) -> Value {
    match enabled_bundle(name).and_then(|b| b.contributes.settings) {
        Some(schema) => Value::Object(settings::effective(&schema, &saved(name))),
        None => json!({}),
    }
}

/// Makes `settings()` in a bundle's code read its saved settings (once per process).
pub fn install_settings_source() {
    appv3_jsplugin::set_settings_source(Arc::new(|plugin: &str| effective(plugin)));
}

/// One plugin's entry in `GET /api/plugins/contributions`.
fn contribution(f: &Found) -> Option<Value> {
    let b = f.bundle.as_ref().ok().filter(|_| f.enabled)?;
    let c = &b.contributes;
    if c.is_empty() {
        return None;
    }
    // A command whose handler the loaded code does not have would only fail when run.
    let commands: Vec<Value> =
        c.commands.iter().filter(|cmd| f.code.commands.contains(&cmd.run)).map(|cmd| json!({"id": cmd.id, "title": cmd.title, "keywords": cmd.keywords})).collect();
    let panels: Vec<Value> = c.panels.iter().map(|p| json!({"id": p.id, "title": p.title, "icon": p.icon})).collect();
    Some(json!({
        "plugin": b.name,
        "description": b.description,
        "commands": commands,
        "panels": panels,
        "settings": c.settings.is_some(),
    }))
}

/// `GET /api/plugins/contributions`: the API version and every enabled
/// plugin's commands, panels and whether it has settings.
pub fn contributions_json() -> Value {
    let plugins: Vec<Value> = found().iter().filter_map(contribution).collect();
    json!({"api": appv3_plugins::PLUGIN_API, "plugins": plugins})
}
