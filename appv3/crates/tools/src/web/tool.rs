//! The `web` tool: `{query}` searches the web ([`crate::web_search`]),
//! `{url}` fetches one page ([`super::run_fetch`]). One tool, so the model
//! reaches for one name and the user sets one permission rule; the two
//! halves keep their own arguments, limits and output. Sessions from before
//! the merge call `web_search` and `web_fetch`: `TOOL_ALIASES` sends those
//! calls here, and the arguments pick the half.

use crate::{Tool, ToolContext, ToolError, ToolResult};
use async_trait::async_trait;
use serde_json::Value;

pub const WEB_TOOL: &str = "web";

/// Which half a call asks for.
#[derive(Debug, PartialEq)]
enum Half {
    Search,
    Fetch,
}

const QUERY_KEYS: &[&str] = &["query", "q", "search_query"];
const URL_KEYS: &[&str] = &["url", "uri", "link"];

fn has(args: &Value, keys: &[&str]) -> bool {
    args.as_object().is_some_and(|o| keys.iter().any(|k| o.get(*k).is_some_and(|v| !v.is_null() && v.as_str() != Some(""))))
}

fn half(args: &Value) -> Result<Half, ToolError> {
    match (has(args, QUERY_KEYS), has(args, URL_KEYS)) {
        (true, false) => Ok(Half::Search),
        (false, true) => Ok(Half::Fetch),
        (true, true) => Err(ToolError::Argument("Invalid arguments for tool 'web': give query to search or url to fetch, not both".into())),
        (false, false) => Err(ToolError::Argument("Invalid arguments for tool 'web': give query to search or url to fetch".into())),
    }
}

pub struct WebTool;

#[async_trait]
impl Tool for WebTool {
    fn name(&self) -> &str {
        WEB_TOOL
    }
    fn effect(&self) -> crate::ToolEffect {
        crate::ToolEffect::Reads
    }
    async fn run(&self, _ctx: &ToolContext, args: Value) -> ToolResult {
        match half(&args)? {
            Half::Search => crate::web_search::run_search(&args).await,
            Half::Fetch => super::run_fetch(&args).await,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_arguments_pick_the_half() {
        assert_eq!(half(&json!({"query": "rust 2027 edition"})).unwrap(), Half::Search);
        assert_eq!(half(&json!({"q": "x", "max_results": 3})).unwrap(), Half::Search);
        assert_eq!(half(&json!({"url": "example.com", "format": "raw"})).unwrap(), Half::Fetch);
        assert_eq!(half(&json!({"url": "example.com", "query": null})).unwrap(), Half::Fetch);
    }

    #[test]
    fn neither_or_both_is_refused_with_what_to_send() {
        let both = half(&json!({"query": "x", "url": "https://x"})).unwrap_err().to_string();
        assert!(both.contains("not both"), "{both}");
        let none = half(&json!({"format": "raw"})).unwrap_err().to_string();
        assert!(none.contains("query to search or url to fetch"), "{none}");
        assert!(half(&json!({"query": ""})).is_err());
    }
}
