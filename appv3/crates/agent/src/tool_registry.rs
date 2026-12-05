//! Every built-in tool in one table: who gets it, and whether Plan mode
//! allows it. The agent loader, sessions and Plan mode all read it, so a
//! tool is added here and nowhere else. A delegated session is a copy of
//! its sender and gets the very same tools, so its tools block (the start
//! of the cached prompt) matches its sender's; a tool that needs a person
//! refuses at call time in a session nobody follows (`agent::UNATTENDED_META`).
//!
//! Entry order is the order of the model's tools block (an agent's own
//! tools, then the ones a session adds), which opens the cached prompt
//! prefix: do not reorder entries.

use crate::loader::ProviderFactory;
use crate::session::AgentSession;
use appv3_db::DbPool;
use appv3_tools::{Tool, ToolRef};
use std::sync::{Arc, Weak};

/// Who gets a tool.
pub enum Offer {
    /// Every agent, ahead of the tools its file lists.
    Base(fn() -> ToolRef),
    /// Like `Base`; an agent file cannot remove it.
    Always(fn() -> ToolRef),
    /// An agent whose file lists it under `tools:`.
    Listed(fn() -> ToolRef),
    /// Every agent while MCP is available, after its listed tools
    /// (the MCP source builds it).
    Mcp,
    /// Built for each turn of a session; `None` where it does not get it.
    Session(fn(&SessionCtx) -> Option<ToolRef>),
}

pub struct ToolEntry {
    pub name: &'static str,
    /// Plan mode lets the model call it. Some of these check each call
    /// themselves: `mcp` allows search, its server list and calls to
    /// read-only tools, `patch` writes only plan attachments under
    /// `.agents/plans/<folder>/`, `browser` only looks (no click, fill or
    /// press), and `team` creates no worktree.
    pub plan_mode: bool,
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
    ToolEntry { name: "skill", plan_mode: true, offer: Offer::Always(|| Arc::new(crate::skills::SkillTool)) },
    ToolEntry { name: "todo", plan_mode: false, offer: Offer::Base(|| Arc::new(appv3_tools::todo::TodoTool)) },
    ToolEntry { name: "schedule", plan_mode: false, offer: Offer::Base(|| Arc::new(crate::scheduler::ScheduleTaskTool)) },
    // Plan mode checks each nested call the script makes, like a direct one.
    ToolEntry { name: "script", plan_mode: true, offer: Offer::Always(|| Arc::new(crate::tools::script::ScriptTool)) },
    ToolEntry { name: "read", plan_mode: true, offer: Offer::Listed(|| Arc::new(appv3_tools::read::ReadTool)) },
    ToolEntry { name: "grep", plan_mode: true, offer: Offer::Listed(|| Arc::new(appv3_tools::grep::GrepTool)) },
    ToolEntry { name: "glob", plan_mode: true, offer: Offer::Listed(|| Arc::new(appv3_tools::glob::GlobTool)) },
    ToolEntry { name: "patch", plan_mode: true, offer: Offer::Listed(|| Arc::new(appv3_tools::patch::PatchTool)) },
    ToolEntry { name: "shell", plan_mode: true, offer: Offer::Listed(|| Arc::new(appv3_tools::shell::ShellTool)) },
    ToolEntry { name: "web_search", plan_mode: true, offer: Offer::Listed(|| Arc::new(appv3_tools::web::WebSearchTool)) },
    ToolEntry { name: "web_fetch", plan_mode: true, offer: Offer::Listed(|| Arc::new(appv3_tools::web::WebFetchTool)) },
    ToolEntry { name: "generate_image", plan_mode: false, offer: Offer::Listed(|| Arc::new(appv3_tools::multimodal::GenerateImageTool)) },
    ToolEntry { name: "generate_video", plan_mode: false, offer: Offer::Listed(|| Arc::new(appv3_tools::multimodal::GenerateVideoTool)) },
    ToolEntry { name: "mcp", plan_mode: true, offer: Offer::Mcp },
    ToolEntry {
        name: "ask_user",
        plan_mode: true,
        offer: Offer::Session(|s| some(crate::tools::ask_user::AskUserTool { session_id: s.sid.to_string(), pool: s.pool.clone(), agent_name: s.agent_name.to_string() })),
    },
    // A delegated session's own delegations count toward the hop limit
    // (`workspace_messages::MAX_HOPS`) and the working-agent limit.
    ToolEntry { name: "team", plan_mode: true, offer: Offer::Session(|s| some(crate::tools::team::TeamTool::new(s.sid.to_string(), s.pool.clone()))) },
    // Sessions without a user workspace keep the plan in the data dir.
    ToolEntry {
        name: "plan",
        plan_mode: true,
        offer: Offer::Session(|s| some(crate::tools::plan::PlanTool { session_id: s.sid.to_string(), coding: s.coding(), pool: s.pool.clone() })),
    },
    ToolEntry { name: "update_goal", plan_mode: false, offer: Offer::Session(|s| some(crate::tools::goal::UpdateGoalTool { session: s.session.clone() })) },
    // Chat gets it too: a public site is as useful there as in a project.
    ToolEntry { name: "browser", plan_mode: true, offer: Offer::Session(|s| if s.workspace.is_empty() { None } else { some(crate::tools::browser::BrowserTool) }) },
    // Last, so the cached tools block before it keeps its order.
    ToolEntry {
        name: "secret",
        plan_mode: false,
        offer: Offer::Session(|s| {
            if s.workspace.is_empty() {
                return None;
            }
            some(crate::tools::secret::SecretTool { session_id: s.sid.to_string(), pool: s.pool.clone() })
        }),
    },
];

fn entry(name: &str) -> Option<&'static ToolEntry> {
    TOOLS.iter().find(|e| e.name == name)
}

/// The tools every agent gets ahead of its listed ones, in order.
pub fn base_tools() -> impl Iterator<Item = &'static str> {
    TOOLS.iter().filter(|e| matches!(e.offer, Offer::Base(_) | Offer::Always(_))).map(|e| e.name)
}

/// Base and listed tools by name (what an agent file's `tools:` can name).
pub fn agent_tools() -> impl Iterator<Item = (&'static str, ToolRef)> {
    TOOLS.iter().filter_map(|e| match e.offer {
        Offer::Base(make) | Offer::Always(make) | Offer::Listed(make) => Some((e.name, make())),
        _ => None,
    })
}

/// A tool the runtime gives agents itself: an agent file listing it is
/// left as it is, not pruned.
pub fn given_without_listing(name: &str) -> bool {
    entry(name).is_some_and(|e| !matches!(e.offer, Offer::Listed(_)))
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

/// Whether Plan mode lets the model call `name`.
pub fn allowed_in_plan_mode(name: &str) -> bool {
    entry(name).is_some_and(|e| e.plan_mode)
}

/// Every tool Plan mode allows.
pub fn plan_mode_tools() -> impl Iterator<Item = &'static str> {
    TOOLS.iter().filter(|e| e.plan_mode).map(|e| e.name)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `data/tools.json` is what the web client is held to
    /// (`web/src/__tests__/api/tools-contract.test.ts`), so a tool added here
    /// without it would reach the transcript with no row of its own.
    #[test]
    fn the_tool_contract_file_lists_the_registry_and_the_former_names() {
        let contract: serde_json::Value = serde_json::from_str(include_str!("../data/tools.json")).unwrap();
        let listed: Vec<&str> = contract["tools"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()).collect();
        let names: Vec<&str> = TOOLS.iter().map(|e| e.name).collect();
        assert_eq!(listed, names, "appv3/crates/agent/data/tools.json must list the tools of TOOLS in tool_registry.rs, in order; then run the web test it names");

        let mut former: Vec<&str> = contract["former_names"].as_object().unwrap().keys().map(String::as_str).collect();
        for (old, new) in contract["former_names"].as_object().unwrap() {
            assert!(names.contains(&new.as_str().unwrap()), "tools.json: former name {old} points at {new}, which is not a tool");
        }
        former.extend(contract["retired"].as_array().unwrap().iter().map(|v| v.as_str().unwrap()));
        former.sort_unstable();
        let mut skipped = crate::loader::FORMER_TOOL_NAMES.to_vec();
        skipped.sort_unstable();
        assert_eq!(former, skipped, "FORMER_TOOL_NAMES in loader.rs and former_names + retired in data/tools.json must name the same tools");
    }

    #[test]
    fn plan_mode_allows_the_tools_it_always_allowed() {
        let mut allowed: Vec<&str> = plan_mode_tools().collect();
        allowed.sort();
        assert_eq!(allowed, ["ask_user", "browser", "glob", "grep", "mcp", "patch", "plan", "read", "script", "shell", "skill", "team", "web_fetch", "web_search"]);
        assert!(!allowed_in_plan_mode("todo") && !allowed_in_plan_mode("some_custom_tool"));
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

    #[test]
    fn every_lead_gets_script_after_the_other_base_tools() {
        assert_eq!(base_tools().collect::<Vec<_>>(), ["skill", "todo", "schedule", "script"]);
    }

    #[test]
    fn an_agent_file_may_name_the_tools_the_runtime_gives_without_pruning() {
        for name in ["skill", "todo", "schedule", "script", "mcp", "ask_user", "plan", "team"] {
            assert!(given_without_listing(name), "{name}");
        }
        assert!(!given_without_listing("read"));
        assert!(!given_without_listing("not_a_tool"));
    }
}
