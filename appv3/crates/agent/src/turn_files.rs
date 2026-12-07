//! The files a turn changed in its workspace, however it changed them: a
//! patch, a shell command, a script, a delegated agent. The workspace
//! snapshot its prompt took (for undo, see [`crate::snapshot`]) is compared
//! with one taken as the turn ends, so the list is what is on disk, not
//! what the tool arguments said. Kept as `extra.changed_files` on the turn's
//! last reply (history) and sent on `done` (the client that watched it run).
//!
//! No list when there is nothing to compare: a chat workspace or git missing
//! (no snapshot), or a turn that ran no tool. The client then falls back to
//! the files its `patch` calls name.

use std::path::Path;

use appv3_db as db;
use serde_json::{json, Value};

/// Most files one turn lists; a turn that rewrote a whole tree (a code
/// generator, a dependency vendored) keeps the first ones by path.
pub const MAX_FILES: usize = 500;

/// Rows `{path, status, additions, deletions}` from `diff-tree -z`'s
/// `--name-status` and `--numstat` output, in its (path) order. Status is
/// `A`, `D` or `M` (a type change reads as modified); a binary file counts
/// no lines.
pub fn parse_tree_diff(names: &str, counts: &str) -> Vec<Value> {
    let mut lines = std::collections::HashMap::new();
    for rec in counts.split('\0') {
        let mut f = rec.splitn(3, '\t');
        if let (Some(a), Some(d), Some(path)) = (f.next(), f.next(), f.next()) {
            lines.insert(path, (a.parse::<u64>().unwrap_or(0), d.parse::<u64>().unwrap_or(0)));
        }
    }
    let mut out = Vec::new();
    let mut fields = names.split('\0');
    while let (Some(s), Some(path)) = (fields.next(), fields.next()) {
        if s.is_empty() || path.is_empty() {
            break;
        }
        if out.len() == MAX_FILES {
            break;
        }
        let status = match s.as_bytes()[0] {
            b'A' => "A",
            b'D' => "D",
            _ => "M",
        };
        let (additions, deletions) = lines.get(path).copied().unwrap_or((0, 0));
        out.push(json!({"path": path, "status": status, "additions": additions, "deletions": deletions}));
    }
    out
}

/// Compare the turn's start with `workspace` now and keep the list on the
/// turn's last reply. Returns the list, `[]` when nothing changed; `None`
/// when there is nothing to compare or the turn has no reply to keep it on.
pub async fn record(pool: &db::DbPool, session_id: &str, workspace: &Path) -> Option<Value> {
    let (seq, from) = match db::turn_prompt_snapshot(pool, session_id).await {
        Ok(Some((seq, Some(snap)))) => (seq, snap),
        Ok(_) => return None,
        Err(e) => {
            tracing::warn!("turn_files_prompt_failed session_id={} error={}", session_id, e);
            return None;
        }
    };
    if !db::has_tool_rows_after(pool, session_id, seq).await.unwrap_or(false) {
        return None;
    }
    let to = crate::snapshot::track(session_id, workspace).await?;
    let files = if to == from {
        Value::Array(vec![])
    } else {
        let (names, counts) = crate::snapshot::diff_trees(session_id, &from, &to).await?;
        Value::Array(parse_tree_diff(&names, &counts))
    };
    match db::set_turn_changed_files(pool, session_id, seq, &files).await {
        Ok(true) => Some(files),
        Ok(false) => None,
        Err(e) => {
            tracing::warn!("turn_files_save_failed session_id={} error={}", session_id, e);
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_take_status_and_line_counts_from_both_lists() {
        let names = "M\0src/a.rs\0A\0new.txt\0D\0old.txt\0T\0link\0";
        let counts = "3\t1\tsrc/a.rs\x002\t0\tnew.txt\x000\t4\told.txt\0-\t-\tlink\0";
        assert_eq!(
            parse_tree_diff(names, counts),
            vec![
                json!({"path": "src/a.rs", "status": "M", "additions": 3, "deletions": 1}),
                json!({"path": "new.txt", "status": "A", "additions": 2, "deletions": 0}),
                json!({"path": "old.txt", "status": "D", "additions": 0, "deletions": 4}),
                json!({"path": "link", "status": "M", "additions": 0, "deletions": 0}),
            ]
        );
        assert!(parse_tree_diff("", "").is_empty());
    }

    #[test]
    fn a_huge_turn_lists_its_first_files_only() {
        let names: String = (0..MAX_FILES + 3).map(|i| format!("A\0f{i:04}\0")).collect();
        let rows = parse_tree_diff(&names, "");
        assert_eq!(rows.len(), MAX_FILES);
        assert_eq!(rows[0]["path"], "f0000");
    }
}
