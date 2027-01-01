//! The history as the model reads it. Applied to every request and never
//! stored, so the transcript keeps the plain text and the same history is
//! always sent as the same bytes (the prompt cache depends on it).

use appv3_providers::ChatMessage;
use std::collections::HashSet;

/// Follows the summary in what the model reads. Most compactions happen
/// mid-turn, where the agent resumes from the summary alone; without this a
/// bare `## Goal…` user message reads like a new request.
const SUMMARY_HANDOFF_NOTE: &str =
    "This summary replaces the earlier conversation; it is not a new message from the human. If the latest request is unfinished, continue from its next steps.";

/// Stands in for a tool result the summary covers.
pub(super) const FOLDED_RESULT: &str = "[This result is no longer in context; the conversation summary covers it. Run the call again if you need it.]";

/// `messages` (the visible ones, in order) as the model reads them: a summary
/// is framed as a handoff note, and a [`folded`] result says [`FOLDED_RESULT`].
pub fn for_model<'a>(messages: impl IntoIterator<Item = &'a ChatMessage>) -> Vec<ChatMessage> {
    let messages: Vec<&ChatMessage> = messages.into_iter().collect();
    let folded = folded(&messages);
    messages.into_iter().zip(folded).map(|(m, folded)| if folded { without_result(m) } else { framed(m) }).collect()
}

/// Which of `messages` (the visible ones, in order) are tool results the
/// newest summary covers. One is still visible only because its reply also
/// loaded a skill: compaction keeps that reply for the skill's text, and a
/// provider refuses a reply when one of its calls has no result.
pub fn folded(messages: &[&ChatMessage]) -> Vec<bool> {
    let summary = messages.iter().rposition(|m| m.meta().is_summary()).unwrap_or(0);
    let mut skills: HashSet<&str> = HashSet::new();
    for m in &messages[..summary] {
        if let ChatMessage::Assistant(a) = m {
            skills.extend(a.tool_calls.iter().flatten().filter(|t| t.function.name == "skill").map(|t| t.id.as_str()));
        }
    }
    messages.iter().enumerate().map(|(i, m)| i < summary && matches!(m, ChatMessage::Tool { tool_call_id, .. } if !skills.contains(tool_call_id.as_str()))).collect()
}

fn without_result(m: &ChatMessage) -> ChatMessage {
    let ChatMessage::Tool { tool_call_id, name, meta, .. } = m else { return m.clone() };
    ChatMessage::Tool { content: Some(FOLDED_RESULT.into()), tool_call_id: tool_call_id.clone(), name: name.clone(), parts: None, meta: meta.clone() }
}

fn framed(m: &ChatMessage) -> ChatMessage {
    let mut out = m.clone();
    if m.meta().is_summary() {
        if let ChatMessage::User { content: Some(text), .. } = &m {
            out.set_content(Some(format!("<conversation_summary>\n{text}\n</conversation_summary>\n{SUMMARY_HANDOFF_NOTE}")));
        }
    }
    out
}
