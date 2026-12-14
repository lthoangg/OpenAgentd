//! Writing and deleting profile files for the Settings page.
//!
//! A save writes only the canonical header keys (so a field this app does
//! not take is not carried over), through a temporary file and a rename.
//! The project folder is `<workspace>/.agents/agents`: the workspace passes
//! `manager::validate_workspace`, a profile name cannot hold a path
//! separator, and the folder must resolve inside the workspace (a link out
//! of it is refused), as must the file.

use super::parse::{parse_file, valid_name, THINKING_LEVELS};
use super::{global_dir, project_dir, Env, Profile, Source};
use serde::Deserialize;
use std::path::{Path, PathBuf};

/// The user's choices on the edit page.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ProfileInput {
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub thinking_level: Option<String>,
    /// Absent or empty: every tool.
    #[serde(default)]
    pub tools: Option<Vec<String>>,
    #[serde(default)]
    pub disallowed_tools: Option<Vec<String>>,
    #[serde(default)]
    pub skills: Option<Vec<String>>,
    /// Absent: every connector. Empty: none.
    #[serde(default)]
    pub connectors: Option<Vec<String>>,
    #[serde(default)]
    pub user_invocable: Option<bool>,
    #[serde(default)]
    pub model_invocable: Option<bool>,
    #[serde(default)]
    pub instructions: Option<String>,
}

/// Where a saved profile goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Global,
    Project,
}

impl Scope {
    fn source(self) -> Source {
        match self {
            Scope::Global => Source::Global,
            Scope::Project => Source::Project,
        }
    }
}

/// A scalar for the header: plain when it reads back as the same text.
fn text(s: &str, in_list: bool) -> String {
    let first_letter = s.chars().next().is_some_and(char::is_alphabetic);
    let safe = |c: char| c.is_alphanumeric() || " ._/()+-:".contains(c) || (!in_list && c == ',');
    let reserved = ["true", "false", "null", "yes", "no", "on", "off", "y", "n"].contains(&s.to_ascii_lowercase().as_str());
    if first_letter && !reserved && s == s.trim() && s.chars().all(safe) && !s.contains(": ") && !s.ends_with(':') {
        s.to_string()
    } else {
        serde_json::to_string(s).unwrap_or_else(|_| "\"\"".into())
    }
}

fn list(items: &[String]) -> String {
    format!("[{}]", items.iter().map(|i| text(i, true)).collect::<Vec<_>>().join(", "))
}

fn render(name: &str, i: &ProfileInput) -> String {
    let mut head = vec![format!("name: {}", text(name, false)), format!("description: {}", text(i.description.trim(), false))];
    let some = |v: &Option<String>| v.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    if let Some(m) = some(&i.model) {
        head.push(format!("model: {}", text(&m, false)));
    }
    if let Some(t) = some(&i.thinking_level) {
        head.push(format!("thinking_level: {}", text(&t, false)));
    }
    if let Some(t) = i.tools.as_ref().filter(|t| !t.is_empty()) {
        head.push(format!("tools: {}", list(t)));
    }
    if let Some(t) = i.disallowed_tools.as_ref().filter(|t| !t.is_empty()) {
        head.push(format!("disallowed-tools: {}", list(t)));
    }
    if let Some(s) = i.skills.as_ref().filter(|s| !s.is_empty()) {
        head.push(format!("skills: {}", list(s)));
    }
    if let Some(c) = &i.connectors {
        head.push(format!("connectors: {}", list(c)));
    }
    if i.user_invocable == Some(false) {
        head.push("user-invocable: false".into());
    }
    if i.model_invocable == Some(false) {
        head.push("disable-model-invocation: true".into());
    }
    let body = i.instructions.as_deref().unwrap_or_default().trim();
    format!("---\n{}\n---\n{}\n", head.join("\n"), body)
}

/// The file in `dir` holding the profile `name`: `<name>.md`, or another
/// file whose header names it.
fn find_file(dir: &Path, name: &str, env: &Env) -> Option<PathBuf> {
    let direct = dir.join(format!("{name}.md"));
    if direct.is_file() {
        return Some(direct);
    }
    super::markdown_files(dir).into_iter().find(|f| parse_file(f, Source::Global, None, env).is_ok_and(|p| p.name == name))
}

fn inside(root: &Path, path: &Path) -> bool {
    appv3_tools::paths::resolve(path).starts_with(appv3_tools::paths::resolve(root))
}

/// Make `dir`, refusing one that leads outside `root`.
fn ensure_dir(dir: &Path, root: Option<&Path>) -> Result<(), String> {
    std::fs::create_dir_all(dir).map_err(|e| format!("cannot create {}: {e}", dir.display()))?;
    match root {
        Some(r) if !inside(r, dir) => Err("the agents folder leads outside the project".into()),
        _ => Ok(()),
    }
}

fn check(input: &ProfileInput, env: &Env) -> Result<(), String> {
    if !valid_name(&input.name) {
        return Err("The name takes lowercase letters, digits and -.".into());
    }
    if input.description.trim().is_empty() {
        return Err("A description is required: it says what the agent is for.".into());
    }
    let tools = input.tools.iter().chain(input.disallowed_tools.iter()).flatten();
    if let Some(t) = tools.into_iter().find(|t| !env.tools.contains(&t.as_str())) {
        return Err(format!("`{t}` is not a tool."));
    }
    if let Some(t) = input.thinking_level.as_deref().map(str::trim).filter(|t| !t.is_empty()) {
        if !THINKING_LEVELS.contains(&t) {
            return Err(format!("`{t}` is not a thinking level."));
        }
    }
    Ok(())
}

/// Write `input` into `dir`. `previous_name` is the profile being edited or
/// renamed; its file goes once the new one is written.
pub(super) fn save_in(dir: &Path, root: Option<&Path>, source: Source, previous_name: Option<&str>, input: &ProfileInput, env: &Env) -> Result<Profile, String> {
    check(input, env)?;
    let name = input.name.as_str();
    ensure_dir(dir, root)?;
    let previous =
        previous_name.filter(|p| !p.is_empty() && *p != name).map(|p| find_file(dir, p, env).ok_or_else(|| format!("There is no profile `{p}` to rename."))).transpose()?;
    let target = match find_file(dir, name, env) {
        Some(existing) if previous_name.is_some_and(|p| p == name) => existing,
        Some(_) => return Err(format!("A profile named `{name}` already exists here.")),
        None => dir.join(format!("{name}.md")),
    };
    if target.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) || root.is_some_and(|r| !inside(r, &target)) {
        return Err("That file is a link; it is not written.".into());
    }
    let tmp = dir.join(format!(".{name}.md.tmp"));
    std::fs::write(&tmp, render(name, input)).and_then(|_| std::fs::rename(&tmp, &target)).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("cannot write {}: {e}", target.display())
    })?;
    if let Some(old) = previous.filter(|old| *old != target) {
        std::fs::remove_file(&old).map_err(|e| format!("saved, but cannot remove {}: {e}", old.display()))?;
    }
    parse_file(&target, source, None, env)
}

/// Delete the profile `name` from `dir`.
pub(super) fn delete_in(dir: &Path, root: Option<&Path>, name: &str, env: &Env) -> Result<(), String> {
    let file = find_file(dir, name, env).ok_or_else(|| format!("There is no profile `{name}` here."))?;
    if root.is_some_and(|r| !inside(r, &file)) {
        return Err("That file is a link; it is not removed.".into());
    }
    std::fs::remove_file(&file).map_err(|e| format!("cannot remove {}: {e}", file.display()))
}

/// The folder of `scope`, and the root it must stay inside.
fn target(scope: Scope, workspace: Option<&str>) -> Result<(PathBuf, Option<PathBuf>), String> {
    match scope {
        Scope::Global => Ok((global_dir(), None)),
        Scope::Project => {
            let dir = project_dir(workspace).ok_or("A project profile needs a workspace folder.")?;
            let root = dir.parent().and_then(Path::parent).map(Path::to_path_buf);
            Ok((dir, root))
        }
    }
}

/// Save a profile for the Settings page; returns it as the file now reads.
pub fn save(scope: Scope, workspace: Option<&str>, previous_name: Option<&str>, input: &ProfileInput) -> Result<Profile, String> {
    let (dir, root) = target(scope, workspace)?;
    save_in(&dir, root.as_deref(), scope.source(), previous_name, input, &Env::live())
}

/// Delete a profile's file.
pub fn delete(scope: Scope, workspace: Option<&str>, name: &str) -> Result<(), String> {
    let (dir, root) = target(scope, workspace)?;
    delete_in(&dir, root.as_deref(), name, &Env::live())
}
