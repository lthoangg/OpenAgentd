//! The `browser` tool handing the page to the user.
//!
//! Some steps on a page are the user's alone: typing their password or
//! another secret, a 2FA code or a CAPTCHA, paying, or a choice that rests
//! on their own accounts. The agent asks (`browser` with action `handoff`),
//! the page shows what is asked, and the turn pauses on a card until the
//! user presses **Done** or **Can't do it**. What they type on the page
//! never reaches the agent; the card's answer is only their choice and an
//! optional note.

use appv3_db::{self as db, DbPool};
use appv3_preview::Entry;
use appv3_tools::{Suspension, ToolContext, ToolError, ToolOutput, ToolResult};
use serde_json::{json, Value};

pub const HANDOFF_KIND: &str = "browser_handoff";
pub const DONE: &str = "Done";
pub const CANT: &str = "Can't do it";
/// Longest typed note.
pub const MAX_ANSWER_CHARS: usize = 2000;

/// Does this `browser` call hand the page to the user (and so pause the turn)?
pub fn is_handoff(arguments: &str) -> bool {
    serde_json::from_str::<Value>(arguments).ok().and_then(|a| a.get("action").and_then(Value::as_str).map(|s| s == "handoff")).unwrap_or(false)
}

/// Where the page is, for the card: its site, or "the Browser tab".
fn place(entry: &Entry) -> String {
    entry.page_url().as_deref().and_then(appv3_preview::site_host).map(|h| format!("**{h}** in the Browser tab")).unwrap_or_else(|| "the Browser tab".to_string())
}

/// The `pending_questions` payload of the card. `page` is the page to show
/// (`{"kind": "url" | "file", ...}`), for the card's Open Browser tab button.
pub fn payload(message: &str, place: &str, page: Option<Value>) -> Value {
    json!({
        "kind": HANDOFF_KIND,
        "page": page,
        "questions": [{
            "question": format!("The agent needs you in {place}:\n\n**{message}**\n\nThe agent won't see what you type there. Press **{DONE}** when you've finished."),
            "header": "Browser",
            "options": [
                {"label": DONE, "description": "You did it in the Browser tab.", "recommended": false},
                {"label": CANT, "description": "The agent carries on without it.", "recommended": false},
            ],
            "multiple": false,
            "custom": true,
        }],
    })
}

/// Show the card for `message` and pause the turn. Only for a call the
/// agent loop runs as one that may pause (`SITE_ASK_META`).
/// `site`: the host the page was allowed for, when it is a site's page.
pub async fn ask(ctx: &ToolContext, tool_name: &str, entry: &Entry, site: Option<&str>, message: &str) -> ToolResult {
    let no_session = || ToolError::Execution("There is no session to hand the page over in.".into());
    let pool = crate::manager::try_pool().ok_or_else(no_session)?;
    let session_id = ctx.session_id.clone().filter(|s| !s.is_empty()).ok_or_else(no_session)?;
    if ctx.tool_call_id.is_empty() {
        return Ok(ToolOutput::text("The handoff could not be shown to the user (no tool call id)."));
    }
    // In a turn only agents worked in, nobody follows this session to answer.
    let floor = ctx.metadata.lock().unwrap().get(crate::session::TURN_FLOOR_META).and_then(Value::as_i64);
    if let Some(floor) = floor {
        if crate::session::agent_only_since(&pool, &session_id, floor).await {
            return Ok(ToolOutput::text(
                "Not asked: the user is not following this session (another workspace's agent sent this request). Do what you can yourself, and say in your answer what is left for the user.",
            ));
        }
    }
    let mut payload = payload(message, &place(entry), entry.agent_target());
    // Where the banner is, so answering the card takes it down.
    payload["preview_id"] = json!(entry.id);
    payload["site"] = json!(site);
    let row = db::create_pending_question_with(&pool, &session_id, &ctx.tool_call_id, tool_name, &payload).await.map_err(ToolError::exec)?;
    let sid = db::codec::api_uuid(&db::codec::db_id(&session_id));
    let qid = db::codec::api_uuid(&row.id);
    let questions = payload["questions"].as_array().cloned().unwrap_or_default();
    crate::store().push_event(&sid, &crate::events::browser_handoff_asked(&qid, &sid, &ctx.tool_call_id, &questions, &payload["page"]), false);
    crate::tools::publish_input_needed(&pool, &session_id, &qid, "Needs you", |_| "The agent needs you in the Browser tab".to_string()).await;
    tracing::info!("browser_handoff_asked session_id={} question_id={}", sid, qid);
    Err(ToolError::Suspended(Suspension::Question { question_id: qid, session_id: sid }))
}

/// The user's answer to the card.
#[derive(Debug, PartialEq, Eq)]
pub enum Decision {
    Done,
    Cant,
    /// They wrote something instead of picking an option.
    Note(String),
}

pub fn decision(answers: &[Vec<String>]) -> Decision {
    let picked: Vec<String> = answers.first().into_iter().flatten().map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect();
    match picked.as_slice() {
        [one] if one == DONE => Decision::Done,
        [] => Decision::Cant,
        [one] if one == CANT => Decision::Cant,
        many => Decision::Note(many.iter().filter(|s| *s != DONE && *s != CANT).cloned().collect::<Vec<_>>().join("\n")),
    }
}

/// The tool result the agent reads after the user answered.
pub fn result_text(decision: &Decision) -> String {
    match decision {
        Decision::Done => "The user did it in the Browser tab and pressed Done. Call browser (snapshot) to see the page and carry on yourself; do not hand this step off again.".to_string(),
        Decision::Cant => "The user did not do it. Carry on without this step if you can; otherwise say in your reply what is blocked. Do not hand it off again unless they ask.".to_string(),
        Decision::Note(note) => format!(
            "The user wrote instead of pressing Done:\n\n{note}\n\nFollow what they say, and take a snapshot to see where the page is. Do not hand this step off again unless they ask."
        ),
    }
}

/// Close the open card `question_id` with `answers`. `None` when it was no
/// longer open (already answered, or the user moved on).
pub async fn answer(pool: &DbPool, session_id: &str, question_id: &str, answers: &[Vec<String>]) -> anyhow::Result<Option<String>> {
    let hold = db::hold_question(question_id).await;
    let Some(row) = db::get_question(pool, question_id).await?.filter(|r| r.status == "pending") else { return Ok(None) };
    let decision = decision(answers);
    let text = result_text(&decision);
    let av = json!(answers);
    if db::resolve_held_question(pool, &hold, "answered", Some(&av), Some(&text)).await?.is_none() {
        return Ok(None);
    }
    take_banner_down(&row);
    tracing::info!("browser_handoff_answered session_id={} question_id={} done={}", session_id, question_id, decision == Decision::Done);
    Ok(Some(text))
}

/// The user answered: the page stops showing what was asked. In the
/// background, so a page that went away does not hold up the answer.
fn take_banner_down(row: &db::PendingQuestion) {
    let Ok(payload) = serde_json::from_str::<Value>(&row.payload) else { return };
    let Some(entry) = payload["preview_id"].as_str().and_then(|id| appv3_preview::global().get(id)) else { return };
    let mut command = json!({"action": "handoff_end"});
    if let Some(site) = payload["site"].as_str() {
        command["site"] = json!(site);
    }
    tokio::spawn(async move {
        let _ = entry.agent.run(command, std::time::Duration::from_secs(5)).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn a(items: &[&str]) -> Vec<Vec<String>> {
        vec![items.iter().map(|s| s.to_string()).collect()]
    }

    #[test]
    fn the_card_says_what_to_do_and_offers_done_or_not() {
        let p = payload("Sign in to GitHub", "**github.com** in the Browser tab", Some(json!({"kind": "url", "url": "https://github.com/login"})));
        assert_eq!(p["kind"], HANDOFF_KIND);
        assert_eq!(p["page"]["url"], "https://github.com/login");
        let q = p["questions"][0]["question"].as_str().unwrap();
        assert!(q.contains("**github.com** in the Browser tab") && q.contains("**Sign in to GitHub**") && q.contains("won't see what you type"), "{q}");
        let labels: Vec<&str> = p["questions"][0]["options"].as_array().unwrap().iter().map(|o| o["label"].as_str().unwrap()).collect();
        assert_eq!(labels, vec![DONE, CANT]);
    }

    #[test]
    fn only_done_counts_as_done_and_a_note_is_passed_on() {
        assert_eq!(decision(&a(&["Done"])), Decision::Done);
        assert_eq!(decision(&a(&[" Can't do it "])), Decision::Cant);
        assert_eq!(decision(&a(&["used the work account"])), Decision::Note("used the work account".into()));
        assert_eq!(decision(&[]), Decision::Cant);
    }

    #[test]
    fn the_result_tells_the_agent_to_carry_on_without_asking_again() {
        let done = result_text(&Decision::Done);
        assert!(done.contains("pressed Done") && done.contains("do not hand this step off again"), "{done}");
        assert!(result_text(&Decision::Cant).contains("did not do it"));
        let note = result_text(&Decision::Note("No account".into()));
        assert!(note.contains("\n\nNo account\n\n") && note.contains("Follow what they say"), "{note}");
    }

    #[test]
    fn only_a_handoff_call_pauses() {
        assert!(is_handoff(r#"{"action":"handoff","text":"Sign in"}"#));
        assert!(!is_handoff(r#"{"action":"open","url":"https://x.test"}"#));
        assert!(!is_handoff("not json"));
    }
}
