//! Pages about a folder. A page whose frontmatter names folders
//! (`workspaces: [~/Documents/tv-setup]`) is shown in full to a session
//! working in one of them, or below one, instead of as one line of the
//! page list. Pages still live in the global memory root; a page without
//! the field works as before.

use crate::{canon, chars_len, markdown_files, normalize_text, page_info, parse_frontmatter, read_lossy, rel_posix, xml_escape, PREFERENCES_PAGE, USER_PROFILE_PAGE};
use std::path::{Path, PathBuf};

/// Room for folder pages in the block. A page that does not fit stays in
/// the page list, whole, rather than being cut.
pub const MAX_FOLDER_PAGES_CHARS: usize = 3000;

#[derive(Debug, Clone, PartialEq)]
pub struct FolderPage {
    pub rel: String,
    pub body: String,
}

/// Whether `listed` (a `workspaces:` entry) names `folder` or a folder
/// above it.
fn covers(listed: &str, folder: &Path) -> bool {
    let listed = listed.trim();
    if listed.is_empty() {
        return false;
    }
    let listed = canon(&appv3_core::home::expanduser(listed));
    // `~` alone or `/` would show the page everywhere: a folder must be named.
    if listed.parent().is_none() || Some(listed.as_path()) == appv3_core::home::home_dir_opt().map(|h| canon(&h)).as_deref() {
        return false;
    }
    canon(folder).starts_with(&listed)
}

/// The pages under `root` about one of `folders`, in path order, within
/// [`MAX_FOLDER_PAGES_CHARS`].
pub fn folder_pages(root: &Path, folders: &[PathBuf]) -> Vec<FolderPage> {
    if folders.is_empty() {
        return vec![];
    }
    let mut out = vec![];
    let mut used = 0;
    for (p, meta) in markdown_files(root) {
        let rel = rel_posix(root, &p);
        if rel == PREFERENCES_PAGE || rel == USER_PROFILE_PAGE {
            continue;
        }
        let Some(info) = page_info(&p, &meta) else { continue };
        if !info.workspaces.iter().any(|w| folders.iter().any(|f| covers(w, f))) {
            continue;
        }
        let Ok(raw) = read_lossy(&p) else { continue };
        let body = normalize_text(&parse_frontmatter(&raw).1).trim().to_string();
        let n = chars_len(&body);
        if used + n > MAX_FOLDER_PAGES_CHARS {
            continue;
        }
        used += n;
        out.push(FolderPage { rel, body });
    }
    out
}

/// `<workspace_knowledge>`: the folder pages in full.
pub fn folder_xml(pages: &[FolderPage]) -> String {
    if pages.is_empty() {
        return String::new();
    }
    let inner: String = pages.iter().map(|p| format!("    <page path=\"{}\">\n{}\n    </page>\n", xml_escape(&p.rel), xml_escape(&p.body))).collect();
    format!("  <workspace_knowledge>\n{inner}  </workspace_knowledge>\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn a_page_about_a_folder_shows_in_full_there_and_below_it_only() {
        let d = tempfile::tempdir().unwrap();
        let root = canon(&d.path().join("memory"));
        let tv = canon(&d.path().join("tv-setup"));
        std::fs::create_dir_all(tv.join("launcher")).unwrap();
        page(&root, "projects/tv.md", &format!("---\nworkspaces: [{}]\n---\n# TV\n\nGameBox on HDMI 1.\n", tv.display()));
        page(&root, "projects/other.md", "# Other\n\nNot about a folder.\n");
        let shown = folder_pages(&root, &[tv.join("launcher")]);
        assert_eq!(shown, vec![FolderPage { rel: "projects/tv.md".into(), body: "# TV\n\nGameBox on HDMI 1.".into() }]);
        assert!(folder_pages(&root, &[d.path().join("elsewhere")]).is_empty());
        assert!(folder_pages(&root, &[]).is_empty());
    }

    #[test]
    fn a_single_path_counts_and_a_root_or_home_never_matches() {
        let d = tempfile::tempdir().unwrap();
        let root = canon(&d.path().join("memory"));
        let work = canon(&d.path().join("work"));
        std::fs::create_dir_all(&work).unwrap();
        page(&root, "a.md", &format!("---\nworkspaces: {}\n---\n# A\n", work.display()));
        page(&root, "b.md", "---\nworkspaces: [/]\n---\n# B\n");
        let rels: Vec<String> = folder_pages(&root, &[work]).into_iter().map(|p| p.rel).collect();
        assert_eq!(rels, ["a.md"]);
    }

    #[test]
    fn pages_past_the_budget_stay_in_the_list_whole() {
        let d = tempfile::tempdir().unwrap();
        let root = canon(&d.path().join("memory"));
        let work = canon(&d.path().join("work"));
        std::fs::create_dir_all(&work).unwrap();
        let fm = format!("---\nworkspaces: [{}]\n---\n", work.display());
        page(&root, "a.md", &format!("{fm}# A\n\n{}", "a".repeat(2000)));
        page(&root, "b.md", &format!("{fm}# B\n\n{}", "b".repeat(2000)));
        page(&root, "c.md", &format!("{fm}# C\n\nshort"));
        let block = crate::render_block_for(&root, &[work]);
        assert_eq!(block.stats.folder_pages, 2);
        assert!(block.text.contains("<page path=\"a.md\">") && block.text.contains("<page path=\"c.md\">"), "{}", block.text);
        assert!(block.text.contains("- b.md: B"), "the page that did not fit is listed: {}", block.text);
        assert!(!block.text.contains("- a.md:"), "a page shown in full is not listed too");
        assert_eq!(block.stats.pages, 3);
    }
}
