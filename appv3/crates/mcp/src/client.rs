// size-ceiling: 1099 — split the HTTP transport from the HTTP+SSE transport
//! Minimal MCP client (JSON-RPC 2.0) over stdio and Streamable HTTP — the
//! subset of the Python `mcp` SDK `ClientSession` that v2 uses.

use crate::config::HttpKind;
use appv3_core::otel::{self, Span, SpanKind};
use connection::Connection;
use futures::StreamExt;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
#[cfg(test)]
use stdio::stdio_command;
use stdio::{write_line, Stdio};
use tokio::sync::oneshot;

/// `LATEST_HANDSHAKE_VERSION` of the v2 SDK (mcp 2.2).
pub const PROTOCOL_VERSION: &str = "2025-11-25";
const HANDSHAKE_PROTOCOL_VERSIONS: [&str; 4] = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];

/// The `MCP send …` span. In the v2 SDK, JSON-RPC error responses are raised
/// after the span has closed and transport / OAuth failures happen in the
/// transport task (the waiter only sees the connection close), so the span
/// always ends UNSET; only a dropped (cancelled) future records an exception.
struct SpanGuard(Option<Span>);

impl SpanGuard {
    fn finish(mut self) {
        if let Some(span) = self.0.take() {
            span.end();
        }
    }
}

impl Drop for SpanGuard {
    fn drop(&mut self) {
        if let Some(span) = self.0.take() {
            span.exit_with_exception("asyncio.exceptions.CancelledError", "");
        }
    }
}

#[derive(Debug, Clone, thiserror::Error)]
pub enum McpError {
    /// JSON-RPC error response (`mcp.shared.exceptions.MCPError`).
    #[error("{0}")]
    Rpc(String),
    /// Raised by the session itself (not the transport task group), so the
    /// connection still shuts down cleanly.
    #[error("{1}")]
    Session(&'static str, String),
    /// Transport failure; `.0` is the Python exception type name.
    #[error("{1}")]
    Transport(&'static str, String),
}

impl McpError {
    /// `f"{type(exc).__name__}: {exc}"`.
    pub fn formatted(&self) -> String {
        match self {
            McpError::Rpc(m) => format!("MCPError: {m}"),
            McpError::Session(kind, m) => format!("{kind}: {m}"),
            McpError::Transport(kind, m) => format!("{kind}: {m}"),
        }
    }
    pub fn type_name(&self) -> &'static str {
        match self {
            McpError::Rpc(_) => "MCPError",
            McpError::Transport(k, _) | McpError::Session(k, _) => k,
        }
    }
}

#[derive(Default)]
struct PendingInner {
    closed: bool,
    map: HashMap<i64, oneshot::Sender<Result<Value, McpError>>>,
}

type Pending = Arc<Mutex<PendingInner>>;

/// Takes the message by value so the result moves out: tool results can carry
/// multi-MB base64 images, and cloning them doubled every response.
fn rpc_result(mut msg: Value) -> Result<Value, McpError> {
    if let Some(err) = msg.get("error") {
        return Err(McpError::Rpc(err.get("message").and_then(|m| m.as_str()).unwrap_or("Unknown error").to_string()));
    }
    Ok(msg.as_object_mut().and_then(|m| m.remove("result")).unwrap_or(json!({})))
}

// ── Streamable HTTP ─────────────────────────────────────────────────────────
//
// Port of `mcp.client.streamable_http` (SDK 2.2): non-2xx replies become
// JSON-RPC errors, redirects are followed only within the endpoint's origin,
// SSE responses resolve on the first response/error event (resuming with
// `Last-Event-ID`), and a standalone GET stream carries server requests.

const MAX_RECONNECTION_ATTEMPTS: u32 = 2;
const DEFAULT_RECONNECTION_DELAY_MS: u64 = 1000;
const MAX_REDIRECTS: usize = 20;

struct Http {
    url: String,
    /// What a legacy HTTP+SSE fallback is built from.
    headers: Vec<(String, String)>,
    /// POST / DELETE: follows only method-preserving (307/308) in-origin redirects.
    client: reqwest::Client,
    /// GET streams: follows any in-origin redirect.
    client_get: reqwest::Client,
    /// The session, protocol, GET stream and fallback state of the connection.
    conn: Connection,
    auth: Option<Arc<crate::oauth::OAuthProvider>>,
    /// In-flight replies to server requests (part of v2's transport task group).
    replies: Mutex<Vec<tokio::task::JoinHandle<()>>>,
}

/// reqwest failure → httpx-style exception name.
pub(crate) fn transport_err(e: reqwest::Error) -> McpError {
    McpError::Transport(if e.is_timeout() { "ReadTimeout" } else { "ConnectError" }, e.to_string())
}

fn rpc_err(m: impl Into<String>) -> McpError {
    McpError::Rpc(m.into())
}

/// Whether `next` stays within `sent`'s origin (plus the SDK's userinfo rule).
fn within_origin(sent: &url::Url, next: &url::Url) -> bool {
    if (!next.username().is_empty() || next.password().is_some()) && (next.username(), next.password()) != (sent.username(), sent.password()) {
        return false;
    }
    let same = sent.scheme() == next.scheme() && sent.host_str() == next.host_str() && sent.port() == next.port();
    same || (sent.host_str() == next.host_str() && sent.scheme() == "http" && sent.port().is_none() && next.scheme() == "https" && next.port().is_none())
}

fn origin_policy(any_status: bool) -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(move |attempt| {
        let keeps_method = any_status || matches!(attempt.status().as_u16(), 307 | 308);
        let prev = attempt.previous().last().cloned();
        if attempt.previous().len() > MAX_REDIRECTS || !keeps_method || !prev.map(|p| within_origin(&p, attempt.url())).unwrap_or(false) {
            attempt.stop()
        } else {
            attempt.follow()
        }
    })
}

/// `Location` of a redirect response that is not followed.
fn unfollowed_redirect(resp: &reqwest::Response) -> Option<String> {
    if !matches!(resp.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
        return None;
    }
    let loc = resp.headers().get("location")?.to_str().ok()?;
    let mut location = resp.url().join(loc).ok()?;
    let _ = location.set_username("");
    let _ = location.set_password(None);
    location.set_query(None);
    location.set_fragment(None);
    if resp.url().scheme() == "https" && location.scheme() == "http" {
        let mut https = location.clone();
        let _ = https.set_scheme("https");
        return Some(format!(
            "Redirect to {location} not followed: it would downgrade this HTTPS endpoint to plain HTTP.\nThe server is likely behind a TLS-terminating proxy whose forwarded headers it does not trust,\noften combined with a trailing-slash difference. Try {https} instead, or fix the proxy settings."
        ));
    }
    Some(format!("Redirect to {location} not followed; use that URL as the endpoint if it is the intended server"))
}

/// Message of a well-formed `JSONRPCError` (`jsonrpc_message_adapter` shape).
fn jsonrpc_error_message(v: &Value) -> Option<String> {
    let o = v.as_object()?;
    if o.get("jsonrpc")?.as_str()? != "2.0" || !o.contains_key("id") || o.contains_key("result") || o.contains_key("method") {
        return None;
    }
    let id = &o["id"];
    if !(id.is_null() || id.is_string() || id.is_i64() || id.is_u64()) {
        return None;
    }
    let err = o.get("error")?.as_object()?;
    err.get("code")?.as_i64()?;
    err.get("message")?.as_str().map(String::from)
}

fn content_type(resp: &reqwest::Response) -> String {
    resp.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("").to_lowercase()
}

#[derive(Default)]
struct SseEvent {
    event: String,
    data: String,
    id: Option<String>,
    retry: Option<u64>,
}

/// Incremental SSE parser (`httpx_sse` field rules).
#[derive(Default)]
struct SseParser {
    // Splits on bytes, so a UTF-8 char split across chunks stays intact.
    lines: appv3_providers::sse::LineBuf,
    event: Option<String>,
    data: Vec<String>,
    id: Option<String>,
    retry: Option<u64>,
}

impl SseParser {
    fn feed(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        let mut lines = Vec::new();
        self.lines.push(chunk, &mut lines);
        let mut out = vec![];
        for line in lines {
            if line.is_empty() {
                if self.event.is_none() && self.data.is_empty() && self.id.is_none() && self.retry.is_none() {
                    continue;
                }
                out.push(SseEvent {
                    event: self.event.take().unwrap_or_else(|| "message".into()),
                    data: std::mem::take(&mut self.data).join("\n"),
                    id: self.id.take(),
                    retry: self.retry.take(),
                });
                continue;
            }
            if line.starts_with(':') {
                continue;
            }
            let (field, value) = match line.split_once(':') {
                Some((f, v)) => (f.to_string(), v.strip_prefix(' ').unwrap_or(v).to_string()),
                None => (line.clone(), String::new()),
            };
            match field.as_str() {
                "event" => self.event = Some(value),
                "data" => self.data.push(value),
                "id" if !value.contains('\0') => self.id = Some(value),
                "retry" => self.retry = value.parse().ok(),
                _ => {}
            }
        }
        out
    }
}

enum SseOutcome {
    Done(Result<Value, McpError>),
    Ended { last_event_id: Option<String>, retry_ms: Option<u64> },
}

/// The configured headers, sent on every request.
fn header_map(headers: &[(String, String)]) -> Result<reqwest::header::HeaderMap, McpError> {
    let mut hm = reqwest::header::HeaderMap::new();
    for (k, v) in headers {
        let (Ok(name), Ok(val)) = (reqwest::header::HeaderName::from_bytes(k.as_bytes()), reqwest::header::HeaderValue::from_str(v)) else {
            return Err(McpError::Transport("LocalProtocolError", format!("Illegal header value {}", crate::config::py_repr_str(k))));
        };
        hm.insert(name, val);
    }
    Ok(hm)
}

/// A client with `hm` that follows in-origin redirects: any of them with
/// `any_status` (GET), else only the method-preserving ones.
fn http_client(hm: &reqwest::header::HeaderMap, any_status: bool) -> Result<reqwest::Client, McpError> {
    reqwest::Client::builder()
        .default_headers(hm.clone())
        .connect_timeout(std::time::Duration::from_secs(30))
        .read_timeout(std::time::Duration::from_secs(300))
        .redirect(origin_policy(any_status))
        .build()
        .map_err(|e| McpError::Transport("ConnectError", e.to_string()))
}

/// The error for a non-2xx reply that carries no JSON-RPC error.
fn status_err(status: u16) -> McpError {
    rpc_err(format!("Server returned an error response (HTTP {status})"))
}

impl Http {
    fn new(url: &str, headers: &[(String, String)], auth: Option<Arc<crate::oauth::OAuthProvider>>, fallback: bool) -> Result<Self, McpError> {
        let hm = header_map(headers)?;
        Ok(Http {
            url: url.to_string(),
            headers: headers.to_vec(),
            client: http_client(&hm, false)?,
            client_get: http_client(&hm, true)?,
            conn: Connection::new(fallback),
            auth,
            replies: Mutex::new(vec![]),
        })
    }

    async fn send(&self, rb: reqwest::RequestBuilder, get: bool, started: Option<oneshot::Sender<()>>) -> Result<reqwest::Response, McpError> {
        let req = rb.build().map_err(transport_err)?;
        let client = if get { &self.client_get } else { &self.client };
        match &self.auth {
            Some(a) => a.send(client, req, started).await,
            None => {
                let r = client.execute(req).await.map_err(transport_err);
                if let Some(tx) = started {
                    let _ = tx.send(());
                }
                r
            }
        }
    }

    /// Request builder with the standard headers — applied to every transport request.
    fn request(&self, method: reqwest::Method) -> reqwest::RequestBuilder {
        let (session_id, protocol) = self.conn.headers();
        self.request_in(method, session_id, protocol)
    }

    fn request_in(&self, method: reqwest::Method, session_id: Option<String>, protocol: Option<String>) -> reqwest::RequestBuilder {
        let client = if method == reqwest::Method::GET { &self.client_get } else { &self.client };
        let mut r = client.request(method, &self.url).header("accept", "application/json, text/event-stream").header("content-type", "application/json");
        if let Some(sid) = session_id {
            r = r.header("mcp-session-id", sid);
        }
        if let Some(v) = protocol {
            r = r.header("mcp-protocol-version", v);
        }
        r
    }

    fn sse_get(&self, last_event_id: Option<&str>) -> reqwest::RequestBuilder {
        let mut rb = self.request(reqwest::Method::GET).header("cache-control", "no-store");
        if let Some(id) = last_event_id {
            rb = rb.header("last-event-id", id);
        }
        rb
    }

    /// POST one message. `want_id` is `None` for notifications and replies.
    async fn post(self: &Arc<Self>, msg: &Value, want_id: Option<i64>) -> Result<Option<Value>, McpError> {
        if self.conn.is_closed() {
            return Err(rpc_err("Connection closed"));
        }
        let rb = self.request(reqwest::Method::POST).body(serde_json::to_vec(msg).unwrap_or_default());
        let resp = self.send(rb, false, None).await?;
        let status = resp.status().as_u16();
        let is_request = want_id.is_some();
        if status == 202 {
            return if is_request { Err(rpc_err("server answered a request with 202 Accepted")) } else { Ok(None) };
        }
        if let Some(note) = unfollowed_redirect(&resp) {
            tracing::warn!("{note}");
            return if is_request { Err(rpc_err(note)) } else { Ok(None) };
        }
        if status >= 400 {
            if !is_request {
                return Ok(None);
            }
            if matches!(status, 400 | 404 | 405) && msg.get("method").and_then(|m| m.as_str()) == Some("initialize") {
                self.conn.refused(status);
            }
            if content_type(&resp).starts_with("application/json") {
                if let Ok(body) = resp.bytes().await {
                    if let Some(m) = serde_json::from_slice::<Value>(&body).ok().as_ref().and_then(jsonrpc_error_message) {
                        return Err(rpc_err(m));
                    }
                }
                tracing::debug!("Non-2xx body was not a JSON-RPC error; using fallback");
            }
            return Err(match status {
                404 if self.conn.session_id().is_none() => rpc_err("Not Found"),
                404 => rpc_err("Session terminated"),
                _ => status_err(status),
            });
        }
        if msg.get("method").and_then(|m| m.as_str()) == Some("initialize") {
            if let Some(sid) = resp.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()).filter(|s| !s.is_empty()) {
                self.conn.session_opened(sid.to_string());
            }
        }
        if !is_request {
            return Ok(None);
        }
        let ctype = content_type(&resp);
        if ctype.starts_with("application/json") {
            let body = resp.bytes().await.map_err(|e| rpc_err(format!("Failed to parse JSON response: {e}")))?;
            let v: Value = serde_json::from_slice(&body).map_err(|e| rpc_err(format!("Failed to parse JSON response: {e}")))?;
            if !v.is_object() || v.get("jsonrpc").is_none() {
                return Err(rpc_err("Failed to parse JSON response: invalid JSON-RPC message"));
            }
            if v.get("method").is_some() {
                self.handle_server_message(&v);
                return Err(rpc_err("Connection closed"));
            }
            return rpc_result(v).map(Some);
        }
        if ctype.starts_with("text/event-stream") {
            let mut outcome = self.read_sse(resp, true).await;
            let mut attempt = 0;
            loop {
                match outcome {
                    SseOutcome::Done(r) => return r.map(Some),
                    SseOutcome::Ended { last_event_id: None, .. } => return Err(rpc_err("SSE stream ended without a response")),
                    SseOutcome::Ended { last_event_id: Some(id), retry_ms } => {
                        // `_handle_reconnection`
                        if attempt >= MAX_RECONNECTION_ATTEMPTS {
                            return Err(rpc_err("SSE stream ended and reconnection attempts were exhausted"));
                        }
                        tokio::time::sleep(std::time::Duration::from_millis(retry_ms.unwrap_or(DEFAULT_RECONNECTION_DELAY_MS))).await;
                        match self.send(self.sse_get(Some(&id)), true, None).await {
                            Ok(r) if r.status().is_success() => {
                                attempt = 0;
                                outcome = match self.read_sse(r, true).await {
                                    SseOutcome::Ended { last_event_id, retry_ms: rm } => SseOutcome::Ended { last_event_id: last_event_id.or(Some(id)), retry_ms: rm.or(retry_ms) },
                                    done => done,
                                };
                            }
                            _ => {
                                attempt += 1;
                                outcome = SseOutcome::Ended { last_event_id: Some(id), retry_ms };
                            }
                        }
                    }
                }
            }
        }
        tracing::error!("Unexpected content type: {ctype}");
        Err(rpc_err(format!("Unexpected content type: {ctype}")))
    }

    /// Read an SSE body; `for_request` resolves on the first response/error.
    async fn read_sse(self: &Arc<Self>, resp: reqwest::Response, for_request: bool) -> SseOutcome {
        let mut stream = resp.bytes_stream();
        let mut parser = SseParser::default();
        let (mut last_event_id, mut retry_ms) = (None, None);
        while let Some(chunk) = stream.next().await {
            let Ok(chunk) = chunk else { break };
            for ev in parser.feed(&chunk) {
                if let Some(id) = ev.id.filter(|s| !s.is_empty()) {
                    last_event_id = Some(id);
                }
                if ev.retry.is_some() {
                    retry_ms = ev.retry;
                }
                if ev.event != "message" {
                    tracing::warn!("Unknown SSE event: {}", ev.event);
                    continue;
                }
                if ev.data.is_empty() {
                    continue;
                }
                let msg = match serde_json::from_str::<Value>(&ev.data) {
                    Ok(m) if m.is_object() && m.get("jsonrpc").is_some() => m,
                    Ok(_) | Err(_) => {
                        tracing::error!("Error parsing SSE message");
                        if for_request {
                            return SseOutcome::Done(Err(rpc_err("Failed to parse SSE message: invalid JSON-RPC message")));
                        }
                        continue;
                    }
                };
                if msg.get("method").is_some() {
                    self.handle_server_message(&msg);
                } else if for_request && msg.get("id").is_some() {
                    return SseOutcome::Done(rpc_result(msg));
                }
            }
        }
        SseOutcome::Ended { last_event_id, retry_ms }
    }

    /// Server → client request: answer `ping`, reject the rest; drop notifications.
    fn handle_server_message(self: &Arc<Self>, msg: &Value) {
        let (Some(id), Some(method)) = (msg.get("id").cloned(), msg.get("method").and_then(|m| m.as_str())) else { return };
        let reply = if method == "ping" {
            json!({"jsonrpc": "2.0", "id": id, "result": {}})
        } else {
            json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}})
        };
        let me = self.clone();
        let h = tokio::spawn(async move {
            let _ = me.post(&reply, None).await;
        });
        let mut g = self.replies.lock().unwrap();
        g.retain(|t| !t.is_finished());
        g.push(h);
    }

    /// `handle_get_stream` — standalone GET SSE stream with auto-reconnect.
    async fn run_get_stream(self: Arc<Self>, mut started: Option<oneshot::Sender<()>>) {
        let mut attempt = 0;
        let mut last_event_id: Option<String> = None;
        let mut retry_ms: Option<u64> = None;
        while attempt < MAX_RECONNECTION_ATTEMPTS {
            if !self.conn.may_stream() {
                return;
            }
            match self.send(self.sse_get(last_event_id.as_deref()), true, started.take()).await {
                Ok(resp) => {
                    if let Some(note) = unfollowed_redirect(&resp) {
                        tracing::warn!("GET stream not opened: {note}");
                        return;
                    }
                    if resp.status().is_success() && content_type(&resp).starts_with("text/event-stream") {
                        if let SseOutcome::Ended { last_event_id: l, retry_ms: r } = self.read_sse(resp, false).await {
                            last_event_id = l.or(last_event_id);
                            retry_ms = r.or(retry_ms);
                        }
                        attempt = 0;
                    } else {
                        tracing::debug!("GET stream error");
                        attempt += 1;
                    }
                }
                Err(_) => attempt += 1,
            }
            if attempt >= MAX_RECONNECTION_ATTEMPTS {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(retry_ms.unwrap_or(DEFAULT_RECONNECTION_DELAY_MS))).await;
        }
    }

    /// Starts the standalone GET stream, as v2 does when the `initialized`
    /// notification is sent, and lets it reach the wire before the next request.
    async fn open_get_stream(self: &Arc<Self>) {
        let (tx, rx) = oneshot::channel();
        let task = tokio::spawn(self.clone().run_get_stream(Some(tx)));
        self.conn.open_stream(task.abort_handle());
        let _ = tokio::time::timeout(std::time::Duration::from_secs(1), rx).await;
    }

    /// Stops what runs beside the requests. With `terminate`, the replies in
    /// flight get a moment to land first.
    async fn stop_replies(&self, terminate: bool) {
        let replies: Vec<_> = std::mem::take(&mut *self.replies.lock().unwrap());
        if terminate {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), futures::future::join_all(replies)).await;
        } else {
            replies.iter().for_each(|h| h.abort());
        }
    }

    async fn close(&self, terminate: bool) {
        // Closed first: the stream and any later post stop with it. The
        // `DELETE` is built from what the connection had, which it no longer holds.
        let closing = self.conn.close();
        self.stop_replies(terminate).await;
        if let (true, Some(session_id)) = (terminate, closing.session_id) {
            let rb = self.request_in(reqwest::Method::DELETE, Some(session_id), closing.protocol);
            let _ = tokio::time::timeout(std::time::Duration::from_secs(5), self.send(rb, false, None)).await;
        }
    }
}

// ── HTTP+SSE (MCP 2024-11-05) ───────────────────────────────────────────────
//
// The legacy transport: a GET opens an SSE stream whose `endpoint` event
// names the URL to POST messages to, and the replies come back on the
// stream. Used for `sse` servers, and for `http` ones that refuse
// Streamable HTTP.

/// How long the stream may take to name its endpoint.
const SSE_ENDPOINT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

struct Sse {
    url: url::Url,
    client_get: reqwest::Client,
    client_post: reqwest::Client,
    auth: Option<Arc<crate::oauth::OAuthProvider>>,
    /// Where to POST, once the stream has said; the lock serializes opening it.
    endpoint: tokio::sync::Mutex<Option<url::Url>>,
    pending: Pending,
    reader: Mutex<Option<tokio::task::JoinHandle<()>>>,
    replies: Mutex<Vec<tokio::task::JoinHandle<()>>>,
}

/// Sends `rb`, through the OAuth flow when the server signs in.
async fn send_authed(auth: Option<&crate::oauth::OAuthProvider>, client: &reqwest::Client, rb: reqwest::RequestBuilder) -> Result<reqwest::Response, McpError> {
    let req = rb.build().map_err(transport_err)?;
    match auth {
        Some(a) => a.send(client, req, None).await,
        None => client.execute(req).await.map_err(transport_err),
    }
}

/// Fails every request still waiting and refuses new ones.
fn close_pending(pending: &Pending) {
    let mut g = pending.lock().unwrap();
    g.closed = true;
    for (_, tx) in g.map.drain() {
        let _ = tx.send(Err(rpc_err("Connection closed")));
    }
}

impl Sse {
    fn new(url: &str, headers: &[(String, String)], auth: Option<Arc<crate::oauth::OAuthProvider>>) -> Result<Self, McpError> {
        let parsed = url::Url::parse(url).map_err(|e| McpError::Transport("UnsupportedProtocol", format!("{e}: {url}")))?;
        let hm = header_map(headers)?;
        Ok(Sse {
            url: parsed,
            client_get: http_client(&hm, true)?,
            client_post: http_client(&hm, false)?,
            auth,
            endpoint: tokio::sync::Mutex::new(None),
            pending: Arc::default(),
            reader: Mutex::new(None),
            replies: Mutex::new(vec![]),
        })
    }

    /// The URL to POST to: opens the stream and waits for its `endpoint`
    /// event the first time.
    async fn endpoint(self: &Arc<Self>) -> Result<url::Url, McpError> {
        let mut slot = self.endpoint.lock().await;
        if let Some(u) = slot.as_ref() {
            return Ok(u.clone());
        }
        if self.pending.lock().unwrap().closed {
            return Err(rpc_err("Connection closed"));
        }
        let rb = self.client_get.get(self.url.clone()).header("accept", "text/event-stream").header("cache-control", "no-store");
        let resp = send_authed(self.auth.as_deref(), &self.client_get, rb).await?;
        if let Some(note) = unfollowed_redirect(&resp) {
            return Err(rpc_err(note));
        }
        if !resp.status().is_success() {
            return Err(status_err(resp.status().as_u16()));
        }
        let ctype = content_type(&resp);
        if !ctype.starts_with("text/event-stream") {
            return Err(rpc_err(format!("Unexpected content type: {ctype}")));
        }
        let mut stream = resp.bytes_stream();
        let mut parser = SseParser::default();
        let named = tokio::time::timeout(SSE_ENDPOINT_TIMEOUT, async {
            while let Some(Ok(chunk)) = stream.next().await {
                let mut events = parser.feed(&chunk).into_iter();
                while let Some(ev) = events.next() {
                    if ev.event == "endpoint" {
                        return Some((ev.data, events.collect::<Vec<_>>()));
                    }
                    tracing::debug!("mcp_sse_event_before_endpoint event={}", ev.event);
                }
            }
            None
        })
        .await;
        let (data, rest) = match named {
            Ok(Some(found)) => found,
            Ok(None) => return Err(rpc_err("SSE stream ended before it named its endpoint")),
            Err(_) => return Err(rpc_err(format!("SSE stream named no endpoint within {} s", SSE_ENDPOINT_TIMEOUT.as_secs()))),
        };
        let endpoint = self.url.join(data.trim()).map_err(|e| rpc_err(format!("Invalid SSE endpoint {}: {e}", crate::config::py_repr_str(data.trim()))))?;
        // Messages, and the token with them, go only to the server's own origin.
        if !within_origin(&self.url, &endpoint) {
            return Err(rpc_err(format!("SSE endpoint {endpoint} is not on the server's origin; not used")));
        }
        let me = Arc::downgrade(self);
        let pending = self.pending.clone();
        let task = tokio::spawn(async move {
            for ev in rest {
                Sse::dispatch(&me, &pending, ev);
            }
            while let Some(Ok(chunk)) = stream.next().await {
                for ev in parser.feed(&chunk) {
                    Sse::dispatch(&me, &pending, ev);
                }
            }
            close_pending(&pending);
        });
        if let Some(old) = self.reader.lock().unwrap().replace(task) {
            old.abort();
        }
        *slot = Some(endpoint.clone());
        Ok(endpoint)
    }

    /// One event from the stream: a reply settles its request; a server
    /// request gets `ping` answered and the rest refused.
    fn dispatch(me: &std::sync::Weak<Sse>, pending: &Pending, ev: SseEvent) {
        if ev.event != "message" {
            tracing::warn!("Unknown SSE event: {}", ev.event);
            return;
        }
        if ev.data.is_empty() {
            return;
        }
        let Ok(msg) = serde_json::from_str::<Value>(&ev.data) else {
            tracing::error!("Error parsing SSE message");
            return;
        };
        match (msg.get("id").cloned(), msg.get("method").and_then(|m| m.as_str())) {
            (Some(id), None) => {
                let tx = id.as_i64().and_then(|id| pending.lock().unwrap().map.remove(&id));
                if let Some(tx) = tx {
                    let _ = tx.send(rpc_result(msg));
                }
            }
            (Some(id), Some(method)) => {
                let Some(me) = me.upgrade() else { return };
                let reply = if method == "ping" {
                    json!({"jsonrpc": "2.0", "id": id, "result": {}})
                } else {
                    json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}})
                };
                let sender = me.clone();
                let h = tokio::spawn(async move {
                    let _ = sender.post(&reply).await;
                });
                let mut g = me.replies.lock().unwrap();
                g.retain(|t| !t.is_finished());
                g.push(h);
            }
            _ => {}
        }
    }

    async fn post(self: &Arc<Self>, msg: &Value) -> Result<(), McpError> {
        let endpoint = self.endpoint().await?;
        let rb = self.client_post.post(endpoint).header("content-type", "application/json").body(serde_json::to_vec(msg).unwrap_or_default());
        let resp = send_authed(self.auth.as_deref(), &self.client_post, rb).await?;
        if let Some(note) = unfollowed_redirect(&resp) {
            return Err(rpc_err(note));
        }
        if !resp.status().is_success() {
            return Err(status_err(resp.status().as_u16()));
        }
        Ok(())
    }

    async fn request(self: &Arc<Self>, id: i64, msg: &Value) -> Result<Value, McpError> {
        let (tx, rx) = oneshot::channel();
        {
            let mut g = self.pending.lock().unwrap();
            if g.closed {
                return Err(rpc_err("Connection closed"));
            }
            g.map.insert(id, tx);
        }
        if let Err(e) = self.post(msg).await {
            self.pending.lock().unwrap().map.remove(&id);
            return Err(e);
        }
        rx.await.unwrap_or_else(|_| Err(rpc_err("Connection closed")))
    }

    fn close(&self) {
        if let Some(h) = self.reader.lock().unwrap().take() {
            h.abort();
        }
        for h in std::mem::take(&mut *self.replies.lock().unwrap()) {
            h.abort();
        }
        close_pending(&self.pending);
    }
}

// ── session ─────────────────────────────────────────────────────────────────

#[derive(Clone)]
enum Transport {
    Stdio(Arc<Stdio>),
    Http(Arc<Http>),
    Sse(Arc<Sse>),
}

pub struct McpClient {
    /// Swapped once, from `Http` to `Sse`, when a server refuses Streamable HTTP.
    transport: Mutex<Transport>,
    next_id: AtomicI64,
    tool_timeout: std::time::Duration,
    /// Set while a user signs in: `initialize` meets the 401 and waits on
    /// their browser, so it gets this long instead of the request default.
    sign_in_wait: Option<std::time::Duration>,
}

/// Default deadline for `tools/call`; a server's `timeout` overrides it.
pub const DEFAULT_TOOL_TIMEOUT_S: u64 = 210;
/// Default deadline for every other request (`initialize`, `tools/list`, …).
pub const DEFAULT_REQUEST_TIMEOUT_S: u64 = 30;
/// Upper bound for a configured `timeout`.
pub const MAX_TIMEOUT_S: u64 = 270;

/// Cancels a request whose caller gave up (dropped or timed out) before the
/// reply: forgets its pending slot and sends `notifications/cancelled`, so
/// the server can stop the work. Disarmed once a reply (or a transport
/// error) settles the request.
struct CancelGuard<'a> {
    client: &'a McpClient,
    id: i64,
    method: &'a str,
    reason: &'static str,
    armed: bool,
}

impl Drop for CancelGuard<'_> {
    fn drop(&mut self) {
        if self.armed {
            self.client.cancel_request(self.id, self.method, self.reason);
        }
    }
}

impl McpClient {
    pub fn stdio(command: &str, args: &[String], env: &[(String, String)]) -> Result<Self, McpError> {
        McpClient::stdio_in(command, args, env, None)
    }

    /// [`McpClient::stdio`] with the child's working directory (`None`: this
    /// process's).
    pub fn stdio_in(command: &str, args: &[String], env: &[(String, String)], cwd: Option<&Path>) -> Result<Self, McpError> {
        Ok(McpClient::with_transport(Transport::Stdio(Arc::new(Stdio::spawn(command, args, env, cwd)?))))
    }

    /// An HTTP server's client: Streamable HTTP, or the legacy HTTP+SSE
    /// transport for [`HttpKind::Sse`]. [`HttpKind::Auto`] falls back to the
    /// legacy one when `initialize` is refused (see [`McpClient::initialize`]).
    pub fn http(url: &str, headers: &[(String, String)], auth: Option<crate::oauth::OAuthProvider>, kind: HttpKind) -> Result<Self, McpError> {
        let auth = auth.map(Arc::new);
        let transport = match kind {
            HttpKind::Sse => Transport::Sse(Arc::new(Sse::new(url, headers, auth)?)),
            HttpKind::Auto | HttpKind::Streamable => Transport::Http(Arc::new(Http::new(url, headers, auth, kind == HttpKind::Auto)?)),
        };
        Ok(McpClient::with_transport(transport))
    }

    fn with_transport(transport: Transport) -> Self {
        McpClient { transport: Mutex::new(transport), next_id: AtomicI64::new(1), tool_timeout: std::time::Duration::from_secs(DEFAULT_TOOL_TIMEOUT_S), sign_in_wait: None }
    }

    fn transport(&self) -> Transport {
        self.transport.lock().unwrap().clone()
    }

    /// Use the server's configured `timeout` (seconds, clamped to
    /// [`MAX_TIMEOUT_S`]) for tool calls; `None` keeps the default.
    pub fn with_timeout(mut self, secs: Option<u64>) -> Self {
        if let Some(s) = secs {
            self.tool_timeout = std::time::Duration::from_secs(s.clamp(1, MAX_TIMEOUT_S));
        }
        self
    }

    /// Give `initialize` `wait` (see `sign_in_wait`); `None` keeps the default.
    pub fn with_sign_in_wait(mut self, wait: Option<std::time::Duration>) -> Self {
        self.sign_in_wait = wait;
        self
    }

    /// Requests still waiting for a stdio reply (tests only).
    #[cfg(test)]
    pub(crate) fn pending_len(&self) -> usize {
        match self.transport() {
            Transport::Stdio(s) => s.pending.lock().unwrap().map.len(),
            Transport::Sse(s) => s.pending.lock().unwrap().map.len(),
            Transport::Http(_) => 0,
        }
    }

    pub(crate) fn deadline(&self, method: &str) -> std::time::Duration {
        let request = std::time::Duration::from_secs(DEFAULT_REQUEST_TIMEOUT_S);
        if method == "tools/call" {
            self.tool_timeout
        } else if let (Some(wait), "initialize") = (self.sign_in_wait, method) {
            wait.max(request)
        } else {
            self.tool_timeout.min(request)
        }
    }

    /// See [`CancelGuard`]. `initialize` is never cancelled (MCP spec).
    fn cancel_request(&self, id: i64, method: &str, reason: &'static str) {
        let msg = json!({"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": id, "reason": reason}});
        let send = method != "initialize";
        let Ok(rt) = tokio::runtime::Handle::try_current() else { return };
        match self.transport() {
            Transport::Stdio(s) => {
                let closed = {
                    let mut g = s.pending.lock().unwrap();
                    g.map.remove(&id);
                    g.closed
                };
                if send && !closed {
                    let mut line = msg.to_string();
                    line.push('\n');
                    rt.spawn(write_line(s.stdin.clone(), line));
                }
            }
            Transport::Http(h) => {
                if send {
                    rt.spawn(async move {
                        let _ = h.post(&msg, None).await;
                    });
                }
            }
            Transport::Sse(s) => {
                s.pending.lock().unwrap().map.remove(&id);
                if send {
                    rt.spawn(async move {
                        let _ = s.post(&msg).await;
                    });
                }
            }
        }
    }

    pub async fn request(&self, method: &str, params: Option<Value>) -> Result<Value, McpError> {
        let id = self.next_id.fetch_add(1, Ordering::SeqCst);
        // `JSONRPCDispatcher.send_raw_request`: `_meta` is always on the wire,
        // carrying the W3C `traceparent` of the `MCP send …` CLIENT span.
        let mut out_params = match params {
            Some(Value::Object(m)) => m,
            _ => serde_json::Map::new(),
        };
        let mut meta = match out_params.get("_meta") {
            Some(Value::Object(m)) => m.clone(),
            _ => serde_json::Map::new(),
        };
        let target = out_params.get("name").and_then(|v| v.as_str()).map(|s| format!(" {s}")).unwrap_or_default();
        let span = SpanGuard(Some(Span::start(
            format!("MCP send {method}{target}"),
            SpanKind::Client,
            vec![("mcp.method.name", json!(method)), ("jsonrpc.request.id", json!(id.to_string()))],
        )));
        let sp = span.0.as_ref().expect("span");
        meta.insert("traceparent".into(), json!(sp.ctx().traceparent()));
        out_params.insert("_meta".into(), Value::Object(meta));
        let deadline = self.deadline(method);
        let mut guard = CancelGuard { client: self, id, method, reason: "The request was cancelled by the client.", armed: true };
        let res = match tokio::time::timeout(deadline, otel::scope(Some(sp.ctx()), self.request_inner(id, method, Value::Object(out_params)))).await {
            Ok(r) => {
                guard.armed = false;
                r
            }
            Err(_) => {
                guard.reason = "The request timed out.";
                Err(McpError::Rpc(format!("MCP request '{method}' timed out after {} s", deadline.as_secs())))
            }
        };
        drop(guard);
        span.finish();
        res
    }

    async fn request_inner(&self, id: i64, method: &str, params: Value) -> Result<Value, McpError> {
        let msg = json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params});
        match self.transport() {
            Transport::Stdio(s) => {
                let (tx, rx) = oneshot::channel();
                {
                    let mut g = s.pending.lock().unwrap();
                    if g.closed {
                        return Err(McpError::Rpc("Connection closed".into()));
                    }
                    g.map.insert(id, tx);
                }
                if let Err(e) = s.write(&msg).await {
                    s.pending.lock().unwrap().map.remove(&id);
                    return Err(e);
                }
                rx.await.unwrap_or_else(|_| Err(McpError::Rpc("Connection closed".into())))
            }
            Transport::Http(h) => h.post(&msg, Some(id)).await.map(|v| v.unwrap_or(json!({}))),
            Transport::Sse(s) => s.request(id, &msg).await,
        }
    }

    pub async fn notify(&self, method: &str) -> Result<(), McpError> {
        let msg = json!({"jsonrpc": "2.0", "method": method});
        match self.transport() {
            Transport::Stdio(s) => s.write(&msg).await,
            Transport::Sse(s) => s.post(&msg).await,
            Transport::Http(h) => {
                let res = h.post(&msg, None).await.map(|_| ());
                // The handshake ends with this notification; a connection that
                // was closed meanwhile has no stream to open.
                if method == "notifications/initialized" && res.is_ok() && h.conn.initialized() {
                    h.open_get_stream().await;
                }
                res
            }
        }
    }

    /// The Streamable HTTP session this client is in, with the protocol
    /// version it runs under: what another client needs to go on with it.
    pub fn http_session(&self) -> Option<(String, String)> {
        let Transport::Http(h) = self.transport() else { return None };
        h.conn.resumable()
    }

    /// Go on with a session an earlier client opened, in place of
    /// `initialize`. Whether the server still knows the session shows with
    /// the next request. `false` for a transport that has no sessions.
    pub async fn resume_http_session(&self, session_id: &str, protocol: &str) -> bool {
        let Transport::Http(h) = self.transport() else { return false };
        if !h.conn.resume(session_id, protocol) {
            return false;
        }
        h.open_get_stream().await;
        true
    }

    /// Leave the session without telling the server, so a following
    /// `initialize` opens a new one.
    pub async fn leave_http_session(&self) {
        if let Transport::Http(h) = self.transport() {
            h.conn.leave();
            h.stop_replies(false).await;
        }
    }

    pub async fn initialize(&self) -> Result<Value, McpError> {
        if let Transport::Http(h) = self.transport() {
            if !h.conn.begin() {
                return Err(McpError::Session("RuntimeError", "The connection is already initialized or closed".into()));
            }
        }
        let params = json!({"protocolVersion": PROTOCOL_VERSION, "capabilities": {}, "clientInfo": {"name": "mcp", "version": "0.1.0"}});
        let res = match self.request("initialize", Some(params.clone())).await {
            Ok(res) => res,
            Err(e) => self.initialize_legacy(params, e).await?,
        };
        let negotiated = res.get("protocolVersion").and_then(|v| v.as_str()).unwrap_or("");
        if !HANDSHAKE_PROTOCOL_VERSIONS.contains(&negotiated) {
            return Err(McpError::Session("RuntimeError", format!("Unsupported protocol version from the server: {negotiated}")));
        }
        // Before the notification: it goes out under the negotiated version.
        if let Transport::Http(h) = self.transport() {
            h.conn.negotiated(negotiated.to_string());
        }
        self.notify("notifications/initialized").await?;
        Ok(res)
    }

    /// MCP backwards compatibility: a server that refuses a Streamable HTTP
    /// `initialize` with 400, 404 or 405 may speak HTTP+SSE instead. Tries
    /// that, unless the server's kind forbids it; `refused` is the error kept
    /// when there is no fallback.
    async fn initialize_legacy(&self, params: Value, refused: McpError) -> Result<Value, McpError> {
        let Transport::Http(h) = self.transport() else { return Err(refused) };
        let Some(status) = h.conn.fall_back() else { return Err(refused) };
        tracing::info!("mcp_http_legacy_fallback url={} status={}", crate::config::url_for_log(h.url.as_ref()), status);
        let sse = match Sse::new(&h.url, &h.headers, h.auth.clone()) {
            Ok(sse) => Arc::new(sse),
            Err(e) => {
                h.conn.legacy_failed();
                return Err(e);
            }
        };
        *self.transport.lock().unwrap() = Transport::Sse(sse.clone());
        match self.request("initialize", Some(params)).await {
            Ok(res) => Ok(res),
            Err(e) => {
                sse.close();
                *self.transport.lock().unwrap() = Transport::Http(h.clone());
                h.conn.legacy_failed();
                Err(rpc_err(format!("{refused}; HTTP+SSE did not work either: {e}")))
            }
        }
    }

    /// First page of `tools/list` (v2 never follows `nextCursor`).
    pub async fn list_tools(&self) -> Result<Vec<Value>, McpError> {
        let r = self.request("tools/list", None).await?;
        Ok(r.get("tools").and_then(|t| t.as_array()).cloned().unwrap_or_default())
    }

    pub async fn call_tool(&self, name: &str, arguments: Value) -> Result<Value, McpError> {
        self.request("tools/call", Some(json!({"name": name, "arguments": arguments}))).await
    }

    pub async fn read_resource(&self, uri: &str) -> Result<Value, McpError> {
        self.request("resources/read", Some(json!({"uri": uri}))).await
    }

    pub async fn list_resources(&self) -> Result<Value, McpError> {
        self.request("resources/list", None).await
    }

    pub async fn close(&self) {
        match self.transport() {
            Transport::Stdio(s) => s.close().await,
            Transport::Http(h) => h.close(true).await,
            Transport::Sse(s) => s.close(),
        }
    }

    /// Tear down after a transport failure. v2's task group is cancelled by
    /// the failing POST, so the session DELETE never goes out.
    pub async fn abort(&self) {
        match self.transport() {
            Transport::Stdio(s) => s.close().await,
            Transport::Http(h) => h.close(false).await,
            Transport::Sse(s) => s.close(),
        }
    }
}

mod connection;
mod stdio;
#[cfg(test)]
mod tests;
