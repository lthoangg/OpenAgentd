//! `permissions` in `settings.yaml`: the rules that allow, ask about or
//! deny a tool call before it runs (Settings → Permissions).
//!
//! Each preset owns its own rule list and one preset is in use, so
//! switching never loses a list: Developer starts empty (every call runs,
//! as before rules existed), Ask first starts with [`ask_first_defaults`]
//! and Restricted with [`restricted_defaults`]. Nothing is written until
//! it differs from the default, so a file without `permissions:` reads as
//! Developer with no rules.
//!
//! Rules are stored as written ([`RawRule`]) and parsed when read
//! ([`Rule::parse`]): a hand-edited rule that does not parse is skipped
//! with a problem the Settings page shows, and never fails the file or
//! reads as "allow".
//!
//! Command rules match the command's text. They help the user notice and
//! approve commands; they are not a sandbox, because a command can be
//! written in ways a rule does not match.

use super::load_runtime_settings_from;
use crate::settings::settings;
use anyhow::Result;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

/// The tool whose calls `command` rules match.
pub const SHELL_TOOL: &str = "shell";
/// The tool whose calls `server` / `name` rules match (its `call` action).
pub const MCP_TOOL: &str = "mcp";
/// The tool whose file deletions and moves `deletes` rules match.
pub const PATCH_TOOL: &str = "patch";
/// The tool that searches (`query`) and fetches (`url`). Rules saved before
/// it merged name `web_search` or `web_fetch`; each still applies to its half
/// (`appv3_agent::permissions`).
pub const WEB_TOOL: &str = "web";

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Preset {
    /// No rules to start with: every call runs.
    #[default]
    Developer,
    /// Restricted's rules, but the shell asks instead of being off.
    AskFirst,
    /// Shell off; deleting files and sending anything off the computer asks.
    Restricted,
}

impl Preset {
    pub fn as_str(self) -> &'static str {
        match self {
            Preset::Developer => "developer",
            Preset::AskFirst => "ask_first",
            Preset::Restricted => "restricted",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "developer" => Some(Preset::Developer),
            "ask_first" => Some(Preset::AskFirst),
            "restricted" => Some(Preset::Restricted),
            _ => None,
        }
    }

    /// The rules the preset starts with.
    pub fn defaults(self) -> Vec<Rule> {
        match self {
            Preset::Developer => vec![],
            Preset::AskFirst => ask_first_defaults(),
            Preset::Restricted => restricted_defaults(),
        }
    }
}

/// What a rule does to the calls it matches; ordered from least to most
/// strict, so `max` is the strictest.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Action {
    Allow,
    Ask,
    Deny,
}

impl Action {
    pub fn as_str(self) -> &'static str {
        match self {
            Action::Allow => "allow",
            Action::Ask => "ask",
            Action::Deny => "deny",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "allow" => Some(Action::Allow),
            "ask" => Some(Action::Ask),
            "deny" => Some(Action::Deny),
            _ => None,
        }
    }
}

/// What a rule matches. `*` in a pattern matches any text.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Subject {
    /// Every call of the tool.
    Tool(String),
    /// `mcp` calls (`action: "call"`) to a server, or to one of its tools.
    Mcp { server: String, name: Option<String> },
    /// `shell` commands whose text matches.
    Command(String),
    /// `patch` calls that delete or move a file.
    FileDelete,
}

impl std::fmt::Display for Subject {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Subject::Tool(t) => write!(f, "{t}"),
            Subject::Mcp { server, name: Some(n) } => write!(f, "{MCP_TOOL}: {server}/{n}"),
            Subject::Mcp { server, name: None } => write!(f, "{MCP_TOOL}: {server}/*"),
            Subject::Command(c) => write!(f, "{SHELL_TOOL}: {c}"),
            Subject::FileDelete => write!(f, "{PATCH_TOOL}: deletes"),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Rule {
    pub subject: Subject,
    pub action: Action,
}

impl std::fmt::Display for Rule {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.subject, self.action.as_str())
    }
}

/// A rule as `settings.yaml` holds it. Every field reads leniently (a
/// value of the wrong type reads as missing), so one bad rule never fails
/// the file; [`Rule::parse`] says what is wrong with it.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct RawRule {
    #[serde(deserialize_with = "lax_string")]
    pub tool: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "lax_string")]
    pub server: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "lax_string")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "lax_string")]
    pub command: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "lax_bool")]
    pub deletes: Option<bool>,
    #[serde(deserialize_with = "lax_string")]
    pub action: Option<String>,
}

fn lax_string<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<String>, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::String(s) => Some(s),
        _ => None,
    })
}

fn lax_bool<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<bool>, D::Error> {
    Ok(Value::deserialize(d)?.as_bool())
}

fn lax_rules<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<Vec<RawRule>, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::Array(items) => items.into_iter().map(|v| serde_json::from_value(v).unwrap_or_default()).collect(),
        _ => vec![],
    })
}

fn lax_opt_rules<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<Option<Vec<RawRule>>, D::Error> {
    Ok(match Value::deserialize(d)? {
        Value::Array(items) => Some(items.into_iter().map(|v| serde_json::from_value(v).unwrap_or_default()).collect()),
        _ => None,
    })
}

/// A value that is no preset reads as Restricted: a mistyped setting never
/// lifts a rule.
fn lax_preset<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<Preset, D::Error> {
    let v = Value::deserialize(d)?;
    Ok(v.as_str().and_then(Preset::parse).unwrap_or_else(|| {
        tracing::warn!("permissions_preset_unknown value={} reading=restricted", v);
        Preset::Restricted
    }))
}

/// A value that is not a bool reads as `true`: a mistyped setting never
/// widens what the file tools reach.
fn lax_workspace_only<'de, D: Deserializer<'de>>(d: D) -> std::result::Result<bool, D::Error> {
    let v = Value::deserialize(d)?;
    Ok(v.as_bool().unwrap_or_else(|| {
        tracing::warn!("permissions_workspace_only_not_a_bool value={} reading=true", v);
        true
    }))
}

fn non_empty(s: &Option<String>) -> Option<&str> {
    s.as_deref().map(str::trim).filter(|s| !s.is_empty())
}

impl Rule {
    /// The rule `raw` states, or why it is not one.
    pub fn parse(raw: &RawRule) -> std::result::Result<Rule, String> {
        let tool = non_empty(&raw.tool).ok_or("the rule names no tool")?;
        let action = match non_empty(&raw.action) {
            Some(a) => Action::parse(a).ok_or_else(|| format!("'{a}' is not allow, ask or deny"))?,
            None => return Err("the rule has no action (allow, ask or deny)".into()),
        };
        let (server, name, command) = (non_empty(&raw.server), non_empty(&raw.name), non_empty(&raw.command));
        let deletes = raw.deletes.unwrap_or(false);
        let only = |what: &str, owner: &str| Err(format!("'{what}' applies only to {owner} rules"));
        let subject = match tool {
            MCP_TOOL if command.is_some() => return only("command", SHELL_TOOL),
            MCP_TOOL if deletes => return only("deletes", PATCH_TOOL),
            MCP_TOOL => match (server, name) {
                (Some(s), n) => Subject::Mcp { server: s.to_string(), name: n.map(str::to_string) },
                (None, Some(_)) => return Err("an mcp rule with a tool name needs a server".into()),
                (None, None) => Subject::Tool(MCP_TOOL.into()),
            },
            _ if server.is_some() || name.is_some() => return only(if server.is_some() { "server" } else { "name" }, MCP_TOOL),
            SHELL_TOOL if deletes => return only("deletes", PATCH_TOOL),
            SHELL_TOOL => command.map(|c| Subject::Command(c.to_string())).unwrap_or_else(|| Subject::Tool(SHELL_TOOL.into())),
            _ if command.is_some() => return only("command", SHELL_TOOL),
            PATCH_TOOL if deletes => Subject::FileDelete,
            _ if deletes => return only("deletes", PATCH_TOOL),
            other => Subject::Tool(other.to_string()),
        };
        Ok(Rule { subject, action })
    }

    /// The form `settings.yaml` stores.
    pub fn to_raw(&self) -> RawRule {
        let mut r = RawRule { action: Some(self.action.as_str().into()), ..Default::default() };
        match &self.subject {
            Subject::Tool(t) => r.tool = Some(t.clone()),
            Subject::Mcp { server, name } => {
                r.tool = Some(MCP_TOOL.into());
                r.server = Some(server.clone());
                r.name = name.clone();
            }
            Subject::Command(c) => {
                r.tool = Some(SHELL_TOOL.into());
                r.command = Some(c.clone());
            }
            Subject::FileDelete => {
                r.tool = Some(PATCH_TOOL.into());
                r.deletes = Some(true);
            }
        }
        r
    }
}

/// Restricted's starting rules: shell off; deleting or moving a file,
/// fetching or searching the web, and every MCP or plugin tool call ask.
pub fn restricted_defaults() -> Vec<Rule> {
    let tool = |t: &str, action| Rule { subject: Subject::Tool(t.into()), action };
    vec![
        tool(SHELL_TOOL, Action::Deny),
        Rule { subject: Subject::FileDelete, action: Action::Ask },
        tool(WEB_TOOL, Action::Ask),
        Rule { subject: Subject::Mcp { server: "*".into(), name: None }, action: Action::Ask },
    ]
}

/// Ask first's starting rules: Restricted's, with the shell asking instead
/// of off, so a command runs only once the user approves it.
pub fn ask_first_defaults() -> Vec<Rule> {
    restricted_defaults().into_iter().map(|r| if r.subject == Subject::Tool(SHELL_TOOL.into()) { Rule { action: Action::Ask, ..r } } else { r }).collect()
}

/// `permissions` — the preset in use and each preset's rules.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct PermissionSettings {
    #[serde(skip_serializing_if = "is_developer", deserialize_with = "lax_preset")]
    pub preset: Preset,
    /// Developer's rules (none to start with).
    #[serde(skip_serializing_if = "Vec::is_empty", deserialize_with = "lax_rules")]
    pub developer: Vec<RawRule>,
    /// Ask first's rules; `None` until edited, which reads as
    /// [`ask_first_defaults`].
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "lax_opt_rules")]
    pub ask_first: Option<Vec<RawRule>>,
    /// Restricted's rules; `None` until edited, which reads as
    /// [`restricted_defaults`].
    #[serde(skip_serializing_if = "Option::is_none", deserialize_with = "lax_opt_rules")]
    pub restricted: Option<Vec<RawRule>>,
    /// Keep the file tools (`read`, `patch`, the shell's working folder,
    /// plugin paths) inside the workspace and the session's own artifacts
    /// (`appv3_tools::WorkspacePaths`). Shell commands are not confined.
    #[serde(skip_serializing_if = "is_false", deserialize_with = "lax_workspace_only")]
    pub workspace_only: bool,
}

fn is_developer(p: &Preset) -> bool {
    *p == Preset::Developer
}

fn is_false(b: &bool) -> bool {
    !b
}

/// A stored rule that does not parse: its place in the list and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Problem {
    pub index: usize,
    pub message: String,
}

impl PermissionSettings {
    pub(super) fn is_default(&self) -> bool {
        *self == Self::default()
    }

    /// `preset`'s stored rules as written.
    pub fn raw_rules(&self, preset: Preset) -> Vec<RawRule> {
        match preset {
            Preset::Developer => self.developer.clone(),
            Preset::AskFirst | Preset::Restricted => self.edited_rules(preset).cloned().unwrap_or_else(|| default_raw(preset)),
        }
    }

    /// The rules of Ask first or Restricted once edited.
    fn edited_rules(&self, preset: Preset) -> Option<&Vec<RawRule>> {
        match preset {
            Preset::Developer => None,
            Preset::AskFirst => self.ask_first.as_ref(),
            Preset::Restricted => self.restricted.as_ref(),
        }
    }

    /// Replace `preset`'s rules. Ask first's and Restricted's go back to
    /// unset when they equal their defaults, so the file stays short.
    pub fn set_raw_rules(&mut self, preset: Preset, rules: Vec<RawRule>) {
        let stored = if rules == default_raw(preset) { None } else { Some(rules) };
        match preset {
            Preset::Developer => self.developer = stored.unwrap_or_default(),
            Preset::AskFirst => self.ask_first = stored,
            Preset::Restricted => self.restricted = stored,
        }
    }

    /// Whether `preset`'s rules differ from what it starts with.
    pub fn is_edited(&self, preset: Preset) -> bool {
        match preset {
            Preset::Developer => !self.developer.is_empty(),
            Preset::AskFirst | Preset::Restricted => self.edited_rules(preset).is_some(),
        }
    }

    /// Put `preset`'s rules back to what it starts with.
    pub fn reset(&mut self, preset: Preset) {
        self.set_raw_rules(preset, default_raw(preset));
    }

    /// The rules of the preset in use that parse, and the problems of
    /// those that do not.
    pub fn active(&self) -> (Vec<Rule>, Vec<Problem>) {
        parse_rules(&self.raw_rules(self.preset))
    }
}

fn default_raw(preset: Preset) -> Vec<RawRule> {
    preset.defaults().iter().map(Rule::to_raw).collect()
}

/// Parse `raw`, keeping the rules that parse and a problem for each other.
pub fn parse_rules(raw: &[RawRule]) -> (Vec<Rule>, Vec<Problem>) {
    let mut rules = vec![];
    let mut problems = vec![];
    for (index, r) in raw.iter().enumerate() {
        match Rule::parse(r) {
            Ok(rule) => rules.push(rule),
            Err(message) => problems.push(Problem { index, message }),
        }
    }
    (rules, problems)
}

/// The permissions in use, and why the file could not be read when they are
/// not what it says now.
#[derive(Clone)]
pub struct InUse {
    pub settings: Arc<PermissionSettings>,
    pub rules: Arc<Vec<Rule>>,
    pub unreadable: Option<String>,
}

/// What the cache last read, and the file's identity then.
struct Cached {
    path: PathBuf,
    stamp: Option<(SystemTime, u64)>,
    in_use: InUse,
}

fn cache() -> &'static Mutex<Option<Cached>> {
    static C: OnceLock<Mutex<Option<Cached>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

fn stamp(path: &Path) -> Option<(SystemTime, u64)> {
    let m = std::fs::metadata(path).ok()?;
    Some((m.modified().ok()?, m.len()))
}

/// The permissions `path` holds, read again only when the file's modified
/// time or length changed (one `stat` per call otherwise). While the file
/// cannot be read, the ones that last loaded stay in use, so breaking it never
/// lifts a rule; when none have loaded, calls ask first. Rules that do not
/// parse are skipped and logged.
pub fn in_use_from(path: &Path) -> InUse {
    let now = stamp(path);
    let mut c = cache().lock().unwrap();
    let last = c.take().filter(|c| c.path == path);
    let in_use = match last {
        Some(hit) if hit.stamp == now => hit.in_use,
        last => match load_runtime_settings_from(path) {
            Ok(cfg) => InUse::of(cfg.permissions, None),
            Err(e) => {
                tracing::warn!("permission_rules_unreadable keeping_last={} error={}", last.is_some(), e);
                match last {
                    Some(last) => InUse { unreadable: Some(e.to_string()), ..last.in_use },
                    None => InUse::of(PermissionSettings { preset: Preset::AskFirst, workspace_only: true, ..Default::default() }, Some(e.to_string())),
                }
            }
        },
    };
    *c = Some(Cached { path: path.to_path_buf(), stamp: now, in_use: in_use.clone() });
    in_use
}

impl InUse {
    fn of(settings: PermissionSettings, unreadable: Option<String>) -> Self {
        let (rules, problems) = settings.active();
        for p in &problems {
            tracing::warn!("permission_rule_skipped index={} reason={}", p.index, p.message);
        }
        Self { settings: Arc::new(settings), rules: Arc::new(rules), unreadable }
    }
}

/// [`in_use_from`] the process's `settings.yaml`.
pub fn in_use() -> InUse {
    in_use_from(&settings().runtime_settings_path())
}

/// The rules in use ([`in_use`]).
pub fn active_rules() -> Arc<Vec<Rule>> {
    in_use().rules
}

/// Whether the file tools are kept inside the workspace ([`in_use`]).
pub fn workspace_only() -> bool {
    in_use().settings.workspace_only
}

/// Change the permissions in `path` under the settings writer lock
/// ([`super::update_runtime_settings_at`]): read the file again, apply `f`,
/// save, and drop the cached rules.
pub fn update_permissions_at<T>(path: &Path, f: impl FnOnce(&mut PermissionSettings) -> Result<T>) -> Result<T> {
    let out = super::update_runtime_settings_at(path, |cfg| f(&mut cfg.permissions))?;
    // The file may have kept its length and time. Read it now, so these are
    // the permissions that stay if it breaks later.
    *cache().lock().unwrap() = None;
    in_use_from(path);
    Ok(out)
}

/// [`update_permissions_at`] the process's `settings.yaml`.
pub fn update_permissions<T>(f: impl FnOnce(&mut PermissionSettings) -> Result<T>) -> Result<T> {
    update_permissions_at(&settings().runtime_settings_path(), f)
}

/// Put `rule` first in the list of the preset in use (a card's **Always
/// allow**). A rule already in the list is moved, not repeated.
pub fn add_rule_first_at(path: &Path, rule: &Rule) -> Result<()> {
    update_permissions_at(path, |p| {
        let preset = p.preset;
        let raw = rule.to_raw();
        let mut rules: Vec<RawRule> = p.raw_rules(preset).into_iter().filter(|r| *r != raw).collect();
        rules.insert(0, raw);
        p.set_raw_rules(preset, rules);
        Ok(())
    })
}

/// [`add_rule_first_at`] the process's `settings.yaml`.
pub fn add_rule_first(rule: &Rule) -> Result<()> {
    add_rule_first_at(&settings().runtime_settings_path(), rule)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime_settings::{to_pyyaml, RuntimeSettings};

    fn raw(yaml: &str) -> RawRule {
        serde_json::from_value(crate::runtime_settings::load_yaml_or_empty(yaml, "rule").unwrap()).unwrap()
    }

    #[test]
    fn nothing_is_written_until_it_differs_from_the_default() {
        let mut cfg = RuntimeSettings::default();
        assert_eq!(cfg.permissions.preset, Preset::Developer);
        assert!(cfg.permissions.active().0.is_empty(), "Developer starts with no rules");
        assert!(!to_pyyaml(&cfg).unwrap().contains("permissions"));
        cfg.permissions.preset = Preset::Restricted;
        let text = to_pyyaml(&cfg).unwrap();
        assert!(text.contains("permissions:\n  preset: restricted\n"), "{text}");
        assert!(!text.contains("restricted:"), "unedited Restricted rules are not written: {text}");
        assert_eq!(cfg.permissions.active().0, restricted_defaults());
    }

    #[test]
    fn switching_preset_keeps_each_list() {
        let mut p = PermissionSettings { preset: Preset::Restricted, ..Default::default() };
        let mut rules = p.raw_rules(Preset::Restricted);
        rules.push(Rule { subject: Subject::Command("git push *".into()), action: Action::Ask }.to_raw());
        p.set_raw_rules(Preset::Restricted, rules.clone());
        assert!(p.is_edited(Preset::Restricted));
        p.preset = Preset::Developer;
        assert!(p.active().0.is_empty());
        p.preset = Preset::Restricted;
        assert_eq!(p.raw_rules(Preset::Restricted), rules, "edited rules come back");
        p.set_raw_rules(Preset::Restricted, restricted_defaults().iter().map(Rule::to_raw).collect());
        assert!(!p.is_edited(Preset::Restricted), "rules equal to the defaults are stored as unset");
    }

    #[test]
    fn ask_first_is_restricted_with_the_shell_asking() {
        let ask = ask_first_defaults();
        let restricted = restricted_defaults();
        assert_eq!(ask.len(), restricted.len());
        assert_eq!(ask[0], Rule { subject: Subject::Tool(SHELL_TOOL.into()), action: Action::Ask });
        assert_eq!(ask[1..], restricted[1..]);
        let mut cfg = RuntimeSettings::default();
        cfg.permissions.preset = Preset::AskFirst;
        let text = to_pyyaml(&cfg).unwrap();
        assert!(text.contains("preset: ask_first"), "{text}");
        assert!(!text.contains("ask_first:\n"), "unedited Ask first rules are not written: {text}");
        assert_eq!(cfg.permissions.active().0, ask);
    }

    #[test]
    fn each_preset_keeps_its_own_list_and_resets_alone() {
        let mut p = PermissionSettings { preset: Preset::AskFirst, ..Default::default() };
        let mut rules = p.raw_rules(Preset::AskFirst);
        rules.push(Rule { subject: Subject::Command("git push *".into()), action: Action::Deny }.to_raw());
        p.set_raw_rules(Preset::AskFirst, rules.clone());
        assert!(p.is_edited(Preset::AskFirst));
        assert!(!p.is_edited(Preset::Restricted), "Restricted is untouched");
        p.preset = Preset::Restricted;
        assert_eq!(p.active().0, restricted_defaults());
        p.preset = Preset::AskFirst;
        assert_eq!(p.raw_rules(Preset::AskFirst), rules, "edited rules come back");
        p.reset(Preset::AskFirst);
        assert!(!p.is_edited(Preset::AskFirst));
    }

    #[test]
    fn rules_parse_into_subjects() {
        let cases: &[(&str, Subject)] = &[
            ("{tool: read, action: allow}", Subject::Tool("read".into())),
            ("{tool: shell, action: deny}", Subject::Tool("shell".into())),
            ("{tool: shell, command: 'git push *', action: ask}", Subject::Command("git push *".into())),
            ("{tool: mcp, action: ask}", Subject::Tool("mcp".into())),
            ("{tool: mcp, server: gmail, action: ask}", Subject::Mcp { server: "gmail".into(), name: None }),
            ("{tool: mcp, server: gmail, name: 'send_*', action: ask}", Subject::Mcp { server: "gmail".into(), name: Some("send_*".into()) }),
            ("{tool: patch, deletes: true, action: ask}", Subject::FileDelete),
            ("{tool: patch, deletes: false, action: ask}", Subject::Tool("patch".into())),
            ("{tool: ' web_fetch ', command: '', action: ask}", Subject::Tool("web_fetch".into())),
        ];
        for (yaml, want) in cases {
            let r = Rule::parse(&raw(yaml)).unwrap_or_else(|e| panic!("{yaml}: {e}"));
            assert_eq!(&r.subject, want, "{yaml}");
            assert_eq!(Rule::parse(&r.to_raw()).unwrap(), r, "round-trips: {yaml}");
        }
    }

    #[test]
    fn a_bad_rule_says_why_and_is_skipped() {
        for yaml in [
            "{action: allow}",
            "{tool: shell}",
            "{tool: shell, action: maybe}",
            "{tool: shell, action: 5}",
            "{tool: read, command: ls, action: ask}",
            "{tool: shell, server: x, action: ask}",
            "{tool: mcp, name: send, action: ask}",
            "{tool: mcp, command: ls, action: ask}",
            "{tool: read, deletes: true, action: ask}",
        ] {
            assert!(Rule::parse(&raw(yaml)).is_err(), "{yaml}");
        }
        let (rules, problems) = parse_rules(&[raw("{tool: shell, action: maybe}"), raw("{tool: read, action: deny}")]);
        assert_eq!(rules, vec![Rule { subject: Subject::Tool("read".into()), action: Action::Deny }]);
        assert_eq!(problems.len(), 1);
        assert_eq!(problems[0].index, 0);
    }

    #[test]
    fn a_hand_edited_file_never_fails_to_read() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "permissions:\n  preset: paranoid\n  developer: [{tool: shell, action: ask}, 7, {tool: [1]}]\n  restricted: nope\n").unwrap();
        let cfg = load_runtime_settings_from(&p).unwrap();
        assert_eq!(cfg.permissions.preset, Preset::Restricted, "an unknown preset is the strictest one");
        assert_eq!(cfg.permissions.active().0, restricted_defaults());
        assert_eq!(cfg.permissions.developer.len(), 3);
        assert_eq!(cfg.permissions.restricted, None);
        let (rules, problems) = parse_rules(&cfg.permissions.developer);
        assert_eq!(rules, vec![Rule { subject: Subject::Tool("shell".into()), action: Action::Ask }]);
        assert_eq!(problems.len(), 2);
    }

    fn active_rules_from(path: &Path) -> Arc<Vec<Rule>> {
        in_use_from(path).rules
    }

    fn workspace_only_from(path: &Path) -> bool {
        in_use_from(path).settings.workspace_only
    }

    #[test]
    fn a_file_that_breaks_keeps_the_last_rules_until_it_is_fixed() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "permissions:\n  preset: restricted\n  workspace_only: true\n").unwrap();
        assert_eq!(*active_rules_from(&p), restricted_defaults());
        // A syntax error, then a wrong type in an unrelated section.
        for broken in ["permissions: [unclosed\n", "goals: 5\npermissions:\n  preset: developer\n"] {
            std::fs::write(&p, broken).unwrap();
            for _ in 0..2 {
                let now = in_use_from(&p);
                assert_eq!(*now.rules, restricted_defaults(), "{broken}");
                assert!(now.settings.workspace_only && now.unreadable.is_some(), "{broken}");
            }
        }
        std::fs::write(&p, "permissions:\n  developer: [{tool: read, action: deny}]\n").unwrap();
        let now = in_use_from(&p);
        assert_eq!((now.rules.len(), now.settings.workspace_only, now.unreadable), (1, false, None), "the fixed file applies");
        std::fs::remove_file(&p).unwrap();
        assert!(active_rules_from(&p).is_empty(), "no file: the defaults");
    }

    #[test]
    fn rules_saved_in_settings_stay_when_the_file_breaks_right_after() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        update_permissions_at(&p, |s| {
            s.preset = Preset::Restricted;
            Ok(())
        })
        .unwrap();
        std::fs::write(&p, "[broken").unwrap();
        assert_eq!(*active_rules_from(&p), restricted_defaults());
    }

    #[test]
    fn a_file_that_never_loaded_asks_first() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "[broken").unwrap();
        let now = in_use_from(&p);
        assert_eq!(*now.rules, ask_first_defaults());
        assert!(now.settings.workspace_only);
    }

    #[test]
    fn active_rules_follow_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        assert!(active_rules_from(&p).is_empty(), "no file, no rules");
        update_permissions_at(&p, |s| {
            s.preset = Preset::Restricted;
            Ok(())
        })
        .unwrap();
        assert_eq!(*active_rules_from(&p), restricted_defaults());
        // Edited by hand: the new length and mtime drop the cached rules.
        std::fs::write(&p, "permissions:\n  developer: [{tool: read, action: deny}]\n").unwrap();
        let rules = active_rules_from(&p);
        assert_eq!(*rules, vec![Rule { subject: Subject::Tool("read".into()), action: Action::Deny }]);
    }

    #[test]
    fn always_allow_puts_its_rule_first_once() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, "goals:\n  max_turns: 20\npermissions:\n  preset: restricted\n").unwrap();
        let rule = Rule { subject: Subject::Command("git push *".into()), action: Action::Allow };
        for _ in 0..2 {
            add_rule_first_at(&p, &rule).unwrap();
        }
        let cfg = load_runtime_settings_from(&p).unwrap();
        let (rules, _) = cfg.permissions.active();
        assert_eq!(rules[0], rule);
        assert_eq!(rules.len(), restricted_defaults().len() + 1);
        assert_eq!(cfg.goals.max_turns(), 20, "the rest of the file is kept");
    }

    #[test]
    fn workspace_only_is_off_unwritten_and_a_typo_reads_as_on() {
        let mut cfg = RuntimeSettings::default();
        assert!(!cfg.permissions.workspace_only);
        assert!(!to_pyyaml(&cfg).unwrap().contains("permissions"), "off is not written");
        cfg.permissions.workspace_only = true;
        assert!(to_pyyaml(&cfg).unwrap().contains("permissions:\n  workspace_only: true\n"));

        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        assert!(!workspace_only_from(&p), "no file: off");
        for (text, want) in [("true", true), ("false", false), ("yes", true), ("'false'", true), ("[1]", true), ("", true)] {
            std::fs::write(&p, format!("permissions:\n  workspace_only: {text}\n")).unwrap();
            assert_eq!(load_runtime_settings_from(&p).unwrap().permissions.workspace_only, want, "{text:?}");
        }
        std::fs::write(&p, "permissions:\n  developer: [{tool: shell, action: deny}]\n  workspace_only: true\n").unwrap();
        assert!(workspace_only_from(&p));
        update_permissions_at(&p, |s| {
            s.preset = Preset::Restricted;
            Ok(())
        })
        .unwrap();
        assert!(workspace_only_from(&p), "a Settings change keeps it");
    }
}
