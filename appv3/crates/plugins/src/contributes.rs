//! `extensions["dev.openagentd"].contributes`: the UI a plugin adds to the
//! app (palette commands, dock panels, a settings page), and
//! `extensions["dev.openagentd"].api`, the plugin API version it is written
//! for.
//!
//! A plugin that declares an API this server does not know is rejected with
//! a message that says so. Everything else here is forgiving: a contribution
//! that is wrong is left out with a warning and the rest of the plugin loads.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

use crate::util::{resolve_inside, shorten};
use crate::{APP_VERSION, NAMESPACE, PLUGIN_API, PLUGIN_API_OLDEST};

/// What a plugin adds to the app's UI. Empty when it declares nothing.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Contributes {
    pub commands: Vec<Command>,
    pub panels: Vec<Panel>,
    /// Compact status chips in the workspace header/composer bar (API v2).
    pub status_items: Vec<StatusItem>,
    /// The settings page: a JSON Schema `{"type": "object", "properties"}`
    /// whose properties are all simple (see [`check_settings_schema`]).
    pub settings: Option<Value>,
    /// Optional custom HTML settings page (API v2), mutually exclusive with `settings`.
    pub settings_page: Option<SettingsPage>,
    /// Default keyboard shortcuts for the plugin's commands; the user can rebind them.
    pub keybindings: Vec<Keybinding>,
    /// Theme files (a light and a dark set of colour tokens) the user can pick in Settings → Appearance.
    pub themes: Vec<ThemeFile>,
}

impl Contributes {
    pub fn is_empty(&self) -> bool {
        self.commands.is_empty()
            && self.panels.is_empty()
            && self.status_items.is_empty()
            && self.settings.is_none()
            && self.settings_page.is_none()
            && self.keybindings.is_empty()
            && self.themes.is_empty()
    }
}

/// `{"id", "path"}`: a theme file inside `dev.openagentd/`, read and checked
/// by the server when the app asks for themes (`appv3_core::theme`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeFile {
    pub id: String,
    pub path: PathBuf,
}

/// A default shortcut for one of the plugin's commands: `{"command", "key"}`.
/// The key must carry `Mod` (⌘ / Ctrl) or `Ctrl`, so it never takes a key
/// while someone types; the server spells it canonically before the web
/// app binds it (`appv3_core::keybindings::normalize_key`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Keybinding {
    pub command: String,
    pub key: String,
}

/// A command palette entry. Running it calls `commands[run](ctx)` in the
/// plugin's code.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Command {
    /// Unique within the plugin; `^[a-z][a-z0-9-]{0,63}$`.
    pub id: String,
    pub title: String,
    /// More words the palette matches.
    pub keywords: Vec<String>,
    /// The name of the handler in the code's `commands` export.
    pub run: String,
}

/// Where a plugin panel opens.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum PanelPlacement {
    #[default]
    Dock,
    Page,
}

impl PanelPlacement {
    pub fn as_str(self) -> &'static str {
        match self {
            PanelPlacement::Dock => "dock",
            PanelPlacement::Page => "page",
        }
    }
}

/// A tab in the workspace dock showing one of the plugin's HTML pages in a
/// sandboxed frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Panel {
    pub id: String,
    pub title: String,
    /// A Lucide icon name; the app falls back to a generic icon.
    pub icon: Option<String>,
    /// The canonical page, inside the bundle's `dev.openagentd/` folder.
    pub entry: PathBuf,
    /// `"dock"` (default) or `"page"` (full workspace view, API v2).
    pub placement: PanelPlacement,
    /// Origins the page may connect to (`fetch`, WebSocket).
    pub connect_domains: Vec<String>,
    /// Origins the page may load scripts, styles, images and fonts from.
    pub resource_domains: Vec<String>,
}

/// A status chip a plugin contributes to the workspace chrome (API v2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusItem {
    pub id: String,
    pub title: String,
    pub icon: Option<String>,
    /// Command id to run on click.
    pub command: Option<String>,
    /// Panel id to open on click.
    pub panel: Option<String>,
}

/// A custom sandboxed HTML settings page (API v2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsPage {
    pub entry: PathBuf,
    pub connect_domains: Vec<String>,
    pub resource_domains: Vec<String>,
}

/// `api` of the extension object: the plugin API version. A missing value
/// means 1; anything outside [`PLUGIN_API_OLDEST`]..=[`PLUGIN_API`] rejects
/// the plugin.
pub(crate) fn api_version(namespace: Option<&Map<String, Value>>, file: &str, warnings: &mut Vec<String>) -> Result<u32, String> {
    let Some(namespace) = namespace else { return Ok(1) };
    let api = match namespace.get("api") {
        None => {
            warnings.push(format!("{file}: extensions[\"{NAMESPACE}\"] has no 'api'; assuming 1. Add \"api\": 1 (or {PLUGIN_API}) to keep this plugin loading the same way."));
            1
        }
        Some(Value::Number(n)) => match n.as_u64() {
            Some(v) if (1..=u64::from(PLUGIN_API)).contains(&v) => v as u32,
            Some(v) if v > u64::from(PLUGIN_API) => {
                return Err(format!("{file}: this plugin needs plugin API {v}, but this OpenAgentd supports plugin API {PLUGIN_API}. Update OpenAgentd to use it."));
            }
            _ => return Err(format!("{file}: extensions[\"{NAMESPACE}\"].api must be between 1 and {PLUGIN_API}, not {n}")),
        },
        Some(other) => return Err(format!("{file}: extensions[\"{NAMESPACE}\"].api must be a number, not {}", shorten(&other.to_string(), 40))),
    };
    if api < PLUGIN_API_OLDEST {
        return Err(format!(
            "{file}: this plugin is written for plugin API {api}, which this OpenAgentd no longer loads (it supports {PLUGIN_API_OLDEST} to {PLUGIN_API}). Update the plugin."
        ));
    }
    Ok(api)
}

/// `engines.openagentd` of the extension object: the app versions the plugin
/// works with, as space-separated comparators (`">=4.1.0 <5"`; a bare
/// version means `>=`). Outside the range the plugin is refused.
pub(crate) fn check_engines(namespace: Option<&Map<String, Value>>, file: &str) -> Result<(), String> {
    let Some(engines) = namespace.and_then(|n| n.get("engines")) else { return Ok(()) };
    let range = match engines.get("openagentd") {
        None => return Ok(()),
        Some(Value::String(s)) => s.trim(),
        Some(_) => return Err(format!("{file}: extensions[\"{NAMESPACE}\"].engines.openagentd must be a string such as \">=4.1.0\"")),
    };
    if engines_allow(range, APP_VERSION)? {
        Ok(())
    } else {
        Err(format!("{file}: this plugin works with OpenAgentd {range}, and this is {APP_VERSION}. Update OpenAgentd or the plugin."))
    }
}

fn version_parts(text: &str) -> Option<[u64; 3]> {
    let core = text.split(['-', '+']).next()?;
    let mut out = [0u64; 3];
    let parts: Vec<&str> = core.split('.').collect();
    if parts.is_empty() || parts.len() > 3 {
        return None;
    }
    for (slot, part) in out.iter_mut().zip(&parts) {
        *slot = part.parse().ok()?;
    }
    Some(out)
}

/// Whether `version` satisfies every comparator in `range`.
pub(crate) fn engines_allow(range: &str, version: &str) -> Result<bool, String> {
    let have = version_parts(version).ok_or_else(|| format!("not a version: {version}"))?;
    if range.is_empty() {
        return Err("engines.openagentd is empty".into());
    }
    for comparator in range.split_whitespace() {
        let (op, rest) = [">=", "<=", ">", "<", "="].iter().find_map(|op| comparator.strip_prefix(op).map(|rest| (*op, rest))).unwrap_or((">=", comparator));
        let want = version_parts(rest).ok_or_else(|| format!("engines.openagentd: '{}' is not a version comparator", shorten(comparator, 40)))?;
        let ok = match op {
            ">=" => have >= want,
            "<=" => have <= want,
            ">" => have > want,
            "<" => have < want,
            _ => have == want,
        };
        if !ok {
            return Ok(false);
        }
    }
    Ok(true)
}

/// Parses `contributes`. `root` is the canonical bundle root; panel pages
/// resolve inside `root/dev.openagentd/`. Problems become warnings.
pub(crate) fn parse(value: Option<&Value>, api: u32, root: &Path, file: &str, warnings: &mut Vec<String>) -> Contributes {
    let mut out = Contributes::default();
    let Some(value) = value else { return out };
    let Some(object) = value.as_object() else {
        warnings.push(format!("{file}: 'contributes' is not an object; ignored"));
        return out;
    };
    for (key, value) in object {
        // A key newer than the API the plugin declares still loads here, but
        // an app of that older API would leave it out: say which API to declare.
        if let Some(since) = since_api(key).filter(|since| *since > api) {
            warnings.push(format!("{file}: contributes.{key} needs plugin API {since}; declare \"api\": {since} so older apps refuse the plugin instead of leaving it out"));
        }
        match key.as_str() {
            "commands" => out.commands = commands(value, file, warnings),
            "panels" => out.panels = panels(value, root, file, warnings),
            "statusItems" => out.status_items = status_items(value, file, warnings),
            "keybindings" => out.keybindings = keybindings(value, file, warnings),
            "themes" => out.themes = themes(value, root, file, warnings),
            "settings" => {
                if value.as_object().is_some_and(|o| o.contains_key("entry")) {
                    match settings_page(value, root) {
                        Ok(page) => out.settings_page = Some(page),
                        Err(why) => warnings.push(format!("{file}: contributes.settings ignored ({why})")),
                    }
                } else {
                    match check_settings_schema(value) {
                        Ok(()) => out.settings = Some(value.clone()),
                        Err(why) => warnings.push(format!("{file}: contributes.settings ignored ({why})")),
                    }
                }
            }
            other => warnings.push(format!("{file}: unknown contribution '{}' ignored", shorten(other, 40))),
        }
    }
    // A shortcut for a command the plugin does not declare would do nothing.
    let known: HashSet<&str> = out.commands.iter().map(|c| c.id.as_str()).collect();
    out.keybindings.retain(|k| {
        let ok = known.contains(k.command.as_str());
        if !ok {
            warnings.push(format!("{file}: contributes.keybindings: no command '{}' in contributes.commands; ignored", k.command));
        }
        ok
    });
    out
}

fn keybindings(value: &Value, file: &str, warnings: &mut Vec<String>) -> Vec<Keybinding> {
    let Some(list) = value.as_array() else {
        warnings.push(format!("{file}: contributes.keybindings is not an array; ignored"));
        return vec![];
    };
    let mut out: Vec<Keybinding> = vec![];
    for (i, item) in list.iter().enumerate() {
        let label = format!("contributes.keybindings[{i}]");
        let parsed = (|| {
            let item = item.as_object().ok_or("is not an object")?;
            let command = match item.get("command") {
                Some(Value::String(s)) if valid_id(s) => s.clone(),
                _ => return Err("'command' must be a command id".to_string()),
            };
            let key = text(item, "key", 40)?;
            let modifiers: Vec<String> = key.split('+').rev().skip(1).map(|m| m.trim().to_ascii_lowercase()).collect();
            if !modifiers.iter().any(|m| matches!(m.as_str(), "mod" | "ctrl" | "cmd" | "cmdorctrl" | "control")) {
                return Err(format!("'{key}' needs Mod (⌘ or Ctrl) or Ctrl, so it never fires while someone types"));
            }
            if reserved_key(&key) {
                return Err(format!("'{key}' is kept for copy, paste, undo and quit"));
            }
            if out.iter().any(|k| k.command == command) {
                return Err(format!("command '{command}' already has a shortcut"));
            }
            Ok(Keybinding { command, key })
        })();
        match parsed {
            Ok(k) => out.push(k),
            Err(why) => warnings.push(format!("{file}: {label}: {why}; ignored")),
        }
    }
    out
}

/// Copy, cut, paste, select all, undo, redo and quit, with Mod or Ctrl:
/// the same list as the user keymap's (`appv3_core::keybindings::RESERVED_KEYS`;
/// this crate cannot depend on core).
fn reserved_key(key: &str) -> bool {
    let mut parts: Vec<String> = key.split('+').map(|p| p.trim().to_ascii_lowercase()).collect();
    let last = parts.pop().unwrap_or_default();
    parts.retain(|m| !matches!(m.as_str(), "mod" | "ctrl" | "cmd" | "cmdorctrl" | "control"));
    match parts.as_slice() {
        [] => matches!(last.as_str(), "c" | "x" | "v" | "a" | "z" | "y" | "q"),
        [shift] => shift == "shift" && last == "z",
        _ => false,
    }
}

/// The plugin API that introduced a `contributes` key; `None` for API 1 keys.
fn since_api(key: &str) -> Option<u32> {
    match key {
        "statusItems" => Some(2),
        _ => None,
    }
}

/// `^[a-z][a-z0-9-]{0,63}$`
fn valid_id(id: &str) -> bool {
    id.len() <= 64 && id.starts_with(|c: char| c.is_ascii_lowercase()) && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// A JavaScript identifier made of ASCII letters, digits, `_` and `$`.
fn valid_handler(name: &str) -> bool {
    !name.is_empty() && name.len() <= 64 && !name.starts_with(|c: char| c.is_ascii_digit()) && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '$')
}

fn text(item: &Map<String, Value>, key: &str, max: usize) -> Result<String, String> {
    match item.get(key) {
        Some(Value::String(s)) if !s.trim().is_empty() && s.chars().count() <= max => Ok(s.trim().to_string()),
        Some(Value::String(_)) => Err(format!("'{key}' must be 1 to {max} characters")),
        Some(_) => Err(format!("'{key}' must be a string")),
        None => Err(format!("missing '{key}'")),
    }
}

/// The items of a contribution list, each with its label (`commands[2]` or
/// `commands "draft"`) and a check that its id is valid and unique.
fn items<'a>(value: &'a Value, kind: &str, file: &str, warnings: &mut Vec<String>) -> Vec<(String, String, &'a Map<String, Value>)> {
    let Some(list) = value.as_array() else {
        warnings.push(format!("{file}: contributes.{kind} is not an array; ignored"));
        return vec![];
    };
    let mut seen = HashSet::new();
    let mut out = vec![];
    for (i, item) in list.iter().enumerate() {
        let label = format!("contributes.{kind}[{i}]");
        let Some(item) = item.as_object() else {
            warnings.push(format!("{file}: {label} is not an object; ignored"));
            continue;
        };
        let id = match item.get("id").and_then(Value::as_str) {
            Some(id) if valid_id(id) => id.to_string(),
            _ => {
                warnings.push(format!("{file}: {label} needs an 'id' of a-z, 0-9 and '-' that starts with a letter; ignored"));
                continue;
            }
        };
        if !seen.insert(id.clone()) {
            warnings.push(format!("{file}: {label}: id '{id}' is used twice; ignored"));
            continue;
        }
        out.push((format!("{label} '{id}'"), id, item));
    }
    out
}

fn commands(value: &Value, file: &str, warnings: &mut Vec<String>) -> Vec<Command> {
    let mut out = vec![];
    for (label, id, item) in items(value, "commands", file, warnings) {
        let parsed = (|| {
            let title = text(item, "title", 80)?;
            let run = match item.get("run").and_then(Value::as_str) {
                Some(run) if valid_handler(run) => run.to_string(),
                _ => return Err("'run' must name a function of the code's `commands` export".to_string()),
            };
            let keywords = match item.get("keywords") {
                None => vec![],
                Some(Value::Array(words)) if words.iter().all(Value::is_string) => words.iter().filter_map(Value::as_str).map(str::to_string).collect(),
                Some(_) => return Err("'keywords' must be an array of strings".to_string()),
            };
            Ok(Command { id, title, keywords, run })
        })();
        match parsed {
            Ok(c) => out.push(c),
            Err(why) => warnings.push(format!("{file}: {label}: {why}; ignored")),
        }
    }
    out
}

/// One CSP source list: absolute `https://` origins (plain `http://` only
/// for loopback), with no characters that could add directives.
fn domains(item: &Map<String, Value>, key: &str) -> Result<Vec<String>, String> {
    let Some(list) = item.get("csp").and_then(|c| c.get(key)) else { return Ok(vec![]) };
    let Some(list) = list.as_array() else { return Err(format!("csp.{key} must be an array")) };
    let mut out = vec![];
    for v in list {
        let s = v.as_str().ok_or_else(|| format!("csp.{key} must hold strings"))?;
        let loopback = ["http://localhost", "http://127.0.0.1", "http://[::1]"].iter().any(|p| s == *p || s.starts_with(&format!("{p}:")));
        let safe = s.bytes().all(|b| b.is_ascii_graphic() && !b";,'\"<>".contains(&b));
        if !(safe && (s.starts_with("https://") && s.len() > "https://".len() || loopback)) {
            return Err(format!("csp.{key}: '{}' is not an https:// origin", shorten(s, 60)));
        }
        out.push(s.to_string());
    }
    Ok(out)
}

fn themes(value: &Value, root: &Path, file: &str, warnings: &mut Vec<String>) -> Vec<ThemeFile> {
    let base = root.join(NAMESPACE);
    let mut out = vec![];
    for (label, id, item) in items(value, "themes", file, warnings) {
        let parsed = (|| {
            let path = match item.get("path").and_then(Value::as_str) {
                Some(p) if !p.is_empty() && !Path::new(p).is_absolute() && p.ends_with(".json") => p,
                _ => return Err(format!("'path' must be a .json file relative to {NAMESPACE}/")),
            };
            let real = resolve_inside(root, &base.join(path)).map_err(|why| format!("{NAMESPACE}/{path} {why}"))?;
            if !real.starts_with(&base) || !real.is_file() {
                return Err(format!("{NAMESPACE}/{path} must be a file inside {NAMESPACE}/"));
            }
            Ok(ThemeFile { id, path: real })
        })();
        match parsed {
            Ok(t) => out.push(t),
            Err(why) => warnings.push(format!("{file}: {label}: {why}; ignored")),
        }
    }
    out
}

fn panels(value: &Value, root: &Path, file: &str, warnings: &mut Vec<String>) -> Vec<Panel> {
    let mut out = vec![];
    let base = root.join(NAMESPACE);
    for (label, id, item) in items(value, "panels", file, warnings) {
        let parsed = (|| {
            let title = text(item, "title", 40)?;
            let icon = match item.get("icon") {
                None => None,
                Some(Value::String(s)) if valid_id(s) => Some(s.clone()),
                Some(_) => return Err("'icon' must be a Lucide icon name such as \"scroll-text\"".to_string()),
            };
            let entry = match item.get("entry").and_then(Value::as_str) {
                Some(e) if !e.is_empty() && !Path::new(e).is_absolute() && e.ends_with(".html") => e,
                _ => return Err(format!("'entry' must be an .html file relative to {NAMESPACE}/")),
            };
            let real = resolve_inside(root, &base.join(entry)).map_err(|why| format!("{NAMESPACE}/{entry} {why}"))?;
            if !real.starts_with(&base) || !real.is_file() {
                return Err(format!("{NAMESPACE}/{entry} must be a file inside {NAMESPACE}/"));
            }
            let placement = match item.get("placement") {
                None => PanelPlacement::Dock,
                Some(Value::String(s)) if s == "dock" => PanelPlacement::Dock,
                Some(Value::String(s)) if s == "page" => PanelPlacement::Page,
                Some(_) => return Err("'placement' must be \"dock\" or \"page\"".to_string()),
            };
            if let Some(csp) = item.get("csp") {
                if !csp.is_object() {
                    return Err("'csp' must be an object".to_string());
                }
            }
            Ok(Panel { id, title, icon, entry: real, placement, connect_domains: domains(item, "connectDomains")?, resource_domains: domains(item, "resourceDomains")? })
        })();
        match parsed {
            Ok(p) => out.push(p),
            Err(why) => warnings.push(format!("{file}: {label}: {why}; ignored")),
        }
    }
    out
}

fn status_items(value: &Value, file: &str, warnings: &mut Vec<String>) -> Vec<StatusItem> {
    let mut out = vec![];
    for (label, id, item) in items(value, "statusItems", file, warnings) {
        let parsed = (|| {
            let title = text(item, "title", 40)?;
            let icon = match item.get("icon") {
                None => None,
                Some(Value::String(s)) if valid_id(s) => Some(s.clone()),
                Some(_) => return Err("'icon' must be a Lucide icon name".to_string()),
            };
            let command = match item.get("command") {
                None => None,
                Some(Value::String(s)) if valid_id(s) => Some(s.clone()),
                Some(_) => return Err("'command' must be a valid command id".to_string()),
            };
            let panel = match item.get("panel") {
                None => None,
                Some(Value::String(s)) if valid_id(s) => Some(s.clone()),
                Some(_) => return Err("'panel' must be a valid panel id".to_string()),
            };
            Ok(StatusItem { id, title, icon, command, panel })
        })();
        match parsed {
            Ok(s) => out.push(s),
            Err(why) => warnings.push(format!("{file}: {label}: {why}; ignored")),
        }
    }
    out
}

fn settings_page(value: &Value, root: &Path) -> Result<SettingsPage, String> {
    let item = value.as_object().ok_or("must be an object")?;
    let base = root.join(NAMESPACE);
    let entry = match item.get("entry").and_then(Value::as_str) {
        Some(e) if !e.is_empty() && !Path::new(e).is_absolute() && e.ends_with(".html") => e,
        _ => return Err(format!("'entry' must be an .html file relative to {NAMESPACE}/")),
    };
    let real = resolve_inside(root, &base.join(entry)).map_err(|why| format!("{NAMESPACE}/{entry} {why}"))?;
    if !real.starts_with(&base) || !real.is_file() {
        return Err(format!("{NAMESPACE}/{entry} must be a file inside {NAMESPACE}/"));
    }
    if let Some(csp) = item.get("csp") {
        if !csp.is_object() {
            return Err("'csp' must be an object".to_string());
        }
    }
    Ok(SettingsPage { entry: real, connect_domains: domains(item, "connectDomains")?, resource_domains: domains(item, "resourceDomains")? })
}

/// What a settings page may declare: an object schema whose properties are
/// `string` (optionally `"format": "secret"` or an `enum`), `number`,
/// `integer` or `boolean`, each with an optional `title`, `description` and
/// `default`. The app draws it as a native form, so nothing nests.
pub fn check_settings_schema(schema: &Value) -> Result<(), String> {
    let Some(object) = schema.as_object() else { return Err("must be an object".to_string()) };
    if object.get("type").and_then(Value::as_str) != Some("object") {
        return Err("'type' must be \"object\"".to_string());
    }
    let Some(properties) = object.get("properties").and_then(Value::as_object) else { return Err("'properties' must be an object".to_string()) };
    if properties.is_empty() || properties.len() > 50 {
        return Err("must have 1 to 50 properties".to_string());
    }
    for (key, prop) in properties {
        if !valid_handler(key) {
            return Err(format!("property '{}' must be a plain name (letters, digits, '_')", shorten(key, 40)));
        }
        if key == "schema_version" {
            return Err("property 'schema_version' is kept for the settings file's own version".to_string());
        }
        let kind = prop.get("type").and_then(Value::as_str).unwrap_or("");
        if !matches!(kind, "string" | "number" | "integer" | "boolean") {
            return Err(format!("property '{key}': type must be string, number, integer or boolean"));
        }
        if prop.get("format").is_some_and(|f| f != "secret" || kind != "string") {
            return Err(format!("property '{key}': the only format is \"secret\", on a string"));
        }
        if let Some(options) = prop.get("enum") {
            if kind != "string" || !options.as_array().is_some_and(|a| !a.is_empty() && a.iter().all(Value::is_string)) {
                return Err(format!("property '{key}': enum must be a list of strings on a string"));
            }
        }
    }
    Ok(())
}
