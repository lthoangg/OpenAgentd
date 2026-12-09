//! The `memory` tool: save to or remove from the user's memory pages in one
//! call, without reading the page first ([`appv3_memory::edit`]).

use crate::args::Args;
use crate::{Tool, ToolContext, ToolError, ToolOutput, ToolResult};
use appv3_memory::edit::Action;
use async_trait::async_trait;
use serde_json::Value;

pub const MEMORY_TOOL: &str = "memory";

pub struct MemoryTool;

#[async_trait]
impl Tool for MemoryTool {
    fn name(&self) -> &str {
        MEMORY_TOOL
    }
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let mut a = Args::new(MEMORY_TOOL, &args);
        let action = a.literal(&["action"], &["save", "forget", "rewrite"], "save");
        let page = a.req_str(&["page", "path"]);
        let text = a.opt_str(&["text"]);
        let replaces = a.opt_str(&["replaces"]);
        let content = a.opt_str(&["content"]);
        if action == "save" && text.as_deref().is_none_or(|t| t.trim().is_empty()) {
            a.err("text", "Field required for 'save'");
        }
        if action == "rewrite" && content.as_deref().is_none_or(|t| t.trim().is_empty()) {
            a.err("content", "Field required for 'rewrite'");
        }
        a.finish()?;
        let action = match action.as_str() {
            "forget" => Action::Forget { text: text.filter(|t| !t.trim().is_empty()) },
            "rewrite" => Action::Rewrite { content: content.unwrap_or_default() },
            _ => Action::Save { text: text.unwrap_or_default(), replaces },
        };
        let root = appv3_memory::global_memory_root();
        let _guard = appv3_core::path_lock(root.join(appv3_memory::edit::page_name(&root, &page))).await;
        let call_id = ctx.tool_call_id.clone();
        let out = tokio::task::spawn_blocking(move || appv3_memory::edit::apply(&root, &page, &action, &call_id)).await.map_err(ToolError::exec)?;
        out.map(ToolOutput::text).map_err(ToolError::Execution)
    }
}
