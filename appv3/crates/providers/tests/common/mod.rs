//! What the credential pool tests share: an isolated home with the router9
//! provider unset, a fake OpenAI-compatible server, one streamed question,
//! and a stored router9 credential. Synthetic keys only.

use appv3_core::credentials as store;
use appv3_providers::{ChatMessage, Kwargs, LlmProvider};
use futures::StreamExt;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

pub fn setup(root: &std::path::Path) {
    appv3_providers::http::skip_system_roots_for_tests();
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(k, root.join(d));
    }
    std::env::set_var("HOME", root.join("home"));
    std::env::set_var("OPENAGENTD_MODEL_REGISTRY_REFRESH", "false");
    std::env::remove_var("ROUTER9_API_KEY");
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
}

/// What the server refuses some keys with, whatever they ask.
fn refusal(key: &str) -> Option<(u16, &'static str)> {
    match key {
        "revoked" => Some((401, r#"{"error":{"code":"invalid_api_key","message":"Incorrect API key provided."}}"#)),
        "narrow" => Some((403, r#"{"error":{"message":"This key may not use this model."}}"#)),
        "down" => Some((503, r#"{"error":{"message":"overloaded"}}"#)),
        _ => None,
    }
}

/// OpenAI-compatible server: the bearer key `limited` gets a quota 429, the
/// keys of [`refusal`] that answer,
/// any other key a one-word streamed answer naming the key.
pub async fn fake_server() -> (String, Arc<Mutex<Vec<String>>>) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let keys: Arc<Mutex<Vec<String>>> = Default::default();
    let seen = keys.clone();
    tokio::spawn(async move {
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 65536];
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
            let key = head.lines().find_map(|l| l.to_lowercase().strip_prefix("authorization: bearer ").map(|v| v.trim().to_string())).unwrap_or_default();
            seen.lock().unwrap().push(key.clone());
            let resp = if key == "limited" {
                let body = r#"{"error":{"code":"insufficient_quota","message":"You exceeded your current quota"}}"#;
                format!("HTTP/1.1 429 Too Many Requests\r\ncontent-type: application/json\r\nretry-after: 120\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
            } else if let Some((status, body)) = refusal(&key) {
                format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
            } else {
                let body = format!(
                    "data: {{\"id\":\"c\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{{\"index\":0,\"delta\":{{\"content\":\"{key}\"}},\"finish_reason\":null}}]}}\n\ndata: {{\"id\":\"c\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{{\"index\":0,\"delta\":{{}},\"finish_reason\":\"stop\"}}]}}\n\ndata: [DONE]\n\n"
                );
                format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
            };
            s.write_all(resp.as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
        }
    });
    (format!("http://{addr}/v1"), keys)
}

pub async fn ask(p: &Arc<dyn LlmProvider>) -> Result<String, appv3_providers::ProviderError> {
    let mut s = p.stream(&[ChatMessage::user("hi")], None, &Kwargs::new()).await?;
    let mut out = String::new();
    while let Some(c) = s.next().await {
        out.extend(c?.choices.iter().filter_map(|ch| ch.delta.content.clone()));
    }
    Ok(out)
}

pub fn add(label: &str, key: &str, base: &str) -> String {
    store::update(|f| {
        let mut c = store::Credential::new(label);
        c.values.insert("ROUTER9_API_KEY".into(), key.into());
        c.values.insert("ROUTER9_BASE_URL".into(), base.into());
        f.provider_mut("router9").push(c.clone());
        c.id
    })
    .unwrap()
}
