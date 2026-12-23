//! The local background server (`agentd server start`) as the commands see
//! it: where it listens, the access key it wants, and a small JSON and SSE
//! client for its API.
//!
//! A server counts as this install's only when this install's pid file
//! vouches for a live process (`server_process::probe`): another install (a test's
//! throw-away roots, a second data folder) never reaches someone else's
//! server on the default port. The desktop app's built-in server listens on
//! a private port with a private token, so it is not found here.

use crate::net::{display_host, resolve_addr, server_settings};
use crate::ui::hinted;
use anyhow::{anyhow, Result};
use futures::StreamExt;
use serde_json::Value;
use std::time::Duration;

/// Where this install's server listens, with the access key it enforces.
#[derive(Debug, Clone)]
pub struct Target {
    pub host: String,
    pub port: u16,
    pub key: String,
}

impl Target {
    /// The address from `server.yaml` (else the defaults) and the configured
    /// access key. Says nothing about whether a server listens there.
    pub fn find() -> Result<Target> {
        let cfg = server_settings()?;
        let (host, port) = resolve_addr(None, None, &cfg);
        Ok(Target { host: display_host(&host), port, key: appv3_core::auth::configured_access_token() })
    }

    pub fn address(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }

    fn base(&self) -> String {
        let host = if self.host.contains(':') && !self.host.starts_with('[') { format!("[{}]", self.host) } else { self.host.clone() };
        format!("http://{host}:{}", self.port)
    }
}

/// How long a plain request may take.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// How long the "is it up" probe waits.
const PROBE_TIMEOUT: Duration = Duration::from_millis(1500);

/// A JSON client for this install's server.
#[derive(Clone)]
pub struct Client {
    target: Target,
    http: reqwest::Client,
}

/// The hint every "not running" error carries.
pub const START_HINT: &str = "start it with `agentd server start`";

/// Runs `f` on a small runtime (the commands are synchronous).
pub fn block_on<F: std::future::Future>(f: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread().enable_all().build().expect("start the async runtime").block_on(f)
}

/// A path segment, percent-encoded.
pub fn seg(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

impl Client {
    pub fn new(target: Target) -> Result<Client> {
        // No proxy: a loopback request must never go through `HTTP_PROXY`.
        let http = reqwest::Client::builder().no_proxy().connect_timeout(PROBE_TIMEOUT).build()?;
        Ok(Client { target, http })
    }

    /// This install's server when it runs and answers, else `None`.
    pub async fn running() -> Option<Client> {
        crate::server_process::probe().live()?;
        let client = Client::new(Target::find().ok()?).ok()?;
        client.http.get(client.url("/api/health/live")).timeout(PROBE_TIMEOUT).send().await.ok().filter(|r| r.status().is_success())?;
        Some(client)
    }

    /// This install's server, or an error that says how to start it. An
    /// agent is told what to use instead (`for_agent`): it usually runs in the
    /// desktop app, where a second server would be the wrong one.
    pub async fn require(for_agent: &str) -> Result<Client> {
        Client::running().await.ok_or_else(|| {
            if appv3_core::auth::is_agent_process() {
                return hinted("this command needs a background server, and none is running", for_agent);
            }
            hinted("the OpenAgentd server is not running", START_HINT)
        })
    }

    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.target.base())
    }

    fn request(&self, method: reqwest::Method, path: &str) -> reqwest::RequestBuilder {
        let req = self.http.request(method, self.url(path));
        if self.target.key.is_empty() {
            req
        } else {
            req.bearer_auth(&self.target.key)
        }
    }

    pub async fn get(&self, path: &str) -> Result<Value> {
        self.send(reqwest::Method::GET, path, None).await
    }

    pub async fn post(&self, path: &str, body: Option<Value>) -> Result<Value> {
        self.send(reqwest::Method::POST, path, body).await
    }

    pub async fn delete(&self, path: &str) -> Result<Value> {
        self.send(reqwest::Method::DELETE, path, None).await
    }

    /// A JSON request; `Value::Null` for an empty answer.
    pub async fn send(&self, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value> {
        let mut req = self.request(method, path).timeout(REQUEST_TIMEOUT);
        if let Some(body) = body {
            req = req.json(&body);
        }
        self.answer(path, req.send().await).await
    }

    /// A `multipart/form-data` POST (what `/api/agent/chat` takes).
    pub async fn post_form(&self, path: &str, form: reqwest::multipart::Form) -> Result<Value> {
        let req = self.request(reqwest::Method::POST, path).timeout(REQUEST_TIMEOUT).multipart(form);
        self.answer(path, req.send().await).await
    }

    async fn answer(&self, path: &str, sent: reqwest::Result<reqwest::Response>) -> Result<Value> {
        let res = sent.map_err(|e| self.unreachable(e))?;
        let status = res.status().as_u16();
        let bytes = res.bytes().await.map_err(|e| self.unreachable(e))?;
        let body: Value =
            if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned())) };
        if (200..300).contains(&status) {
            return Ok(body);
        }
        Err(status_error(status, path, &body, !self.target.key.is_empty()))
    }

    fn unreachable(&self, e: reqwest::Error) -> anyhow::Error {
        hinted(format!("could not reach the server at {}: {e}", self.target.address()), START_HINT)
    }

    /// The server-sent events of `path`, as `(event, data)` pairs, until the
    /// server ends the stream.
    pub async fn events(&self, path: &str) -> Result<impl futures::Stream<Item = Result<(String, String)>> + Unpin> {
        let res = self.request(reqwest::Method::GET, path).header("Accept", "text/event-stream").send().await.map_err(|e| self.unreachable(e))?;
        let status = res.status().as_u16();
        if !(200..300).contains(&status) {
            let body = res.json::<Value>().await.unwrap_or(Value::Null);
            return Err(status_error(status, path, &body, !self.target.key.is_empty()));
        }
        let mut bytes = res.bytes_stream();
        let mut parser = SseParser::default();
        let stream = async_stream::stream! {
            while let Some(chunk) = bytes.next().await {
                match chunk {
                    Ok(chunk) => for ev in parser.push(&chunk) { yield Ok(ev) },
                    Err(e) => { yield Err(anyhow!("the server's event stream broke off: {e}")); return; }
                }
            }
        };
        Ok(Box::pin(stream))
    }
}

/// The error for a non-2xx answer, with what to do about it.
pub fn status_error(status: u16, path: &str, body: &Value, key_sent: bool) -> anyhow::Error {
    match status {
        401 if key_sent => hinted("the server refused this install's access key", "check `access_key` in server.yaml, or restart the server with `agentd server restart`"),
        401 => hinted("the server wants an access key", "set the access key with `agentd server start --key`"),
        // A route the server lacks answers 404 with an empty body; a missing
        // item answers 404 with a `detail`.
        404 if detail(body).is_none() => hinted(format!("the server does not know {path}"), "it is older than this agentd: restart it with `agentd server restart`"),
        _ => anyhow!("{}", detail(body).unwrap_or_else(|| format!("the server answered {status}"))),
    }
}

/// The readable part of an error body (`{"detail": "..."}`, or FastAPI's
/// validation list).
pub fn detail(body: &Value) -> Option<String> {
    match body.get("detail")? {
        Value::String(s) => Some(s.clone()),
        Value::Array(items) => Some(items.iter().filter_map(|i| i.get("msg").and_then(Value::as_str)).collect::<Vec<_>>().join("; ")).filter(|s| !s.is_empty()),
        other => Some(other.to_string()),
    }
    .or_else(|| body.as_str().map(str::to_string).filter(|s| !s.is_empty()))
}

/// Splits a byte stream into server-sent events: blocks end at a blank line,
/// `event:` names one (default `message`), `data:` lines join with `\n`.
#[derive(Default)]
pub struct SseParser {
    pending: Vec<u8>,
}

impl SseParser {
    pub fn push(&mut self, chunk: &[u8]) -> Vec<(String, String)> {
        self.pending.extend_from_slice(chunk);
        let mut out = vec![];
        loop {
            let text = &self.pending;
            let end = text.windows(2).position(|w| w == b"\n\n").map(|i| (i, 2)).or_else(|| text.windows(4).position(|w| w == b"\r\n\r\n").map(|i| (i, 4)));
            let Some((at, len)) = end else { break };
            let block = String::from_utf8_lossy(&self.pending[..at]).into_owned();
            self.pending.drain(..at + len);
            let (mut event, mut data) = (String::new(), Vec::new());
            for line in block.lines() {
                let line = line.trim_end_matches('\r');
                let (field, value) = line.split_once(':').unwrap_or((line, ""));
                let value = value.strip_prefix(' ').unwrap_or(value);
                match field {
                    "event" => event = value.to_string(),
                    "data" => data.push(value.to_string()),
                    _ => {}
                }
            }
            if event.is_empty() && data.is_empty() {
                continue;
            }
            out.push((if event.is_empty() { "message".into() } else { event }, data.join("\n")));
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn events_split_at_blank_lines_even_across_chunks() {
        let mut p = SseParser::default();
        assert!(p.push(b"event: message\ndata: {\"te").is_empty());
        let got = p.push(b"xt\":\"hi\"}\n\n: keep-alive\n\nevent: done\ndata: {}\n\n");
        assert_eq!(got, vec![("message".into(), r#"{"text":"hi"}"#.into()), ("done".into(), "{}".into())]);
    }

    #[test]
    fn crlf_blocks_and_multi_line_data_are_read() {
        let mut p = SseParser::default();
        assert_eq!(p.push(b"event: x\r\ndata: a\r\ndata: b\r\n\r\n"), vec![("x".into(), "a\nb".into())]);
    }

    #[test]
    fn error_bodies_read_as_their_detail() {
        assert_eq!(detail(&json!({"detail": "session not found"})).as_deref(), Some("session not found"));
        assert_eq!(detail(&json!({"detail": [{"msg": "Field required"}]})).as_deref(), Some("Field required"));
        let e = status_error(404, "/api/scheduler/tasks", &Value::Null, false);
        assert!(format!("{e}").contains("does not know /api/scheduler/tasks"));
        let e = status_error(404, "/api/scheduler/tasks/x", &json!({"detail": "Task not found"}), false);
        assert_eq!(format!("{e}"), "Task not found");
        let e = status_error(401, "/", &Value::Null, true);
        assert!(format!("{e}").contains("refused"));
    }
}
