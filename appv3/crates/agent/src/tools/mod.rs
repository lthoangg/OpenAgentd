//! Session-bound tools: `ask_human`, `team`, the member tools, `skill` and `schedule`.

pub mod ask_human;
pub mod goal;
pub mod plan;
pub mod preview;
mod preview_args;
mod preview_close;
mod preview_view;
pub mod script;
pub mod team;

use crate::broadcaster;
use crate::notification;
use appv3_db::DbPool;
use appv3_tools::ToolError;
use serde_json::json;

/// Tool argument-validation failure text.
pub fn invalid_args(tool: &str, errors: &[String]) -> ToolError {
    ToolError::Argument(format!("Invalid arguments for tool '{tool}': {}", errors.join("; ")))
}

/// Pydantic lax bool.
pub fn lax_bool(v: &serde_json::Value) -> Option<bool> {
    appv3_tools::args::coerce_bool(v)
}

/// The desktop notification for a request for input. `title`
/// is a short status that gets ` · <workspace>` appended; `body` receives the
/// session title and its result is clamped to one line.
///
/// `ask` is what a phone may offer as notification actions (`ask` in the
/// payload, sealed into the phone's letter): a plain question's options, or
/// a plan to review. Cards (tool approvals, confirm change) offer none.
pub(crate) async fn publish_input_needed(pool: &DbPool, session_id: &str, question_id: Option<&str>, status: &str, ask: Ask, body: impl FnOnce(Option<String>) -> String) {
    let session = appv3_db::get_session(pool, session_id).await.ok().flatten();
    let session_title = session.as_ref().and_then(|s| s.title.clone());
    let workspace = session.as_ref().map(|s| s.workspace.clone()).filter(|w| !w.is_empty());
    let sid = appv3_db::codec::api_uuid(&appv3_db::codec::db_id(session_id));
    let body = notification::body(&body(session_title)).unwrap_or_default();
    let notification_id = uuid::Uuid::new_v4().to_string();
    let mut payload = json!({
        "type": "desktop_notification",
        "notification_id": notification_id,
        "kind": "input_needed",
        "session_id": sid,
        "title": notification::title(status, workspace.as_deref()),
        "body": body,
        "metadata": {"session_id": sid, "question_id": question_id, "mode": "coding", "workspace": workspace},
    });
    // A plan has no question card to recover. The phone still needs an id
    // for its Review plan action, but it never posts an answer to it.
    if let Some(ask) = ask.payload(question_id.unwrap_or(&notification_id)) {
        payload["ask"] = ask;
    }
    broadcaster::publish("desktop_notification", payload);
}

/// What a Needs you notification lets the person do from the notification.
pub(crate) enum Ask {
    /// Nothing but open the session.
    Open,
    /// Pick one of these options (already checked by [`quick_options`]).
    Options(Vec<String>),
    /// Review a submitted plan.
    Plan,
}

/// Most options a notification offers, and the longest label: a lock
/// screen or a banner has room for a few short buttons (the desktop shell
/// uses the same limits, `desktop/src-tauri/src/answers.rs`).
const MAX_QUICK_OPTIONS: usize = 4;
const MAX_OPTION_CHARS: usize = 40;

impl Ask {
    fn payload(&self, question_id: &str) -> Option<serde_json::Value> {
        match self {
            Ask::Open => None,
            Ask::Options(options) => Some(json!({"q": question_id, "options": options})),
            Ask::Plan => Some(json!({"q": question_id, "plan": true})),
        }
    }
}

/// The options of `questions` a notification may offer: only for one plain,
/// single-choice question with a few short, distinct labels. Anything else
/// (several questions, multiple choice, long labels) is answered in the app.
pub(crate) fn quick_options(questions: &[serde_json::Value]) -> Ask {
    let [question] = questions else { return Ask::Open };
    if question.get("multiple").and_then(|m| m.as_bool()).unwrap_or(false) {
        return Ask::Open;
    }
    let labels: Option<Vec<String>> = question
        .get("options")
        .and_then(|o| o.as_array())
        .map(|list| list.iter().map(|o| o.get("label").and_then(|l| l.as_str()).map(|l| l.trim().to_string())).collect())
        .unwrap_or(None);
    let Some(labels) = labels.filter(|l| !l.is_empty() && l.len() <= MAX_QUICK_OPTIONS) else { return Ask::Open };
    let fits = labels.iter().all(|l| !l.is_empty() && l.chars().count() <= MAX_OPTION_CHARS);
    let distinct = labels.iter().enumerate().all(|(i, l)| !labels[..i].contains(l));
    if fits && distinct {
        Ask::Options(labels)
    } else {
        Ask::Open
    }
}

#[cfg(test)]
mod ask_tests {
    use super::*;

    fn question(labels: &[&str], multiple: bool) -> serde_json::Value {
        json!({"question": "Which?", "options": labels.iter().map(|l| json!({"label": l})).collect::<Vec<_>>(), "multiple": multiple})
    }

    fn options(ask: Ask) -> Vec<String> {
        match ask {
            Ask::Options(o) => o,
            _ => vec![],
        }
    }

    #[test]
    fn a_plain_question_offers_its_options() {
        assert_eq!(options(quick_options(&[question(&["Yes", "No"], false)])), vec!["Yes", "No"]);
        assert_eq!(Ask::Options(vec!["Yes".into()]).payload("q1"), Some(json!({"q": "q1", "options": ["Yes"]})));
        assert_eq!(Ask::Plan.payload("q2"), Some(json!({"q": "q2", "plan": true})));
        assert_eq!(Ask::Open.payload("q3"), None);
    }

    #[test]
    fn anything_else_is_answered_in_the_app() {
        let long = "x".repeat(MAX_OPTION_CHARS + 1);
        for questions in [
            vec![],
            vec![question(&["A", "B"], false), question(&["C"], false)],
            vec![question(&["A", "B"], true)],
            vec![question(&[], false)],
            vec![question(&["A", "B", "C", "D", "E"], false)],
            vec![question(&["A", &long], false)],
            vec![question(&["A", " A "], false)],
            vec![json!({"question": "Free text"})],
        ] {
            assert!(options(quick_options(&questions)).is_empty(), "{questions:?}");
        }
    }
}
