//! How a session is told which skills it may load: hidden, pinned
//! `<available_skills>` notes in its history. The `skill` tool's own text
//! is fixed, so the tools block is the same for every user.
//!
//! The first note lists the skills, saved before the first message a turn
//! sends. A later turn that finds the list changed (a skill installed,
//! removed or edited, a move to another workspace) appends a note with
//! only the change; notes are append-only. A removed skill refuses to load
//! (`skills::SkillTool`). Every note's record holds the full list as of it,
//! which the next comparison reads and compaction restates in one full
//! note when it folds the notes away (`hooks::summarization`). A fork
//! copies the notes with the conversation; an undo keeps them.

use appv3_db::{self as db, DbPool, NewMessage};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::path::Path;

pub use appv3_db::SKILLS_NOTE_KEY;

/// Skill name to description.
pub type Skills = BTreeMap<String, String>;

/// `extra.skills_note`: the full list as of the note, and whether its text
/// is that list (`full`) or the change since the note before.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct Record {
    pub full: bool,
    pub skills: Skills,
}

impl Record {
    /// The record a note's `extra` holds, if it is a skills note.
    pub fn of(extra: Option<&Map<String, Value>>) -> Option<Record> {
        extra.and_then(|e| e.get(SKILLS_NOTE_KEY)).and_then(|v| serde_json::from_value(v.clone()).ok())
    }
}

fn line(name: &str, description: &str) -> String {
    format!("- **{name}**: {description}")
}

/// The note listing every skill in `skills`.
pub fn full_text(skills: &Skills) -> String {
    let body = if skills.is_empty() {
        "No skills are installed.".to_string()
    } else {
        let mut lines = vec!["Skills you can load with the `skill` tool:".to_string()];
        lines.extend(skills.iter().map(|(n, d)| line(n, d)));
        lines.join("\n")
    };
    format!("<available_skills>\n{body}\n</available_skills>")
}

/// The note saying how `now` differs from `before`; `None` when it does not.
pub fn delta_text(before: &Skills, now: &Skills) -> Option<String> {
    let added: Vec<String> = now.iter().filter(|(n, _)| !before.contains_key(*n)).map(|(n, d)| line(n, d)).collect();
    let changed: Vec<String> = now.iter().filter(|(n, d)| before.get(*n).is_some_and(|b| b != *d)).map(|(n, d)| line(n, d)).collect();
    let removed: Vec<&str> = before.keys().filter(|n| !now.contains_key(*n)).map(String::as_str).collect();
    if added.is_empty() && changed.is_empty() && removed.is_empty() {
        return None;
    }
    let mut parts = vec!["The skills changed since the list above.".to_string()];
    if !added.is_empty() {
        parts.push(format!("Skills added:\n{}", added.join("\n")));
    }
    if !removed.is_empty() {
        parts.push(format!("Skills removed (they can no longer be loaded): {}", removed.join(", ")));
    }
    if !changed.is_empty() {
        parts.push(format!("Skills changed:\n{}", changed.join("\n")));
    }
    Some(format!("<available_skills>\n{}\n</available_skills>", parts.join("\n")))
}

/// A hidden, pinned skills note.
pub fn note(text: String, record: &Record) -> NewMessage {
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert(SKILLS_NOTE_KEY.into(), serde_json::to_value(record).unwrap_or(Value::Null));
    NewMessage { kind: Some(db::kind::NOTE.into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user(text) }
}

/// Save the session's first skills note, or a note with the change since
/// its newest one. `Ok(true)` when a note was saved.
pub async fn ensure(pool: &DbPool, sid: &str, workspace: &str) -> anyhow::Result<bool> {
    let ws = (!workspace.is_empty()).then(|| appv3_tools::paths::resolve(Path::new(workspace)));
    // Reads every SKILL.md; keep that disk walk off the async worker.
    let now = tokio::task::spawn_blocking(move || crate::skills::model_skills(ws.as_deref())).await?;
    ensure_with(pool, sid, now).await
}

/// [`ensure`] with the list read already.
pub async fn ensure_with(pool: &DbPool, sid: &str, now: Skills) -> anyhow::Result<bool> {
    let newest = db::newest_skills_note(pool, sid).await?.and_then(|v| serde_json::from_value::<Record>(v).ok());
    let (text, full) = match &newest {
        None => (full_text(&now), true),
        Some(r) => match delta_text(&r.skills, &now) {
            Some(t) => (t, false),
            None => return Ok(false),
        },
    };
    let record = Record { full, skills: now };
    db::save_message(pool, sid, note(text, &record)).await?;
    tracing::info!("skills_note_saved session_id={} full={} skills={}", sid, full, record.skills.len());
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skills(pairs: &[(&str, &str)]) -> Skills {
        pairs.iter().map(|(n, d)| (n.to_string(), d.to_string())).collect()
    }

    #[test]
    fn a_delta_names_what_was_added_removed_and_changed() {
        let before = skills(&[("deploy", "Ship it."), ("lint", "Check it."), ("old", "Gone soon.")]);
        let now = skills(&[("deploy", "Ship it to production."), ("lint", "Check it."), ("review", "Review it.")]);
        assert_eq!(
            delta_text(&before, &now).unwrap(),
            "<available_skills>\nThe skills changed since the list above.\nSkills added:\n- **review**: Review it.\nSkills removed (they can no longer be loaded): old\nSkills changed:\n- **deploy**: Ship it to production.\n</available_skills>"
        );
        assert_eq!(delta_text(&now, &now), None);
        assert_eq!(full_text(&Skills::new()), "<available_skills>\nNo skills are installed.\n</available_skills>");
    }
}
