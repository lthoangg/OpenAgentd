//! Theme files: a light and a dark set of the app's public colour tokens,
//! and optional effects. The user's Light / Dark / System setting picks the
//! set; a theme never forces one.
//!
//! ```json
//! {"schema_version": 1, "name": "Harbor",
//!  "light": {"--bg-page": "#F6F8FB"}, "dark": {"--bg-page": "#0D1522"},
//!  "effects": {"wash": {"stops": [[66,133,244], [52,168,83]], "strength": 0.4, "drift": true}}}
//! ```
//!
//! `drift` (optional, only `true` counts) moves the wash slowly; an app older
//! than the field drops it and draws the wash still.
//!
//! Only the tokens in [`TOKENS`] are public: internal CSS can change any
//! time. An unknown token or a value that is not a hex/rgb()/rgba() colour
//! is left out with a warning; a missing token keeps the app's own colour.
//! Themes come from `config_dir/themes/*.json` and from plugins
//! (`contributes.themes`).

use crate::schema_version::Format;
use serde_json::{json, Map, Value};
use std::path::Path;

/// The theme file format. Add a migration here when its shape changes.
pub const FORMAT: Format = Format { file: "theme file", current: 1, oldest: 1, migrations: &[] };

/// Largest theme file read, in bytes.
pub const MAX_BYTES: u64 = 64 * 1024;
/// Most theme files read from `config_dir/themes`.
pub const MAX_USER_THEMES: usize = 50;

/// The colour tokens a theme may set (DESIGN.md's palette, light and dark).
/// The app no longer draws in `--color-text-2`, `--color-text-subtle`,
/// `--bg-input`, `--bg-send`, `--bg-tooltip`, `--color-surface`,
/// `--color-surface-2`, `--color-tooltip-text` and `--color-tooltip-border`;
/// they stay here so theme files written for older builds load without a
/// warning.
pub const TOKENS: &[&str] = &[
    "--bg-stage",
    "--bg-page",
    "--bg-sidebar",
    "--bg-card",
    "--bg-input",
    "--bg-key",
    "--bg-send",
    "--bg-tooltip",
    "--color-surface",
    "--color-surface-2",
    "--color-border-subtle",
    "--color-border",
    "--color-border-strong",
    "--color-text",
    "--color-text-2",
    "--color-text-muted",
    "--color-text-subtle",
    "--color-text-on-accent",
    "--color-accent",
    "--color-fill-selected",
    "--color-text-on-selected",
    "--color-thumb",
    "--color-thumb-edge",
    "--color-fill-highlight",
    "--color-text-on-highlight",
    "--color-tooltip-text",
    "--color-tooltip-border",
    "--color-error",
    "--accent-blue",
    "--accent-green",
    "--accent-orange",
    "--accent-pink",
    "--accent-purple",
    "--accent-red",
    "--color-syn-comment",
    "--color-syn-keyword",
    "--color-syn-function",
    "--color-syn-string",
    "--color-syn-number",
    "--color-syn-type",
    "--color-syn-operator",
    "--focus-outline",
];

/// `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(r, g, b)` or `rgba(r, g, b, a)`.
pub fn is_color(value: &str) -> bool {
    let v = value.trim();
    if let Some(hex) = v.strip_prefix('#') {
        return matches!(hex.len(), 3 | 6 | 8) && hex.chars().all(|c| c.is_ascii_hexdigit());
    }
    let (inner, parts) = if let Some(inner) = v.strip_prefix("rgba(").and_then(|s| s.strip_suffix(')')) {
        (inner, 4)
    } else if let Some(inner) = v.strip_prefix("rgb(").and_then(|s| s.strip_suffix(')')) {
        (inner, 3)
    } else {
        return false;
    };
    let items: Vec<&str> = inner.split(',').map(str::trim).collect();
    items.len() == parts
        && items[..3].iter().all(|n| n.parse::<u16>().is_ok_and(|n| n <= 255))
        && items.get(3).is_none_or(|a| a.parse::<f64>().is_ok_and(|a| (0.0..=1.0).contains(&a)))
}

fn tokens(set: Option<&Value>, which: &str, warnings: &mut Vec<String>) -> Map<String, Value> {
    let mut out = Map::new();
    let Some(set) = set else { return out };
    let Some(map) = set.as_object() else {
        warnings.push(format!("'{which}' is not an object; ignored"));
        return out;
    };
    for (key, value) in map {
        match value.as_str() {
            Some(v) if TOKENS.contains(&key.as_str()) && is_color(v) => {
                out.insert(key.clone(), json!(v.trim()));
            }
            _ if !TOKENS.contains(&key.as_str()) => warnings.push(format!("{which}: '{}' is not a theme token; ignored", key.chars().take(40).collect::<String>())),
            _ => warnings.push(format!("{which}: {key} is not a hex or rgb() colour; ignored")),
        }
    }
    out
}

fn wash(effects: Option<&Value>, warnings: &mut Vec<String>) -> Option<Value> {
    let w = effects?.get("wash")?;
    let stops: Option<Vec<[u8; 3]>> = w.get("stops").and_then(Value::as_array).map(|list| {
        list.iter()
            .filter_map(|s| {
                let a = s.as_array()?;
                (a.len() == 3).then(|| [0, 1, 2].map(|i| a[i].as_u64().map_or(0, |n| n.min(255) as u8)))
            })
            .collect()
    });
    match stops {
        Some(stops) if (2..=4).contains(&stops.len()) => {
            let strength = w.get("strength").and_then(Value::as_f64).unwrap_or(0.4).clamp(0.05, 1.0);
            let mut out = json!({"stops": stops, "strength": strength});
            match w.get("drift") {
                Some(Value::Bool(true)) => out["drift"] = json!(true),
                None | Some(Value::Bool(false)) => {}
                Some(_) => warnings.push("effects.wash.drift must be true or false; ignored".into()),
            }
            Some(out)
        }
        _ => {
            warnings.push("effects.wash needs 2 to 4 stops of [r, g, b]; ignored".into());
            None
        }
    }
}

/// A theme file's text checked: `{name, light, dark, wash?}` and the warnings
/// for what was left out. `Err` when it is not a theme at all.
pub fn parse(text: &str) -> Result<(Value, Vec<String>), String> {
    let mut raw: Value = serde_json::from_str(text).map_err(|e| format!("not JSON: {e}"))?;
    FORMAT.upgrade_value(&mut raw)?;
    let mut warnings = Vec::new();
    let name = raw.get("name").and_then(Value::as_str).map(str::trim).filter(|n| !n.is_empty() && n.chars().count() <= 60).ok_or("needs a 'name' of 1 to 60 characters")?;
    let light = tokens(raw.get("light"), "light", &mut warnings);
    let dark = tokens(raw.get("dark"), "dark", &mut warnings);
    if light.is_empty() && dark.is_empty() {
        return Err("sets no token in 'light' or 'dark'".into());
    }
    let mut out = json!({"name": name, "light": light, "dark": dark});
    if let Some(w) = wash(raw.get("effects"), &mut warnings) {
        out["wash"] = w;
    }
    Ok((out, warnings))
}

/// Reads a theme file, refusing one over [`MAX_BYTES`].
pub fn read(path: &Path) -> Result<(Value, Vec<String>), String> {
    let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    if size > MAX_BYTES {
        return Err(format!("is {size} bytes; a theme file is at most {MAX_BYTES}"));
    }
    parse(&std::fs::read_to_string(path).map_err(|e| e.to_string())?)
}

/// The user's own themes, `config_dir/themes/<id>.json`, sorted by file name:
/// `{id: "user.<id>", source: "You", …}`, or `{id, error}` for a file that is not a theme.
pub fn user_themes(dir: &Path) -> Vec<Value> {
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    let mut files: Vec<_> = entries.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|x| x == "json") && p.is_file()).collect();
    files.sort();
    files
        .into_iter()
        .take(MAX_USER_THEMES)
        .filter_map(|p| {
            let stem = p.file_stem()?.to_str()?.to_string();
            let id = format!("user.{stem}");
            Some(match read(&p) {
                Ok((mut theme, warnings)) => {
                    theme["id"] = json!(id);
                    theme["source"] = json!("You");
                    theme["warnings"] = json!(warnings);
                    theme
                }
                Err(error) => json!({"id": id, "source": "You", "error": error}),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_are_hex_or_rgb_only() {
        for ok in ["#fff", "#0D1522", "#0d1522cc", "rgb(1, 2, 3)", "rgba(255,255,255,0.5)"] {
            assert!(is_color(ok), "{ok}");
        }
        for bad in ["red", "url(x)", "#ffff", "rgb(300,0,0)", "rgba(0,0,0)", "#fff; background: red", "rgba(0,0,0,2)"] {
            assert!(!is_color(bad), "{bad}");
        }
    }

    #[test]
    fn a_theme_keeps_public_tokens_and_warns_about_the_rest() {
        let (t, warnings) = parse(r##"{"name": "Harbor", "light": {"--bg-page": "#F6F8FB", "--secret": "#000", "--color-text": "url(x)"}, "dark": {"--bg-page": "#0D1522"}, "effects": {"wash": {"stops": [[66,133,244],[52,168,83]], "strength": 9}}}"##).unwrap();
        assert_eq!(t["light"], json!({"--bg-page": "#F6F8FB"}));
        assert_eq!(t["dark"], json!({"--bg-page": "#0D1522"}));
        assert_eq!(t["wash"]["strength"], json!(1.0));
        assert_eq!(warnings.len(), 2, "{warnings:?}");
    }

    #[test]
    fn a_wash_drifts_only_when_the_file_says_true() {
        let theme =
            |drift: &str| parse(&format!(r##"{{"name": "H", "dark": {{"--bg-page": "#0D1522"}}, "effects": {{"wash": {{"stops": [[1,2,3],[4,5,6]]{drift}}}}}}}"##)).unwrap();
        let (t, warnings) = theme(r#", "drift": true"#);
        assert_eq!(t["wash"]["drift"], json!(true));
        assert!(warnings.is_empty(), "{warnings:?}");
        for still in ["", r#", "drift": false"#] {
            let (t, warnings) = theme(still);
            assert!(t["wash"].get("drift").is_none(), "{still}");
            assert!(warnings.is_empty(), "{warnings:?}");
        }
        let (t, warnings) = theme(r#", "drift": "yes""#);
        assert!(t["wash"].get("drift").is_none());
        assert_eq!(t["wash"]["stops"], json!([[1, 2, 3], [4, 5, 6]]), "the rest of the wash is kept");
        assert!(warnings[0].contains("effects.wash.drift"), "{warnings:?}");
    }

    #[test]
    fn not_a_theme_or_a_newer_one_is_refused() {
        assert!(parse(r##"{"light": {"--bg-page": "#fff"}}"##).unwrap_err().contains("name"));
        assert!(parse(r##"{"name": "x", "light": {}}"##).unwrap_err().contains("no token"));
        assert!(parse(r##"{"schema_version": 9, "name": "x", "light": {"--bg-page": "#fff"}}"##).unwrap_err().contains("Update OpenAgentd"));
    }

    #[test]
    fn user_themes_are_read_from_the_folder_with_errors_kept() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("moss.json"), r##"{"name": "Moss", "dark": {"--bg-page": "#10140f"}}"##).unwrap();
        std::fs::write(dir.path().join("broken.json"), "{").unwrap();
        std::fs::write(dir.path().join("notes.txt"), "x").unwrap();
        let themes = user_themes(dir.path());
        assert_eq!(themes.len(), 2);
        assert_eq!(themes[0]["id"], "user.broken");
        assert!(themes[0]["error"].is_string());
        assert_eq!(themes[1]["name"], "Moss");
        assert_eq!(themes[1]["source"], "You");
    }
}
