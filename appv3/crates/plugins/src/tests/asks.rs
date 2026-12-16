//! `new_asks`: what a new version asks for that the installed one does not.

use serde_json::json;

use super::Fixture;
use crate::new_asks;

fn version(permissions: serde_json::Value, mcp: Option<serde_json::Value>) -> Fixture {
    let f = Fixture::empty();
    f.manifest("office", json!({ "extensions": { "dev.openagentd": { "api": 2, "permissions": permissions } } }));
    if let Some(servers) = mcp {
        f.mcp(servers);
    }
    f
}

#[test]
fn the_same_permissions_ask_for_nothing_new() {
    let old = version(json!({ "net": ["api.example.org"] }), None);
    let new = version(json!({ "net": ["api.example.org"] }), None);
    assert!(new_asks(&old.bundle(), &new.bundle(), false).is_empty());
}

#[test]
fn a_new_host_any_network_and_workspace_writes_are_new_asks() {
    let old = version(json!({ "net": ["api.example.org"], "workspace": "read" }), None);
    let more = version(json!({ "net": ["api.example.org", "cdn.example.org"], "workspace": "write", "env": ["HOME_TOKEN"] }), None);
    assert_eq!(new_asks(&old.bundle(), &more.bundle(), false), vec!["network access to cdn.example.org", "the environment variable HOME_TOKEN", "writing files in your workspace"]);
    let any = version(json!({ "net": true }), None);
    assert_eq!(new_asks(&old.bundle(), &any.bundle(), false), vec!["network access to any host"]);
    assert!(!new_asks(&any.bundle(), &old.bundle(), false).iter().any(|a| a.starts_with("network")), "fewer hosts than any is never new");
}

#[test]
fn a_new_or_changed_mcp_server_is_a_new_ask() {
    let old = version(json!({}), Some(json!({ "docs": { "type": "stdio", "command": "npx", "args": ["docs-mcp"] } })));
    let same = version(json!({}), Some(json!({ "docs": { "type": "stdio", "command": "npx", "args": ["docs-mcp"] } })));
    assert!(new_asks(&old.bundle(), &same.bundle(), false).is_empty());
    let changed = version(json!({}), Some(json!({ "docs": { "type": "stdio", "command": "npx", "args": ["other-mcp"] }, "mail": { "type": "stdio", "command": "mail-mcp" } })));
    assert_eq!(new_asks(&old.bundle(), &changed.bundle(), false), vec!["a changed MCP server, docs", "a new MCP server, mail"]);
}

#[test]
fn new_files_ask_when_a_stdio_server_runs_them_and_headers_count_as_a_change() {
    let stdio = json!({ "docs": { "type": "stdio", "command": "node", "args": ["server.js"] } });
    let (old, new) = (version(json!({}), Some(stdio.clone())), version(json!({}), Some(stdio)));
    assert!(new_asks(&old.bundle(), &new.bundle(), false).is_empty());
    assert_eq!(new_asks(&old.bundle(), &new.bundle(), true), vec!["new files for its MCP server docs, which runs outside the sandbox"]);

    let http = |headers: serde_json::Value| version(json!({}), Some(json!({ "docs": { "type": "streamable-http", "url": "https://docs.example.com/mcp", "headers": headers } })));
    let (old, same) = (http(json!({ "X-Team": "a" })), http(json!({ "X-Team": "a" })));
    assert!(new_asks(&old.bundle(), &same.bundle(), true).is_empty(), "new files of a remote server change nothing it runs");
    assert_eq!(new_asks(&old.bundle(), &http(json!({ "X-Team": "b" })).bundle(), false), vec!["a changed MCP server, docs"]);
}
