//! Agent profiles: Markdown files that name an agent, say what it is for,
//! limit what it gets, and carry its instructions.
//!
//! A profile is a `*.md` file with a YAML header and a body (the common
//! agent-file format), found in three places: the project's
//! `.agents/agents/`, the global `<config dir>/agents/`, and the `agents/`
//! folder of each plugin. For one name the nearest wins: project, then
//! global, then plugin; between two plugins the one whose name sorts first
//! wins, and its profile says so in a warning. [`load`] returns the winners.
//!
//! A file written for another app loads when it can: field aliases are read
//! (`parse`), a tool or a model this app lacks is dropped with a warning,
//! and a connector given as a whole server definition is ignored, because a
//! downloaded file must not start a program. A file that cannot be a
//! profile at all (no header, no description, a bad name) is skipped and
//! listed in [`Loaded::skipped`].
//!
//! Nothing here keeps a profile in memory: files are read when asked, and a
//! session keeps its own copy of the profile it started with ([`ProfileCopy`]).
//! Writing goes through [`store`]: only the canonical header keys are
//! written, and project paths stay inside the validated workspace.

mod default;
mod parse;
mod store;
#[cfg(test)]
mod tests;

pub use default::{ensure_default_file, DEFAULT_PROFILE};
pub use store::{delete, save, ProfileInput, Scope};

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// The default agent's profile name: `openagentd.md`, or a virtual profile
/// with no instructions while no such file exists.
pub const DEFAULT_NAME: &str = "openagentd";

/// The pre-v4 agent file, which is not a profile.
const FORMER_AGENT_FILE: &str = "code.md";

/// Largest profile file read.
pub const MAX_FILE_BYTES: u64 = 128 * 1024;

/// Where a profile file lives; the order is the precedence, nearest first.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    Project,
    Global,
    Plugin,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Project => "project",
            Source::Global => "global",
            Source::Plugin => "plugin",
        }
    }
}

/// One profile as its file says it, after aliases, tool and model checks.
#[derive(Debug, Clone, PartialEq)]
pub struct Profile {
    pub name: String,
    pub description: String,
    pub source: Source,
    /// The plugin that ships it, for [`Source::Plugin`].
    pub plugin: Option<String>,
    pub path: PathBuf,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    /// This app's tool names; `None` means every tool.
    pub tools: Option<Vec<String>>,
    pub disallowed_tools: Vec<String>,
    pub skills: Vec<String>,
    /// Connector (MCP server) names; `None` means every connector.
    pub connectors: Option<Vec<String>>,
    /// The user may start a session as this profile.
    pub user_invocable: bool,
    /// An agent may start it with `team`.
    pub model_invocable: bool,
    pub instructions: String,
    /// The nearest lower source that has a profile of this name.
    pub overrides: Option<Source>,
    pub is_default: bool,
    pub warnings: Vec<String>,
}

impl Profile {
    /// The profile as the API sends it.
    pub fn to_json(&self) -> serde_json::Value {
        let mut m = serde_json::json!({
            "name": self.name,
            "description": self.description,
            "source": self.source.as_str(),
            "path": self.path.display().to_string(),
            "tools": self.tools,
            "disallowed_tools": self.disallowed_tools,
            "skills": self.skills,
            "connectors": self.connectors,
            "user_invocable": self.user_invocable,
            "model_invocable": self.model_invocable,
            "instructions": self.instructions,
            "is_default": self.is_default,
            "warnings": self.warnings,
        });
        let o = m.as_object_mut().expect("an object");
        let mut put = |k: &str, v: Option<&str>| {
            if let Some(v) = v {
                o.insert(k.into(), v.into());
            }
        };
        put("plugin", self.plugin.as_deref());
        put("model", self.model.as_deref());
        put("thinking_level", self.thinking_level.as_deref());
        put("overrides", self.overrides.map(Source::as_str));
        m
    }
}

/// A file that could not become a profile, and why.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Skipped {
    pub path: PathBuf,
    pub reason: String,
}

/// What [`load`] found.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Loaded {
    /// The profile each name resolves to, the default first, then by name.
    pub profiles: Vec<Profile>,
    /// The profiles a nearer one of the same name hides, in the same order.
    pub shadowed: Vec<Profile>,
    pub skipped: Vec<Skipped>,
}

impl Loaded {
    /// The `GET /api/agent-profiles` body: every profile, the ones a nearer
    /// profile hides included, and the files that were skipped.
    pub fn to_json(&self) -> serde_json::Value {
        let mut all: Vec<&Profile> = self.profiles.iter().chain(self.shadowed.iter()).collect();
        all.sort_by(|a, b| b.is_default.cmp(&a.is_default).then_with(|| a.name.cmp(&b.name)).then(a.source.cmp(&b.source)));
        serde_json::json!({
            "profiles": all.iter().map(|p| p.to_json()).collect::<Vec<_>>(),
            "skipped": self.skipped.iter().map(|s| serde_json::json!({"path": s.path.display().to_string(), "reason": s.reason})).collect::<Vec<_>>(),
        })
    }

    pub fn find(&self, name: &str) -> Option<&Profile> {
        self.profiles.iter().find(|p| p.name == name)
    }
}

/// The profile files of one running plugin (a kernel contribution, like
/// `skills::PluginSkills`).
#[derive(Debug, Clone)]
pub struct PluginAgents {
    pub plugin: String,
    pub files: Vec<PathBuf>,
}

/// The running plugins' profile files.
pub fn plugin_agents() -> Vec<Arc<PluginAgents>> {
    appv3_kernel::global().contributions::<PluginAgents>()
}

/// The folders profiles are read from.
pub struct Roots<'a> {
    /// `<workspace>/.agents/agents`.
    pub project: Option<PathBuf>,
    /// `<config dir>/agents`.
    pub global: &'a Path,
    pub plugins: &'a [Arc<PluginAgents>],
}

/// What a profile is checked against: this app's tools and models.
pub struct Env {
    pub tools: Vec<&'static str>,
    pub known_model: fn(&str) -> bool,
}

impl Env {
    pub fn live() -> Self {
        Env { tools: crate::tool_registry::TOOLS.iter().map(|e| e.name).collect(), known_model: model_is_known }
    }
}

/// Whether `model` is `<provider>:<model>` of a provider this app has.
/// Which models a provider serves is its own list, so the name is not
/// checked past that.
pub fn model_is_known(model: &str) -> bool {
    model.split_once(':').is_some_and(|(provider, name)| !name.trim().is_empty() && appv3_providers::catalog::find(provider).is_some())
}

/// The global profiles folder.
pub fn global_dir() -> PathBuf {
    appv3_core::settings().agents_dir.clone()
}

/// `<workspace>/.agents/agents` of a workspace that passes
/// `manager::validate_workspace`; `None` for none, a chat folder or an
/// invalid one.
pub fn project_dir(workspace: Option<&str>) -> Option<PathBuf> {
    let ws = workspace.map(str::trim).filter(|w| !w.is_empty())?;
    let resolved = PathBuf::from(crate::manager::validate_workspace(ws, true).ok()?);
    if appv3_core::settings().is_chat_workspace(Some(&resolved)) {
        return None;
    }
    Some(resolved.join(".agents").join("agents"))
}

/// [`load`] from the app's own folders and checks. Without an
/// `openagentd.md` the default agent is still listed, with no instructions,
/// since that is what a default session then runs.
pub fn load_live(workspace: Option<&str>) -> Loaded {
    let global = global_dir();
    let plugins = plugin_agents();
    let mut loaded = load(&Roots { project: project_dir(workspace), global: &global, plugins: &plugins }, &Env::live());
    if loaded.find(DEFAULT_NAME).is_none() {
        loaded.profiles.insert(0, virtual_default_profile(&global));
    }
    loaded
}

/// The default profile while no `openagentd.md` exists: the shipped file's
/// header with no instructions, at the path a save would write.
fn virtual_default_profile(global: &Path) -> Profile {
    let path = global.join(format!("{DEFAULT_NAME}.md"));
    let mut p = parse::parse_text(DEFAULT_PROFILE, DEFAULT_NAME, &path, Source::Global, None, &Env::live()).expect("the shipped default profile parses");
    p.instructions.clear();
    p.is_default = true;
    p
}

fn markdown_files(dir: &Path) -> Vec<PathBuf> {
    let Ok(rd) = std::fs::read_dir(dir) else { return vec![] };
    let mut files: Vec<PathBuf> = rd
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("md")) && p.is_file())
        .filter(|p| p.file_name().and_then(|n| n.to_str()).is_some_and(|n| !n.starts_with('.') && !n.eq_ignore_ascii_case("readme.md")))
        .collect();
    files.sort();
    files
}

/// Read every profile in `roots`, and keep the nearest of each name.
pub fn load(roots: &Roots, env: &Env) -> Loaded {
    let mut skipped = vec![];
    let mut read = |path: &Path, source: Source, plugin: Option<&str>| match parse::parse_file(path, source, plugin, env) {
        Ok(p) => Some(p),
        Err(reason) => {
            tracing::warn!("agent_profile_skipped path={} reason={}", path.display(), reason);
            skipped.push(Skipped { path: path.to_path_buf(), reason });
            None
        }
    };
    let mut found: Vec<Profile> = vec![];
    if let Some(dir) = &roots.project {
        found.extend(markdown_files(dir).iter().filter_map(|f| read(f, Source::Project, None)));
    }
    found.extend(markdown_files(roots.global).iter().filter(|f| !f.file_name().is_some_and(|n| n == FORMER_AGENT_FILE)).filter_map(|f| read(f, Source::Global, None)));
    let mut plugins: Vec<&Arc<PluginAgents>> = roots.plugins.iter().collect();
    plugins.sort_by(|a, b| a.plugin.cmp(&b.plugin));
    for p in plugins {
        let mut files = p.files.clone();
        files.sort();
        found.extend(files.iter().filter_map(|f| read(f, Source::Plugin, Some(&p.plugin))));
    }
    let (profiles, shadowed) = resolve(found);
    Loaded { profiles, shadowed, skipped }
}

/// The winner of each name, with what it overrides and the plugin clash
/// warnings, and the profiles the winners hide. `found` is in precedence
/// order, so the first of a name wins and the first of another source after
/// it is the nearest one it overrides.
fn resolve(found: Vec<Profile>) -> (Vec<Profile>, Vec<Profile>) {
    let mut winners: BTreeMap<String, Profile> = BTreeMap::new();
    let mut hidden = vec![];
    for p in found {
        let Some(w) = winners.get_mut(&p.name) else {
            winners.insert(p.name.clone(), p);
            continue;
        };
        if p.source != w.source && w.overrides.is_none() {
            w.overrides = Some(p.source);
        }
        if w.source == Source::Plugin && p.source == Source::Plugin {
            w.warnings.push(format!("plugin {} ships a profile of the same name; plugin {}'s is used", p.plugin.as_deref().unwrap_or("?"), w.plugin.as_deref().unwrap_or("?")));
        }
        hidden.push(p);
    }
    let mut out: Vec<Profile> = winners.into_values().collect();
    let order = |a: &Profile, b: &Profile| b.is_default.cmp(&a.is_default).then_with(|| a.name.cmp(&b.name));
    for p in out.iter_mut().chain(hidden.iter_mut()) {
        p.is_default = p.name == DEFAULT_NAME;
    }
    out.sort_by(order);
    hidden.sort_by(|a, b| order(a, b).then(a.source.cmp(&b.source)));
    (out, hidden)
}

/// What a session keeps of the profile it started with. Stored with the
/// session row, so a later edit of the file changes only new sessions.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ProfileCopy {
    pub name: String,
    /// The instructions, added after the built-in rules.
    #[serde(default)]
    pub body: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tools: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub disallowed_tools: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub skills: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connectors: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thinking_level: Option<String>,
}

impl From<&Profile> for ProfileCopy {
    fn from(p: &Profile) -> Self {
        ProfileCopy {
            name: p.name.clone(),
            body: p.instructions.clone(),
            tools: p.tools.clone(),
            disallowed_tools: p.disallowed_tools.clone(),
            skills: p.skills.clone(),
            connectors: p.connectors.clone(),
            model: p.model.clone(),
            thinking_level: p.thinking_level.clone(),
        }
    }
}

impl ProfileCopy {
    /// The default agent with no instructions, used while no `openagentd.md`
    /// exists.
    pub fn virtual_default() -> Self {
        ProfileCopy { name: DEFAULT_NAME.into(), ..Default::default() }
    }

    /// Whether the session may use tool `name`.
    pub fn allows_tool(&self, name: &str) -> bool {
        self.tools.as_ref().is_none_or(|t| t.iter().any(|n| n == name)) && !self.disallowed_tools.iter().any(|n| n == name)
    }
}

/// Who starts a session: a person on the New session screen, or an agent
/// with `team`. Each may start only the profiles that allow it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartedBy {
    User,
    Agent,
}

/// The copy a new session of profile `name` keeps: the file as it stands
/// now (or the virtual default for [`DEFAULT_NAME`]), with the skills it
/// lists loaded in full after its instructions. A skill that cannot be found
/// is left out and logged.
pub async fn start_copy(workspace: Option<&str>, name: &str, by: StartedBy) -> Result<ProfileCopy, String> {
    let loaded = load_live(workspace);
    let mut copy = match loaded.find(name) {
        Some(p) if by == StartedBy::User && !p.user_invocable => return Err(format!("The agent `{name}` is not for starting a session by hand.")),
        Some(p) if by == StartedBy::Agent && !p.model_invocable => return Err(format!("The agent `{name}` cannot be started by another agent.")),
        Some(p) => ProfileCopy::from(p),
        None if name == DEFAULT_NAME => ProfileCopy::virtual_default(),
        None => return Err(format!("There is no agent named `{name}`.")),
    };
    let ws = workspace.map(str::trim).filter(|w| !w.is_empty()).map(Path::new);
    let mut blocks = vec![];
    for skill in &copy.skills {
        match crate::skills::invocation::profile_skill(skill, ws).await {
            Some((found, text)) => blocks.push(format!("<skill name=\"{found}\">\n{text}\n</skill>")),
            None => tracing::warn!("agent_profile_skill_missing profile={} skill={}", name, skill),
        }
    }
    if !blocks.is_empty() {
        let head = "These skills are loaded for you; follow them when their task comes up.";
        let sep = if copy.body.is_empty() { "" } else { "\n\n" };
        copy.body = format!("{}{sep}{head}\n\n{}", copy.body, blocks.join("\n\n"));
    }
    Ok(copy)
}

/// The instructions of the file as shipped, for tests of the whole prompt.
pub fn shipped_default_body() -> String {
    crate::loader::split_frontmatter(DEFAULT_PROFILE).map(|(_, body, _)| body.trim().to_string()).unwrap_or_default()
}
