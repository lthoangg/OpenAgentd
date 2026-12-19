//! Starting a delegated session: a copy of its sender. It runs the same
//! agent (prompt, tools, skills) on the same model and thinking level, so
//! its requests open with its sender's bytes and read the same prompt
//! cache; only its row's `parent_session_id` (and the link) make it work
//! for another session. A fork also starts with its sender's conversation.

use appv3_db::{self as db, DbPool, SessionMessage};
use serde_json::{json, Value};
use std::collections::HashSet;

use crate::profiles::ProfileCopy;
use crate::workspace_note::{self, AnnounceEvent};

/// Most characters of a delegated session's answer its sender receives.
pub const MAX_REPORT_CHARS: usize = crate::workspace_messages::MAX_REPLY_CHARS;

/// Key of a copied row's `extra`: the session it was copied from (API id).
pub const FORKED_FROM: &str = "forked_from";

/// Create the row of a new delegated session of `sender` in `workspace` and
/// open its link. Without `profile` it is a copy of its sender: the sender's
/// profile copy, model and thinking level, and when `fork` a copy of the
/// sender's conversation. With `profile` (from `agent:` in `team`) it runs
/// that profile, on the profile's model when it names one, and never forks.
/// Its handle (`agent#1`, or `media#1` for a profile) is its title until its
/// first turn titles it `<handle>: <title>` from the task (`hooks::title`).
/// Returns the row's API id, the link's handle, and whether it forked.
pub async fn create_session(pool: &DbPool, sender: &str, workspace: &str, reply: bool, fork: bool, profile: Option<ProfileCopy>) -> anyhow::Result<(String, String, bool)> {
    let sender_row = db::get_session(pool, sender).await?;
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    let nonempty = |v: Option<String>| v.filter(|s| !s.is_empty());
    let mut model = nonempty(sender_row.as_ref().and_then(|r| r.model.clone()));
    let mut thinking_level = nonempty(sender_row.as_ref().and_then(|r| r.thinking_level.clone()));
    let sender_workspace = sender_row.as_ref().map(|r| r.workspace.clone()).unwrap_or_default();
    let (copy, prefix, fork) = match profile {
        Some(p) => {
            if p.model.is_some() {
                model = p.model.clone();
                thinking_level = p.thinking_level.clone();
            } else if p.thinking_level.is_some() {
                thinking_level = p.thinking_level.clone();
            }
            let prefix = p.name.clone();
            (p, prefix, false)
        }
        None => (crate::session_profile::ensure(pool, sender, &sender_workspace).await?, super::HANDLE_PREFIX.to_string(), fork),
    };
    db::create_session(
        pool,
        db::NewSession {
            id: Some(id),
            parent_session_id: Some(sender.to_string()),
            workspace: workspace.to_string(),
            model,
            thinking_level,
            agent_profile: Some(serde_json::to_string(&copy)?),
            ..Default::default()
        },
    )
    .await?;
    // The row exists now: a failure below must not leave a half-made session
    // in the sender's list.
    match set_up(pool, sender, sender_row.as_ref(), &sid, workspace, reply, fork, &prefix).await {
        Ok(handle) => Ok((sid, handle, fork)),
        Err(e) => {
            if let Err(cleanup) = db::delete_session_rows(pool, &sid).await {
                tracing::warn!("delegation_cleanup_failed session_id={} error={}", sid, cleanup);
            }
            Err(e)
        }
    }
}

/// Everything a new delegated session gets after its row: the copied
/// conversation, the notes, and the link to its sender. Returns its handle.
#[allow(clippy::too_many_arguments)]
async fn set_up(pool: &DbPool, sender: &str, sender_row: Option<&db::ChatSession>, sid: &str, workspace: &str, reply: bool, fork: bool, prefix: &str) -> anyhow::Result<String> {
    if fork {
        let rows = db::llm_window_rows(pool, sender, true).await?;
        let copies = fork_rows(rows, &db::codec::api_uuid(sender));
        db::insert_message_copies(pool, sid, &copies).await?;
        crate::session_frozen::copy(pool, sender, sid).await?;
        tracing::info!("delegation_forked session_id={} from={} rows={}", sid, sender, copies.len());
        // The copied conversation holds its sender's `<workspace>` notes.
        if let Some(path) = sender_row.and_then(|r| r.announced_workspace.clone()) {
            workspace_note::transition(pool, sid, AnnounceEvent::Inherit { path }).await?;
        }
    }
    // Before the task: a new copy is told where it works first, and a fork
    // on another folder that it moved there.
    workspace_note::transition(pool, sid, AnnounceEvent::sync(workspace)).await?;
    crate::global_note::ensure(pool, sid).await?;
    crate::memory_note::ensure(pool, sid, workspace).await?;
    crate::skills_note::ensure(pool, sid, workspace).await?;
    crate::agents_note::ensure(pool, sid, workspace).await?;
    crate::date_note::ensure(pool, sid).await?;
    if fork {
        crate::agent::attribution::initialize_fork(pool, sid).await?;
    } else {
        crate::agent::attribution::ensure(pool, sid).await?;
    }
    let link = super::link_as(pool, sender, sid, reply, prefix).await?;
    db::update_session(pool, sid, db::SessionUpdate { agent_name: Some(Some(link.handle.clone())), title: Some(Some(link.handle.clone())), ..Default::default() }).await?;
    Ok(link.handle)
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
