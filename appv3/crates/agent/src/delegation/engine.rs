//! Starting a delegated session: a copy of its sender. It runs the same
//! agent (prompt, tools, skills) on the same model and thinking level, so
//! its requests open with its sender's bytes and read the same prompt
//! cache; only its row's `parent_session_id` (and the link) make it work
//! for another session. A fork also starts with its sender's conversation.

use appv3_db::{self as db, DbPool, SessionMessage};
use serde_json::{json, Value};
use std::collections::HashSet;

/// Most characters of a delegated session's answer its sender receives.
pub const MAX_REPORT_CHARS: usize = crate::workspace_messages::MAX_REPLY_CHARS;

/// Key of a copied row's `extra`: the session it was copied from (API id).
pub const FORKED_FROM: &str = "forked_from";

/// Create the row of a new delegated session of `sender` in `workspace` and
/// open its link: the sender's model, thinking level and interaction mode,
/// and, when `fork`, a copy of its conversation. `task` (the sender's own
/// words) titles it. Returns the row's API id and the link's handle.
pub async fn create_session(pool: &DbPool, sender: &str, workspace: &str, task: &str, reply: bool, fork: bool) -> anyhow::Result<(String, String)> {
    let sender_row = db::get_session(pool, sender).await?;
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    let nonempty = |v: Option<String>| v.filter(|s| !s.is_empty());
    db::create_session(
        pool,
        db::NewSession {
            id: Some(id),
            parent_session_id: Some(sender.to_string()),
            workspace: workspace.to_string(),
            model: nonempty(sender_row.as_ref().and_then(|r| r.model.clone())),
            thinking_level: nonempty(sender_row.as_ref().and_then(|r| r.thinking_level.clone())),
            // A sender in Plan mode hands out read-only work: Plan mode
            // without the plan tools (`interaction_mode::follow_lead`).
            interaction_mode: Some(nonempty(sender_row.as_ref().map(|r| r.interaction_mode.clone())).unwrap_or_else(|| "code".into())),
            ..Default::default()
        },
    )
    .await?;
    if fork {
        let rows = db::llm_window_rows(pool, sender, true).await?;
        let copies = fork_rows(rows, &db::codec::api_uuid(sender));
        db::insert_message_copies(pool, &sid, &copies).await?;
        tracing::info!("delegation_forked session_id={} from={} rows={}", sid, sender, copies.len());
    }
    // A copy on another checkout of its sender's repository keeps its
    // sender's prompt (and so its prompt cache); this note, pinned so a
    // compaction keeps it, says where it works instead.
    let prompt_ws = match &sender_row {
        Some(r) => prompt_workspace_of(pool, workspace, r).await,
        None => workspace.to_string(),
    };
    if !crate::workspace_messages::same_path(&prompt_ws, workspace) {
        let mut note = db::NewMessage::user(moved_note(&prompt_ws, workspace, fork));
        note.extra = Some(serde_json::Map::from_iter([("hidden_from_user".into(), json!(true)), ("hidden_from_summary".into(), json!(true))]));
        note.kind = Some(db::kind::NOTE.into());
        note.pinned = Some(true);
        db::save_message(pool, &sid, note).await?;
    }
    let link = super::link(pool, sender, &sid, reply).await?;
    let clean = task.split_whitespace().collect::<Vec<_>>().join(" ");
    let title = format!("{}: {}", link.handle, clean.chars().take(60).collect::<String>());
    db::update_session(pool, &sid, db::SessionUpdate { agent_name: Some(Some(link.handle.clone())), title: Some(Some(title)), ..Default::default() }).await?;
    Ok((sid, link.handle))
}

/// The note a copy that works on another checkout than its prompt names
/// starts with.
pub fn moved_note(prompt_ws: &str, workspace: &str, fork: bool) -> String {
    let above = if fork { " and the conversation above" } else { "" };
    format!(
        "[Your workspace is now {workspace}, another checkout (git worktree) of the same repository. Your system prompt{above} still name {prompt_ws}, but your tools run in {workspace}: read, edit and run commands there, and leave {prompt_ws} to the agents working in it.]"
    )
}

/// The workspace whose instructions and path a session's system prompt
/// shows. A delegated session on another checkout of the repository its
/// sender works in shows its sender's (recursively), so a copy's prompt
/// stays its sender's byte for byte; everywhere else, its own.
pub async fn prompt_workspace(pool: &DbPool, row: &db::ChatSession) -> String {
    let Some(parent) = row.parent_session_id.as_deref() else { return row.workspace.clone() };
    match db::get_session(pool, parent).await.ok().flatten() {
        Some(p) => Box::pin(prompt_workspace_of(pool, &row.workspace, &p)).await,
        None => row.workspace.clone(),
    }
}

/// [`prompt_workspace`] of a session in `workspace` sent by `sender`.
async fn prompt_workspace_of(pool: &DbPool, workspace: &str, sender: &db::ChatSession) -> String {
    if crate::workspace_messages::same_path(workspace, &sender.workspace) {
        return Box::pin(prompt_workspace(pool, sender)).await;
    }
    if workspace.is_empty() || sender.workspace.is_empty() || repo_of(workspace).await != repo_of(&sender.workspace).await {
        return workspace.to_string();
    }
    Box::pin(prompt_workspace(pool, sender)).await
}

/// The main checkout a repository's checkout belongs to (a folder that is
/// no checkout's top is its own).
async fn repo_of(path: &str) -> std::path::PathBuf {
    use crate::worktrees::{canonical, placement, Placement};
    match placement(std::path::Path::new(path)).await {
        Placement::Worktree { source, .. } => canonical(std::path::Path::new(&source)),
        Placement::Repo | Placement::Folder { .. } => canonical(std::path::Path::new(path)),
    }
}

/// The rows a fork of `from` starts with, from `from`'s LLM window:
///
/// - cut before the last step that is still running (an assistant row whose
///   calls do not all have results yet: the very step that is starting this
///   fork, maybe with sibling `team` calls), so forks started together share
///   one prefix and none sees a call it cannot answer;
/// - without `usage`, so the tokens the source paid for are not counted
///   again in the fork's cost;
/// - each marked [`FORKED_FROM`], so the transcript can set them apart.
pub fn fork_rows(mut rows: Vec<SessionMessage>, from: &str) -> Vec<SessionMessage> {
    if let Some(cut) = running_step(&rows) {
        rows.truncate(cut);
    }
    for r in &mut rows {
        let mut extra = r.extra_json().and_then(|v| v.as_object().cloned()).unwrap_or_default();
        extra.remove("usage");
        extra.insert(FORKED_FROM.into(), json!(from));
        r.extra = Some(Value::Object(extra).to_string());
    }
    rows
}

/// Index of the last assistant row with a call that has no result after it.
fn running_step(rows: &[SessionMessage]) -> Option<usize> {
    let (at, call) = rows.iter().enumerate().rev().find(|(_, r)| r.role == "assistant" && r.tool_calls_json().is_some_and(|c| c.as_array().is_some_and(|a| !a.is_empty())))?;
    let answered: HashSet<&str> = rows[at + 1..].iter().filter(|r| r.role == "tool").filter_map(|r| r.tool_call_id.as_deref()).collect();
    let calls = call.tool_calls_json().unwrap_or_default();
    let ids = calls.as_array().into_iter().flatten().filter_map(|c| c.get("id").and_then(Value::as_str));
    let open = ids.into_iter().any(|id| !answered.contains(id));
    open.then_some(at)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(role: &str, content: &str, calls: Option<&str>, call_id: Option<&str>, extra: Option<&str>) -> SessionMessage {
        SessionMessage {
            id: String::new(),
            session_id: String::new(),
            role: role.into(),
            content: Some(content.into()),
            reasoning_content: None,
            tool_calls: calls.map(String::from),
            tool_call_id: call_id.map(String::from),
            name: None,
            extra: extra.map(String::from),
            created_at: String::new(),
            seq: 0,
            kind: "chat".into(),
            pinned: false,
        }
    }

    fn call(id: &str) -> String {
        format!(r#"[{{"id":"{id}","type":"function","function":{{"name":"team","arguments":"{{}}"}}}}]"#)
    }

    #[test]
    fn a_fork_leaves_out_the_step_that_started_it() {
        let rows = vec![
            row("user", "read it", None, None, None),
            row("assistant", "", Some(&call("c1")), None, None),
            row("tool", "file", None, Some("c1"), None),
            row("assistant", "", Some(&call("c2")), None, None),
        ];
        let out = fork_rows(rows, "s");
        assert_eq!(out.iter().map(|r| r.role.as_str()).collect::<Vec<_>>(), ["user", "assistant", "tool"]);
    }

    #[test]
    fn a_fork_keeps_a_finished_step_whole() {
        let rows = vec![row("user", "go", None, None, None), row("assistant", "", Some(&call("c1")), None, None), row("tool", "ok", None, Some("c1"), None)];
        assert_eq!(fork_rows(rows, "s").len(), 3);
    }

    #[test]
    fn copied_rows_drop_usage_and_name_their_source() {
        let rows = vec![row("assistant", "hi", None, None, Some(r#"{"usage":{"total_tokens":9},"model":"m"}"#))];
        let e = fork_rows(rows, "abc")[0].extra_json().unwrap();
        assert_eq!((e.get("usage"), e["model"].as_str(), e[FORKED_FROM].as_str()), (None, Some("m"), Some("abc")));
    }
}
