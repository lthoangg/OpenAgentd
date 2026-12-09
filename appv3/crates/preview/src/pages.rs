//! The HTML pages of a workspace, for the Preview tab's address suggestions.
//!
//! Unlike the workspace file listing, a gitignored folder is not skipped
//! for its size: `.agents/plans/` holds a thousand files, and its mockups are
//! exactly what a person wants to open. Dependency and cache folders
//! (`NOISE_DIR_NAMES`) and `target/` (cargo's output, `cargo doc` pages
//! included) are left out. The walk goes breadth first, so a deep tree uses
//! up its budget after the shallow pages are found, and it never follows a
//! symlink, so it stays inside the workspace.

use appv3_tools::ignores::NOISE_DIR_NAMES;
use std::collections::VecDeque;
use std::path::Path;
use std::time::UNIX_EPOCH;

/// Most pages returned, newest first.
pub const MAX_PAGES: usize = 500;
/// Most directory entries looked at before the walk stops.
pub const MAX_ENTRIES: usize = 20_000;

#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Page {
    /// Workspace-relative, with `/` separators.
    pub path: String,
    /// Seconds since the epoch.
    pub mtime: f64,
}

fn is_page(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".html") || lower.ends_with(".htm")
}

fn skipped_dir(name: &str) -> bool {
    name == "target" || NOISE_DIR_NAMES.contains(&name)
}

/// The HTML pages under `root`, most recently modified first, and whether
/// the list is cut short (by [`MAX_ENTRIES`] or [`MAX_PAGES`]).
pub fn workspace_pages(root: &Path) -> (Vec<Page>, bool) {
    workspace_pages_capped(root, MAX_ENTRIES, MAX_PAGES)
}

fn workspace_pages_capped(root: &Path, max_entries: usize, max_pages: usize) -> (Vec<Page>, bool) {
    let mut pages = Vec::new();
    let mut seen = 0usize;
    let mut truncated = false;
    let mut queue = VecDeque::from([(root.to_path_buf(), String::new())]);
    'walk: while let Some((dir, rel)) = queue.pop_front() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            seen += 1;
            if seen > max_entries {
                truncated = true;
                break 'walk;
            }
            // `file_type` does not follow symlinks: a link is neither.
            let Ok(kind) = entry.file_type() else { continue };
            let name = entry.file_name().to_string_lossy().to_string();
            let path = if rel.is_empty() { name.clone() } else { format!("{rel}/{name}") };
            if kind.is_dir() {
                if !skipped_dir(&name) {
                    queue.push_back((entry.path(), path));
                }
            } else if kind.is_file() && is_page(&name) {
                let mtime = entry.metadata().ok().and_then(|m| m.modified().ok()).and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_secs_f64()).unwrap_or(0.0);
                pages.push(Page { path, mtime });
            }
        }
    }
    pages.sort_by(|a, b| b.mtime.total_cmp(&a.mtime).then_with(|| a.path.cmp(&b.path)));
    if pages.len() > max_pages {
        pages.truncate(max_pages);
        truncated = true;
    }
    (pages, truncated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{Duration, SystemTime};

    fn page(root: &Path, rel: &str, age_secs: u64) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(&p, "<p>x</p>").unwrap();
        let f = fs::File::options().write(true).open(&p).unwrap();
        f.set_modified(SystemTime::now() - Duration::from_secs(age_secs)).unwrap();
    }

    fn paths(pages: &[Page]) -> Vec<&str> {
        pages.iter().map(|p| p.path.as_str()).collect()
    }

    /// A gitignored folder of a thousand files is still searched: its
    /// mockups are what a person opens.
    #[test]
    fn finds_pages_in_a_big_ignored_folder_newest_first() {
        let d = tempfile::tempdir().unwrap();
        fs::write(d.path().join(".gitignore"), ".agents/plans/\n").unwrap();
        for i in 0..600 {
            fs::create_dir_all(d.path().join(".agents/plans/notes")).unwrap();
            fs::write(d.path().join(format!(".agents/plans/notes/{i}.md")), "x").unwrap();
        }
        page(d.path(), ".agents/plans/a-plan/mockup.html", 10);
        page(d.path(), "index.html", 100);
        page(d.path(), "docs/guide.HTM", 5);
        fs::write(d.path().join("readme.md"), "x").unwrap();
        let (pages, truncated) = workspace_pages(d.path());
        assert_eq!(paths(&pages), ["docs/guide.HTM", ".agents/plans/a-plan/mockup.html", "index.html"]);
        assert!(!truncated);
        assert!(pages[0].mtime > pages[2].mtime);
    }

    #[test]
    fn leaves_out_dependency_and_build_folders() {
        let d = tempfile::tempdir().unwrap();
        page(d.path(), "node_modules/pkg/index.html", 1);
        page(d.path(), ".git/x.html", 1);
        page(d.path(), "target/doc/index.html", 1);
        page(d.path(), "web/target/doc/index.html", 1);
        page(d.path(), "web/index.html", 1);
        assert_eq!(paths(&workspace_pages(d.path()).0), ["web/index.html"]);
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_a_symlink_out_of_the_workspace() {
        let outside = tempfile::tempdir().unwrap();
        page(outside.path(), "secret.html", 1);
        let d = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), d.path().join("linked")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret.html"), d.path().join("link.html")).unwrap();
        assert_eq!(workspace_pages(d.path()).0, vec![]);
    }

    /// Both caps say the list is short; the shallow pages are found first.
    #[test]
    fn caps_entries_and_pages() {
        let d = tempfile::tempdir().unwrap();
        page(d.path(), "top.html", 1);
        for i in 0..20 {
            page(d.path(), &format!("deep/a/b/{i}.html"), 1);
        }
        let (pages, truncated) = workspace_pages_capped(d.path(), 5, 500);
        assert!(truncated);
        assert!(paths(&pages).contains(&"top.html"), "{pages:?}");
        let (pages, truncated) = workspace_pages_capped(d.path(), 1_000, 3);
        assert_eq!((pages.len(), truncated), (3, true));
    }
}
