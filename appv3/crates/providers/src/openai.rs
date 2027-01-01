//! OpenAI Chat Completions, plus the thin compatible variants
//! (deepseek, zai, xai, local, router9,
//! chat-completions-only gateways).
//! The Responses API handler lives in `responses`.

use crate::sse;
use crate::types::*;
use crate::usage::usage_to_dict;
use async_trait::async_trait;
use futures::StreamExt;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};
use std::time::Duration;

pub const API_BASE_URL: &str = "https://api.openai.com/v1";
pub(crate) const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(120);

/// Wire-level dialect of a Chat Completions endpoint.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompletionsDialect {
    /// Native OpenAI / generic compatible (max_completion_tokens).
    OpenAi,
    /// Self-hosted server (`local`): `max_tokens`, and thinking also set
    /// through `chat_template_kwargs.enable_thinking`.
    Legacy,
    /// DeepSeek (max_tokens, thinking + reasoning_effort, echo reasoning_content).
    DeepSeek,
    /// Z.ai (max_tokens, `thinking: {type: disabled}`).
    Zai,
}

/// Provider-specific handler behaviour.
#[derive(Debug, Clone, Default)]
pub enum Flavor {
    #[default]
    Plain,
    /// Copilot completions / responses handling.
    Copilot(CopilotModel),
    /// Codex responses handling.
    Codex(Arc<CodexTurn>),
    /// Grok Build: per-request conversation and request-id headers.
    Grok,
}

/// Copilot per-model capability resolved from the live `/models` catalog.
#[derive(Debug, Clone, Default)]
pub struct CopilotModel {
    pub supports_reasoning_effort: bool,
}

/// Codex per-handler state: the sticky-routing token of the turn in flight.
#[derive(Debug, Default)]
pub struct CodexTurn {
    pub turn_state: Mutex<Option<String>>,
    pub supports_reasoning_summary: bool,
}

const CODEX_TURN_STATE_HEADER: &str = "x-codex-turn-state";

/// OpenAI models that still take `reasoning effort: none` when the registry
/// does not list their levels. Current models (GPT-6 on) reject `none` with a
/// 400, so every model not listed here gets `low` for Off. Only shrinks.
const LEGACY_EFFORT_NONE_MODELS: [&str; 1] = ["gpt-5"];

/// What Off sends as the reasoning effort on OpenAI's own API (and Codex).
/// A model the registry lists already had its level fitted
/// ([`crate::registry::fit_thinking_level`]): `none` reaching here means it
/// takes `none`.
pub(crate) fn official_off_effort(model: &str) -> &'static str {
    let m = model.to_lowercase();
    if !crate::registry::get_model_thinking_levels(Some(&m)).is_empty() || LEGACY_EFFORT_NONE_MODELS.iter().any(|p| m.starts_with(p)) {
        "none"
    } else {
        "low"
    }
}
const CODEX_NO_SERVICE_TIER: [&str; 6] = ["", "auto", "default", "none", "off", "standard"];

/// What Off sends as the reasoning effort to `base_url`; `None` leaves it
/// out. Of xAI's models only grok-4.3 takes `none`, and the others answer 400
/// (docs.grok.com, reasoning).
pub(crate) fn off_effort(base_url: &str, model: &str) -> Option<&'static str> {
    if base_url.contains("api.openai.com") {
        Some(official_off_effort(model))
    } else if (base_url.contains("api.grok.com") || base_url.contains("cli-chat-proxy.grok.com")) && !model.starts_with("grok-4.3") {
        None
    } else {
        Some("none")
    }
}

/// Python `str(value or "")`.
fn py_str_or_empty(v: Option<&Value>) -> String {
    match v {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Bool(true)) => "True".into(),
        Some(Value::Bool(false)) => String::new(),
        Some(Value::Number(n)) if n.as_f64() == Some(0.0) => String::new(),
        Some(Value::Array(a)) if a.is_empty() => String::new(),
        Some(Value::Object(o)) if o.is_empty() => String::new(),
        Some(other) => other.to_string(),
    }
}

fn content_has_image(content: Option<&Value>) -> bool {
    content.and_then(|c| c.as_array()).map(|a| a.iter().any(|p| matches!(p.get("type").and_then(|t| t.as_str()), Some("image_url" | "input_image" | "image")))).unwrap_or(false)
}

/// Copilot initiator detection → `(is_agent, is_vision)`.
pub fn copilot_initiator(items: &[Value], responses_api: bool) -> (bool, bool) {
    let Some(last) = items.last() else { return (false, false) };
    let is_vision = items.iter().filter(|i| i.is_object()).any(|i| {
        if responses_api {
            content_has_image(i.get("content")) || content_has_image(i.get("output"))
        } else {
            content_has_image(i.get("content"))
        }
    });
    let is_agent = last.get("role").and_then(|r| r.as_str()) != Some("user");
    (is_agent, is_vision)
}

fn copilot_headers(base: &[(String, String)], items: &[Value], responses_api: bool) -> Vec<(String, String)> {
    let (is_agent, is_vision) = copilot_initiator(items, responses_api);
    let mut h = base.to_vec();
    set_header(&mut h, "x-initiator", if is_agent { "agent" } else { "user" });
    if is_vision {
        set_header(&mut h, "Copilot-Vision-Request", "true");
    }
    h
}

/// dict-style header assignment (replace in place, else append).
pub fn set_header(h: &mut Vec<(String, String)>, k: &str, v: &str) {
    match h.iter_mut().find(|(n, _)| n == k) {
        Some(e) => e.1 = v.to_string(),
        None => h.push((k.to_string(), v.to_string())),
    }
}

// ── sanitization ────────────────────────────────────────────────────────────

/// Strip assistant tool calls without a full set of results and drop orphan
/// tool rows. Borrows when nothing needs fixing (the normal case), so a
/// healthy transcript is not copied on every model call.
pub fn sanitize_tool_pairs(messages: &[ChatMessage]) -> std::borrow::Cow<'_, [ChatMessage]> {
    #[derive(Clone, Copy, PartialEq)]
    enum Fix {
        Keep,
        StripCalls,
        Drop,
    }
    let mut fixes = Vec::with_capacity(messages.len());
    let mut expected: HashSet<String> = HashSet::new();
    for (idx, msg) in messages.iter().enumerate() {
        let fix = match msg {
            ChatMessage::Assistant(a) => {
                expected.clear();
                let Some(tcs) = a.tool_calls.as_ref().filter(|t| !t.is_empty()) else {
                    fixes.push(Fix::Keep);
                    continue;
                };
                let ids: HashSet<String> = tcs.iter().filter(|t| !t.id.is_empty()).map(|t| t.id.clone()).collect();
                let mut following = HashSet::new();
                for next in &messages[idx + 1..] {
                    match next {
                        ChatMessage::Tool { tool_call_id, .. } => {
                            if !tool_call_id.is_empty() {
                                following.insert(tool_call_id.clone());
                            }
                        }
                        _ => break,
                    }
                }
                if !ids.is_empty() && ids.is_subset(&following) {
                    expected = ids;
                    Fix::Keep
                } else {
                    let mut sorted: Vec<_> = ids.into_iter().collect();
                    sorted.sort();
                    tracing::warn!("openai_strip_incomplete_assistant_tool_calls idx={} ids=[{}]", idx, sorted.join(", "));
                    Fix::StripCalls
                }
            }
            ChatMessage::Tool { tool_call_id, .. } => {
                if !tool_call_id.is_empty() && expected.remove(tool_call_id) {
                    Fix::Keep
                } else {
                    tracing::warn!("openai_drop_orphan_tool_message idx={} tool_call_id={}", idx, tool_call_id);
                    Fix::Drop
                }
            }
            _ => {
                expected.clear();
                Fix::Keep
            }
        };
        fixes.push(fix);
    }
    if fixes.iter().all(|f| *f == Fix::Keep) {
        return std::borrow::Cow::Borrowed(messages);
    }
    let fixed = messages
        .iter()
        .zip(fixes)
        .filter_map(|(m, fix)| match (fix, m) {
            (Fix::Keep, _) => Some(m.clone()),
            (Fix::StripCalls, ChatMessage::Assistant(a)) => Some(ChatMessage::Assistant(AssistantMessage { tool_calls: None, ..a.clone() })),
            _ => None,
        })
        .collect();
    std::borrow::Cow::Owned(fixed)
}

fn oai_parts(parts: &[ContentBlock]) -> Vec<Value> {
    parts
        .iter()
        .map(|p| match p {
            ContentBlock::Text { text } => json!({"type": "text", "text": text}),
            // A clip the hosted model has by now (`hosted_model::files`).
            ContentBlock::ImageUrl { url, media_type: Some(t), .. } if t.starts_with("video/") && url.starts_with("file-") => json!({"type": "file", "file": {"file_id": url}}),
            ContentBlock::ImageUrl { url, detail, .. } => {
                let mut img = Map::new();
                img.insert("url".into(), json!(url));
                if let Some(d) = detail {
                    img.insert("detail".into(), json!(d));
                }
                json!({"type": "image_url", "image_url": img})
            }
            ContentBlock::ImageData { data, media_type } if media_type == "application/pdf" => {
                json!({"type": "file", "file": {"filename": "document.pdf", "file_data": format!("data:{media_type};base64,{data}")}})
            }
            // Audio `media::to_user_turns` loaded for an audio model; Chat Completions takes WAV and MP3.
            ContentBlock::ImageData { data, media_type } if media_type.starts_with("audio/") => match media_type.as_str() {
                "audio/wav" => json!({"type": "input_audio", "input_audio": {"data": data, "format": "wav"}}),
                "audio/mpeg" => json!({"type": "input_audio", "input_audio": {"data": data, "format": "mp3"}}),
                _ => json!({"type": "text", "text": format!("[Audio ({media_type}) left out: this endpoint takes WAV or MP3.]")}),
            },
            ContentBlock::ImageData { data, media_type } => {
                json!({"type": "image_url", "image_url": {"url": format!("data:{media_type};base64,{data}"), "detail": "auto"}})
            }
            ContentBlock::MediaFile { path, media_type } => json!({"type": "text", "text": crate::media::unavailable_note(path, media_type)}),
        })
        .collect()
}

fn oai_tool_calls(tcs: &[ToolCall]) -> Vec<Value> {
    tcs.iter().map(|tc| json!({"id": tc.id, "type": "function", "function": {"name": tc.function.name, "arguments": tc.function.arguments}})).collect()
}

/// Canonical `{"type":"function","function":{...}}` → OpenAI tools.
pub fn convert_tools(tools: Option<&[ToolSpec]>) -> Option<Vec<Value>> {
    let tools = tools?;
    let out: Vec<Value> = tools
        .iter()
        .filter(|t| t.get("type").and_then(|v| v.as_str()) == Some("function"))
        .map(|t| {
            let f = &t["function"];
            let mut func = Map::new();
            func.insert("name".into(), f["name"].clone());
            func.insert("description".into(), f.get("description").cloned().unwrap_or(json!("")));
            if let Some(p) = f.get("parameters").filter(|p| !p.is_null()) {
                func.insert("parameters".into(), p.clone());
            }
            json!({"type": "function", "function": func})
        })
        .collect();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

/// Convert messages to the Chat Completions format (+ DeepSeek variant).
pub fn convert_messages(messages: &[ChatMessage], dialect: CompletionsDialect) -> Vec<Value> {
    let deepseek = dialect == CompletionsDialect::DeepSeek;
    let mut out = Vec::with_capacity(messages.len());
    for msg in messages {
        match msg {
            ChatMessage::System { content, .. } => {
                if deepseek {
                    let mut m = Map::new();
                    m.insert("role".into(), json!("system"));
                    if let Some(c) = content {
                        m.insert("content".into(), json!(c));
                    }
                    out.push(Value::Object(m));
                } else {
                    out.push(json!({"role": "system", "content": content.clone().unwrap_or_default()}));
                }
            }
            ChatMessage::User { content, parts, .. } => {
                if let Some(parts) = parts.as_ref().filter(|p| !p.is_empty()) {
                    out.push(json!({"role": "user", "content": oai_parts(parts)}));
                } else if deepseek {
                    let mut m = Map::new();
                    m.insert("role".into(), json!("user"));
                    if let Some(c) = content {
                        m.insert("content".into(), json!(c));
                    }
                    out.push(Value::Object(m));
                } else {
                    out.push(json!({"role": "user", "content": content.clone().unwrap_or_default()}));
                }
            }
            ChatMessage::Assistant(a) => {
                let tcs = a.tool_calls.as_ref().filter(|t| !t.is_empty());
                let mut m = Map::new();
                m.insert("role".into(), json!("assistant"));
                if deepseek {
                    m.insert("content".into(), json!(a.content.clone().unwrap_or_default()));
                    if let Some(tcs) = tcs {
                        m.insert("tool_calls".into(), json!(oai_tool_calls(tcs)));
                        if let Some(r) = a.reasoning_content.as_ref().filter(|r| !r.is_empty()) {
                            m.insert("reasoning_content".into(), json!(r));
                        }
                    }
                } else {
                    let content_empty = a.content.as_deref().map(str::is_empty).unwrap_or(true);
                    let content: Option<String> = if content_empty && tcs.is_none() {
                        Some(a.reasoning_content.clone().filter(|r| !r.is_empty()).unwrap_or_else(|| "...".into()))
                    } else if a.content.is_none() && tcs.is_some() {
                        Some(String::new())
                    } else {
                        a.content.clone()
                    };
                    if let Some(c) = content {
                        m.insert("content".into(), json!(c));
                    }
                    if let Some(tcs) = tcs {
                        m.insert("tool_calls".into(), json!(oai_tool_calls(tcs)));
                    }
                    // Self-hosted templates render earlier turns with their reasoning (a reasoning-only turn has it as content).
                    let resend = dialect == CompletionsDialect::Legacy && !(content_empty && tcs.is_none());
                    if let Some(r) = a.reasoning_content.as_ref().filter(|r| resend && !r.is_empty()) {
                        m.insert("reasoning_content".into(), json!(r));
                    }
                }
                out.push(Value::Object(m));
            }
            ChatMessage::Tool { content, tool_call_id, name, parts, .. } => {
                let mut m = Map::new();
                m.insert("role".into(), json!("tool"));
                if let Some(parts) = parts.as_ref().filter(|p| !p.is_empty()) {
                    m.insert("content".into(), json!(oai_parts(parts)));
                } else if deepseek {
                    if let Some(c) = content {
                        m.insert("content".into(), json!(c));
                    }
                } else {
                    m.insert("content".into(), json!(content.clone().unwrap_or_default()));
                }
                m.insert("tool_call_id".into(), json!(tool_call_id));
                if let Some(n) = name {
                    m.insert("name".into(), json!(n));
                }
                out.push(Value::Object(m));
            }
        }
    }
    out
}

/// `top_level_reasoning`: Copilot also reports `reasoning_tokens` at the top
/// level of `usage` (checked first).
pub fn usage_from_openai_ext(u: &Value, top_level_reasoning: bool) -> Usage {
    let i = |k: &str| u.get(k).and_then(|v| v.as_i64()).unwrap_or(0);
    let cached = u.get("prompt_tokens_details").and_then(|d| d.get("cached_tokens")).and_then(|v| v.as_i64()).filter(|n| *n != 0);
    let top = if top_level_reasoning { u.get("reasoning_tokens").and_then(|v| v.as_i64()).filter(|n| *n != 0) } else { None };
    let thoughts = top.or_else(|| u.get("completion_tokens_details").and_then(|d| d.get("reasoning_tokens")).and_then(|v| v.as_i64()).filter(|n| *n != 0));
    Usage {
        prompt_tokens: i("prompt_tokens"),
        completion_tokens: i("completion_tokens"),
        total_tokens: i("total_tokens"),
        cached_tokens: cached,
        thoughts_tokens: thoughts,
        ..Default::default()
    }
}

#[derive(Debug, Clone)]
pub struct CompletionsHandler {
    pub model: String,
    pub base_url: String,
    pub headers: Vec<(String, String)>,
    pub dialect: CompletionsDialect,
    pub flavor: Flavor,
    /// Whether `tool_choice: none` reaches the endpoint. Off where the model
    /// drops the tool definitions for it (Amazon's on Bedrock Runtime), which
    /// makes the request miss the cached turn it extends.
    pub sends_tool_choice_none: bool,
}

impl CompletionsHandler {
    pub fn new(model: &str, base_url: &str, headers: Vec<(String, String)>, dialect: CompletionsDialect) -> Self {
        Self { model: model.into(), base_url: base_url.into(), headers, dialect, flavor: Flavor::Plain, sends_tool_choice_none: true }
    }

    fn copilot(&self) -> bool {
        matches!(self.flavor, Flavor::Copilot(_))
    }

    fn uses_max_completion_tokens(&self) -> bool {
        self.dialect == CompletionsDialect::OpenAi
    }

    pub fn build_request(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, stream: bool, merged: &Kwargs) -> Value {
        let mut body = Map::new();
        body.insert("model".into(), json!(self.model));
        body.insert("messages".into(), Value::Array(convert_messages(&sanitize_tool_pairs(messages), self.dialect)));
        if let Some(t) = convert_tools(tools) {
            body.insert("tools".into(), json!(t));
        }
        if let Some(mt) = merged.get("max_tokens").filter(|v| !v.is_null()) {
            let field = if self.uses_max_completion_tokens() { "max_completion_tokens" } else { "max_tokens" };
            body.insert(field.into(), mt.clone());
        }
        body.insert("stream".into(), json!(stream));
        if stream {
            body.insert("stream_options".into(), json!({"include_usage": true}));
        }
        if self.dialect != CompletionsDialect::DeepSeek {
            if let Some(tier) = kw_str(merged, "service_tier").filter(|s| !s.is_empty()) {
                if self.base_url.contains("api.openai.com") {
                    body.insert("service_tier".into(), json!(tier));
                }
            }
        }
        if self.dialect != CompletionsDialect::DeepSeek {
            if let Some(k) = merged.get("prompt_cache_key").filter(|v| !v.is_null()) {
                body.insert("prompt_cache_key".into(), k.clone());
            }
        }
        if let Some(tc) = merged.get("tool_choice").filter(|v| !v.is_null() && (self.sends_tool_choice_none || v.as_str() != Some("none"))) {
            if body.contains_key("tools") {
                body.insert("tool_choice".into(), tc.clone());
            }
        }
        self.customize_thinking(merged, &mut body);
        Value::Object(body)
    }

    fn customize_thinking(&self, merged: &Kwargs, body: &mut Map<String, Value>) {
        let level = kw_str(merged, "thinking_level");
        if let Flavor::Copilot(meta) = &self.flavor {
            // Truthy, not none/off, and the model accepts reasoning_effort.
            let raw = merged.get("thinking_level").filter(|v| !v.is_null() && !py_str_or_empty(Some(v)).is_empty());
            if let Some(v) = raw {
                if !matches!(v.as_str(), Some("none" | "off")) && meta.supports_reasoning_effort {
                    body.insert("reasoning_effort".into(), v.clone());
                }
            }
            return;
        }
        match self.dialect {
            CompletionsDialect::Zai => {
                if body.get("tool_choice").and_then(|v| v.as_str()) != Some("auto") {
                    body.remove("tool_choice");
                }
                if level == Some("none") {
                    body.insert("thinking".into(), json!({"type": "disabled"}));
                }
            }
            CompletionsDialect::DeepSeek => match level {
                Some(l) if !matches!(l, "none" | "off" | "") => {
                    body.insert("thinking".into(), json!({"type": "enabled"}));
                    body.insert("reasoning_effort".into(), json!(l));
                }
                Some("none") | Some("off") => {
                    body.insert("thinking".into(), json!({"type": "disabled"}));
                }
                _ => {}
            },
            _ => match level {
                Some(l) if !l.is_empty() => {
                    let off = matches!(l, "none" | "off");
                    let effort = match off {
                        false => Some(l),
                        true if self.dialect == CompletionsDialect::OpenAi => off_effort(&self.base_url, &self.model),
                        true => Some("none"),
                    };
                    if let Some(effort) = effort {
                        body.insert("reasoning_effort".into(), json!(effort));
                    }
                    // Self-hosted servers (vLLM, SGLang, llama.cpp) pass these to the chat
                    // template; templates and servers that don't use them ignore them.
                    if self.dialect == CompletionsDialect::Legacy {
                        let kwargs = if off { json!({"enable_thinking": false}) } else { json!({"enable_thinking": true, "reasoning_effort": l}) };
                        body.insert("chat_template_kwargs".into(), kwargs);
                    }
                }
                _ => {}
            },
        }
    }

    pub fn request_headers(&self, body: &Value, merged: &Kwargs) -> Vec<(String, String)> {
        if self.copilot() {
            let msgs = body.get("messages").and_then(|m| m.as_array()).cloned().unwrap_or_default();
            return copilot_headers(&self.headers, &msgs, false);
        }
        if let Flavor::Grok = self.flavor {
            return crate::grok::request_headers(&self.headers, merged);
        }
        self.headers.clone()
    }

    fn request(&self, client: &reqwest::Client, body: &Value, merged: &Kwargs) -> reqwest::RequestBuilder {
        // Headers first: `json()` adds Content-Type only when absent, while
        // `header()` appends, so the reverse order sends it twice.
        let mut req = client.post(format!("{}/chat/completions", self.base_url));
        for (k, v) in self.request_headers(body, merged) {
            req = req.header(k, v);
        }
        req.json(body)
    }

    pub fn parse_response(&self, data: &Value, cost_model: Option<&str>) -> AssistantMessage {
        let Some(choice) = data.get("choices").and_then(|c| c.as_array()).and_then(|c| c.first()) else {
            return AssistantMessage::default();
        };
        let msg = &choice["message"];
        let tool_calls: Vec<ToolCall> = msg
            .get("tool_calls")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .map(|tc| ToolCall::new(tc["id"].as_str().unwrap_or(""), tc["function"]["name"].as_str().unwrap_or(""), tc["function"]["arguments"].as_str().unwrap_or("")))
                    .collect()
            })
            .unwrap_or_default();
        let s = |k: &str| msg.get(k).and_then(|v| v.as_str()).filter(|s| !s.is_empty()).map(String::from);
        let mut a = AssistantMessage {
            content: s("content"),
            reasoning_content: reasoning_of(msg),
            tool_calls: if tool_calls.is_empty() { None } else { Some(tool_calls) },
            ..Default::default()
        };
        if let Some(u) = data.get("usage").filter(|u| u.is_object()) {
            let mut extra = Map::new();
            extra.insert("usage".into(), usage_to_dict(&usage_from_openai_ext(u, self.copilot()), cost_model));
            a.meta.extra = Some(extra);
        }
        a
    }

    pub async fn chat(
        &self,
        client: &reqwest::Client,
        messages: &[ChatMessage],
        tools: Option<&[ToolSpec]>,
        merged: &Kwargs,
        cost_model: Option<&str>,
    ) -> ProviderResult<AssistantMessage> {
        let body = self.build_request(messages, tools, false, merged);
        let resp = sse::send_checked(self.request(client, &body, merged).timeout(DEFAULT_REQUEST_TIMEOUT), "openai_chat").await?;
        let data: Value = resp.json().await.map_err(ProviderError::from_reqwest)?;
        Ok(self.parse_response(&data, cost_model))
    }

    pub async fn stream(&self, client: &reqwest::Client, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, merged: &Kwargs) -> ProviderResult<ChunkStream> {
        let body = self.build_request(messages, tools, true, merged);
        let resp = sse::send_stream(self.request(client, &body, merged), Some(DEFAULT_REQUEST_TIMEOUT), "openai_stream").await?;
        Ok(self.read_stream(resp))
    }

    /// The chunks of a streamed answer.
    pub(crate) fn read_stream(&self, resp: reqwest::Response) -> ChunkStream {
        let events = sse::data_json_idle(resp, Some("[DONE]"), false, Some(DEFAULT_REQUEST_TIMEOUT));
        let copilot = self.copilot();
        let s = async_stream::stream! {
            futures::pin_mut!(events);
            while let Some(ev) = events.next().await {
                let data = match ev { Ok(d) => d, Err(e) => { yield Err(e); return; } };
                // An error sent mid-stream (a content filter, a server fault)
                // is the provider's error: hand it to the retry logic with its
                // status and message instead of dropping the chunk and letting
                // a partial reply end as complete.
                if data.get("error").is_some_and(|e| e.is_object()) {
                    yield Err(responses::response_failed(&data, ""));
                    return;
                }
                yield Ok(parse_stream_chunk_ext(&data, copilot));
            }
        };
        Box::pin(s.filter_map(|r: ProviderResult<Option<ChatCompletionChunk>>| async move { r.transpose() }))
    }
}

/// Reasoning text: `reasoning_content`, `reasoning` (vLLM; an object on some
/// APIs, so strings only), then `reasoning_text`; empty strings fall through.
fn reasoning_of(v: &Value) -> Option<String> {
    ["reasoning_content", "reasoning", "reasoning_text"].iter().find_map(|k| v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty())).map(String::from)
}

/// Convert one OpenAI stream chunk JSON to the internal chunk (None = skip).
pub fn parse_stream_chunk_ext(data: &Value, copilot_usage: bool) -> Option<ChatCompletionChunk> {
    let id = data.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let created = data.get("created").and_then(|v| v.as_i64()).unwrap_or(0);
    let model = data.get("model").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let usage = data.get("usage").filter(|u| u.is_object()).map(|u| usage_from_openai_ext(u, copilot_usage));
    let Some(choice) = data.get("choices").and_then(|c| c.as_array()).and_then(|c| c.first()) else {
        return usage.map(|u| ChatCompletionChunk { id, created, model, choices: vec![], usage: Some(u), agent_name: None });
    };
    let d = &choice["delta"];
    let tcs: Vec<ToolCallDelta> = d
        .get("tool_calls")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .map(|tc| ToolCallDelta {
                    index: tc.get("index").and_then(|v| v.as_i64()),
                    id: tc.get("id").and_then(|v| v.as_str()).map(String::from),
                    function: Some(FunctionCallDelta {
                        name: tc.get("function").and_then(|f| f.get("name")).and_then(|v| v.as_str()).map(String::from),
                        arguments: tc.get("function").and_then(|f| f.get("arguments")).and_then(|v| v.as_str()).map(String::from),
                        ..Default::default()
                    }),
                })
                .collect()
        })
        .unwrap_or_default();
    let str_of = |k: &str| d.get(k).and_then(|v| v.as_str()).map(String::from);
    Some(ChatCompletionChunk {
        id,
        created,
        model,
        choices: vec![ChunkChoice {
            index: choice.get("index").and_then(|v| v.as_i64()).unwrap_or(0),
            delta: ChatCompletionDelta {
                content: str_of("content"),
                reasoning_content: reasoning_of(d),
                tool_calls: if tcs.is_empty() { None } else { Some(tcs) },
                ..Default::default()
            },
            finish_reason: choice.get("finish_reason").and_then(|v| v.as_str()).map(String::from),
        }],
        usage,
        agent_name: None,
    })
}

// ── provider ────────────────────────────────────────────────────────────────

pub struct OpenAiProvider {
    pub model: String,
    pub provider_name: Option<String>,
    pub base_kwargs: Kwargs,
    pub use_responses: bool,
    pub completions: CompletionsHandler,
    pub responses: ResponsesHandler,
    client: reqwest::Client,
}

impl OpenAiProvider {
    /// Audio from `read`, loaded and moved into user messages (the only place
    /// OpenAI takes it); `None` when the request holds no media file.
    fn lift_media(&self, messages: &[ChatMessage]) -> Option<Vec<ChatMessage>> {
        if !crate::media::has_media(messages) {
            return None;
        }
        let model = self.cost_model_id();
        Some(crate::media::lift_to_user_turns(messages, model.as_deref(), crate::media::input_flags(model.as_deref())))
    }

    /// `responses_allowed=false` → `ChatCompletionsOnlyProvider`.
    pub fn new(api_key: &str, model: &str, base_url: &str, model_kwargs: Kwargs, dialect: CompletionsDialect, responses_allowed: bool) -> ProviderResult<Self> {
        if api_key.is_empty() {
            return Err(ProviderError::Invalid("API key is required. Provide it via the provider's environment variable.".into()));
        }
        let headers = vec![("Authorization".to_string(), format!("Bearer {api_key}")), ("Content-Type".to_string(), "application/json".to_string())];
        Ok(Self::with_headers(model, base_url, headers, model_kwargs, dialect, responses_allowed))
    }

    /// Construct with explicit headers (overriding the default headers).
    pub fn with_headers(model: &str, base_url: &str, headers: Vec<(String, String)>, model_kwargs: Kwargs, dialect: CompletionsDialect, responses_allowed: bool) -> Self {
        let base_url = base_url.trim_end_matches('/').to_string();
        let use_responses = responses_allowed && should_use_responses(&model_kwargs);
        Self {
            model: model.into(),
            provider_name: None,
            completions: CompletionsHandler::new(model, &base_url, headers.clone(), dialect),
            responses: ResponsesHandler::new(model, &base_url, headers, base_url == API_BASE_URL),
            base_kwargs: model_kwargs,
            use_responses,
            client: shared_client(),
        }
    }
}

pub fn shared_client() -> reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| crate::http::client_builder().pool_idle_timeout(Duration::from_secs(90)).build().expect("reqwest client")).clone()
}

pub fn should_use_responses(kw: &Kwargs) -> bool {
    if let Some(v) = kw.get("responses_api") {
        return match v {
            Value::Bool(b) => *b,
            Value::Null => false,
            Value::String(s) => !s.is_empty(),
            Value::Number(n) => n.as_f64() != Some(0.0),
            _ => true,
        };
    }
    matches!(kw_str(kw, "thinking_level"), Some(l) if !matches!(l, "none" | "off" | ""))
}

#[async_trait]
impl LlmProvider for OpenAiProvider {
    fn model(&self) -> &str {
        &self.model
    }
    fn provider_name(&self) -> Option<&str> {
        self.provider_name.as_deref()
    }
    fn base_kwargs(&self) -> &Kwargs {
        &self.base_kwargs
    }
    /// Chat Completions chunks carry the response's `id` and Responses streams
    /// the `response.id` of `response.created`, both read as the server sent them.
    fn reports_response_id(&self) -> bool {
        true
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        let merged = self.merged_kwargs(kwargs);
        let lifted = self.lift_media(messages);
        let messages = lifted.as_deref().unwrap_or(messages);
        // Price by the bare model id: the handler carries no provider prefix.
        let cm = Some(self.model.clone());
        if self.use_responses {
            self.responses.chat(&self.client, messages, tools, &merged, cm.as_deref()).await
        } else {
            self.completions.chat(&self.client, messages, tools, &merged, cm.as_deref()).await
        }
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        let merged = self.merged_kwargs(kwargs);
        let lifted = self.lift_media(messages);
        let messages = lifted.as_deref().unwrap_or(messages);
        if self.use_responses {
            self.responses.stream(&self.client, messages, tools, &merged).await
        } else {
            self.completions.stream(&self.client, messages, tools, &merged).await
        }
    }
    async fn web_search(&self, query: &str, max: usize) -> ProviderResult<crate::web_search::WebSearchAnswer> {
        web_search::run(self, query, max).await
    }
}

mod responses;
#[cfg(test)]
mod tests;
mod web_search;
pub use responses::{ResponsesHandler, ResponsesStreamParser};
