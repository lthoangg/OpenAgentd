//! Row ⇄ runtime message conversion and LLM-window loading, including typed
//! message saves and `heal_orphaned_tool_calls`.

use anyhow::Result;
use appv3_db::{self as db, DbPool, NewMessage, SessionMessage};
use appv3_providers::{AssistantMessage, ChatMessage, ContentBlock, EncryptedReasoningItem, MessageMeta, ToolCall};
use serde_json::{json, Map, Value};
use std::collections::HashSet;

mod handoff;
pub use handoff::ClientSurface;

pub const INTERRUPTED_TOOL_RESULT: &str = "Tool execution was interrupted before a result could be recorded.";

fn meta_from_row(row: &SessionMessage) -> MessageMeta {
    let extra = match row.extra_json() {
        Some(Value::Object(m)) => Some(m),
        _ => None,
    };
    MessageMeta { exclude_from_context: false, kind: row.kind.clone(), pinned: row.pinned, extra, db_id: Some(db::codec::api_uuid(&row.id)) }
}

fn parse_parts(v: Option<Value>) -> Option<Vec<ContentBlock>> {
    let Value::Array(arr) = v? else { return None };
    Some(arr.into_iter().filter_map(|p| serde_json::from_value(p).ok()).collect())
}

/// Chat message from a DB row. Takes the row so its text moves into the
/// message instead of being copied.
pub fn message_from_row(row: SessionMessage) -> Option<ChatMessage> {
    let mut meta = meta_from_row(&row);
    Some(match row.role.as_str() {
        "system" => ChatMessage::System { content: row.content, meta },
        "user" => ChatMessage::User { content: row.content, parts: None, meta },
        "assistant" => {
            let empty = Map::new();
            let extra = meta.extra.as_ref().unwrap_or(&empty);
            let signature = extra.get("reasoning_signature").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
            let redacted = extra.get("redacted_thinking_blocks").and_then(|v| v.as_array()).filter(|a| !a.is_empty()).cloned();
            let raw = extra.get("raw_content_blocks").and_then(|v| v.as_array()).filter(|a| !a.is_empty()).cloned();
            let mut items: Option<Vec<EncryptedReasoningItem>> = extra
                .get("reasoning_items")
                .and_then(|v| v.as_array())
                .filter(|a| !a.is_empty())
                .map(|a| a.iter().filter_map(|i| serde_json::from_value(i.clone()).ok()).collect());
            if items.is_none() {
                if let Some(enc) = extra.get("reasoning_encrypted_content").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    let id = extra.get("reasoning_item_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
                    let summary = match &row.reasoning_content {
                        Some(r) if !r.is_empty() => {
                            vec![json!({"type": "summary_text", "text": r})]
                        }
                        _ => vec![],
                    };
                    items = Some(vec![EncryptedReasoningItem { id, summary, encrypted_content: enc.to_string() }]);
                }
            }
            // Read straight from the stored text: a stored value that is not a list of calls reads as none.
            let tool_calls: Option<Vec<ToolCall>> = row.tool_calls.as_deref().and_then(|raw| serde_json::from_str::<Vec<ToolCall>>(raw).ok());
            ChatMessage::Assistant(AssistantMessage {
                content: row.content,
                reasoning_content: row.reasoning_content,
                reasoning_signature: signature,
                redacted_thinking_blocks: redacted,
                raw_content_blocks: raw,
                reasoning_items: items,
                tool_calls,
                agent_id: None,
                agent_name: None,
                meta,
            })
        }
        "tool" => {
            // `parts` (image data) lives on the message only; saving writes
            // it back into `extra` (`to_new_message`).
            let parts = parse_parts(meta.extra.as_mut().and_then(|e| e.shift_remove("parts")));
            ChatMessage::Tool { content: row.content, tool_call_id: row.tool_call_id.unwrap_or_default(), name: row.name, parts, meta }
        }
        other => {
            tracing::warn!("deserialize_skip_unknown_role session_id={} message_id={} role={}", row.session_id, row.id, other);
            return None;
        }
    })
}

/// `deserialize_messages`.
pub fn deserialize_messages(rows: Vec<SessionMessage>, sanitize_tool_pairs: bool) -> Vec<ChatMessage> {
    let mut result: Vec<ChatMessage> = rows.into_iter().filter_map(message_from_row).collect();
    let mut bad: HashSet<String> = HashSet::new();
    for msg in result.iter_mut() {
        if let ChatMessage::Assistant(a) = msg {
            if let Some(tcs) = &mut a.tool_calls {
                // Checked without building a value (`IgnoredAny`): every
                // call of the history passes through here on every turn.
                let before = tcs.len();
                tcs.retain(|tc| {
                    let ok = serde_json::from_str::<serde::de::IgnoredAny>(&tc.function.arguments).is_ok();
                    if !ok {
                        bad.insert(tc.id.clone());
                    }
                    ok
                });
                if tcs.len() != before && tcs.is_empty() {
                    a.tool_calls = None;
                }
            }
        }
    }
    if !bad.is_empty() {
        result.retain(|m| !matches!(m, ChatMessage::Tool { tool_call_id, .. } if bad.contains(tool_call_id)));
    }
    if sanitize_tool_pairs {
        result = sanitize_tool_message_pairs(result);
    }
    result
}

/// `sanitize_tool_message_pairs`. Decides per message first, then moves the
/// kept ones, so the history is not copied.
pub fn sanitize_tool_message_pairs(messages: Vec<ChatMessage>) -> Vec<ChatMessage> {
    enum Keep {
        Yes,
        No,
        WithoutToolCalls,
    }
    let mut keep = Vec::with_capacity(messages.len());
    let mut expected: HashSet<String> = HashSet::new();
    for idx in 0..messages.len() {
        keep.push(match &messages[idx] {
            ChatMessage::Assistant(a) => {
                expected.clear();
                match &a.tool_calls {
                    None => Keep::Yes,
                    Some(tcs) if tcs.is_empty() => Keep::Yes,
                    Some(tcs) => {
                        let ids: HashSet<String> = tcs.iter().filter(|t| !t.id.is_empty()).map(|t| t.id.clone()).collect();
                        let mut following = HashSet::new();
                        for m in &messages[idx + 1..] {
                            match m {
                                ChatMessage::Tool { tool_call_id, .. } => {
                                    if !tool_call_id.is_empty() {
                                        following.insert(tool_call_id.as_str());
                                    }
                                }
                                _ => break,
                            }
                        }
                        if !ids.is_empty() && ids.iter().all(|id| following.contains(id.as_str())) {
                            expected = ids;
                            Keep::Yes
                        } else if !a.content.as_deref().unwrap_or("").is_empty() {
                            Keep::WithoutToolCalls
                        } else {
                            Keep::No
                        }
                    }
                }
            }
            ChatMessage::Tool { tool_call_id, .. } => {
                if !tool_call_id.is_empty() && expected.remove(tool_call_id) {
                    Keep::Yes
                } else {
                    Keep::No
                }
            }
            _ => {
                expected.clear();
                Keep::Yes
            }
        });
    }
    messages
        .into_iter()
        .zip(keep)
        .filter_map(|(m, k)| match (k, m) {
            (Keep::Yes, m) => Some(m),
            (Keep::No, _) => None,
            (Keep::WithoutToolCalls, ChatMessage::Assistant(mut a)) => {
                a.tool_calls = None;
                Some(ChatMessage::Assistant(a))
            }
            (Keep::WithoutToolCalls, m) => Some(m),
        })
        .collect()
}

/// Attachment hint blocks for a user message.
fn attachment_hint_parts(message: &str, attachments: &[Value]) -> Vec<ContentBlock> {
    let mut parts = Vec::new();
    for att in attachments {
        let category = att.get("category").and_then(|v| v.as_str()).unwrap_or("file");
        let original = att.get("original_name").and_then(|v| v.as_str()).or_else(|| att.get("filename").and_then(|v| v.as_str())).unwrap_or("file");
        let filename = att.get("filename").and_then(|v| v.as_str()).unwrap_or("");
        let hint = if filename.is_empty() { original.to_string() } else { format!("./uploads/{filename}") };
        parts.push(ContentBlock::text(format!("[Attached {category}: {original} — available at {hint}]")));
    }
    parts.push(ContentBlock::text(message));
    parts
}

/// `apply_llm_content_overrides`.
pub fn apply_llm_content_overrides(messages: Vec<ChatMessage>) -> Vec<ChatMessage> {
    with_handoffs(messages, handoff::Handoff::default())
}

fn with_handoffs(messages: Vec<ChatMessage>, mut handoff: handoff::Handoff) -> Vec<ChatMessage> {
    let mut out = Vec::with_capacity(messages.len());
    for mut msg in messages {
        if let ChatMessage::User { content, parts, meta } = &mut msg {
            if let Some(extra) = meta.extra.as_ref() {
                let truthy = |k: &str| extra.get(k).map(crate::util::truthy).unwrap_or(false);
                // An attachment's text row is replaced by the hint below; a
                // queued message's @-mention context and the skill it ran are read.
                if truthy("attachment_for_message_id") && !truthy("mention_context") && !extra.contains_key(crate::skills::invocation::SKILL_LOAD_EXTRA) {
                    continue;
                }
                if let Some(Value::Array(atts)) = extra.get("attachments") {
                    if !atts.is_empty() {
                        *parts = Some(attachment_hint_parts(content.as_deref().unwrap_or(""), atts));
                    }
                }
                if let Some(header) = workspace_message_header(extra) {
                    let c = content.clone().unwrap_or_default();
                    *content = Some(format!("{header}\n{c}"));
                } else if let Some(from) = extra.get("from_agent").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    let c = content.clone().unwrap_or_default();
                    if from != "user" && !c.starts_with(&format!("[{from}")) {
                        *content = Some(format!("[{from}]:\n{c}"));
                    }
                }
            }
        }
        let note = handoff.observe(&msg);
        out.push(msg);
        out.extend(note);
    }
    out
}

/// The model-only header for a message from another workspace
/// (`sent_from`) or a reply to one (`reply_from`); the UI shows a chip.
fn workspace_message_header(extra: &serde_json::Map<String, Value>) -> Option<String> {
    let s = |o: &serde_json::Map<String, Value>, k: &str| o.get(k).and_then(Value::as_str).unwrap_or("").to_string();
    if let Some(Value::Object(r)) = extra.get("reply_from") {
        let status = s(r, "status");
        let what = if status == "completed" { "Reply" } else { "Status update" };
        // Replies saved since the team merge name the delegate by its handle.
        let who = match s(r, "handle") {
            h if h.is_empty() => "the agent".to_string(),
            h => h,
        };
        return Some(format!("[{what} from {who} in workspace '{}' ({}), session {}, status {status}]:", s(r, "workspace_name"), s(r, "workspace"), s(r, "session_id")));
    }
    let Some(Value::Object(f)) = extra.get("sent_from") else { return None };
    let reply = f.get("reply").is_some_and(crate::util::truthy);
    // Requests saved since v3.50.0 (`v: 2`) also say how to get a decision,
    // and since `v: 3` when the reply goes out; older rows keep their text,
    // so their sessions keep their prompt cache. Since `v: 4` the text says
    // "the human", as all model-facing text does.
    let v = f.get("v").and_then(Value::as_i64).unwrap_or(1);
    let person = if v >= 4 { "human" } else { "user" };
    let tail = match (reply, v) {
        (true, ..=1) => "Your final answer is delivered back to it automatically, so end with a self-contained summary; do not call `workspace` to reply.".to_string(),
        (true, 2) => format!("The {person} is not following this session: if you need a decision, end with the question as your final answer, and that agent answers with a follow-up here. Your final answer is delivered back to it automatically, so otherwise end with a self-contained summary; do not call `team` to reply."),
        (true, _) => format!("The {person} is not following this session: if you need a decision, end with the question as your final answer, and that agent answers with a follow-up here. Your final answer is delivered back to it automatically, so otherwise end with a self-contained summary; do not call `team` to reply. It goes out once nothing you wait for still runs (a background command with wait=true, an agent you started): you may end a turn while one runs, and the turn its result starts answers."),
        (false, ..=1) => "No reply is expected.".to_string(),
        (false, _) => format!("No reply is expected. The {person} is not following this session: decide on reasonable assumptions and state them in your answer."),
    };
    // The request that started a copy of its sender (`team`) says what the
    // copy is; the copy's prompt is its sender's, so this is the only place.
    if let Some(start) = f.get("start").and_then(Value::as_str) {
        let who = match start {
            "fork" => format!("You are a fork of the conversation above: the agent in session {} started you to do one task, the message below, while it goes on with its own work. From here on, work only on that task.", s(f, "session_id")),
            _ => format!(
                "You are a copy of the agent in workspace '{}' ({}), session {}, started to do one task for it: the message below. You did not see its conversation, so this message is all you know.",
                s(f, "workspace_name"),
                s(f, "workspace"),
                s(f, "session_id")
            ),
        };
        let edits =
            " Other agents may be changing this checkout: edit only what your task covers, and when a build or test fails in code you did not touch, say so instead of fixing it.";
        return Some(format!(
            "[{who} {tail} Lead with the result and cite path:line instead of pasting large blocks: it receives at most {} characters.{edits}]",
            appv3_core::pystr::thousands(crate::delegation::engine::MAX_REPORT_CHARS)
        ));
    }
    // Written once when the request is saved, so a row renders the same forever.
    let stopped = if f.get("stopped_turn").is_some_and(crate::util::truthy) { " It stopped your previous turn to send this." } else { "" };
    Some(format!(
        "[Message from the agent in workspace '{}' ({}), session {}.{stopped} Its files are readable by absolute path. {tail}]",
        s(f, "workspace_name"),
        s(f, "workspace"),
        s(f, "session_id")
    ))
}

/// Whether `m` is a prompt the user wrote, as opposed to a user-role message
/// the runtime or another agent added: a hidden note (plan edits, goal
/// rules, a cut-off notice), a goal turn's reminder, an
/// @-mention's context, or a subagent's or workspace reply. A request from
/// another workspace's agent counts: it is what that session was started
/// for. Matches the database's `PROMPT` and the web's `isPromptMessage`.
pub fn is_user_prompt(m: &ChatMessage) -> bool {
    let ChatMessage::User { meta, .. } = m else { return false };
    if meta.kind != db::kind::CHAT {
        return false;
    }
    let Some(extra) = meta.extra.as_ref() else { return true };
    let set = |k: &str| extra.get(k).is_some_and(|v| !v.is_null());
    let agent = |v: Option<&Value>| v.and_then(Value::as_str).is_some_and(|s| !s.is_empty() && s != "user");
    let routing = extra.get("routing");
    let truthy = |k: &str| extra.get(k).map(crate::util::truthy).unwrap_or(false);
    !(truthy("hidden_from_user")
        || set("goal_turn")
        || set(crate::restart_resume::NOTE_KEY)
        || set("attachment_for_message_id")
        || agent(extra.get("from_agent"))
        || agent(routing.and_then(|r| r.get("from_agent")))
        || extra.get("from_agents").and_then(|a| a.get(0)).is_some()
        || routing.and_then(|r| r.get("from_agents")).and_then(|a| a.get(0)).is_some())
}

/// The agent that sent request `m`; `None` when the person using the app
/// wrote it.
pub fn assigned_by(m: &ChatMessage) -> Option<String> {
    let from = m.meta().extra.as_ref()?.get("sent_from")?.as_object()?;
    let s = |k: &str| from.get(k).and_then(Value::as_str).unwrap_or_default();
    Some(format!("the agent in workspace '{}', session {}", s("workspace_name"), s("session_id")))
}

/// The text of a user message without the model-only header
/// [`apply_llm_content_overrides`] put before it.
pub fn prompt_text(m: &ChatMessage) -> Option<&str> {
    let ChatMessage::User { content: Some(c), meta, .. } = m else { return None };
    let Some(extra) = meta.extra.as_ref() else { return Some(c) };
    let header = workspace_message_header(extra).or_else(|| extra.get("from_agent").and_then(Value::as_str).filter(|f| !f.is_empty() && *f != "user").map(|f| format!("[{f}]:")));
    Some(header.and_then(|h| c.strip_prefix(h.as_str())).and_then(|rest| rest.strip_prefix('\n')).unwrap_or(c))
}

/// `get_messages_for_llm`.
pub async fn get_messages_for_llm(pool: &DbPool, session_id: &str) -> Result<Vec<ChatMessage>> {
    let started = std::time::Instant::now();
    let rows = db::llm_window_rows(pool, session_id, true).await?;
    let rows_count = rows.len();
    let handoff = match rows.iter().find(|r| r.kind == db::kind::SUMMARY) {
        Some(summary) => handoff::Handoff::before(pool, summary).await?,
        None => handoff::Handoff::default(),
    };
    let messages = window_messages(rows, handoff);
    tracing::debug!("llm_window_loaded session_id={} rows={} elapsed_ms={}", session_id, rows_count, started.elapsed().as_millis());
    Ok(messages)
}

/// The LLM window's rows as messages. A reply saved before the window's
/// summary keeps its text but not:
/// - its signed thinking: Anthropic binds that to the conversation the
///   summary replaced, and rejects it once sent after the summary ("bound to
///   a different conversation");
/// - its usage: read as the size of the context, it is the size from before
///   the summary, and started another one on the next turn.
fn window_messages(rows: Vec<SessionMessage>, handoff: handoff::Handoff) -> Vec<ChatMessage> {
    // `created_at` is the fixed-width `dt_db` form: text order is time order.
    let summarized_at = rows.iter().filter(|r| r.kind == db::kind::SUMMARY).map(|r| r.created_at.clone()).max();
    let stale: HashSet<String> = match &summarized_at {
        Some(at) => rows.iter().filter(|r| r.role == "assistant" && r.created_at < *at).map(|r| db::codec::api_uuid(&r.id)).collect(),
        None => HashSet::new(),
    };
    let mut messages = with_handoffs(deserialize_messages(rows, true), handoff);
    for m in messages.iter_mut() {
        if let ChatMessage::Assistant(a) = m {
            if a.meta.db_id.as_ref().is_some_and(|id| stale.contains(id)) {
                a.drop_signed_thinking();
                if let Some(extra) = &mut a.meta.extra {
                    extra.shift_remove("usage");
                }
            }
        }
    }
    messages
}

/// Rows → runtime messages without the pair sanitiser (queued injection).
pub fn rows_to_llm_messages(rows: Vec<SessionMessage>) -> Vec<ChatMessage> {
    apply_llm_content_overrides(deserialize_messages(rows, false))
}

/// Already promoted rows must reach the agent even if the context lookup fails.
pub(crate) async fn steer_messages(pool: &DbPool, rows: Vec<SessionMessage>) -> Vec<ChatMessage> {
    let Some(first) = rows.first() else { return Vec::new() };
    let handoff = handoff::Handoff::before(pool, first).await.unwrap_or_else(|error| {
        tracing::warn!(%error, "steer_handoff_lookup_failed");
        handoff::Handoff::default()
    });
    with_handoffs(deserialize_messages(rows, false), handoff)
}

// ── Persistence (typed save_message) ─────────────────────────────────────────

pub fn tool_call_dump(tc: &ToolCall) -> Value {
    json!({
        "id": tc.id,
        "type": tc.kind,
        "function": {
            "name": tc.function.name,
            "arguments": tc.function.arguments,
            "thought": tc.function.thought,
            "thought_signature": tc.function.thought_signature,
        }
    })
}

pub fn content_block_dump(b: &ContentBlock) -> Value {
    match b {
        ContentBlock::Text { text } => json!({"type": "text", "text": text}),
        ContentBlock::ImageUrl { url, media_type, detail } => {
            json!({"type": "image_url", "url": url, "media_type": media_type, "detail": detail})
        }
        ContentBlock::ImageData { data, media_type } => {
            json!({"type": "image_data", "data": data, "media_type": media_type})
        }
        ContentBlock::MediaFile { path, media_type } => json!({"type": "media_file", "path": path, "media_type": media_type}),
    }
}

/// Build the `NewMessage` that saving `message` writes.
pub fn to_new_message(msg: &ChatMessage) -> NewMessage {
    let meta = msg.meta();
    let mut extra: Map<String, Value> = meta.extra.clone().unwrap_or_default();
    let mut nm = NewMessage { role: msg.role().to_string(), content: msg.content().map(String::from), ..Default::default() };
    match msg {
        ChatMessage::Assistant(a) => {
            nm.reasoning_content = a.reasoning_content.clone();
            if let Some(tcs) = a.tool_calls.as_ref().filter(|t| !t.is_empty()) {
                nm.tool_calls = Some(Value::Array(tcs.iter().map(tool_call_dump).collect()));
            }
        }
        ChatMessage::Tool { tool_call_id, name, parts, .. } => {
            nm.tool_call_id = Some(tool_call_id.clone());
            nm.name = name.clone();
            if let Some(p) = parts.as_ref().filter(|p| !p.is_empty()) {
                extra.insert("parts".into(), Value::Array(p.iter().map(content_block_dump).collect()));
            }
        }
        _ => {}
    }
    nm.extra = if extra.is_empty() { None } else { Some(extra) };
    nm
}

// ── heal_orphaned_tool_calls ─────────────────────────────────────────────────

/// Insert synthetic tool rows for unmatched tool_calls in the LLM window.
pub async fn heal_orphaned_tool_calls(pool: &DbPool, session_id: &str) -> Result<usize> {
    heal_orphaned_tool_calls_with(pool, session_id, INTERRUPTED_TOOL_RESULT).await
}

/// [`heal_orphaned_tool_calls`] with `result` as each synthetic tool result.
pub async fn heal_orphaned_tool_calls_with(pool: &DbPool, session_id: &str, result: &str) -> Result<usize> {
    let rows = db::llm_window_tool_pairs(pool, session_id).await?;
    let assistants: Vec<&db::ToolPairRow> =
        rows.iter().filter(|r| r.role == "assistant" && r.tool_calls_json().map(|t| t.as_array().map(|a| !a.is_empty()).unwrap_or(false)).unwrap_or(false)).collect();
    if assistants.is_empty() {
        return Ok(0);
    }
    let mut expected: HashSet<String> = HashSet::new();
    for r in &assistants {
        for tc in r.tool_calls_json().and_then(|v| v.as_array().cloned()).unwrap_or_default() {
            if let Some(id) = tc.get("id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                expected.insert(id.to_string());
            }
        }
    }
    if expected.is_empty() {
        return Ok(0);
    }
    let matched: HashSet<String> = rows.iter().filter(|r| r.role == "tool").filter_map(|r| r.tool_call_id.clone()).filter(|id| expected.contains(id)).collect();
    let mut healed = Vec::new();
    for r in assistants {
        let missing: Vec<Value> = r
            .tool_calls_json()
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
            .into_iter()
            .filter(|tc| !tc.get("id").and_then(|v| v.as_str()).map(|id| matched.contains(id)).unwrap_or(false))
            .collect();
        if missing.is_empty() {
            continue;
        }
        let next: Option<i64> =
            sqlx::query_scalar("SELECT MIN(seq) FROM session_messages WHERE session_id = ? AND seq > ?").bind(&r.session_id).bind(r.seq).fetch_one(pool).await?;
        let upper = next.unwrap_or(r.seq + 2 * db::SEQ_STEP);
        let mut anchor = r.seq;
        let created = db::codec::parse_dt(&r.created_at);
        for (i, tc) in missing.iter().enumerate() {
            let id = tc.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let name = tc.pointer("/function/name").and_then(|v| v.as_str()).unwrap_or("unknown").to_string();
            anchor = db::seq_between(anchor, upper).max(anchor);
            let created_at = created.map(|d| db::codec::dt_db(&(d + chrono::Duration::microseconds(i as i64 + 1))));
            db::save_message(pool, session_id, NewMessage { seq: Some(anchor), created_at, ..NewMessage::tool(id.clone(), name, result) }).await?;
            healed.push(id);
        }
    }
    if !healed.is_empty() {
        tracing::warn!("tool_call_orphans_healed session_id={} count={} ids=[{}]", session_id, healed.len(), healed.join(", "));
    }
    Ok(healed.len())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_strips_incomplete_pairs() {
        let mut a = AssistantMessage { content: Some("x".into()), ..Default::default() };
        a.tool_calls = Some(vec![ToolCall::new("1", "read", "{}"), ToolCall::new("2", "read", "{}")]);
        let msgs = vec![
            ChatMessage::user("hi"),
            ChatMessage::Assistant(a),
            ChatMessage::tool("1", Some("read".into()), "ok"),
            ChatMessage::user("next"),
            ChatMessage::tool("9", None, "orphan"),
        ];
        let out = sanitize_tool_message_pairs(msgs);
        assert_eq!(out.len(), 3);
        assert!(out[1].as_assistant().unwrap().tool_calls.is_none());
    }

    /// An image result is the bulk of a row; loading it into both `parts`
    /// and `meta.extra` doubled it in every copy of the history.
    #[test]
    fn tool_image_parts_load_once_and_save_back_unchanged() {
        let extra = json!({"duration_ms": 40, "parts": [{"type": "image_data", "data": "QUJD", "media_type": "image/png"}]});
        let row = SessionMessage {
            id: "0".repeat(32),
            session_id: "1".repeat(32),
            role: "tool".into(),
            content: Some("[Image: a.png]".into()),
            tool_call_id: Some("c1".into()),
            name: Some("read".into()),
            extra: Some(extra.to_string()),
            reasoning_content: None,
            tool_calls: None,
            created_at: "2026-01-01 00:00:00.000000".into(),
            seq: 1,
            kind: "chat".into(),
            pinned: false,
        };
        let msg = message_from_row(row).unwrap();
        let ChatMessage::Tool { parts, meta, .. } = &msg else { panic!("tool") };
        assert_eq!(parts.as_deref(), Some(&[ContentBlock::ImageData { data: "QUJD".into(), media_type: "image/png".into() }][..]));
        assert!(meta.extra.as_ref().unwrap().get("parts").is_none(), "{:?}", meta.extra);
        assert_eq!(Value::Object(to_new_message(&msg).extra.unwrap()), extra);
    }

    fn user_with(extra: Value) -> String {
        let mut m = ChatMessage::user("do it");
        if let ChatMessage::User { meta, .. } = &mut m {
            meta.extra = extra.as_object().cloned();
        }
        let out = apply_llm_content_overrides(vec![m]);
        match &out[0] {
            ChatMessage::User { content, .. } => content.clone().unwrap_or_default(),
            other => panic!("user: {other:?}"),
        }
    }

    fn row(id: char, role: &str, kind: &str, created_at: &str, extra: Value) -> SessionMessage {
        SessionMessage {
            id: id.to_string().repeat(32),
            session_id: "1".repeat(32),
            role: role.into(),
            content: Some(format!("{role} {id}")),
            tool_call_id: None,
            name: None,
            extra: Some(extra.to_string()),
            reasoning_content: (role == "assistant").then(|| "why".into()),
            tool_calls: None,
            created_at: created_at.into(),
            seq: 1,
            kind: kind.into(),
            pinned: false,
        }
    }

    /// A turn kept after our own summary was answered before the summary
    /// existed: Anthropic rejects its signed thinking ("bound to a different
    /// conversation"). A reply made after the summary keeps its thinking.
    #[test]
    fn replies_saved_before_the_summary_load_without_signed_thinking() {
        let signed = json!({"reasoning_signature": "sig", "raw_content_blocks": [{"type": "thinking", "thinking": "why", "signature": "sig"}, {"type": "text", "text": "x"}]});
        let rows = vec![
            row('a', "user", "summary", "2026-11-16 10:50:53.000000", json!({})),
            row('b', "assistant", "chat", "2026-11-16 10:40:00.000000", signed.clone()),
            row('c', "assistant", "chat", "2026-11-16 10:51:00.000000", signed),
        ];

        let out = window_messages(rows, handoff::Handoff::default());

        let kept = out[1].as_assistant().unwrap();
        assert_eq!(kept.reasoning_signature, None);
        assert_eq!(kept.raw_content_blocks.as_deref(), Some(&[json!({"type": "text", "text": "x"})][..]));
        let after = out[2].as_assistant().unwrap();
        assert_eq!(after.reasoning_signature.as_deref(), Some("sig"));
        assert_eq!(after.raw_content_blocks.as_ref().map(Vec::len), Some(2));
    }

    /// A reply that loaded a skill stays through the summary, and so do the
    /// last replies of a Chat session v4.6 or older summarised. Their usage is
    /// the context from before it: read as today's size, it started a second
    /// summary on the next turn.
    #[test]
    fn replies_saved_before_the_summary_load_without_their_context_size() {
        let used = |input: i64| json!({"usage": {"input": input}, "model": "m"});
        let rows = vec![
            row('a', "user", "summary", "2026-11-16 10:50:53.000000", json!({"usage": {"input": 400_000}})),
            row('b', "assistant", "chat", "2026-11-16 10:40:00.000000", used(400_000)),
            row('c', "assistant", "chat", "2026-11-16 10:51:00.000000", used(30_000)),
        ];

        let out = window_messages(rows.clone(), handoff::Handoff::default());
        assert_eq!(out[1].meta().extra.as_ref().unwrap(), json!({"model": "m"}).as_object().unwrap());
        assert_eq!(crate::idle_compaction::idle_prompt_tokens(&out), Some(30_000));

        let out = window_messages(rows[..2].to_vec(), handoff::Handoff::default());
        assert_eq!(crate::idle_compaction::idle_prompt_tokens(&out), None, "nothing was sent since the summary");
    }

    #[test]
    fn workspace_messages_get_a_model_only_header() {
        let c = user_with(json!({"sent_from": {"session_id": "s1", "workspace": "/r/app", "workspace_name": "app", "reply": true, "hops": 1}}));
        assert!(c.starts_with("[Message from the agent in workspace 'app' (/r/app), session s1."), "{c}");
        assert!(c.contains("delivered back to it automatically") && c.ends_with("]\ndo it"), "{c}");
        let c = user_with(json!({"sent_from": {"session_id": "s1", "workspace": "/r/app", "workspace_name": "app", "reply": false}}));
        assert!(c.contains("No reply is expected."), "{c}");
        let c = user_with(json!({"from_agent": "infra", "reply_from": {"session_id": "s2", "workspace": "/r/infra", "workspace_name": "infra", "status": "completed"}}));
        assert_eq!(c, "[Reply from the agent in workspace 'infra' (/r/infra), session s2, status completed]:\ndo it");
        let c = user_with(json!({"from_agent": "infra", "reply_from": {"session_id": "s2", "workspace": "/r/infra", "workspace_name": "infra", "status": "error"}}));
        assert!(c.starts_with("[Status update from"), "{c}");
        assert_eq!(user_with(json!({"from_agent": "explorer#1"})), "[explorer#1]:\ndo it");
    }

    /// A request saved since v3.50.0 (`v: 2`) says how to get a decision: the
    /// user is not there to ask. Older rows render exactly as before, so their
    /// sessions keep their prompt cache.
    #[test]
    fn a_new_request_says_to_ask_the_sender_and_an_old_one_is_unchanged() {
        let old = |reply: bool| user_with(json!({"sent_from": {"session_id": "s1", "workspace": "/r/app", "workspace_name": "app", "reply": reply}}));
        let new = |reply: bool| user_with(json!({"sent_from": {"session_id": "s1", "workspace": "/r/app", "workspace_name": "app", "reply": reply, "v": 2}}));
        assert_eq!(
            old(true),
            "[Message from the agent in workspace 'app' (/r/app), session s1. Its files are readable by absolute path. Your final answer is delivered back to it automatically, so end with a self-contained summary; do not call `workspace` to reply.]\ndo it"
        );
        assert_eq!(old(false), "[Message from the agent in workspace 'app' (/r/app), session s1. Its files are readable by absolute path. No reply is expected.]\ndo it");
        let c = new(true);
        assert!(c.contains("The user is not following this session") && c.contains("end with the question as your final answer"), "{c}");
        let c = new(false);
        assert!(c.contains("No reply is expected.") && c.contains("decide on reasonable assumptions and state them"), "{c}");
        assert!(!new(true).contains("nothing you wait for"), "a v2 request changed its text");
    }

    /// A request saved since `v: 3` says its reply waits for what the
    /// session waits for; a request without a reply is as in `v: 2`.
    #[test]
    fn a_v3_request_says_the_reply_waits_for_running_work() {
        let with = |reply: bool, v: i64| user_with(json!({"sent_from": {"session_id": "s1", "workspace": "/r/app", "workspace_name": "app", "reply": reply, "v": v}}));
        let c = with(true, 3);
        assert!(c.contains("end with the question as your final answer"), "{c}");
        assert!(c.contains("It goes out once nothing you wait for still runs (a background command with wait=true, an agent you started)"), "{c}");
        assert_eq!(with(false, 3), with(false, 2));
    }

    /// `v: 4` only changes the word for the person; the rows before it keep
    /// theirs.
    #[test]
    fn a_v4_request_calls_the_person_human() {
        let with = |reply: bool, v: i64| user_with(json!({"sent_from": {"session_id": "s1", "workspace": "/r/app", "workspace_name": "app", "reply": reply, "v": v}}));
        for reply in [true, false] {
            assert!(with(reply, 4).contains("The human is not following this session"), "{}", with(reply, 4));
            assert_eq!(with(reply, 4).replace("The human is", "The user is"), with(reply, 3));
        }
    }

    /// A request's header is fixed when it is saved: fields stamped later
    /// (`replied_at`, `error_notified_at`) or removed later never change the
    /// text the model reads, so the prompt-cache prefix stays valid.
    #[test]
    fn a_request_header_ignores_fields_set_after_it_is_saved() {
        let base = json!({"session_id": "s1", "workspace": "/r/app", "workspace_name": "app", "reply": true, "hops": 1});
        let plain = user_with(json!({"sent_from": base}));
        assert_eq!(
            plain,
            "[Message from the agent in workspace 'app' (/r/app), session s1. Its files are readable by absolute path. \
             Your final answer is delivered back to it automatically, so end with a self-contained summary; do not call `workspace` to reply.]\ndo it",
            "a request without `stopped_turn` reads exactly as before"
        );
        let mut stamped = base.clone();
        stamped["replied_at"] = json!("2026-01-01T00:00:00Z");
        stamped["error_notified_at"] = json!("2026-01-01T00:00:01Z");
        assert_eq!(user_with(json!({"sent_from": stamped})), plain);
        let mut stopped = base;
        stopped["stopped_turn"] = json!(true);
        let c = user_with(json!({"sent_from": stopped}));
        assert!(c.contains("session s1. It stopped your previous turn to send this. Its files are readable"), "{c}");
    }

    fn user_msg(kind: &str, extra: Value) -> ChatMessage {
        let mut m = ChatMessage::user("do it");
        let meta = m.meta_mut();
        meta.kind = kind.into();
        meta.extra = extra.as_object().cloned();
        m
    }

    #[test]
    fn handoff_only_between_known_clients_on_replay() {
        let clients = ["desktop_app", "mobile_app", "desktop_browser", "mobile_browser"];
        for a in clients {
            for b in clients {
                let prompt = |client| user_msg("chat", json!({"client_surface":client}));
                let input = vec![prompt(a), prompt("unknown"), user_msg("chat", json!({})), prompt(b)];
                for _ in 0..2 {
                    let out = apply_llm_content_overrides(input.clone());
                    assert_eq!(out.len(), 4 + usize::from(a != b));
                    if a != b {
                        assert_eq!(out[2].meta().kind, "chat");
                        assert_eq!(out[4].meta().kind, "note");
                        assert!(prompt_text(&out[4]).unwrap().contains(&format!("from the {} to the {}", a.replace('_', " "), b.replace('_', " "))));
                    }
                }
            }
        }
    }

    /// Notes and other agents' messages travel in the user role; only what
    /// the user (or a requesting workspace) wrote is their prompt.
    #[test]
    fn only_messages_the_user_wrote_are_prompts() {
        assert!(is_user_prompt(&ChatMessage::user("do it")));
        assert!(is_user_prompt(&user_msg("chat", json!({"from_agent": "user", "model": "x"}))));
        assert!(is_user_prompt(&user_msg("chat", json!({"sent_from": {"workspace": "/r/app"}}))), "a workspace request starts its session");
        for (kind, extra) in [
            ("note", json!({"hidden_from_user": true, "interaction_mode_prompt": true})),
            ("chat", json!({"hidden_from_user": true})),
            ("chat", json!({"goal_turn": {"turn": 2}})),
            ("chat", json!({"hidden_from_user": true, "attachment_for_message_id": "m1", "mention_context": true})),
            ("chat", json!({"from_agent": "explorer#1"})),
            ("chat", json!({"from_agent": "infra", "reply_from": {"status": "completed"}})),
            ("chat", json!({"routing": {"from_agent": "worker"}})),
            ("chat", json!({"from_agents": ["worker"]})),
            ("summary", json!({})),
        ] {
            assert!(!is_user_prompt(&user_msg(kind, extra.clone())), "{kind} {extra}");
        }
        assert!(!is_user_prompt(&ChatMessage::assistant("do it")));
    }

    #[test]
    fn prompt_text_drops_the_model_only_header() {
        let sent = apply_llm_content_overrides(vec![user_msg("chat", json!({"sent_from": {"session_id": "s1", "workspace": "/r/app", "workspace_name": "app"}}))]);
        assert!(sent[0].content().unwrap().starts_with("[Message from"));
        assert_eq!(prompt_text(&sent[0]), Some("do it"));
        let reply = apply_llm_content_overrides(vec![user_msg("chat", json!({"from_agent": "explorer#1"}))]);
        assert_eq!(prompt_text(&reply[0]), Some("do it"));
        assert_eq!(prompt_text(&ChatMessage::user("[note]: kept")), Some("[note]: kept"));
    }

    /// A queued `/name` message's skill is saved beside it like @-mention
    /// context, and the model reads it; an attachment's text row it does not.
    #[test]
    fn a_queued_messages_skill_reaches_the_model() {
        let sent = apply_llm_content_overrides(vec![
            user_msg("chat", json!({"hidden_from_user": true, "attachment_for_message_id": "m1", "skill_load": "impeccable"})),
            user_msg("chat", json!({"attachment_for_message_id": "m1"})),
        ]);
        assert_eq!(sent.len(), 1);
        assert!(!is_user_prompt(&sent[0]));
    }
}
