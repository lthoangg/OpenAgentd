//! `agentd mcp`: the MCP servers of the running server, as Settings → MCP
//! shows them.

use crate::cli::manage::{McpAddArgs, McpCmd};
use crate::client::{block_on, seg, Client};
use crate::cmd::plugin::prompt::{ask, Consent};
use crate::ui::{coded, dim, Table};
use anyhow::Result;
use serde_json::{json, Map, Value};
use std::process::ExitCode;

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// A state as a mark and a word.
fn state(s: &Value) -> String {
    let st = text(s, "state");
    let mark = match st {
        "ready" => crate::ui::ok_mark(),
        "error" => crate::ui::fail_mark(),
        "auth_required" | "needs_approval" => crate::ui::warn_mark(),
        _ => crate::ui::idle_mark(),
    };
    let word = if s.get("enabled").and_then(Value::as_bool) == Some(false) { "disabled" } else { st };
    format!("{mark} {}", word.replace('_', " "))
}

/// Where a server comes from, or what it runs.
fn source(s: &Value) -> String {
    if let Some(p) = s.get("plugin").and_then(Value::as_str) {
        return format!("plugin {p}");
    }
    if let Some(p) = s.get("project").and_then(|p| p.get("workspace")).and_then(Value::as_str) {
        return format!("project {}", crate::ui::tilde_text(p));
    }
    let cfg = s.get("config").cloned().unwrap_or(Value::Null);
    match text(&cfg, "url") {
        "" => {
            let args: Vec<&str> = cfg.get("args").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
            [text(&cfg, "command")].into_iter().chain(args).collect::<Vec<_>>().join(" ")
        }
        url => url.to_string(),
    }
}

/// The `POST /api/mcp/servers` body for `add`.
pub fn add_body(a: &McpAddArgs) -> Value {
    let env: Map<String, Value> = a.env.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
    let server = match &a.url {
        Some(url) => {
            let headers: Map<String, Value> = a.headers.iter().map(|(k, v)| (k.clone(), json!(v))).collect();
            json!({"transport": if a.sse { "sse" } else { "http" }, "url": url, "headers": headers, "enabled": true})
        }
        None => json!({"transport": "stdio", "command": a.command[0], "args": a.command[1..], "env": env, "enabled": true}),
    };
    json!({"name": a.name, "server": server})
}

pub fn mcp(cmd: &McpCmd) -> Result<ExitCode> {
    // An agent proposes a new MCP server on a card the user applies; it
    // does not get to add one through the CLI behind that card's back.
    if matches!(cmd, McpCmd::Add(_)) && appv3_core::auth::is_agent_process() {
        return Err(coded(1, "an agent cannot add MCP servers from the command line", Some("ask the human to add it, or propose it in the app so they can apply it")));
    }
    block_on(async {
        let client = Client::require("use your `mcp` tool: it lists, adds and removes the app's MCP servers").await?;
        match cmd {
            McpCmd::List { json } => list(&client, *json).await,
            McpCmd::Add(a) => {
                let status = client.post("/api/mcp/servers", Some(add_body(a))).await?;
                report(&status, "Added");
                Ok(if text(&status, "state") == "error" { ExitCode::FAILURE } else { ExitCode::SUCCESS })
            }
            McpCmd::Remove { name, yes } => {
                match ask(*yes, &format!("Remove the MCP server {name}?"))? {
                    Consent::Yes => {}
                    Consent::No => return Ok(ExitCode::FAILURE),
                    Consent::NeedsFlag => {
                        eprintln!("Re-run with --yes to remove.");
                        return Ok(ExitCode::from(2));
                    }
                }
                client.delete(&format!("/api/mcp/servers/{}", seg(name))).await?;
                crate::ui::mark_line(&crate::ui::ok_mark(), &format!("Removed {name}"));
                Ok(ExitCode::SUCCESS)
            }
            McpCmd::Restart { name } => {
                let status = client.post(&format!("/api/mcp/servers/{}/restart", seg(name)), None).await?;
                report(&status, "Restarted");
                Ok(if text(&status, "state") == "error" { ExitCode::FAILURE } else { ExitCode::SUCCESS })
            }
        }
    })
}

/// One line on how an add or restart went.
fn report(status: &Value, did: &str) {
    let name = text(status, "name");
    match text(status, "state") {
        "error" => crate::ui::mark_line(&crate::ui::fail_mark(), &format!("{did} {name}, but it failed to start: {}", text(status, "error"))),
        "auth_required" => crate::ui::mark_line(&crate::ui::warn_mark(), &format!("{did} {name}; it needs a sign-in: open Settings → MCP in the app")),
        _ => {
            let tools = status.get("tool_names").and_then(Value::as_array).map_or(0, Vec::len);
            crate::ui::mark_line(&crate::ui::ok_mark(), &format!("{did} {name}  {}", dim(&format!("{tools} tools"))));
        }
    }
}

async fn list(client: &Client, as_json: bool) -> Result<ExitCode> {
    let body = client.get("/api/mcp/servers").await?;
    let servers = body.get("servers").and_then(Value::as_array).cloned().unwrap_or_default();
    if as_json {
        println!("{}", serde_json::to_string_pretty(&Value::Array(servers))?);
        return Ok(ExitCode::SUCCESS);
    }
    if servers.is_empty() {
        println!("\n  {}\n", dim("No MCP servers. Add one with `agentd mcp add`."));
        return Ok(ExitCode::SUCCESS);
    }
    let mut table = Table::new();
    table.row(["NAME", "STATE", "TOOLS", "RUNS"].map(dim));
    for s in &servers {
        let tools = s.get("tool_names").and_then(Value::as_array).map_or(0, Vec::len);
        table.row([text(s, "name").to_string(), state(s), tools.to_string(), source(s)]);
    }
    println!();
    table.print();
    println!();
    Ok(ExitCode::SUCCESS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::manage::McpAddArgs;

    fn args(url: Option<&str>, command: &[&str]) -> McpAddArgs {
        McpAddArgs {
            name: "docs".into(),
            url: url.map(str::to_string),
            sse: false,
            headers: vec![("Authorization".into(), "Bearer x".into())],
            env: vec![("TOKEN".into(), "t".into())],
            command: command.iter().map(|s| s.to_string()).collect(),
        }
    }

    #[test]
    fn a_local_server_is_sent_as_stdio_with_its_command_and_env() {
        let body = add_body(&args(None, &["npx", "-y", "docs-mcp"]));
        assert_eq!(body, json!({"name": "docs", "server": {"transport": "stdio", "command": "npx", "args": ["-y", "docs-mcp"], "env": {"TOKEN": "t"}, "enabled": true}}));
    }

    #[test]
    fn a_remote_server_is_sent_as_http_with_its_headers() {
        let body = add_body(&args(Some("https://mcp.example/mcp"), &[]));
        assert_eq!(body, json!({"name": "docs", "server": {"transport": "http", "url": "https://mcp.example/mcp", "headers": {"Authorization": "Bearer x"}, "enabled": true}}));
    }
}
