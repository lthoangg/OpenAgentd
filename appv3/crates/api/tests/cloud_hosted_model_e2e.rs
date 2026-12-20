//! The hosted model on a signed-in server, end to end against the fake cloud
//! of `native/cloud/tests/fake_cloud` and a fake model endpoint:
//!
//! 1. with the cloud refusing (`hosted_model_off`) nothing reaches the endpoint;
//! 2. a request carries the account's model token, reused while fresh;
//! 3. a 401 drops that token, and the retry carries a new one;
//! 4. signed out, no token and no request;
//! 5. no token reaches the logs.

use crate::cloud_host;

use std::sync::{Arc, Mutex};

use appv3_providers::factory::build_provider;
use appv3_providers::hosted_model::{self, BASE_URL_ENV, FLAG_ENV, PROVIDER_ID};
use appv3_providers::{ChatMessage, Kwargs, LlmProvider, ProviderError};
use cloud_host::{local, wait_for, Logs, Server};
use futures::StreamExt;
use openagentd_cloud::recovery;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// The bearer token of each request the endpoint got.
type Seen = Arc<Mutex<Vec<String>>>;

/// An OpenAI-compatible endpoint: 401 while `refuse` is above zero (counting
/// down), else a one-word streamed answer.
async fn endpoint(refuse: Arc<Mutex<u32>>) -> (String, Seen) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let seen: Seen = Default::default();
    let log = seen.clone();
    tokio::spawn(async move {
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 1 << 20];
            let mut got = 0;
            let head = loop {
                let k = s.read(&mut buf[got..]).await.unwrap();
                got += k;
                let text = String::from_utf8_lossy(&buf[..got]).to_string();
                if let Some(h) = text.find("\r\n\r\n") {
                    let cl: usize = text[..h].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                    if got >= h + 4 + cl || k == 0 {
                        break text[..h].to_string();
                    }
                }
            };
            log.lock().unwrap().push(head.lines().find_map(|l| l.strip_prefix("authorization: Bearer ")).unwrap_or_default().to_string());
            let refused = {
                let mut n = refuse.lock().unwrap();
                let r = *n > 0;
                *n = n.saturating_sub(1);
                r
            };
            let resp = if refused {
                let body = r#"{"error":"unauthorized"}"#;
                format!("HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
            } else {
                let body = "data: {\"id\":\"c\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hello\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
                format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
            };
            s.write_all(resp.as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
        }
    });
    (format!("http://{addr}/v1"), seen)
}

async fn ask() -> Result<String, ProviderError> {
    let p: Arc<dyn LlmProvider> = build_provider(Some(&format!("{PROVIDER_ID}:hosted-model")), Kwargs::new())?;
    let mut s = p.stream(&[ChatMessage::user("hi")], None, &Kwargs::new()).await?;
    let mut out = String::new();
    while let Some(c) = s.next().await {
        out.extend(c?.choices.iter().filter_map(|ch| ch.delta.content.clone()));
    }
    Ok(out)
}

fn auth_message(r: Result<String, ProviderError>) -> String {
    match r {
        Err(ProviderError::Auth(m)) => m,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_signed_in_server_uses_its_accounts_model_token_and_only_while_signed_in() {
    let logs = Logs::capture();
    let Server { temp: _temp, fake, base: _, app } = cloud_host::start().await;
    appv3_providers::http::skip_system_roots_for_tests();
    let refuse = Arc::new(Mutex::new(0));
    let (url, seen) = endpoint(refuse.clone()).await;
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, &url);
    assert_eq!(auth_message(ask().await), hosted_model::SIGN_IN, "a guest server has no token");

    // This server creates the account.
    let account = fake.new_account();
    let (s, _) = local(&app, "POST", "/api/cloud/login", Some(json!({ "server": true, "client": true }))).await;
    assert!(s.is_success());
    let v = wait_for(&app, "the user code", |v| v["state"] == "signing_in").await;
    fake.approve(v["user_code"].as_str().unwrap(), &account);
    let v = wait_for(&app, "the recovery step", |v| v["state"] == "recovery").await;
    let code = v["code"].as_str().unwrap().to_string();
    let check: Vec<usize> = v["check"].as_array().unwrap().iter().map(|n| n.as_u64().unwrap() as usize).collect();
    let group = |n: usize| recovery::group(&code, n).unwrap().to_string();
    let (s, v) = local(&app, "POST", "/api/cloud/recovery", Some(json!({ "first": group(check[0]), "second": group(check[1]) }))).await;
    assert!(s.is_success(), "{v}");
    wait_for(&app, "connected", |v| v["state"] == "connected").await;

    // 1. The cloud issues no model tokens: nothing reaches the endpoint.
    fake.0.lock().unwrap().hosted_model_off = true;
    assert_eq!(auth_message(ask().await), hosted_model::UNAVAILABLE);
    assert!(seen.lock().unwrap().is_empty());
    fake.0.lock().unwrap().hosted_model_off = false;

    // 2. The account's token, reused while fresh.
    assert_eq!(ask().await.unwrap(), "hello");
    assert_eq!(ask().await.unwrap(), "hello");
    let issued = fake.0.lock().unwrap().model_tokens.clone();
    assert_eq!(issued.len(), 1);
    assert_eq!(*seen.lock().unwrap(), [issued[0].clone(), issued[0].clone()]);

    // 3. Refused once: the next request fetches a new token and succeeds.
    *refuse.lock().unwrap() = 1;
    assert_eq!(ask().await.unwrap(), "hello");
    let issued = fake.0.lock().unwrap().model_tokens.clone();
    assert_eq!(issued.len(), 2);
    assert_eq!(seen.lock().unwrap()[2..], [issued[0].clone(), issued[1].clone()]);

    // 4. Signed out: no token, no request.
    let (s, _) = local(&app, "POST", "/api/cloud/logout", None).await;
    assert!(s.is_success());
    assert_eq!(auth_message(ask().await), hosted_model::SIGN_IN);
    assert_eq!(seen.lock().unwrap().len(), 4);
    assert_eq!(fake.0.lock().unwrap().model_tokens.len(), 2);

    // 5. No token in the logs.
    let text = logs.text();
    assert!(text.contains("hosted_model_token_refused"), "the capture works");
    for t in &issued {
        assert!(!text.contains(t.as_str()), "a model token was logged");
    }
}
