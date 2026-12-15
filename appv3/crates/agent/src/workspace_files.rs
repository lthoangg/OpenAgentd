//! The `<workspace_files>` note: the workspace's files as the session
//! starts, so the agent can open what it needs without first spending a
//! model call on listing them.
//!
//! It rides with the `<project_instructions>` note (`crate::workspace_note`):
//! after the first `<workspace>` note, and again after a move to another
//! repository. It is never in the system prompt, which stays the same bytes
//! for every user and workspace so that one cached prefix serves them all.
//! Like the other notes it is written once and never refreshed: a newer
//! list on a later turn would rewrite early context and drop the session's
//! prompt cache, so its heading says it shows the start.
//!
//! Git's ignore rules apply as in the file tree (`appv3_tools::ignores`),
//! and dependency, cache and VCS folders are always left out. A workspace
//! with more than [`MAX_LISTED`] entries shows its shallowest ones, so the
//! top of the tree is always there, and says how many it left out.

use appv3_tools::ignores::{load_gitignore, NOISE_DIR_NAMES};
use std::collections::VecDeque;
use std::path::Path;

pub use appv3_db::WORKSPACE_FILES_KEY;

/// Most entries the note lists.
pub const MAX_LISTED: usize = 200;

/// Most entries the walk counts; past it the note says "N+ more".
const MAX_WALKED: usize = 20_000;

const HEADING: &str = "Files in the workspace at the start (ignored folders left out):";

/// The note listing `root`'s files, or `None` when it has none.
pub fn note(root: &Path) -> Option<String> {
    let (mut paths, capped) = walk(root);
    if paths.is_empty() {
        return None;
    }
    let more = paths.len().saturating_sub(MAX_LISTED);
    paths.truncate(MAX_LISTED);
    paths.sort();
    let mut lines = vec![HEADING.to_string()];
    lines.extend(paths);
    match (more, capped) {
        (_, true) => lines.push(format!("({more}+ more not shown)")),
        (0, false) => {}
        (_, false) => lines.push(format!("({more} more not shown)")),
    }
    Some(format!("<workspace_files>\n{}\n</workspace_files>", lines.join("\n")))
}

/// `root`'s entries, breadth first (each depth in path order), folders with
/// a trailing `/`, and whether the walk stopped at [`MAX_WALKED`]. Never
/// enters an ignored folder or follows a link.
fn walk(root: &Path) -> (Vec<String>, bool) {
    let gi = load_gitignore(root);
    let mut found = vec![];
    let mut dirs = VecDeque::from([String::new()]);
    while let Some(dir) = dirs.pop_front() {
        let Ok(read) = std::fs::read_dir(root.join(&dir)) else { continue };
        let mut children: Vec<(String, bool)> = read
            .flatten()
            .filter_map(|e| Some((e.file_name().into_string().ok()?, e.file_type().ok()?.is_dir())))
            .filter(|(name, _)| !NOISE_DIR_NAMES.contains(&name.as_str()) && !name.contains('\n'))
            .collect();
        children.sort();
        for (name, is_dir) in children {
            let rel = if dir.is_empty() { name } else { format!("{dir}/{name}") };
            if gi.matched(&rel, is_dir) {
                continue;
            }
            if found.len() == MAX_WALKED {
                return (found, true);
            }
            if is_dir {
                found.push(format!("{rel}/"));
                dirs.push_back(rel);
            } else {
                found.push(rel);
            }
        }
    }
    (found, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(root: &Path, rel: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, "x").unwrap();
    }

    /// One sorted path per line, folders with a trailing `/`; what git
    /// ignores and dependency, cache and VCS folders are left out.
    #[test]
    fn lists_the_tree_sorted_without_ignored_or_noise_folders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join(".gitignore"), "target/\n*.log\n").unwrap();
        for f in [
            "README.md",
            "src/main.rs",
            "src/lib.rs",
            "src/a/b.rs",
            ".github/workflows/ci.yml",
            "debug.log",
            "target/out",
            "node_modules/x/i.js",
            ".git/HEAD",
            "__pycache__/m.pyc",
            ".venv/bin/py",
        ] {
            write(root, f);
        }
        let want = "<workspace_files>\nFiles in the workspace at the start (ignored folders left out):\n.github/\n.github/workflows/\n.github/workflows/ci.yml\n.gitignore\nREADME.md\nsrc/\nsrc/a/\nsrc/a/b.rs\nsrc/lib.rs\nsrc/main.rs\n</workspace_files>";
        assert_eq!(note(root).as_deref(), Some(want));
    }

    /// Past the cap the shallowest entries are listed, still sorted, and a
    /// last line counts the rest.
    #[test]
    fn a_big_workspace_lists_its_shallowest_entries_and_counts_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..150 {
            write(dir.path(), &format!("f{i:03}"));
            write(dir.path(), &format!("a/deep/g{i:03}"));
        }
        let text = note(dir.path()).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        let listed = &lines[2..lines.len() - 2];
        assert_eq!(listed.len(), MAX_LISTED);
        assert!(listed.is_sorted(), "{listed:?}");
        assert_eq!(&listed[..3], ["a/", "a/deep/", "a/deep/g000"]);
        assert_eq!(listed[49..51], ["a/deep/g047", "f000"]);
        assert_eq!(lines[lines.len() - 2], "(102 more not shown)");
    }

    #[test]
    fn an_empty_or_missing_workspace_gets_no_note() {
        let dir = tempfile::tempdir().unwrap();
        write(dir.path(), "node_modules/x.js");
        assert_eq!(note(dir.path()), None);
        assert_eq!(note(&dir.path().join("gone")), None);
    }
}
