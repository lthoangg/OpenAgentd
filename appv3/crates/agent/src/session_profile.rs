//! The agent profile a session runs: a copy taken when the session starts
//! and stored with its row (`chat_sessions.agent_profile`), so editing or
//! deleting the profile's file changes only sessions started after it.
//!
//! The copy sets the session's instructions (the system prompt, after the
//! built-in rules), the tools it holds, and which connectors the `mcp` tool
//! reaches ([`CONNECTORS_META`]). Its model and thinking level are what the
//! session runs on while no model is picked for it (`session::turn`); a
//! session the app starts takes the default profile on its first turn.
//! Nothing changes a stored copy, so a session keeps one agent, model,
//! prompt and tool list, and with them its prompt cache, for its whole life.

use crate::agent::Agent;
use crate::profiles::{self, ProfileCopy, StartedBy};
use appv3_db::{self as db, DbPool};
use appv3_tools::ToolRef;

/// Run metadata key holding the connector names the `mcp` tool may reach
/// (a JSON array); absent means every connector.
pub const CONNECTORS_META: &str = "profile_connectors";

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

/// Whether the `mcp` tool is given to a session running `copy`: its
/// connectors decide, not the `tools` lists, except that an empty
/// `connectors` list (no connector at all) takes the tool away.
fn allows_mcp(copy: &ProfileCopy) -> bool {
    match &copy.connectors {
        Some(c) if c.is_empty() => false,
        Some(_) => !copy.disallowed_tools.iter().any(|n| n == "mcp"),
        None => copy.allows_tool("mcp"),
    }
}

fn allows(copy: &ProfileCopy, tool: &str) -> bool {
    if tool == "mcp" {
        allows_mcp(copy)
    } else {
        copy.allows_tool(tool)
    }
}

/// `agent` as a session running `copy` holds it: with the copy's
/// instructions as its own prompt, and without the tools it may not use.
pub fn apply(agent: &Agent, copy: &ProfileCopy) -> Agent {
    let mut a = agent.clone();
    a.system_prompt = copy.body.clone();
    for name in a.tools.names() {
        if !allows(copy, &name) {
            a.tools.remove(&name);
        }
    }
    a
}

/// The tools a session adds to its agent's own, less the ones `copy` leaves out.
pub fn retain_injected(copy: &ProfileCopy, tools: &mut Vec<ToolRef>) {
    tools.retain(|t| allows(copy, t.name()));
}
