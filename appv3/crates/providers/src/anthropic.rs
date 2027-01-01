//! Anthropic Messages API.

mod thinking;

use crate::openai::shared_client;
use crate::registry::get_model_limits;
use crate::sse;
use crate::types::*;
use crate::usage::usage_to_dict;
use async_trait::async_trait;
use futures::StreamExt;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;
use thinking::apply_thinking;

pub const ANTHROPIC_API_BASE: &str = "https://api.anthropic.com";
pub const ANTHROPIC_API_VERSION: &str = "2023-06-01";
/// Beta that allows `thinking.block_binding` (what the API does with a
/// thinking block bound to another conversation prefix).
pub const THINKING_BINDING_BETA: &str = "thinking-binding-controls-2026-08-01";
/// Set on the retry after the API refused a stale thinking block: that attempt
/// asks for the block to be dropped so the turn can finish.
const DROP_STALE_THINKING_KWARG: &str = "anthropic_drop_stale_thinking";
const DEFAULT_MAX_OUTPUT_TOKENS: i64 = 32000;

fn parse_args(s: &str) -> Value {
    if s.is_empty() {
        return json!({});
    }
    serde_json::from_str(s).unwrap_or(json!({}))
}

fn tool_use_block(tc: &ToolCall) -> Value {
    json!({"type": "tool_use", "id": tc.id, "name": tc.function.name, "input": parse_args(&tc.function.arguments)})
}

/// Append a streamed delta to a raw content block's string field in place.
/// Rebuilding the field (`cur + t`) copied the whole accumulated block on
/// every delta, which is quadratic over a long thinking or text block.
fn append_block_text(block: &mut Value, key: &str, text: &str) {
    match block.get_mut(key) {
        Some(Value::String(s)) => s.push_str(text),
        _ => block[key] = Value::String(text.to_string()),
    }
}

fn image_blocks(parts: &[ContentBlock]) -> Vec<Value> {
    let mut blocks = vec![];
    for p in parts {
        match p {
            ContentBlock::Text { text } => {
                if !text.is_empty() {
                    blocks.push(json!({"type": "text", "text": text}));
                }
            }
            ContentBlock::ImageUrl { url, media_type, .. } => {
                let mut src = Map::new();
                src.insert("type".into(), json!("url"));
                src.insert("url".into(), json!(url));
                if let Some(mt) = media_type {
                    src.insert("media_type".into(), json!(mt));
                }
                blocks.push(json!({"type": "image", "source": src}));
            }
            ContentBlock::ImageData { data, media_type } => {
                // A PDF is a `document`: the API refuses an `image` block with a PDF media type.
                let kind = if media_type == "application/pdf" { "document" } else { "image" };
                blocks.push(json!({"type": kind, "source": {"type": "base64", "media_type": media_type, "data": data}}));
            }
            ContentBlock::MediaFile { path, media_type } => {
                blocks.push(json!({"type": "text", "text": crate::media::unavailable_note(path, media_type)}));
            }
        }
    }
    blocks
}

fn blocks_from_raw(a: &AssistantMessage, valid: &HashSet<String>) -> Vec<Value> {
    let by_id: HashMap<&str, &ToolCall> = a.tool_calls.iter().flatten().filter(|t| !t.id.is_empty()).map(|t| (t.id.as_str(), t)).collect();
    let mut blocks = vec![];
    for raw in a.raw_content_blocks.iter().flatten() {
        match raw.get("type").and_then(|v| v.as_str()) {
            Some("thinking") => {
                let sig = raw.get("signature").and_then(|v| v.as_str()).unwrap_or("");
                if !sig.is_empty() {
                    blocks.push(json!({"type": "thinking", "thinking": raw.get("thinking").and_then(|v| v.as_str()).unwrap_or(""), "signature": sig}));
                }
            }
            Some("redacted_thinking") => blocks.push(json!({"type": "redacted_thinking", "data": raw.get("data").cloned().unwrap_or(json!(""))})),
            Some("text") => {
                if let Some(t) = raw.get("text").and_then(|v| v.as_str()).filter(|t| !t.is_empty()) {
                    blocks.push(json!({"type": "text", "text": t}));
                }
            }
            Some("tool_use_ref") => {
                let id = raw.get("id").and_then(|v| v.as_str()).unwrap_or("");
                if let Some(tc) = by_id.get(id) {
                    if valid.contains(&tc.id) {
                        blocks.push(tool_use_block(tc));
                    }
                }
            }
            Some("tool_use") => {
                let id = raw.get("id").and_then(|v| v.as_str()).unwrap_or("");
                if id.is_empty() || !valid.contains(id) {
                    continue;
                }
                match by_id.get(id) {
                    Some(tc) => blocks.push(tool_use_block(tc)),
                    None => blocks.push(raw.clone()),
                }
            }
            _ => {}
        }
    }
    blocks
}

/// Split messages into (system blocks, messages).
pub fn split_messages(messages: &[ChatMessage]) -> (Option<Vec<Value>>, Vec<Value>) {
    let valid: HashSet<String> = messages
        .iter()
        .filter_map(|m| match m {
            ChatMessage::Tool { tool_call_id, .. } if !tool_call_id.is_empty() => Some(tool_call_id.clone()),
            _ => None,
        })
        .collect();
    let mut system_parts: Vec<String> = vec![];
    let mut out: Vec<Value> = vec![];
    for msg in messages {
        match msg {
            ChatMessage::System { content, .. } => {
                if let Some(c) = content.as_ref().filter(|c| !c.is_empty()) {
                    system_parts.push(c.clone());
                }
            }
            ChatMessage::User { content, parts, .. } => {
                let content = content.clone().unwrap_or_default();
                if let Some(parts) = parts.as_ref().filter(|p| !p.is_empty()) {
                    let blocks = image_blocks(parts);
                    if blocks.is_empty() && content.is_empty() {
                        continue;
                    }
                    let c = if blocks.is_empty() { vec![json!({"type": "text", "text": content})] } else { blocks };
                    out.push(json!({"role": "user", "content": c}));
                } else {
                    if content.is_empty() {
                        continue;
                    }
                    out.push(json!({"role": "user", "content": [{"type": "text", "text": content}]}));
                }
            }
            ChatMessage::Assistant(a) if a.raw_content_blocks.as_ref().map(|b| !b.is_empty()).unwrap_or(false) => {
                let blocks = blocks_from_raw(a, &valid);
                if !blocks.is_empty() {
                    out.push(json!({"role": "assistant", "content": blocks}));
                }
            }
            ChatMessage::Assistant(a) if a.tool_calls.as_ref().map(|t| !t.is_empty()).unwrap_or(false) => {
                let mut blocks = vec![];
                if let (Some(r), Some(s)) = (a.reasoning_content.as_ref().filter(|x| !x.is_empty()), a.reasoning_signature.as_ref().filter(|x| !x.is_empty())) {
                    blocks.push(json!({"type": "thinking", "thinking": r, "signature": s}));
                }
                if let Some(r) = &a.redacted_thinking_blocks {
                    blocks.extend(r.iter().cloned());
                }
                if let Some(c) = a.content.as_ref().filter(|c| !c.is_empty()) {
                    blocks.push(json!({"type": "text", "text": c}));
                }
                for tc in a.tool_calls.iter().flatten() {
                    if valid.contains(&tc.id) {
                        blocks.push(tool_use_block(tc));
                    }
                }
                if !blocks.is_empty() {
                    out.push(json!({"role": "assistant", "content": blocks}));
                }
            }
            ChatMessage::Assistant(a) => {
                let content = a.content.clone().unwrap_or_default();
                let redacted: Vec<Value> = a.redacted_thinking_blocks.clone().unwrap_or_default();
                if let (Some(r), Some(s)) = (a.reasoning_content.as_ref().filter(|x| !x.is_empty()), a.reasoning_signature.as_ref().filter(|x| !x.is_empty())) {
                    let mut c = vec![json!({"type": "thinking", "thinking": r, "signature": s})];
                    c.extend(redacted);
                    if !content.is_empty() {
                        c.push(json!({"type": "text", "text": content}));
                    }
                    out.push(json!({"role": "assistant", "content": c}));
                    continue;
                }
                if a.redacted_thinking_blocks.is_some() && !redacted.is_empty() {
                    let mut c = redacted;
                    if !content.is_empty() {
                        c.push(json!({"type": "text", "text": content}));
                    }
                    out.push(json!({"role": "assistant", "content": c}));
                    continue;
                }
                if content.is_empty() {
                    continue;
                }
                out.push(json!({"role": "assistant", "content": [{"type": "text", "text": content}]}));
            }
            ChatMessage::Tool { content, tool_call_id, parts, meta, .. } => {
                let text = content.clone().unwrap_or_default();
                let mut tool_content = json!(text);
                if let Some(parts) = parts.as_ref().filter(|p| !p.is_empty()) {
                    let blocks = image_blocks(parts);
                    if !blocks.is_empty() {
                        tool_content = json!(blocks);
                    }
                }
                let mut rb = Map::new();
                rb.insert("type".into(), json!("tool_result"));
                rb.insert("tool_use_id".into(), json!(tool_call_id));
                rb.insert("content".into(), tool_content);
                if text.starts_with("Error:") && meta.tool_failed() != Some(false) {
                    rb.insert("is_error".into(), json!(true));
                }
                let merge = out.last().map(|l| l["role"] == "user" && l["content"].as_array().map(|c| !c.is_empty() && c[0]["type"] == "tool_result").unwrap_or(false));
                if merge == Some(true) {
                    out.last_mut().unwrap()["content"].as_array_mut().unwrap().push(Value::Object(rb));
                } else {
                    out.push(json!({"role": "user", "content": [Value::Object(rb)]}));
                }
            }
        }
    }
    let system_text = system_parts.join("\n\n");
    let system = if system_text.is_empty() { None } else { Some(vec![json!({"type": "text", "text": system_text, "cache_control": {"type": "ephemeral"}})]) };
    if !out.is_empty() && matches!(messages.last(), Some(ChatMessage::Assistant(_))) {
        let last = out.last_mut().unwrap();
        if last["role"] == "assistant" {
            if let Some(c) = last["content"].as_array() {
                let sanitized: Vec<Value> = c.iter().filter(|b| !matches!(b["type"].as_str(), Some("thinking") | Some("redacted_thinking"))).cloned().collect();
                if sanitized.is_empty() {
                    out.pop();
                } else {
                    last["content"] = json!(sanitized);
                }
            }
        }
    }
    if let Some(last) = out.last_mut() {
        if let Some(c) = last["content"].as_array_mut() {
            if let Some(fb) = c.last_mut() {
                if matches!(fb["type"].as_str(), Some("text") | Some("tool_result")) {
                    fb["cache_control"] = json!({"type": "ephemeral"});
                }
            }
        }
    }
    (system, out)
}

pub fn anthropic_tools(tools: Option<&[ToolSpec]>) -> Option<Vec<Value>> {
    let out: Vec<Value> = tools
        .unwrap_or(&[])
        .iter()
        .filter_map(|t| t.get("function").filter(|f| f.is_object()))
        .map(|f| {
            json!({
                "name": f.get("name").and_then(|v| v.as_str()).unwrap_or(""),
                "description": f.get("description").cloned().unwrap_or(json!("")),
                "input_schema": f.get("parameters").filter(|p| !p.is_null() && p.as_object().map(|o| !o.is_empty()).unwrap_or(true)).cloned().unwrap_or(json!({"type": "object", "properties": {}})),
            })
        })
        .collect();
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn model_name(model: &str) -> String {
    let l = model.to_lowercase();
    l.strip_prefix("anthropic.").map(String::from).unwrap_or(l)
}

/// Whether `kw`'s value counts as set (anything but null, false, empty or 0).
fn truthy(v: &Value) -> bool {
    !v.is_null() && v != &json!(false) && !(v.is_string() && v.as_str() == Some("")) && v != &json!(0)
}

/// Whether Anthropic's own API is the target, where the `thinking.block_binding`
/// setting is known to be accepted. A proxy or a Bedrock/Vertex gateway may
/// reject the setting, so it is only sent here.
fn binding_setting_supported(base_url: &str) -> bool {
    base_url.contains("api.anthropic.com")
}

/// The `input_transformations` entries the binding beta adds to a response: the
/// thinking blocks the API dropped (`thinking_dropped`) or let through after the
/// conversation prefix they were bound to had changed (`thinking_mismatch_allowed`).
/// A `thinking_mismatch_allowed` entry is a silent edit this app otherwise
/// cannot see, so each one is logged.
fn input_transformations(data: &Value) -> Vec<(String, String, String)> {
    data.get("input_transformations")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|t| {
                    let kind = t.get("type").and_then(Value::as_str).unwrap_or("").to_string();
                    let path = t.get("path").and_then(Value::as_str).unwrap_or("").to_string();
                    let reason = t.get("reason").and_then(Value::as_str).unwrap_or("").to_string();
                    (kind, path, reason)
                })
                .collect()
        })
        .unwrap_or_default()
}

fn log_input_transformations(model: &str, data: &Value) {
    for (kind, path, reason) in input_transformations(data) {
        tracing::warn!("anthropic_input_transformation model={} type={} path={} reason={}", model, kind, path, reason);
    }
}

/// Whether an error is the API refusing a replayed thinking block whose prefix
/// changed. Only this refusal is worth the `"drop_block"` retry: every other
/// 400 (a bad tool schema, an over-long prompt) fails the same way again.
fn is_stale_thinking_refusal(e: &ProviderError) -> bool {
    let Some(400) = e.status() else { return false };
    // A stream error carries the message in its text, an HTTP one in its body.
    e.body().contains("bound to a different conversation") || e.to_string().contains("bound to a different conversation")
}

fn finish_reason(stop: Option<&str>) -> Option<String> {
    stop.map(|s| if s == "tool_use" { "tool_calls".to_string() } else { s.to_string() })
}

/// `stop_details` of a `message_delta` (sent with `stop_reason: "refusal"`):
/// on the delta, or top-level on older shapes.
fn stop_details(event: &Value) -> Option<Value> {
    event.pointer("/delta/stop_details").or_else(|| event.get("stop_details")).filter(|v| v.is_object()).cloned()
}

fn prompt_usage(raw: &Value) -> (i64, Option<i64>, Option<i64>) {
    let g = |k: &str| raw.get(k).and_then(|v| v.as_i64()).unwrap_or(0);
    let (nc, cr, cw) = (g("input_tokens"), g("cache_read_input_tokens"), g("cache_creation_input_tokens"));
    (nc + cr + cw, Some(cr).filter(|n| *n != 0), Some(cw).filter(|n| *n != 0))
}

fn stream_error(event: &Value, raw: &str) -> ProviderError {
    let err = event.get("error").filter(|e| e.is_object()).cloned().unwrap_or(json!({}));
    let etype = err.get("type").and_then(|v| v.as_str()).unwrap_or("api_error").to_string();
    let msg = err.get("message").and_then(|v| v.as_str()).unwrap_or("stream error").to_string();
    let status = match etype.as_str() {
        "invalid_request_error" => 400,
        "authentication_error" => 401,
        "permission_error" => 403,
        "not_found_error" => 404,
        "request_too_large" => 413,
        "rate_limit_error" => 429,
        "api_error" => 500,
        "overloaded_error" => 529,
        _ => 500,
    };
    ProviderError::Http {
        status,
        body: raw.to_string(),
        headers: vec![("content-type".into(), "application/json".into())],
        message: format!("Anthropic stream error (HTTP {status}): {etype}: {msg}"),
    }
}

pub struct AnthropicProvider {
    pub model: String,
    pub provider_name: Option<String>,
    pub base_url: String,
    pub base_kwargs: Kwargs,
    headers: std::sync::RwLock<Vec<(String, String)>>,
    /// Always use `/v1/messages?beta=true`.
    pub beta: bool,
    /// Request timeout; `None` = no timeout.
    pub timeout: Option<Duration>,
    client: reqwest::Client,
}

/// Request headers from the API key and `extra`, optionally using the API-key header.
pub fn build_headers(api_key: &str, extra: &[(String, String)], use_api_key_header: bool) -> Vec<(String, String)> {
    let mut h: Vec<(String, String)> = vec![("anthropic-version".into(), ANTHROPIC_API_VERSION.into()), ("content-type".into(), "application/json".into())];
    for (k, v) in extra {
        match h.iter_mut().find(|(hk, _)| hk == k) {
            Some(slot) => slot.1 = v.clone(),
            None => h.push((k.clone(), v.clone())),
        }
    }
    if use_api_key_header {
        match h.iter_mut().find(|(hk, _)| hk == "x-api-key") {
            Some(slot) => slot.1 = api_key.to_string(),
            None => h.push(("x-api-key".into(), api_key.to_string())),
        }
    }
    h
}

impl AnthropicProvider {
    pub fn new(api_key: &str, model: &str, base_url: &str, model_kwargs: Kwargs) -> ProviderResult<Self> {
        Self::with_options(api_key, model, base_url, model_kwargs, &[], true, false, Some(Duration::from_secs(120)))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn with_options(
        api_key: &str,
        model: &str,
        base_url: &str,
        model_kwargs: Kwargs,
        extra_headers: &[(String, String)],
        use_api_key_header: bool,
        beta: bool,
        timeout: Option<Duration>,
    ) -> ProviderResult<Self> {
        if api_key.is_empty() {
            return Err(ProviderError::Invalid("Anthropic API key is required. Set ANTHROPIC_API_KEY.".into()));
        }
        Ok(Self {
            model: model.into(),
            provider_name: None,
            base_url: base_url.trim_end_matches('/').into(),
            base_kwargs: model_kwargs,
            headers: std::sync::RwLock::new(build_headers(api_key, extra_headers, use_api_key_header)),
            beta,
            timeout,
            client: shared_client(),
        })
    }

    /// Replace the request headers (OAuth plugins refresh them per call).
    pub fn set_headers(&self, headers: Vec<(String, String)>) {
        *self.headers.write().unwrap() = headers;
    }

    /// One built-in web search (`web_search_20250305`) for `messages`: the
    /// prompt as [`crate::web_search::prompt`] builds it, after a plugin
    /// rewrote it (an OAuth plugin adds the system text its login needs).
    pub async fn web_search_messages(&self, messages: &[ChatMessage], max: usize) -> ProviderResult<crate::web_search::WebSearchAnswer> {
        let (system, msgs) = split_messages(messages);
        let mut body = json!({
            "model": self.model,
            "max_tokens": crate::web_search::MAX_OUTPUT_TOKENS,
            "messages": msgs,
            "tools": [{"type": "web_search_20250305", "name": "web_search", "max_uses": 2}],
        });
        if let Some(s) = system {
            body["system"] = json!(s);
        }
        let url = format!("{}{}", self.base_url, self.path(&self.base_kwargs));
        let resp = sse::send_checked(self.request(&url, &body).timeout(Duration::from_secs(120)), "anthropic_web_search").await?;
        let data: Value = resp.json().await.map_err(ProviderError::from_reqwest)?;
        let (answer, results) = crate::web_search::parse_anthropic(&data)?;
        crate::web_search::finish(answer, results, max)
    }

    fn max_output_default(&self) -> i64 {
        get_model_limits(Some(&format!("anthropic:{}", model_name(&self.model)))).max_completion_tokens.unwrap_or(DEFAULT_MAX_OUTPUT_TOKENS)
    }

    pub fn payload(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kw: &Kwargs) -> Value {
        let (system, msgs) = split_messages(messages);
        let limits = get_model_limits(Some(&format!("anthropic:{}", self.model)));
        let max_tokens = match kw_i64(kw, "max_tokens") {
            Some(r) => match limits.max_completion_tokens {
                Some(l) => r.min(l),
                None => r,
            },
            None => self.max_output_default(),
        };
        let mut p = Map::new();
        p.insert("model".into(), json!(self.model));
        p.insert("messages".into(), Value::Array(msgs));
        p.insert("max_tokens".into(), json!(max_tokens));
        if let Some(s) = system {
            p.insert("system".into(), json!(s));
        }
        if let Some(mut t) = anthropic_tools(tools) {
            // Tools come before the system text in the cached prefix. The system
            // text can differ per chat (a sign-in plugin starts it with a line
            // made from the first message), so the tools get a mark of their
            // own and new chats still read them from the cache.
            if let Some(last) = t.last_mut() {
                last["cache_control"] = json!({"type": "ephemeral"});
            }
            p.insert("tools".into(), json!(t));
            match kw.get("tool_choice") {
                Some(Value::String(s)) if s == "none" => {
                    p.insert("tool_choice".into(), json!({"type": "none"}));
                }
                Some(v) if !v.is_null() => {
                    p.insert("tool_choice".into(), v.clone());
                }
                _ => {}
            }
        }
        if let Some(tier) = kw_str(kw, "service_tier").filter(|s| !s.is_empty()) {
            if self.base_url.contains("api.anthropic.com") {
                p.insert("service_tier".into(), json!(tier));
            }
        }
        apply_thinking(&self.model, kw, &mut p);
        // A thinking block sent back is checked against the conversation that
        // produced it. Ask for the refusal (`"error"`) so a stale block is a
        // visible 400 that [`Self::chat`] and [`Self::stream`] retry once with
        // `"drop_block"`, as later calls replaying a refused block do at once:
        // sending the drop on every request hides those refusals, which the
        // API docs say not to do. The setting is sent only on Anthropic's own
        // API, which is known to accept it; a proxy or a Bedrock/Vertex gateway
        // may reject it. The beta header still goes on every request: it makes
        // the response report blocks the API dropped or let through
        // (`input_transformations`), without changing what the model receives.
        if binding_setting_supported(&self.base_url) {
            let drop = kw.get(DROP_STALE_THINKING_KWARG).map(truthy).unwrap_or(false) || thinking::replays_refused(p.get("messages").unwrap_or(&Value::Null));
            let behavior = if drop { "drop_block" } else { "error" };
            if let Some(t) = p.get_mut("thinking").and_then(Value::as_object_mut).filter(|t| t.get("type") == Some(&json!("adaptive"))) {
                t.insert("block_binding".into(), json!({"prefix_mismatch_behavior": behavior}));
            }
        }
        Value::Object(p)
    }

    fn path(&self, kw: &Kwargs) -> String {
        let beta = kw.get("anthropic_beta").map(|v| !v.is_null() && v != &json!(false) && v != &json!("")).unwrap_or(false);
        if beta || self.beta {
            "/v1/messages?beta=true".into()
        } else {
            "/v1/messages".into()
        }
    }

    fn request(&self, url: &str, body: &Value) -> reqwest::RequestBuilder {
        // Headers before `json()`, which would otherwise add a second Content-Type.
        let mut r = self.client.post(url);
        // The binding beta is sent on every request to Anthropic's own API, not
        // only when a binding value is set: it makes the response report the
        // thinking blocks the API dropped or let through (`input_transformations`)
        // and does not change what the model receives.
        let binding = binding_setting_supported(&self.base_url);
        let mut beta_sent = false;
        for (k, v) in self.headers.read().unwrap().iter() {
            if binding && k.eq_ignore_ascii_case("anthropic-beta") {
                beta_sent = true;
                r = r.header(k, if v.split(',').any(|b| b.trim() == THINKING_BINDING_BETA) { v.clone() } else { format!("{v},{THINKING_BINDING_BETA}") });
            } else {
                r = r.header(k, v);
            }
        }
        if binding && !beta_sent {
            r = r.header("anthropic-beta", THINKING_BINDING_BETA);
        }
        r.json(body)
    }

    pub fn parse_response(&self, data: &Value) -> AssistantMessage {
        log_input_transformations(&self.model, data);
        let blocks = data.get("content").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let join = |t: &str, k: &str| blocks.iter().filter(|b| b["type"] == t).map(|b| b.get(k).and_then(|v| v.as_str()).unwrap_or("")).collect::<String>();
        let text = join("text", "text");
        let reasoning = join("thinking", "thinking");
        let sig = join("thinking", "signature");
        let redacted: Vec<Value> =
            blocks.iter().filter(|b| b["type"] == "redacted_thinking").map(|b| json!({"type": "redacted_thinking", "data": b.get("data").cloned().unwrap_or(json!(""))})).collect();
        let tcs: Vec<ToolCall> = blocks
            .iter()
            .filter(|b| b["type"] == "tool_use")
            .map(|b| {
                ToolCall::new(
                    b["id"].as_str().unwrap_or(""),
                    b["name"].as_str().unwrap_or(""),
                    b.get("input").filter(|v| !v.is_null()).map(Value::to_string).unwrap_or_else(|| "{}".into()),
                )
            })
            .collect();
        let raw: Vec<Value> = blocks
            .iter()
            .filter_map(|b| match b["type"].as_str() {
                Some("thinking") => {
                    Some(json!({"type": "thinking", "thinking": b.get("thinking").cloned().unwrap_or(json!("")), "signature": b.get("signature").cloned().unwrap_or(json!(""))}))
                }
                Some("redacted_thinking") => Some(json!({"type": "redacted_thinking", "data": b.get("data").cloned().unwrap_or(json!(""))})),
                Some("text") => Some(json!({"type": "text", "text": b.get("text").cloned().unwrap_or(json!(""))})),
                Some("tool_use") => Some(json!({"type": "tool_use_ref", "id": b["id"].as_str().unwrap_or("")})),
                _ => None,
            })
            .collect();
        let mut a = AssistantMessage {
            content: Some(text).filter(|s| !s.is_empty()),
            reasoning_content: Some(reasoning).filter(|s| !s.is_empty()),
            reasoning_signature: Some(sig).filter(|s| !s.is_empty()),
            tool_calls: if tcs.is_empty() { None } else { Some(tcs) },
            redacted_thinking_blocks: if redacted.is_empty() { None } else { Some(redacted) },
            raw_content_blocks: if raw.is_empty() { None } else { Some(raw) },
            ..Default::default()
        };
        if let Some(u) = data.get("usage").filter(|u| u.is_object()) {
            let (pt, cr, cw) = prompt_usage(u);
            let ct = u.get("output_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
            let usage = Usage { prompt_tokens: pt, completion_tokens: ct, total_tokens: pt + ct, cached_tokens: cr, cache_write_tokens: cw, ..Default::default() };
            let mut extra = Map::new();
            extra.insert("usage".into(), usage_to_dict(&usage, self.cost_model_id().as_deref()));
            a.meta.extra = Some(extra);
        }
        a
    }

    /// One `chat` request. Split out so `chat` can retry a refusal once with
    /// the stale thinking block dropped.
    async fn chat_once(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, merged: &Kwargs) -> ProviderResult<AssistantMessage> {
        let body = self.payload(messages, tools, merged);
        let url = format!("{}{}", self.base_url, self.path(merged));
        let mut req = self.request(&url, &body);
        if let Some(t) = self.timeout {
            req = req.timeout(t);
        }
        let resp = sse::send_checked(req, "anthropic_chat").await?;
        let data: Value = resp.json().await.map_err(ProviderError::from_reqwest)?;
        Ok(self.parse_response(&data))
    }

    /// One `stream` request, as in `chat_once`.
    async fn stream_once(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, merged: &Kwargs) -> ProviderResult<ChunkStream> {
        let mut body = self.payload(messages, tools, merged);
        body["stream"] = json!(true);
        let url = format!("{}{}", self.base_url, self.path(merged));
        // httpx timeouts bound each read, not the whole stream.
        let resp = sse::send_stream(self.request(&url, &body), self.timeout, "anthropic_stream").await?;
        self.stream_lines(sse::lines_idle(resp, self.timeout))
    }

    /// Turn the `data:` lines of a Messages stream into the chunk stream (the
    /// SSE loop). Bedrock Runtime feeds it the events it unwraps from its own framing.
    pub(crate) fn stream_lines(&self, lines: impl futures::Stream<Item = ProviderResult<String>> + Send + 'static) -> ProviderResult<ChunkStream> {
        let model = self.model.clone();
        let chunk_id = format!("anthropic-{}", now_ts());
        let s = async_stream::stream! {
            futures::pin_mut!(lines);
            let mut usage = Usage::default();
            let mut tool_idx: HashMap<i64, i64> = HashMap::new();
            let mut raw_blocks: HashMap<i64, Value> = HashMap::new();
            let mut order: Vec<i64> = vec![];
            // The stream ends with `message_stop`; one that runs out before
            // it is a cut connection, not a finished reply.
            let mut terminal = false;
            let mk = |delta: ChatCompletionDelta, usage: Option<Usage>, fr: Option<String>| ChatCompletionChunk::delta(&chunk_id, &model, delta, fr, usage);
            while let Some(line) = lines.next().await {
                let line = match line {
                    Ok(l) => l,
                    Err(e) => {
                        // A read error after the terminal event must not fail
                        // a finished reply: the provider said it was complete.
                        if !terminal {
                            yield Err(e);
                            return;
                        }
                        break;
                    }
                };
                let Some(raw) = crate::sse::data(&line) else { continue };
                if raw == "[DONE]" { terminal = true; break; }
                let event: Value = match serde_json::from_str(raw) {
                    Ok(v) => v,
                    Err(e) => { yield Err(ProviderError::Other(format!("{e}"))); return; }
                };
                let et = event.get("type").and_then(|v| v.as_str()).unwrap_or("");
                if et == "error" { yield Err(stream_error(&event, raw)); return; }
                if et == "message_stop" { terminal = true; }
                match et {
                    "message_start" => {
                        log_input_transformations(&model, &event);
                        if let Some(u) = event.pointer("/message/usage").filter(|u| u.is_object()) {
                            let (pt, cr, cw) = prompt_usage(u);
                            usage.prompt_tokens = pt; usage.cached_tokens = cr; usage.cache_write_tokens = cw;
                        }
                    }
                    "content_block_start" => {
                        let cb = &event["content_block"];
                        if !cb.is_object() { continue; }
                        let bi = event.get("index").and_then(|v| v.as_i64()).unwrap_or(0);
                        match cb["type"].as_str() {
                            Some("redacted_thinking") => {
                                let b = json!({"type": "redacted_thinking", "data": cb.get("data").cloned().unwrap_or(json!(""))});
                                raw_blocks.insert(bi, b.clone()); order.push(bi);
                                yield Ok(mk(ChatCompletionDelta { redacted_thinking_block: Some(b), ..Default::default() }, None, None));
                            }
                            Some("thinking") => { raw_blocks.insert(bi, json!({"type": "thinking", "thinking": "", "signature": ""})); order.push(bi); }
                            Some("text") => { raw_blocks.insert(bi, json!({"type": "text", "text": ""})); order.push(bi); }
                            Some("tool_use") => {
                                let id = cb.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                raw_blocks.insert(bi, json!({"type": "tool_use_ref", "id": id})); order.push(bi);
                                let n = tool_idx.len() as i64;
                                let ti = *tool_idx.entry(bi).or_insert(n);
                                yield Ok(mk(ChatCompletionDelta { tool_calls: Some(vec![ToolCallDelta { index: Some(ti), id: Some(id),
                                    function: Some(FunctionCallDelta { name: Some(cb.get("name").and_then(|v| v.as_str()).unwrap_or("").into()), arguments: Some(String::new()), ..Default::default() }) }]), ..Default::default() }, None, None));
                            }
                            _ => {}
                        }
                    }
                    "message_delta" => {
                        let stop = event.pointer("/delta/stop_reason").and_then(|v| v.as_str());
                        if let Some(u) = event.get("usage").filter(|u| u.is_object()) {
                            usage.completion_tokens = u.get("output_tokens").and_then(|v| v.as_i64()).unwrap_or(0);
                            usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
                        }
                        let delta = ChatCompletionDelta { stop_details: stop_details(&event), ..Default::default() };
                        yield Ok(mk(delta, Some(usage.clone()), finish_reason(stop)));
                    }
                    _ => {
                        let Some(delta) = event.get("delta").filter(|d| d.is_object()) else { continue };
                        let dt = delta.get("type").and_then(|v| v.as_str());
                        let bi = event.get("index").and_then(|v| v.as_i64()).unwrap_or(0);
                        if let Some(t) = delta.get("thinking").and_then(|v| v.as_str()) {
                            if let Some(b) = raw_blocks.get_mut(&bi).filter(|b| b["type"] == "thinking") {
                                append_block_text(b, "thinking", t);
                            }
                            yield Ok(mk(ChatCompletionDelta { reasoning_content: Some(t.into()), ..Default::default() }, None, None));
                        } else if dt == Some("signature_delta") && delta.get("signature").map(|v| v.is_string()).unwrap_or(false) {
                            let s = delta["signature"].as_str().unwrap();
                            if let Some(b) = raw_blocks.get_mut(&bi).filter(|b| b["type"] == "thinking") {
                                append_block_text(b, "signature", s);
                            }
                            yield Ok(mk(ChatCompletionDelta { reasoning_signature: Some(s.into()), ..Default::default() }, None, None));
                        } else if let Some(t) = delta.get("text").and_then(|v| v.as_str()) {
                            if let Some(b) = raw_blocks.get_mut(&bi).filter(|b| b["type"] == "text") {
                                append_block_text(b, "text", t);
                            }
                            yield Ok(mk(ChatCompletionDelta { content: Some(t.into()), ..Default::default() }, None, None));
                        } else if dt == Some("input_json_delta") && delta.get("partial_json").map(|v| v.is_string()).unwrap_or(false) {
                            let n = tool_idx.len() as i64;
                            let ti = *tool_idx.entry(bi).or_insert(n);
                            yield Ok(mk(ChatCompletionDelta { tool_calls: Some(vec![ToolCallDelta { index: Some(ti), id: None,
                                function: Some(FunctionCallDelta { arguments: Some(delta["partial_json"].as_str().unwrap().into()), ..Default::default() }) }]), ..Default::default() }, None, None));
                        }
                    }
                }
            }
            if !terminal {
                yield Err(ProviderError::StreamCut("the Messages stream ended before message_stop".into()));
                return;
            }
            if !order.is_empty() {
                let blocks: Vec<Value> = order.iter().filter_map(|i| raw_blocks.remove(i)).collect();
                yield Ok(mk(ChatCompletionDelta { anthropic_raw_blocks: Some(blocks), ..Default::default() }, None, None));
            }
        };
        Ok(Box::pin(s))
    }
}

#[async_trait]
impl LlmProvider for AnthropicProvider {
    fn model(&self) -> &str {
        &self.model
    }
    fn provider_name(&self) -> Option<&str> {
        self.provider_name.as_deref()
    }
    fn base_kwargs(&self) -> &Kwargs {
        &self.base_kwargs
    }
    async fn web_search(&self, query: &str, max: usize) -> ProviderResult<crate::web_search::WebSearchAnswer> {
        self.web_search_messages(&[ChatMessage::user(crate::web_search::prompt(query))], max).await
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        let merged = self.merged_kwargs(kwargs);
        match self.chat_once(messages, tools, &merged).await {
            // The API refused a thinking block bound to an earlier prefix: ask
            // once more with the block dropped, so the turn can finish.
            Err(e) if is_stale_thinking_refusal(&e) => {
                tracing::warn!("anthropic_stale_thinking_retry model={} reason=prefix_mismatch", self.model);
                thinking::remember_refused(&self.payload(messages, tools, &merged)["messages"]);
                let mut retry = merged.clone();
                retry.insert(DROP_STALE_THINKING_KWARG.into(), json!(true));
                self.chat_once(messages, tools, &retry).await
            }
            r => r,
        }
    }

    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        let merged = self.merged_kwargs(kwargs);
        match self.stream_once(messages, tools, &merged).await {
            // As in `chat`: one more attempt with the stale block dropped.
            Err(e) if is_stale_thinking_refusal(&e) => {
                tracing::warn!("anthropic_stale_thinking_retry model={} stream=true reason=prefix_mismatch", self.model);
                thinking::remember_refused(&self.payload(messages, tools, &merged)["messages"]);
                let mut retry = merged.clone();
                retry.insert(DROP_STALE_THINKING_KWARG.into(), json!(true));
                self.stream_once(messages, tools, &retry).await
            }
            r => r,
        }
    }
}

#[cfg(test)]
mod tests;
