//! The agent a delegated session runs: its profile's prompt, tools and
//! model, plus the rules for working for another agent. A delegated session
//! is an ordinary session whose `parent_session_id` is the sender, so the
//! manager starts it like any other, from its row, after a restart too.

use crate::agent::Agent;
use crate::loader::{self, AgentConfig, ProviderFactory, DEFAULT_NEW_USER_MODEL};
use crate::session::AgentSession;
use appv3_db::{self as db, ChatSession, DbPool};
use appv3_providers::Kwargs;
use appv3_tools::ToolRef;
use serde_json::json;
use std::collections::HashSet;
use std::sync::Arc;

/// Most characters of a delegated session's answer its sender receives.
pub const MAX_REPORT_CHARS: usize = crate::workspace_messages::MAX_REPLY_CHARS;

pub fn agents_dir() -> std::path::PathBuf {
    appv3_tools::denied::resolve(&appv3_core::settings::settings().agents_dir)
}

/// The model a delegated session runs on when the sender names none: its
/// profile's own model, else the sender's, else the default.
pub fn delegated_model(cfg: &AgentConfig, sender_model: Option<String>) -> String {
    if let Some(m) = cfg.model.clone().filter(|m| !m.is_empty() && m != DEFAULT_NEW_USER_MODEL) {
        m
    } else if let Some(m) = sender_model.filter(|m| !m.is_empty()) {
        m
    } else {
        cfg.model.clone().filter(|m| !m.is_empty()).unwrap_or_else(|| DEFAULT_NEW_USER_MODEL.into())
    }
}

/// The tools a delegated session gets: the ones its profile lists that an
/// agent working for another may have (`tool_registry::member_tool`), then
/// the ones every agent gets. The tools a session adds (`team`, ...) come
/// per turn from the registry.
fn delegated_tools(listed: &[String]) -> Vec<ToolRef> {
    let mut out: Vec<ToolRef> = vec![];
    let mut seen = HashSet::new();
    for n in listed {
        let Some(t) = crate::tool_registry::member_tool(n) else { continue };
        if seen.insert(n.clone()) {
            out.push(t);
        }
    }
    for t in crate::tool_registry::member_always_tools() {
        if seen.insert(t.name().to_string()) {
            out.push(t);
        }
    }
    out
}

/// The rules every delegated agent works by, appended to its profile's
/// prompt (so profiles don't repeat them). Fixed for the session's life,
/// which keeps its prompt cache.
pub fn context(handle: &str) -> String {
    format!(
        "## Team Context\nYou are **{handle}**, working for the agent that sent you this task. You see only what it sent, not its conversation, and the user is not following this session.\n\
         - Your final answer is delivered back to it automatically. It receives at most {} characters, so keep it well under that: lead with the answer, and cite `path:line` instead of pasting large blocks.\n\
         - If you are blocked by ambiguity or need a decision, end your turn with the question as your final answer; it answers with a follow-up here.\n\
         - Other agents may be changing this checkout while you work. Edit only what your task covers. When a build or test fails in code you did not touch, it may be their unfinished work: say so in your answer instead of fixing it.",
        appv3_core::pystr::thousands(MAX_REPORT_CHARS)
    )
}

/// Build the agent for a delegated session named `handle`.
pub fn build_agent(cfg: &AgentConfig, handle: &str, model: &str, thinking: Option<&str>, factory: &ProviderFactory) -> Result<Agent, String> {
    let system_prompt = format!("{}\n\n{}", cfg.system_prompt.trim(), context(handle));
    let mut kw = Kwargs::new();
    if let Some(t) = thinking {
        kw.insert("thinking_level".into(), json!(t));
    }
    let provider = factory(Some(model), kw).map_err(|e| e.to_string())?;
    let mut agent = Agent::new(provider, handle, &system_prompt, delegated_tools(&cfg.tools), Some(model.to_string()));
    agent.description = cfg.description.clone();
    agent.thinking_level = thinking.map(String::from);
    Ok(agent)
}

/// The profile a delegated session runs: its link's, else the one its
/// handle names (`explorer#2` → `explorer`), else `code`.
pub async fn profile_of(pool: &DbPool, row: &ChatSession) -> String {
    let from_link = match row.parent_session_id.as_deref() {
        Some(parent) => db::get_delegation(pool, parent, &row.id).await.ok().flatten().and_then(|d| d.profile),
        None => None,
    };
    from_link
        .or_else(|| row.agent_name.as_deref().and_then(|h| h.rsplit_once('#')).map(|(p, _)| p.to_string()))
        .filter(|p| !p.trim().is_empty())
        .unwrap_or_else(|| super::DEFAULT_PROFILE.into())
}

/// The session for the delegated `row` in `workspace`, not yet started:
/// its profile and the model on its row (or the one a new session would
/// pick, when that model is gone from the config).
pub async fn session_for(row: &ChatSession, workspace: &str, pool: &DbPool, factory: &ProviderFactory) -> Result<Arc<AgentSession>, String> {
    let parent = row.parent_session_id.clone().ok_or("not a delegated session")?;
    let profile = profile_of(pool, row).await;
    let cfg = loader::load_profile(&agents_dir(), &profile)
        .ok_or_else(|| format!("its profile '{profile}' no longer exists, so it cannot run. Hand the task to another profile, or do it yourself."))?;
    let handle = row.agent_name.clone().filter(|h| !h.is_empty()).unwrap_or_else(|| profile.clone());
    let thinking = row.thinking_level.clone().filter(|s| !s.is_empty()).or_else(|| cfg.thinking_level.clone().filter(|s| !s.is_empty()));
    let saved = row.model.clone().filter(|m| !m.is_empty());
    let agent = match saved.as_deref().map(|m| build_agent(&cfg, &handle, m, thinking.as_deref(), factory)) {
        Some(Ok(a)) => a,
        _ => {
            let sender_model = db::get_session(pool, &parent).await.ok().flatten().and_then(|r| r.model);
            build_agent(&cfg, &handle, &delegated_model(&cfg, sender_model), thinking.as_deref(), factory)?
        }
    };
    Ok(AgentSession::new(agent, None, Some(workspace.to_string()), pool.clone(), factory.clone(), Some(parent)))
}

/// Create the row of a new delegated session of `sender` in `workspace`,
/// running `profile`, and open its link. Returns the row's API id and the
/// link's handle. `model` overrides the profile's (else the sender's).
pub async fn create_session(pool: &DbPool, sender: &str, workspace: &str, profile: &AgentConfig, model: Option<&str>, task: &str, reply: bool) -> anyhow::Result<(String, String)> {
    let sender_row = db::get_session(pool, sender).await?;
    let (sender_model, sender_mode, sender_thinking) = match &sender_row {
        Some(r) => (r.model.clone(), Some(r.interaction_mode.clone()), r.thinking_level.clone()),
        None => (None, None, None),
    };
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    let model = model.map(str::trim).filter(|m| !m.is_empty()).map(String::from).unwrap_or_else(|| delegated_model(profile, sender_model));
    let thinking = profile.thinking_level.clone().filter(|s| !s.is_empty()).or(sender_thinking);
    db::create_session(
        pool,
        db::NewSession {
            id: Some(id),
            parent_session_id: Some(sender.to_string()),
            workspace: workspace.to_string(),
            model: Some(model),
            thinking_level: thinking,
            // A sender in Plan mode hands out read-only work: Plan mode
            // without the plan tools (`interaction_mode::follow_lead`).
            interaction_mode: Some(sender_mode.filter(|m| !m.is_empty()).unwrap_or_else(|| "code".into())),
            ..Default::default()
        },
    )
    .await?;
    let link = super::link(pool, sender, &sid, Some(&profile.name), reply).await?;
    let clean = task.split_whitespace().collect::<Vec<_>>().join(" ");
    let title = format!("{}: {}", link.handle, clean.chars().take(60).collect::<String>());
    db::update_session(pool, &sid, db::SessionUpdate { agent_name: Some(Some(link.handle.clone())), title: Some(Some(title)), ..Default::default() }).await?;
    Ok((sid, link.handle))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cfg(model: Option<&str>) -> AgentConfig {
        AgentConfig {
            name: "explorer".into(),
            role: "member".into(),
            description: None,
            system_prompt: "Explore.".into(),
            tools: vec!["read".into(), "patch".into(), "schedule".into()],
            model: model.map(String::from),
            thinking_level: None,
        }
    }

    #[test]
    fn the_profile_model_wins_then_the_senders() {
        assert_eq!(delegated_model(&cfg(Some("openai:gpt-5")), Some("anthropic:x".into())), "openai:gpt-5");
        assert_eq!(delegated_model(&cfg(Some(DEFAULT_NEW_USER_MODEL)), Some("anthropic:x".into())), "anthropic:x");
        assert_eq!(delegated_model(&cfg(None), None), DEFAULT_NEW_USER_MODEL);
    }

    #[test]
    fn a_delegated_agent_gets_only_the_tools_an_agent_working_for_another_may_have() {
        let names: Vec<String> = delegated_tools(&cfg(None).tools).iter().map(|t| t.name().to_string()).collect();
        assert!(names.contains(&"read".into()) && names.contains(&"patch".into()), "{names:?}");
        assert!(!names.contains(&"schedule".into()), "schedule is the user's: {names:?}");
        assert!(names.contains(&"skill".into()), "every agent loads skills: {names:?}");
    }

    #[test]
    fn the_context_says_how_to_ask_without_a_tool() {
        let c = context("explorer#2");
        assert!(c.contains("**explorer#2**") && c.contains("end your turn with the question"), "{c}");
        assert!(!c.contains("ask_lead"), "{c}");
    }
}
