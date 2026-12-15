//! Prompt files the user runs as `/name` (`<root>/commands/<name>.md`), and
//! snippets (`<root>/snippets/<name>.md`), which share their roots and format.
//!
//! A command file is a skill in all but its folder: `/name args` loads its
//! body for the model the way a skill's slash invocation does
//! ([`command_invocation`]), with `$ARGUMENTS` filled in as it always was
//! ([`render_command`]). The model never loads one on its own. A command
//! shadows a skill of the same name, as it does in the `/` menu.

use super::invocation::SkillInvocation;
use appv3_core::pyyaml::LoadError;
use appv3_core::settings::settings;
use serde_json::{Map, Value};
use std::path::{Path, PathBuf};

/// One Markdown file of a library (`commands` or `snippets`).
pub struct LibraryFile {
    pub name: String,
    pub description: String,
    pub body: String,
    /// Which root it came from: `project-agents`, `global-openagentd` or `global-agents`.
    pub source: &'static str,
    pub meta: Map<String, Value>,
}

/// Python `str.strip()` (whitespace set close enough to `char::is_whitespace`).
pub fn py_strip(s: &str) -> String {
    s.trim_matches(|c: char| c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c)).to_string()
}

/// v2's `commands._parse_frontmatter`: YAML errors escape to the caller.
pub fn parse_frontmatter(text: &str) -> Result<(Map<String, Value>, String), LoadError> {
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"(?s)\A---\s*\n(.*?)\n---\s*\n").unwrap());
    let Some(c) = re.captures(text) else { return Ok((Map::new(), py_strip(text))) };
    let meta = appv3_core::pyyaml::safe_load(&c[1])?.as_object().cloned().unwrap_or_default();
    Ok((meta, py_strip(&text[c.get(0).map_or(text.len(), |m| m.end())..])))
}

/// A library's roots in precedence order. `.agents/` is the only project
/// folder read, and only outside Chat.
pub fn library_roots(kind: &str, workspace: Option<&Path>) -> Vec<(PathBuf, &'static str)> {
    let cfg = &settings().config_dir;
    let mut roots = vec![];
    if let Some(ws) = workspace {
        if !settings().is_chat_workspace(Some(ws)) {
            roots.push((ws.join(".agents").join(kind), "project-agents"));
        }
    }
    roots.push((cfg.join(kind), "global-openagentd"));
    roots.push((appv3_core::home::home_dir().join(".agents").join(kind), "global-agents"));
    roots
}

fn collect_md(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() {
            collect_md(&p, out);
        } else if p.extension().is_some_and(|x| x == "md") && p.is_file() {
            out.push(p);
        }
    }
}

/// `(path, name)` for each `*.md` under `root`, at most one folder deep
/// (`git/commit.md` is `git/commit`).
pub fn iter_md(root: &Path) -> Vec<(PathBuf, String)> {
    if !root.is_dir() {
        return vec![];
    }
    let mut all = vec![];
    collect_md(root, &mut all);
    all.sort_by(|a, b| a.components().cmp(b.components()));
    all.into_iter()
        .filter_map(|p| {
            let rel = p.strip_prefix(root).ok()?.with_extension("");
            if rel.components().count() > 2 {
                return None;
            }
            Some((p.clone(), rel.to_string_lossy().replace('\\', "/")))
        })
        .collect()
}

fn read_file(path: &Path, name: String, source: &'static str) -> Option<Result<LibraryFile, LoadError>> {
    let text = std::fs::read_to_string(path).ok()?;
    Some(parse_frontmatter(&text).map(|(meta, body)| {
        let description = match meta.get("description") {
            Some(Value::String(s)) => py_strip(s),
            _ => String::new(),
        };
        LibraryFile { name, description, body, source, meta }
    }))
}

/// Every file of library `kind`, the first of each name winning. A file
/// whose frontmatter does not parse fails the whole listing, as in v2.
pub fn discover_library(kind: &str, workspace: Option<&Path>) -> Result<Vec<LibraryFile>, LoadError> {
    let mut out: Vec<LibraryFile> = vec![];
    for (root, source) in library_roots(kind, workspace) {
        for (path, name) in iter_md(&root) {
            if out.iter().any(|i| i.name == name) {
                continue;
            }
            if let Some(file) = read_file(&path, name, source) {
                out.push(file?);
            }
        }
    }
    Ok(out)
}

/// The command file called `name`, from the first root that has one.
/// `Err` when that file's frontmatter does not parse.
pub fn find_command(name: &str, workspace: Option<&Path>) -> Option<Result<LibraryFile, LoadError>> {
    library_roots("commands", workspace).into_iter().find_map(|(root, source)| {
        let (path, found) = iter_md(&root).into_iter().find(|(_, n)| n == name)?;
        read_file(&path, found, source)
    })
}

/// A command's body with the arguments in: `$ARGUMENTS` is replaced, or the
/// arguments follow after a blank line.
pub fn render_command(body: &str, arguments: &str) -> String {
    let args = py_strip(arguments);
    if body.contains("$ARGUMENTS") {
        return body.replace("$ARGUMENTS", &args);
    }
    if !args.is_empty() {
        return format!("{body}\n\n{args}");
    }
    body.to_string()
}

/// `/name args` as command file `name`, loaded for the model; `None` when
/// there is no such file, or it does not parse (then a skill of that name
/// may run instead).
pub fn command_invocation(name: &str, arguments: &str, workspace: Option<&Path>) -> Option<SkillInvocation> {
    let file = match find_command(name, workspace)? {
        Ok(file) => file,
        Err(e) => {
            tracing::warn!("command_invocation_skipped name={} error={}", name, e);
            return None;
        }
    };
    let shown = name.replacen('/', ":", 1);
    let text = format!("The user ran `/{shown}`, a prompt of theirs below. Follow it for this request.\n\n{}", render_command(&file.body, arguments));
    Some(SkillInvocation { name: name.to_string(), arguments: arguments.to_string(), text })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arguments_go_where_the_placeholder_is_or_after_the_body() {
        assert_eq!(render_command("Review: $ARGUMENTS.", " auth "), "Review: auth.");
        assert_eq!(render_command("Review the diff.", "auth"), "Review the diff.\n\nauth");
        assert_eq!(render_command("Review the diff.", "  "), "Review the diff.");
        assert_eq!(render_command("awk '{print $1}' $HOME", "x"), "awk '{print $1}' $HOME\n\nx", "only $ARGUMENTS is a placeholder");
    }

    #[test]
    fn library_roots_only_agents_and_config() {
        let d = tempfile::tempdir().unwrap();
        for kind in ["commands", "snippets"] {
            let roots = library_roots(kind, Some(d.path()));
            let labels: Vec<&str> = roots.iter().map(|(_, l)| *l).collect();
            assert_eq!(labels, ["project-agents", "global-openagentd", "global-agents"], "{kind}");
            assert_eq!(roots[0].0, d.path().join(".agents").join(kind));
            assert!(roots.iter().all(|(p, _)| !p.to_string_lossy().contains("opencode") && !p.ends_with(Path::new(".openagentd").join(kind))), "{roots:?}");
        }
    }

    #[test]
    fn names_go_one_folder_deep() {
        let d = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(d.path().join("git/deep")).unwrap();
        std::fs::write(d.path().join("review.md"), "x").unwrap();
        std::fs::write(d.path().join("git/commit.md"), "x").unwrap();
        std::fs::write(d.path().join("git/deep/nope.md"), "x").unwrap();
        let names: Vec<String> = iter_md(d.path()).into_iter().map(|(_, n)| n).collect();
        assert_eq!(names, ["git/commit", "review"]);
    }

    #[test]
    fn a_command_file_runs_as_a_skill_with_its_arguments() {
        let d = tempfile::tempdir().unwrap();
        let dir = d.path().join(".agents/commands");
        std::fs::create_dir_all(dir.join("git")).unwrap();
        std::fs::write(dir.join("review.md"), "---\ndescription: Review\n---\nReview, focusing on $ARGUMENTS.").unwrap();
        std::fs::write(dir.join("git/commit.md"), "Commit the staged files.").unwrap();
        std::fs::write(dir.join("broken.md"), "---\ndescription: [unclosed\n---\nbody").unwrap();
        let ws = Some(d.path());
        let hit = command_invocation("review", "auth", ws).unwrap();
        assert_eq!((hit.name.as_str(), hit.arguments.as_str()), ("review", "auth"));
        assert_eq!(hit.text, "The user ran `/review`, a prompt of theirs below. Follow it for this request.\n\nReview, focusing on auth.");
        let nested = command_invocation("git/commit", "", ws).unwrap();
        assert!(nested.text.starts_with("The user ran `/git:commit`") && nested.text.ends_with("Commit the staged files."), "{}", nested.text);
        assert!(command_invocation("broken", "", ws).is_none(), "a file that does not parse leaves the name to a skill");
        assert!(command_invocation("missing", "", ws).is_none());
    }
}
