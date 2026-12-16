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
use appv3_plugin_host::UiAction;
use appv3_plugins::{data_dir_name, settings, Bundle, PanelPlacement};
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock, RwLock};

#[derive(Debug, Clone, Default)]
struct StatusOverride {
    label: Option<String>,
    tone: Option<String>,
    tooltip: Option<String>,
}

type StatusMap = HashMap<String, HashMap<String, StatusOverride>>;
type ThemeMap = HashMap<String, Value>;

fn statuses() -> &'static RwLock<StatusMap> {
    static S: OnceLock<RwLock<StatusMap>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn themes() -> &'static RwLock<ThemeMap> {
    static T: OnceLock<RwLock<ThemeMap>> = OnceLock::new();
    T.get_or_init(Default::default)
}

/// Clear live status and theme overrides when a plugin reloads or stops.
pub fn clear_status(plugin: &str) {
    statuses().write().unwrap_or_else(|p| p.into_inner()).remove(plugin);
    let removed = themes().write().unwrap_or_else(|p| p.into_inner()).remove(plugin).is_some();
    if removed {
        appv3_agent::broadcaster::publish("plugin_theme_changed", json!({ "plugin": plugin, "theme": Value::Null }));
    }
}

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
    appv3_plugin_host::set_settings_source(Arc::new(|plugin: &str| effective(plugin)));
}

/// Routes `ui.emit` and `ui.setStatus` from plugin code onto the global SSE stream.
pub fn install_ui_sink() {
    appv3_plugin_host::set_ui_sink(Arc::new(|plugin: &str, action: UiAction| match action {
        UiAction::Emit { panel, event, payload } => {
            appv3_agent::broadcaster::publish("plugin_ui_event", json!({ "plugin": plugin, "panel": panel, "event": event, "payload": payload }));
        }
        UiAction::SetStatus { id, label, tone, tooltip } => {
            {
                let mut map = statuses().write().unwrap_or_else(|p| p.into_inner());
                map.entry(plugin.to_string()).or_default().insert(id.clone(), StatusOverride { label: label.clone(), tone: tone.clone(), tooltip: tooltip.clone() });
            }
            appv3_agent::broadcaster::publish("plugin_status_changed", json!({ "plugin": plugin, "id": id, "label": label, "tone": tone, "tooltip": tooltip }));
        }
        UiAction::SetTheme { theme } => {
            {
                let mut map = themes().write().unwrap_or_else(|p| p.into_inner());
                match &theme {
                    Some(v) => {
                        map.insert(plugin.to_string(), v.clone());
                    }
                    None => {
                        map.remove(plugin);
                    }
                }
            }
            appv3_agent::broadcaster::publish("plugin_theme_changed", json!({ "plugin": plugin, "theme": theme }));
        }
    }));
}

/// One plugin's entry in `GET /api/plugins/contributions`.
fn contribution(f: &Found) -> Option<Value> {
    let b = f.bundle.as_ref().ok().filter(|_| f.enabled)?;
    let c = &b.contributes;
    let active_theme = themes().read().unwrap_or_else(|p| p.into_inner()).get(&b.name).cloned();
    if c.is_empty() && active_theme.is_none() {
        return None;
    }
    // A command whose handler the loaded code does not have would only fail when run.
    let commands: Vec<Value> =
        c.commands.iter().filter(|cmd| f.code.commands.contains(&cmd.run)).map(|cmd| json!({"id": cmd.id, "title": cmd.title, "keywords": cmd.keywords})).collect();
    let panels: Vec<Value> = c
        .panels
        .iter()
        .map(|p| {
            let mut m = Map::new();
            m.insert("id".into(), json!(p.id));
            m.insert("title".into(), json!(p.title));
            m.insert("icon".into(), json!(p.icon));
            if p.placement == PanelPlacement::Page {
                m.insert("placement".into(), json!(p.placement.as_str()));
            }
            Value::Object(m)
        })
        .collect();
    let mut out = Map::new();
    out.insert("plugin".into(), json!(b.name));
    out.insert("description".into(), json!(b.description));
    out.insert("commands".into(), json!(commands));
    out.insert("panels".into(), json!(panels));
    out.insert("settings".into(), json!(c.settings.is_some()));
    if c.settings_page.is_some() {
        out.insert("settings_page".into(), json!(true));
    }
    if !c.status_items.is_empty() {
        let live = statuses().read().unwrap_or_else(|p| p.into_inner());
        let overrides = live.get(&b.name);
        let items: Vec<Value> = c
            .status_items
            .iter()
            .map(|s| {
                let ov = overrides.and_then(|m| m.get(&s.id));
                json!({
                    "id": s.id,
                    "title": s.title,
                    "icon": s.icon,
                    "command": s.command,
                    "panel": s.panel,
                    "label": ov.and_then(|o| o.label.clone()),
                    "tone": ov.and_then(|o| o.tone.clone()),
                    "tooltip": ov.and_then(|o| o.tooltip.clone()),
                })
            })
            .collect();
        out.insert("status_items".into(), json!(items));
    }
    if let Some(theme) = active_theme {
        out.insert("theme".into(), theme);
    }
    Some(Value::Object(out))
}

/// `GET /api/plugins/contributions`: the API version and every enabled
/// plugin's commands, panels and whether it has settings.
pub fn contributions_json() -> Value {
    let plugins: Vec<Value> = found().iter().filter_map(contribution).collect();
    json!({"api": appv3_plugins::PLUGIN_API, "plugins": plugins})
}
