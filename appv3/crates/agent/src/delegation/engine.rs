//! Starting a delegated session: a copy of its sender. It runs the same
//! agent (prompt, tools, skills) on the same model and thinking level, so
//! its requests open with its sender's bytes and read the same prompt
//! cache; only its row's `parent_session_id` (and the link) make it work
//! for another session. A fork also starts with its sender's conversation.
//! Settings can name two lower model layers ([`layer_model`]): agents that
//! edit or review run the middle one, agents that explore the fast one. An
//! agent on another model than its sender's never forks, since a fork is
//! worth it only for the sender's prompt cache. Review and explore agents
//! never fork, and their turns leave out the tools that change things
//! (`tool_registry::READ_ONLY_WITHHELD`).

use appv3_db::{self as db, DbPool, SessionMessage};
use serde_json::{json, Value};
use std::collections::HashSet;

use crate::workspace_note::{self, AnnounceEvent};

/// Most characters of a delegated session's answer its sender receives.
pub const MAX_REPORT_CHARS: usize = crate::workspace_messages::MAX_REPLY_CHARS;

/// Key of a copied row's `extra`: the session it was copied from (API id).
pub const FORKED_FROM: &str = "forked_from";

/// Create the row of a new delegated session of `sender` in `workspace` and
/// open its link, on the model [`layer_model`] picks for `job`. When `fork`
/// and that model and thinking level are the sender's, it starts with a copy
/// of the sender's conversation; on another model it starts fresh. Its
/// handle (`agent#1`) is its title: the task is its first message, not its
/// name. Returns the row's API id, the link's handle, and whether it forked.
pub async fn create_session(pool: &DbPool, sender: &str, workspace: &str, reply: bool, fork: bool, job: Job) -> anyhow::Result<(String, String, bool)> {
    let sender_row = db::get_session(pool, sender).await?;
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    let nonempty = |v: Option<String>| v.filter(|s| !s.is_empty());
    let sender_model = nonempty(sender_row.as_ref().and_then(|r| r.model.clone()));
    let sender_level = nonempty(sender_row.as_ref().and_then(|r| r.thinking_level.clone()));
    let settings = appv3_core::runtime_settings::agent_settings().unwrap_or_default();
    let Layer { model, thinking_level, may_fork } = layer_model(&settings, job, sender_model, sender_level);
    let read_only = job != Job::Full;
    let fork = fork && !read_only && may_fork;
    db::create_session(
        pool,
        db::NewSession { id: Some(id), parent_session_id: Some(sender.to_string()), workspace: workspace.to_string(), model, thinking_level, read_only, ..Default::default() },
    )
    .await?;
    // The row exists now: a failure below must not leave a half-made session
    // in the sender's list.
    match set_up(pool, sender, sender_row.as_ref(), &sid, workspace, reply, fork).await {
        Ok(handle) => Ok((sid, handle, fork)),
        Err(e) => {
            if let Err(cleanup) = db::delete_session_rows(pool, &sid).await {
                tracing::warn!("delegation_cleanup_failed session_id={} error={}", sid, cleanup);
            }
            Err(e)
        }
    }
}

/// The work a delegated session is started for; it picks the model layer.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Job {
    /// Changes files: every tool, on the middle layer.
    #[default]
    Full,
    /// Reviews work: read-only tools, on the middle layer.
    Review,
    /// Finds facts: read-only tools, on the fast layer.
    Explore,
}

/// The model a delegated session runs, from [`layer_model`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Layer {
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    /// It runs its sender's model and thinking level, so a fork reads the
    /// sender's prompt cache. A session on another model never forks.
    pub may_fork: bool,
}

/// The model and thinking level for `job`, from the layers in Settings. An
/// empty layer uses the one above it: explore, then edit and review
/// (`agent_model`), then the sender's own model (the top layer). A layer's
/// level goes with its model; unset means the model's default.
pub fn layer_model(settings: &appv3_core::runtime_settings::AgentSettings, job: Job, sender_model: Option<String>, sender_level: Option<String>) -> Layer {
    let explore = (job == Job::Explore).then(|| settings.explore_model.clone().map(|m| (m, settings.explore_thinking_level.clone()))).flatten();
    let middle = || settings.agent_model.clone().map(|m| (m, settings.agent_thinking_level.clone()));
    match explore.or_else(middle) {
        Some((model, level)) => {
            let may_fork = sender_model.as_deref() == Some(model.as_str()) && sender_level == level;
            Layer { model: Some(model), thinking_level: level, may_fork }
        }
        None => Layer { model: sender_model, thinking_level: sender_level, may_fork: true },
    }
}

/// Everything a new delegated session gets after its row: the copied
/// conversation, the notes, and the link to its sender. Returns its handle.
async fn set_up(pool: &DbPool, sender: &str, sender_row: Option<&db::ChatSession>, sid: &str, workspace: &str, reply: bool, fork: bool) -> anyhow::Result<String> {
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
    crate::date_note::ensure(pool, sid).await?;
    let link = super::link(pool, sender, sid, reply).await?;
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

    #[test]
    fn each_job_runs_its_layer_and_an_empty_layer_uses_the_one_above() {
        use appv3_core::runtime_settings::AgentSettings;
        let s = |agent: Option<&str>, explore: Option<&str>| AgentSettings {
            agent_model: agent.map(String::from),
            agent_thinking_level: agent.map(|_| "medium".into()),
            explore_model: explore.map(String::from),
            explore_thinking_level: explore.map(|_| "low".into()),
            ..Default::default()
        };
        let pick = |settings: &AgentSettings, job| {
            let l = layer_model(settings, job, Some("p:strong".into()), Some("high".into()));
            (l.model.unwrap(), l.thinking_level, l.may_fork)
        };
        let (strong, mid, fast) =
            (("p:strong".to_string(), Some("high".to_string())), ("p:mid".to_string(), Some("medium".to_string())), ("p:fast".to_string(), Some("low".to_string())));
        let row = |(m, l): &(String, Option<String>), fork| (m.clone(), l.clone(), fork);
        // Nothing set: every job on the sender's model, and a fork is allowed.
        for job in [Job::Full, Job::Review, Job::Explore] {
            assert_eq!(pick(&s(None, None), job), row(&strong, true), "{job:?}");
        }
        // Middle layer set: edit and review move there, explore follows it.
        for job in [Job::Full, Job::Review, Job::Explore] {
            assert_eq!(pick(&s(Some("p:mid"), None), job), row(&mid, false), "{job:?}");
        }
        // Fast layer set alone: only explore moves.
        assert_eq!(pick(&s(None, Some("p:fast")), Job::Explore), row(&fast, false));
        assert_eq!(pick(&s(None, Some("p:fast")), Job::Full), row(&strong, true));
        assert_eq!(pick(&s(None, Some("p:fast")), Job::Review), row(&strong, true));
        // Both set.
        assert_eq!(pick(&s(Some("p:mid"), Some("p:fast")), Job::Full), row(&mid, false));
        assert_eq!(pick(&s(Some("p:mid"), Some("p:fast")), Job::Explore), row(&fast, false));
    }

    #[test]
    fn a_layer_equal_to_the_senders_model_and_level_may_fork() {
        use appv3_core::runtime_settings::AgentSettings;
        let mid = AgentSettings { agent_model: Some("p:mid".into()), agent_thinking_level: Some("medium".into()), ..Default::default() };
        let same = layer_model(&mid, Job::Full, Some("p:mid".into()), Some("medium".into()));
        assert!(same.may_fork, "an agent of a middle-layer agent forks");
        let other_level = layer_model(&mid, Job::Full, Some("p:mid".into()), Some("high".into()));
        assert!(!other_level.may_fork, "another thinking level reads another cache");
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
