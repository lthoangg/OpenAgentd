//! What an active session is doing right now, in one line, for the
//! dashboard: `now: {kind, label, since?, tail?, edits?}` on active session rows and
//! on the `session_activity` event a tool call's start or end sends.
//!
//! | activity      | kind       | label                                         |
//! |---------------|------------|-----------------------------------------------|
//! | `working`     | `tool`     | the running call and its target (`shell make verify-backend`), else `Thinking` |
//! | `needs_input` | `question` | `Asks: <question>`, `Plan waits for your review`, or `Waiting for your approval` |
//! | `waiting`     | `waiting`  | `Waiting for <description, or the command>`, else `Waiting for its agents` while one works, else `Waiting for a report` |
//!
//! `since` (epoch milliseconds) is when the running call, or the command it
//! waits for, started. `tail` is the running call's last output lines; `edits` says the turn
//! started a `patch` (two sessions editing one checkout can collide).

use crate::session_activity::{SessionActivity, Snapshot};
use crate::stream_store::{store, LiveTurn};
use appv3_db::{self as db, DbPool};
use serde_json::{json, Value};

/// Longest label, in characters, before it is cut with `…`.
const LABEL_CHARS: usize = 120;

/// `now` for `session_id`, whose activity is `activity`; `None` when idle.
pub async fn now(pool: &DbPool, snapshot: &Snapshot, session_id: &str, activity: SessionActivity) -> Option<Value> {
    match activity {
        SessionActivity::Idle => None,
        SessionActivity::Working => Some(working(session_id)),
        SessionActivity::NeedsInput => Some(needs_input(pool, snapshot, session_id).await),
        SessionActivity::Waiting => Some(waiting(pool, snapshot, session_id).await),
    }
}

/// `now` of a session whose turn runs, from the stream store alone.
pub fn working(session_id: &str) -> Value {
    working_from(store().live_turn(session_id).as_ref())
}

fn working_from(live: Option<&LiveTurn>) -> Value {
    let label = live.and_then(|l| l.tool.as_ref()).map(|(name, args)| tool_label(name, args)).unwrap_or_else(|| "Thinking".to_string());
    let mut v = json!({"kind": "tool", "label": label});
    if let Some(elapsed) = live.and_then(|l| l.elapsed) {
        v["since"] = json!(now_ms().saturating_sub(elapsed.as_millis() as u64));
    }
    if let Some(tail) = live.and_then(|l| l.tail.clone()) {
        v["tail"] = json!(tail);
    }
    if live.is_some_and(|l| l.edited) {
        v["edits"] = json!(true);
    }
    v
}

async fn needs_input(pool: &DbPool, snapshot: &Snapshot, session_id: &str) -> Value {
    let question = db::get_pending_question(pool, session_id).await.ok().flatten();
    let asked = question.as_ref().and_then(|q| q.questions().first().and_then(|q| q.get("question")).and_then(|v| v.as_str()).map(String::from));
    let label = match asked {
        Some(q) => format!("Asks: {}", one_line(&q)),
        None if snapshot.plan_in_review(session_id) => "Plan waits for your review".to_string(),
        None => "Waiting for your approval".to_string(),
    };
    json!({"kind": "question", "label": label})
}

async fn waiting(pool: &DbPool, snapshot: &Snapshot, session_id: &str) -> Value {
    let api = db::codec::api_uuid(session_id);
    let command =
        crate::background_commands::running(&api).into_iter().find(|j| j.wait).map(|j| (if j.description.trim().is_empty() { j.command } else { j.description }, j.started_at));
    // The agents it started, and the sessions it waits on a report from.
    let mut agents: Vec<String> = db::list_child_sessions(pool, std::slice::from_ref(&api)).await.unwrap_or_default().into_iter().map(|c| c.id).collect();
    agents.extend(crate::delegation::waiting_on(pool, &api).await.into_iter().map(|l| l.session_id));
    waiting_from(command.as_ref().map(|(what, at)| (what.as_str(), *at)), agents.iter().any(|a| snapshot.own_activity(a).is_active()))
}

/// `command`: what it waits for and when that started, in epoch seconds.
fn waiting_from(command: Option<(&str, u64)>, agents_busy: bool) -> Value {
    let label = match (command, agents_busy) {
        (Some((what, at)), _) => return json!({"kind": "waiting", "label": format!("Waiting for {}", one_line(what)), "since": at * 1000}),
        (None, true) => "Waiting for its agents",
        (None, false) => "Waiting for a report",
    };
    json!({"kind": "waiting", "label": label})
}

/// Milliseconds since the epoch.
fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// `name target`: the argument that says what a call works on.
pub fn tool_label(name: &str, args: &Value) -> String {
    let target = match name {
        "patch" => args.get("patch_text").and_then(|v| v.as_str()).and_then(patched_file),
        _ => ["command", "path", "url", "query", "description", "action"].iter().find_map(|k| args.get(*k).and_then(|v| v.as_str())).map(String::from),
    };
    match target.map(|t| one_line(&t)).filter(|t| !t.is_empty()) {
        Some(t) => format!("{name} {t}"),
        None => name.to_string(),
    }
}

/// The first file a patch adds, updates or deletes, by its last path part.
fn patched_file(text: &str) -> Option<String> {
    text.lines()
        .find_map(|l| ["*** Update File: ", "*** Add File: ", "*** Delete File: "].iter().find_map(|p| l.strip_prefix(p)))
        .map(|p| p.trim().rsplit('/').next().unwrap_or(p).to_string())
}

fn one_line(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut = crate::util::head_chars(&line, LABEL_CHARS);
    if cut.len() < line.len() {
        format!("{cut}…")
    } else {
        line
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_call_names_what_it_works_on() {
        assert_eq!(tool_label("shell", &json!({"command": "make   verify-backend\n"})), "shell make verify-backend");
        assert_eq!(tool_label("read", &json!({"path": "web/src/tray/tray.css"})), "read web/src/tray/tray.css");
        assert_eq!(tool_label("patch", &json!({"patch_text": "*** Begin Patch\n*** Update File: web/src/a/tray.css\n@@"})), "patch tray.css");
        assert_eq!(tool_label("plan", &json!({})), "plan");
        assert_eq!(tool_label("web", &json!({"url": "https://example.com/a"})), "web https://example.com/a");
        assert_eq!(tool_label("web", &json!({"query": "rust axum"})), "web rust axum");
    }

    #[test]
    fn waiting_names_the_command_else_the_agents_at_work() {
        assert_eq!(waiting_from(Some(("bun test  src/quiz", 1_700)), false), json!({"kind": "waiting", "label": "Waiting for bun test src/quiz", "since": 1_700_000}));
        assert_eq!(waiting_from(None, true), json!({"kind": "waiting", "label": "Waiting for its agents"}));
        assert_eq!(waiting_from(None, false), json!({"kind": "waiting", "label": "Waiting for a report"}));
    }

    #[test]
    fn a_long_target_is_cut() {
        let label = tool_label("shell", &json!({"command": "x".repeat(300)}));
        assert!(label.ends_with('…') && label.chars().count() < 140, "{label}");
    }

    #[test]
    fn working_says_the_running_call_its_tail_and_edits() {
        let live =
            LiveTurn { tool: Some(("shell".into(), json!({"command": "bun test"}))), elapsed: Some(std::time::Duration::from_secs(23)), tail: Some("a\nb".into()), edited: true };
        let mut v = working_from(Some(&live));
        let since = v.as_object_mut().unwrap().remove("since").and_then(|s| s.as_u64()).expect("the call's start");
        assert!(now_ms().abs_diff(since + 23_000) < 2_000, "{since}");
        assert_eq!(v, json!({"kind": "tool", "label": "shell bun test", "tail": "a\nb", "edits": true}));
        let thinking = LiveTurn { tool: None, elapsed: None, tail: None, edited: false };
        assert_eq!(working_from(Some(&thinking)), json!({"kind": "tool", "label": "Thinking"}));
        assert_eq!(working_from(None), json!({"kind": "tool", "label": "Thinking"}));
    }
}
