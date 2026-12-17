//! The marketplace's `plugins` list: plugins a user adds from Settings →
//! Plugins, each pinned to a commit and a fingerprint of its files.
//!
//! An entry is data only. **Add** shows the user what it adds and asks for,
//! and Install plugin has the server run `agentd plugin add <id> --rev
//! <commit>` (`crate::plugin_updates::install_now`), which fetches exactly
//! that commit and refuses other files; or the user hands
//! [`PluginEntry::install_command`] to an agent in a new chat. Once
//! installed, a newer pin of the same entry installs by itself when it asks
//! for nothing new, and waits for the user's OK otherwise
//! (`crate::plugin_updates`).

use super::{app_at_least, https_url, short_str, valid_id, Source};
use serde_json::{json, Value};

const KIND: &str = "plugins";

#[derive(Clone, Debug, PartialEq)]
pub struct PluginEntry {
    /// The plugin manifest's `name`.
    pub id: String,
    pub name: String,
    pub description: String,
    pub category: String,
    pub author: Option<String>,
    pub homepage: Option<String>,
    /// The git URL the plugin is fetched from.
    pub source: String,
    /// The folder in `source` that holds the plugin, when not its root.
    pub path: Option<String>,
    /// The full commit id, lowercase.
    pub rev: String,
    /// The `agentd-plugin-tree-v1` fingerprint of the plugin's files, lowercase.
    pub sha256: String,
    pub installs: Option<u64>,
    /// What it adds, counted by the marketplace build from its files
    /// ([`adds`]): only known counts and permission names are kept.
    pub adds: Option<Value>,
}

impl PluginEntry {
    /// The command that installs exactly this entry. Every part is checked to
    /// hold only characters a shell takes literally, so it needs no quoting.
    pub fn install_command(&self) -> String {
        let path = self.path.as_ref().map(|p| format!(" --path {p}")).unwrap_or_default();
        format!("agentd plugin add {}{path} --rev {} --sha256 {}", self.source, self.rev, self.sha256)
    }

    pub fn to_json(&self) -> Value {
        json!({"id": self.id, "name": self.name, "description": self.description, "category": self.category,
            "author": self.author, "homepage": self.homepage, "source": self.source, "path": self.path,
            "rev": self.rev, "sha256": self.sha256, "installs": self.installs, "adds": self.adds, "install_command": self.install_command()})
    }
}

fn hex(v: Option<&Value>, lens: &[usize]) -> Option<String> {
    let s = v?.as_str()?;
    (lens.contains(&s.len()) && s.bytes().all(|c| c.is_ascii_hexdigit())).then(|| s.to_ascii_lowercase())
}

/// Characters a shell takes literally, and all a source or path needs.
fn literal(s: &str) -> bool {
    !s.is_empty() && s.bytes().all(|c| c.is_ascii_alphanumeric() || b"._~:/@%+-".contains(&c))
}

/// A git URL to fetch from: `https` (debug builds also take `file://`, for
/// a local test repository), shell-literal, no user information.
fn source_url(v: Option<&Value>) -> Option<String> {
    let local_test = || cfg!(debug_assertions) && v.and_then(Value::as_str).is_some_and(|s| s.starts_with("file:///"));
    let url = https_url(v).filter(|u| u.starts_with("https://")).or_else(|| local_test().then(|| v?.as_str().map(str::to_string)).flatten())?;
    literal(&url).then_some(url)
}

/// A folder inside the source: relative names joined by `/`, none of them
/// `.` or `..`.
fn sub_path(v: Option<&Value>) -> Option<Option<String>> {
    let Some(v) = v.filter(|v| !v.is_null()) else { return Some(None) };
    let p = short_str(Some(v), 200)?;
    let ok = literal(&p) && !p.starts_with('/') && p.split('/').all(|part| !part.is_empty() && part != "." && part != "..");
    ok.then_some(Some(p))
}

const ADDS_COUNTS: [&str; 8] = ["commands", "panels", "statusItems", "keybindings", "themes", "tools", "skills", "mcpServers"];

/// The `adds` summary with only the keys the app shows: counts up to 1000,
/// `settings`, and up to 12 short permission names.
fn adds(v: Option<&Value>) -> Option<Value> {
    let o = v?.as_object()?;
    let mut out = serde_json::Map::new();
    for k in ADDS_COUNTS {
        if let Some(n) = o.get(k).and_then(Value::as_u64).filter(|n| *n <= 1000) {
            out.insert(k.to_string(), json!(n));
        }
    }
    if let Some(b) = o.get("settings").and_then(Value::as_bool) {
        out.insert("settings".into(), json!(b));
    }
    let names: Vec<&str> =
        o.get("permissions").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).filter(|s| valid_id(s)).take(12).collect()).unwrap_or_default();
    out.insert("permissions".into(), json!(names));
    Some(Value::Object(out))
}

/// One plugin entry, or `None` when this build should not show it: a newer
/// `min_app`, or anything malformed.
fn parse_entry(v: &Value, app: &str) -> Option<PluginEntry> {
    if let Some(min) = v.get("min_app") {
        if !app_at_least(min.as_str()?, app) {
            return None;
        }
    }
    let id = v.get("id")?.as_str()?.to_string();
    if !valid_id(&id) {
        return None;
    }
    Some(PluginEntry {
        id,
        name: short_str(v.get("name"), 60)?,
        description: short_str(v.get("description"), 300)?,
        category: short_str(v.get("category"), 30).unwrap_or_else(|| "other".into()),
        author: short_str(v.get("author"), 60),
        homepage: https_url(v.get("homepage")),
        source: source_url(v.get("source"))?,
        path: sub_path(v.get("path"))?,
        rev: hex(v.get("rev"), &[40, 64])?,
        sha256: hex(v.get("sha256"), &[64])?,
        installs: v.get("installs").and_then(Value::as_u64),
        adds: adds(v.get("adds")),
    })
}

/// The entries of a plugins list this build can show.
pub fn parse(text: &str, app: &str) -> Result<Vec<PluginEntry>, String> {
    let doc: Value = serde_json::from_str(text).map_err(|e| format!("not JSON: {e}"))?;
    let mut out: Vec<PluginEntry> = vec![];
    for e in super::items(&doc, KIND)?.iter().filter_map(|v| parse_entry(v, app)) {
        if !out.iter().any(|o| o.id == e.id) {
            out.push(e);
        }
    }
    Ok(out)
}

fn read(body: &str) -> Option<Vec<PluginEntry>> {
    parse(body, env!("CARGO_PKG_VERSION")).map_err(|e| tracing::warn!("marketplace_plugins_unreadable error={}", e)).ok()
}

/// The plugins list (fetched at most every 15 minutes, or now with
/// `refresh`), else its last good copy, else none.
pub async fn load(refresh: bool) -> (Vec<PluginEntry>, Source) {
    super::load(KIND, refresh, read).await.unwrap_or((vec![], "none"))
}

/// What the marketplace holds under a plugin's name, for
/// `agentd plugin add <name>`.
#[derive(Debug)]
pub enum Lookup {
    /// The marketplace is turned off (or its address is refused).
    Off,
    /// No list: the fetch failed and there is no saved copy.
    Unreachable,
    /// The list has no entry with that id; `near` is one whose id holds the
    /// name, or whose display name is the name.
    Missing {
        near: Option<String>,
    },
    Found(Box<PluginEntry>),
}

/// The entry with id `id`, from the cached list or one fetch of it.
pub async fn lookup(id: &str) -> Lookup {
    if super::base().is_none() {
        return Lookup::Off;
    }
    let (entries, source) = load(false).await;
    if source == "none" {
        return Lookup::Unreachable;
    }
    if let Some(e) = entries.iter().find(|e| e.id == id) {
        return Lookup::Found(Box::new(e.clone()));
    }
    let near = entries.iter().find(|e| e.id.contains(id) || e.name.eq_ignore_ascii_case(id)).map(|e| e.id.clone());
    Lookup::Missing { near }
}

#[cfg(test)]
mod tests {
    use super::*;

    const REV: &str = "8ed688b10c0ed65d3d6126ceeafd77a5fb65b1a7";
    const SHA: &str = "a3f1c2d4e5b6978877665544332211ffeeddccbbaa99887766554433221100ff";

    fn entry(over: Value) -> Value {
        let mut e = json!({"id": "release-notes", "name": "Release notes", "description": "Drafts release notes.",
            "source": "https://github.com/openagentd/plugins.git", "path": "release-notes", "rev": REV, "sha256": SHA});
        for (k, v) in over.as_object().unwrap() {
            e[k] = v.clone();
        }
        e
    }

    fn ids(entries: Vec<Value>) -> Vec<String> {
        parse(&json!({"version": 1, "plugins": entries}).to_string(), "3.68.0").unwrap().into_iter().map(|e| e.id).collect()
    }

    #[test]
    fn a_good_entry_carries_its_pinned_install_command() {
        let e = parse(&json!({"version": 1, "plugins": [entry(json!({"author": "OpenAgentd", "installs": 1234, "rev": REV.to_uppercase()}))]}).to_string(), "3.68.0")
            .unwrap()
            .remove(0);
        assert_eq!(e.rev, REV, "pins are lowercased");
        assert_eq!(e.install_command(), format!("agentd plugin add https://github.com/openagentd/plugins.git --path release-notes --rev {REV} --sha256 {SHA}"));
        let j = e.to_json();
        assert_eq!((j["author"].as_str(), j["installs"].as_u64(), j["category"].as_str()), (Some("OpenAgentd"), Some(1234), Some("other")));
        let root = parse(&json!({"version": 1, "plugins": [entry(json!({"path": null}))]}).to_string(), "3.68.0").unwrap().remove(0);
        assert_eq!(root.install_command(), format!("agentd plugin add https://github.com/openagentd/plugins.git --rev {REV} --sha256 {SHA}"));
    }

    #[test]
    fn entries_this_build_cannot_show_or_install_safely_are_dropped() {
        let bad = |over: Value| ids(vec![entry(over)]);
        for over in [
            json!({"id": "Bad Id"}),
            json!({"name": ""}),
            json!({"description": null}),
            json!({"source": "http://github.com/a/b.git"}),
            json!({"source": "ssh://git@github.com/a/b.git"}),
            json!({"source": "https://user:[REDACTED]@github.com/a/b.git"}),
            json!({"source": "https://github.com/a/b.git;touch x"}),
            json!({"source": "https://github.com/a/$(id).git"}),
            json!({"path": "../up"}),
            json!({"path": "/abs"}),
            json!({"path": "a//b"}),
            json!({"path": "a b"}),
            json!({"path": "a\\b"}),
            json!({"rev": "8ed688b"}),
            json!({"rev": "main"}),
            json!({"sha256": "00"}),
            json!({"sha256": null}),
            json!({"min_app": "99.0.0"}),
        ] {
            assert!(bad(over.clone()).is_empty(), "{over} should be dropped");
        }
        let older = entry(json!({"id": "older", "min_app": "1.0.0"}));
        let dup = entry(json!({"name": "Duplicate"}));
        assert_eq!(ids(vec![entry(json!({})), dup, older]), ["release-notes", "older"], "the first of a repeated id wins");
        assert!(parse(r#"{"version": 1, "connectors": []}"#, "3.68.0").is_err());
    }

    #[test]
    fn what_a_plugin_adds_keeps_only_known_counts_and_permission_names() {
        let adds = json!({"commands": 3, "tools": 2, "themes": 5000, "panels": "1", "settings": true, "secret": "x",
            "permissions": ["net", "workspace", "Bad Name", 7]});
        let e = parse(&json!({"version": 1, "plugins": [entry(json!({"adds": adds}))]}).to_string(), "3.68.0").unwrap().remove(0);
        assert_eq!(e.to_json()["adds"], json!({"commands": 3, "tools": 2, "settings": true, "permissions": ["net", "workspace"]}));
        let none = parse(&json!({"version": 1, "plugins": [entry(json!({}))]}).to_string(), "3.68.0").unwrap().remove(0);
        assert_eq!(none.to_json()["adds"], Value::Null, "an older list has none");
    }
}
