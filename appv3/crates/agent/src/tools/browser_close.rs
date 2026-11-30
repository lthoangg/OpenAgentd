//! `browser` `close`: a session lets go of its pages, and says what became
//! of each one. A page closes only when nobody else holds it and the user
//! does not have it in a Browser tab.

use super::browser::{announce, describe, holder, matching};
use super::browser_args::Target;
use appv3_preview::{Entry, Release};
use appv3_tools::{ToolContext, ToolOutput, ToolResult};
use serde_json::Value;
use std::sync::Arc;

/// Let go of the page at `target`, or of every page this session holds.
pub(super) fn close(ctx: &ToolContext, ws: &str, target: Option<Target>) -> ToolResult {
    let me = holder(ctx);
    let held: Vec<Arc<Entry>> = matching(ws, target.as_ref())?.into_iter().filter(|e| e.held_by(&me)).collect();
    if held.is_empty() {
        return Ok(ToolOutput::text(match &target {
            Some(Target::Url(t) | Target::Path(t)) => format!("This session has no page open at {t}."),
            None => "This session has no page open.".to_string(),
        }));
    }
    let (mut closed, mut kept) = (vec![], vec![]);
    // A page the user has in a Browser tab is theirs: letting go of it does not close it.
    let mut in_tab = vec![];
    for e in held {
        let name = e.agent_page().as_ref().map(target_name).unwrap_or_else(|| describe(&e));
        match e.agent_release(&me) {
            Release::Dropped => {
                announce(&e);
                if e.agent.shown_to_user() {
                    in_tab.push(name);
                } else {
                    closed.push(name);
                }
            }
            Release::Kept => kept.push(name),
            Release::NotHeld => {}
        }
    }
    let mut out = vec![];
    match closed.as_slice() {
        [] => {}
        [one] => out.push(format!("Closed {one}: it no longer runs out of sight. If the user has it open in the Browser tab, it stays there.")),
        many => out.push(format!("Closed {} pages: {}. They no longer run out of sight; one the user has open in the Browser tab stays there.", many.len(), many.join(", "))),
    }
    if !in_tab.is_empty() {
        out.push(format!(
            "Let go of {}, but the user has it open in a Browser tab, so the page stays open there, and a later browser call for it uses that page again.",
            in_tab.join(", ")
        ));
    }
    match kept.as_slice() {
        [] => {}
        [one] => out.push(format!("Closed {one} for this session. Another session still uses it, so it stays loaded.")),
        many => out.push(format!("Closed {} for this session. Another session still uses them, so they stay loaded.", many.join(", "))),
    }
    Ok(ToolOutput::text(out.join(" ")))
}

/// How a page the agent opened is named back to it: the address or file it gave.
fn target_name(target: &Value) -> String {
    target.get("url").or_else(|| target.get("path")).and_then(Value::as_str).unwrap_or_default().to_string()
}

#[cfg(test)]
mod tests {
    use super::super::browser::tests::{announced, ctx_as, text, workspace_of};
    use super::super::browser::{BrowserTool, AGENT_PAGES_EVENT};
    use appv3_preview::global;
    use appv3_tools::Tool;
    use serde_json::json;

    #[tokio::test]
    async fn close_lets_go_of_the_page_and_tells_the_windows() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let c = ctx_as(dir.path(), "close-one");
        text(BrowserTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();
        let mut feed = crate::broadcaster::broadcaster().tap(AGENT_PAGES_EVENT);

        let out = text(BrowserTool.run(&c, json!({"action": "close", "path": "a.html"})).await);
        assert_eq!(out, "Closed a.html: it no longer runs out of sight. If the user has it open in the Browser tab, it stays there.");
        assert_eq!(entry.agent_page(), None);
        assert!(announced(&mut feed, &entry.id), "app windows drop their copy");

        let again = text(BrowserTool.run(&c, json!({"action": "close", "path": "a.html"})).await);
        assert_eq!(again, "This session has no page open at a.html.");
        global().close(&entry.id);
    }

    /// The user's own tab shows the page: `close` cannot close it, and says so.
    #[tokio::test]
    async fn close_says_when_the_page_stays_open_in_the_users_tab() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let c = ctx_as(dir.path(), "close-shown");
        text(BrowserTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();
        entry.agent.claim("tab", true, false).unwrap();

        let out = text(BrowserTool.run(&c, json!({"action": "close", "path": "a.html"})).await);
        assert_eq!(out, "Let go of a.html, but the user has it open in a Browser tab, so the page stays open there, and a later browser call for it uses that page again.");
        assert_eq!(entry.agent_page(), None);
        global().close(&entry.id);
    }

    #[tokio::test]
    async fn close_without_a_page_lets_go_of_every_page_of_the_session() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let c = ctx_as(dir.path(), "close-all");
        assert_eq!(text(BrowserTool.run(&c, json!({"action": "close"})).await), "This session has no page open.");
        text(BrowserTool.run(&c, json!({"action": "open", "path": "a.html"})).await);
        text(BrowserTool.run(&c, json!({"action": "open", "url": "http://localhost:59174/app"})).await);
        let entries = global().list(Some(&workspace_of(dir.path())));
        assert_eq!(entries.len(), 2);

        let out = text(BrowserTool.run(&c, json!({"action": "close"})).await);
        assert!(out.starts_with("Closed 2 pages: ") && out.contains("a.html") && out.contains("http://localhost:59174/app"), "{out}");
        assert!(entries.iter().all(|e| e.agent_page().is_none()));
        for e in entries {
            global().close(&e.id);
        }
    }

    #[tokio::test]
    async fn close_keeps_a_page_another_session_uses() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.html"), "<html></html>").unwrap();
        let (mine, theirs) = (ctx_as(dir.path(), "close-mine"), ctx_as(dir.path(), "close-theirs"));
        text(BrowserTool.run(&mine, json!({"action": "open", "path": "a.html"})).await);
        text(BrowserTool.run(&theirs, json!({"action": "open", "path": "a.html"})).await);
        let entry = global().list(Some(&workspace_of(dir.path()))).pop().unwrap();

        let out = text(BrowserTool.run(&mine, json!({"action": "close", "path": "a.html"})).await);
        assert_eq!(out, "Closed a.html for this session. Another session still uses it, so it stays loaded.");
        assert!(entry.agent_page().is_some());
        assert!(entry.held_by("close-theirs") && !entry.held_by("close-mine"));
        global().close(&entry.id);
    }
}
