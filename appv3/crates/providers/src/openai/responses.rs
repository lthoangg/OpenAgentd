// ── Responses API ───────────────────────────────────────────────────────────
use super::{copilot_headers, py_str_or_empty, sanitize_tool_pairs, set_header, CodexTurn, Flavor, CODEX_NO_SERVICE_TIER, CODEX_TURN_STATE_HEADER, DEFAULT_REQUEST_TIMEOUT};
use crate::sse;
use crate::types::*;
use crate::usage::usage_to_dict;
use futures::StreamExt;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct ResponsesHandler {
    pub model: String,
    pub base_url: String,
    pub headers: Vec<(String, String)>,
    pub preserve_stateless_reasoning: bool,
    pub request_timeout: Duration,
    pub flavor: Flavor,
}

pub(super) fn resp_parts(parts: &[ContentBlock]) -> Vec<Value> {
    parts
        .iter()
        .map(|p| match p {
            ContentBlock::Text { text } => json!({"type": "input_text", "text": text}),
            ContentBlock::ImageUrl { url, detail, .. } => {
                json!({"type": "input_image", "image_url": url, "detail": detail.clone().unwrap_or_else(|| "auto".into())})
            }
            ContentBlock::ImageData { data, media_type } if media_type == "application/pdf" => {
                json!({"type": "input_file", "filename": "document.pdf", "file_data": format!("data:{media_type};base64,{data}")})
            }
            ContentBlock::ImageData { data, media_type } if media_type.starts_with("audio/") => {
                json!({"type": "input_audio", "audio_url": format!("data:{media_type};base64,{data}")})
            }
            ContentBlock::ImageData { data, media_type } => {
                json!({"type": "input_image", "image_url": format!("data:{media_type};base64,{data}"), "detail": "auto"})
            }
            ContentBlock::MediaFile { path, media_type } => json!({"type": "input_text", "text": crate::media::unavailable_note(path, media_type)}),
        })
        .collect()
}

impl ResponsesHandler {
    pub fn new(model: &str, base_url: &str, headers: Vec<(String, String)>, preserve_stateless_reasoning: bool) -> Self {
        Self { model: model.into(), base_url: base_url.into(), headers, preserve_stateless_reasoning, request_timeout: DEFAULT_REQUEST_TIMEOUT, flavor: Flavor::Plain }
    }

    pub(super) fn codex(&self) -> Option<&Arc<CodexTurn>> {
        match &self.flavor {
            Flavor::Codex(t) => Some(t),
            _ => None,
        }
    }

    pub fn convert_messages(&self, messages: &[ChatMessage]) -> Vec<Value> {
        let mut items = self.convert_messages_base(messages);
        if self.codex().is_some() {
            // Codex: tag message items and send text-only user turns as
            // explicit `input_text` parts.
            for item in items.iter_mut() {
                let Some(obj) = item.as_object_mut() else { continue };
                let role = obj.get("role").and_then(|r| r.as_str()).map(String::from);
                if matches!(role.as_deref(), Some("user" | "assistant")) && !obj.contains_key("type") {
                    obj.insert("type".into(), json!("message"));
                }
                if role.as_deref() == Some("user") {
                    if let Some(Value::String(s)) = obj.get("content") {
                        let s = s.clone();
                        obj.insert("content".into(), json!([{"type": "input_text", "text": s}]));
                    }
                }
            }
        }
        items
    }

    fn convert_messages_base(&self, messages: &[ChatMessage]) -> Vec<Value> {
        let mut items = vec![];
        for msg in messages {
            match msg {
                ChatMessage::System { content, .. } => items.push(json!({"role": "system", "content": content.clone().unwrap_or_default()})),
                ChatMessage::User { content, parts, .. } => {
                    if let Some(p) = parts.as_ref().filter(|p| !p.is_empty()) {
                        items.push(json!({"role": "user", "content": resp_parts(p)}));
                    } else {
                        items.push(json!({"role": "user", "content": content.clone().unwrap_or_default()}));
                    }
                }
                ChatMessage::Assistant(a) => {
                    for ri in a.reasoning_items.iter().flatten() {
                        let mut item = Map::new();
                        item.insert("type".into(), json!("reasoning"));
                        item.insert("summary".into(), json!(ri.summary));
                        item.insert("encrypted_content".into(), json!(ri.encrypted_content));
                        if let Some(id) = &ri.id {
                            item.insert("id".into(), json!(id));
                        }
                        items.push(Value::Object(item));
                    }
                    if let Some(c) = a.content.as_ref().filter(|c| !c.is_empty()) {
                        items.push(json!({"role": "assistant", "content": [{"type": "output_text", "text": c}]}));
                    }
                    for tc in a.tool_calls.iter().flatten() {
                        if !tc.id.is_empty() {
                            items.push(json!({"type": "function_call", "call_id": tc.id, "name": tc.function.name, "arguments": tc.function.arguments}));
                        }
                    }
                }
                ChatMessage::Tool { content, tool_call_id, parts, .. } => {
                    if tool_call_id.is_empty() {
                        continue;
                    }
                    let output = match parts.as_ref().filter(|p| !p.is_empty()) {
                        // The Responses API accepts text parts only inside a
                        // function_call_output; a tool result carrying an
                        // image is demoted to its text (some servers, e.g. a
                        // self-hosted vLLM, reject any other part there).
                        Some(p) if p.iter().all(|b| matches!(b, ContentBlock::Text { .. })) => json!(resp_parts(p)),
                        Some(p) => json!(p
                            .iter()
                            .filter_map(|b| match b {
                                ContentBlock::Text { text } => Some(text.clone()),
                                _ => None,
                            })
                            .collect::<Vec<_>>()
                            .join("\n")),
                        None => json!(content.clone().unwrap_or_default()),
                    };
                    items.push(json!({"type": "function_call_output", "call_id": tool_call_id, "output": output}));
                }
            }
        }
        items
    }

    pub fn build_request(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, stream: bool, merged: &Kwargs) -> Value {
        let Some(turn) = self.codex() else {
            return Value::Object(self.build_request_base(messages, tools, stream, merged));
        };
        // `_CodexResponsesHandler.build_request`.
        let mut system_parts: Vec<String> = vec![];
        let mut non_system: Vec<ChatMessage> = vec![];
        for m in messages {
            match m {
                ChatMessage::System { content, .. } => {
                    if let Some(c) = content.as_ref().filter(|c| !c.is_empty()) {
                        system_parts.push(c.clone());
                    }
                }
                other => non_system.push(other.clone()),
            }
        }
        // A new turn (anything but a tool result last) drops the sticky token.
        if !matches!(non_system.last(), Some(ChatMessage::Tool { .. })) {
            *turn.turn_state.lock().unwrap() = None;
        }
        let mut body = self.build_request_base(&non_system, tools, stream, merged);
        body.shift_remove("max_output_tokens");
        let instructions = system_parts.join("\n\n");
        if !instructions.is_empty() {
            body.insert("instructions".into(), json!(instructions));
        } else {
            body.shift_remove("instructions");
        }
        body.insert("store".into(), json!(false));
        body.insert("tool_choice".into(), merged.get("tool_choice").cloned().unwrap_or(json!("auto")));
        body.insert("parallel_tool_calls".into(), json!(true));
        body.insert("include".into(), json!(["reasoning.encrypted_content"]));
        match merged.get("prompt_cache_key").filter(|v| !v.is_null()) {
            Some(k) => {
                body.insert("prompt_cache_key".into(), k.clone());
            }
            None => {
                if let Some(sid) = merged.get("session_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    body.insert("prompt_cache_key".into(), json!(sid));
                }
            }
        }
        let tier = py_str_or_empty(merged.get("service_tier")).to_lowercase();
        if !CODEX_NO_SERVICE_TIER.contains(&tier.as_str()) {
            body.insert("service_tier".into(), json!(tier));
        }
        Value::Object(body)
    }

    fn build_request_base(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, stream: bool, merged: &Kwargs) -> Map<String, Value> {
        let mut body = Map::new();
        body.insert("model".into(), json!(self.model));
        body.insert("input".into(), Value::Array(self.convert_messages(&sanitize_tool_pairs(messages))));
        body.insert("stream".into(), json!(stream));
        if self.preserve_stateless_reasoning {
            body.insert("store".into(), json!(false));
            body.insert("include".into(), json!(["reasoning.encrypted_content"]));
        }
        let rtools: Vec<Value> = tools
            .unwrap_or(&[])
            .iter()
            .filter(|t| t.get("type").and_then(|v| v.as_str()) == Some("function"))
            .map(|t| {
                let f = &t["function"];
                json!({"type": "function", "name": f["name"], "description": f.get("description").cloned().unwrap_or(json!("")),
                       "parameters": f.get("parameters").cloned().unwrap_or(json!({}))})
            })
            .collect();
        if !rtools.is_empty() {
            body.insert("tools".into(), json!(rtools));
            if let Some(tc) = merged.get("tool_choice").filter(|v| !v.is_null()) {
                body.insert("tool_choice".into(), tc.clone());
            }
        }
        if let Some(k) = merged.get("prompt_cache_key").filter(|v| !v.is_null()) {
            body.insert("prompt_cache_key".into(), k.clone());
        }
        if let Some(mt) = merged.get("max_tokens").filter(|v| !v.is_null()) {
            body.insert("max_output_tokens".into(), mt.clone());
        }
        if let Some(tier) = kw_str(merged, "service_tier").filter(|s| !s.is_empty()) {
            if self.base_url.contains("api.openai.com") {
                body.insert("service_tier".into(), json!(tier));
            }
        }
        self.customize_thinking(merged, &mut body);
        body
    }

    fn customize_thinking(&self, merged: &Kwargs, body: &mut Map<String, Value>) {
        if let Some(turn) = self.codex() {
            let level = merged.get("thinking_level").filter(|v| !v.is_null());
            if matches!(level.and_then(|v| v.as_str()), Some("none" | "off")) {
                body.insert("reasoning".into(), json!({"effort": super::official_off_effort(&self.model)}));
                return;
            }
            let effort = match level {
                Some(v) if !py_str_or_empty(Some(v)).is_empty() => v.clone(),
                _ => json!("medium"),
            };
            let mut r = Map::new();
            r.insert("effort".into(), effort);
            if turn.supports_reasoning_summary {
                r.insert("summary".into(), json!("auto"));
            }
            body.insert("reasoning".into(), Value::Object(r));
            return;
        }
        match kw_str(merged, "thinking_level") {
            Some("none") | Some("off") => {
                let effort = if self.base_url.contains("api.openai.com") { super::official_off_effort(&self.model) } else { "none" };
                body.insert("reasoning".into(), json!({"effort": effort}));
            }
            Some(l) if !l.is_empty() => {
                body.insert("reasoning".into(), json!({"effort": l, "summary": "auto"}));
            }
            _ => {}
        }
    }

    /// `_prepare_request_headers(body)`.
    pub fn request_headers(&self, body: &Value, merged: &Kwargs) -> Vec<(String, String)> {
        match &self.flavor {
            Flavor::Plain => self.headers.clone(),
            Flavor::Grok => crate::grok::request_headers(&self.headers, merged),
            Flavor::Copilot(_) => {
                let items = body.get("input").and_then(|m| m.as_array()).cloned().unwrap_or_default();
                copilot_headers(&self.headers, &items, true)
            }
            Flavor::Codex(turn) => {
                let model = body.get("model").and_then(|v| v.as_str()).filter(|s| !s.is_empty()).unwrap_or(&self.model);
                let mut hint = format!("model={model}");
                if let Some(t) = body.get("service_tier").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    hint.push_str(&format!(";tier={t}"));
                }
                let mut h = self.headers.clone();
                set_header(&mut h, "x-codex-routing-hint", &hint);
                if let Some(sid) = merged.get("session_id").and_then(|v| v.as_str()) {
                    if !sid.is_empty() {
                        set_header(&mut h, "session-id", sid);
                    }
                }
                if let Some(ts) = turn.turn_state.lock().unwrap().clone().filter(|s| !s.is_empty()) {
                    set_header(&mut h, CODEX_TURN_STATE_HEADER, &ts);
                }
                h
            }
        }
    }

    /// `on_response_headers` — Codex captures the turn's first sticky token.
    fn on_response_headers(&self, resp: &reqwest::Response) {
        let Some(turn) = self.codex() else { return };
        let mut ts = turn.turn_state.lock().unwrap();
        if ts.as_deref().map(|s| !s.is_empty()).unwrap_or(false) {
            return;
        }
        if let Some(v) = resp.headers().get(CODEX_TURN_STATE_HEADER).and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty()) {
            *ts = Some(v.to_string());
        }
    }

    pub(super) fn request(&self, client: &reqwest::Client, body: &Value, merged: &Kwargs) -> reqwest::RequestBuilder {
        // Headers before `json()` (see `CompletionsHandler::request`): Codex
        // rejects a doubled Content-Type with HTTP 400.
        let mut req = client.post(format!("{}/responses", self.base_url));
        for (k, v) in self.request_headers(body, merged) {
            req = req.header(k, v);
        }
        req.json(body)
    }

    pub(super) fn usage_of(u: &Value) -> Usage {
        let i = |k: &str| u.get(k).and_then(|v| v.as_i64()).unwrap_or(0);
        Usage {
            prompt_tokens: i("input_tokens"),
            completion_tokens: i("output_tokens"),
            total_tokens: i("total_tokens"),
            cached_tokens: u.pointer("/input_tokens_details/cached_tokens").and_then(|v| v.as_i64()).filter(|n| *n != 0),
            thoughts_tokens: u.pointer("/output_tokens_details/reasoning_tokens").and_then(|v| v.as_i64()).filter(|n| *n != 0),
            ..Default::default()
        }
    }

    pub fn parse_response(&self, data: &Value, cost_model: Option<&str>) -> AssistantMessage {
        let mut content = vec![];
        let mut reasoning = vec![];
        let mut items = vec![];
        let mut tcs = vec![];
        for item in data.get("output").and_then(|v| v.as_array()).into_iter().flatten() {
            match item.get("type").and_then(|v| v.as_str()).unwrap_or("") {
                "message" => {
                    for p in item.get("content").and_then(|v| v.as_array()).into_iter().flatten() {
                        if p["type"] == "output_text" {
                            content.push(p["text"].as_str().unwrap_or("").to_string());
                        }
                    }
                }
                "reasoning" => {
                    for s in item.get("summary").and_then(|v| v.as_array()).into_iter().flatten() {
                        if s["type"] == "summary_text" {
                            reasoning.push(s["text"].as_str().unwrap_or("").to_string());
                        }
                    }
                    if let Some(enc) = item.get("encrypted_content").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        items.push(EncryptedReasoningItem {
                            id: item.get("id").and_then(|v| v.as_str()).map(String::from),
                            summary: item.get("summary").and_then(|v| v.as_array()).cloned().unwrap_or_default(),
                            encrypted_content: enc.into(),
                        });
                    }
                }
                "function_call" => {
                    let id = item.get("call_id").or_else(|| item.get("id")).and_then(|v| v.as_str()).unwrap_or("");
                    tcs.push(ToolCall::new(id, item["name"].as_str().unwrap_or(""), item.get("arguments").and_then(|v| v.as_str()).unwrap_or("{}")));
                }
                _ => {}
            }
        }
        let mut extra = Map::new();
        if let Some(u) = data.get("usage").filter(|u| u.as_object().map(|o| !o.is_empty()).unwrap_or(false)) {
            extra.insert("usage".into(), usage_to_dict(&Self::usage_of(u), cost_model));
        }
        let mut a = AssistantMessage {
            content: if content.is_empty() { None } else { Some(content.join("\n")) },
            reasoning_content: if reasoning.is_empty() { None } else { Some(reasoning.join("\n\n")) },
            reasoning_items: if items.is_empty() { None } else { Some(items) },
            tool_calls: if tcs.is_empty() { None } else { Some(tcs) },
            ..Default::default()
        };
        a.meta.extra = if extra.is_empty() { None } else { Some(extra) };
        a.sync_reasoning_extra();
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
        if self.codex().is_some() {
            return self.chat_via_stream(client, messages, tools, merged, cost_model).await;
        }
        let body = self.build_request(messages, tools, false, merged);
        let resp = sse::send_head(self.request(client, &body, merged).timeout(self.request_timeout), None).await?;
        self.on_response_headers(&resp);
        let resp = sse::check_status(resp, "openai_chat").await?;
        let data: Value = resp.json().await.map_err(ProviderError::from_reqwest)?;
        Ok(self.parse_response(&data, cost_model))
    }

    /// `_CodexResponsesHandler.chat`: the endpoint only streams, so the final
    /// message is assembled from the stream.
    async fn chat_via_stream(
        &self,
        client: &reqwest::Client,
        messages: &[ChatMessage],
        tools: Option<&[ToolSpec]>,
        merged: &Kwargs,
        cost_model: Option<&str>,
    ) -> ProviderResult<AssistantMessage> {
        let mut s = self.stream(client, messages, tools, merged).await?;
        let (mut content, mut reasoning) = (String::new(), String::new());
        let mut items: Vec<EncryptedReasoningItem> = vec![];
        let mut usage: Option<Usage> = None;
        let mut calls: std::collections::BTreeMap<i64, ToolCall> = std::collections::BTreeMap::new();
        while let Some(chunk) = s.next().await {
            let chunk = chunk?;
            if chunk.usage.is_some() {
                usage = chunk.usage.clone();
            }
            let Some(choice) = chunk.choices.first() else { continue };
            let d = &choice.delta;
            if let Some(c) = d.content.as_ref().filter(|c| !c.is_empty()) {
                content.push_str(c);
            }
            if let Some(r) = d.reasoning_content.as_ref().filter(|r| !r.is_empty()) {
                reasoning.push_str(r);
            }
            if let Some(ri) = &d.reasoning_item {
                items.push(ri.clone());
            }
            for tc in d.tool_calls.iter().flatten() {
                let index = tc.index.unwrap_or(calls.len() as i64);
                let call = calls.entry(index).or_insert_with(|| ToolCall::new(tc.id.clone().unwrap_or_default(), "", ""));
                if let Some(id) = tc.id.as_ref().filter(|s| !s.is_empty()) {
                    call.id = id.clone();
                }
                let Some(f) = &tc.function else { continue };
                if let Some(n) = f.name.as_ref().filter(|s| !s.is_empty()) {
                    call.function.name = n.clone();
                }
                if let Some(a) = f.arguments.as_ref().filter(|s| !s.is_empty()) {
                    call.function.arguments.push_str(a);
                }
            }
        }
        let mut extra = Map::new();
        if let Some(u) = &usage {
            extra.insert("usage".into(), usage_to_dict(u, cost_model));
        }
        if !items.is_empty() {
            extra.insert("reasoning_items".into(), Value::Array(items.iter().map(|i| serde_json::to_value(i).unwrap()).collect()));
        }
        let tcs: Vec<ToolCall> = calls.into_values().collect();
        let mut a = AssistantMessage {
            content: Some(content).filter(|s| !s.is_empty()),
            reasoning_content: Some(reasoning).filter(|s| !s.is_empty()),
            reasoning_items: if items.is_empty() { None } else { Some(items) },
            tool_calls: if tcs.is_empty() { None } else { Some(tcs) },
            ..Default::default()
        };
        a.meta.extra = if extra.is_empty() { None } else { Some(extra) };
        a.sync_reasoning_extra();
        Ok(a)
    }

    pub async fn stream(&self, client: &reqwest::Client, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, merged: &Kwargs) -> ProviderResult<ChunkStream> {
        let body = self.build_request(messages, tools, true, merged);
        let url = format!("{}/responses", self.base_url);
        let resp = sse::send_head(self.request(client, &body, merged), Some(self.request_timeout)).await?;
        self.on_response_headers(&resp);
        let resp = sse::check_status(resp, "openai_stream").await?;
        let model = self.model.clone();
        let lines = sse::lines_idle(resp, Some(self.request_timeout));
        let s = async_stream::stream! {
            futures::pin_mut!(lines);
            let mut p = ResponsesStreamParser::new(model);
            // The stream ends with a terminal event; one that runs out before
            // it is a cut connection, not a finished reply.
            let mut terminal = false;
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
                let line = line.trim();
                let Some(data) = crate::sse::data(line) else { continue };
                if data == "[DONE]" { terminal = true; break; }
                let Ok(event) = serde_json::from_str::<Value>(data) else { continue };
                if matches!(event.get("type").and_then(Value::as_str), Some("response.completed" | "response.incomplete")) {
                    terminal = true;
                }
                match p.feed(&event, &url) {
                    Ok(chunks) => for c in chunks { yield Ok(c); },
                    Err(e) => { yield Err(e); return; }
                }
            }
            if !terminal {
                yield Err(ProviderError::StreamCut("the response stream ended before response.completed or response.incomplete".into()));
            }
        };
        Ok(Box::pin(s))
    }
}
/// Stateful parser for `/responses` SSE events.
pub struct ResponsesStreamParser {
    model: String,
    response_id: String,
    id_to_canonical: HashMap<String, String>,
    index_to_canonical: HashMap<i64, String>,
    current_index: i64,
    tool_call_map: HashMap<String, i64>,
    tool_names: HashMap<String, String>,
    had_deltas: HashSet<String>,
    reasoning_parts_seen: usize,
    /// Message items whose text already streamed; `""` when a delta had no
    /// `item_id`. Text in a finished item is emitted only when none streamed.
    text_items: HashSet<String>,
    /// Event counts, logged when a response ends with no text and no tools.
    events: std::collections::BTreeMap<String, usize>,
}

impl ResponsesStreamParser {
    pub fn new(model: String) -> Self {
        Self {
            model,
            response_id: String::new(),
            id_to_canonical: HashMap::new(),
            index_to_canonical: HashMap::new(),
            current_index: -1,
            tool_call_map: HashMap::new(),
            tool_names: HashMap::new(),
            had_deltas: HashSet::new(),
            reasoning_parts_seen: 0,
            text_items: HashSet::new(),
            events: std::collections::BTreeMap::new(),
        }
    }

    fn chunk(&self, delta: ChatCompletionDelta, finish: Option<&str>) -> ChatCompletionChunk {
        ChatCompletionChunk::delta(&self.response_id, &self.model, delta, finish.map(String::from), None)
    }

    /// Text for a message item that did not stream it, else `None`.
    fn unstreamed_text(&mut self, item_id: &str, text: String) -> Option<ChatCompletionChunk> {
        if text.is_empty() || self.text_items.contains(item_id) || self.text_items.contains("") {
            return None;
        }
        self.text_items.insert(item_id.to_string());
        Some(self.chunk(ChatCompletionDelta { content: Some(text), ..Default::default() }, None))
    }

    /// A response that produced neither text nor a tool call reads as an
    /// empty answer and is retried; record what the stream did carry.
    fn log_if_empty(&self, event: &Value) {
        if !self.text_items.is_empty() || !self.tool_call_map.is_empty() {
            return;
        }
        let response = event.get("response");
        let status = response.and_then(|r| r.get("status")).and_then(|v| v.as_str()).unwrap_or("");
        let reason = response.and_then(|r| r.pointer("/incomplete_details/reason")).and_then(|v| v.as_str()).unwrap_or("");
        let outputs: Vec<&str> =
            response.and_then(|r| r.get("output")).and_then(|v| v.as_array()).into_iter().flatten().filter_map(|i| i.get("type").and_then(|v| v.as_str())).collect();
        let events: Vec<String> = self.events.iter().map(|(k, n)| format!("{k}={n}")).collect();
        tracing::warn!(
            "responses_empty_output model={} response_id={} status={} reason={} output_types=[{}] events=[{}]",
            self.model,
            self.response_id,
            status,
            reason,
            outputs.join(","),
            events.join(",")
        );
    }

    fn resolve(&mut self, ev: &Value) -> (String, String) {
        let s = |k: &str| ev.get(k).and_then(|v| v.as_str()).unwrap_or("").to_string();
        let raw_call = s("call_id");
        let raw_item = s("item_id");
        let out_idx = ev.get("output_index").and_then(|v| v.as_i64());
        let ext_id = if !raw_call.is_empty() { raw_call.clone() } else { raw_item.clone() };
        let inline = s("name");
        let lookup = |m: &HashMap<String, String>, k: &str| if k.is_empty() { None } else { m.get(k).cloned() };
        let canon = lookup(&self.id_to_canonical, &raw_call)
            .or_else(|| lookup(&self.id_to_canonical, &raw_item))
            .or_else(|| lookup(&self.id_to_canonical, &ext_id))
            .or_else(|| out_idx.and_then(|i| self.index_to_canonical.get(&i).cloned()))
            .filter(|s| !s.is_empty())
            .or_else(|| Some(ext_id.clone()).filter(|s| !s.is_empty()))
            .or_else(|| Some(raw_call.clone()).filter(|s| !s.is_empty()))
            .or_else(|| Some(raw_item.clone()).filter(|s| !s.is_empty()))
            .or_else(|| out_idx.map(|i| format!("call_{i}")))
            .unwrap_or_default();
        if !canon.is_empty() {
            for k in [&raw_call, &raw_item, &ext_id] {
                if !k.is_empty() {
                    self.id_to_canonical.insert(k.clone(), canon.clone());
                }
            }
            if let Some(i) = out_idx {
                self.index_to_canonical.insert(i, canon.clone());
            }
        }
        (canon, inline)
    }

    pub fn feed(&mut self, event: &Value, url: &str) -> ProviderResult<Vec<ChatCompletionChunk>> {
        let mut out = vec![];
        let etype = event.get("type").and_then(|v| v.as_str()).unwrap_or("");
        let delta_text = || event.get("delta").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let item_id = event.get("item_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        *self.events.entry(etype.to_string()).or_default() += 1;
        match etype {
            "response.created" => {
                self.response_id = event.pointer("/response/id").and_then(|v| v.as_str()).unwrap_or("").to_string();
            }
            "response.output_item.added" => {
                let item = &event["item"];
                if item["type"] == "function_call" {
                    let out_idx = event.get("output_index").and_then(|v| v.as_i64());
                    let item_id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let call_id = item.get("call_id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let name = item.get("name").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    let canon = if !call_id.is_empty() {
                        call_id.clone()
                    } else if !item_id.is_empty() {
                        item_id.clone()
                    } else {
                        out_idx.map(|i| format!("call_{i}")).unwrap_or_default()
                    };
                    if !item_id.is_empty() {
                        self.id_to_canonical.insert(item_id.clone(), canon.clone());
                    }
                    if !call_id.is_empty() {
                        self.id_to_canonical.insert(call_id.clone(), canon.clone());
                    }
                    if let Some(i) = out_idx {
                        self.index_to_canonical.insert(i, canon.clone());
                    }
                    if !name.is_empty() {
                        self.tool_names.insert(canon.clone(), name.clone());
                        if !item_id.is_empty() {
                            self.tool_names.insert(item_id, name.clone());
                        }
                        if !call_id.is_empty() {
                            self.tool_names.insert(call_id, name);
                        }
                    }
                }
            }
            "response.output_item.done" => {
                let item = &event["item"];
                if item["type"] == "message" {
                    let text: String = item
                        .get("content")
                        .and_then(|v| v.as_array())
                        .into_iter()
                        .flatten()
                        .filter_map(|part| match part.get("type").and_then(|v| v.as_str()) {
                            Some("output_text") => part.get("text").and_then(|v| v.as_str()),
                            Some("refusal") => part.get("refusal").and_then(|v| v.as_str()),
                            _ => None,
                        })
                        .collect();
                    let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                    out.extend(self.unstreamed_text(&id, text));
                }
                if item["type"] == "reasoning" {
                    if let Some(enc) = item.get("encrypted_content").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        out.push(self.chunk(
                            ChatCompletionDelta {
                                reasoning_item: Some(EncryptedReasoningItem {
                                    id: item.get("id").and_then(|v| v.as_str()).map(String::from),
                                    summary: item.get("summary").and_then(|v| v.as_array()).cloned().unwrap_or_default(),
                                    encrypted_content: enc.into(),
                                }),
                                ..Default::default()
                            },
                            None,
                        ));
                    }
                }
            }
            "response.reasoning_summary_part.added" => {
                self.reasoning_parts_seen += 1;
                if self.reasoning_parts_seen > 1 {
                    out.push(self.chunk(ChatCompletionDelta { reasoning_content: Some("\n\n".into()), ..Default::default() }, None));
                }
            }
            "response.reasoning_text.delta" | "response.reasoning_summary.delta" | "response.reasoning_summary_text.delta" => {
                let t = delta_text();
                if !t.is_empty() {
                    out.push(self.chunk(ChatCompletionDelta { reasoning_content: Some(t), ..Default::default() }, None));
                }
            }
            "response.output_text.delta" => {
                let t = delta_text();
                if !t.is_empty() {
                    self.text_items.insert(item_id);
                    out.push(self.chunk(ChatCompletionDelta { content: Some(t), ..Default::default() }, None));
                }
            }
            // A cancelled response is a failure like a failed one, not a cut
            // stream: it ends the turn on the provider's error.
            "response.failed" | "response.cancelled" => return Err(response_failed(event, url)),
            // An `error` event mid-stream is the provider's error, not a
            // reason to let a partial reply end as complete.
            "error" => return Err(response_failed(event, url)),
            "response.function_call_arguments.delta" => {
                let (cid, inline) = self.resolve(event);
                let args = delta_text();
                let first = !self.tool_call_map.contains_key(&cid);
                if first {
                    self.current_index += 1;
                    self.tool_call_map.insert(cid.clone(), self.current_index);
                }
                let name = if !inline.is_empty() { inline } else { self.tool_names.get(&cid).cloned().unwrap_or_default() };
                if !name.is_empty() && !cid.is_empty() && !self.tool_names.contains_key(&cid) {
                    self.tool_names.insert(cid.clone(), name.clone());
                }
                self.had_deltas.insert(cid.clone());
                let idx = self.tool_call_map[&cid];
                let emit_name = if first && !name.is_empty() { Some(name) } else { None };
                out.push(self.chunk(
                    ChatCompletionDelta {
                        tool_calls: Some(vec![ToolCallDelta {
                            index: Some(idx),
                            id: if cid.is_empty() { None } else { Some(cid) },
                            function: Some(FunctionCallDelta { name: emit_name, arguments: Some(args), ..Default::default() }),
                        }]),
                        ..Default::default()
                    },
                    None,
                ));
            }
            "response.function_call_arguments.done" => {
                let (cid, inline) = self.resolve(event);
                let name = if !inline.is_empty() { inline } else { self.tool_names.get(&cid).cloned().unwrap_or_default() };
                let args = event.get("arguments").and_then(|v| v.as_str()).unwrap_or("{}").to_string();
                if !self.tool_call_map.contains_key(&cid) {
                    self.current_index += 1;
                    self.tool_call_map.insert(cid.clone(), self.current_index);
                }
                if !name.is_empty() && !cid.is_empty() && !self.tool_names.contains_key(&cid) {
                    self.tool_names.insert(cid.clone(), name.clone());
                }
                let idx = self.tool_call_map[&cid];
                let emit_args = if self.had_deltas.contains(&cid) { None } else { Some(args) };
                out.push(self.chunk(
                    ChatCompletionDelta {
                        tool_calls: Some(vec![ToolCallDelta {
                            index: Some(idx),
                            id: Some(cid),
                            function: Some(FunctionCallDelta { name: Some(name), arguments: emit_args, ..Default::default() }),
                        }]),
                        ..Default::default()
                    },
                    None,
                ));
            }
            "response.output_text.done" => {
                let text = event.get("text").and_then(|v| v.as_str()).unwrap_or("").to_string();
                out.extend(self.unstreamed_text(&item_id, text));
                out.push(self.chunk(ChatCompletionDelta::default(), Some("stop")));
            }
            "response.completed" | "response.incomplete" => {
                self.log_if_empty(event);
                if let Some(u) = event.pointer("/response/usage").filter(|u| u.as_object().map(|o| !o.is_empty()).unwrap_or(false)) {
                    out.push(ChatCompletionChunk::usage_only(&self.response_id, &self.model, ResponsesHandler::usage_of(u)));
                }
                // A reply cut at the output limit ends as `length`, winning
                // over the `stop` an earlier `response.output_text.done`
                // already sent: the assembler keeps the last finish reason,
                // and the agent continues a cut-off reply only when it says so.
                if etype == "response.incomplete" && event.pointer("/response/incomplete_details/reason").and_then(|v| v.as_str()) == Some("max_output_tokens") {
                    out.push(self.chunk(ChatCompletionDelta::default(), Some("length")));
                }
            }
            _ => {}
        }
        Ok(out)
    }
}

pub(crate) fn response_failed(event: &Value, url: &str) -> ProviderError {
    // `response.failed` carries the error under `/response/error`; a stream
    // `error` event may carry it top-level, or bare on the event itself.
    let error = event.pointer("/response/error").or_else(|| event.get("error")).filter(|v| v.is_object()).cloned().unwrap_or_else(|| event.clone());
    let code = error.get("code").and_then(|v| v.as_str()).unwrap_or("");
    // Some gateways put the HTTP status there, as a number or as text.
    let code_status = error.get("code").and_then(|v| v.as_u64().or_else(|| v.as_str()?.parse().ok())).filter(|n| (400..600).contains(n));
    let etype = error.get("type").and_then(|v| v.as_str()).unwrap_or("");
    // The default names the event that arrived: `response.cancelled` may
    // carry no error of its own.
    let said = event.get("type").and_then(Value::as_str).unwrap_or("response.failed");
    let message = error.get("message").and_then(|v| v.as_str()).map(String::from).unwrap_or_else(|| format!("{said} event received"));
    let status = if matches!(code, "server_is_overloaded" | "slow_down") || etype == "service_unavailable_error" {
        503
    } else if matches!(code, "rate_limit_exceeded" | "insufficient_quota")
        || matches!(
            etype,
            "usage_limit_reached"
                | "usage_not_included"
                | "workspace_owner_credits_depleted"
                | "workspace_member_credits_depleted"
                | "workspace_owner_usage_limit_reached"
                | "workspace_member_usage_limit_reached"
        )
    {
        429
    } else if let Some(status) = code_status {
        status as u16
    } else {
        match etype {
            "server_error" | "api_error" => 500,
            "overloaded_error" => 503,
            "rate_limit_error" => 429,
            _ => 400,
        }
    };
    let _ = url;
    ProviderError::Http { status, body: json!({"error": error}).to_string(), headers: vec![], message }
}
