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
    pub skipped: Vec<Skipped>,
}

impl Loaded {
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

/// [`load`] from the app's own folders and checks.
pub fn load_live(workspace: Option<&str>) -> Loaded {
    let global = global_dir();
    let plugins = plugin_agents();
    load(&Roots { project: project_dir(workspace), global: &global, plugins: &plugins }, &Env::live())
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
    Loaded { profiles: resolve(found), skipped }
}

/// The winner of each name, with what it overrides and the plugin clash
/// warnings. `found` is in precedence order, so the first of a name wins and
/// the first of another source after it is the nearest one it overrides.
fn resolve(found: Vec<Profile>) -> Vec<Profile> {
    let mut winners: BTreeMap<String, Profile> = BTreeMap::new();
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
    }
    let mut out: Vec<Profile> = winners.into_values().collect();
    for p in &mut out {
        p.is_default = p.name == DEFAULT_NAME;
    }
    out.sort_by(|a, b| b.is_default.cmp(&a.is_default).then_with(|| a.name.cmp(&b.name)));
    out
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

/// The profile named `name` as it stands now, for a session that starts as
/// it: the file's profile, or the virtual default for [`DEFAULT_NAME`].
pub fn resolve_copy(workspace: Option<&str>, name: &str) -> Option<ProfileCopy> {
    match load_live(workspace).find(name) {
        Some(p) => Some(ProfileCopy::from(p)),
        None if name == DEFAULT_NAME => Some(ProfileCopy::virtual_default()),
        None => None,
    }
}

/// The instructions of the default agent: the body of `openagentd.md`, or
/// nothing while there is no such file.
pub fn default_body() -> String {
    resolve_copy(None, DEFAULT_NAME).map(|c| c.body).unwrap_or_default()
}

/// The instructions of the file as shipped, for tests of the whole prompt.
pub fn shipped_default_body() -> String {
    crate::loader::split_frontmatter(DEFAULT_PROFILE).map(|(_, body, _)| body.trim().to_string()).unwrap_or_default()
}
