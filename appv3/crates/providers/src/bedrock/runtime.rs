//! Bedrock Runtime: models called by a cross-region inference profile
//! (`global.anthropic.…`, `us.…`) or a versioned model ID (`…-v1:0`), which
//! Mantle does not serve. The Mantle bearer token works here too.
//!
//! Claude goes through `InvokeModel` with the Messages body, so thinking,
//! caching and tools behave as on Anthropic's API; the stream arrives in AWS
//! event-stream frames, each wrapping one Messages event. Other models use
//! the runtime's OpenAI-compatible Chat Completions.

use super::quote;
use crate::anthropic::AnthropicProvider;
use crate::openai::{shared_client, CompletionsDialect, OpenAiProvider};
use crate::sse;
use crate::types::*;
use async_trait::async_trait;
use futures::{Stream, StreamExt};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

/// Inference-profile prefixes: one geography, or `global.` for any region.
const GEO_PREFIXES: [&str; 9] = ["global.", "us.", "us-gov.", "eu.", "apac.", "jp.", "au.", "ca.", "in."];

/// Whether `model` is called on the runtime: an inference profile, or an ID
/// or ARN with a `:` version. Mantle IDs have neither.
pub(super) fn is_runtime_model(model: &str) -> bool {
    model.contains(':') || GEO_PREFIXES.iter().any(|p| model.starts_with(p))
}

pub(super) fn runtime_base(region: &str) -> String {
    format!("https://bedrock-runtime.{region}.amazonaws.com")
}

/// The provider for a runtime model. `kw` already carries `max_tokens`.
pub(super) fn provider(token: &str, model: &str, base: &str, anthropic: bool, mut kw: Kwargs) -> ProviderResult<Arc<dyn LlmProvider>> {
    if anthropic {
        return Ok(Arc::new(RuntimeAnthropic::new(token, model, base, kw)?));
    }
    kw.insert("responses_api".into(), json!(false));
    let mut p = OpenAiProvider::new(token, model, &format!("{base}/openai/v1"), kw, CompletionsDialect::OpenAi, false)?;
    // Amazon's models drop the tool definitions for `tool_choice: none` (a
    // summary request), and with them every cached token of the turn; other
    // runtime models keep them and are left to enforce it.
    p.completions.sends_tool_choice_none = !model.contains("amazon.");
    Ok(Arc::new(p))
}

/// Claude on `InvokeModel`. The Messages provider builds the body and reads
/// the events; this sends them where and how the runtime expects.
pub(super) struct RuntimeAnthropic {
    messages: AnthropicProvider,
    /// `<runtime>/model/<id>`, the ID percent-encoded (`:` and ARN `/`).
    url: String,
    token: String,
    timeout: Option<Duration>,
}

impl RuntimeAnthropic {
    pub(super) fn new(token: &str, model: &str, base: &str, kw: Kwargs) -> ProviderResult<Self> {
        let timeout = Some(Duration::from_secs(120));
        let messages = AnthropicProvider::with_options(token, model, base, kw, &[], false, false, timeout)?;
        Ok(Self { messages, url: format!("{}/model/{}", base.trim_end_matches('/'), quote(model)), token: token.into(), timeout })
    }

    /// The Messages body without `model` (it is in the URL) and with the
    /// version Bedrock requires in place of the header.
    fn body(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kw: &Kwargs) -> Value {
        let mut body = self.messages.payload(messages, tools, kw);
        if let Some(o) = body.as_object_mut() {
            o.remove("model");
            o.insert("anthropic_version".into(), json!("bedrock-2023-05-31"));
        }
        body
    }

    fn request(&self, action: &str, body: &Value) -> reqwest::RequestBuilder {
        shared_client().post(format!("{}/{action}", self.url)).header("authorization", format!("Bearer {}", self.token)).json(body)
    }
}

#[async_trait]
impl LlmProvider for RuntimeAnthropic {
    fn model(&self) -> &str {
        &self.messages.model
    }
    fn provider_name(&self) -> Option<&str> {
        Some("bedrock")
    }
    fn base_kwargs(&self) -> &Kwargs {
        &self.messages.base_kwargs
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        let body = self.body(messages, tools, &self.merged_kwargs(kwargs));
        let mut req = self.request("invoke", &body);
        if let Some(t) = self.timeout {
            req = req.timeout(t);
        }
        let data: Value = sse::send_checked(req, "bedrock_runtime_chat").await?.json().await.map_err(ProviderError::from_reqwest)?;
        Ok(self.messages.parse_response(&data))
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        let body = self.body(messages, tools, &self.merged_kwargs(kwargs));
        let resp = sse::send_stream(self.request("invoke-with-response-stream", &body), self.timeout, "bedrock_runtime_stream").await?;
        self.messages.stream_lines(event_lines(resp, self.timeout))
    }
}

// ── event-stream framing ────────────────────────────────────────────────────

/// AWS caps one event-stream message at 16 MiB.
const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024 + 1024;

struct Frame {
    /// The string-valued headers (`:message-type`, `:event-type`, …).
    headers: HashMap<String, String>,
    payload: Vec<u8>,
}

/// Take one complete frame off the front of `buf`: total length, headers
/// length and prelude CRC (4 bytes each), headers, payload, message CRC.
/// The CRCs are not checked; TLS already guards the bytes.
fn take_frame(buf: &mut Vec<u8>) -> Result<Option<Frame>, String> {
    let be32 = |b: &[u8]| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize;
    if buf.len() < 12 {
        return Ok(None);
    }
    let (total, hlen) = (be32(&buf[0..4]), be32(&buf[4..8]));
    if total < 16 + hlen || total > MAX_FRAME_BYTES {
        return Err(format!("malformed Bedrock event-stream frame (length {total}, headers {hlen})"));
    }
    if buf.len() < total {
        return Ok(None);
    }
    let frame: Vec<u8> = buf.drain(..total).collect();
    let mut headers = HashMap::new();
    let mut h = &frame[12..12 + hlen];
    let bad = || "malformed Bedrock event-stream header".to_string();
    while let Some((&nlen, rest)) = h.split_first() {
        let name = String::from_utf8_lossy(rest.get(..nlen as usize).ok_or_else(bad)?).into_owned();
        let (&kind, rest) = rest[nlen as usize..].split_first().ok_or_else(bad)?;
        let (len, rest) = match kind {
            0 | 1 => (0, rest),
            2 => (1, rest),
            3 => (2, rest),
            4 => (4, rest),
            5 | 8 => (8, rest),
            9 => (16, rest),
            6 | 7 => {
                let l = rest.get(..2).ok_or_else(bad)?;
                (u16::from_be_bytes([l[0], l[1]]) as usize, &rest[2..])
            }
            _ => return Err(bad()),
        };
        let value = rest.get(..len).ok_or_else(bad)?;
        if kind == 7 {
            headers.insert(name, String::from_utf8_lossy(value).into_owned());
        }
        h = &rest[len..];
    }
    Ok(Some(Frame { headers, payload: frame[12 + hlen..total - 4].to_vec() }))
}

/// HTTP status for a stream exception, so retries and messages treat it like
/// the same failure before the stream started.
fn exception_status(kind: &str) -> u16 {
    match kind {
        "throttlingException" | "serviceQuotaExceededException" => 429,
        "validationException" => 400,
        "accessDeniedException" => 403,
        "resourceNotFoundException" => 404,
        "modelTimeoutException" => 408,
        "serviceUnavailableException" => 503,
        _ => 500,
    }
}

/// A frame as the `data:` line the Messages stream reader takes, `None` for
/// events it has no use for, or the error an exception frame carries.
fn frame_line(frame: &Frame) -> ProviderResult<Option<String>> {
    let header = |k: &str| frame.headers.get(k).map(String::as_str).unwrap_or("");
    match header(":message-type") {
        "event" if header(":event-type") == "chunk" => {
            let wrapped: Value = serde_json::from_slice(&frame.payload).map_err(|e| ProviderError::Other(format!("Bedrock stream chunk: {e}")))?;
            let Some(b64) = wrapped.get("bytes").and_then(Value::as_str) else { return Ok(None) };
            use base64::Engine;
            let raw = base64::engine::general_purpose::STANDARD.decode(b64).map_err(|e| ProviderError::Other(format!("Bedrock stream chunk: {e}")))?;
            Ok(Some(format!("data: {}", String::from_utf8_lossy(&raw))))
        }
        "exception" | "error" => {
            let kind = match header(":exception-type") {
                "" => header(":error-code"),
                k => k,
            };
            let body = String::from_utf8_lossy(&frame.payload).into_owned();
            let msg = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| v.get("message").or_else(|| v.get("Message")).and_then(Value::as_str).map(String::from))
                .unwrap_or_else(|| header(":error-message").to_string());
            let status = exception_status(kind);
            Err(ProviderError::Http {
                status,
                body,
                headers: vec![("content-type".into(), "application/json".into())],
                message: format!("Bedrock stream error (HTTP {status}): {kind}: {msg}"),
            })
        }
        _ => Ok(None),
    }
}

/// The Messages events inside a runtime response, as `data:` lines. `idle`
/// bounds each read, not the whole stream.
fn event_lines(resp: reqwest::Response, idle: Option<Duration>) -> impl Stream<Item = ProviderResult<String>> + Send {
    frames_to_lines(resp.bytes_stream().map(|r| r.map_err(ProviderError::from_body_read)), idle)
}

fn frames_to_lines<B: AsRef<[u8]> + Send>(bytes: impl Stream<Item = ProviderResult<B>> + Send, idle: Option<Duration>) -> impl Stream<Item = ProviderResult<String>> + Send {
    async_stream::stream! {
        futures::pin_mut!(bytes);
        let mut buf: Vec<u8> = Vec::new();
        loop {
            loop {
                match take_frame(&mut buf) {
                    Ok(Some(frame)) => match frame_line(&frame) {
                        Ok(Some(line)) => yield Ok(line),
                        Ok(None) => {}
                        Err(e) => { yield Err(e); return; }
                    },
                    Ok(None) => break,
                    Err(e) => { yield Err(ProviderError::Network(e)); return; }
                }
            }
            let next = match idle {
                Some(d) => match tokio::time::timeout(d, bytes.next()).await {
                    Ok(n) => n,
                    Err(_) => { yield Err(ProviderError::Network("ReadTimeout: The read operation timed out".into())); return; }
                },
                None => bytes.next().await,
            };
            match next {
                Some(Ok(chunk)) => buf.extend_from_slice(chunk.as_ref()),
                Some(Err(e)) => { yield Err(e); return; }
                None => return,
            }
        }
    }
}

// ── discovery ───────────────────────────────────────────────────────────────

/// Profiles that do not chat: image, video and embedding models.
fn is_chat_profile(id: &str) -> bool {
    !["stability.", "twelvelabs.", "embed", "rerank"].iter().any(|s| id.contains(s))
}

/// The model a profile routes to: its ID without the geography prefix.
fn profile_model(id: &str) -> &str {
    GEO_PREFIXES.iter().find_map(|p| id.strip_prefix(p)).unwrap_or(id)
}

/// The profiles a model list offers: none for a model AWS marks LEGACY
/// (it is on its way out; naming its ID still runs it), and only the
/// `global.` profile of a model that also has a geography's.
fn current_profiles(ids: Vec<String>, legacy: &std::collections::HashSet<String>) -> Vec<String> {
    let global: std::collections::HashSet<String> = ids.iter().filter_map(|i| i.strip_prefix("global.")).map(String::from).collect();
    ids.into_iter().filter(|id| !legacy.contains(profile_model(id)) && (id.starts_with("global.") || !global.contains(profile_model(id)))).collect()
}

/// The IDs of the foundation models AWS marks LEGACY in `region`. Empty when
/// the list cannot be read, so a failure hides nothing.
async fn legacy_models(region: &str, token: &str) -> std::collections::HashSet<String> {
    let url = format!("https://bedrock.{region}.amazonaws.com/foundation-models");
    let resp = shared_client().get(&url).header("Authorization", format!("Bearer {token}")).timeout(Duration::from_secs(5)).send().await;
    let Ok(data) = (match resp {
        Ok(r) if r.status().is_success() => r.json::<Value>().await.map_err(|e| e.to_string()),
        Ok(r) => Err(r.status().to_string()),
        Err(e) => Err(e.to_string()),
    }) else {
        return Default::default();
    };
    data.get("modelSummaries")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter(|m| m.pointer("/modelLifecycle/status").and_then(Value::as_str) == Some("LEGACY"))
        .filter_map(|m| m.get("modelId").and_then(Value::as_str).map(String::from))
        .collect()
}

/// The account's current system inference profiles in `region` that chat.
pub(super) async fn inference_profiles(region: &str, token: &str) -> Result<Vec<String>, super::ListError> {
    let (ids, legacy) = tokio::join!(all_profiles(region, token), legacy_models(region, token));
    Ok(current_profiles(ids?, &legacy))
}

async fn all_profiles(region: &str, token: &str) -> Result<Vec<String>, super::ListError> {
    use super::ListError::NoAnswer;
    let mut out = vec![];
    let mut next: Option<String> = None;
    for _ in 0..10 {
        let mut url = format!("https://bedrock.{region}.amazonaws.com/inference-profiles?typeEquals=SYSTEM_DEFINED&maxResults=1000");
        if let Some(t) = &next {
            url.push_str(&format!("&nextToken={}", quote(t)));
        }
        let r = shared_client().get(&url).header("Authorization", format!("Bearer {token}")).timeout(Duration::from_secs(5)).send().await.map_err(|e| NoAnswer(e.to_string()))?;
        let st = r.status().as_u16();
        if st >= 400 {
            return Err(super::list_status_error(st, &url));
        }
        let data: Value = r.json().await.map_err(|e| NoAnswer(e.to_string()))?;
        let page = data.get("inferenceProfileSummaries").and_then(Value::as_array).into_iter().flatten();
        out.extend(
            page.filter(|p| p.get("status").and_then(Value::as_str).is_none_or(|s| s == "ACTIVE"))
                .filter_map(|p| p.get("inferenceProfileId").and_then(Value::as_str))
                .filter(|id| is_chat_profile(id))
                .map(String::from),
        );
        next = data.get("nextToken").and_then(Value::as_str).filter(|t| !t.is_empty()).map(String::from);
        if next.is_none() {
            break;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_list_offers_current_models_once_preferring_global() {
        let ids = [
            "global.anthropic.claude-sonnet-4-6",
            "us.anthropic.claude-sonnet-4-6",
            "us.amazon.nova-pro-v1:0",
            "global.anthropic.claude-sonnet-4-5-20250929-v1:0",
            "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
        ];
        let legacy = ["anthropic.claude-sonnet-4-5-20250929-v1:0".to_string()].into_iter().collect();
        assert_eq!(current_profiles(ids.map(String::from).to_vec(), &legacy), ["global.anthropic.claude-sonnet-4-6", "us.amazon.nova-pro-v1:0"]);
        // A legacy model still runs when named.
        assert!(is_runtime_model("us.anthropic.claude-sonnet-4-5-20250929-v1:0"));
    }

    /// One event-stream frame with string headers (CRCs left zero: not checked).
    fn frame(headers: &[(&str, &str)], payload: &[u8]) -> Vec<u8> {
        let mut h = vec![];
        for (k, v) in headers {
            h.push(k.len() as u8);
            h.extend_from_slice(k.as_bytes());
            h.push(7);
            h.extend_from_slice(&(v.len() as u16).to_be_bytes());
            h.extend_from_slice(v.as_bytes());
        }
        let total = 16 + h.len() + payload.len();
        let mut f = vec![];
        f.extend_from_slice(&(total as u32).to_be_bytes());
        f.extend_from_slice(&(h.len() as u32).to_be_bytes());
        f.extend_from_slice(&[0; 4]);
        f.extend_from_slice(&h);
        f.extend_from_slice(payload);
        f.extend_from_slice(&[0; 4]);
        f
    }

    fn chunk(event: &Value) -> Vec<u8> {
        use base64::Engine;
        let wrapped = json!({"bytes": base64::engine::general_purpose::STANDARD.encode(event.to_string())});
        frame(&[(":event-type", "chunk"), (":content-type", "application/json"), (":message-type", "event")], wrapped.to_string().as_bytes())
    }

    async fn lines_of(parts: Vec<Vec<u8>>) -> Vec<ProviderResult<String>> {
        let s = futures::stream::iter(parts.into_iter().map(Ok));
        frames_to_lines(s, None).collect().await
    }

    #[test]
    fn inference_profiles_and_versioned_ids_go_to_the_runtime() {
        for id in [
            "global.anthropic.claude-sonnet-4-6",
            "us.anthropic.claude-haiku-4-5-20251001-v1:0",
            "eu.amazon.nova-pro-v1:0",
            "openai.gpt-oss-120b-1:0",
            "arn:aws:bedrock:us-east-1:1:application-inference-profile/x",
        ] {
            assert!(is_runtime_model(id), "{id}");
        }
        for id in ["anthropic.claude-haiku-4-5", "qwen.qwen3-next-80b-a3b-instruct", "openai.gpt-oss-120b"] {
            assert!(!is_runtime_model(id), "Mantle serves {id}");
        }
    }

    #[tokio::test]
    async fn frames_split_across_reads_become_messages_events() {
        let mut bytes = chunk(&json!({"type": "message_start"}));
        bytes.extend(frame(&[(":message-type", "event"), (":event-type", "metadata")], b"{}"));
        bytes.extend(chunk(&json!({"type": "message_stop"})));
        // Every split point, including inside a prelude and a header.
        for cut in [1, 5, 13, bytes.len() / 2, bytes.len() - 1] {
            let got: Vec<String> = lines_of(vec![bytes[..cut].to_vec(), bytes[cut..].to_vec()]).await.into_iter().map(Result::unwrap).collect();
            assert_eq!(got, [r#"data: {"type":"message_start"}"#, r#"data: {"type":"message_stop"}"#], "cut at {cut}");
        }
    }

    #[tokio::test]
    async fn an_exception_frame_is_the_matching_http_error() {
        let ex = frame(&[(":message-type", "exception"), (":exception-type", "throttlingException")], br#"{"message":"Too many requests"}"#);
        let got = lines_of(vec![chunk(&json!({"type": "message_start"})), ex]).await;
        assert!(got[0].is_ok());
        match &got[1] {
            Err(ProviderError::Http { status, message, .. }) => {
                assert_eq!(*status, 429);
                assert!(message.contains("throttlingException: Too many requests"), "{message}");
            }
            other => panic!("expected an HTTP error, got {other:?}"),
        }
    }

    #[tokio::test]
    async fn a_truncated_or_malformed_frame_does_not_panic() {
        let mut bad = frame(&[(":message-type", "event")], b"{}");
        bad[4..8].copy_from_slice(&1000u32.to_be_bytes());
        assert!(matches!(lines_of(vec![bad]).await.as_slice(), [Err(ProviderError::Network(_))]));
        let cut = chunk(&json!({"type": "message_start"}));
        assert!(lines_of(vec![cut[..cut.len() - 3].to_vec()]).await.is_empty());
    }

    /// A runtime stand-in: records the request and answers with `body`.
    async fn runtime_stub(content_type: &'static str, body: Vec<u8>) -> (String, Arc<std::sync::Mutex<Vec<String>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        let seen: Arc<std::sync::Mutex<Vec<String>>> = Default::default();
        let seen2 = seen.clone();
        tokio::spawn(async move {
            loop {
                let (mut s, _) = l.accept().await.unwrap();
                let mut buf = vec![0u8; 65536];
                let mut got = 0;
                loop {
                    got += s.read(&mut buf[got..]).await.unwrap();
                    let text = String::from_utf8_lossy(&buf[..got]).to_string();
                    if let Some(h) = text.find("\r\n\r\n") {
                        let cl: usize = text[..h].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                        if got >= h + 4 + cl {
                            seen2.lock().unwrap().push(text);
                            break;
                        }
                    }
                }
                let head = format!("HTTP/1.1 200 OK\r\ncontent-type: {content_type}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n", body.len());
                s.write_all(head.as_bytes()).await.unwrap();
                s.write_all(&body).await.unwrap();
                let _ = s.shutdown().await;
            }
        });
        (format!("http://{addr}"), seen)
    }

    #[tokio::test]
    async fn claude_on_the_runtime_streams_through_invoke_model() {
        let mut body = chunk(&json!({"type": "message_start", "message": {"usage": {"input_tokens": 3}}}));
        body.extend(chunk(&json!({"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}})));
        body.extend(chunk(&json!({"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": "Hello"}})));
        body.extend(chunk(&json!({"type": "message_delta", "delta": {"stop_reason": "end_turn"}, "usage": {"output_tokens": 1}})));
        body.extend(chunk(&json!({"type": "message_stop"})));
        let (base, seen) = runtime_stub("application/vnd.amazon.eventstream", body).await;
        let mut kw = Kwargs::new();
        kw.insert("max_tokens".into(), json!(64));
        let p = provider("tok", "global.anthropic.claude-haiku-4-5-20251001-v1:0", &base, true, kw).unwrap();
        let mut s = p.stream(&[ChatMessage::user("hi")], None, &Kwargs::new()).await.unwrap();
        let mut text = String::new();
        while let Some(c) = s.next().await {
            if let Some(t) = c.unwrap().choices.first().and_then(|ch| ch.delta.content.clone()) {
                text.push_str(&t);
            }
        }
        assert_eq!(text, "Hello");
        let req = seen.lock().unwrap()[0].clone();
        assert!(req.starts_with("POST /model/global.anthropic.claude-haiku-4-5-20251001-v1%3A0/invoke-with-response-stream "), "{req}");
        assert!(req.to_lowercase().contains("authorization: bearer tok"));
        let sent: Value = serde_json::from_str(&req[req.find("\r\n\r\n").unwrap() + 4..]).unwrap();
        assert_eq!(sent["anthropic_version"], "bedrock-2023-05-31");
        assert!(sent.get("model").is_none() && sent.get("stream").is_none(), "{sent}");
        assert_eq!(sent["max_tokens"], 64);
    }

    /// Amazon's models drop the tool definitions for `tool_choice: none`, so a
    /// summary request would miss the cached turn; it is left out for them
    /// and sent to every other runtime model.
    #[tokio::test]
    async fn tool_choice_none_is_left_out_only_for_amazon_models() {
        for (model, sent_none) in [("global.amazon.ergo-1.0", false), ("global.moonshotai.kimi-k3.1", true)] {
            let (base, seen) = runtime_stub("text/event-stream", b"data: [DONE]\n\n".to_vec()).await;
            let p = provider("tok", model, &base, false, Kwargs::new()).unwrap();
            let tools = [json!({"type": "function", "function": {"name": "read", "parameters": {"type": "object"}}})];
            let kw: Kwargs = [("tool_choice".to_string(), json!("none"))].into_iter().collect();
            let mut s = p.stream(&[ChatMessage::user("hi")], Some(&tools), &kw).await.unwrap();
            while s.next().await.is_some() {}
            let req = seen.lock().unwrap()[0].clone();
            let sent: Value = serde_json::from_str(&req[req.find("\r\n\r\n").unwrap() + 4..]).unwrap();
            assert_eq!(sent["tools"][0]["function"]["name"], "read", "{model}");
            assert_eq!(sent.get("tool_choice") == Some(&json!("none")), sent_none, "{model}: {sent}");
        }
    }
}
