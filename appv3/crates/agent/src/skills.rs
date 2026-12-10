//! Skill discovery + the `skill` tool.

pub mod actions;
pub mod frontmatter;
pub mod invocation;

use crate::tools::invalid_args;
use appv3_core::settings::settings;
use appv3_providers::ChatMessage;
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use async_trait::async_trait;
use frontmatter::try_parse_frontmatter_at;
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

/// Bundled read-only skill files (`<skill>/<path>` → content), compiled in
/// from `data/builtin_skills` and written under
/// [`appv3_tools::paths::builtin_skills_root`], where the agent reads them.
const BUNDLED: &[(&str, &str)] = &[
    ("self-healing/SKILL.md", include_str!("../data/builtin_skills/self-healing/SKILL.md")),
    ("self-healing/references/agent-settings.md", include_str!("../data/builtin_skills/self-healing/references/agent-settings.md")),
    ("self-healing/references/commands.md", include_str!("../data/builtin_skills/self-healing/references/commands.md")),
    ("self-healing/references/mcp.md", include_str!("../data/builtin_skills/self-healing/references/mcp.md")),
    ("self-healing/references/plugins.md", include_str!("../data/builtin_skills/self-healing/references/plugins.md")),
    ("self-healing/references/skills.md", include_str!("../data/builtin_skills/self-healing/references/skills.md")),
    ("self-healing/references/workspace-groups.md", include_str!("../data/builtin_skills/self-healing/references/workspace-groups.md")),
    ("self-healing/references/workspaces.md", include_str!("../data/builtin_skills/self-healing/references/workspaces.md")),
    ("self-healing/references/openagentd.d.ts", appv3_jsplugin::TYPES),
];

/// Bundled files whose source is not under `data/builtin_skills`.
#[cfg(test)]
const BUNDLED_EXTERNAL: &[&str] = &["self-healing/references/openagentd.d.ts"];

/// Bundled read-only skills, materialised once under the cache dir.
pub fn builtin_skills_dir() -> PathBuf {
    static DIR: OnceLock<PathBuf> = OnceLock::new();
    DIR.get_or_init(|| {
        let dir = appv3_tools::paths::builtin_skills_root();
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
    appv3_tools::paths::resolve(p)
}

/// The project skill root. `.agents/` is the only project folder read;
/// `.openagentd/skills` and `.opencode/skills` are not.
fn project_roots(workspace: &Path) -> [PathBuf; 1] {
    [workspace.join(".agents/skills")]
}

/// The global root the `skills` CLI (`npx skills add -g -a universal`) writes:
/// `$XDG_CONFIG_HOME/agents/skills`, else `~/.config/agents/skills`.
pub fn universal_skills_dir() -> PathBuf {
    universal_skills_dir_in(std::env::var_os("XDG_CONFIG_HOME"), &home())
}

fn universal_skills_dir_in(xdg_config_home: Option<std::ffi::OsString>, home: &Path) -> PathBuf {
    // The XDG spec ignores a relative or empty value.
    let config = xdg_config_home.map(PathBuf::from).filter(|p| p.is_absolute()).unwrap_or_else(|| home.join(".config"));
    config.join("agents/skills")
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
    roots.push(universal_skills_dir());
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

/// Render the tokens in skill text.
pub fn render_tokens(text: &str, skill_dir: Option<&Path>, workspace: Option<&Path>) -> String {
    if text.is_empty() {
        return String::new();
    }
    let s = settings();
    let mut tokens: Vec<(&str, String)> = vec![("OPENAGENTD_CONFIG_DIR", s.config_dir.display().to_string()), ("SKILLS_DIR", s.skills_dir.display().to_string())];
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
    /// False when the frontmatter sets `user-invocable: false`: only the
    /// model loads it, and `/name` does not run it.
    pub user_invocable: bool,
    /// `argument-hint`, shown after the name in the composer's `/` menu.
    pub argument_hint: Option<String>,
    /// What `/name ` offers next, from the skill's "Commands" table ([`actions`]).
    pub actions: Vec<actions::SkillAction>,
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

/// `user-invocable: false` (Claude Code): `/name` does not run the skill.
fn user_invocable(meta: &Map<String, Value>) -> bool {
    match meta.get("user-invocable") {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => !s.eq_ignore_ascii_case("false"),
        _ => true,
    }
}

fn argument_hint(meta: &Map<String, Value>) -> Option<String> {
    meta_str(meta, "argument-hint").map(|h| h.trim().to_string()).filter(|h| !h.is_empty())
}

/// The names `arguments:` declares, in position order: a YAML list or a
/// space-separated string.
fn argument_names(meta: &Map<String, Value>) -> Vec<String> {
    match meta.get("arguments") {
        Some(Value::Array(items)) => items.iter().filter_map(Value::as_str).map(str::to_string).collect(),
        Some(Value::String(s)) => s.split_whitespace().map(str::to_string).collect(),
        _ => vec![],
    }
}

fn discover_in(roots: &[PathBuf], plugins: &[Arc<PluginSkills>], workspace: Option<&Path>) -> Vec<SkillInfo> {
    let mut skills: Vec<SkillInfo> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for c in candidates(roots, plugins) {
        let path = &c.path;
        let (name, description, model_invocable, user_invocable, argument_hint, actions) = match std::fs::read_to_string(path) {
            Ok(text) => match try_parse_frontmatter_at(&text, path) {
                Ok((meta, body)) => (
                    c.name(&meta),
                    c.render(&meta_str(&meta, "description").unwrap_or_default(), workspace),
                    !disables_model_invocation(&meta),
                    self::user_invocable(&meta),
                    self::argument_hint(&meta),
                    actions::parse_actions(&body),
                ),
                Err(e) => {
                    tracing::warn!("skill_discovery_skipped path={} error={}", path.display(), e);
                    (c.stem.clone(), String::new(), true, true, None, vec![])
                }
            },
            Err(e) => {
                tracing::warn!("skill_discovery_skipped path={} error={}", path.display(), e);
                (c.stem.clone(), String::new(), true, true, None, vec![])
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
            user_invocable,
            argument_hint,
            actions,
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
        "Load a skill's instructions. When a task matches a skill below, load it before starting the work, once: when it is already in the conversation, reuse it.",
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
        // A skill the user ran with `/name` was loaded by its hidden message.
        if let ChatMessage::User { content: Some(c), meta, .. } = m {
            if let Some(name) = meta.extra.as_ref().and_then(|e| e.get(invocation::SKILL_LOAD_EXTRA)).and_then(Value::as_str).filter(|n| !n.is_empty()) {
                // The first load holds the skill's text; a repeat is a short pointer to it.
                if !c.is_empty() && loaded.get(name).is_none_or(|t| t.is_empty()) {
                    loaded.insert(name.to_string(), c.clone());
                }
            }
        }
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
    Ok(load_candidate_with_meta(c, workspace, wanted).await?.map(|(_, found)| found))
}

/// [`load_candidate`], with the skill's frontmatter.
async fn load_candidate_with_meta(
    c: &Candidate,
    workspace: Option<&Path>,
    wanted: impl Fn(&str, &str) -> bool,
) -> Result<Option<(Map<String, Value>, Found)>, appv3_tools::ToolError> {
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
    let found = Found { name, stem: c.stem.clone(), text: format!("Skill directory: {dir_value}\n\n{rendered}") };
    Ok(Some((meta, found)))
}

pub struct SkillTool;

fn ctx_workspace(ctx: &ToolContext) -> PathBuf {
    ctx.paths.workspace_root.clone()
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
mod tests {
    use super::*;
    use frontmatter::{parse_frontmatter_strict, StrictFrontmatter};

    #[test]
    fn loaded_skills_scan() {
        let a = appv3_providers::AssistantMessage { tool_calls: Some(vec![appv3_providers::ToolCall::new("c1", "skill", r#"{"skill_name":"foo"}"#)]), ..Default::default() };
        let msgs = vec![ChatMessage::Assistant(a), ChatMessage::tool("c1", Some("skill".into()), "BODY")];
        assert_eq!(loaded_from_messages(&msgs).get("foo").map(String::as_str), Some("BODY"));
    }

    #[test]
    fn a_skill_run_with_a_slash_command_counts_as_loaded() {
        let mut note = ChatMessage::user("SKILL TEXT");
        note.meta_mut().extra = Some(Map::from_iter([(invocation::SKILL_LOAD_EXTRA.to_string(), json!("impeccable"))]));
        let mut again = ChatMessage::user("The user ran `/impeccable` again.");
        again.meta_mut().extra = note.meta().extra.clone();
        assert_eq!(loaded_from_messages(&[note, again]).get("impeccable").map(String::as_str), Some("SKILL TEXT"));
    }

    #[tokio::test]
    async fn a_plugin_skill_runs_by_its_menu_name() {
        let d = tempfile::tempdir().unwrap();
        let plugin = plugin_with_skill(&d.path().join("plugin"));
        let (name, args) = invocation::parse_slash_invocation("/changelog-tools:release-notes v2").unwrap();
        let hit = invocation::invoke_in(&[], std::slice::from_ref(&plugin), &name, &args, None).await.unwrap();
        assert_eq!(hit.name, "changelog-tools/release-notes");
        assert!(hit.text.starts_with("The user ran `/changelog-tools:release-notes`") && hit.text.ends_with("ARGUMENTS: v2"), "{}", hit.text);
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
    fn universal_root_follows_xdg_config_home() {
        let home = Path::new("/home/u");
        assert_eq!(universal_skills_dir_in(None, home), home.join(".config/agents/skills"));
        // `/xdg` is not absolute on Windows, which needs a drive.
        let xdg = std::env::temp_dir().join("xdg");
        assert_eq!(universal_skills_dir_in(Some(xdg.clone().into()), home), xdg.join("agents/skills"));
        // The XDG spec ignores a relative or empty value.
        assert_eq!(universal_skills_dir_in(Some("rel".into()), home), home.join(".config/agents/skills"));
        assert_eq!(universal_skills_dir_in(Some("".into()), home), home.join(".config/agents/skills"));
    }

    #[test]
    fn universal_root_sits_after_home_agents_before_builtin() {
        let roots = skill_roots(None);
        let at = |p: &Path| roots.iter().position(|r| r == p).unwrap_or_else(|| panic!("{p:?} missing from {roots:?}"));
        let universal = at(&universal_skills_dir());
        assert!(at(&home().join(".agents/skills")) < universal && universal < at(&builtin_skills_dir()), "{roots:?}");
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
            for t in ["OPENAGENTD_CONFIG_DIR", "SKILLS_DIR"] {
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
