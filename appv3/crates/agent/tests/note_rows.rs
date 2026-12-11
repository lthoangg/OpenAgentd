//! Context notes are append-only (`appv3_db::KEPT_NOTE_KEYS`): once sent,
//! a note is never edited, moved or deleted, and a change is told by a new
//! note after it. Compaction is the one sanctioned rewrite.
//!
//! Every statement in the backend that changes or deletes a saved message
//! is listed here with why it leaves context notes alone, so a new one has
//! to be checked against that rule before it lands.

use std::collections::BTreeMap;
use std::path::Path;

/// Files that change or delete saved messages, how many such statements
/// each holds, and why none of them touches a context note.
const WRITERS: &[(&str, usize, &str)] = &[
    ("agent/src/checkpointer.rs", 1, "compaction pins and unpins rows: the sanctioned rewrite"),
    ("db/src/queries/queued.rs", 2, "a queued row released into chat, and an undo, which keeps KEPT_NOTE_KEYS rows"),
    ("db/src/queries/goals.rs", 2, "queued goal continuations, and a goal note unpinned by its id"),
    ("db/src/queries/sessions.rs", 1, "deleting a whole session"),
    ("db/src/queries/turn_files.rs", 1, "an assistant row's changed files"),
    ("db/src/queries/messages.rs", 5, "question rows, a release of queued rows and their attachments, a cancelled queued row, an interrupted assistant row"),
];

fn is_writer(line: &str) -> bool {
    let l = line.trim_start();
    !l.starts_with("//") && !l.contains("line.contains(") && (l.contains("UPDATE session_messages") || l.contains("DELETE FROM session_messages"))
}

/// Statements outside test code, by file under `crates/`.
fn writers(crates: &Path) -> BTreeMap<String, usize> {
    let mut found = BTreeMap::new();
    let mut stack = vec![crates.to_path_buf()];
    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir).unwrap() {
            let path = entry.unwrap().path();
            let name = path.file_name().unwrap().to_string_lossy().to_string();
            if path.is_dir() {
                if name != "tests" && name != "target" {
                    stack.push(path);
                }
                continue;
            }
            if path.extension().is_none_or(|e| e != "rs") || name == "tests.rs" || name == "migrations.rs" {
                continue;
            }
            let text = std::fs::read_to_string(&path).unwrap();
            // Test modules sit at the end of a file.
            let code = text.split("#[cfg(test)]").next().unwrap_or("");
            let n = code.lines().filter(|l| is_writer(l)).count();
            if n > 0 {
                found.insert(path.strip_prefix(crates).unwrap().display().to_string().replace('\\', "/"), n);
            }
        }
    }
    found
}

#[test]
fn every_statement_that_rewrites_messages_is_checked_against_append_only_notes() {
    let crates = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    let want: BTreeMap<String, usize> = WRITERS.iter().map(|(f, n, _)| (f.to_string(), *n)).collect();
    assert_eq!(
        writers(crates),
        want,
        "a statement that updates or deletes session_messages changed: check it never edits, moves or deletes a context note \
         (appv3_db::KEPT_NOTE_KEYS), then list it in WRITERS in agent/tests/note_rows.rs"
    );
}
