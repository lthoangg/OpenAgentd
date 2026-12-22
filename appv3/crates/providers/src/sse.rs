//! UTF-8-safe SSE line reader.
//!
//! Bytes are buffered until a full `\n`-terminated line is available, so a
//! multi-byte character split across network chunks is never corrupted.

use crate::types::{ProviderError, ProviderResult};
use futures::{Stream, StreamExt};
use serde_json::Value;
use std::time::Duration;

/// httpx's default provider timeout: every phase (connect, each read) is
/// bounded separately, so a long stream never hits it while bytes flow.
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(120);

/// A line longer than this is not a provider event: the stream is dropped
/// rather than buffered without end. Image providers send a whole picture in
/// one line, so the limit is generous.
pub const MAX_LINE_BYTES: usize = 64 * 1024 * 1024;

/// The error body is read only this far, and for this long.
const MAX_ERROR_BODY_BYTES: usize = 256 * 1024;
const ERROR_BODY_TIMEOUT: Duration = Duration::from_secs(30);

/// How long, and how far, a body is read after its sentinel. Only a
/// connection whose body was read to the end goes back to the client's pool,
/// and the end often arrives a packet later. It follows within milliseconds;
/// a server that has not sent it by then costs one new connection, no more.
const DRAIN_TIMEOUT: Duration = Duration::from_millis(250);
const MAX_DRAIN_BYTES: usize = 64 * 1024;

/// The payload of a `data:` line. The field name is followed by one optional
/// space (the SSE spec), and some providers send none.
pub fn data(line: &str) -> Option<&str> {
    let rest = line.strip_prefix("data:")?;
    Some(rest.strip_prefix(' ').unwrap_or(rest))
}

/// Yield raw text lines (without the trailing `\r\n`/`\n`) from a byte stream.
pub fn lines(resp: reqwest::Response) -> impl Stream<Item = ProviderResult<String>> + Send {
    lines_idle(resp, Some(DEFAULT_TIMEOUT))
}

/// Splits bytes into `\n`-terminated lines with a trailing `\r` stripped.
/// Remembers how far it has scanned, so a long line that arrives over many
/// chunks is searched once rather than from its start on every chunk.
#[derive(Default)]
pub struct LineBuf {
    buf: Vec<u8>,
    scanned: usize,
}

impl LineBuf {
    /// Append `chunk` and move every completed line into `out`.
    pub fn push(&mut self, chunk: &[u8], out: &mut Vec<String>) {
        self.buf.extend_from_slice(chunk);
        let mut start = 0;
        while let Some(rel) = self.buf[self.scanned..].iter().position(|b| *b == b'\n') {
            let end = self.scanned + rel;
            out.push(line_text(&self.buf[start..end]));
            start = end + 1;
            self.scanned = start;
        }
        if start > 0 {
            self.buf.drain(..start);
        }
        self.scanned = self.buf.len();
    }

    /// Bytes held for a line that has not ended yet.
    pub fn pending(&self) -> usize {
        self.buf.len()
    }

    /// The unterminated tail left when the stream ends, if any.
    pub fn finish(&mut self) -> Option<String> {
        let rest = std::mem::take(&mut self.buf);
        self.scanned = 0;
        (!rest.is_empty()).then(|| line_text(&rest))
    }
}

fn line_text(line: &[u8]) -> String {
    String::from_utf8_lossy(line.strip_suffix(b"\r").unwrap_or(line)).into_owned()
}

/// [`lines`] with an httpx-style read timeout between chunks (`None` = none).
pub fn lines_idle(resp: reqwest::Response, idle: Option<Duration>) -> impl Stream<Item = ProviderResult<String>> + Send {
    split_lines(resp.bytes_stream(), idle)
}

fn split_lines<B: AsRef<[u8]> + Send>(
    mut bytes: impl Stream<Item = reqwest::Result<B>> + Send + Unpin,
    idle: Option<Duration>,
) -> impl Stream<Item = ProviderResult<String>> + Send {
    async_stream::stream! {
        let mut buf = LineBuf::default();
        let mut ready: Vec<String> = Vec::new();
        loop {
            let next = match idle {
                Some(d) => match tokio::time::timeout(d, bytes.next()).await {
                    Ok(n) => n,
                    Err(_) => { yield Err(ProviderError::Network("ReadTimeout: The read operation timed out".into())); return; }
                },
                None => bytes.next().await,
            };
            match next {
                Some(Ok(chunk)) => {
                    buf.push(chunk.as_ref(), &mut ready);
                    for line in ready.drain(..) {
                        yield Ok(line);
                    }
                    if buf.pending() > MAX_LINE_BYTES {
                        yield Err(ProviderError::Network("the provider sent a line larger than the limit".into()));
                        return;
                    }
                }
                Some(Err(e)) => { yield Err(ProviderError::from_body_read(e)); return; }
                None => {
                    if let Some(line) = buf.finish() {
                        yield Ok(line);
                    }
                    return;
                }
            }
        }
    }
}

/// Parsed JSON for each `data: ` line; stops at sentinel.
pub fn data_json(resp: reqwest::Response, sentinel: Option<&'static str>, require_sentinel: bool) -> impl Stream<Item = ProviderResult<Value>> + Send {
    data_json_idle(resp, sentinel, require_sentinel, Some(DEFAULT_TIMEOUT))
}

pub fn data_json_idle(resp: reqwest::Response, sentinel: Option<&'static str>, require_sentinel: bool, idle: Option<Duration>) -> impl Stream<Item = ProviderResult<Value>> + Send {
    let mut bytes = resp.bytes_stream();
    async_stream::stream! {
        let mut got_sentinel = false;
        {
            let inner = split_lines(&mut bytes, idle);
            futures::pin_mut!(inner);
            while let Some(line) = inner.next().await {
                let line = match line { Ok(l) => l, Err(e) => { yield Err(e); return; } };
                let line = line.trim();
                let Some(data) = data(line) else { continue };
                if let Some(s) = sentinel {
                    if data == s { got_sentinel = true; break; }
                }
                match serde_json::from_str::<Value>(data) {
                    Ok(v) => yield Ok(v),
                    Err(_) => { tracing::debug!("sse_invalid_json data={}", data.chars().take(200).collect::<String>()); continue; }
                }
            }
        }
        if got_sentinel {
            // On its own task: the turn goes on when this stream ends.
            tokio::spawn(drain(bytes));
        } else if require_sentinel {
            yield Err(ProviderError::Network(format!("SSE stream ended before terminal {:?} frame", sentinel.unwrap_or(""))));
        }
    }
}

/// Read and discard the rest of a body, within [`DRAIN_TIMEOUT`] and
/// [`MAX_DRAIN_BYTES`]. Silent on failure: the reply is already complete.
async fn drain<B: AsRef<[u8]>>(mut bytes: impl Stream<Item = reqwest::Result<B>> + Unpin) {
    let read = async {
        let mut seen = 0;
        while let Some(Ok(chunk)) = bytes.next().await {
            seen += chunk.as_ref().len();
            if seen > MAX_DRAIN_BYTES {
                break;
            }
        }
    };
    let _ = tokio::time::timeout(DRAIN_TIMEOUT, read).await;
}

/// Send a request and turn a >=400 status into `ProviderError::Http`.
pub async fn send_checked(req: reqwest::RequestBuilder, label: &str) -> ProviderResult<reqwest::Response> {
    check_status(req.send().await.map_err(ProviderError::from_reqwest)?, label).await
}

/// Send a streaming request: the timeout bounds only the wait for the
/// response head (the body is guarded per read by [`lines_idle`]).
pub async fn send_stream(req: reqwest::RequestBuilder, timeout: Option<Duration>, label: &str) -> ProviderResult<reqwest::Response> {
    check_status(send_head(req, timeout).await?, label).await
}

/// Send a request and wait (bounded by `timeout`) for the response head only;
/// no status check.
pub async fn send_head(req: reqwest::RequestBuilder, timeout: Option<Duration>) -> ProviderResult<reqwest::Response> {
    Ok(match timeout {
        Some(t) => match tokio::time::timeout(t, req.send()).await {
            Ok(r) => r.map_err(ProviderError::from_reqwest)?,
            Err(_) => return Err(ProviderError::Network("ReadTimeout: The read operation timed out".into())),
        },
        None => req.send().await.map_err(ProviderError::from_reqwest)?,
    })
}

pub async fn check_status(resp: reqwest::Response, label: &str) -> ProviderResult<reqwest::Response> {
    let status = resp.status().as_u16();
    if status >= 400 {
        let url = resp.url().to_string();
        let headers: Vec<(String, String)> = resp.headers().iter().map(|(k, v)| (k.as_str().to_string(), v.to_str().unwrap_or("").to_string())).collect();
        let body = read_error_body(resp).await;
        tracing::warn!("{label}_error status={} body={}", status, &body.chars().take(500).collect::<String>());
        return Err(ProviderError::http(status, &url, body, headers));
    }
    Ok(resp)
}

/// The start of an error response's body: bounded in size and time, so a
/// provider that never stops sending cannot hold the request.
async fn read_error_body(resp: reqwest::Response) -> String {
    let mut body = Vec::new();
    let mut stream = resp.bytes_stream();
    let read = async {
        while let Some(Ok(chunk)) = stream.next().await {
            body.extend_from_slice(&chunk);
            if body.len() >= MAX_ERROR_BODY_BYTES {
                body.truncate(MAX_ERROR_BODY_BYTES);
                break;
            }
        }
    };
    let _ = tokio::time::timeout(ERROR_BODY_TIMEOUT, read).await;
    String::from_utf8_lossy(&body).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn response(body: Vec<u8>, status: u16) -> reqwest::Response {
        reqwest::Response::from(http::Response::builder().status(status).body(body).unwrap())
    }

    #[test]
    fn a_data_line_has_one_optional_space_after_the_colon() {
        assert_eq!(data("data: {\"a\":1}"), Some("{\"a\":1}"));
        assert_eq!(data("data:{\"a\":1}"), Some("{\"a\":1}"));
        assert_eq!(data("data:  two"), Some(" two"));
        assert_eq!(data("event: message"), None);
        assert_eq!(data(": keep-alive"), None);
    }

    #[tokio::test]
    async fn data_lines_without_a_space_are_read_and_bad_json_in_any_script_is_skipped() {
        // Byte 200 of three-byte characters is inside one.
        let junk = format!("data: {}", "日".repeat(100));
        // The skipped line is logged at debug level, which cuts it by bytes.
        let _debug = tracing::subscriber::set_default(tracing_subscriber::fmt().with_max_level(tracing::Level::DEBUG).with_writer(std::io::sink).finish());
        let body = format!("{junk}\ndata:{{\"n\":1}}\ndata: {{\"n\":2}}\n");
        let got: Vec<Value> = data_json(response(body.into_bytes(), 200), None, false).map(|v| v.unwrap()).collect().await;
        assert_eq!(got, vec![serde_json::json!({"n": 1}), serde_json::json!({"n": 2})]);
    }

    #[tokio::test]
    async fn an_error_body_is_read_only_as_far_as_the_limit() {
        let err = check_status(response(vec![b'x'; MAX_ERROR_BODY_BYTES * 4], 500), "test").await.unwrap_err();
        let ProviderError::Http { body, .. } = err else { panic!("not an http error: {err:?}") };
        assert_eq!(body.len(), MAX_ERROR_BODY_BYTES);
    }

    fn feed(chunks: &[&[u8]]) -> (Vec<String>, Option<String>) {
        let mut lb = LineBuf::default();
        let mut out = Vec::new();
        for c in chunks {
            lb.push(c, &mut out);
        }
        (out, lb.finish())
    }

    #[test]
    fn line_buf_reassembles_a_long_line_from_many_chunks() {
        let line = format!("data: {}", "x".repeat(10_000));
        let bytes = format!("{line}\r\nnext\n");
        let chunks: Vec<&[u8]> = bytes.as_bytes().chunks(7).collect();
        assert_eq!(feed(&chunks), (vec![line, "next".to_string()], None));
    }

    #[test]
    fn line_buf_splits_one_chunk_into_lines_and_keeps_blank_ones() {
        assert_eq!(feed(&[b"event: a\ndata: 1\n\ndata: 2\r\n\r\n"]), (vec!["event: a".into(), "data: 1".into(), "".into(), "data: 2".into(), "".into()], None));
    }

    #[test]
    fn line_buf_returns_an_unterminated_tail_at_the_end() {
        assert_eq!(feed(&[b"data: 1\nda", b"ta: 2\r"]), (vec!["data: 1".to_string()], Some("data: 2".to_string())));
        assert_eq!(feed(&[b"data: 1\n"]), (vec!["data: 1".to_string()], None));
    }

    #[test]
    fn line_buf_keeps_a_multibyte_char_split_across_chunks() {
        assert_eq!(feed(&[b"data: \xC3", b"\xA9\n"]), (vec!["data: é".to_string()], None));
    }

    #[tokio::test]
    async fn utf8_split_across_chunks_is_preserved() {
        // Simulate via a local server: split "é" (0xC3 0xA9) across writes.
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut tmp = [0u8; 1024];
            let _ = tokio::io::AsyncReadExt::read(&mut s, &mut tmp).await;
            s.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n").await.unwrap();
            let part1: &[u8] = b"data: {\"t\":\"\xC3";
            let part2: &[u8] = b"\xA9\"}\n\ndata: [DONE]\n\n";
            for p in [part1, part2] {
                s.write_all(format!("{:x}\r\n", p.len()).as_bytes()).await.unwrap();
                s.write_all(p).await.unwrap();
                s.write_all(b"\r\n").await.unwrap();
                s.flush().await.unwrap();
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            }
            s.write_all(b"0\r\n\r\n").await.unwrap();
        });
        let resp = crate::openai::shared_client().get(format!("http://{addr}/")).send().await.unwrap();
        let items: Vec<_> = data_json(resp, Some("[DONE]"), true).collect().await;
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].as_ref().unwrap()["t"], "é");
    }

    #[tokio::test]
    async fn connection_dropped_mid_stream_is_a_retryable_network_error() {
        // reqwest reports every body read failure from `bytes_stream` as a
        // "decode" error; a connection cut mid-reply must still be retried.
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut tmp = [0u8; 1024];
            let _ = tokio::io::AsyncReadExt::read(&mut s, &mut tmp).await;
            s.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n").await.unwrap();
            let part: &[u8] = b"data: {\"t\":1}\n\n";
            s.write_all(format!("{:x}\r\n", part.len()).as_bytes()).await.unwrap();
            s.write_all(part).await.unwrap();
            s.write_all(b"\r\n").await.unwrap();
            // Promise a chunk, then drop the connection before sending it.
            s.write_all(b"40\r\ndata: {\"t\"").await.unwrap();
            s.flush().await.unwrap();
        });
        let resp = crate::openai::shared_client().get(format!("http://{addr}/")).send().await.unwrap();
        let items: Vec<_> = data_json(resp, None, false).collect().await;
        assert_eq!(items[0].as_ref().unwrap()["t"], 1);
        let err = items.last().unwrap().as_ref().unwrap_err();
        assert!(matches!(err, ProviderError::Network(_)), "expected a retryable Network error, got {err:?}");
    }

    /// Reads one request (head and body); false when the client closed.
    async fn read_request(s: &mut tokio::net::TcpStream) -> bool {
        let mut buf = Vec::new();
        loop {
            if tokio::io::AsyncReadExt::read_buf(s, &mut buf).await.unwrap_or(0) == 0 {
                return false;
            }
            let text = String::from_utf8_lossy(&buf);
            let Some(head) = text.find("\r\n\r\n") else { continue };
            let length = text[..head].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap())).unwrap_or(0);
            if buf.len() >= head + 4 + length {
                return true;
            }
        }
    }

    /// A streamed answer up to `[DONE]`, without the end of the chunked body.
    async fn write_answer(s: &mut tokio::net::TcpStream) {
        let body = "data: {\"id\":\"c\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hello\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
        let head = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n";
        tokio::io::AsyncWriteExt::write_all(s, format!("{head}{:x}\r\n{body}\r\n", body.len()).as_bytes()).await.unwrap();
    }

    fn provider(addr: std::net::SocketAddr) -> crate::openai::OpenAiProvider {
        crate::openai::OpenAiProvider::new("test", "m", &format!("http://{addr}/v1"), Default::default(), crate::openai::CompletionsDialect::OpenAi, false).unwrap()
    }

    #[tokio::test]
    async fn streamed_calls_reuse_one_connection_when_the_body_ends_after_the_sentinel() {
        use crate::types::{ChatMessage, LlmProvider};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let provider = provider(listener.local_addr().unwrap());
        let connections = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let accepted = connections.clone();
        let (ended, mut body_ended) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            loop {
                let (mut s, _) = listener.accept().await.unwrap();
                accepted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                let ended = ended.clone();
                tokio::spawn(async move {
                    while read_request(&mut s).await {
                        write_answer(&mut s).await;
                        tokio::time::sleep(Duration::from_millis(30)).await;
                        let _ = tokio::io::AsyncWriteExt::write_all(&mut s, b"0\r\n\r\n").await;
                        let _ = ended.send(());
                    }
                });
            }
        });
        for _ in 0..10 {
            let chunks: Vec<_> = provider.stream(&[ChatMessage::user("hi")], None, &Default::default()).await.unwrap().collect().await;
            assert_eq!(chunks.len(), 1);
            assert_eq!(chunks[0].as_ref().unwrap().choices[0].delta.content.as_deref(), Some("hello"));
            // The next call comes once the end is on the wire, plus a moment
            // for the client to read it: nothing reports a pooled connection.
            body_ended.recv().await.unwrap();
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(connections.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_body_that_never_ends_does_not_hold_the_finished_reply() {
        use crate::types::{ChatMessage, LlmProvider};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let provider = provider(listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            assert!(read_request(&mut s).await);
            write_answer(&mut s).await;
            // Returns once the client gives up on the body and closes.
            assert!(!read_request(&mut s).await);
        });
        let mut stream = provider.stream(&[ChatMessage::user("hi")], None, &Default::default()).await.unwrap();
        let chunk = stream.next().await.unwrap().unwrap();
        assert_eq!(chunk.choices[0].delta.content.as_deref(), Some("hello"));
        // `[DONE]` came with the chunk, so the end is ready without any wait.
        assert!(matches!(futures::FutureExt::now_or_never(stream.next()), Some(None)), "the reply waited for the end of the body");
        // The stream is still held: only the drain's own limit closes it.
        tokio::time::timeout(Duration::from_secs(10), server).await.expect("the drain never gave up").unwrap();
    }

    #[tokio::test]
    async fn a_server_that_keeps_sending_after_the_sentinel_is_read_only_as_far_as_the_limit() {
        let mut sent = 0;
        // Always ready, so the time limit alone would never be checked.
        drain(futures::stream::repeat_with(|| {
            sent += 1024;
            Ok([0u8; 1024])
        }))
        .await;
        assert_eq!(sent, MAX_DRAIN_BYTES + 1024);
    }
}
