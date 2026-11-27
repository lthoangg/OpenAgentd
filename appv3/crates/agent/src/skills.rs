//! Skill discovery + the `skill` tool.

use crate::tools::invalid_args;
use appv3_core::settings::settings;
use appv3_providers::ChatMessage;
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use async_trait::async_trait;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

/// Bundled read-only skill files (`<skill>/<path>` → content), compiled in
/// from `data/builtin_skills`. Agents read the reference files through the read-only root in
/// `appv3_tools::denied`.
const BUNDLED: &[(&str, &str)] = &[
    ("self-healing/SKILL.md", include_str!("../data/builtin_skills/self-healing/SKILL.md")),
    ("self-healing/references/agents.md", include_str!("../data/builtin_skills/self-healing/references/agents.md")),
    ("self-healing/references/commands.md", include_str!("../data/builtin_skills/self-healing/references/commands.md")),
    ("self-healing/references/mcp.md", include_str!("../data/builtin_skills/self-healing/references/mcp.md")),
    ("self-healing/references/media.md", include_str!("../data/builtin_skills/self-healing/references/media.md")),
    ("self-healing/references/plugins.md", include_str!("../data/builtin_skills/self-healing/references/plugins.md")),
    ("self-healing/references/skills.md", include_str!("../data/builtin_skills/self-healing/references/skills.md")),
    ("self-healing/references/workspace-groups.md", include_str!("../data/builtin_skills/self-healing/references/workspace-groups.md")),
    ("self-healing/references/openagentd.d.ts", appv3_jsplugin::TYPES),
];

/// Bundled files whose source is not under `data/builtin_skills`.
#[cfg(test)]
const BUNDLED_EXTERNAL: &[&str] = &["self-healing/references/openagentd.d.ts"];

/// Bundled read-only skills, materialised once under the cache dir.
pub fn builtin_skills_dir() -> PathBuf {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let dir = appv3_tools::denied::builtin_skills_root();
        materialize(&dir, BUNDLED);
        dir
    })
    .clone()
}

/// Write every file that differs, then delete everything else under `dir`,
/// so a skill dropped from the bundle (v3.2's `skill-installer`) stops being
/// discovered.
fn materialize(dir: &Path, files: &[(&str, &str)]) {
    for (rel, body) in files {
        let f = dir.join(rel);
        if std::fs::read_to_string(&f).ok().as_deref() != Some(*body) {
            if let Some(parent) = f.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Err(e) = std::fs::write(&f, body) {
                tracing::warn!("builtin_skill_write_failed path={} error={}", f.display(), e);
            }
        }
    }
    prune_unbundled(dir, dir, files);
}

fn prune_unbundled(root: &Path, dir: &Path, files: &[(&str, &str)]) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let path = e.path();
        let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
        // `DirEntry::file_type` does not follow symlinks, so a link is removed, not descended.
        let removed = if e.file_type().is_ok_and(|t| t.is_dir()) {
            let prefix = format!("{rel}/");
            if files.iter().any(|(f, _)| f.starts_with(&prefix)) {
                prune_unbundled(root, &path, files);
                continue;
            }
            std::fs::remove_dir_all(&path)
        } else if files.iter().any(|(f, _)| *f == rel) {
            continue;
        } else {
            std::fs::remove_file(&path)
        };
        match removed {
            Ok(()) => tracing::info!("builtin_skill_stale_removed path={}", path.display()),
            Err(e) => tracing::warn!("builtin_skill_stale_remove_failed path={} error={}", path.display(), e),
        }
    }
}

fn home() -> PathBuf {
    appv3_core::home::home_dir()
}

fn resolve(p: &Path) -> PathBuf {
    appv3_tools::denied::resolve(p)
}

/// The project skill root. `.agents/` is the only project folder read;
/// `.openagentd/skills` and `.opencode/skills` are not.
fn project_roots(workspace: &Path) -> [PathBuf; 1] {
    [workspace.join(".agents/skills")]
}

/// Skill roots in precedence order.
pub fn skill_roots(workspace: Option<&Path>) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(ws) = workspace {
        if !settings().is_chat_workspace(Some(ws)) {
            roots.extend(project_roots(ws));
        }
    }
    roots.push(settings().skills_dir.clone());
    roots.push(home().join(".agents/skills"));
    roots.push(builtin_skills_dir());
    roots
}

/// Skill paths: flat `{name}/SKILL.md` and nested `{p}/{s}/SKILL.md`.
pub fn iter_skill_paths(directory: &Path) -> Vec<(PathBuf, String)> {
    let mut out = Vec::new();
    let sorted_dirs = |p: &Path| -> Vec<(String, PathBuf)> {
        let Ok(rd) = std::fs::read_dir(p) else {
            return vec![];
        };
        let mut v: Vec<(String, PathBuf)> = rd.flatten().filter(|e| e.path().is_dir()).map(|e| (e.file_name().to_string_lossy().to_string(), e.path())).collect();
        v.sort();
        v
    };
    for (name, sub) in sorted_dirs(directory) {
        let f = sub.join("SKILL.md");
        if f.is_file() {
            out.push((f, name.clone()));
        }
        for (nname, nested) in sorted_dirs(&sub) {
            let nf = nested.join("SKILL.md");
            if nf.is_file() {
                out.push((nf, format!("{name}/{nname}")));
            }
        }
    }
    out
}

/// Skills a plugin provides: a kernel contribution of the plugin's module.
/// Each is named `<plugin>/<folder>`, whatever its frontmatter says, so it
/// never shadows or is shadowed by a user skill.
#[derive(Debug, Clone)]
pub struct PluginSkills {
    pub plugin: String,
    /// Filled in for `${PLUGIN_ROOT}` and `${PLUGIN_DATA}` in skill text.
    pub root: PathBuf,
    pub data_dir: PathBuf,
    /// (folder name, folder holding SKILL.md)
    pub skills: Vec<(String, PathBuf)>,
}

/// The skills of the running plugins.
pub fn plugin_skills() -> Vec<Arc<PluginSkills>> {
    appv3_kernel::global().contributions::<PluginSkills>()
}

/// One SKILL.md to consider.
struct Candidate {
    path: PathBuf,
    /// What `SkillInfo::file` is relative to.
    root: PathBuf,
    /// The name when the frontmatter has none (a plugin skill's only name).
    stem: String,
    plugin: Option<Arc<PluginSkills>>,
}

/// SKILL.md files in precedence order: the skill roots, then the plugins.
fn candidates(roots: &[PathBuf], plugins: &[Arc<PluginSkills>]) -> Vec<Candidate> {
    let mut out = vec![];
    for dir in roots.iter().filter(|r| r.is_dir()) {
        out.extend(iter_skill_paths(dir).into_iter().map(|(path, stem)| Candidate { path, root: dir.clone(), stem, plugin: None }));
    }
    for p in plugins {
        for (folder, dir) in &p.skills {
            out.push(Candidate { path: dir.join("SKILL.md"), root: p.root.clone(), stem: format!("{}/{folder}", p.plugin), plugin: Some(p.clone()) });
        }
    }
    out
}

impl Candidate {
    /// The skill's name given its frontmatter.
    fn name(&self, meta: &Map<String, Value>) -> String {
        match self.plugin {
            Some(_) => self.stem.clone(),
            None => meta_str(meta, "name").unwrap_or_else(|| self.stem.clone()),
        }
    }

    fn render(&self, text: &str, workspace: Option<&Path>) -> String {
        let out = render_tokens(text, self.path.parent(), workspace);
        let Some(p) = &self.plugin else { return out };
        let (root, data) = (p.root.display().to_string(), p.data_dir.display().to_string());
        out.replace("${PLUGIN_ROOT}", &root).replace("${PLUGIN_DATA}", &data)
    }
}

/// Lenient frontmatter parse.
fn lenient_frontmatter(block: &str) -> Map<String, Value> {
    static KEY_RE: OnceLock<regex::Regex> = OnceLock::new();
    let key_re = KEY_RE.get_or_init(|| regex::Regex::new(r"^[A-Za-z0-9_-]+$").unwrap());
    let mut meta: Map<String, Value> = Map::new();
    let mut last: Option<String> = None;
    let fold = |meta: &mut Map<String, Value>, k: &str, line: &str| {
        let prev = meta.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        meta.insert(k.into(), Value::String(format!("{prev} {}", line.trim()).trim().to_string()));
    };
    for raw in block.lines() {
        let line = raw.trim_end();
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            continue;
        }
        if (raw.starts_with(' ') || raw.starts_with('\t')) && last.is_some() {
            fold(&mut meta, last.as_deref().unwrap(), line);
            continue;
        }
        match line.split_once(':') {
            Some((k, v)) if key_re.is_match(k.trim()) => {
                let k = k.trim().to_string();
                let v = v.trim().trim_matches(|c| c == '\'' || c == '"').to_string();
                meta.insert(k.clone(), Value::String(v));
                last = Some(k);
            }
            _ => {
                if let Some(k) = last.clone() {
                    fold(&mut meta, &k, line);
                }
            }
        }
    }
    meta
}

/// Result of strict parsing (write/validation API).
pub enum StrictFrontmatter {
    Mapping(Map<String, Value>, String),
    NotMapping(Value, String),
    YamlError(String),
}

fn split_frontmatter(text: &str) -> Option<(String, String)> {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    // v2's pattern minus its `(.*)$` body group: that group always matches,
    // so dropping it changes neither group 1 nor the match end, but a capture
    // search no longer runs the PikeVM over the whole body (it dominated
    // `/api/skills` and per-turn skill listing).
    let re = RE.get_or_init(|| regex::Regex::new(r"(?s)\A---\s*\n(.*?)\n---\s*\n").unwrap());
    // Python `\s*` after `---` may also swallow newlines; handle the common case.
    let c = re.captures(text)?;
    Some((c[1].to_string(), text[c.get(0)?.end()..].trim().to_string()))
}

/// `text` with a leading byte-order mark dropped and a closing `---` at the
/// very end given its newline: editors write both, and either one used to
/// hide the whole frontmatter.
fn normalize_skill_text(text: &str) -> std::borrow::Cow<'_, str> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let closes_at_end = text.starts_with("---") && !text.ends_with('\n') && text.trim_end().ends_with("\n---");
    if closes_at_end {
        std::borrow::Cow::Owned(format!("{}\n", text.trim_end()))
    } else {
        std::borrow::Cow::Borrowed(text)
    }
}

/// `block` with each top-level `key: value` whose plain value holds `: `
/// double-quoted, the slip YAML rejects most often in hand-written skills
/// (`description: Ship it safely: checks, push`). Only one-line plain values
/// change, and none that starts with a flow, block or quote indicator. A
/// ` #` inside stays text, as the author meant (YAML would end the value
/// there); `None` when nothing changed.
fn quote_colon_values(block: &str) -> Option<String> {
    static LINE: OnceLock<regex::Regex> = OnceLock::new();
    let line_re = LINE.get_or_init(|| regex::Regex::new(r"^([A-Za-z0-9_-]+):[ \t]+(\S.*?)[ \t]*$").unwrap());
    let lines: Vec<&str> = block.lines().collect();
    let mut changed = false;
    let out: Vec<String> = lines
        .iter()
        .enumerate()
        .map(|(i, line)| {
            let Some(c) = line_re.captures(line) else { return line.to_string() };
            let value = &c[2];
            let continued = lines.get(i + 1).is_some_and(|next| next.starts_with([' ', '\t']) && !next.trim().is_empty());
            let indicator = value.starts_with(['[', '{', '"', '\'', '|', '>', '&', '*', '!', '#', '%', '@', '`']);
            if !value.contains(": ") || indicator || continued {
                return line.to_string();
            }
            changed = true;
            format!("{}: \"{}\"", &c[1], value.replace('\\', "\\\\").replace('"', "\\\""))
        })
        .collect();
    changed.then(|| out.join("\n"))
}

/// What a frontmatter block reads as: standard YAML, or YAML after
/// [`quote_colon_values`] (`repaired`). `Err` when neither reads.
fn load_block(block: &str) -> Result<(appv3_core::pyyaml::Py, bool), appv3_core::pyyaml::LoadError> {
    match appv3_core::pyyaml::safe_load_py(block) {
        Err(e) if e.is_yaml_error() => match quote_colon_values(block).map(|b| appv3_core::pyyaml::safe_load_py(&b)) {
            Some(Ok(p)) => Ok((p, true)),
            _ => Err(e),
        },
        other => other.map(|p| (p, false)),
    }
}

/// `_parse_frontmatter(text)` in lenient (discovery) mode. `Err` carries the
/// non-YAML exceptions v2 lets escape (`ValueError` from a bad timestamp, …).
pub fn try_parse_frontmatter(text: &str) -> Result<(Map<String, Value>, String), appv3_core::pyyaml::LoadError> {
    parse_lenient(text, None)
}

/// [`try_parse_frontmatter`] for a file: a YAML error is logged with the
/// path, once per file version (discovery re-reads every skill each turn).
fn try_parse_frontmatter_at(text: &str, path: &Path) -> Result<(Map<String, Value>, String), appv3_core::pyyaml::LoadError> {
    parse_lenient(text, Some(path))
}

fn parse_lenient(text: &str, path: Option<&Path>) -> Result<(Map<String, Value>, String), appv3_core::pyyaml::LoadError> {
    let text = &*normalize_skill_text(text);
    let Some((block, body)) = split_frontmatter(text) else {
        return Ok((Map::new(), text.trim().to_string()));
    };
    match load_block(&block) {
        Err(e) if e.is_yaml_error() => {
            match path {
                Some(p) => {
                    if let Some(w) = warn_once(p, text, &e.to_string()) {
                        tracing::warn!("{w}");
                    }
                }
                None => tracing::warn!("skill_frontmatter_yaml_invalid_recovered error={}", e),
            }
            Ok((lenient_frontmatter(&block), body))
        }
        Err(e) => Err(e),
        Ok((p, _)) if !p.truthy() => Ok((Map::new(), body)),
        Ok((p, _)) => match p.to_json() {
            Value::Object(m) => Ok((m, body)),
            other => {
                tracing::warn!("skill_frontmatter_not_mapping type={}", appv3_core::pyjson::py_type_name(&other));
                Ok((Map::new(), body))
            }
        },
    }
}

/// The warning for `path`'s invalid frontmatter, or `None` when this exact
/// content was already reported, from this path or another (each worktree
/// of a repo holds a copy of its skills).
fn warn_once(path: &Path, text: &str, error: &str) -> Option<String> {
    use std::hash::{Hash, Hasher};
    static SEEN: OnceLock<std::sync::Mutex<std::collections::HashSet<u64>>> = OnceLock::new();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    text.hash(&mut h);
    let fresh = SEEN.get_or_init(Default::default).lock().unwrap().insert(h.finish());
    fresh.then(|| {
        format!("skill_frontmatter_yaml_invalid_recovered path={} error={} hint=quote a value that contains ': ' (description: \"…\")", path.display(), error.replace('\n', " "))
    })
}

#[cfg(test)]
fn frontmatter_warning(path: &Path, text: &str) -> Option<String> {
    let (block, _) = split_frontmatter(&normalize_skill_text(text))?;
    match load_block(&block) {
        Err(e) if e.is_yaml_error() => warn_once(path, text, &e.to_string()),
        _ => None,
    }
}

/// [`try_parse_frontmatter`] with escaping exceptions treated as no metadata.
pub fn parse_frontmatter(text: &str) -> (Map<String, Value>, String) {
    match try_parse_frontmatter(text) {
        Ok(r) => r,
        Err(_) => (Map::new(), split_frontmatter(text).map(|(_, b)| b).unwrap_or_else(|| text.trim().to_string())),
    }
}

/// `_parse_frontmatter(text, strict=True)`.
pub fn parse_frontmatter_strict(text: &str) -> StrictFrontmatter {
    let text = &*normalize_skill_text(text);
    let Some((block, body)) = split_frontmatter(text) else {
        return StrictFrontmatter::Mapping(Map::new(), text.trim().to_string());
    };
    match appv3_core::pyyaml::safe_load_py(&block) {
        Err(e) => StrictFrontmatter::YamlError(e.to_string()),
        Ok(p) if !p.truthy() => StrictFrontmatter::Mapping(Map::new(), body),
        Ok(p) => match p.to_json() {
            Value::Object(m) => StrictFrontmatter::Mapping(m, body),
            other => StrictFrontmatter::NotMapping(other, body),
        },
    }
}

/// A skill file's frontmatter, body, and lint note (see [`check_frontmatter`]).
pub type CheckedFrontmatter = (Map<String, Value>, String, Option<String>);

/// What Settings reports for a skill file: its frontmatter and body, plus a
/// lint note when the file reads only after [`quote_colon_values`] (the agent
/// uses it either way). `Err` is the message for a file nothing reads.
/// Saving still goes through [`parse_frontmatter_strict`], so new and edited
/// skills stay standard YAML.
pub fn check_frontmatter(text: &str) -> Result<CheckedFrontmatter, String> {
    let error = match parse_frontmatter_strict(text) {
        StrictFrontmatter::Mapping(m, body) => return Ok((m, body, None)),
        StrictFrontmatter::NotMapping(..) => return Err("Frontmatter must be a YAML mapping.".into()),
        StrictFrontmatter::YamlError(e) => e,
    };
    let text = normalize_skill_text(text);
    let repaired = split_frontmatter(&text).and_then(|(block, body)| Some((load_block(&block).ok()?, body)));
    match repaired {
        Some(((p, true), body)) => match p.to_json() {
            Value::Object(m) => Ok((m, body, Some("Not standard YAML: quote values that contain ': ' (description: \"…\"). The agent reads it as is.".into()))),
            _ => Err("Frontmatter must be a YAML mapping.".into()),
        },
        _ => Err(format!("Invalid frontmatter: {error}")),
    }
}

/// Render the tokens in skill text.
pub fn render_tokens(text: &str, skill_dir: Option<&Path>, workspace: Option<&Path>) -> String {
    if text.is_empty() {
        return String::new();
    }
    let s = settings();
    let mut tokens: Vec<(&str, String)> =
        vec![("OPENAGENTD_CONFIG_DIR", s.config_dir.display().to_string()), ("AGENTS_DIR", s.agents_dir.display().to_string()), ("SKILLS_DIR", s.skills_dir.display().to_string())];
    if let Some(dir) = skill_dir {
        let rdir = resolve(dir);
        let mut value = rdir.display().to_string();
        if let Some(ws) = workspace {
            if !s.is_chat_workspace(Some(ws)) {
                let is_project = project_roots(ws).iter().any(|r| rdir.starts_with(resolve(r)));
                if is_project {
                    if let Ok(rel) = rdir.strip_prefix(resolve(ws)) {
                        value = rel.display().to_string();
                    }
                }
            }
        }
        tokens.push(("SKILL_DIR", value));
    }
    let mut out = text.to_string();
    for (name, value) in tokens {
        out = out.replace(&format!("${{{name}}}"), &value);
        out = out.replace(&format!("{{{name}}}"), &value);
    }
    out
}

#[derive(Debug, Clone)]
pub struct SkillInfo {
    pub name: String,
    pub description: String,
    /// Path of SKILL.md relative to its root.
    pub file: String,
    pub dir: PathBuf,
    /// The plugin that provides it; its `name` is then `<plugin>/<folder>`.
    pub plugin: Option<String>,
    /// False when the frontmatter sets `disable-model-invocation: true`: the
    /// skill is left out of the model's list, and the user runs it as a slash
    /// command.
    pub model_invocable: bool,
}

impl SkillInfo {
    pub fn to_json(&self) -> Value {
        json!({"name": self.name, "description": self.description, "file": self.file, "dir": self.dir.display().to_string()})
    }
}

fn meta_str(meta: &Map<String, Value>, key: &str) -> Option<String> {
    meta.get(key).map(|v| match v {
        Value::String(s) => s.clone(),
        other => crate::pystr::py_str(other),
    })
}

/// `disable-model-invocation: true`, also as the string the lenient parse yields.
fn disables_model_invocation(meta: &Map<String, Value>) -> bool {
    match meta.get("disable-model-invocation") {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.eq_ignore_ascii_case("true"),
        _ => false,
    }
}

fn discover_in(roots: &[PathBuf], plugins: &[Arc<PluginSkills>], workspace: Option<&Path>) -> Vec<SkillInfo> {
    let mut skills: Vec<SkillInfo> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for c in candidates(roots, plugins) {
        let path = &c.path;
        let (name, description, model_invocable) = match std::fs::read_to_string(path) {
            Ok(text) => match try_parse_frontmatter_at(&text, path) {
                Ok((meta, _)) => (c.name(&meta), c.render(&meta_str(&meta, "description").unwrap_or_default(), workspace), !disables_model_invocation(&meta)),
                Err(e) => {
                    tracing::warn!("skill_discovery_skipped path={} error={}", path.display(), e);
                    (c.stem.clone(), String::new(), true)
                }
            },
            Err(e) => {
                tracing::warn!("skill_discovery_skipped path={} error={}", path.display(), e);
                (c.stem.clone(), String::new(), true)
            }
        };
        if !seen.insert(name.clone()) {
            continue;
        }
        skills.push(SkillInfo {
            name,
            description,
            file: path.strip_prefix(&c.root).unwrap_or(path).display().to_string(),
            dir: path.parent().map(Path::to_path_buf).unwrap_or_default(),
            plugin: c.plugin.as_ref().map(|p| p.plugin.clone()),
            model_invocable,
        });
    }
    skills
}

/// `discover_skills()` (insertion order = precedence walk order).
pub fn discover_skills(workspace: Option<&Path>) -> Vec<SkillInfo> {
    discover_in(&skill_roots(workspace), &plugin_skills(), workspace)
}

/// `Path.as_uri()`.
fn as_uri(p: &Path) -> String {
    let mut out = String::from("file://");
    for b in p.display().to_string().bytes() {
        if b.is_ascii_alphanumeric() || b"_.-~/".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `format_available_skills`: the skills the model may load on its own.
pub fn format_available_skills(workspace: Option<&Path>, verbose: bool) -> String {
    skill_list(discover_skills(workspace), verbose)
}

fn skill_list(skills: Vec<SkillInfo>, verbose: bool) -> String {
    let mut skills: Vec<SkillInfo> = skills.into_iter().filter(|s| s.model_invocable && !s.description.trim().is_empty()).collect();
    if skills.is_empty() {
        return "No skills are currently available.".into();
    }
    skills.sort_by(|a, b| a.name.cmp(&b.name));
    if verbose {
        let mut lines = vec!["<available_skills>".to_string()];
        for s in &skills {
            lines.push("  <skill>".into());
            lines.push(format!("    <name>{}</name>", s.name));
            lines.push(format!("    <description>{}</description>", s.description));
            lines.push(format!("    <location>{}</location>", as_uri(&s.dir)));
            lines.push("  </skill>".into());
        }
        lines.push("</available_skills>".into());
        return lines.join("\n");
    }
    let mut lines = vec!["## Available Skills".to_string()];
    lines.extend(skills.iter().map(|s| format!("- **{}**: {}", s.name, s.description)));
    lines.join("\n")
}

pub fn skill_tool_description(workspace: Option<&Path>) -> String {
    [
        "Load a skill's instructions. When a task matches a skill below, load it before starting the work.",
        "",
        "Call this at most once per skill. If already loaded in the visible conversation, reuse those instructions instead of calling this tool again.",
        "",
        &format_available_skills(workspace, false),
    ]
    .join("\n")
}

/// Skills already loaded in `messages`.
fn loaded_from_messages(messages: &[ChatMessage]) -> BTreeMap<String, String> {
    let mut loaded: BTreeMap<String, String> = BTreeMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut pending: std::collections::HashMap<String, String> = Default::default();
    for m in messages {
        if let ChatMessage::Assistant(a) = m {
            for tc in a.tool_calls.iter().flatten() {
                if tc.function.name != "skill" {
                    continue;
                }
                let args: Value = match serde_json::from_str(if tc.function.arguments.is_empty() { "{}" } else { &tc.function.arguments }) {
                    Ok(v) => v,
                    Err(_) => continue,
                };
                if let Some(name) = args.get("skill_name").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    if !loaded.contains_key(name) {
                        loaded.insert(name.into(), String::new());
                        order.push(name.into());
                        if !tc.id.is_empty() {
                            pending.insert(tc.id.clone(), name.into());
                        }
                    }
                }
            }
        }
        if let ChatMessage::Tool { tool_call_id, content, .. } = m {
            if let Some(name) = pending.remove(tool_call_id) {
                if let Some(c) = content.as_deref().filter(|c| !c.is_empty()) {
                    loaded.insert(name, c.to_string());
                }
            }
        }
    }
    loaded
}

/// A skill found by name.
struct Found {
    name: String,
    stem: String,
    /// The skill's body, prefixed with its directory.
    text: String,
}

/// The skill called `skill_name` (by frontmatter name or folder name; a
/// plugin skill by `<plugin>/<folder>`, or by its bare folder name when no
/// other skill has that name and no other plugin that folder). A SKILL.md
/// that fails to read or parse on the way fails the load.
async fn find_skill(roots: &[PathBuf], plugins: &[Arc<PluginSkills>], skill_name: &str, workspace: Option<&Path>) -> Result<Option<Found>, appv3_tools::ToolError> {
    let all = candidates(roots, plugins);
    for c in &all {
        if let Some(found) = load_candidate(c, workspace, |name, stem| name == skill_name || stem == skill_name).await? {
            return Ok(Some(found));
        }
    }
    // Plugin skills name their siblings by folder ("use the code-review skill").
    let mut bare = all.iter().filter(|c| c.plugin.as_ref().is_some_and(|p| c.stem.strip_prefix(p.plugin.as_str()).and_then(|s| s.strip_prefix('/')) == Some(skill_name)));
    match (bare.next(), bare.next()) {
        (Some(c), None) => load_candidate(c, workspace, |_, _| true).await,
        _ => Ok(None),
    }
}

/// `c`'s skill when `wanted(name, stem)` holds for it.
async fn load_candidate(c: &Candidate, workspace: Option<&Path>, wanted: impl Fn(&str, &str) -> bool) -> Result<Option<Found>, appv3_tools::ToolError> {
    let path = &c.path;
    let text = tokio::fs::read_to_string(path).await.map_err(appv3_tools::ToolError::exec)?;
    let (meta, body) = try_parse_frontmatter_at(&text, path).map_err(appv3_tools::ToolError::exec)?;
    let name = c.name(&meta);
    if !wanted(&name, &c.stem) {
        return Ok(None);
    }
    tracing::info!("skill_loaded name={} file={}", name, path.strip_prefix(&c.root).unwrap_or(path).display());
    let rendered = c.render(&body, workspace);
    let dir_value = render_tokens("{SKILL_DIR}", path.parent(), workspace);
    Ok(Some(Found { name, stem: c.stem.clone(), text: format!("Skill directory: {dir_value}\n\n{rendered}") }))
}

pub struct SkillTool;

fn ctx_workspace(ctx: &ToolContext) -> PathBuf {
    ctx.denied.workspace_root.clone()
}

#[async_trait]
impl Tool for SkillTool {
    fn name(&self) -> &str {
        "skill"
    }
    fn definition_for(&self, ctx: &ToolContext) -> Value {
        let mut def = self.definition();
        if let Some(d) = def.pointer_mut("/function/description") {
            // Fixed for the session: it opens the cached tools block.
            let ws = ctx_workspace(ctx);
            let key = format!("skill_tool_description\u{0}{}", ws.display());
            *d = Value::String(crate::session_frozen::get_or_freeze(ctx.session_id.as_deref(), &key, || skill_tool_description(Some(&ws))));
        }
        def
    }
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let obj = args.as_object().cloned().unwrap_or_default();
        let raw = obj.get("skill_name").or_else(|| obj.get("name")).or_else(|| obj.get("skill"));
        let skill_name = match raw {
            None => return Err(invalid_args("skill", &["skill_name: Field required".into()])),
            Some(Value::String(s)) => s.clone(),
            Some(_) => return Err(invalid_args("skill", &["skill_name: Input should be a valid string".into()])),
        };
        let workspace = ctx_workspace(ctx);
        // state.metadata.setdefault("loaded_skills", ...)
        {
            let mut meta = ctx.metadata.lock().unwrap();
            if !meta.contains_key("loaded_skills") {
                let from_msgs = ctx.messages.as_deref().map(|m| loaded_from_messages(m)).unwrap_or_default();
                let m: Map<String, Value> = from_msgs.into_iter().map(|(k, v)| (k, Value::String(v))).collect();
                meta.insert("loaded_skills".into(), Value::Object(m));
            }
        }
        // An earlier load's text answers only when the skill is gone from
        // disk; otherwise a load returns the skill's current body.
        let earlier = || -> Option<String> {
            let meta = ctx.metadata.lock().unwrap();
            meta.get("loaded_skills").and_then(|l| l.get(&skill_name)).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from)
        };
        let roots: Vec<PathBuf> = skill_roots(Some(&workspace)).into_iter().filter(|r| r.is_dir()).collect();
        let plugins = plugin_skills();
        if roots.is_empty() && plugins.is_empty() {
            if let Some(hit) = earlier() {
                tracing::info!("skill_reused name={}", skill_name);
                return Ok(ToolOutput::text(hit));
            }
            return Ok(ToolOutput::text("Skills directory not found."));
        }
        if let Some(Found { name, stem, text }) = find_skill(&roots, &plugins, &skill_name, Some(&workspace)).await? {
            let mut meta = ctx.metadata.lock().unwrap();
            if let Some(Value::Object(l)) = meta.get_mut("loaded_skills") {
                l.insert(skill_name.clone(), json!(text));
                l.insert(name, json!(text));
                l.insert(stem, json!(text));
            }
            return Ok(ToolOutput::text(text));
        }
        if let Some(hit) = earlier() {
            tracing::info!("skill_reused name={}", skill_name);
            return Ok(ToolOutput::text(hit));
        }
        let available: Vec<Value> = discover_skills(Some(&workspace)).into_iter().map(|s| Value::String(s.name)).collect();
        Ok(ToolOutput::text(format!("Skill '{skill_name}' not found. Available: {}", crate::pystr::py_repr(&Value::Array(available)))))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Edge cases for the `---` frontmatter splitters: backtracking inside
    /// whitespace runs, CRLF, missing closers, trailing text, empty blocks.
    pub(crate) const FRONTMATTER_CASES: &[&str] = &[
        "---\nname: a\n---\nbody\n",
        "---\nname: a\n---\n",
        "---\n\n---\nbody",
        "---\n---\nbody",
        "---  \n \n name: a\n---  \n\n  body  \n",
        "---\nname: a\n---\t\n\t\nbody\n---\nmore\n",
        "---\r\nname: a\r\n---\r\nbody\r\n",
        "--- \nx: 1\n--- trailing\n---\nbody",
        "no frontmatter\n",
        "  ---\nname: a\n---\nbody",
        "---\nname: a\n",
        "---\n",
        "",
        "---\na: |\n  ---\n  x\n---\n\n\nbody\n\n",
    ];

    #[test]
    fn split_frontmatter_matches_v2_regex() {
        let oracle = regex::Regex::new(r"(?s)\A---\s*\n(.*?)\n---\s*\n(.*)\z").unwrap();
        let big = format!("---\nname: a\ndescription: d\n---\n{}", "line of body text\n".repeat(20_000));
        for text in FRONTMATTER_CASES.iter().copied().chain([big.as_str()]) {
            let want = oracle.captures(text).map(|c| (c[1].to_string(), c[2].trim().to_string()));
            assert_eq!(split_frontmatter(text), want, "{text:?}");
        }
    }

    #[test]
    fn lenient_and_strict_frontmatter() {
        let t = "---\nname: x\ndescription: Renders clips. Typical jobs: teaser\n---\nbody\n";
        let (m, b) = parse_frontmatter(t);
        assert_eq!(m["description"], "Renders clips. Typical jobs: teaser");
        assert_eq!(b, "body");
        assert!(matches!(parse_frontmatter_strict(t), StrictFrontmatter::YamlError(_)));
        let (m, b) = parse_frontmatter("no fm\n");
        assert!(m.is_empty());
        assert_eq!(b, "no fm");
    }

    /// Discovery runs every turn; a broken skill file is reported once per
    /// version, with its path so the user can fix it.
    #[test]
    fn invalid_frontmatter_is_reported_once_per_file_version() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("SKILL.md");
        let broken = "---\nname: x\ndescription: Check prod in one pass: health, stats\ntags: [a: b\n---\nbody\n";
        assert_eq!(frontmatter_warning(&path, broken).as_deref().map(|w| w.contains(&path.display().to_string())), Some(true));
        assert_eq!(frontmatter_warning(&path, broken), None, "the same version is reported once");
        let copy = d.path().join("worktree").join("SKILL.md");
        assert_eq!(frontmatter_warning(&copy, broken), None, "a worktree's copy of the same file is not reported again");
        let edited = broken.replace("stats", "usage stats");
        assert!(frontmatter_warning(&path, &edited).is_some(), "an edit that is still broken is reported again");
        assert_eq!(frontmatter_warning(&path, "---\nname: x\ndescription: fine\n---\nbody\n"), None);
    }

    /// The most common hand-written slip: an unquoted value holding `: `
    /// (gatherplay's `deploy` skill). It reads exactly as if quoted, other
    /// keys keep their YAML types, and nothing is reported.
    #[test]
    fn an_unquoted_colon_in_a_value_reads_exactly_and_quietly() {
        let d = tempfile::tempdir().unwrap();
        let path = d.path().join("SKILL.md");
        // gatherplay's `deploy` description, verbatim.
        let description = "Ship the current main to gatherplay.games safely: local checks, commit, push, wait for CI and CD, check that nobody is mid-game, upgrade the host, verify, then bring the Discord community along (new game tags, #games, server icon, announcements). Use when the user says \"deploy\", \"deploy lại\", \"commit và deploy\", \"đẩy lên prod\", \"ship it\", \"release to prod\", or asks to put a change live.";
        let text = format!("---\nname: deploy\ndescription: {description}\nallowed-tools: [shell, read]\ndisable-model-invocation: false\n---\n# deploy\n");
        let text = text.as_str();
        let (meta, body) = parse_lenient(text, Some(&path)).unwrap();
        assert_eq!(meta["description"], description);
        assert_eq!(meta["allowed-tools"], serde_json::json!(["shell", "read"]));
        assert_eq!(meta["disable-model-invocation"], Value::Bool(false));
        assert_eq!(body, "# deploy");
        assert_eq!(frontmatter_warning(&path, text), None, "a repaired file is not reported");
        assert!(matches!(parse_frontmatter_strict(text), StrictFrontmatter::YamlError(_)), "saving still requires standard YAML");
    }

    /// A byte-order mark, or a closing `---` with no newline after it, used to
    /// hide the whole frontmatter (no name, no description).
    #[test]
    fn a_bom_or_a_closing_fence_at_the_end_keeps_the_frontmatter() {
        let (meta, body) = parse_frontmatter("\u{feff}---\nname: a\ndescription: d\n---\nbody\n");
        assert_eq!((meta["name"].as_str(), body.as_str()), (Some("a"), "body"));
        let (meta, body) = parse_frontmatter("---\nname: a\ndescription: d\n---");
        assert_eq!((meta["description"].as_str(), body.as_str()), (Some("d"), ""));
        assert!(matches!(parse_frontmatter_strict("\u{feff}---\nname: a\n---\nbody"), StrictFrontmatter::Mapping(m, _) if m["name"] == "a"));
    }

    /// Settings lists a repairable skill as valid, with a lint note; a skill
    /// that no repair reads is still an error.
    #[test]
    fn checked_frontmatter_lints_a_repairable_skill_and_rejects_a_broken_one() {
        let ok = check_frontmatter("---\nname: x\ndescription: One pass: health, stats\n---\nbody\n").unwrap();
        assert_eq!(ok.0["description"], "One pass: health, stats");
        assert!(ok.2.as_deref().is_some_and(|w| w.contains("quote")), "{:?}", ok.2);
        let clean = check_frontmatter("---\nname: x\ndescription: fine\n---\nbody\n").unwrap();
        assert_eq!(clean.2, None);
        assert!(check_frontmatter("---\nname: x\ntags: [a: b\n---\nbody\n").is_err());
    }

    #[test]
    fn loaded_skills_scan() {
        let a = appv3_providers::AssistantMessage { tool_calls: Some(vec![appv3_providers::ToolCall::new("c1", "skill", r#"{"skill_name":"foo"}"#)]), ..Default::default() };
        let msgs = vec![ChatMessage::Assistant(a), ChatMessage::tool("c1", Some("skill".into()), "BODY")];
        assert_eq!(loaded_from_messages(&msgs).get("foo").map(String::as_str), Some("BODY"));
    }

    /// A plugin root holding `skills/release-notes/SKILL.md`.
    fn plugin_with_skill(root: &Path) -> Arc<PluginSkills> {
        let dir = root.join("skills").join("release-notes");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), "---\nname: release-notes\ndescription: Write release notes\n---\nRun ${PLUGIN_ROOT}/bin/notes; cache in ${PLUGIN_DATA}.\n").unwrap();
        Arc::new(PluginSkills { plugin: "changelog-tools".into(), root: root.to_path_buf(), data_dir: root.join("data"), skills: vec![("release-notes".into(), dir)] })
    }

    #[test]
    fn plugin_skills_are_listed_under_the_plugin_name() {
        let d = tempfile::tempdir().unwrap();
        let user = d.path().join("user");
        std::fs::create_dir_all(user.join("release-notes")).unwrap();
        std::fs::write(user.join("release-notes/SKILL.md"), "---\nname: release-notes\ndescription: Mine\n---\nbody\n").unwrap();
        let plugin = plugin_with_skill(&d.path().join("plugin"));
        let skills = discover_in(&[user], &[plugin], None);
        let names: Vec<(&str, &str)> = skills.iter().map(|s| (s.name.as_str(), s.description.as_str())).collect();
        assert_eq!(names, [("release-notes", "Mine"), ("changelog-tools/release-notes", "Write release notes")], "no clash with a user skill of the same folder name");
        assert_eq!(skills[1].file, Path::new("skills").join("release-notes").join("SKILL.md").display().to_string());
    }

    #[tokio::test]
    async fn a_plugin_skill_loads_by_its_full_name_with_plugin_paths_filled_in() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().join("plugin");
        let plugin = plugin_with_skill(&root);
        let hit = find_skill(&[], std::slice::from_ref(&plugin), "changelog-tools/release-notes", None).await.unwrap().unwrap();
        assert!(hit.text.contains(&format!("Run {}/bin/notes; cache in {}.", root.display(), root.join("data").display())), "{}", hit.text);
    }

    /// Plugin skills name each other by folder ("use the **release-notes** skill"),
    /// so a bare name falls back to the one plugin skill with that folder.
    #[tokio::test]
    async fn a_bare_name_loads_the_only_plugin_skill_with_that_folder() {
        let d = tempfile::tempdir().unwrap();
        let plugin = plugin_with_skill(&d.path().join("plugin"));
        let hit = find_skill(&[], std::slice::from_ref(&plugin), "release-notes", None).await.unwrap().unwrap();
        assert_eq!(hit.name, "changelog-tools/release-notes");

        let user = d.path().join("user");
        std::fs::create_dir_all(user.join("release-notes")).unwrap();
        std::fs::write(user.join("release-notes/SKILL.md"), "---\nname: release-notes\ndescription: Mine\n---\nmine\n").unwrap();
        let hit = find_skill(std::slice::from_ref(&user), std::slice::from_ref(&plugin), "release-notes", None).await.unwrap().unwrap();
        assert!(hit.text.ends_with("mine"), "a user skill of that name wins: {}", hit.text);

        let other = plugin_with_skill(&d.path().join("other"));
        let other = Arc::new(PluginSkills { plugin: "other-tools".into(), ..(*other).clone() });
        assert!(find_skill(&[], &[plugin, other], "release-notes", None).await.unwrap().is_none(), "two plugins with that folder: the bare name is ambiguous");
    }

    /// `disable-model-invocation: true` (Agent Skills, Claude Code, Cursor):
    /// the user runs the skill as a slash command; the model is not offered it.
    #[tokio::test]
    async fn a_skill_that_disables_model_invocation_is_not_listed_for_the_model_but_still_loads() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path().to_path_buf();
        for (name, extra) in [("shown", ""), ("hidden", "disable-model-invocation: true\n"), ("broken-yaml", "disable-model-invocation: true\nnote: a: b\n")] {
            std::fs::create_dir_all(root.join(name)).unwrap();
            std::fs::write(root.join(name).join("SKILL.md"), format!("---\nname: {name}\ndescription: The {name} skill\n{extra}---\nbody\n")).unwrap();
        }
        let skills = discover_in(std::slice::from_ref(&root), &[], None);
        let invocable: Vec<(&str, bool)> = skills.iter().map(|s| (s.name.as_str(), s.model_invocable)).collect();
        assert_eq!(invocable, [("broken-yaml", false), ("hidden", false), ("shown", true)], "the lenient fallback reads the flag too");
        let list = skill_list(skills, false);
        assert!(list.contains("**shown**") && !list.contains("hidden") && !list.contains("broken-yaml"), "{list}");
        assert!(find_skill(std::slice::from_ref(&root), &[], "hidden", None).await.unwrap().is_some());
    }

    #[test]
    fn project_skills_only_from_agents_dir() {
        let d = tempfile::tempdir().unwrap();
        let ws = d.path();
        for (dir, name) in [(".openagentd/skills", "a"), (".opencode/skills", "b"), (".agents/skills", "c")] {
            let p = ws.join(dir).join(name);
            std::fs::create_dir_all(&p).unwrap();
            std::fs::write(p.join("SKILL.md"), format!("---\nname: {name}\ndescription: d\n---\nbody\n")).unwrap();
        }
        let names: Vec<String> = discover_in(&project_roots(ws), &[], Some(ws)).into_iter().map(|s| s.name).collect();
        assert_eq!(names, vec!["c".to_string()]);
        assert!(skill_roots(None).iter().all(|r| !r.to_string_lossy().contains("opencode")));
    }

    #[test]
    fn bundled_files_match_data_dir() {
        fn walk(root: &Path, dir: &Path, out: &mut Vec<String>) {
            for e in std::fs::read_dir(dir).unwrap().flatten() {
                let p = e.path();
                if p.is_dir() {
                    walk(root, &p, out);
                } else {
                    out.push(p.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"));
                }
            }
        }
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("data/builtin_skills");
        let mut on_disk = vec![];
        walk(&root, &root, &mut on_disk);
        on_disk.sort();
        let mut listed: Vec<String> = BUNDLED.iter().map(|(p, _)| p.to_string()).filter(|p| !BUNDLED_EXTERNAL.contains(&p.as_str())).collect();
        listed.sort();
        assert_eq!(on_disk, listed, "every file under data/builtin_skills must be listed in BUNDLED");
    }

    #[test]
    fn bundled_skills_parse_and_index_their_references() {
        let link = regex::Regex::new(r"\{SKILL_DIR\}/([A-Za-z0-9_./-]+[A-Za-z0-9_-])").unwrap();
        for (rel, body) in BUNDLED.iter().filter(|(p, _)| p.ends_with("/SKILL.md")) {
            let skill = rel.trim_end_matches("/SKILL.md");
            match parse_frontmatter_strict(body) {
                StrictFrontmatter::Mapping(meta, rest) => {
                    assert_eq!(meta.get("name").and_then(Value::as_str), Some(skill), "{rel}: frontmatter name");
                    assert!(meta.get("description").and_then(Value::as_str).is_some_and(|d| !d.trim().is_empty()), "{rel}: description");
                    assert!(!rest.is_empty(), "{rel}: body");
                }
                _ => panic!("{rel}: frontmatter must be a strict YAML mapping"),
            }
            let prefix = format!("{skill}/");
            let mut files: Vec<&str> = BUNDLED.iter().filter_map(|(p, _)| p.strip_prefix(prefix.as_str())).filter(|p| *p != "SKILL.md").collect();
            files.sort();
            let mut linked: Vec<&str> = link.captures_iter(body).map(|c| c.get(1).unwrap().as_str()).collect();
            linked.sort();
            linked.dedup();
            assert_eq!(linked, files, "{rel} must link every bundled reference, and only those");
        }
    }

    #[test]
    fn bundled_references_have_no_render_tokens() {
        // Only SKILL.md goes through `render_tokens`; references are opened with
        // `read`, so path tokens would stay literal. (`{SKILL_DIR}` is allowed:
        // the skills reference documents it for skill authors.)
        for (rel, body) in BUNDLED.iter().filter(|(p, _)| p.ends_with(".md") && !p.ends_with("/SKILL.md")) {
            for t in ["OPENAGENTD_CONFIG_DIR", "AGENTS_DIR", "SKILLS_DIR"] {
                assert!(!body.contains(&format!("{{{t}}}")), "{rel}: `{{{t}}}` is not rendered in references");
            }
        }
    }

    #[test]
    fn materialize_writes_bundle_and_prunes_stale_entries() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        std::fs::create_dir_all(root.join("skill-installer")).unwrap();
        std::fs::write(root.join("skill-installer/SKILL.md"), "old").unwrap();
        std::fs::create_dir_all(root.join("a/references")).unwrap();
        std::fs::write(root.join("a/references/gone.md"), "old").unwrap();
        std::fs::write(root.join("a/SKILL.md"), "stale").unwrap();
        materialize(root, &[("a/SKILL.md", "new"), ("a/references/x.md", "x")]);
        assert_eq!(std::fs::read_to_string(root.join("a/SKILL.md")).unwrap(), "new");
        assert_eq!(std::fs::read_to_string(root.join("a/references/x.md")).unwrap(), "x");
        assert!(!root.join("skill-installer").exists());
        assert!(!root.join("a/references/gone.md").exists());
    }
}
