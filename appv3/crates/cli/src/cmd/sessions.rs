//! `agentd sessions`: list, show, export and delete sessions through the
//! running server.

use crate::cli::manage::{ExportFormat, SessionExportArgs, SessionRmArgs, SessionShowArgs, SessionsCmd, SessionsListArgs};
use crate::client::{block_on, seg, Client};
use crate::cmd::plugin::prompt::{ask, Consent};
use crate::ui::{dim, Table};
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::process::ExitCode;

/// The most history pages an export reads (a page is a few hundred messages).
const MAX_PAGES: usize = 200;

pub fn sessions(cmd: &SessionsCmd) -> Result<ExitCode> {
    block_on(async {
        let client = Client::require().await?;
        match cmd {
            SessionsCmd::List(a) => list(&client, a).await,
            SessionsCmd::Show(a) => show(&client, a).await,
            SessionsCmd::Export(a) => export(&client, a).await,
            SessionsCmd::Rm(a) => rm(&client, a).await,
        }
    })
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// What a session is doing, in a word: the server's `activity`, or the
/// flags of an older server. `working` there is a session waiting on work
/// it started (a background command, a delegate).
pub fn state(s: &Value) -> &'static str {
    match text(s, "activity") {
        "needs_input" => return "needs you",
        "working" => return "running",
        "waiting" => return "working",
        "idle" => return "idle",
        _ => {}
    }
    if flag(s, "needs_input") {
        "needs you"
    } else if flag(s, "running") {
        "running"
    } else if flag(s, "background_work") {
        "working"
    } else {
        "idle"
    }
}

/// An API timestamp as local `YYYY-MM-DD HH:MM`.
pub fn when(iso: &str) -> String {
    chrono::DateTime::parse_from_rfc3339(iso).map(|t| t.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M").to_string()).unwrap_or_else(|_| iso.to_string())
}

fn short(s: &str, max: usize) -> String {
    let line = s.lines().next().unwrap_or("").trim();
    if line.chars().count() <= max {
        return line.to_string();
    }
    format!("{}…", line.chars().take(max.saturating_sub(1)).collect::<String>())
}

fn list_path(a: &SessionsListArgs) -> Result<String> {
    let mut path = format!("/api/agent/sessions?sort=activity&limit={}", a.limit);
    if let Some(dir) = &a.workspace {
        let abs = dunce::canonicalize(dir).with_context(|| format!("read {}", dir.display()))?;
        path += &format!("&workspace={}", seg(&abs.display().to_string()));
    }
    Ok(path)
}

async fn list(client: &Client, a: &SessionsListArgs) -> Result<ExitCode> {
    let page = client.get(&list_path(a)?).await?;
    let rows = page.get("data").and_then(Value::as_array).cloned().unwrap_or_default();
    if a.json {
        println!("{}", serde_json::to_string_pretty(&Value::Array(rows))?);
        return Ok(ExitCode::SUCCESS);
    }
    if rows.is_empty() {
        println!("\n  {}\n", dim("No sessions yet. Start one with `agentd run \"…\"`."));
        return Ok(ExitCode::SUCCESS);
    }
    let mut table = Table::new();
    table.row(["ID", "LAST ACTIVE", "STATE", "TITLE", "WORKSPACE"].map(dim));
    for s in &rows {
        let last = s.get("last_message_at").or_else(|| s.get("updated_at")).and_then(Value::as_str).unwrap_or("");
        let title = Some(text(s, "title")).filter(|t| !t.trim().is_empty()).unwrap_or("(untitled)");
        table.row([text(s, "id").to_string(), when(last), state(s).to_string(), short(title, 48), crate::ui::tilde_text(text(s, "workspace"))]);
    }
    println!();
    table.print();
    if flag(&page, "has_more") {
        println!("\n  {}", dim("More sessions: raise --limit, or filter with --workspace."));
    }
    println!();
    Ok(ExitCode::SUCCESS)
}

/// The lead's part of a history page (`{"lead": {…, "messages"}}`).
pub fn lead(page: &Value) -> &Value {
    page.get("lead").unwrap_or(page)
}

/// Every message of the lead's history, oldest first, and the session.
async fn history(client: &Client, id: &str) -> Result<(Value, Vec<Value>)> {
    let base = format!("/api/agent/{}/history", seg(id));
    let mut pages = vec![];
    let mut cursor: Option<String> = None;
    let mut first = Value::Null;
    for _ in 0..MAX_PAGES {
        let path = match &cursor {
            Some(c) => format!("{base}?before={}", seg(c)),
            None => base.clone(),
        };
        let page = client.get(&path).await?;
        let messages = lead(&page).get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
        pages.push(messages);
        cursor = flag(&page, "has_more").then(|| text(&page, "next_cursor").to_string()).filter(|c| !c.is_empty());
        if first.is_null() {
            first = page;
        }
        if cursor.is_none() {
            break;
        }
    }
    let messages = pages.into_iter().rev().flatten().collect();
    let mut session = lead(&first).clone();
    if let Value::Object(m) = &mut session {
        m.remove("messages");
    }
    Ok((session, messages))
}

/// One message as a transcript entry: who, and what (tool calls by name).
fn entry(m: &Value) -> Option<(&'static str, String)> {
    let kind = text(m, "kind");
    if !(kind.is_empty() || kind == "chat") {
        return None;
    }
    let content = text(m, "content").trim().to_string();
    match text(m, "role") {
        "user" if !content.is_empty() => Some(("You", content)),
        "assistant" => {
            let tools: Vec<&str> =
                m.get("tool_calls").and_then(Value::as_array).into_iter().flatten().filter_map(|c| c.get("function").and_then(|f| f.get("name")).and_then(Value::as_str)).collect();
            let tools = if tools.is_empty() { String::new() } else { format!("[tools: {}]", tools.join(", ")) };
            let body = [content, tools].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n\n");
            (!body.is_empty()).then_some(("Agent", body))
        }
        _ => None,
    }
}

/// The conversation as Markdown.
pub fn markdown(session: &Value, messages: &[Value]) -> String {
    let title = Some(text(session, "title")).filter(|t| !t.trim().is_empty()).unwrap_or("Untitled session");
    let mut out = format!("# {title}\n\n- Session: `{}`\n- Workspace: `{}`\n", text(session, "id"), text(session, "workspace"));
    for m in messages {
        if let Some((who, body)) = entry(m) {
            out += &format!("\n## {who}\n\n{body}\n");
        }
    }
    out
}

async fn show(client: &Client, a: &SessionShowArgs) -> Result<ExitCode> {
    let (session, messages) = history(client, &a.id).await?;
    let title = Some(text(&session, "title")).filter(|t| !t.trim().is_empty()).unwrap_or("Untitled session");
    crate::ui::header(title, &crate::ui::tilde_text(text(&session, "workspace")));
    for m in &messages {
        if let Some((who, body)) = entry(m) {
            println!("  {}", crate::ui::bold(who));
            for line in body.lines() {
                println!("  {line}");
            }
            println!();
        }
    }
    println!("  {}\n", dim(&format!("continue: agentd run --session {} \"…\"", a.id)));
    Ok(ExitCode::SUCCESS)
}

async fn export(client: &Client, a: &SessionExportArgs) -> Result<ExitCode> {
    let (session, messages) = history(client, &a.id).await?;
    let body = match a.format {
        ExportFormat::Md => markdown(&session, &messages),
        ExportFormat::Json => serde_json::to_string_pretty(&json!({"session": session, "messages": messages}))? + "\n",
    };
    match &a.output {
        Some(path) => {
            std::fs::write(path, body).with_context(|| format!("write {}", path.display()))?;
            crate::ui::mark_line(&crate::ui::ok_mark(), &format!("Exported {} messages to {}", messages.len(), path.display()));
        }
        None => print!("{body}"),
    }
    Ok(ExitCode::SUCCESS)
}

async fn rm(client: &Client, a: &SessionRmArgs) -> Result<ExitCode> {
    let what = if a.ids.len() == 1 { "this session".to_string() } else { format!("these {} sessions", a.ids.len()) };
    match ask(a.yes, &format!("Delete {what} with their files and snapshots?"))? {
        Consent::Yes => {}
        Consent::No => return Ok(ExitCode::FAILURE),
        Consent::NeedsFlag => {
            eprintln!("Re-run with --yes to delete.");
            return Ok(ExitCode::from(2));
        }
    }
    let mut failed = false;
    for id in &a.ids {
        match client.delete(&format!("/api/agent/sessions/{}", seg(id))).await {
            Ok(_) => crate::ui::mark_line(&crate::ui::ok_mark(), &format!("Deleted {id}")),
            Err(e) => {
                failed = true;
                crate::ui::mark_line(&crate::ui::fail_mark(), &format!("{id}: {e:#}"));
            }
        }
    }
    Ok(if failed { ExitCode::FAILURE } else { ExitCode::SUCCESS })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_state_reads_as_one_word() {
        assert_eq!(state(&json!({"running": true, "needs_input": true})), "needs you");
        assert_eq!(state(&json!({"running": true})), "running");
        assert_eq!(state(&json!({"background_work": true})), "working");
        assert_eq!(state(&json!({})), "idle");
        // The server's activity decides: the final answer is in, a build runs.
        assert_eq!(state(&json!({"running": false, "activity": "waiting"})), "working");
        // An idle compaction runs a turn, but nothing is at work.
        assert_eq!(state(&json!({"running": true, "activity": "idle"})), "idle");
        assert_eq!(state(&json!({"running": true, "needs_input": true, "activity": "needs_input"})), "needs you");
    }

    #[test]
    fn the_markdown_transcript_keeps_the_conversation_and_names_tools() {
        let session = json!({"id": "s1", "title": "Fix it", "workspace": "/w"});
        let messages = vec![
            json!({"role": "user", "content": "Fix the test"}),
            json!({"role": "assistant", "content": "Looking.", "tool_calls": [{"function": {"name": "read"}}]}),
            json!({"role": "tool", "content": "file text"}),
            json!({"role": "assistant", "kind": "summary", "content": "summary"}),
            json!({"role": "assistant", "content": "Fixed."}),
        ];
        assert_eq!(
            markdown(&session, &messages),
            "# Fix it\n\n- Session: `s1`\n- Workspace: `/w`\n\n## You\n\nFix the test\n\n## Agent\n\nLooking.\n\n[tools: read]\n\n## Agent\n\nFixed.\n"
        );
    }
}
