//! Every built-in tool in one table, and who gets it: the table says who is
//! offered a tool, [`Held`] which of them a session holds. The agent loader
//! and sessions read it, so a tool is added here and nowhere else. A delegated session is a copy of
//! its sender and gets the very same tools, so its tools block (the start
//! of the cached prompt) matches its sender's; a tool that needs a person
//! refuses at call time in a session nobody follows (`agent::UNATTENDED_META`).
//!
//! Entry order is the order of the model's tools block ([`order_block`]),
//! which opens the cached prompt prefix, so two users share it up to the
//! first tool whose text differs between them. Tools with fixed text come
//! first; a tool whose description varies per user or workspace goes last,
//! the least varying first (`mcp` lists server names). Reordering re-sends
//! every session's context once.

use crate::loader::ProviderFactory;
use crate::profiles::ProfileCopy;
use crate::session::AgentSession;
use appv3_db::DbPool;
use appv3_tools::{Tool, ToolRef, ToolSet};
use std::sync::{Arc, Weak};

/// Who gets a tool.
pub enum Offer {
    /// Every agent.
    Always(fn() -> ToolRef),
    /// Every agent while MCP is available (the MCP source builds it).
    Mcp,
    /// Built for each turn of a session; `None` where it does not get it.
    Session(fn(&SessionCtx) -> Option<ToolRef>),
}

pub struct ToolEntry {
    pub name: &'static str,
    pub offer: Offer,
}

/// What a session-built tool draws on.
pub struct SessionCtx<'a> {
    pub sid: &'a str,
    pub agent_name: &'a str,
    pub workspace: &'a str,
    pub agent_mode: &'a str,
    pub pool: &'a DbPool,
    pub provider_factory: &'a ProviderFactory,
    pub session: &'a Weak<AgentSession>,
}

impl SessionCtx<'_> {
    /// A coding agent with a user workspace.
    fn coding(&self) -> bool {
        self.agent_mode == "coding" && !self.workspace.is_empty()
    }
}

fn some(t: impl Tool + 'static) -> Option<ToolRef> {
    Some(Arc::new(t))
}

pub static TOOLS: &[ToolEntry] = &[
    ToolEntry { name: "schedule", offer: Offer::Always(|| Arc::new(crate::scheduler::tool::ScheduleTaskTool)) },
    ToolEntry { name: "script", offer: Offer::Always(|| Arc::new(crate::tools::script::ScriptTool)) },
    ToolEntry { name: "memory", offer: Offer::Always(|| Arc::new(appv3_tools::memory::MemoryTool)) },
    ToolEntry { name: "patch", offer: Offer::Always(|| Arc::new(appv3_tools::patch::PatchTool)) },
    ToolEntry { name: "read", offer: Offer::Always(|| Arc::new(appv3_tools::read::ReadTool)) },
    // Its description ends with the OS and shell (`shell::environment_summary`).
    ToolEntry { name: "shell", offer: Offer::Always(|| Arc::new(appv3_tools::shell::ShellTool)) },
    // Search (`query`) and fetch (`url`) in one tool; `web_search` and
    // `web_fetch` calls from older sessions alias to it (`TOOL_ALIASES`).
    ToolEntry { name: "web", offer: Offer::Always(|| Arc::new(appv3_tools::web::WebTool)) },
    // Fixed text: the skills themselves are in `<available_skills>` notes (`crate::skills_note`).
    ToolEntry { name: "skill", offer: Offer::Always(|| Arc::new(crate::skills::SkillTool)) },
    ToolEntry { name: "ask_human", offer: Offer::Session(|s| some(crate::tools::ask_human::AskHumanTool { session_id: s.sid.to_string(), pool: s.pool.clone() })) },
    // A delegated session's own delegations count toward the hop limit
    // (`workspace_messages::MAX_HOPS`) and the working-agent limit.
    ToolEntry { name: "team", offer: Offer::Session(|s| some(crate::tools::team::TeamTool::new(s.sid.to_string(), s.pool.clone()))) },
    // Sessions without a user workspace keep the plan in the data dir.
    ToolEntry { name: "plan", offer: Offer::Session(|s| some(crate::tools::plan::PlanTool { session_id: s.sid.to_string(), coding: s.coding(), pool: s.pool.clone() })) },
    ToolEntry { name: "update_goal", offer: Offer::Session(|s| some(crate::tools::goal::UpdateGoalTool { session: s.session.clone() })) },
    // Any workspace, Chat included: workspace HTML files and local servers.
    ToolEntry { name: "preview", offer: Offer::Session(|s| if s.workspace.is_empty() { None } else { some(crate::tools::preview::PreviewTool) }) },
    // Lists the user's MCP server names, frozen for the session.
    ToolEntry { name: "mcp", offer: Offer::Mcp },
];

/// Every built-in tool the agent itself holds (all but MCP and the
/// session-built ones), in entry order.
pub fn own_tool_names() -> Vec<&'static str> {
    TOOLS.iter().filter(|e| matches!(e.offer, Offer::Always(_))).map(|e| e.name).collect()
}

/// The agent's own tools by name (see [`own_tool_names`]).
pub fn agent_tools() -> impl Iterator<Item = (&'static str, ToolRef)> {
    TOOLS.iter().filter_map(|e| match e.offer {
        Offer::Always(make) => Some((e.name, make())),
        _ => None,
    })
}

/// The tools a turn of this session adds to the agent's own, in order.
pub fn session_tools(ctx: &SessionCtx) -> Vec<ToolRef> {
    TOOLS
        .iter()
        .filter_map(|e| match e.offer {
            Offer::Session(make) => make(ctx),
            _ => None,
        })
        .collect()
}

/// Which of the tools it is offered a session holds: the one place that
/// decides it. Every tool, less the ones `settings.yaml` removes
/// (`tools.remove`), and `team` only for a profile the user can start
/// (`ProfileCopy::user_invocable`). A tool a session does not hold is
/// missing from its tools block, so a call to one is answered as a call to
/// a tool that does not exist, and the text about it goes with it: the
/// memory rules (`hooks::basic::SystemPromptHook`, from the run's tools)
/// and the notes (`session::turn`): `memory` the memory note, `skill`
/// the `<available_skills>` notes, `team` the `<agents>` notes.
pub struct Held {
    removed: Vec<String>,
    team: bool,
}

impl Held {
    /// What a session running `copy` holds with `settings.yaml` as it is
    /// now (nothing removed when the file is unreadable).
    pub fn of(copy: &ProfileCopy) -> Self {
        let removed = appv3_core::runtime_settings::load_runtime_settings().map(|c| c.tools.remove).unwrap_or_default();
        Self::with(copy, removed)
    }

    /// What a session running `copy` holds when `removed` is taken away.
    pub fn with(copy: &ProfileCopy, removed: Vec<String>) -> Self {
        Self { removed, team: copy.user_invocable }
    }

    pub fn has(&self, tool: &str) -> bool {
        (self.team || tool != "team") && !self.removed.iter().any(|r| r == tool)
    }

    /// `tools` without the ones the session does not hold.
    pub fn retain(&self, tools: &mut ToolSet) {
        for name in tools.names() {
            if !self.has(&name) {
                tools.remove(&name);
            }
        }
    }
}

/// Put a run's tools (the agent's own, the MCP hub, the session's) in
/// entry order: the order of the model's tools block. A tool not in
/// [`TOOLS`] keeps its place after them.
pub fn order_block(tools: &mut ToolSet) {
    tools.sort_by_key(|name| TOOLS.iter().position(|e| e.name == name).unwrap_or(TOOLS.len()));
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `data/tools.json` is what the web client is held to
    /// (`web/src/__tests__/api/tools-contract.test.ts`), so a tool added here
    /// without it would reach the transcript with no row of its own.
    #[test]
    fn the_tool_contract_file_lists_the_registry() {
        let contract: serde_json::Value = serde_json::from_str(include_str!("../data/tools.json")).unwrap();
        let listed: Vec<&str> = contract["tools"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        let names: Vec<&str> = TOOLS.iter().map(|e| e.name).collect();
        assert_eq!(listed, names, "appv3/crates/agent/data/tools.json must list the tools of TOOLS in tool_registry.rs, in order; then run the web test it names");
    }

    #[test]
    fn each_entry_builds_the_tool_it_names() {
        for (name, tool) in agent_tools() {
            assert_eq!(tool.name(), name);
        }
        let names: Vec<&str> = TOOLS.iter().map(|e| e.name).collect();
        let mut unique = names.clone();
        unique.sort();
        unique.dedup();
        assert_eq!(names.len(), unique.len(), "a tool is listed twice");
    }

    /// Fixed-text tools first, then the ones whose description varies per
    /// user or workspace, least varying first: two users' tools blocks match
    /// up to `mcp` (and through it when their MCP servers match).
    #[test]
    fn tools_with_per_user_text_come_last() {
        let names: Vec<&str> = TOOLS.iter().map(|e| e.name).collect();
        assert_eq!(names, ["schedule", "script", "memory", "patch", "read", "shell", "web", "skill", "ask_human", "team", "plan", "update_goal", "preview", "mcp"]);
        assert_eq!(own_tool_names(), ["schedule", "script", "memory", "patch", "read", "shell", "web", "skill"]);
    }

    #[test]
    fn a_runs_tools_follow_entry_order() {
        let mut set = ToolSet::new();
        for (_, t) in agent_tools() {
            set.add(t);
        }
        set.add(Arc::new(crate::tools::preview::PreviewTool));
        order_block(&mut set);
        assert_eq!(set.names(), ["schedule", "script", "memory", "patch", "read", "shell", "web", "skill", "preview"]);
    }

    #[test]
    fn a_session_holds_every_tool_but_the_removed_ones_and_team_only_when_startable() {
        let mut set = ToolSet::new();
        for (_, t) in agent_tools() {
            set.add(t);
        }
        let default = ProfileCopy::virtual_default();
        Held::with(&default, vec![]).retain(&mut set);
        assert_eq!(set.names().len(), own_tool_names().len());
        Held::with(&default, vec!["memory".into(), "no_such_tool".into()]).retain(&mut set);
        assert_eq!(set.names(), ["schedule", "script", "patch", "read", "shell", "web", "skill"]);
        let held = Held::with(&default, vec![]);
        assert!(held.has("team") && held.has("memory"));
        let member = ProfileCopy { user_invocable: false, ..ProfileCopy::virtual_default() };
        let held = Held::with(&member, vec!["skill".into()]);
        assert!(!held.has("team") && !held.has("skill") && held.has("read"));
    }
}
