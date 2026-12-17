//! Every revision of the current plan, kept so a client can show what
//! changed between two of them.
//!
//! Each revision's text is `<session artifacts>/plan.revisions/<plan stem>/<n>.md`
//! (the stem keeps a plan started with `new` from reusing the closed one's
//! numbers); who made it and whether it was submitted or approved is
//! [`RevisionMeta`] in `plan.state.json`, so the workspace keeps holding
//! Markdown only. Agent saves, Plan-panel saves and outside edits (found by
//! hash) all record one. Past [`MAX_KEPT`] revisions or [`MAX_KEPT_BYTES`]
//! the oldest go, but never one that was submitted or approved. A plan from
//! before this kept nothing: its first recorded revision is its earliest.

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Revisions kept per plan before the oldest go.
pub const MAX_KEPT: usize = 200;
/// Bytes of revision text kept per plan before the oldest go.
pub const MAX_KEPT_BYTES: u64 = 5 * 1024 * 1024;

const REVISIONS_DIR: &str = "plan.revisions";

/// Who made a revision.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Author {
    Agent,
    /// An edit saved from the Plan panel, which no longer edits; kept so
    /// revisions from those versions still read.
    User,
    /// An edit made outside the app (an editor, git), found by hash.
    Outside,
}

/// One kept revision, in `plan.state.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RevisionMeta {
    pub revision: u64,
    pub author: Author,
    pub at: DateTime<Utc>,
    #[serde(default)]
    pub submitted: bool,
    #[serde(default)]
    pub approved: bool,
    /// Bytes of its text, for the size cap.
    #[serde(default)]
    pub bytes: u64,
}

/// The folder holding the revisions of the plan file `plan`.
pub(super) fn folder(dir: &Path, plan: &Path) -> PathBuf {
    let stem = plan.file_stem().map(|s| s.to_string_lossy().into_owned()).filter(|s| !s.is_empty()).unwrap_or_else(|| "plan".into());
    dir.join(REVISIONS_DIR).join(stem)
}

fn file(folder: &Path, revision: u64) -> PathBuf {
    folder.join(format!("{revision}.md"))
}

/// Keep `content` as `revision`, then drop what the caps no longer allow.
/// A failure to write is logged: the plan itself is already saved.
pub(super) fn record(kept: &mut Vec<RevisionMeta>, folder: &Path, revision: u64, content: &str, author: Author) {
    let write = std::fs::create_dir_all(folder).and_then(|_| appv3_core::secret_files::write_atomic(&file(folder, revision), content));
    if let Err(e) = write {
        tracing::warn!("plan_revision_write_failed folder={} revision={} error={}", folder.display(), revision, e);
        return;
    }
    kept.retain(|m| m.revision != revision);
    kept.push(RevisionMeta { revision, author, at: Utc::now(), submitted: false, approved: false, bytes: content.len() as u64 });
    for gone in prune(kept) {
        let _ = std::fs::remove_file(file(folder, gone));
    }
}

/// Drop the oldest revisions past the caps, never a submitted or approved
/// one, nor the newest. Returns the revisions dropped.
fn prune(kept: &mut Vec<RevisionMeta>) -> Vec<u64> {
    let newest = kept.iter().map(|m| m.revision).max();
    let mut dropped = vec![];
    loop {
        let bytes: u64 = kept.iter().map(|m| m.bytes).sum();
        if kept.len() <= MAX_KEPT && bytes <= MAX_KEPT_BYTES {
            break;
        }
        let Some(at) = kept.iter().position(|m| !m.submitted && !m.approved && Some(m.revision) != newest) else { break };
        dropped.push(kept.remove(at).revision);
    }
    dropped
}

/// Mark `revision` submitted or approved, so it outlives the caps.
pub(super) fn mark(kept: &mut [RevisionMeta], revision: u64, approved: bool) {
    if let Some(m) = kept.iter_mut().find(|m| m.revision == revision) {
        if approved {
            m.approved = true;
        } else {
            m.submitted = true;
        }
    }
}

/// The text of kept `revision`, if it is kept.
pub(super) fn read(folder: &Path, revision: u64) -> Option<String> {
    std::fs::read_to_string(file(folder, revision)).ok()
}

/// Forget every revision of a plan that is no longer the session's.
pub(super) fn forget(folder: &Path) {
    match std::fs::remove_dir_all(folder) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => tracing::warn!("plan_revisions_remove_failed folder={} error={}", folder.display(), e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(revision: u64, bytes: u64) -> RevisionMeta {
        RevisionMeta { revision, author: Author::Agent, at: Utc::now(), submitted: false, approved: false, bytes }
    }

    #[test]
    fn the_oldest_go_first_past_the_count_but_never_a_reviewed_one() {
        let mut kept: Vec<RevisionMeta> = (1..=MAX_KEPT as u64 + 2).map(|r| meta(r, 1)).collect();
        kept[0].submitted = true;
        kept[1].approved = true;
        assert_eq!(prune(&mut kept), vec![3, 4]);
        assert_eq!(kept.len(), MAX_KEPT);
        assert_eq!((kept[0].revision, kept[1].revision, kept[2].revision), (1, 2, 5));
    }

    #[test]
    fn the_oldest_go_past_the_size_and_the_newest_always_stays() {
        let half = MAX_KEPT_BYTES / 2 + 1;
        let mut kept = vec![meta(1, half), meta(2, half), meta(3, half)];
        assert_eq!(prune(&mut kept), vec![1, 2]);
        let mut huge = vec![meta(7, MAX_KEPT_BYTES * 2)];
        assert_eq!(prune(&mut huge), Vec::<u64>::new(), "the current text is always kept");
    }

    #[test]
    fn a_kept_revision_reads_back_and_a_dropped_one_is_gone() {
        let d = tempfile::tempdir().unwrap();
        let folder = folder(d.path(), Path::new("/ws/.agents/plans/ship-it-1234abcd.md"));
        assert!(folder.ends_with("plan.revisions/ship-it-1234abcd"));
        let mut kept = vec![];
        record(&mut kept, &folder, 1, "# A", Author::Agent);
        record(&mut kept, &folder, 2, "# B", Author::User);
        assert_eq!(read(&folder, 1).as_deref(), Some("# A"));
        assert_eq!(kept.iter().map(|m| (m.revision, m.author)).collect::<Vec<_>>(), vec![(1, Author::Agent), (2, Author::User)]);
        forget(&folder);
        assert_eq!(read(&folder, 2), None);
    }
}
