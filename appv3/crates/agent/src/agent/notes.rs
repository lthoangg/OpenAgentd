//! The hidden notes the agent loop adds to a run: a user message the model
//! reads and the transcript hides, telling it what went wrong with its last
//! reply or what the run needs from it.

use appv3_providers::{ChatMessage, MessageMeta};
use serde_json::{json, Map, Value};

/// Hidden notes after a reply hit `max_tokens`, with and without a tool call.
pub const TRUNCATED_TOOL_CALL_NOTICE: &str = "Error: Your tool call was truncated and could not be executed because you exceeded the maximum output token limit (max_tokens). Retry in smaller steps, for example several smaller `patch` calls instead of one large one.";
pub const TRUNCATED_REPLY_NOTICE: &str =
    "Error: Your response was cut off because you exceeded the maximum output token limit (max_tokens). Please continue your response from where you left off.";
/// A tool call that streaming could not assemble: its name or JSON arguments
/// were incomplete. Reasoning alone is not an answer, so this goes back to the
/// model as a hidden note and the turn continues.
pub const DROPPED_TOOL_CALL_NOTICE: &str = "Error: Your tool call could not be executed because it was incomplete or its arguments were not valid JSON. Retry the call with a tool name and complete, valid JSON arguments.";
/// A reply that ended inside its thinking: no answer and no tool call. The
/// reply stays out of the history, so resending the request unchanged would
/// get the same reply.
pub const THINKING_ONLY_NOTICE: &str = "Your last reply ended inside your thinking, with no answer and no tool call. Continue: call a tool or give your answer.";

/// [`DROPPED_TOOL_CALL_NOTICE`] with what streaming found wrong in each call
/// whose arguments were not JSON: the tool and serde's message (line and
/// column), so the model fixes that spot. The arguments themselves are not
/// repeated; a model that resent one long call unchanged is told to split it.
pub(super) fn dropped_tool_call_note(extra: Option<&Map<String, Value>>) -> String {
    let dropped = extra.and_then(|e| e.get("dropped_tool_calls")).and_then(Value::as_array).into_iter().flatten();
    let mut note = DROPPED_TOOL_CALL_NOTICE.to_string();
    let mut bad_json = false;
    for call in dropped.filter(|d| d.get("reason").and_then(Value::as_str) == Some("bad_json")) {
        let (Some(name), Some(error)) = (call.get("name").and_then(Value::as_str), call.get("error").and_then(Value::as_str)) else { continue };
        note.push_str(&format!("\n- `{name}`: the arguments are not valid JSON ({error})."));
        bad_json = true;
    }
    if bad_json {
        note.push_str("\nIf the call is long, send a smaller edit: one file or one hunk per call, then continue with the next.");
    }
    note
}

/// A user message the model reads and the transcript hides: a note from the
/// loop itself, with any extra marker keys.
pub(super) fn hidden_note(content: &str, markers: &[&str]) -> ChatMessage {
    let mut e = Map::from_iter([("hidden_from_user".to_string(), json!(true))]);
    for m in markers {
        e.insert((*m).to_string(), json!(true));
    }
    ChatMessage::User { content: Some(content.to_string()), parts: None, meta: MessageMeta { extra: Some(e), ..MessageMeta::default() } }
}

/// A user-role message the runtime sent, not a request: a background
/// command's report, a goal's next step or a restart note. A turn it starts
/// may end on an empty reply, when the model has nothing to add.
pub(super) fn is_system_report(m: &ChatMessage) -> bool {
    let ChatMessage::User { meta, .. } = m else { return false };
    let Some(extra) = meta.extra.as_ref() else { return false };
    let set = |k: &str| extra.get(k).is_some_and(|v| !v.is_null());
    extra.get("from_agent").and_then(Value::as_str) == Some(crate::background_commands::SENDER) || set("goal_turn") || set(crate::restart_resume::NOTE_KEY)
}
