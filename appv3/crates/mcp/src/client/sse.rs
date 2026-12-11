//! The legacy HTTP+SSE transport: a GET opens an SSE stream whose `endpoint`
//! event names the URL to POST messages to, and the replies come back on the
//! stream. Used for `sse` servers, and for `http` ones that refuse Streamable
//! HTTP.

use super::*;

/// How long the stream may take to name its endpoint.
const SSE_ENDPOINT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

pub(super) struct Sse {
    url: url::Url,
    client_get: reqwest::Client,
    client_post: reqwest::Client,
    auth: Option<Arc<crate::oauth::OAuthProvider>>,
    /// Where to POST, once the stream has said; the lock serializes opening it.
    endpoint: tokio::sync::Mutex<Option<url::Url>>,
    pub(super) pending: Pending,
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
    pending.lock().unwrap().close();
}

impl Sse {
    pub(super) fn new(url: &str, headers: &[(String, String)], auth: Option<Arc<crate::oauth::OAuthProvider>>) -> Result<Self, McpError> {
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
    pub(super) async fn endpoint(self: &Arc<Self>) -> Result<url::Url, McpError> {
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
    pub(super) fn dispatch(me: &std::sync::Weak<Sse>, pending: &Pending, ev: SseEvent) {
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

    pub(super) async fn post(self: &Arc<Self>, msg: &Value) -> Result<(), McpError> {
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

    pub(super) async fn request(self: &Arc<Self>, id: i64, msg: &Value) -> Result<Value, McpError> {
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

    pub(super) fn close(&self) {
        if let Some(h) = self.reader.lock().unwrap().take() {
            h.abort();
        }
        for h in std::mem::take(&mut *self.replies.lock().unwrap()) {
            h.abort();
        }
        close_pending(&self.pending);
    }
}
