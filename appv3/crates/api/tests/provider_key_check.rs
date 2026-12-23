//! The setup check must refuse an OpenRouter key the provider itself
//! refuses: OpenRouter lists its models without a valid key, so listing
//! models alone accepts any key (the reproduced bug: `sk-bad` was saved
//! and Settings showed it Connected). The check verifies the key at
//! OpenRouter's own endpoint first, and tells a rejected key apart from
//! a provider that could not be reached.
//!
//! OpenRouter's address is fixed in the catalog with no override for
//! tests, so these tests drive the check itself against a local stand-in,
//! the way the other provider tests point a base URL at a fake.

use appv3_api::providers::{check_openrouter_key, CheckFailureKind};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::time::{timeout, Duration};

/// What the stand-in answers a request with: the status and the JSON body.
type Answer = fn(&str) -> (u16, Value);

/// A local stand-in for OpenRouter's API: each request is answered with
/// `answer(request)`, or left unanswered when `answer` is `None` and the
/// check's own timeout must call it unreachable.
async fn fake_openrouter(answer: Option<Answer>) -> String {
    // Reading the system's certificates can outlast the timeout under test.
    appv3_providers::http::skip_system_roots_for_tests();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { return };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let Some(answer) = answer else {
                    // Hold the connection open without answering.
                    tokio::time::sleep(Duration::from_secs(60)).await;
                    return;
                };
                let request = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
                let (status, body) = answer(&request);
                let b = body.to_string();
                let resp = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{b}", b.len());
                let _ = sock.write_all(resp.as_bytes()).await;
            });
        }
    });
    base
}

fn refused(request: &str) -> (u16, Value) {
    assert!(request.contains("authorization: bearer sk-bad"), "the key is sent to the check: {request}");
    (401, json!({"error": "invalid key"}))
}

#[tokio::test]
async fn openrouter_key_check_rejects_a_bad_key() {
    let base = fake_openrouter(Some(refused)).await;
    let err = check_openrouter_key(&base, "sk-bad").await.unwrap_err();
    assert_eq!(err.kind, CheckFailureKind::KeyRejected);
}

#[tokio::test]
async fn openrouter_key_check_accepts_a_good_key() {
    let base = fake_openrouter(Some(|_| (200, json!({"data": {"label": "key"}})))).await;
    check_openrouter_key(&base, "sk-or-good").await.unwrap();
}

#[tokio::test]
async fn openrouter_key_check_reads_a_server_error_as_unreachable() {
    let base = fake_openrouter(Some(|_| (503, json!({})))).await;
    let err = check_openrouter_key(&base, "sk-or-good").await.unwrap_err();
    assert_eq!(err.kind, CheckFailureKind::Unreachable, "a 5xx says nothing about the key");
}

#[tokio::test]
async fn openrouter_key_check_reads_a_timeout_as_unreachable() {
    let base = fake_openrouter(None).await;
    let err = timeout(Duration::from_secs(10), check_openrouter_key(&base, "sk-or-good")).await.expect("the check gives up on its own timeout").unwrap_err();
    assert_eq!(err.kind, CheckFailureKind::Unreachable, "a timeout says nothing about the key");
}
