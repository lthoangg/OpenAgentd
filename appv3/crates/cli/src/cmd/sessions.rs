//! `agentd sessions`: list, search, show, export, rename, pin and delete sessions.
//!
//! All but delete work on the database, so they run beside the desktop app
//! (whose server this command cannot reach, see `crate::client`), a background
//! server, or no server at all. What a session is doing now is only in the
//! server's memory: `list` asks a background server for it when one runs.
//! Deleting has to stop the session's work first, so it needs that server.

use crate::cli::manage::{ExportFormat, SessionExportArgs, SessionPinArgs, SessionRenameArgs, SessionRmArgs, SessionShowArgs, SessionsCmd, SessionsListArgs, SessionsSearchArgs};
use crate::client::{block_on, seg, Client};
use crate::cmd::plugin::prompt::{ask, Consent};
use crate::ui::{dim, hinted, Table};
use anyhow::{bail, Context, Result};
use appv3_db::api::SessionOverlay;
use appv3_db::{self as db, ChatSession, DbPool};
use serde_json::{json, Value};
use std::process::ExitCode;

/// The longest title a session takes, as in the app.
const MAX_TITLE_CHARS: usize = 255;

pub fn sessions(cmd: &SessionsCmd) -> Result<ExitCode> {
    block_on(async {
        match cmd {
            SessionsCmd::List(a) => list(a).await,
            SessionsCmd::Search(a) => search(&open().await?, a).await,
            SessionsCmd::Show(a) => show(&open().await?, a).await,
            SessionsCmd::Export(a) => export(&open().await?, a).await,
            SessionsCmd::Rename(a) => rename(&open().await?, a).await,
            SessionsCmd::Pin(a) => pin(&open().await?, a, true).await,
            SessionsCmd::Unpin(a) => pin(&open().await?, a, false).await,
            SessionsCmd::Rm(a) => rm(a).await,
        }
    })
}

/// This install's sessions; an error when it has none yet.
async fn open() -> Result<DbPool> {
    db::pool::open_existing(&appv3_core::settings().database_path).await?.context("no sessions yet")
}

async fn find(pool: &DbPool, id: &str) -> Result<ChatSession> {
    db::get_session(pool, id).await?.ok_or_else(|| hinted(format!("session not found: {id}"), "list them with `agentd sessions list`"))
}

/// A session the sidebar lists by itself. One an agent started folds under
/// its lead, and its title starts with the handle that lead calls it by.
async fn find_top_level(pool: &DbPool, id: &str) -> Result<ChatSession> {
    let row = find(pool, id).await?;
    if row.parent_session_id.is_some() {
        return Err(hinted("this session was started by another agent, so it cannot be renamed or pinned", "give the ID of a session you started (`agentd sessions list`)"));
    }
    Ok(row)
}

/// A session as the API answers it, without the live state.
fn stored(row: &ChatSession, overlay: &SessionOverlay) -> Value {
    let mut m = db::api::session_response(row, overlay);
    m.remove("running");
    m.remove("needs_input");
    Value::Object(m)
}

/// Tells a running server that sessions changed, so open apps refetch them.
/// Best effort: without it they show the change on their next fetch.
fn announce() {
    let dir = appv3_core::settings().session_edits_dir();
    let _ = std::fs::create_dir_all(&dir).and_then(|()| std::fs::write(dir.join("last"), chrono::Utc::now().to_rfc3339()));
}

async fn rename(pool: &DbPool, a: &SessionRenameArgs) -> Result<ExitCode> {
    let title = a.title.trim();
    if title.is_empty() {
        bail!("the title cannot be empty");
    }
    if title.chars().count() > MAX_TITLE_CHARS {
        bail!("the title is longer than {MAX_TITLE_CHARS} characters");
    }
    let row = find_top_level(pool, &a.session).await?;
    db::update_session(pool, &row.id, db::SessionUpdate::user_title(title)).await?;
    announce();
    crate::ui::mark_line(&crate::ui::ok_mark(), &format!("Renamed the session to {title}"));
    Ok(ExitCode::SUCCESS)
}

async fn pin(pool: &DbPool, a: &SessionPinArgs, pinned: bool) -> Result<ExitCode> {
    let row = find_top_level(pool, &a.id).await?;
    db::set_session_pinned(pool, &row.id, pinned).await?;
    announce();
    let title = row.title.as_deref().filter(|t| !t.trim().is_empty()).unwrap_or("the session");
    crate::ui::mark_line(&crate::ui::ok_mark(), &format!("{} {}", if pinned { "Pinned" } else { "Unpinned" }, short(title, 80)));
    Ok(ExitCode::SUCCESS)
}

fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

fn flag(v: &Value, key: &str) -> bool {
    v.get(key).and_then(Value::as_bool).unwrap_or(false)
}

/// What a session is doing, in a word: the server's `activity`, or the
/// flags of an older server. `working` there is a session waiting on work
/// it started (a background command, a delegate). `-` when only the
/// database was read.
pub fn state(s: &Value) -> &'static str {
    if s.get("running").is_none() && s.get("activity").is_none() {
        return "-";
    }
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

/// `dir` as sessions store their workspace.
fn folder(dir: &std::path::Path) -> Result<String> {
    Ok(dunce::canonicalize(dir).with_context(|| format!("read {}", dir.display()))?.display().to_string())
}

/// The sessions as a list page: from the background server, which knows what
/// each is doing, else from the database.
async fn page(a: &SessionsListArgs) -> Result<Value> {
    let workspace = match &a.workspace {
        Some(dir) => Some(folder(dir)?),
        None => None,
    };
    if let Some(client) = Client::running().await {
        let mut path = format!("/api/agent/sessions?sort=activity&limit={}", a.limit);
        if let Some(w) = &workspace {
            path += &format!("&workspace={}", seg(w));
        }
        return client.get(&path).await;
    }
    let Some(pool) = db::pool::open_existing(&appv3_core::settings().database_path).await? else { return Ok(json!({"data": []})) };
    let workspaces: Vec<String> = workspace.into_iter().collect();
    let filter = db::SessionListFilter { workspaces: &workspaces, sort: db::SessionSort::Activity, ..Default::default() };
    let (rows, _, has_more) = db::list_sessions_page(&pool, None, a.limit.into(), &filter).await?;
    let data: Vec<Value> = rows.iter().map(|s| stored(s, &SessionOverlay::default())).collect();
    Ok(json!({"data": data, "has_more": has_more}))
}

async fn list(a: &SessionsListArgs) -> Result<ExitCode> {
    let page = page(a).await?;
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

/// How much of a message a match shows, in characters.
const EXCERPT_CHARS: usize = 160;

/// The part of `message` around the first `text` (matched case- and
/// accent-insensitively, as the search does), on one line.
fn excerpt(message: &str, text: &str) -> String {
    let at = db::fold::fold_find(message, text).unwrap_or(0);
    let room = EXCERPT_CHARS.saturating_sub(text.chars().count());
    let before = message[..at].chars().count().saturating_sub(room / 2);
    let part: String = message.chars().skip(before).take(EXCERPT_CHARS.max(text.chars().count())).collect();
    let more = before + part.chars().count() < message.chars().count();
    let line = part.split(|c: char| c.is_whitespace() || c.is_control()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    format!("{}{line}{}", if before > 0 { "…" } else { "" }, if more { "…" } else { "" })
}

async fn search(pool: &DbPool, a: &SessionsSearchArgs) -> Result<ExitCode> {
    let wanted = a.text.trim();
    if wanted.is_empty() {
        bail!("the text to find cannot be empty");
    }
    let workspace = if a.all { None } else { Some(folder(&a.workspace)?) };
    let own = std::env::var(appv3_core::auth::AGENT_SESSION_ENV).ok();
    let found = db::search_sessions(pool, wanted, workspace.as_deref(), own.as_deref(), a.limit.into()).await?;
    let rows: Vec<Value> = found
        .iter()
        .map(|f| {
            let s = stored(&f.session, &SessionOverlay::default());
            let excerpt = f.message.as_deref().map(|m| excerpt(m, wanted));
            json!({"id": s["id"], "title": s["title"], "workspace": s["workspace"], "last_message_at": s["last_message_at"], "excerpt": excerpt})
        })
        .collect();
    if a.json {
        println!("{}", serde_json::to_string_pretty(&rows)?);
        return Ok(ExitCode::SUCCESS);
    }
    if rows.is_empty() {
        let (place, next) = match &workspace {
            Some(w) => (crate::ui::tilde_text(w), " Search every workspace with --all."),
            None => ("any workspace".to_string(), ""),
        };
        println!("\n  {}\n", dim(&format!("No session in {place} has that text.{next}")));
        return Ok(ExitCode::SUCCESS);
    }
    println!();
    for r in &rows {
        let title = Some(text(r, "title")).filter(|t| !t.trim().is_empty()).unwrap_or("(untitled)");
        let place = if a.all { format!("  {}", crate::ui::tilde_text(text(r, "workspace"))) } else { String::new() };
        println!("  {}  {}", text(r, "id"), crate::ui::bold(&short(title, 80)));
        println!("    {}", dim(&format!("{}{place}", when(text(r, "last_message_at")))));
        if !text(r, "excerpt").is_empty() {
            println!("    {}", text(r, "excerpt"));
        }
        println!();
    }
    println!("  {}\n", dim("Read one with `agentd sessions show <id>`."));
    Ok(ExitCode::SUCCESS)
}

/// Every message of a session, oldest first, and the session. The live state
/// is left out: the database does not hold it.
async fn history(pool: &DbPool, id: &str) -> Result<(Value, Vec<Value>)> {
    let row = find(pool, id).await?;
    let mut pages = vec![];
    let mut before = None;
    loop {
        let (rows, has_more, oldest) = db::history_page(pool, &row.id, before).await?;
        pages.push(rows);
        before = oldest.filter(|_| has_more).map(|m| (m.seq, Some(m.id)));
        if before.is_none() {
            break;
        }
    }
    let messages = pages.into_iter().rev().flatten().map(|m| Value::Object(db::api::message_response(&m))).collect();
    let usage = db::session_usage_totals_many(pool, &[row.id.as_str()]).await?.remove(&row.id);
    let overlay = SessionOverlay { estimated_cost_usd: usage.map(|u| u.0), completion_tokens: usage.map(|u| u.1), ..Default::default() };
    Ok((stored(&row, &overlay), messages))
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

async fn show(pool: &DbPool, a: &SessionShowArgs) -> Result<ExitCode> {
    let (session, messages) = history(pool, &a.id).await?;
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

async fn export(pool: &DbPool, a: &SessionExportArgs) -> Result<ExitCode> {
    let (session, messages) = history(pool, &a.id).await?;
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

async fn rm(a: &SessionRmArgs) -> Result<ExitCode> {
    let Some(client) = Client::running().await else {
        let hint = if appv3_core::auth::is_agent_process() {
            "ask the human to delete it from the app's sidebar"
        } else {
            "delete it from the app's sidebar, or start the server with `agentd server start`"
        };
        return Err(hinted("deleting a session needs the background server, which is not running", hint));
    };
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
        assert_eq!(state(&json!({"running": false, "background_work": true})), "working");
        assert_eq!(state(&json!({"running": false})), "idle");
        assert_eq!(state(&json!({"title": "read from the database"})), "-");
        // The server's activity decides: the final answer is in, a build runs.
        assert_eq!(state(&json!({"running": false, "activity": "waiting"})), "working");
        // An idle compaction runs a turn, but nothing is at work.
        assert_eq!(state(&json!({"running": true, "activity": "idle"})), "idle");
        assert_eq!(state(&json!({"running": true, "needs_input": true, "activity": "needs_input"})), "needs you");
    }

    #[test]
    fn an_excerpt_is_one_line_around_the_match() {
        assert_eq!(excerpt("Use the\n\n  Blue \u{1b}theme", "blue"), "Use the Blue theme");
        // The search matches accents and case, so the excerpt finds them too.
        assert_eq!(excerpt("Xin chào TIẾNG VIỆT nam", "tieng viet"), "Xin chào TIẾNG VIỆT nam");
        let long = format!("{} Đổi NEEDLE màu {}", "ộ".repeat(300), "x ".repeat(300));
        let cut = excerpt(&long, "needle");
        assert!(cut.starts_with("…ộ") && cut.contains("Đổi NEEDLE màu") && cut.ends_with('…'), "{cut}");
        assert!(cut.chars().count() <= EXCERPT_CHARS + 2, "{cut}");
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
