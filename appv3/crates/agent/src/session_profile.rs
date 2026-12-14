//! The agent profile a session runs: a copy taken when the session starts
//! and stored with its row (`chat_sessions.agent_profile`), so editing or
//! deleting the profile's file changes only sessions started after it.
//!
//! The copy sets the session's instructions (the system prompt, after the
//! built-in rules) and whether it holds `team` (every other tool, skill,
//! plugin and connector it always has). Its model and thinking level are what the
//! session runs on while no model is picked for it (`session::turn`); a
//! session the app starts takes the default profile on its first turn.
//! Nothing changes a stored copy, so a session keeps one agent, model,
//! prompt and tool list, and with them its prompt cache, for its whole life.

use crate::agent::Agent;
use crate::profiles::{self, ProfileCopy, StartedBy};
use appv3_db::{self as db, DbPool};
use appv3_tools::ToolRef;

/// The copy stored with session `sid`; for a row without one, the default
/// profile as it stands now, stored now.
pub async fn ensure(pool: &DbPool, sid: &str, workspace: &str) -> anyhow::Result<ProfileCopy> {
    let Some(row) = db::get_session(pool, sid).await? else { return Ok(ProfileCopy::virtual_default()) };
    if let Some(json) = row.agent_profile.as_deref() {
        match serde_json::from_str::<ProfileCopy>(json) {
            Ok(copy) => return Ok(copy),
            Err(e) => {
                tracing::warn!("session_profile_unreadable session_id={} error={}", sid, e);
                return Ok(ProfileCopy::virtual_default());
            }
        }
    }
    let copy = profiles::start_copy(Some(workspace), profiles::DEFAULT_NAME, StartedBy::App).await.unwrap_or_else(|_| ProfileCopy::virtual_default());
    if !db::set_session_agent_profile_if_unset(pool, sid, &serde_json::to_string(&copy)?).await? {
        // Another turn stored one first; that one stands.
        let row = db::get_session(pool, sid).await?;
        if let Some(stored) = row.and_then(|r| r.agent_profile).and_then(|j| serde_json::from_str(&j).ok()) {
            return Ok(stored);
        }
    }
    Ok(copy)
}

/// `agent` as a session running `copy` holds it: with the copy's
/// instructions as its own prompt, and without the tools it may not use.
pub fn apply(agent: &Agent, copy: &ProfileCopy) -> Agent {
    let mut a = agent.clone();
    a.system_prompt = copy.body.clone();
    for name in a.tools.names() {
        if !copy.allows_tool(&name) {
            a.tools.remove(&name);
        }
    }
    a
}

/// The tools a session adds to its agent's own, less the ones `copy` leaves out.
pub fn retain_injected(copy: &ProfileCopy, tools: &mut Vec<ToolRef>) {
    tools.retain(|t| copy.allows_tool(t.name()));
}
