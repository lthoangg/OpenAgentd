//! A stored state machine's status column moves through its writer only
//! (`appv3/AGENTS.md` → State machines). This scans the query layer for
//! every `UPDATE … SET … status = …` and holds it to one list: each table
//! with a status ([`appv3_db::migrations::STATUS_VALUES`]) is written from
//! its own query file, and the write is guarded on the status it moves from,
//! so a stale copy can never write an old status back. A new status write
//! fails here until it is added with its guard, or its reason.

use std::path::{Path, PathBuf};

/// (table, query file, reason when the write carries no `status` guard).
const WRITERS: &[(&str, &str, Option<&str>)] = &[
    ("pending_questions", "questions.rs", None),
    ("side_questions", "side_questions.rs", None),
    ("delegations", "delegations.rs", None),
    ("inflight_turns", "inflight.rs", None),
    ("scheduled_task", "tasks.rs", None),
    // The goal's transition reads the live row and writes it inside one
    // BEGIN IMMEDIATE transaction, so nothing moves it in between.
    ("session_goals", "goals.rs", Some("read and written in one BEGIN IMMEDIATE")),
];

fn rust_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_files(&path, out);
        } else if path.extension().is_some_and(|e| e == "rs") {
            out.push(path);
        }
    }
}

/// Each `UPDATE <table> SET …` statement in `text`, up to the end of its string.
fn updates(text: &str) -> Vec<(String, String)> {
    let mut found = vec![];
    let mut rest = text;
    while let Some(at) = rest.find("UPDATE ") {
        let tail = &rest[at + "UPDATE ".len()..];
        let end = ["\"#", "\",", "\")"].iter().filter_map(|m| tail.find(m)).min().unwrap_or(tail.len());
        let stmt = &tail[..end];
        if let Some((table, after)) = stmt.split_once(" SET ") {
            found.push((table.trim().to_string(), after.to_string()));
        }
        rest = &tail[end..];
    }
    found
}

#[test]
fn status_columns_are_written_only_by_their_machine_and_guarded() {
    let queries = Path::new(env!("CARGO_MANIFEST_DIR")).join("src").join("queries");
    let mut files = vec![];
    rust_files(&queries, &mut files);
    let mut problems = vec![];
    for path in files {
        let text = std::fs::read_to_string(&path).unwrap();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        for (table, after) in updates(&text) {
            let (set, filter) = after.split_once("WHERE").unwrap_or((after.as_str(), ""));
            if !set.contains("status =") {
                continue;
            }
            match WRITERS.iter().find(|(t, _, _)| *t == table) {
                None => problems.push(format!("{name}: `{table}` status is written but has no machine writer listed")),
                Some((_, file, _)) if *file != name => problems.push(format!("{name}: `{table}` status may be written only from {file}")),
                Some((_, _, None)) if !filter.contains("status =") => problems.push(format!("{name}: `{table}` status write is not guarded on the status it moves from")),
                Some(_) => {}
            }
        }
    }
    assert!(problems.is_empty(), "{}", problems.join("\n"));
    for (table, _, _) in WRITERS {
        assert!(appv3_db::migrations::STATUS_VALUES.iter().any(|(t, _)| t == table), "{table} has no STATUS_VALUES list");
    }
}

#[test]
fn the_scan_sees_an_unguarded_write() {
    let found = updates(r#"sqlx::query("UPDATE scheduled_task SET status = ? WHERE id = ?")"#);
    assert_eq!(found, vec![("scheduled_task".to_string(), "status = ? WHERE id = ?".to_string())]);
}
