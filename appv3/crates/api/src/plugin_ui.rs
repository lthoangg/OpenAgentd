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

fn statuses() -> &'static RwLock<StatusMap> {
    static S: OnceLock<RwLock<StatusMap>> = OnceLock::new();
    S.get_or_init(Default::default)
}

/// Clear live status overrides when a plugin reloads or stops.
pub fn clear_status(plugin: &str) {
    statuses().write().unwrap_or_else(|p| p.into_inner()).remove(plugin);
}

fn settings_file(name: &str) -> PathBuf {
    appv3_core::settings().config_dir.join("plugin-settings").join(format!("{}.json", data_dir_name(name)))
}

/// Serialises read-modify-write of settings files in this process.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// `plugin-settings/<name>.json`'s format: the plugin's values plus
/// `schema_version`, which is not one of them.
const SETTINGS_FORMAT: appv3_core::schema_version::Format = appv3_core::schema_version::Format { file: "plugin settings", current: 1, oldest: 1, migrations: &[] };

/// The saved values of plugin `name`; empty when none are saved or the file
/// is unreadable (or from a newer OpenAgentd).
pub fn saved(name: &str) -> Map<String, Value> {
    let Some(mut values) = std::fs::read(settings_file(name)).ok().and_then(|b| serde_json::from_slice::<Value>(&b).ok()).and_then(|v| v.as_object().cloned()) else {
        return Map::new();
    };
    if SETTINGS_FORMAT.upgrade(&mut values).is_err() {
        return Map::new();
    }
    values.remove(appv3_core::schema_version::KEY);
    values
}

/// Applies `changes` (see [`settings::apply`]) and saves the result.
pub fn save(name: &str, schema: &Value, changes: &Map<String, Value>) -> Result<Map<String, Value>, SaveError> {
    let _g = WRITE_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    // A file from a newer OpenAgentd is not overwritten in an older format.
    if let Some(mut on_disk) = std::fs::read(settings_file(name)).ok().and_then(|b| serde_json::from_slice::<Map<String, Value>>(&b).ok()) {
        SETTINGS_FORMAT.upgrade(&mut on_disk).map_err(SaveError::Io)?;
    }
    let next = settings::apply(schema, &saved(name), changes).map_err(SaveError::Invalid)?;
    let mut file = Map::from_iter([(appv3_core::schema_version::KEY.to_string(), Value::from(SETTINGS_FORMAT.current))]);
    file.extend(next.clone());
    let text = serde_json::to_string_pretty(&Value::Object(file)).unwrap_or_default();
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
    }));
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
    // Spelled canonically, as the user's keymap is; a key that does not parse is left out.
    let keybindings: Vec<Value> =
        c.keybindings.iter().filter_map(|k| appv3_core::keybindings::normalize_key(&k.key).ok().map(|key| json!({"command": k.command, "key": key}))).collect();
    if !keybindings.is_empty() {
        out.insert("keybindings".into(), json!(keybindings));
    }
    Some(Value::Object(out))
}

/// `GET /api/plugins/contributions`: the API version and every enabled
/// plugin's commands, panels and whether it has settings.
pub fn contributions_json() -> Value {
    let plugins: Vec<Value> = found().iter().filter_map(contribution).collect();
    json!({"api": appv3_plugins::PLUGIN_API, "plugins": plugins})
}

/// `GET /api/plugins/themes`: the user's theme files (`config_dir/themes`)
/// and every enabled plugin's `contributes.themes`, each checked
/// (`appv3_core::theme`): `{themes: [{id, name, source, light, dark, wash?, warnings}]}`,
/// or `{id, source, error}` for a file that is not a theme.
pub fn themes_json() -> Value {
    let mut themes = appv3_core::theme::user_themes(&appv3_core::settings().config_dir.join("themes"));
    for f in found() {
        let Some(b) = f.bundle.as_ref().ok().filter(|_| f.enabled) else { continue };
        for t in &b.contributes.themes {
            let id = format!("plugin.{}.{}", b.name, t.id);
            themes.push(match appv3_core::theme::read(&t.path) {
                Ok((mut theme, warnings)) => {
                    theme["id"] = json!(id);
                    theme["source"] = json!(b.name);
                    theme["warnings"] = json!(warnings);
                    theme
                }
                Err(error) => json!({"id": id, "source": b.name, "error": error}),
            });
        }
    }
    json!({"themes": themes})
}
