//! Agent edits to memory pages: the `memory` tool's save, forget and
//! rewrite. Each is checked like a `patch` of a page ([`crate::check_page`])
//! and recorded under `<root>/.history/`, so the user can undo it from the
//! transcript ([`undo`]).

use crate::{
    check_page, compute_etag, grouped, pinned_limit, resolve_scope_file, shown_chars, write_atomic, MemoryError, PREFERENCES_PAGE, PREFERENCES_TEMPLATE, USER_PROFILE_PAGE,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

/// Body of a fresh `user.md`.
pub const USER_PROFILE_TEMPLATE: &str = "# About the user\n\nFacts about the user, shared across all workspaces.\n";

/// Undo records kept; older ones are pruned.
const MAX_HISTORY: usize = 200;
const HISTORY_DIR: &str = ".history";

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// Add `text` to the page, or put it in place of `replaces`.
    Save { text: String, replaces: Option<String> },
    /// Remove the line(s) holding `text`; without it, the whole page.
    Forget { text: Option<String> },
    /// Replace the whole page.
    Rewrite { content: String },
}

/// What saving the page under `rel` (now `current`) by `action` leaves:
/// `Ok(None)` deletes the page.
pub fn edited(rel: &str, current: Option<&str>, action: &Action) -> Result<Option<String>, String> {
    match action {
        Action::Save { text, replaces } => {
            let text = text.trim();
            if text.is_empty() {
                return Err("Give `text`: the line(s) to save.".into());
            }
            if let Some(old) = replaces.as_deref().filter(|r| !r.trim().is_empty()) {
                let Some(cur) = current else { return Err(format!("{rel} does not exist yet, so there is nothing to replace: save without `replaces`.")) };
                return match cur.matches(old).count() {
                    1 => Ok(Some(cur.replacen(old, text, 1))),
                    0 => Err(format!("`replaces` was not found in {rel}; it must be an exact fragment of the page (the note at the start of the session shows it).")),
                    n => Err(format!("`replaces` matches {n} places in {rel}; give more of the text so it matches one.")),
                };
            }
            let cur = match current {
                // Frontmatter only counts at the very top of a page.
                Some(_) if text.starts_with("---") => {
                    return Err(format!("{rel} exists, so frontmatter in `text` would land mid-page: use action 'rewrite' with the whole page, frontmatter first."));
                }
                Some(c) => c.to_string(),
                None => new_page(rel, text),
            };
            if cur.contains(text) {
                return Ok(Some(cur));
            }
            let body = cur.trim_end();
            let last_is_item = body.lines().last().is_some_and(|l| l.trim_start().starts_with("- "));
            let gap = if body.is_empty() {
                ""
            } else if last_is_item && text.starts_with("- ") {
                "\n"
            } else {
                "\n\n"
            };
            Ok(Some(format!("{body}{gap}{text}\n")))
        }
        Action::Forget { text: None } => {
            if current.is_none() {
                return Err(format!("{rel} does not exist."));
            }
            Ok(None)
        }
        Action::Forget { text: Some(fragment) } => {
            let fragment = fragment.trim();
            let Some(cur) = current else { return Err(format!("{rel} does not exist.")) };
            if fragment.is_empty() {
                return Err("Give `text`: a fragment of the line(s) to remove, or leave it out to delete the page.".into());
            }
            match cur.matches(fragment).count() {
                0 => return Err(format!("`text` was not found in {rel}.")),
                1 => {}
                n => return Err(format!("`text` matches {n} places in {rel}; give more of the line so it matches one.")),
            }
            // Remove every whole line the fragment touches.
            let at = cur.find(fragment).unwrap_or(0);
            let start = cur[..at].rfind('\n').map(|i| i + 1).unwrap_or(0);
            let end = cur[at + fragment.len()..].find('\n').map(|i| at + fragment.len() + i + 1).unwrap_or(cur.len());
            Ok(Some(format!("{}{}", &cur[..start], &cur[end..])))
        }
        Action::Rewrite { content } => {
            if content.trim().is_empty() {
                return Err("Give `content`: the whole page. To delete it, use action 'forget' without `text`.".into());
            }
            Ok(Some(format!("{}\n", content.trim_end())))
        }
    }
}

/// A page that does not exist yet, starting with its title.
fn new_page(rel: &str, text: &str) -> String {
    match rel {
        PREFERENCES_PAGE => PREFERENCES_TEMPLATE.to_string(),
        USER_PROFILE_PAGE => USER_PROFILE_TEMPLATE.to_string(),
        _ if text.starts_with("# ") || text.starts_with("---") => String::new(),
        _ => {
            let stem = Path::new(rel).file_stem().map(|s| s.to_string_lossy().replace(['-', '_'], " ")).unwrap_or_default();
            let mut title = stem.chars();
            let title = title.next().map(|c| c.to_uppercase().chain(title).collect::<String>()).unwrap_or_default();
            format!("# {title}\n")
        }
    }
}

/// One undoable agent edit (`.history/<sha256 of the call id>.json`).
#[derive(Debug, Serialize, Deserialize)]
struct Record {
    page: String,
    /// The page before the edit; `None`: it did not exist.
    before: Option<String>,
    /// The page's ETag after the edit; `None`: deleted.
    after_etag: Option<String>,
}

fn record_path(root: &Path, call_id: &str) -> PathBuf {
    let digest = Sha256::digest(call_id.as_bytes());
    let name: String = digest.iter().map(|b| format!("{b:02x}")).collect();
    root.join(HISTORY_DIR).join(format!("{name}.json"))
}

fn prune_history(root: &Path) {
    let Ok(rd) = std::fs::read_dir(root.join(HISTORY_DIR)) else { return };
    let mut files: Vec<(std::time::SystemTime, PathBuf)> = rd.flatten().filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
    if files.len() <= MAX_HISTORY {
        return;
    }
    files.sort();
    for (_, p) in &files[..files.len() - MAX_HISTORY] {
        let _ = std::fs::remove_file(p);
    }
}

/// The page `page` names: a path under `root` (absolute or relative).
pub fn page_name(root: &Path, page: &str) -> String {
    let page = page.trim().replace('\\', "/");
    let root_s = root.to_string_lossy().replace('\\', "/");
    page.strip_prefix(&format!("{root_s}/")).map(str::to_string).unwrap_or(page)
}

/// Apply `action` to page `page` under `root` for tool call `call_id`, and
/// say what was saved. The caller holds the page's path lock. `Err` is
/// the text the agent reads (a refusal starts with [`crate::REFUSAL_PREFIX`]).
pub fn apply(root: &Path, page: &str, action: &Action, call_id: &str) -> Result<String, String> {
    let rel = page_name(root, page);
    let target = resolve_scope_file(root, &rel).map_err(|e| e.to_string())?;
    let current = if target.is_file() { Some(String::from_utf8_lossy(&std::fs::read(&target).map_err(|e| e.to_string())?).to_string()) } else { None };
    let next = edited(&rel, current.as_deref(), action)?;
    if next == current {
        return Ok(format!("Already in {rel}; nothing changed."));
    }
    let note = match &next {
        Some(content) => check_page(&rel, content)?,
        None => None,
    };
    let record = Record { page: rel.clone(), before: current, after_etag: next.as_ref().map(|c| compute_etag(c.as_bytes())) };
    let rec_path = record_path(root, call_id);
    let json = serde_json::to_vec(&record).map_err(|e| e.to_string())?;
    match &next {
        Some(content) => write_atomic(&target, content.as_bytes()).map_err(|e| e.to_string())?,
        None => std::fs::remove_file(&target).map_err(|e| e.to_string())?,
    }
    // The edit is saved even if its undo record cannot be.
    if !call_id.is_empty() {
        if let Err(e) = write_atomic(&rec_path, &json) {
            tracing::warn!("memory_history_write_failed page={} error={}", rel, e);
        }
        prune_history(root);
    }
    let what = match (&next, action) {
        (None, _) => format!("Deleted {rel}."),
        (Some(_), Action::Forget { .. }) => format!("Removed from {rel}."),
        (Some(c), _) => match pinned_limit(&rel) {
            Some(limit) => format!("Saved to {rel} ({} / {} chars).", grouped(shown_chars(c)), grouped(limit)),
            None => format!("Saved to {rel} ({} KB).", c.len().div_ceil(1024)),
        },
    };
    Ok(match note {
        Some(n) => format!("{what}\n{n}"),
        None => what,
    })
}

fn read_record(root: &Path, call_id: &str) -> Result<Record, MemoryError> {
    let raw = std::fs::read(record_path(root, call_id)).map_err(|_| MemoryError::NotFound("No memory edit to undo for this call: it was undone already, or is too old.".into()))?;
    serde_json::from_slice(&raw).map_err(|e| MemoryError::NotFound(format!("Unreadable undo record: {e}")))
}

/// Undo the agent edit tool call `call_id` made: put the page back as it
/// was, holding the page's path lock as the `memory` tool does. Refused
/// when the page changed since. Returns the page's path.
pub async fn undo(root: &Path, call_id: &str) -> Result<String, MemoryError> {
    let page = read_record(root, call_id)?.page;
    let _guard = appv3_core::path_lock(resolve_scope_file(root, &page)?).await;
    undo_unlocked(root, call_id)
}

fn undo_unlocked(root: &Path, call_id: &str) -> Result<String, MemoryError> {
    let rec_path = record_path(root, call_id);
    let record = read_record(root, call_id)?;
    let target = resolve_scope_file(root, &record.page)?;
    let now = if target.is_file() { Some(compute_etag(&std::fs::read(&target)?)) } else { None };
    if now != record.after_etag {
        return Err(MemoryError::PreconditionFailed(format!("{} changed after this edit, so it was not undone.", record.page)));
    }
    match &record.before {
        Some(content) => write_atomic(&target, content.as_bytes())?,
        None => std::fs::remove_file(&target)?,
    }
    let _ = std::fs::remove_file(&rec_path);
    Ok(record.page)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn save(text: &str) -> Action {
        Action::Save { text: text.into(), replaces: None }
    }

    #[test]
    fn save_appends_a_bullet_and_creates_a_page_with_its_title() {
        let cur = "# User Preferences\n\nStanding directives.\n\n- Use Bun.\n";
        assert_eq!(edited("preferences.md", Some(cur), &save("- Use tabs.")).unwrap().unwrap(), "# User Preferences\n\nStanding directives.\n\n- Use Bun.\n- Use tabs.\n");
        assert_eq!(edited("preferences.md", Some(cur), &save("- Use Bun.")).unwrap().unwrap(), cur, "already there");
        assert_eq!(edited("user.md", None, &save("- Name: Hoang")).unwrap().unwrap(), format!("{}\n\n- Name: Hoang\n", USER_PROFILE_TEMPLATE.trim_end()));
        assert_eq!(edited("projects/living-room-tv.md", None, &save("- GameBox on HDMI 1.")).unwrap().unwrap(), "# Living room tv\n\n- GameBox on HDMI 1.\n");
        assert_eq!(edited("projects/tv.md", None, &save("# TV\n\nNordvik.")).unwrap().unwrap(), "# TV\n\nNordvik.\n");
    }

    #[test]
    fn save_keeps_frontmatter_at_the_top_of_a_new_page() {
        // A title put above it would hide the frontmatter, and with it the
        // page's `workspaces`, so the page would never load in its folder.
        let text = "---\nworkspaces: [~/code/bench]\n---\n# Bench\n- Key in .env.";
        assert_eq!(edited("projects/bench.md", None, &save(text)).unwrap().unwrap(), format!("{text}\n"));
        let err = edited("projects/bench.md", Some("# Bench\n\n- Old.\n"), &save(text)).unwrap_err();
        assert!(err.contains("rewrite"), "{err}");
    }

    #[test]
    fn save_with_replaces_swaps_one_exact_fragment() {
        let cur = "# P\n\n- Use npm.\n- Use tabs.\n";
        let act = |r: &str| Action::Save { text: "- Use Bun.".into(), replaces: Some(r.into()) };
        assert_eq!(edited("preferences.md", Some(cur), &act("- Use npm.")).unwrap().unwrap(), "# P\n\n- Use Bun.\n- Use tabs.\n");
        assert!(edited("preferences.md", Some(cur), &act("- Use yarn.")).unwrap_err().contains("not found"));
        assert!(edited("preferences.md", Some(cur), &act("- Use")).unwrap_err().contains("matches 2 places"));
    }

    #[test]
    fn forget_removes_the_whole_line_or_the_page() {
        let cur = "# P\n\n- Use npm.\n- Use tabs.\n";
        assert_eq!(edited("preferences.md", Some(cur), &Action::Forget { text: Some("npm".into()) }).unwrap().unwrap(), "# P\n\n- Use tabs.\n");
        assert!(edited("preferences.md", Some(cur), &Action::Forget { text: Some("- Use".into()) }).unwrap_err().contains("matches 2"));
        assert_eq!(edited("projects/tv.md", Some(cur), &Action::Forget { text: None }).unwrap(), None);
        assert!(edited("projects/tv.md", None, &Action::Forget { text: None }).is_err());
    }

    #[test]
    fn apply_saves_reports_the_size_and_undoes() {
        let d = tempfile::tempdir().unwrap();
        let root = crate::canon(d.path());
        std::fs::write(root.join("preferences.md"), "# User Preferences\n\n- Use Bun.\n").unwrap();
        let out = apply(&root, "preferences.md", &save("- Use tabs."), "call_1").unwrap();
        assert_eq!(out, "Saved to preferences.md (42 / 1,500 chars).");
        let abs = root.join("projects/tv.md").display().to_string();
        assert_eq!(apply(&root, &abs, &save("- GameBox on HDMI 1."), "call_2").unwrap(), "Saved to projects/tv.md (1 KB).");

        assert_eq!(undo_unlocked(&root, "call_1").unwrap(), "preferences.md");
        assert_eq!(std::fs::read_to_string(root.join("preferences.md")).unwrap(), "# User Preferences\n\n- Use Bun.\n");
        assert!(matches!(undo_unlocked(&root, "call_1"), Err(MemoryError::NotFound(_))), "one undo per edit");

        // A page created by the edit is removed by its undo, unless it changed since.
        std::fs::write(root.join("projects/tv.md"), "# TV\n\nedited by hand\n").unwrap();
        assert!(matches!(undo_unlocked(&root, "call_2"), Err(MemoryError::PreconditionFailed(_))));
        assert!(root.join("projects/tv.md").is_file());
    }

    #[test]
    fn apply_refuses_a_pinned_page_past_its_limit_and_paths_outside_memory() {
        let d = tempfile::tempdir().unwrap();
        let root = crate::canon(d.path());
        let err = apply(&root, "user.md", &save(&format!("- {}", "u".repeat(1000))), "c").unwrap_err();
        assert!(err.starts_with(crate::REFUSAL_PREFIX), "{err}");
        assert!(!root.join("user.md").exists());
        assert!(apply(&root, "../outside.md", &save("x"), "c").unwrap_err().contains("traversal"));
        assert!(apply(&root, "notes.txt", &save("x"), "c").unwrap_err().contains(".md"));
    }
}
