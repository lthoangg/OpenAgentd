//! `agentd workspace`: the running server's sidebar workspaces. Paths are
//! made absolute here, against this shell's folder, since the server's
//! own folder is another.

use crate::cli::manage::WorkspaceCmd;
use crate::client::{block_on, Client};
use crate::cmd::plugin::prompt::{ask, Consent};
use crate::ui::{dim, mark_line, ok_mark, warn_mark, Table};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::path::Path;
use std::process::ExitCode;

const RELOCATE: &str = "/api/agent/workspace/relocate";
const VISIBILITY: &str = "/api/agent/workspace/visibility";

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn absolute(p: &Path) -> Result<String> {
    Ok(std::path::absolute(p).with_context(|| format!("resolve {}", p.display()))?.display().to_string())
}

fn plural(n: u64, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

/// What a relocate moves, from its dry run: one line each.
pub fn relocate_lines(p: &Value) -> Vec<String> {
    let n = |k: &str| p.get(k).and_then(Value::as_u64).unwrap_or(0);
    let worktrees = p.get("worktrees").and_then(Value::as_array).map_or(0, Vec::len) as u64;
    let groups: Vec<&str> = p.get("groups").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
    let mut lines = vec![plural(n("sessions"), "session")];
    if worktrees > 0 {
        lines.push(format!("{} (links repaired)", plural(worktrees, "worktree")));
    }
    if n("scheduled_tasks") > 0 {
        lines.push(plural(n("scheduled_tasks"), "automation"));
    }
    if !groups.is_empty() {
        lines.push(format!("groups: {}", groups.join(", ")));
    }
    if p.get("merge").and_then(Value::as_bool) == Some(true) {
        lines.push(format!("merged into the workspace already there ({})", plural(n("target_sessions"), "session")));
    }
    lines
}

pub fn workspace_cmd(cmd: &WorkspaceCmd) -> Result<ExitCode> {
    block_on(async {
        let client = Client::require("use your `team` tool: it lists, adds, hides and relocates the app's workspaces").await?;
        match cmd {
            WorkspaceCmd::List { json } => list(&client, *json).await,
            WorkspaceCmd::Add { path } => {
                let v = client.send(reqwest::Method::PATCH, VISIBILITY, Some(json!({"workspace": absolute(path)?, "hidden": false}))).await?;
                mark_line(&ok_mark(), &format!("Added {}", text(&v, "workspace")));
                Ok(ExitCode::SUCCESS)
            }
            WorkspaceCmd::Hide { path } => {
                let v = client.send(reqwest::Method::PATCH, VISIBILITY, Some(json!({"workspace": absolute(path)?, "hidden": true}))).await?;
                mark_line(&ok_mark(), &format!("Hid {}  {}", text(&v, "workspace"), dim("its sessions stay; `agentd workspace add` shows it again")));
                Ok(ExitCode::SUCCESS)
            }
            WorkspaceCmd::Relocate { from, to, yes } => relocate(&client, &absolute(from)?, &absolute(to)?, *yes).await,
        }
    })
}

async fn relocate(client: &Client, from: &str, to: &str, yes: bool) -> Result<ExitCode> {
    let preview = client.post(RELOCATE, Some(json!({"from": from, "to": to, "dry_run": true}))).await?;
    let to = text(&preview, "workspace").to_string();
    println!("\n  {from}\n  → {to}\n");
    for line in relocate_lines(&preview) {
        println!("  · {line}");
    }
    println!();
    match ask(yes, "Move the workspace?")? {
        Consent::Yes => {}
        Consent::No => return Ok(ExitCode::FAILURE),
        Consent::NeedsFlag => {
            eprintln!("Re-run with --yes to move it.");
            return Ok(ExitCode::from(2));
        }
    }
    let done = client.post(RELOCATE, Some(json!({"from": from, "to": to}))).await?;
    mark_line(&ok_mark(), &format!("Moved to {}", text(&done, "workspace")));
    for m in done.get("moved_worktrees").and_then(Value::as_array).into_iter().flatten() {
        println!("  {}", dim(&format!("worktree {} → {}", text(m, "from"), text(m, "to"))));
    }
    for w in done.get("warnings").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str) {
        mark_line(&warn_mark(), w);
    }
    Ok(ExitCode::SUCCESS)
}

async fn list(client: &Client, as_json: bool) -> Result<ExitCode> {
    let tree = client.get("/api/agent/workspace/tree").await?;
    let repos = tree.get("repositories").and_then(Value::as_array).cloned().unwrap_or_default();
    if as_json {
        println!("{}", serde_json::to_string_pretty(&Value::Array(repos))?);
        return Ok(ExitCode::SUCCESS);
    }
    if repos.is_empty() {
        println!("\n  {}\n", dim("No workspaces yet. Add one with `agentd workspace add <folder>`."));
        return Ok(ExitCode::SUCCESS);
    }
    let mut table = Table::new();
    table.row(["NAME", "PATH", "WORKTREES", "STATE"].map(dim));
    for r in &repos {
        let worktrees = r.get("worktrees").and_then(Value::as_array).map_or(0, Vec::len);
        let state = if r.get("missing").and_then(Value::as_bool) == Some(true) { "folder gone" } else { "" };
        table.row([text(r, "name").to_string(), text(r, "path").to_string(), worktrees.to_string(), state.to_string()]);
    }
    println!();
    table.print();
    println!();
    Ok(ExitCode::SUCCESS)
}

#[cfg(test)]
mod tests {
    use super::relocate_lines;
    use serde_json::json;

    #[test]
    fn a_relocate_preview_reads_as_lines() {
        let p = json!({"sessions": 1, "worktrees": [{"path": "/w", "managed": true}], "scheduled_tasks": 0, "groups": ["backend"], "merge": true, "target_sessions": 2});
        assert_eq!(relocate_lines(&p), vec!["1 session", "1 worktree (links repaired)", "groups: backend", "merged into the workspace already there (2 sessions)"]);
        assert_eq!(relocate_lines(&json!({"sessions": 0})), vec!["0 sessions"]);
    }
}
