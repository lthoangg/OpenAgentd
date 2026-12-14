//! How a session is told which agent profiles it may start with `team`:
//! hidden, pinned `<agents>` notes in its history, so the `team` tool's own
//! text stays fixed. It follows `skills_note`: the first note lists the
//! agents, a later turn that finds the list changed (a profile added,
//! removed or edited, a move to another project) appends a note with only
//! the change, and compaction restates the list in one full note
//! (`hooks::summarization`). Only profiles that allow an agent to start them
//! are listed, and not the default one, which is what a copy of a default
//! session already is. With no such profile, no note is written.

use appv3_db::{self as db, DbPool, NewMessage};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

pub use appv3_db::AGENTS_NOTE_KEY;

/// Profile name to description.
pub type Agents = BTreeMap<String, String>;

/// `extra.agents_note`: the full list as of the note, and whether its text
/// is that list (`full`) or the change since the note before.
#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct Record {
    pub full: bool,
    pub agents: Agents,
}

impl Record {
    pub fn of(extra: Option<&Map<String, Value>>) -> Option<Record> {
        extra.and_then(|e| e.get(AGENTS_NOTE_KEY)).and_then(|v| serde_json::from_value(v.clone()).ok())
    }
}

fn line(name: &str, description: &str) -> String {
    format!("- **{name}**: {description}")
}

/// The note listing every agent in `agents`.
pub fn full_text(agents: &Agents) -> String {
    let body = if agents.is_empty() {
        "No agents can be started.".to_string()
    } else {
        let mut lines = vec!["Agents you can start with `team` (pass the name as `agent`):".to_string()];
        lines.extend(agents.iter().map(|(n, d)| line(n, d)));
        lines.join("\n")
    };
    format!("<agents>\n{body}\n</agents>")
}

/// The note saying how `now` differs from `before`; `None` when it does not.
pub fn delta_text(before: &Agents, now: &Agents) -> Option<String> {
    let added: Vec<String> = now.iter().filter(|(n, _)| !before.contains_key(*n)).map(|(n, d)| line(n, d)).collect();
    let changed: Vec<String> = now.iter().filter(|(n, d)| before.get(*n).is_some_and(|b| b != *d)).map(|(n, d)| line(n, d)).collect();
    let removed: Vec<&str> = before.keys().filter(|n| !now.contains_key(*n)).map(String::as_str).collect();
    if added.is_empty() && changed.is_empty() && removed.is_empty() {
        return None;
    }
    let mut parts = vec!["The agents changed since the list above.".to_string()];
    if !added.is_empty() {
        parts.push(format!("Agents added:\n{}", added.join("\n")));
    }
    if !removed.is_empty() {
        parts.push(format!("Agents removed (they can no longer be started): {}", removed.join(", ")));
    }
    if !changed.is_empty() {
        parts.push(format!("Agents changed:\n{}", changed.join("\n")));
    }
    Some(format!("<agents>\n{}\n</agents>", parts.join("\n")))
}

/// A hidden, pinned agents note.
pub fn note(text: String, record: &Record) -> NewMessage {
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert(AGENTS_NOTE_KEY.into(), serde_json::to_value(record).unwrap_or(Value::Null));
    NewMessage { kind: Some(db::kind::NOTE.into()), pinned: Some(true), extra: Some(extra), ..NewMessage::user(text) }
}

/// The agents a session working in `workspace` may start.
pub fn startable(workspace: &str) -> Agents {
    let ws = (!workspace.is_empty()).then_some(workspace);
    crate::profiles::load_live(ws).profiles.into_iter().filter(|p| p.model_invocable && !p.is_default).map(|p| (p.name, p.description)).collect()
}

/// Save the session's first agents note, or a note with the change since
/// its newest one. `Ok(true)` when a note was saved.
pub async fn ensure(pool: &DbPool, sid: &str, workspace: &str) -> anyhow::Result<bool> {
    let ws = workspace.to_string();
    // Reads every profile file; keep that disk walk off the async worker.
    let now = tokio::task::spawn_blocking(move || startable(&ws)).await?;
    ensure_with(pool, sid, now).await
}

/// [`ensure`] with the list read already.
pub async fn ensure_with(pool: &DbPool, sid: &str, now: Agents) -> anyhow::Result<bool> {
    let newest = db::newest_agents_note(pool, sid).await?.and_then(|v| serde_json::from_value::<Record>(v).ok());
    let (text, full) = match &newest {
        None if now.is_empty() => return Ok(false),
        None => (full_text(&now), true),
        Some(r) => match delta_text(&r.agents, &now) {
            Some(t) => (t, false),
            None => return Ok(false),
        },
    };
    let record = Record { full, agents: now };
    db::save_message(pool, sid, note(text, &record)).await?;
    tracing::info!("agents_note_saved session_id={} full={} agents={}", sid, full, record.agents.len());
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agents(pairs: &[(&str, &str)]) -> Agents {
        pairs.iter().map(|(n, d)| (n.to_string(), d.to_string())).collect()
    }

    #[test]
    fn a_delta_names_what_was_added_removed_and_changed() {
        let before = agents(&[("media", "Edits video."), ("writer", "Writes docs."), ("old", "Gone soon.")]);
        let now = agents(&[("media", "Edits video and thumbnails."), ("writer", "Writes docs."), ("scout", "Maps code.")]);
        assert_eq!(
            delta_text(&before, &now).unwrap(),
            "<agents>\nThe agents changed since the list above.\nAgents added:\n- **scout**: Maps code.\nAgents removed (they can no longer be started): old\nAgents changed:\n- **media**: Edits video and thumbnails.\n</agents>"
        );
        assert_eq!(delta_text(&now, &now), None);
    }

    #[test]
    fn the_full_note_lists_each_agent_by_name() {
        assert_eq!(
            full_text(&agents(&[("media", "Edits video.")])),
            "<agents>\nAgents you can start with `team` (pass the name as `agent`):\n- **media**: Edits video.\n</agents>"
        );
    }
}
