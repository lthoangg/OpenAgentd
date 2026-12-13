#![allow(dead_code)] // `common`'s other helpers are unused in this binary.

//! The Anthropic thinking-block binding retry, end to end: a conversation the
//! API refuses with the stale-thinking 400 is sent once more, and that attempt
//! succeeds. The binding value each attempt carries is asserted at the payload
//! level in the unit tests; a test server's address is not
//! `api.anthropic.com`, so the setting is not sent to it.

use appv3_providers::anthropic::AnthropicProvider;
use appv3_providers::{ChatMessage, Kwargs, LlmProvider};
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

mod common;
use common::setup;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_chat_retries_once_and_succeeds() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let refusal = r#"{"type":"error","error":{"type":"invalid_request_error","message":"messages.1.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation."}}"#;
        let ok = r#"{"id":"m","type":"message","role":"assistant","content":[{"type":"text","text":"done"}],"model":"m","stop_reason":"end_turn","usage":{"input_tokens":1,"output_tokens":1}}"#;
        let mut requests = 0;
        for (i, body) in [refusal, ok].into_iter().enumerate() {
            let (mut sock, _) = listener.accept().await.unwrap();
            requests += 1;
            let mut buf = vec![0u8; 65536];
            let mut got = 0;
            loop {
                let n = sock.read(&mut buf[got..]).await.unwrap();
                got += n;
                let text = String::from_utf8_lossy(&buf[..got]).to_string();
                if let Some(h) = text.find("\r\n\r\n") {
                    let cl: usize = text[..h].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                    if got >= h + 4 + cl || n == 0 {
                        break;
                    }
                }
            }
            let status = if i == 0 { "400 Bad Request" } else { "200 OK" };
            sock.write_all(format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes())
                .await
                .unwrap();
            let _ = sock.shutdown().await;
        }
        requests
    });
    let kw: Kwargs = [("thinking_level".to_string(), json!("high"))].into_iter().collect();
    let p = AnthropicProvider::new("k", "claude-opus-5-5", &base, kw).unwrap();
    let msg = p.chat(&[ChatMessage::user("hi")], None, &Kwargs::new()).await.unwrap();
    assert_eq!(msg.content.as_deref(), Some("done"), "the retry's answer is returned");
    assert_eq!(server.await.unwrap(), 2, "one refusal, one retry");
}
