#![allow(dead_code)] // `common`'s other helpers are unused in this binary.

//! The hosted model against a fake endpoint: the model token is its only
//! credential and goes nowhere else, the session's cache key rides along,
//! a 401 costs one new token and one retry, and a refusal sends nothing.
//! Synthetic tokens and keys only.

use appv3_providers::factory::build_provider;
use appv3_providers::hosted_model::{self, ModelToken, ModelTokens, TokenRefusal, BASE_URL_ENV, FLAG_ENV, PROVIDER_ID};
use appv3_providers::openai::{CompletionsDialect, OpenAiProvider};
use appv3_providers::{AssistantMessage, ChatMessage, ContentBlock, Kwargs, LlmProvider, ProviderError};
use futures::StreamExt;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

mod common;
use common::setup;

/// One request as the endpoint saw it: the header block and the body.
#[derive(Clone, Debug)]
struct Seen {
    head: String,
    body: String,
}

impl Seen {
    fn bearer(&self) -> String {
        self.head.lines().find_map(|l| l.strip_prefix("authorization: Bearer ")).unwrap_or_default().trim().to_string()
    }
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }
    fn header(&self, name: &str) -> Option<String> {
        self.head.lines().find_map(|l| l.split_once(": ").filter(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.to_string()))
    }
    fn request_id(&self) -> uuid::Uuid {
        let id = uuid::Uuid::parse_str(&self.header("x-openagentd-request").expect("a request id")).unwrap();
        assert_eq!(id.get_version_num(), 7);
        id
    }
}

type Log = Arc<Mutex<Vec<Seen>>>;

/// An OpenAI-compatible endpoint that answers the statuses in `script`
/// in turn (401, 400 `unsupported_content` or 200), then 200: a one-word
/// streamed answer. `/models` lists `hosted-model` as taking video, and is
/// not logged.
async fn endpoint(script: Vec<u16>) -> (String, Log) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let log: Log = Default::default();
    let seen = log.clone();
    tokio::spawn(async move {
        let mut script = script.into_iter();
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 1 << 20];
            let mut got = 0;
            let (head, body) = loop {
                let k = s.read(&mut buf[got..]).await.unwrap();
                got += k;
                let text = String::from_utf8_lossy(&buf[..got]).to_string();
                if let Some(h) = text.find("\r\n\r\n") {
                    let cl: usize = text[..h].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                    if got >= h + 4 + cl || k == 0 {
                        break (text[..h].to_string(), text[h + 4..].to_string());
                    }
                }
            };
            if head.starts_with("GET /v1/models ") {
                let body = r#"{"data":[{"id":"hosted-model","input_modalities":["text","image","video"]}]}"#;
                s.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes())
                    .await
                    .unwrap();
                let _ = s.shutdown().await;
                continue;
            }
            seen.lock().unwrap().push(Seen { head, body });
            let resp = match script.next() {
                Some(401) => {
                    let body = r#"{"error":"unauthorized"}"#;
                    format!("HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
                }
                Some(400) => {
                    let body = r#"{"error":{"code":"unsupported_content"}}"#;
                    format!("HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
                }
                _ => {
                    let body = "data: {\"id\":\"c\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hello\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
                    format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
                }
            };
            s.write_all(resp.as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
        }
    });
    (format!("http://{addr}/v1"), log)
}

/// A token source that issues `oadm1.synthetic.<n>`, or refuses.
#[derive(Default)]
struct Tokens {
    issued: Mutex<Vec<String>>,
    forgotten: Mutex<Vec<String>>,
    refuse: Option<TokenRefusal>,
}

#[async_trait::async_trait]
impl ModelTokens for Tokens {
    async fn token(&self) -> Result<ModelToken, TokenRefusal> {
        if let Some(r) = &self.refuse {
            return Err(r.clone());
        }
        let mut issued = self.issued.lock().unwrap();
        let t = format!("oadm1.synthetic.{}", issued.len() + 1);
        issued.push(t.clone());
        Ok(ModelToken::new(t))
    }
    fn forget(&self, used: &ModelToken) {
        self.forgotten.lock().unwrap().push(used.expose().to_string());
    }
    fn account(&self) -> Option<String> {
        Some("synthetic-account".into())
    }
}

/// An isolated home with the hosted model on at `url`, and `tokens` as its source.
fn hosted_model_at(root: &std::path::Path, url: &str, tokens: Tokens) -> Arc<Tokens> {
    setup(root);
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, url);
    let tokens = Arc::new(tokens);
    hosted_model::set_model_tokens(Some(tokens.clone()));
    tokens
}

fn free() -> Arc<dyn LlmProvider> {
    build_provider(Some(&format!("{PROVIDER_ID}:hosted-model")), Kwargs::new()).unwrap()
}

async fn ask(p: &Arc<dyn LlmProvider>, kwargs: &Kwargs) -> Result<String, ProviderError> {
    let history = vec![
        ChatMessage::user("first"),
        ChatMessage::Assistant(AssistantMessage { content: Some("one".into()), reasoning_content: Some("earlier thought".into()), ..Default::default() }),
        ChatMessage::user("second"),
    ];
    let mut s = p.stream(&history, None, kwargs).await?;
    let mut out = String::new();
    while let Some(c) = s.next().await {
        out.extend(c?.choices.iter().filter_map(|ch| ch.delta.content.clone()));
    }
    Ok(out)
}

fn cache_key(root: &str) -> Kwargs {
    Kwargs::from_iter([("prompt_cache_key".to_string(), json!(root)), ("session_id".to_string(), json!("session-1"))])
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_request_carries_the_token_and_cache_key_and_no_saved_key() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![]).await;
    let tokens = hosted_model_at(root.path(), &url, Tokens::default());
    // Keys saved for other providers, exported and stored.
    std::env::set_var("OPENAI_API_KEY", "sk-saved-openai-synthetic");
    std::env::set_var("LOCALAI_API_KEY", "saved-local-synthetic");
    common::add("work", "saved-router9-synthetic", "http://127.0.0.1:9/v1");
    let p = free();
    assert_eq!(p.provider_name(), Some(PROVIDER_ID));
    assert_eq!(ask(&p, &cache_key("root-session")).await.unwrap(), "hello");
    assert_eq!(ask(&p, &cache_key("root-session")).await.unwrap(), "hello");
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 2);
    assert_eq!(*tokens.issued.lock().unwrap(), ["oadm1.synthetic.1", "oadm1.synthetic.2"]);
    for (i, s) in seen.iter().enumerate() {
        assert!(s.head.starts_with("POST /v1/chat/completions "), "{}", s.head);
        assert_eq!(s.bearer(), format!("oadm1.synthetic.{}", i + 1));
        let body = s.json();
        assert_eq!((body["model"].clone(), body["prompt_cache_key"].clone()), (json!("hosted-model"), json!("root-session")));
        assert_eq!(s.header("user-agent"), Some(format!("openagentd/{}", appv3_core::VERSION)));
        assert_eq!(s.header("x-openagentd-session").as_deref(), body["prompt_cache_key"].as_str(), "the session header is the cache key");
        assert_eq!(body["messages"][1]["reasoning_content"], "earlier thought", "earlier reasoning goes back");
        for saved in ["sk-saved-openai-synthetic", "saved-local-synthetic", "saved-router9-synthetic"] {
            assert!(!s.head.contains(saved) && !s.body.contains(saved), "{saved} was sent");
        }
    }
    assert_ne!(seen[0].request_id(), seen[1].request_id(), "each call has its own id");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_call_with_only_the_session_id_keys_the_cache_by_it() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![]).await;
    hosted_model_at(root.path(), &url, Tokens::default());
    let id = uuid::Uuid::now_v7();
    // A lead session's turn, a summary or a goal check: the id, no cache root.
    let lead = Kwargs::from_iter([("session_id".to_string(), json!(id.simple().to_string()))]);
    assert_eq!(ask(&free(), &lead).await.unwrap(), "hello");
    let s = seen.lock().unwrap()[0].clone();
    assert_eq!(s.json()["prompt_cache_key"], json!(id.hyphenated().to_string()));
    assert_eq!(s.header("x-openagentd-session"), Some(id.hyphenated().to_string()));
    // No session at all: no session header, the others still go.
    assert_eq!(ask(&free(), &Kwargs::new()).await.unwrap(), "hello");
    let s = seen.lock().unwrap()[1].clone();
    assert!(s.json().get("prompt_cache_key").is_none() && s.header("x-openagentd-session").is_none());
    s.request_id();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_401_costs_one_new_token_and_one_retry() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![401]).await;
    let tokens = hosted_model_at(root.path(), &url, Tokens::default());
    assert_eq!(ask(&free(), &Kwargs::new()).await.unwrap(), "hello");
    let seen = seen.lock().unwrap().clone();
    let bearers: Vec<String> = seen.iter().map(Seen::bearer).collect();
    assert_eq!(bearers, ["oadm1.synthetic.1", "oadm1.synthetic.2"]);
    assert_eq!(seen[0].request_id(), seen[1].request_id(), "the retry is the same call");
    assert_eq!(*tokens.forgotten.lock().unwrap(), ["oadm1.synthetic.1"], "the refused token is dropped");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn other_providers_send_no_openagentd_headers() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let (url, seen) = endpoint(vec![]).await;
    let mut openai = OpenAiProvider::new("sk-synthetic", "gpt-x", &url, Kwargs::new(), CompletionsDialect::OpenAi, false).unwrap();
    openai.provider_name = Some("openai".into());
    let openai: Arc<dyn LlmProvider> = Arc::new(openai);
    std::env::set_var("LOCALAI_BASE_URL", &url);
    let local = build_provider(Some("local:some-model"), Kwargs::new()).unwrap();
    for p in [&openai, &local] {
        assert_eq!(ask(p, &cache_key("root-session")).await.unwrap(), "hello");
    }
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 2);
    assert_eq!(seen[0].json()["prompt_cache_key"], "root-session", "the same kwargs as the hosted model's calls");
    for s in &seen {
        assert!(!s.head.to_lowercase().contains("x-openagentd-"), "{}", s.head);
        assert_ne!(s.header("user-agent"), Some(format!("openagentd/{}", appv3_core::VERSION)));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_second_401_is_an_error_not_a_loop() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![401, 401]).await;
    let tokens = hosted_model_at(root.path(), &url, Tokens::default());
    match ask(&free(), &Kwargs::new()).await {
        Err(ProviderError::Auth(m)) => assert_eq!(m, hosted_model::UNAVAILABLE),
        other => panic!("{other:?}"),
    }
    assert_eq!(seen.lock().unwrap().len(), 2);
    assert_eq!(tokens.issued.lock().unwrap().len(), 2);
    // Non-streaming calls follow the same rule.
    let (url, seen) = endpoint(vec![401, 401]).await;
    std::env::set_var(BASE_URL_ENV, &url);
    assert!(matches!(free().chat(&[ChatMessage::user("hi")], None, &Kwargs::new()).await, Err(ProviderError::Auth(_))));
    assert_eq!(seen.lock().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_token_sends_no_model_request() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![]).await;
    hosted_model_at(root.path(), &url, Tokens { refuse: Some(TokenRefusal::SignedOut), ..Default::default() });
    assert!(matches!(ask(&free(), &Kwargs::new()).await, Err(ProviderError::Auth(m)) if m == hosted_model::SIGN_IN));
    hosted_model::set_model_tokens(Some(Arc::new(Tokens { refuse: Some(TokenRefusal::Unavailable), ..Default::default() })));
    assert!(matches!(ask(&free(), &Kwargs::new()).await, Err(ProviderError::Auth(m)) if m == hosted_model::UNAVAILABLE));
    hosted_model::set_model_tokens(Some(Arc::new(Tokens { refuse: Some(TokenRefusal::Unreachable("cloud unreachable".into())), ..Default::default() })));
    assert!(matches!(ask(&free(), &Kwargs::new()).await, Err(ProviderError::Network(_))), "an unreachable cloud is waited out like an offline network");
    hosted_model::set_model_tokens(None);
    assert!(matches!(ask(&free(), &Kwargs::new()).await, Err(ProviderError::Auth(m)) if m == hosted_model::SIGN_IN), "no account on this server");
    assert!(seen.lock().unwrap().is_empty());
}

/// Every tracing line of the process, at every level.
#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Captured {
    fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(b);
        Ok(b.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn files_containing(dir: &std::path::Path, needle: &[u8]) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let path = e.path();
        if path.is_dir() {
            out.extend(files_containing(&path, needle));
        } else if std::fs::read(&path).is_ok_and(|b| b.windows(needle.len()).any(|w| w == needle)) {
            out.push(path);
        }
    }
    out
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_token_goes_to_no_other_host_and_never_to_disk_or_a_log() {
    let log = Captured::default();
    let writer = log.clone();
    tracing::subscriber::set_global_default(tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_writer(move || writer.clone()).finish()).unwrap();
    let root = tempfile::tempdir().unwrap();
    let (url, _) = endpoint(vec![401, 401, 401]).await;
    let tokens = hosted_model_at(root.path(), &url, Tokens::default());
    // A refused token, a retry, an error, then a success.
    assert!(ask(&free(), &Kwargs::new()).await.is_err());
    assert_eq!(ask(&free(), &Kwargs::new()).await.unwrap(), "hello");
    // Another provider's request, from the same process.
    let (other_url, other_seen) = endpoint(vec![]).await;
    std::env::set_var("LOCALAI_BASE_URL", &other_url);
    let local = build_provider(Some("local:some-model"), Kwargs::new()).unwrap();
    assert_eq!(ask(&local, &Kwargs::new()).await.unwrap(), "hello");

    let issued = tokens.issued.lock().unwrap().clone();
    assert_eq!(issued.len(), 4);
    let other = other_seen.lock().unwrap().clone();
    assert_eq!(other.len(), 1);
    let logged = String::from_utf8(log.0.lock().unwrap().clone()).unwrap();
    assert!(logged.contains("hosted_model_token_refused"), "the capture works");
    for t in &issued {
        assert!(other.iter().all(|s| !s.head.contains(t.as_str()) && !s.body.contains(t.as_str())), "{t} went to another host");
        assert!(!logged.contains(t.as_str()), "{t} was logged");
        assert_eq!(files_containing(root.path(), t.as_bytes()), Vec::<std::path::PathBuf>::new(), "{t} was written to disk");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn turned_off_the_provider_is_gone() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![]).await;
    hosted_model_at(root.path(), &url, Tokens::default());
    std::env::set_var(FLAG_ENV, "off");
    let e = build_provider(Some(&format!("{PROVIDER_ID}:hosted-model")), Kwargs::new()).err().unwrap();
    assert!(e.to_string().starts_with("Unsupported provider 'agentd'."), "{e}");
    std::env::set_var(FLAG_ENV, " OFF ");
    assert!(build_provider(Some(&format!("{PROVIDER_ID}:hosted-model")), Kwargs::new()).is_err());
    assert!(seen.lock().unwrap().is_empty());
    std::env::remove_var(FLAG_ENV);
    assert!(hosted_model::enabled(), "on by default");
}

#[test]
fn without_an_override_the_build_uses_the_production_endpoint() {
    std::env::remove_var(BASE_URL_ENV);
    assert_eq!(hosted_model::base_url().as_deref(), Some("https://model.openagentd.dev/v1"));
}

fn with_image(url: &str) -> Vec<ChatMessage> {
    let parts = vec![appv3_providers::ContentBlock::text("what is this?"), appv3_providers::ContentBlock::ImageUrl { url: url.into(), media_type: None, detail: None }];
    vec![ChatMessage::User { content: None, parts: Some(parts), meta: Default::default() }]
}

async fn ask_with(p: &Arc<dyn LlmProvider>, messages: &[ChatMessage]) -> Result<(), ProviderError> {
    let mut s = p.stream(messages, None, &Kwargs::new()).await?;
    while let Some(c) = s.next().await {
        c?;
    }
    Ok(())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_image_link_is_refused_with_a_clear_error_and_never_retried() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![200, 400]).await;
    let tokens = hosted_model_at(root.path(), &url, Tokens::default());
    let p = free();
    // A link is refused here: no token, no request.
    match ask_with(&p, &with_image("https://example.com/cat.png")).await {
        Err(ProviderError::Invalid(m)) => assert_eq!(m, hosted_model::IMAGE_LINK),
        other => panic!("{other:?}"),
    }
    assert!(tokens.issued.lock().unwrap().is_empty() && seen.lock().unwrap().is_empty());
    // An inline image goes as it is.
    ask_with(&p, &with_image("data:image/png;base64,iVBORw0KGgo=")).await.unwrap();
    assert!(seen.lock().unwrap()[0].body.contains("data:image/png;base64,iVBORw0KGgo="));
    // The endpoint's own refusal gets the same message, after one request.
    match ask_with(&p, &[ChatMessage::user("hi")]).await {
        Err(ProviderError::Invalid(m)) => assert_eq!(m, hosted_model::IMAGE_LINK),
        other => panic!("{other:?}"),
    }
    assert_eq!(seen.lock().unwrap().len(), 2);
}

/// A clip from `read` goes inline, in a user message, once the endpoint lists
/// video; before that it is a note. The endpoint's refusal of one stays a
/// 400, which the agent answers by asking again without the clip.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_clip_goes_inline_once_the_endpoint_lists_video() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![200, 200, 400]).await;
    hosted_model_at(root.path(), &url, Tokens::default());
    let clip = root.path().join("clip.mp4");
    std::fs::write(&clip, b"clip").unwrap();
    let parts = vec![ContentBlock::text("[Video: clip.mp4]"), ContentBlock::MediaFile { path: clip.to_string_lossy().into_owned(), media_type: "video/mp4".into() }];
    let call = appv3_providers::ToolCall::new("t1", "read", r#"{"path":"clip.mp4"}"#);
    let messages = [
        ChatMessage::user("watch it"),
        ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![call]), ..Default::default() }),
        ChatMessage::Tool { content: None, tool_call_id: "t1".into(), name: Some("read".into()), parts: Some(parts), meta: Default::default() },
    ];
    let p = free();

    ask_with(&p, &messages).await.unwrap();
    let before = seen.lock().unwrap()[0].body.clone();
    assert!(!before.contains("video_url") && before.contains("can't watch video files"), "{before}");

    hosted_model::refresh_models().await.unwrap();
    ask_with(&p, &messages).await.unwrap();
    let sent = seen.lock().unwrap()[1].json();
    let last = sent["messages"].as_array().unwrap().last().unwrap().clone();
    assert_eq!(last["role"], "user");
    assert_eq!(last["content"][1], json!({"type": "video_url", "video_url": {"url": "data:video/mp4;base64,Y2xpcA=="}}));

    assert_eq!(ask_with(&p, &messages).await.unwrap_err().status(), Some(400));
}
