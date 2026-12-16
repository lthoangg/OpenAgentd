//! `keybindings.json`: the user's own keyboard shortcuts, shared by every
//! client of this server.
//!
//! `{"schema_version": 1, "bindings": [{"command": "app.newSession", "key": "Mod+Shift+N"}]}`.
//! `command` is a stable command id (`app.<name>` for the app's shortcut
//! table, `plugin.<plugin>.<command>` for a plugin command); `key: null`
//! unbinds it. A user binding replaces the default and any plugin's binding
//! for that command. Every key carries `Mod` (⌘ on macOS, Ctrl elsewhere)
//! or `Ctrl`, so no shortcut takes a key while someone types.

use crate::schema_version::{Format, SchemaVersion};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// `keybindings.json`'s format. Add a migration here when its shape changes.
pub const FORMAT: Format = Format { file: "keybindings.json", current: 1, oldest: 1, migrations: &[] };

/// More than any keymap needs; keeps a hand-edited file from growing without bound.
pub const MAX_BINDINGS: usize = 500;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Keybindings {
    pub schema_version: SchemaVersion<{ FORMAT.current }>,
    pub bindings: Vec<Binding>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Binding {
    pub command: String,
    /// `None` unbinds the command.
    pub key: Option<String>,
}

pub fn path() -> PathBuf {
    crate::settings().config_dir.join("keybindings.json")
}

/// `^(app|plugin)\.[A-Za-z0-9._-]{1,160}$`
pub fn valid_command(command: &str) -> bool {
    let Some(rest) = command.strip_prefix("app.").or_else(|| command.strip_prefix("plugin.")) else { return false };
    !rest.is_empty() && rest.len() <= 160 && rest.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

/// Named keys a chord may end in, besides one printable character.
const NAMED_KEYS: &[&str] = &[
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Enter",
    "Escape",
    "Tab",
    "Backspace",
    "Delete",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "Space",
    "F1",
    "F2",
    "F3",
    "F4",
    "F5",
    "F6",
    "F7",
    "F8",
    "F9",
    "F10",
    "F11",
    "F12",
];

/// The chord's canonical spelling: modifiers in the order `Mod`, `Ctrl`,
/// `Alt`, `Shift`, then the key (a letter upper-cased). It must carry `Mod`
/// or `Ctrl`, so a binding never fires while someone types.
pub fn normalize_key(raw: &str) -> Result<String, String> {
    let parts: Vec<&str> = raw.split('+').map(str::trim).collect();
    let (key, modifiers) = match parts.split_last() {
        // "Mod++" spells the plus key.
        Some((&"", rest)) if rest.last() == Some(&"") => ("+", &rest[..rest.len() - 1]),
        Some((key, rest)) => (*key, rest),
        None => return Err("empty key".into()),
    };
    let (mut cmd, mut ctrl, mut alt, mut shift) = (false, false, false, false);
    for m in modifiers {
        match m.to_ascii_lowercase().as_str() {
            "mod" | "cmd" | "cmdorctrl" => cmd = true,
            "ctrl" | "control" => ctrl = true,
            "alt" | "option" => alt = true,
            "shift" => shift = true,
            other => return Err(format!("unknown modifier '{other}' in '{raw}'")),
        }
    }
    if !cmd && !ctrl {
        return Err(format!("'{raw}' needs Mod (⌘ or Ctrl) or Ctrl, so it never fires while you type"));
    }
    if cmd && ctrl {
        return Err(format!("'{raw}' has both Mod and Ctrl; use one (off macOS they are the same key)"));
    }
    let key = if key.chars().count() == 1 {
        key.to_uppercase()
    } else if let Some(named) = NAMED_KEYS.iter().find(|n| n.eq_ignore_ascii_case(key)) {
        (*named).to_string()
    } else {
        return Err(format!("unknown key '{key}' in '{raw}'"));
    };
    let mut out = Vec::new();
    for (on, name) in [(cmd, "Mod"), (ctrl, "Ctrl"), (alt, "Alt"), (shift, "Shift")] {
        if on {
            out.push(name);
        }
    }
    let normalized = format!("{}+{key}", out.join("+"));
    if is_reserved(&normalized) {
        return Err(format!("'{raw}' is kept for copy, paste, undo and quit; pick another key"));
    }
    Ok(normalized)
}

/// Editing and window keys no binding may take (copy, cut, paste, select
/// all, undo, redo, quit), with Mod or with Ctrl, as [`normalize_key`]
/// spells them.
pub const RESERVED_KEYS: &[&str] = &["C", "X", "V", "A", "Z", "Shift+Z", "Y", "Q"];

/// Whether a key spelled like [`normalize_key`]'s output is reserved.
pub fn is_reserved(normalized: &str) -> bool {
    let rest = normalized.strip_prefix("Mod+").or_else(|| normalized.strip_prefix("Ctrl+"));
    rest.is_some_and(|rest| RESERVED_KEYS.contains(&rest))
}

impl Keybindings {
    /// Checks every binding and keeps the last one per command.
    pub fn validated(self) -> Result<Self, String> {
        if self.bindings.len() > MAX_BINDINGS {
            return Err(format!("keybindings.json has {} bindings; at most {MAX_BINDINGS}", self.bindings.len()));
        }
        let mut out: Vec<Binding> = Vec::new();
        for b in self.bindings {
            if !valid_command(&b.command) {
                return Err(format!("'{}' is not a command id (app.<name> or plugin.<plugin>.<command>)", b.command.chars().take(80).collect::<String>()));
            }
            let key = b.key.as_deref().map(normalize_key).transpose()?;
            out.retain(|o| o.command != b.command);
            out.push(Binding { command: b.command, key });
        }
        Ok(Self { schema_version: SchemaVersion::default(), bindings: out })
    }
}

/// The file at `path`, or no bindings when it is missing.
pub fn load_from(path: &Path) -> Result<Keybindings> {
    if !path.exists() {
        return Ok(Keybindings::default());
    }
    let mut raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    FORMAT.upgrade_value(&mut raw).map_err(anyhow::Error::msg)?;
    let parsed: Keybindings = serde_json::from_value(raw)?;
    parsed.validated().map_err(anyhow::Error::msg)
}

/// Writes `bindings` (checked) to `path`; a file from a newer OpenAgentd is not overwritten.
pub fn save_to(path: &Path, bindings: Keybindings) -> Result<Keybindings> {
    let checked = bindings.validated().map_err(anyhow::Error::msg)?;
    if path.exists() {
        let mut raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path)?).unwrap_or_default();
        if raw.is_object() {
            FORMAT.upgrade_value(&mut raw).map_err(anyhow::Error::msg)?;
        }
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut text = serde_json::to_string_pretty(&checked)?;
    text.push('\n');
    crate::secret_files::write_atomic(path, &text)?;
    Ok(checked)
}

pub fn load() -> Result<Keybindings> {
    load_from(&path())
}

pub fn save(bindings: Keybindings) -> Result<Keybindings> {
    save_to(&path(), bindings)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn b(command: &str, key: Option<&str>) -> Binding {
        Binding { command: command.into(), key: key.map(Into::into) }
    }

    #[test]
    fn keys_are_normalized_and_must_carry_mod_or_ctrl() {
        assert_eq!(normalize_key("shift+mod+e").unwrap(), "Mod+Shift+E");
        assert_eq!(normalize_key("Ctrl+Alt+arrowup").unwrap(), "Ctrl+Alt+ArrowUp");
        assert_eq!(normalize_key("Mod+,").unwrap(), "Mod+,");
        assert_eq!(normalize_key("Mod++").unwrap(), "Mod++");
        assert!(normalize_key("Alt+Shift+G").unwrap_err().contains("never fires while you type"));
        assert!(normalize_key("G").is_err());
        assert!(normalize_key("Mod+Ctrl+G").unwrap_err().contains("both Mod and Ctrl"));
        assert!(normalize_key("Mod+Hyper+G").unwrap_err().contains("unknown modifier"));
        assert!(normalize_key("Mod+Banana").unwrap_err().contains("unknown key"));
        for reserved in ["Mod+C", "ctrl+v", "Mod+Shift+z", "Mod+Q", "Ctrl+A"] {
            assert!(normalize_key(reserved).unwrap_err().contains("kept for copy, paste, undo and quit"), "{reserved}");
        }
        assert_eq!(normalize_key("Mod+Alt+C").unwrap(), "Mod+Alt+C", "only the plain editing keys are kept");
    }

    #[test]
    fn commands_are_app_or_plugin_ids() {
        assert!(valid_command("app.newSession"));
        assert!(valid_command("plugin.harbor-themes.next"));
        assert!(!valid_command("newSession"));
        assert!(!valid_command("app."));
        assert!(!valid_command("app.new session"));
    }

    #[test]
    fn the_last_binding_of_a_command_wins_and_null_unbinds() {
        let k =
            Keybindings { bindings: vec![b("app.newTab", Some("mod+u")), b("app.newTab", None), b("app.sidebar", Some("Mod+Shift+B"))], ..Default::default() }.validated().unwrap();
        assert_eq!(k.bindings, vec![b("app.newTab", None), b("app.sidebar", Some("Mod+Shift+B"))]);
    }

    #[test]
    fn the_file_round_trips_versioned_and_a_newer_file_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("keybindings.json");
        assert_eq!(load_from(&p).unwrap(), Keybindings::default());
        save_to(&p, Keybindings { bindings: vec![b("app.newSession", Some("mod+shift+n"))], ..Default::default() }).unwrap();
        let text = std::fs::read_to_string(&p).unwrap();
        assert!(text.contains("\"schema_version\": 1") && text.contains("Mod+Shift+N"), "{text}");
        assert_eq!(load_from(&p).unwrap().bindings, vec![b("app.newSession", Some("Mod+Shift+N"))]);
        std::fs::write(&p, r#"{"schema_version": 3, "bindings": []}"#).unwrap();
        assert!(load_from(&p).unwrap_err().to_string().contains("Update OpenAgentd"));
        assert!(save_to(&p, Keybindings::default()).is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), r#"{"schema_version": 3, "bindings": []}"#);
    }
}
