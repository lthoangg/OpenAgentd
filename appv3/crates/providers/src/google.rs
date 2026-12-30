//! Gemini Developer API.

use crate::openai::shared_client;
use crate::sse;
use crate::types::*;
use crate::usage::usage_to_dict;
use async_trait::async_trait;
use futures::StreamExt;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

mod files;

pub const API_BASE_URL: &str = "https://generativelanguage.googleapis.com/v1beta";

/// Schema keys the Gemini API rejects, so `sanitize_schema` drops them.
pub const UNSUPPORTED_SCHEMA_KEYS: &[&str] =
    &["discriminator", "const", "exclusiveMinimum", "exclusiveMaximum", "additionalProperties", "$schema", "$id", "$ref", "contentEncoding", "contentMediaType"];

pub fn sanitize_schema(v: &Value) -> Value {
    sanitize_node(v, false)
}

/// Gemini rejects a nested `object` schema without properties ("should be
/// non-empty for OBJECT type"), so a free-form object (e.g. the `mcp` tool's
/// `arguments`) is declared as a JSON-encoded string instead.
fn sanitize_node(v: &Value, nested: bool) -> Value {
    match v {
        Value::Object(m) => {
            let open_object = m.get("type") == Some(&json!("object")) && m.get("properties").and_then(Value::as_object).is_none_or(|p| p.is_empty());
            if nested && open_object {
                let desc = m.get("description").and_then(Value::as_str).map(|d| format!("{d} ")).unwrap_or_default();
                return json!({"type": "string", "description": format!("{desc}Pass a JSON object encoded as a string.")});
            }
            Value::Object(m.iter().filter(|(k, _)| !UNSUPPORTED_SCHEMA_KEYS.contains(&k.as_str())).map(|(k, v)| (k.clone(), sanitize_node(v, true))).collect())
        }
        Value::Array(a) => Value::Array(a.iter().map(|x| sanitize_node(x, true)).collect()),
        o => o.clone(),
    }
}

/// A `functionCall`'s `args` as the tool-call argument string (`{}` when
/// absent): compact, non-ASCII verbatim.
fn function_call_args(fc: &Value) -> String {
    fc.get("args").map(Value::to_string).unwrap_or_else(|| "{}".into())
}

/// A `functionCall`'s own id, or a made-up one. Two calls to the same tool in
/// one reply must differ, or the second reads as a repeat of the first. The
/// `call_` prefix marks an id Gemini never sent ([`convert_messages`]).
fn function_call_id(fc: &Value, name: &str) -> String {
    fc.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(String::from).unwrap_or_else(|| format!("call_{name}_{}", uuid::Uuid::new_v4().simple()))
}

fn text_part(t: &str) -> Value {
    json!({"text": t})
}

fn media_parts(parts: &[ContentBlock]) -> Vec<Value> {
    let mut out = vec![];
    for p in parts {
        match p {
            ContentBlock::Text { text } => out.push(text_part(text)),
            ContentBlock::ImageData { data, media_type } => out.push(json!({"inlineData": {"mimeType": media_type, "data": data}})),
            // Loaded by `media_for_gemini` before the request is built; one left here could not be.
            ContentBlock::MediaFile { path, media_type } => out.push(text_part(&crate::media::unavailable_note(path, media_type))),
            ContentBlock::ImageUrl { url, media_type, .. } => {
                if let Some(rest) = url.strip_prefix("data:") {
                    let (header, b64) = rest.split_once(',').unwrap_or((rest, ""));
                    let mime = header.split(';').next().unwrap_or("");
                    out.push(json!({"inlineData": {"mimeType": mime, "data": b64}}));
                } else {
                    out.push(json!({"fileData": {"mimeType": media_type.clone().unwrap_or_else(|| "image/jpeg".into()), "fileUri": url}}));
                }
            }
        }
    }
    out
}

fn has_fn_response(c: &Value) -> bool {
    c["parts"].as_array().map(|p| p.iter().any(|x| x.get("functionResponse").is_some())).unwrap_or(false)
}

fn concat_parts(a: &Value, b: &Value) -> Value {
    let mut p = a["parts"].as_array().cloned().unwrap_or_default();
    p.extend(b["parts"].as_array().cloned().unwrap_or_default());
    json!(p)
}

/// Normalise Gemini turns.
pub fn normalize_turns(contents: Vec<Value>) -> Vec<Value> {
    let mut collapsed: Vec<Value> = vec![];
    for c in contents {
        if c["parts"].as_array().map(|p| p.is_empty()).unwrap_or(true) {
            continue;
        }
        if let Some(prev) = collapsed.last_mut() {
            if prev["role"] == c["role"] && has_fn_response(prev) == has_fn_response(&c) {
                let parts = concat_parts(prev, &c);
                *prev = json!({"role": c["role"], "parts": parts});
                continue;
            }
        }
        collapsed.push(c);
    }
    if collapsed.is_empty() {
        return vec![];
    }
    let mut normalized: Vec<Value> = vec![];
    if collapsed[0]["role"] != "user" {
        normalized.push(json!({"role": "user", "parts": [text_part("[Session context]")]}));
    }
    for c in collapsed {
        if let Some(prev) = normalized.last() {
            if prev["role"] == c["role"] {
                let (pf, cf) = (has_fn_response(prev), has_fn_response(&c));
                if pf && !cf {
                    normalized.push(json!({"role": "model", "parts": [text_part("Understood.")]}));
                } else if !pf && cf {
                    normalized.push(json!({"role": "model", "parts": [text_part("Acknowledged.")]}));
                } else {
                    let parts = concat_parts(prev, &c);
                    let last = normalized.last_mut().unwrap();
                    *last = json!({"role": c["role"], "parts": parts});
                    continue;
                }
            }
        }
        normalized.push(c);
    }
    normalized
}

/// Convert messages to Gemini → (contents, system_instruction).
pub fn convert_messages(messages: &[ChatMessage]) -> (Vec<Value>, Option<Value>) {
    let mut contents = vec![];
    let mut system = None;
    for msg in messages {
        match msg {
            ChatMessage::System { content, .. } => {
                let mut part = Map::new();
                if let Some(c) = content {
                    part.insert("text".into(), json!(c));
                }
                system = Some(json!({"parts": [part]}));
            }
            ChatMessage::User { content, parts, .. } => {
                if let Some(p) = parts.as_ref().filter(|p| !p.is_empty()) {
                    contents.push(json!({"role": "user", "parts": media_parts(p)}));
                } else {
                    let mut part = Map::new();
                    if let Some(c) = content {
                        part.insert("text".into(), json!(c));
                    }
                    contents.push(json!({"role": "user", "parts": [part]}));
                }
            }
            ChatMessage::Assistant(a) => {
                let mut parts = vec![];
                let tcs = a.tool_calls.as_ref().filter(|t| !t.is_empty());
                if let Some(c) = a.content.as_ref().filter(|c| !c.is_empty()) {
                    if tcs.is_some() {
                        parts.push(json!({"text": c, "thought": true}));
                    } else {
                        parts.push(text_part(c));
                    }
                }
                if let Some(tcs) = tcs {
                    for tc in tcs {
                        let args = match serde_json::from_str::<Value>(&tc.function.arguments) {
                            Ok(Value::Object(m)) => Value::Object(m),
                            _ => json!({}),
                        };
                        if let Some(th) = tc.function.thought.as_ref().filter(|t| match t {
                            Value::Bool(b) => *b,
                            Value::String(s) => !s.is_empty(),
                            Value::Null => false,
                            _ => true,
                        }) {
                            let s = match th {
                                Value::Bool(true) => "True".to_string(),
                                Value::String(s) => s.clone(),
                                o => o.to_string(),
                            };
                            parts.push(json!({"text": s, "thought": true}));
                        }
                        let sig = tc.function.thought_signature.clone().filter(|s| !s.is_empty()).or_else(|| a.reasoning_signature.clone().filter(|s| !s.is_empty()));
                        let mut fc = Map::new();
                        fc.insert("name".into(), json!(tc.function.name));
                        fc.insert("args".into(), args);
                        if !tc.id.starts_with("call_") {
                            fc.insert("id".into(), json!(tc.id));
                        }
                        let mut part = Map::new();
                        if let Some(s) = sig {
                            part.insert("thoughtSignature".into(), json!(s));
                        }
                        part.insert("functionCall".into(), Value::Object(fc));
                        parts.push(Value::Object(part));
                    }
                } else if let Some(r) = a.reasoning_content.as_ref().filter(|r| !r.is_empty()) {
                    let mut part = Map::new();
                    part.insert("text".into(), json!(r));
                    part.insert("thought".into(), json!(true));
                    if let Some(s) = a.reasoning_signature.as_ref().filter(|s| !s.is_empty()) {
                        part.insert("thoughtSignature".into(), json!(s));
                    }
                    parts.push(Value::Object(part));
                }
                if parts.is_empty() {
                    continue;
                }
                contents.push(json!({"role": "model", "parts": parts}));
            }
            ChatMessage::Tool { content, tool_call_id, name, parts, .. } => {
                let result = match content.as_deref() {
                    None | Some("") => json!({"result": "No content"}),
                    Some(c) => match serde_json::from_str::<Value>(c) {
                        Ok(Value::Object(m)) => Value::Object(m),
                        Ok(other) => json!({"result": other}),
                        Err(_) => json!({"result": c}),
                    },
                };
                let mut tp = vec![json!({"functionResponse": {"name": name.clone().unwrap_or_else(|| "unknown".into()), "response": result, "id": tool_call_id}})];
                if let Some(p) = parts.as_ref().filter(|p| !p.is_empty()) {
                    tp.extend(media_parts(p));
                }
                contents.push(json!({"role": "user", "parts": tp}));
            }
        }
    }
    (normalize_turns(contents), system)
}

pub fn convert_tools(tools: Option<&[ToolSpec]>) -> Option<Vec<Value>> {
    let decls: Vec<Value> = tools
        .unwrap_or(&[])
        .iter()
        .filter(|t| t.get("type").and_then(|v| v.as_str()) == Some("function"))
        .map(|t| {
            let f = &t["function"];
            let mut d = Map::new();
            d.insert("name".into(), f["name"].clone());
            d.insert("description".into(), f.get("description").cloned().unwrap_or(json!("")));
            if let Some(p) = f.get("parameters").filter(|p| !p.is_null() && p.as_object().map(|o| !o.is_empty()).unwrap_or(true)) {
                d.insert("parameters".into(), sanitize_schema(p));
            }
            Value::Object(d)
        })
        .collect();
    if decls.is_empty() {
        None
    } else {
        Some(vec![json!({"functionDeclarations": decls})])
    }
}

pub struct GoogleGenAiProvider {
    pub model: String,
    pub provider_name: Option<String>,
    pub base_url: String,
    pub base_kwargs: Kwargs,
    /// Vertex AI: full model resource URL (`…/publishers/google/models/{m}`);
    /// `None` = Gemini Developer API (`{base}/models/{m}`).
    pub model_path: Option<String>,
    api_key: String,
    client: reqwest::Client,
}

impl GoogleGenAiProvider {
    pub fn new(api_key: &str, model: &str, base_url: &str, model_kwargs: Kwargs) -> ProviderResult<Self> {
        if api_key.is_empty() {
            return Err(ProviderError::Invalid("Google API key is required. Provide it or set GOOGLE_API_KEY.".into()));
        }
        Ok(Self {
            model: model.into(),
            provider_name: None,
            base_url: base_url.trim_end_matches('/').into(),
            base_kwargs: model_kwargs,
            model_path: None,
            api_key: api_key.into(),
            client: shared_client(),
        })
    }

    /// Vertex AI provider (express mode without project, normal mode with).
    pub fn vertex(key: &str, model: &str, project: Option<&str>, location: &str, model_kwargs: Kwargs) -> ProviderResult<Self> {
        if key.is_empty() {
            return Err(ProviderError::Invalid("Vertex AI API key is required. Provide it or set VERTEXAI_API_KEY.".into()));
        }
        let project = project.filter(|p| !p.is_empty());
        let base_url = match project {
            Some(_) if location != "global" => format!("https://{location}-aiplatform.googleapis.com/v1"),
            _ => "https://aiplatform.googleapis.com/v1".to_string(),
        };
        let model_path = match project {
            Some(p) => format!("{base_url}/projects/{p}/locations/{location}/publishers/google/models/{model}"),
            None => format!("{base_url}/publishers/google/models/{model}"),
        };
        let mut p = Self::new(key, model, &base_url, model_kwargs)?;
        p.model_path = Some(model_path);
        Ok(p)
    }

    pub fn build_request(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kw: &Kwargs) -> Value {
        let (contents, system) = convert_messages(messages);
        let gtools = convert_tools(tools);
        let mut body = Map::new();
        body.insert("contents".into(), Value::Array(contents));
        if let Some(s) = system {
            body.insert("systemInstruction".into(), s);
        }
        let level = kw.get("thinking_level");
        let mut gc = Map::new();
        if let Some(mt) = kw.get("max_tokens").filter(|v| !v.is_null()) {
            gc.insert("maxOutputTokens".into(), mt.clone());
        }
        // Off on a model the registry does not list: current Gemini models
        // cannot turn thinking off, and leaving `thinkingConfig` out runs them
        // at their default (high) level, so ask for the lowest level instead.
        // A listed model that kept `none` takes it (the registry fitted it).
        let off = level.and_then(|v| v.as_str()) == Some("none");
        let gemma = self.model.to_lowercase().contains("gemma");
        let unlisted_off = off && !gemma && crate::registry::get_model_thinking_levels(Some(&self.model)).is_empty();
        let low = json!("low");
        let level = if unlisted_off { Some(&low) } else { level };
        let no_thinking = (off && !unlisted_off) || gemma;
        if !no_thinking {
            let mut tc = Map::new();
            tc.insert("includeThoughts".into(), json!(true));
            if let Some(l) = level.filter(|v| !v.is_null()) {
                tc.insert("thinkingLevel".into(), l.clone());
            }
            gc.insert("thinkingConfig".into(), Value::Object(tc));
        }
        body.insert("generationConfig".into(), Value::Object(gc));
        if let Some(t) = gtools {
            body.insert("tools".into(), json!(t));
        }
        // `tool_choice: none` (the summary request) sends no `toolConfig`:
        // with mode NONE Gemini leaves the function declarations out of the
        // prompt, so the request shares no prefix with the turn it extends
        // and nothing of it is read from the cache. The summary prompt asks
        // for text; a summary that calls a tool instead is asked again
        // without tools (`hooks/summarization/llm.rs`).
        if let Some(tier) = kw.get("service_tier").filter(|v| !v.is_null()) {
            body.insert("serviceTier".into(), tier.clone());
        }
        Value::Object(body)
    }

    fn url(&self, method: &str) -> String {
        match &self.model_path {
            Some(p) => format!("{p}:{method}"),
            None => format!("{}/models/{}:{}", self.base_url, self.model, method),
        }
    }

    fn usage_of(meta: &Value) -> Usage {
        let i = |k: &str| meta.get(k).and_then(|v| v.as_i64());
        Usage {
            prompt_tokens: i("promptTokenCount").unwrap_or(0),
            // Thinking is counted apart from the reply but billed as output.
            completion_tokens: i("candidatesTokenCount").unwrap_or(0) + i("thoughtsTokenCount").unwrap_or(0),
            total_tokens: i("totalTokenCount").unwrap_or(0),
            cached_tokens: i("cachedContentTokenCount"),
            thoughts_tokens: i("thoughtsTokenCount"),
            tool_use_tokens: i("toolUsePromptTokenCount"),
            ..Default::default()
        }
    }
}

#[async_trait]
impl LlmProvider for GoogleGenAiProvider {
    fn model(&self) -> &str {
        &self.model
    }
    fn provider_name(&self) -> Option<&str> {
        self.provider_name.as_deref()
    }
    fn base_kwargs(&self) -> &Kwargs {
        &self.base_kwargs
    }

    /// Grounding with Google Search (Gemini and Vertex).
    async fn web_search(&self, query: &str, max: usize) -> ProviderResult<crate::web_search::WebSearchAnswer> {
        let body = json!({
            "contents": [{"role": "user", "parts": [{"text": crate::web_search::prompt(query)}]}],
            "tools": [{"google_search": {}}],
            "generationConfig": {"maxOutputTokens": crate::web_search::MAX_OUTPUT_TOKENS},
        });
        let req = self.client.post(self.url("generateContent")).header("x-goog-api-key", &self.api_key).timeout(Duration::from_secs(120)).json(&body);
        let data: Value = sse::send_checked(req, "gemini_web_search").await?.json().await.map_err(ProviderError::from_reqwest)?;
        let (answer, results) = crate::web_search::parse_gemini(&data);
        crate::web_search::finish(answer, results, max)
    }

    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        let merged = self.merged_kwargs(kwargs);
        let resolved = self.resolve_media(messages).await;
        let messages = resolved.as_deref().unwrap_or(messages);
        let body = self.build_request(messages, tools, &merged);
        let req = self.client.post(self.url("generateContent")).header("x-goog-api-key", &self.api_key).timeout(Duration::from_secs(120)).json(&body);
        let data: Value = sse::send_checked(req, "gemini_api").await?.json().await.map_err(ProviderError::from_reqwest)?;
        let Some(cand) = data.get("candidates").and_then(|c| c.as_array()).and_then(|c| c.first()) else {
            return Err(ProviderError::Other("Gemini API response contained no candidates".into()));
        };
        let (mut content, mut reasoning, mut sig) = (String::new(), String::new(), String::new());
        let mut tcs = vec![];
        for p in cand.pointer("/content/parts").and_then(|v| v.as_array()).into_iter().flatten() {
            if p.get("thought").and_then(|v| v.as_bool()).unwrap_or(false) {
                reasoning.push_str(p.get("text").and_then(|v| v.as_str()).unwrap_or(""));
                sig.push_str(p.get("thoughtSignature").and_then(|v| v.as_str()).unwrap_or(""));
            } else if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                content.push_str(t);
            }
            if let Some(fc) = p.get("functionCall") {
                let name = fc["name"].as_str().unwrap_or("");
                let id = function_call_id(fc, name);
                let mut tc = ToolCall::new(id, name, function_call_args(fc));
                tc.function.thought_signature = p.get("thoughtSignature").and_then(|v| v.as_str()).map(String::from);
                tcs.push(tc);
            }
        }
        let mut extra = Map::new();
        if let Some(meta) = data.get("usageMetadata").filter(|m| m.is_object()) {
            extra.insert("usage".into(), usage_to_dict(&Self::usage_of(meta), self.cost_model_id().as_deref()));
        }
        if !sig.is_empty() {
            extra.insert("reasoning_signature".into(), json!(sig));
        }
        let mut a = AssistantMessage {
            content: Some(content).filter(|s| !s.is_empty()),
            reasoning_content: Some(reasoning).filter(|s| !s.is_empty()),
            reasoning_signature: Some(sig).filter(|s| !s.is_empty()),
            tool_calls: if tcs.is_empty() { None } else { Some(tcs) },
            ..Default::default()
        };
        a.meta.extra = if extra.is_empty() { None } else { Some(extra) };
        Ok(a)
    }

    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        let merged = self.merged_kwargs(kwargs);
        let resolved = self.resolve_media(messages).await;
        let messages = resolved.as_deref().unwrap_or(messages);
        let body = self.build_request(messages, tools, &merged);
        let req = self.client.post(format!("{}?alt=sse", self.url("streamGenerateContent"))).header("x-goog-api-key", &self.api_key).json(&body);
        let resp = sse::send_stream(req, Some(Duration::from_secs(120)), "gemini_api").await?;
        let model = self.model.clone();
        let events = sse::data_json(resp, None, false);
        let s = async_stream::stream! {
            futures::pin_mut!(events);
            let mut idx_by_id: HashMap<String, i64> = HashMap::new();
            let mut emitted: HashSet<String> = HashSet::new();
            while let Some(ev) = events.next().await {
                let data = match ev { Ok(d) => d, Err(e) => { yield Err(e); return; } };
                let Some(cand) = data.get("candidates").and_then(|c| c.as_array()).and_then(|c| c.first()).cloned() else {
                    // A blocked prompt carries no candidates: surface it as a
                    // refusal with the reason, the path the agent turns into
                    // an error the user can act on, instead of a stream that
                    // ends with nothing.
                    if let Some(reason) = data.pointer("/promptFeedback/blockReason").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                        let delta =
                            ChatCompletionDelta { stop_details: Some(json!({"category": reason, "explanation": format!("Gemini blocked this prompt ({reason})")})), ..Default::default() };
                        yield Ok(ChatCompletionChunk::delta("gemini-stream", &model, delta, Some(String::from("refusal")), None));
                    }
                    continue;
                };
                let (mut dc, mut dr, mut ds) = (String::new(), String::new(), String::new());
                let mut dtc = vec![];
                for p in cand.pointer("/content/parts").and_then(|v| v.as_array()).cloned().unwrap_or_default() {
                    if p.get("thought").and_then(|v| v.as_bool()).unwrap_or(false) {
                        if let Some(t) = p.get("text").and_then(|v| v.as_str()) { dr.push_str(t); }
                        if let Some(t) = p.get("thoughtSignature").and_then(|v| v.as_str()) { ds.push_str(t); }
                    } else if let Some(t) = p.get("text").and_then(|v| v.as_str()) {
                        dc.push_str(t);
                    }
                    if let Some(fc) = p.get("functionCall") {
                        let name = fc["name"].as_str().unwrap_or("").to_string();
                        let id = function_call_id(fc, &name);
                        let n = idx_by_id.len() as i64;
                        let idx = *idx_by_id.entry(id.clone()).or_insert(n);
                        let first = emitted.insert(id.clone());
                        dtc.push(ToolCallDelta { index: Some(idx), id: Some(id), function: Some(FunctionCallDelta {
                            name: if first { Some(name) } else { None },
                            arguments: if first { Some(function_call_args(fc)) } else { None },
                            thought_signature: p.get("thoughtSignature").and_then(|v| v.as_str()).map(String::from),
                            ..Default::default()
                        }) });
                    }
                }
                let usage = data.get("usageMetadata").filter(|m| m.is_object()).map(GoogleGenAiProvider::usage_of);
                let delta = ChatCompletionDelta {
                    content: Some(dc).filter(|s| !s.is_empty()),
                    reasoning_content: Some(dr).filter(|s| !s.is_empty()),
                    reasoning_signature: Some(ds).filter(|s| !s.is_empty()),
                    tool_calls: if dtc.is_empty() { None } else { Some(dtc) },
                    ..Default::default()
                };
                // The agent continues a cut-off reply only on `length` /
                // `max_tokens`; Gemini's raw `MAX_TOKENS` used to pass through.
                let fr = cand.get("finishReason").and_then(|v| v.as_str()).map(|s| if s == "MAX_TOKENS" { "length" } else { s }.to_string());
                yield Ok(ChatCompletionChunk::delta("gemini-stream", &model, delta, fr, usage));
            }
        };
        Ok(Box::pin(s))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Off on a Gemini model nobody has listed yet asks for the lowest level:
    /// current Gemini models cannot turn thinking off, and leaving the config
    /// out runs them at their default (high). Gemma has no thinking config.
    #[test]
    fn off_on_an_unlisted_gemini_model_asks_for_low_thinking() {
        let kw: Kwargs = [("thinking_level".to_string(), json!("none"))].into_iter().collect();
        let body = |model: &str| GoogleGenAiProvider::new("k", model, API_BASE_URL, Kwargs::new()).unwrap().build_request(&[ChatMessage::user("x")], None, &kw);
        assert_eq!(body("gemini-9-zeta")["generationConfig"]["thinkingConfig"]["thinkingLevel"], "low");
        assert!(body("gemma-9-it")["generationConfig"].get("thinkingConfig").is_none());
    }

    /// A summary request (`tool_choice: none`) keeps the turn's function
    /// declarations and sends no mode NONE, which would drop them from the
    /// prompt and leave nothing of the request in the cache.
    #[test]
    fn tool_choice_none_keeps_the_declarations_for_the_cache() {
        let g = GoogleGenAiProvider::new("k", "gemini-9-zeta", API_BASE_URL, Kwargs::new()).unwrap();
        let tools = [json!({"type": "function", "function": {"name": "read", "description": "Read a file", "parameters": {"type": "object", "properties": {}}}})];
        let turn = g.build_request(&[ChatMessage::user("x")], Some(&tools), &Kwargs::new());
        let kw: Kwargs = [("tool_choice".to_string(), json!("none"))].into_iter().collect();
        let summary = g.build_request(&[ChatMessage::user("x")], Some(&tools), &kw);
        assert_eq!(summary["tools"], turn["tools"]);
        assert!(summary.get("toolConfig").is_none(), "{summary}");
    }

    #[test]
    fn function_call_args_are_compact_utf8() {
        assert_eq!(function_call_args(&json!({"name": "search", "args": {"q": "Tiếng Việt", "k": [1, 2]}})), r#"{"q":"Tiếng Việt","k":[1,2]}"#);
        assert_eq!(function_call_args(&json!({"name": "search"})), "{}");
    }

    #[test]
    fn nested_free_form_objects_become_json_strings() {
        let s = json!({"type": "object", "additionalProperties": false, "properties": {
            "arguments": {"type": "object", "default": null, "description": "Tool arguments."},
            "opts": {"type": "object", "properties": {"x": {"type": "string"}}},
            "list": {"type": "array", "items": {"type": "object"}},
        }});
        assert_eq!(
            sanitize_schema(&s),
            json!({"type": "object", "properties": {
                "arguments": {"type": "string", "description": "Tool arguments. Pass a JSON object encoded as a string."},
                "opts": {"type": "object", "properties": {"x": {"type": "string"}}},
                "list": {"type": "array", "items": {"type": "string", "description": "Pass a JSON object encoded as a string."}},
            }})
        );
        // The root object keeps its (empty) shape.
        assert_eq!(sanitize_schema(&json!({"type": "object", "properties": {}})), json!({"type": "object", "properties": {}}));
    }

    #[test]
    fn vertex_urls_match_v2() {
        let e = GoogleGenAiProvider::vertex("k", "gemini-3", None, "global", Kwargs::new()).unwrap();
        assert_eq!(e.url("generateContent"), "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3:generateContent");
        let g = GoogleGenAiProvider::vertex("k", "gemini-3", Some("p1"), "global", Kwargs::new()).unwrap();
        assert_eq!(g.url("x"), "https://aiplatform.googleapis.com/v1/projects/p1/locations/global/publishers/google/models/gemini-3:x");
        let r = GoogleGenAiProvider::vertex("k", "gemini-3", Some("p1"), "us-central1", Kwargs::new()).unwrap();
        assert_eq!(r.url("x"), "https://us-central1-aiplatform.googleapis.com/v1/projects/p1/locations/us-central1/publishers/google/models/gemini-3:x");
    }

    /// Current Gemini models accept a transcript edited mid-turn, so a steer
    /// is read before the next step and Stop cuts the reply off.
    #[test]
    fn gemini_providers_can_be_steered() {
        let g = GoogleGenAiProvider::new("k", "gemini-3.1-flash", API_BASE_URL, Kwargs::new()).unwrap();
        assert!(g.support_interrupt());
        let v = GoogleGenAiProvider::vertex("k", "gemini-3.1-flash", None, "global", Kwargs::new()).unwrap();
        assert!(v.support_interrupt());
    }

    /// A steer read right after a tool result: turns still alternate, the
    /// function call keeps its thought signature, and the steer is the last
    /// user turn.
    #[test]
    fn steer_after_tool_result_keeps_alternation_and_signature() {
        let mut tc = ToolCall::new("fc-1", "read", "{\"path\":\"a\"}");
        tc.function.thought_signature = Some("sig-1".into());
        let msgs = vec![
            ChatMessage::user("start"),
            ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![tc]), ..Default::default() }),
            ChatMessage::tool("fc-1", Some("read".into()), "file text"),
            ChatMessage::user("also check b"),
        ];
        let (c, _) = convert_messages(&msgs);
        let roles: Vec<&str> = c.iter().map(|x| x["role"].as_str().unwrap()).collect();
        assert_eq!(roles, vec!["user", "model", "user", "model", "user"]);
        assert_eq!(c[1]["parts"][0]["thoughtSignature"], "sig-1");
        assert_eq!(c[1]["parts"][0]["functionCall"]["id"], "fc-1");
        assert_eq!(c[2]["parts"][0]["functionResponse"]["id"], "fc-1");
        assert_eq!(c[4]["parts"][0]["text"], "also check b");
    }

    #[test]
    fn normalizes_turn_alternation() {
        let msgs = vec![
            ChatMessage::user("a"),
            ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![ToolCall::new("call_x", "t", "{}")]), ..Default::default() }),
            ChatMessage::tool("call_x", Some("t".into()), "{\"ok\": 1}"),
            ChatMessage::user("next"),
        ];
        let (c, _) = convert_messages(&msgs);
        let roles: Vec<&str> = c.iter().map(|x| x["role"].as_str().unwrap()).collect();
        assert_eq!(roles, vec!["user", "model", "user", "model", "user"]);
        assert_eq!(c[3]["parts"][0]["text"], "Understood.");
        assert!(c[1]["parts"][0]["functionCall"].get("id").is_none());
        assert_eq!(c[2]["parts"][0]["functionResponse"]["response"], json!({"ok": 1}));
    }

    /// Local SSE server: answers every request with one event stream.
    async fn gemini_sse_server(body: String) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 65536];
            let _ = s.read(&mut buf).await;
            let head = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
            let _ = s.write_all(head.as_bytes()).await;
            let _ = s.write_all(body.as_bytes()).await;
            let _ = s.shutdown().await;
        });
        format!("http://{addr}")
    }

    /// One streamed question against the local server, every chunk it sent.
    async fn gemini_stream(base: &str) -> Vec<ChatCompletionChunk> {
        let p = GoogleGenAiProvider::new("test-key", "gemini-test", base, Kwargs::new()).unwrap();
        let mut s = p.stream(&[ChatMessage::user("hi")], None, &Kwargs::new()).await.unwrap();
        let mut out = vec![];
        while let Some(c) = s.next().await {
            out.push(c.unwrap());
        }
        out
    }

    /// A reply cut at the output limit ends as `length`, the reason the agent
    /// recognises: Gemini's raw `MAX_TOKENS` used to pass through, so the
    /// cut-off reply ended the turn without the automatic continue.
    #[tokio::test]
    async fn output_limit_gemini_max_tokens_maps_to_length() {
        let base = gemini_sse_server("data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Hi\"}]},\"finishReason\":\"MAX_TOKENS\"}]}\n\n".into()).await;
        let chunks = gemini_stream(&base).await;
        let finish: Vec<_> = chunks.iter().filter_map(|c| c.choices.first()).filter_map(|ch| ch.finish_reason.as_deref()).collect();
        assert_eq!(finish, vec!["length"], "stream ended as {finish:?}");
    }

    /// A blocked prompt carries no candidates. It surfaces as a refusal with
    /// the reason, the path the agent turns into an error the user can act
    /// on, instead of the stream ending with nothing.
    #[tokio::test]
    async fn output_limit_gemini_prompt_block_is_a_refusal() {
        let base = gemini_sse_server("data: {\"promptFeedback\":{\"blockReason\":\"PROHIBITED_CONTENT\"}}\n\n".into()).await;
        let chunks = gemini_stream(&base).await;
        let refusal = chunks.iter().filter_map(|c| c.choices.first()).find(|ch| ch.finish_reason.as_deref() == Some("refusal"));
        let refusal = refusal.expect("blocked prompt sent no refusal chunk");
        let details = refusal.delta.stop_details.as_ref().expect("refusal carried no stop_details");
        assert_eq!(details["category"], "PROHIBITED_CONTENT");
        assert!(details["explanation"].as_str().is_some_and(|e| e.contains("PROHIBITED_CONTENT")), "{details}");
    }

    /// Two calls to one tool, sent without ids, and one that has its own.
    const CALLS: &str = r#"[{"functionCall":{"name":"read","args":{"path":"a"}}},{"functionCall":{"name":"read","args":{"path":"b"}}},{"functionCall":{"id":"fc-9","name":"read","args":{"path":"c"}}}]"#;

    #[tokio::test]
    async fn calls_to_one_tool_without_ids_all_arrive_streamed() {
        let base = gemini_sse_server(format!("data: {{\"candidates\":[{{\"content\":{{\"parts\":{CALLS}}},\"finishReason\":\"STOP\"}}]}}\n\n")).await;
        let chunks = gemini_stream(&base).await;
        let calls: Vec<_> = chunks.iter().filter_map(|c| c.choices.first()).flat_map(|c| c.delta.tool_calls.clone().unwrap_or_default()).collect();
        let args: Vec<_> = calls.iter().map(|c| (c.index, c.function.as_ref().and_then(|f| f.arguments.as_deref()))).collect();
        assert_eq!(args, [(Some(0), Some(r#"{"path":"a"}"#)), (Some(1), Some(r#"{"path":"b"}"#)), (Some(2), Some(r#"{"path":"c"}"#))]);
        assert_eq!(calls[2].id.as_deref(), Some("fc-9"), "the provider's id is kept");
    }

    #[tokio::test]
    async fn calls_to_one_tool_without_ids_get_their_own_whole() {
        let base = gemini_sse_server(format!("{{\"candidates\":[{{\"content\":{{\"parts\":{CALLS}}}}}]}}")).await;
        let p = GoogleGenAiProvider::new("test-key", "gemini-test", &base, Kwargs::new()).unwrap();
        let calls = p.chat(&[ChatMessage::user("hi")], None, &Kwargs::new()).await.unwrap().tool_calls.unwrap();
        let ids: HashSet<_> = calls.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids.len(), 3, "{ids:?}");
        assert!(ids.contains("fc-9"));
    }

    /// Gemini counts thinking apart from the reply but bills it as output.
    #[test]
    fn thinking_counts_as_output() {
        let u = GoogleGenAiProvider::usage_of(&json!({"promptTokenCount": 10, "candidatesTokenCount": 5, "thoughtsTokenCount": 7, "totalTokenCount": 22}));
        assert_eq!((u.prompt_tokens, u.completion_tokens, u.thoughts_tokens, u.total_tokens), (10, 12, Some(7), 22));
    }
}
