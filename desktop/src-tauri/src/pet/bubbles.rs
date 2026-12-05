//! The pet's bubbles: whether the pet takes a notification instead of the
//! system banner, and what a bubble says (its tone, its title in the app's
//! one vocabulary, a question's id).

use serde::Serialize;

use super::settings::PetSettings;

/// Whether the pet can show a bubble now: on screen, not behind a
/// full-screen app, and its page listening.
pub fn can_take(shown: bool, occluded: bool, listening: bool) -> bool {
    shown && !occluded && listening
}

/// Whether a notification of `kind` goes to the pet's bubble instead of the
/// system banner: only while the pet can take it (`visible`, [`can_take`]).
pub fn claims(settings: &PetSettings, visible: bool, kind: &str) -> bool {
    settings.enabled && visible && settings.bubbles && settings.bubble_kinds.allows(kind)
}

/// How the bubble looks: a question, a failed turn (or a goal that cannot
/// go on), or done. `outcome` is the notification's own word for how the
/// turn ended (see [`crate::island::feeds::Finish`]).
pub fn bubble_tone(kind: &str, outcome: Option<&str>, title: &str) -> &'static str {
    match kind {
        "input_needed" => "input",
        _ => match crate::island::feeds::Finish::of(outcome, title) {
            crate::island::feeds::Finish::Failed | crate::island::feeds::Finish::GoalBlocked => "failed",
            crate::island::feeds::Finish::Done => "done",
        },
    }
}

/// A notification's title in the app's one vocabulary. The backend titles a
/// question "Needs input · web"; every surface (the bubble, the system
/// notification, the lists) says "Needs you".
pub fn display_title(kind: &str, title: &str) -> String {
    match title.strip_prefix("Needs input").filter(|_| kind == "input_needed") {
        Some(rest) => format!("Needs you{rest}"),
        None => title.to_string(),
    }
}

/// What the page shows in a bubble.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetBubble {
    pub id: String,
    pub kind: String,
    pub tone: &'static str,
    pub session_id: Option<String>,
    pub title: String,
    pub body: String,
    /// A question's id, once the server has said it (see `with_question` in pet.rs).
    pub question_id: Option<String>,
}

/// The bubble for a `desktop_notification` event, if it is one.
pub fn bubble_from_event(data: &str) -> Option<PetBubble> {
    let v: serde_json::Value = serde_json::from_str(data).ok()?;
    let id = v["notification_id"].as_str()?.to_string();
    let kind = v["kind"].as_str()?.to_string();
    let title = display_title(&kind, v["title"].as_str()?);
    let body = v["body"].as_str().unwrap_or_default().to_string();
    let session_id = v["session_id"].as_str().map(str::to_string);
    Some(PetBubble { tone: bubble_tone(&kind, v["outcome"].as_str(), &title), id, kind, session_id, title, body, question_id: None })
}

/// `bubble` carrying what `question` says: its id. The notification's own
/// body stays unless it was empty.
pub fn with_open_question(mut bubble: PetBubble, question: &crate::answers::OpenQuestion) -> PetBubble {
    bubble.question_id = Some(question.id.clone());
    if bubble.body.trim().is_empty() {
        bubble.body = question.text().unwrap_or_default().to_string();
    }
    bubble
}

/// A bubble for a notification an app window asked to show. `outcome` is
/// the event's, passed on by the window.
pub fn bubble_from_request(kind: &str, notification_id: Option<&str>, session_id: Option<&str>, title: &str, body: &str, outcome: Option<&str>) -> PetBubble {
    PetBubble {
        // Backend notifications always carry an id; without one, the text
        // stands in so a repeat is still shown once.
        id: notification_id.map(str::to_string).unwrap_or_else(|| format!("{kind}\n{title}\n{body}")),
        kind: kind.to_string(),
        tone: bubble_tone(kind, outcome, title),
        session_id: session_id.map(str::to_string),
        title: display_title(kind, title),
        body: body.to_string(),
        question_id: None,
    }
}
