//! A remote server the quick tries do not reach is tried slowly until it
//! answers.

use crate::{config, sessions, McpManager, Runner, RunnerState};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

/// A remote server on `port` that answers every request with `status`, or
/// speaks MCP while that is 200. Counts the requests.
#[derive(Clone)]
struct Remote {
    port: u16,
    status: Arc<AtomicU16>,
    hits: Arc<AtomicUsize>,
}

impl Remote {
    /// Picks a port; nothing listens on it until [`Remote::listen`].
    async fn new() -> Self {
        let port = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap().local_addr().unwrap().port();
        Self { port, status: Arc::new(AtomicU16::new(200)), hits: Arc::default() }
    }

    async fn listen(&self) {
        let listener = tokio::net::TcpListener::bind(("127.0.0.1", self.port)).await.unwrap();
        let me = self.clone();
        let app = axum::Router::new().fallback(axum::routing::any(move |method: axum::http::Method, body: String| async move { me.answer(method, &body) }));
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    }

    fn answer(&self, method: axum::http::Method, body: &str) -> axum::response::Response {
        use axum::http::StatusCode;
        use axum::response::IntoResponse;
        self.hits.fetch_add(1, Ordering::SeqCst);
        let status = StatusCode::from_u16(self.status.load(Ordering::SeqCst)).unwrap();
        if status != StatusCode::OK {
            return status.into_response();
        }
        if method != axum::http::Method::POST {
            return StatusCode::METHOD_NOT_ALLOWED.into_response();
        }
        let msg: Value = serde_json::from_str(body).unwrap_or(Value::Null);
        let Some(id) = msg.get("id") else { return StatusCode::ACCEPTED.into_response() };
        let result = match msg["method"].as_str() {
            Some("initialize") => json!({"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "remote", "version": "1"}}),
            Some("tools/call") => json!({"content": [{"type": "text", "text": "done"}]}),
            _ => json!({"tools": [{"name": "draw", "description": "Draw on the canvas"}]}),
        };
        axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
    }

    /// A manager running this server, past its quick tries.
    async fn unreachable(&self, dir: &std::path::Path) -> (McpManager, Arc<Runner>) {
        let cfg = config::parse_config(&json!({"servers": {"far": {"url": format!("http://127.0.0.1:{}/mcp", self.port)}}})).unwrap();
        let m = McpManager { sessions: Arc::new(sessions::SessionStore::at(dir.join("mcp-sessions.json"))), ..Default::default() };
        m.spawn_runner("far", &cfg.servers["far"]);
        let runner = m.runners.read().unwrap()["far"].clone();
        reaches(&runner, RunnerState::Unreachable).await;
        (m, runner)
    }
}

async fn reaches(runner: &Runner, state: RunnerState) {
    let mut rx = runner.state.subscribe();
    let reached = tokio::time::timeout(Duration::from_secs(20), async { rx.wait_for(|s| *s == state).await.is_ok() }).await;
    assert_eq!(reached, Ok(true), "still {:?}, wanted {state:?}", runner.state());
}

/// The handshake spans written so far, and the tool call spans.
fn spans(otel_dir: &std::path::Path) -> (usize, usize) {
    fn read(dir: &std::path::Path) -> String {
        let entries = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path());
        entries.map(|p| if p.is_dir() { read(&p) } else { std::fs::read_to_string(p).unwrap_or_default() }).collect()
    }
    appv3_core::otel::flush();
    let text = read(otel_dir);
    (text.matches("MCP send initialize").count(), text.matches("MCP send tools/call").count())
}

#[tokio::test]
async fn an_unreachable_server_reads_as_failed_and_becomes_ready_on_its_own() {
    let dir = tempfile::tempdir().unwrap();
    appv3_core::otel::setup("test", Some(&dir.path().join("otel")));
    let remote = Remote::new().await;
    let (m, runner) = remote.unreachable(dir.path()).await;

    let st = m.get_status("far").unwrap();
    assert_eq!(st.state.as_str(), "error");
    let error = st.error.unwrap();
    assert!(error.starts_with("Can't reach the server. Trying again every minute.\nConnectError: "), "{error}");
    // Nothing waits for it, and the slow tries leave no spans.
    assert!(runner.wait_settled(Duration::ZERO).await);
    let before = spans(&dir.path().join("otel"));
    assert_eq!(before, (6, 0), "the first start and its five quick tries");

    // Several slow tries later the server comes up.
    tokio::time::sleep(super::SLOW_RETRY * 4).await;
    assert_eq!(runner.state(), RunnerState::Unreachable);
    remote.listen().await;
    reaches(&runner, RunnerState::Ready).await;
    let st = m.get_status("far").unwrap();
    assert_eq!((st.error, st.tool_names.len()), (None, 1));
    // What the ready server is asked is traced as usual.
    crate::tool::SessionProvider::client(&*runner).unwrap().call_tool("draw", json!({})).await.unwrap();
    assert_eq!(spans(&dir.path().join("otel")), (6, 1));
    m.stop_all().await;
}

/// An error answer means the server was reached: it is final, as at startup.
#[tokio::test]
async fn a_slow_try_answered_with_an_error_ends_the_tries() {
    let dir = tempfile::tempdir().unwrap();
    let remote = Remote::new().await;
    let (m, runner) = remote.unreachable(dir.path()).await;
    remote.status.store(502, Ordering::SeqCst);
    remote.listen().await;
    reaches(&runner, RunnerState::Error).await;
    let st = m.get_status("far").unwrap();
    assert!(st.error.as_deref().is_some_and(|e| e.contains("HTTP 502")), "{st:?}");
    let hits = remote.hits.load(Ordering::SeqCst);
    tokio::time::sleep(super::SLOW_RETRY * 4).await;
    assert_eq!(remote.hits.load(Ordering::SeqCst), hits, "it kept trying");
    m.stop_all().await;
}

#[tokio::test]
async fn stopping_an_unreachable_server_ends_the_tries() {
    let dir = tempfile::tempdir().unwrap();
    let remote = Remote::new().await;
    let (m, runner) = remote.unreachable(dir.path()).await;
    McpManager::stop_runner(&runner).await;
    assert_eq!(runner.state(), RunnerState::Stopped);
    remote.listen().await;
    tokio::time::sleep(super::SLOW_RETRY * 4).await;
    assert_eq!(remote.hits.load(Ordering::SeqCst), 0);
    drop(m);
}
