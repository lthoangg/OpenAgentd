//! A run through this install's running server: the message goes to
//! `POST /api/agent/chat` and the turn is followed on its event stream.

use super::input::File;
use super::Started;
use crate::client::Client;
use crate::ui::hinted;
use anyhow::{anyhow, Result};
use reqwest::multipart::{Form, Part};
use serde_json::Value;
use std::sync::Mutex;
use std::time::Duration;

/// The message a run sends, wherever it runs.
pub struct Message<'a> {
    pub workspace: &'a str,
    pub session_id: &'a str,
    pub prompt: &'a str,
    pub files: &'a [File],
    pub model: Option<&'a str>,
    pub thinking: Option<&'a str>,
}

pub struct Remote {
    client: Client,
    workspace: String,
    /// The id of the message this run sent.
    message_id: Mutex<Option<String>>,
}

fn text(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

/// The lead's replies after the message `message_id` in a history page (all
/// of the page's replies after its last prompt when the message is not on it).
pub fn replies_after(history: &Value, message_id: Option<&str>) -> String {
    let messages = history.get("lead").unwrap_or(history).get("messages").and_then(Value::as_array).cloned().unwrap_or_default();
    let start = message_id
        .and_then(|mid| messages.iter().position(|m| m.get("id").and_then(Value::as_str) == Some(mid)))
        .or_else(|| messages.iter().rposition(|m| m.get("role").and_then(Value::as_str) == Some("user") && m.get("kind").and_then(Value::as_str).is_none_or(|k| k == "chat")))
        .map_or(0, |i| i + 1);
    messages[start.min(messages.len())..]
        .iter()
        .filter(|m| m.get("role").and_then(Value::as_str) == Some("assistant") && m.get("kind").and_then(Value::as_str).is_none_or(|k| k == "chat"))
        .filter_map(|m| text(m, "content"))
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn is_reply(m: &Value) -> bool {
    m.get("role").and_then(Value::as_str) == Some("assistant") && m.get("kind").and_then(Value::as_str).is_none_or(|k| k == "chat")
}

/// The id of the newest reply in `messages` (oldest first).
pub fn newest_reply(messages: &[Value]) -> Option<String> {
    messages.iter().rev().find(|m| is_reply(m)).and_then(|m| text(m, "id"))
}

/// The replies in `messages` (oldest first) after the message `mark` (all of
/// them when it is `None`, or older than the page).
pub fn replies_since(messages: &[Value], mark: Option<&str>) -> String {
    let start = mark.and_then(|id| position(messages, id)).map_or(0, |i| i + 1);
    messages[start..].iter().filter(|m| is_reply(m)).filter_map(|m| text(m, "content")).collect::<Vec<_>>().join("\n\n")
}

/// [`replies_since`] `mark` that come before the message `next`; none when
/// `next` is not on the page.
pub fn replies_between(messages: &[Value], mark: Option<&str>, next: &str) -> String {
    let end = position(messages, next).unwrap_or(0);
    replies_since(&messages[..end], mark)
}

fn position(messages: &[Value], id: &str) -> Option<usize> {
    messages.iter().position(|m| m.get("id").and_then(Value::as_str) == Some(id))
}

/// The replies from message `first` to message `last` that come before what
/// `streamed` shows. The server drops a step from the stream's replay once it
/// is saved, so a stream joined late lacks the turn's first steps. None when
/// `streamed` is not the end of these replies.
pub fn replies_not_streamed(messages: &[Value], first: &str, last: &str, streamed: &str) -> String {
    let Some(end) = position(messages, last) else { return String::new() };
    let start = position(messages, first).unwrap_or(0).min(end);
    let replies: Vec<String> = messages[start..=end].iter().filter(|m| is_reply(m)).filter_map(|m| text(m, "content")).collect();
    // The stream and the history separate steps differently.
    let letters = |s: &str| s.chars().filter(|c| !c.is_whitespace()).collect::<String>();
    let streamed = letters(streamed);
    let missed = (0..=replies.len()).find(|&n| letters(&replies[n..].concat()) == streamed).unwrap_or(0);
    replies[..missed].join("\n\n")
}

impl Remote {
    pub fn new(client: Client, workspace: String) -> Remote {
        Remote { client, workspace, message_id: Mutex::new(None) }
    }

    pub async fn start(&self, m: &Message<'_>) -> Result<Started> {
        let mut form =
            Form::new().text("message", m.prompt.to_string()).text("workspace", m.workspace.to_string()).text("session_id", m.session_id.to_string()).text("one_shot_run", "true");
        if let Some(model) = m.model {
            form = form.text("model", model.to_string());
        }
        if let Some(thinking) = m.thinking {
            form = form.text("thinking_level", thinking.to_string());
        }
        for f in m.files {
            form = form.part("files", Part::bytes(f.data.clone()).file_name(f.name.clone()));
        }
        let answer = self.client.post_form("/api/agent/chat", form).await?;
        let session_id = text(&answer, "session_id").ok_or_else(|| anyhow!("the server did not say which session it started"))?;
        let message_id = text(&answer, "message_id");
        if text(&answer, "status").as_deref() == Some("queued") {
            if let Some(mid) = &message_id {
                let _ = self.client.delete(&format!("/api/agent/sessions/{session_id}/queued-messages/{mid}")).await;
            }
            return Err(hinted("this session is busy with another turn", "wait for it to end, or leave out --continue/--session to start a new session"));
        }
        *self.message_id.lock().unwrap() = message_id.clone();
        let events: super::Events = Box::pin(self.client.events(&format!("/api/agent/{session_id}/stream")).await?);
        let lead = self.client.get(&format!("/api/agent/sessions/{session_id}")).await.ok().and_then(|s| text(&s, "agent_name")).into_iter().collect();
        Ok(Started { session_id, message_id, events, lead })
    }

    pub async fn interrupt(&self, session_id: &str) {
        let form = Form::new().text("interrupt", "true").text("session_id", session_id.to_string()).text("workspace", self.workspace.clone());
        if let Err(e) = self.client.post_form("/api/agent/chat", form).await {
            tracing::warn!("run_interrupt_failed session_id={session_id} error={e:#}");
        }
    }

    pub async fn delete(&self, session_id: &str) -> Result<()> {
        self.client.delete(&format!("/api/agent/sessions/{session_id}")).await.map(drop)
    }

    /// `(a turn runs, the session will run again by itself)`: the second
    /// also holds while it waits for a background command (or a session it
    /// sent work to) whose report starts its next turn, and while a turn is
    /// still closing, since one queued meanwhile starts then.
    pub async fn state(&self, session_id: &str) -> Result<(bool, bool)> {
        let s = self.session(session_id).await?;
        let running = s.get("running").and_then(Value::as_bool).unwrap_or(false);
        let owes = running || matches!(s.get("activity").and_then(Value::as_str), Some("working" | "waiting")) || s.get("turn_closing").and_then(Value::as_bool) == Some(true);
        Ok((running, owes))
    }

    async fn session(&self, session_id: &str) -> Result<Value> {
        self.client.get(&format!("/api/agent/sessions/{session_id}")).await
    }

    /// The lead's newest messages, oldest first.
    pub async fn messages(&self, session_id: &str) -> Result<Vec<Value>> {
        let s = self.session(session_id).await?;
        Ok(s.get("messages").and_then(Value::as_array).cloned().unwrap_or_default())
    }

    /// The events of the turn running now, if one runs.
    pub async fn attach(&self, session_id: &str) -> Result<Option<super::Events>> {
        if !self.state(session_id).await?.0 {
            return Ok(None);
        }
        Ok(Some(Box::pin(self.client.events(&format!("/api/agent/{session_id}/stream")).await?)))
    }

    /// Waits for the turn to end and reads its reply from the history, with
    /// the id of the newest one read; `None` when `deadline` passes first.
    pub async fn settle(&self, session_id: &str, deadline: Option<tokio::time::Instant>) -> Result<Option<(String, Option<String>)>> {
        loop {
            let s = self.client.get(&format!("/api/agent/sessions/{session_id}")).await?;
            if !s.get("running").and_then(Value::as_bool).unwrap_or(false) {
                break;
            }
            if deadline.is_some_and(|d| tokio::time::Instant::now() >= d) {
                return Ok(None);
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
        let history = self.client.get(&format!("/api/agent/{session_id}/history")).await?;
        let mid = self.message_id.lock().unwrap().clone();
        let newest = history.get("lead").unwrap_or(&history).get("messages").and_then(Value::as_array).and_then(|m| newest_reply(m));
        Ok(Some((replies_after(&history, mid.as_deref()), newest)))
    }
}

#[cfg(test)]
mod tests {
    use super::replies_after;
    use serde_json::json;

    #[test]
    fn the_reply_is_what_the_lead_said_after_the_runs_message() {
        let history = json!({"lead": {"messages": [
            {"id": "a", "role": "user", "content": "old"},
            {"id": "b", "role": "assistant", "content": "old reply"},
            {"id": "c", "role": "user", "content": "new"},
            {"id": "d", "role": "assistant", "content": "Looking.", "tool_calls": []},
            {"id": "e", "role": "tool", "content": "x"},
            {"id": "f", "role": "assistant", "kind": "summary", "content": "summary"},
            {"id": "g", "role": "assistant", "content": "Done."},
        ]}});
        assert_eq!(replies_after(&history, Some("c")), "Looking.\n\nDone.");
        assert_eq!(replies_after(&history, Some("gone")), "Looking.\n\nDone.", "falls back to the last prompt");
    }
}
