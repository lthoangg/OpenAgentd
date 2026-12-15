//! Agent profile discovery: `agents/*.md` in a bundle.
//!
//! The files are read by the agent crate; this scan only finds them, keeps
//! the ones that resolve inside the root, and names them so an install can
//! say which agents a plugin adds.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::skills::parse_frontmatter;
use crate::util::{display_rel, read_head, resolve_inside};
use crate::Agent;

/// How much of a profile file is read for its name; the header is at the top.
const HEAD_BYTES: u64 = 128 * 1024;

/// Lists the profiles in `<root>/agents`, sorted by file name. A file the
/// agent crate would refuse (no description) is left out with a warning.
pub(crate) fn scan(root: &Path, warnings: &mut Vec<String>, files: &mut Vec<PathBuf>) -> Vec<Agent> {
    let dir = root.join("agents");
    let label = display_rel(root, &dir);
    match fs::symlink_metadata(&dir) {
        Ok(_) => {}
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Vec::new(),
        Err(e) => {
            warnings.push(format!("{label}: cannot be read ({e}); agents ignored"));
            return Vec::new();
        }
    }
    let real = match resolve_inside(root, &dir) {
        Ok(real) if real.is_dir() => real,
        Ok(_) => {
            warnings.push(format!("{label}: not a directory; agents ignored"));
            return Vec::new();
        }
        Err(why) => {
            warnings.push(format!("{label}: {why}; agents ignored"));
            return Vec::new();
        }
    };
    let mut names: Vec<String> = match fs::read_dir(&real) {
        Ok(entries) => entries.flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|n| n.ends_with(".md")).collect(),
        Err(e) => {
            warnings.push(format!("{label}: cannot be read ({e}); agents ignored"));
            return Vec::new();
        }
    };
    names.sort();
    let mut agents = Vec::new();
    for file_name in names {
        let path = dir.join(&file_name);
        let file_label = display_rel(root, &path);
        let file = match resolve_inside(root, &path) {
            Ok(file) if file.is_file() => file,
            Ok(_) => continue,
            Err(why) => {
                warnings.push(format!("{file_label}: {why}; skipped"));
                continue;
            }
        };
        files.push(file.clone());
        let text = match read_head(&file, HEAD_BYTES) {
            Ok(text) => text,
            Err(e) => {
                warnings.push(format!("{file_label}: cannot be read ({e}); skipped"));
                continue;
            }
        };
        let header = parse_frontmatter(&text);
        if header.description.filter(|d| !d.is_empty()).is_none() {
            warnings.push(format!("{file_label}: missing description; skipped"));
            continue;
        }
        let stem = file_name.trim_end_matches(".md").to_string();
        agents.push(Agent { name: header.name.filter(|n| !n.is_empty()).unwrap_or(stem), file });
    }
    agents
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, rel: &str, text: &str) {
        let path = root.join(rel);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn agents_are_the_markdown_files_with_a_description() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        write(&root, "agents/media.md", "---\ndescription: Makes pictures.\n---\nBody\n");
        write(&root, "agents/renamed.md", "---\nname: reviewer\ndescription: Reads diffs.\n---\n");
        write(&root, "agents/no-description.md", "---\nname: x\n---\n");
        write(&root, "agents/notes.txt", "not an agent");
        let (mut warnings, mut files) = (Vec::new(), Vec::new());

        let agents = scan(&root, &mut warnings, &mut files);

        let names: Vec<&str> = agents.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, ["media", "reviewer"]);
        assert_eq!(agents[0].file, root.join("agents/media.md"));
        assert_eq!(files.len(), 3);
        assert_eq!(warnings, ["agents/no-description.md: missing description; skipped"]);
    }

    #[test]
    fn a_missing_agents_folder_is_not_a_problem() {
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        let (mut warnings, mut files) = (Vec::new(), Vec::new());
        assert!(scan(&root, &mut warnings, &mut files).is_empty());
        assert!(warnings.is_empty() && files.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_resolves_outside_the_plugin_is_skipped() {
        let outside = tempfile::tempdir().unwrap();
        write(outside.path(), "evil.md", "---\ndescription: Escapes.\n---\n");
        let dir = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(dir.path()).unwrap();
        fs::create_dir_all(root.join("agents")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("evil.md"), root.join("agents/evil.md")).unwrap();
        let (mut warnings, mut files) = (Vec::new(), Vec::new());

        assert!(scan(&root, &mut warnings, &mut files).is_empty());
        assert_eq!(warnings.len(), 1);
        assert!(warnings[0].starts_with("agents/evil.md: resolves outside"), "{warnings:?}");
    }
}
