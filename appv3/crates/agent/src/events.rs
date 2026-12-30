//! Stream event payloads and the stream envelope.
//!
//! Payloads are JSON maps in a fixed field order (serde_json
//! `preserve_order`); every typed event carries `type` first and `metadata`
//! last, with `None` fields serialised as `null` like `model_dump(mode="json")`.
//!
//! `data/sse_events.json` lists every event type per stream and is shared
//! with the web client. `tests/sse_contract.rs` checks the source's event
//! names against it, [`check_contract`] panics in debug builds on an event it
//! does not list, and `web/src/__tests__/api/sse-contract.test.ts` checks the
//! web unions. A new event needs the JSON entry, its Rust producer, and its
//! web type and handler.

use serde_json::{json, Map, Value};
use std::sync::{Arc, OnceLock};

// ── Wire contract ───────────────────────────────────────────────────────────

const CONTRACT_JSON: &str = include_str!("../data/sse_events.json");

/// Which SSE stream an event travels on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stream {
    /// `/api/agent/{sid}/stream` (the stream store).
    Session,
    /// `/api/events/stream` (the broadcaster).
    Global,
    /// The response of `POST /api/agent/sessions/{sid}/btw`.
    SideQuestion,
}

type ContractLists = (Vec<String>, Vec<String>, Vec<String>);

fn contract() -> &'static ContractLists {
    static C: OnceLock<ContractLists> = OnceLock::new();
    C.get_or_init(|| {
        let v: Value = serde_json::from_str(CONTRACT_JSON).expect("sse_events.json");
        let names = |k: &str| v[k].as_array().expect(k).iter().map(|n| n.as_str().expect("event name").to_string()).collect::<Vec<_>>();
        (names("session_stream"), names("global_stream"), names("side_question_stream"))
    })
}

/// Whether `appv3/crates/agent/data/sse_events.json` lists `name` for `stream`.
pub fn in_contract(stream: Stream, name: &str) -> bool {
    let (session, global, side) = contract();
    let list = match stream {
        Stream::Session => session,
        Stream::Global => global,
        Stream::SideQuestion => side,
    };
    list.iter().any(|n| n == name)
}

/// Every emitted name must be in the shared contract so the web client can
/// be checked against it. Panics in debug builds (tests, `cargo run`) so a
/// new event cannot ship unregistered; release builds only log.
pub fn check_contract(stream: Stream, name: &str) {
    if !in_contract(stream, name) {
        tracing::error!("sse_event_not_in_contract stream={:?} event={}", stream, name);
        debug_assert!(false, "SSE event {name:?} ({stream:?} stream) is missing from appv3/crates/agent/data/sse_events.json");
    }
}

/// One SSE frame on the wire: `event:` line + compact JSON `data:`.
#[derive(Debug, Clone, PartialEq)]
pub struct WireEvent {
    pub event: String,
    pub data: String,
    /// The SSE `id:` line: set on global events, which a reconnecting client
    /// can resume from (`GET /events/stream?since=`). Clients that ignore it
    /// see the same frames as before.
    pub id: Option<String>,
}

impl WireEvent {
    /// An event with no id (session streams, side questions, mux frames).
    pub fn new(event: impl Into<String>, data: impl Into<String>) -> Self {
        WireEvent { event: event.into(), data: data.into(), id: None }
    }

    /// `event: X\ndata: Y\n\n` (sse_starlette framing, `\r\n` normalised to `\n`).
    pub fn to_sse(&self) -> String {
        let mut s = String::with_capacity(self.data.len() + self.event.len() + 16 + self.id.as_ref().map_or(0, |id| id.len() + 6));
        if let Some(id) = &self.id {
            s.push_str("id: ");
            s.push_str(id);
            s.push_str("\r\n");
        }
        s.push_str("event: ");
        s.push_str(&self.event);
        s.push_str("\r\n");
        for line in self.data.split('\n') {
            s.push_str("data: ");
            s.push_str(line);
            s.push_str("\r\n");
        }
        s.push_str("\r\n");
        s
    }
}

/// Typed wrapper around one event + parsed payload.
#[derive(Debug, Clone, PartialEq)]
pub struct Envelope {
    pub event: String,
    pub data: Map<String, Value>,
}

impl Envelope {
    /// `StreamEnvelope.from_parts`.
    pub fn from_parts(event: impl Into<String>, data: Value) -> Self {
        let data = match data {
            Value::Object(m) => m,
            _ => Map::new(),
        };
        Self { event: event.into(), data }
    }
    /// `StreamEnvelope.from_event`: `event` mirrors `data["type"]`.
    pub fn typed(data: Value) -> Self {
        let event = data.get("type").and_then(|t| t.as_str()).unwrap_or("").to_string();
        Self::from_parts(event, data)
    }
    pub fn agent(&self) -> &str {
        self.data.get("agent").and_then(|a| a.as_str()).unwrap_or("")
    }
    pub fn field(&self, name: &str) -> Option<&Value> {
        self.data.get(name)
    }
    pub fn str_field(&self, name: &str) -> Option<&str> {
        self.data.get(name).and_then(|v| v.as_str())
    }
    /// orjson-compatible compact encoding (non-ASCII kept verbatim).
    /// Serializes the map by reference: this runs once per token while a
    /// client is attached, so a clone of the payload here is pure overhead.
    pub fn to_wire(&self) -> Arc<WireEvent> {
        Arc::new(WireEvent::new(self.event.clone(), serde_json::to_string(&self.data).unwrap_or_else(|_| "{}".into())))
    }
}

/// orjson.dumps equivalent for our payloads.
pub fn compact(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "{}".into())
}

fn meta(m: Option<Value>) -> Value {
    match m {
        Some(Value::Object(o)) => Value::Object(o),
        _ => Value::Object(Map::new()),
    }
}

// ── Builders (field order is part of the wire format) ─────────────────────────

pub fn session(session_id: &str) -> Envelope {
    Envelope::typed(json!({"type": "session", "session_id": session_id, "metadata": {}}))
}

pub fn thinking(agent: &str, text: &str, metadata: Option<Value>) -> Envelope {
    Envelope::typed(json!({"type": "thinking", "agent": agent, "text": text, "metadata": meta(metadata)}))
}

pub fn message(agent: &str, text: &str, metadata: Option<Value>) -> Envelope {
    Envelope::typed(json!({"type": "message", "agent": agent, "text": text, "metadata": meta(metadata)}))
}

/// What one attempt at a reply has sent to the live feed. Text is counted in
/// UTF-16 units, as a web client measures a string.
#[derive(Debug, Default, Clone, PartialEq)]
pub struct Streamed {
    pub text_chars: usize,
    pub thinking_chars: usize,
    pub tool_call_ids: Vec<String>,
}

pub fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// A reply was cut midway and is asked for again: `sent`, the end of what the
/// agent streamed, no longer counts. It says how much because text before it,
/// from an earlier reply of the turn, stays.
pub fn reply_reset(agent: &str, sent: &Streamed) -> Envelope {
    Envelope::typed(json!({
        "type": "reply_reset", "agent": agent, "text_chars": sent.text_chars, "thinking_chars": sent.thinking_chars,
        "tool_call_ids": sent.tool_call_ids, "metadata": {}
    }))
}

/// `metadata` names the `model` / `thinking_level` that called the tool.
pub fn tool_call(agent: &str, tool_call_id: Option<&str>, name: &str, metadata: Option<Value>) -> Envelope {
    Envelope::typed(json!({"type": "tool_call", "agent": agent, "tool_call_id": tool_call_id, "name": name, "metadata": meta(metadata)}))
}

pub fn tool_start(agent: &str, tool_call_id: Option<&str>, name: &str, arguments: Option<&str>) -> Envelope {
    Envelope::typed(json!({
        "type": "tool_start", "agent": agent, "tool_call_id": tool_call_id, "name": name,
        "arguments": arguments, "metadata": {}
    }))
}

/// The end of a tool call. Most tools' output stays on the server
/// (`appv3_db::api::result_rides_inline`): `result` is null and the
/// metadata says `result_omitted` with `result_bytes`; clients fetch it when
/// the user opens the call. A script's metadata also says what its closed
/// row shows (`script_run`), and a failed shell command's says its exit code
/// (`exit_code`). The live feed, its replay and history agree.
pub fn tool_end(agent: &str, tool_call_id: Option<&str>, name: &str, result: Option<&str>, metadata: Option<Value>) -> Envelope {
    let mut metadata = meta(metadata);
    let result = match result {
        Some(text) if !appv3_db::api::result_rides_inline(name, text) => {
            metadata["result_omitted"] = Value::Bool(true);
            metadata["result_bytes"] = Value::from(text.len());
            if let Some(run) = appv3_db::api::script_run(name, text) {
                metadata["script_run"] = run;
            }
            if let Some(code) = appv3_db::api::shell_exit_code(name, text) {
                metadata["exit_code"] = Value::from(code);
            }
            None
        }
        other => other,
    };
    Envelope::typed(json!({
        "type": "tool_end", "agent": agent, "tool_call_id": tool_call_id, "name": name,
        "result": result, "metadata": metadata
    }))
}

pub fn tool_output_delta(agent: &str, tool_call_id: Option<&str>, name: &str, text: &str, sequence: i64) -> Envelope {
    Envelope::typed(json!({
        "type": "tool_output_delta", "agent": agent, "tool_call_id": tool_call_id, "name": name,
        "text": text, "stream": "combined", "sequence": sequence, "metadata": {}
    }))
}

/// A call a `script` made has ended. Live only, with no card: clients
/// refresh what a direct call of `name` with `arguments` would have changed.
pub fn nested_tool_end(agent: &str, tool_call_id: &str, name: &str, arguments: &str) -> Envelope {
    Envelope::typed(json!({
        "type": "nested_tool_end", "agent": agent, "tool_call_id": tool_call_id, "name": name,
        "arguments": arguments, "metadata": {}
    }))
}

#[derive(Debug, Clone, Default)]
pub struct UsageFrame {
    pub prompt_tokens: i64,
    pub completion_tokens: i64,
    pub total_tokens: i64,
    pub cached_tokens: Option<i64>,
    pub thoughts_tokens: Option<i64>,
    pub tool_use_tokens: Option<i64>,
    pub estimated_cost_usd: Option<Value>,
}

pub fn usage(u: &UsageFrame, metadata: Value) -> Envelope {
    Envelope::typed(json!({
        "type": "usage",
        "prompt_tokens": u.prompt_tokens,
        "completion_tokens": u.completion_tokens,
        "total_tokens": u.total_tokens,
        "cached_tokens": u.cached_tokens,
        "thoughts_tokens": u.thoughts_tokens,
        "tool_use_tokens": u.tool_use_tokens,
        "estimated_cost_usd": u.estimated_cost_usd.clone().unwrap_or(Value::Null),
        "metadata": meta(Some(metadata)),
    }))
}

pub fn done(metadata: Option<Value>) -> Envelope {
    Envelope::typed(json!({"type": "done", "metadata": meta(metadata)}))
}

pub fn rate_limit(retry_after: i64, attempt: i64, max_attempts: i64) -> Envelope {
    Envelope::typed(json!({
        "type": "rate_limit", "retry_after": retry_after, "attempt": attempt,
        "max_attempts": max_attempts, "metadata": {}
    }))
}

#[derive(Debug, Clone, Default)]
pub struct ProviderStatus {
    pub status: String,
    pub model: Option<String>,
    pub attempt: Option<i64>,
    pub max_attempts: Option<i64>,
    pub delay_seconds: Option<f64>,
    pub error_type: Option<String>,
    pub status_code: Option<i64>,
    pub retry_after: Option<i64>,
    pub message: Option<String>,
    pub resets_at: Option<i64>,
    /// The account a `switched_credential` status moved to (its label).
    pub credential_label: Option<String>,
}

pub fn provider_status(agent: &str, p: &ProviderStatus) -> Envelope {
    let mut v = json!({
        "type": "provider_status",
        "agent": agent,
        "status": p.status,
        "model": p.model,
        "attempt": p.attempt,
        "max_attempts": p.max_attempts,
        "delay_seconds": p.delay_seconds,
        "error_type": p.error_type,
        "status_code": p.status_code,
        "retry_after": p.retry_after,
        "message": p.message,
        "resets_at": p.resets_at,
        "metadata": {},
    });
    if let Some(label) = &p.credential_label {
        v["credential_label"] = json!(label);
    }
    Envelope::typed(v)
}

pub fn agent_not_configured(agent: &str, message: &str) -> Envelope {
    Envelope::typed(json!({
        "type": "agent_not_configured", "agent": agent, "message": message,
        "action": {"type": "open_settings", "tab": "providers"}
    }))
}

pub fn agent_status(agent: &str, status: &str, metadata: Option<Value>) -> Envelope {
    Envelope::typed(json!({"type": "agent_status", "agent": agent, "status": status, "metadata": meta(metadata)}))
}

pub fn question_asked(row: &appv3_db::PendingQuestion) -> Envelope {
    let api_uuid = appv3_db::codec::api_uuid;
    let mut v = json!({
        "type": "question_asked", "question_id": api_uuid(&row.id), "session_id": api_uuid(&row.session_id),
        "tool_call_id": row.tool_call_id, "questions": row.questions(), "metadata": {}
    });
    if let Some(at) = crate::question_expiry::expires_at(row) {
        v["expires_at"] = at.into();
    }
    Envelope::typed(v)
}

pub fn question_answered(question_id: &str, session_id: &str, answers: &Value) -> Envelope {
    Envelope::typed(json!({
        "type": "question_answered", "question_id": question_id, "session_id": session_id,
        "answers": answers, "metadata": {}
    }))
}

pub fn question_dismissed(question_id: &str, session_id: &str, reason: &str) -> Envelope {
    Envelope::typed(json!({
        "type": "question_dismissed", "question_id": question_id, "session_id": session_id,
        "reason": reason, "metadata": {}
    }))
}

/// `forced`: a `/compact` or idle compaction, run on its own rather than
/// inside an agent run; the UI shows it apart from the reply before it.
pub fn summarization_start(agent: &str, forced: bool) -> Envelope {
    let metadata = if forced { json!({"forced": true}) } else { json!({}) };
    Envelope::typed(json!({"type": "summarization_start", "agent": agent, "metadata": metadata}))
}

pub fn summarization_content(agent: &str, text: &str) -> Envelope {
    Envelope::typed(json!({"type": "summarization_content", "agent": agent, "text": text, "metadata": {}}))
}

pub fn summarization_end(agent: &str, summary: &str, metadata: Option<Value>) -> Envelope {
    Envelope::typed(json!({"type": "summarization_end", "agent": agent, "summary": summary, "metadata": meta(metadata)}))
}

// ── `/btw` side-question stream ──────────────────────────────────────────────

fn side(data: Value) -> Envelope {
    let e = Envelope::typed(data);
    check_contract(Stream::SideQuestion, &e.event);
    e
}

pub fn btw_start(id: &str, question: &str) -> Envelope {
    side(json!({"type": "btw_start", "id": id, "question": question}))
}

pub fn btw_delta(id: &str, text: &str) -> Envelope {
    side(json!({"type": "btw_delta", "id": id, "text": text}))
}

pub fn btw_done(id: &str, answer: &str, model: Option<&str>, usage: Option<&Value>) -> Envelope {
    side(json!({"type": "btw_done", "id": id, "answer": answer, "model": model, "usage": usage}))
}

/// The answer ended without completing: `status` is `error` or `stopped`,
/// and `answer` holds what was written before.
pub fn btw_error(id: &str, status: &str, message: &str, answer: &str) -> Envelope {
    side(json!({"type": "btw_error", "id": id, "status": status, "message": message, "answer": answer}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_builder_emits_a_contract_name() {
        let question = appv3_db::PendingQuestion {
            id: "q".into(),
            session_id: "s".into(),
            tool_call_id: "c".into(),
            payload: r#"{"questions": []}"#.into(),
            status: "pending".into(),
            answers: None,
            created_at: String::new(),
            answered_at: None,
        };
        let builders = [
            session("s"),
            thinking("a", "t", None),
            message("a", "t", None),
            tool_call("a", None, "read", None),
            tool_start("a", None, "read", None),
            tool_end("a", None, "read", None, None),
            tool_output_delta("a", None, "read", "x", 1),
            usage(&UsageFrame::default(), json!({})),
            done(None),
            rate_limit(1, 1, 3),
            provider_status("a", &ProviderStatus::default()),
            agent_not_configured("a", "m"),
            agent_status("a", "idle", None),
            reply_reset("a", &Streamed::default()),
            question_asked(&question),
            question_answered("q", "s", &json!({})),
            question_dismissed("q", "s", "dismissed"),
            summarization_start("a", false),
            summarization_content("a", "t"),
            summarization_end("a", "t", None),
        ];
        for e in builders {
            assert!(in_contract(Stream::Session, &e.event), "{}", e.event);
        }
        for e in [btw_start("i", "q"), btw_delta("i", "t"), btw_done("i", "a", None, None), btw_error("i", "error", "m", "")] {
            assert!(in_contract(Stream::SideQuestion, &e.event), "{}", e.event);
        }
    }

    #[test]
    fn contract_lists_are_unique() {
        let (session, global, side) = contract();
        for list in [session, global, side] {
            let mut sorted = list.clone();
            sorted.sort();
            sorted.dedup();
            assert_eq!(sorted.len(), list.len(), "duplicate event names: {list:?}");
        }
    }

    /// A tool's output is fetched when the user opens it; the event says
    /// how big it was. Tools whose card reads their answer keep it.
    #[test]
    fn tool_end_leaves_out_output_but_keeps_answers_cards_read() {
        let e = tool_end("a", Some("c1"), "read", Some("12345"), Some(json!({"duration_ms": 2})));
        assert_eq!(e.data["result"], Value::Null);
        assert_eq!(e.data["metadata"], json!({"duration_ms": 2, "result_omitted": true, "result_bytes": 5}));
        let applied = tool_end("a", Some("c1"), "patch", Some("Patch applied successfully. Updated paths:\na.rs"), None);
        assert_eq!(applied.data["result"], Value::Null, "the row reads an applied patch from its arguments");
        let kept = tool_end("a", Some("c1"), "patch", Some("Error: Could not find scope"), None);
        assert_eq!(kept.data["result"], json!("Error: Could not find scope"));
        assert_eq!(kept.data["metadata"], json!({}));
        // A script's output stays behind too, but its closed row says how
        // many calls it made.
        let script = "calls (2, 0.4 s):\n→ glob *.rs · 3 ms · 9 lines\n→ read a.rs · 1 ms · 40 lines\noutput:\n2";
        let ran = tool_end("a", Some("c1"), "script", Some(script), None);
        assert_eq!(ran.data["result"], Value::Null);
        assert_eq!(ran.data["metadata"], json!({"result_omitted": true, "result_bytes": script.len(), "script_run": {"calls": 2}}));
        // A failed shell command's output stays behind too, but its row says
        // the exit code; a successful one carries none and keeps its time.
        let failed = tool_end("a", Some("c1"), "shell", Some("[Failed — exit code 3]\n\nboom"), None);
        assert_eq!(failed.data["result"], Value::Null);
        assert_eq!(failed.data["metadata"], json!({"result_omitted": true, "result_bytes": "[Failed — exit code 3]\n\nboom".len(), "exit_code": 3}));
        let ok = tool_end("a", Some("c1"), "shell", Some("[Succeeded]\n\nall green"), None);
        assert_eq!(ok.data["metadata"], json!({"result_omitted": true, "result_bytes": "[Succeeded]\n\nall green".len()}));
        let empty = tool_end("a", Some("c1"), "read", None, None);
        assert_eq!(empty.data["metadata"], json!({}), "nothing to leave out");
    }

    #[test]
    #[cfg(debug_assertions)]
    #[should_panic(expected = "missing from appv3/crates/agent/data/sse_events.json")]
    fn unregistered_events_fail_loudly_in_debug_builds() {
        check_contract(Stream::Global, "not_a_real_event");
    }

    #[test]
    fn field_order_and_nulls_match_v2() {
        let e = tool_start("code", Some("c1"), "read", None);
        assert_eq!(e.to_wire().data, r#"{"type":"tool_start","agent":"code","tool_call_id":"c1","name":"read","arguments":null,"metadata":{}}"#);
        let n = agent_not_configured("code", "m");
        assert_eq!(n.to_wire().data, r#"{"type":"agent_not_configured","agent":"code","message":"m","action":{"type":"open_settings","tab":"providers"}}"#);
        assert_eq!(message("a", "héllo", None).to_wire().data, r#"{"type":"message","agent":"a","text":"héllo","metadata":{}}"#);
    }
}
