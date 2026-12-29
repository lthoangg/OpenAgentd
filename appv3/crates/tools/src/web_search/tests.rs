use super::keyed::{exa, firecrawl, parse_exa, parse_firecrawl, parse_treg, treg};
use super::*;
use async_trait::async_trait;
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// A one-route HTTP stand-in: answers every request with `status` and
/// `body`, and keeps each request's raw text.
async fn stub(status: u16, body: Value) -> (String, Arc<Mutex<Vec<String>>>) {
    // Plain HTTP: the client need not read the system's roots (seconds on macOS).
    appv3_providers::http::skip_system_roots_for_tests();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let seen = Arc::new(Mutex::new(vec![]));
    let log = seen.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { return };
            let mut buf = vec![];
            let mut chunk = [0u8; 8192];
            loop {
                let n = sock.read(&mut chunk).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).to_string();
                if let Some(end) = text.find("\r\n\r\n") {
                    let len = text.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0))).unwrap_or(0);
                    if buf.len() >= end + 4 + len {
                        break;
                    }
                }
            }
            log.lock().unwrap().push(String::from_utf8_lossy(&buf).to_string());
            let b = body.to_string();
            let resp = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{b}", b.len());
            let _ = sock.write_all(resp.as_bytes()).await;
        }
    });
    (base, seen)
}

fn exa_answer() -> Value {
    json!({"results": [
        {"title": "One", "url": "https://one.example", "highlights": ["first line", "second line"]},
        {"title": "Two", "url": "https://two.example", "text": "plain text body"},
        {"title": "No url"},
    ]})
}

#[test]
fn exa_results_become_title_href_body() {
    let r = parse_exa(&exa_answer());
    assert_eq!(
        r,
        vec![
            json!({"title": "One", "href": "https://one.example", "body": "first line\nsecond line"}),
            json!({"title": "Two", "href": "https://two.example", "body": "plain text body"})
        ]
    );
}

/// Exa's `maxCharacters` is a target, not a limit (live: 600 asked, 1979
/// returned), so a long highlight is cut here too, on a character boundary.
#[test]
fn a_long_exa_highlight_is_cut_to_the_snippet_limit() {
    let long = "é".repeat(super::keyed::SNIPPET_CHARS + 50);
    let r = parse_exa(&json!({"results": [{"title": "Long", "url": "https://l.example", "highlights": [long]}]}));
    let body = r[0]["body"].as_str().unwrap();
    assert_eq!(body.chars().count(), super::keyed::SNIPPET_CHARS + 1);
    assert!(body.ends_with('…'), "{body}");
}

#[test]
fn firecrawl_v2_and_v1_answers_both_parse() {
    let v2 = json!({"success": true, "data": {"web": [{"url": "https://a.example", "title": "A", "description": "about a"}]}});
    let v1 = json!({"success": true, "data": [{"url": "https://a.example", "title": "A", "description": "about a"}]});
    let want = vec![json!({"title": "A", "href": "https://a.example", "body": "about a"})];
    assert_eq!(parse_firecrawl(&v2), want);
    assert_eq!(parse_firecrawl(&v1), want);
}

#[test]
fn status_codes_read_as_reasons() {
    assert_eq!(http_error("Exa", 401).0, "Exa rejected the API key (HTTP 401)");
    assert_eq!(http_error("Exa", 402).0, "Exa account is out of credits (HTTP 402)");
    assert_eq!(http_error("Firecrawl", 429).0, "Firecrawl rate limit or quota reached (HTTP 429)");
    assert_eq!(http_error("Firecrawl", 503).0, "Firecrawl is unavailable (HTTP 503)");
}

#[test]
fn pages_ask_for_more_and_skip() {
    let mut q = Query::new("x", 5);
    assert_eq!(q.window(100), (5, 0));
    q.page = 3;
    assert_eq!(q.window(100), (15, 10));
    q.page = 30;
    assert_eq!(q.window(100), (100, 145));
}

#[tokio::test]
async fn exa_sends_the_key_in_its_header_and_honors_max_results() {
    let (base, seen) = stub(200, exa_answer()).await;
    let r = exa(&base, "exa-secret-1", &Query::new("rust async", 1)).await.unwrap();
    assert_eq!(r.len(), 1);
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.starts_with("POST /search "), "{req}");
    assert!(req.to_ascii_lowercase().contains("x-api-key: exa-secret-1"), "{req}");
    assert!(req.contains(r#""query":"rust async""#), "{req}");
    assert!(req.contains(r#""maxCharacters":1000"#), "{req}");
}

#[tokio::test]
async fn firecrawl_uses_bearer_auth_on_v2_search() {
    let (base, seen) = stub(200, json!({"success": true, "data": {"web": [{"url": "https://a.example", "title": "A"}]}})).await;
    let r = firecrawl(&base, "fc-secret-2", &Query::new("q", 5)).await.unwrap();
    assert_eq!(r.len(), 1);
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.starts_with("POST /v2/search "), "{req}");
    assert!(req.to_ascii_lowercase().contains("authorization: bearer fc-secret-2"), "{req}");
}

#[tokio::test]
async fn a_rejected_key_is_a_reason_without_the_key() {
    let (base, _) = stub(401, json!({"error": "invalid key exa-secret-3"})).await;
    let e = exa(&base, "exa-secret-3", &Query::new("q", 5)).await.unwrap_err();
    assert_eq!(e.0, "Exa rejected the API key (HTTP 401)");
    let (base, _) = stub(402, json!({})).await;
    let e = firecrawl(&base, "fc", &Query::new("q", 5)).await.unwrap_err();
    assert_eq!(e.0, "Firecrawl account is out of credits (HTTP 402)");
    let (base, _) = stub(401, json!({"detail": "invalid token"})).await;
    let e = treg(&base, "treg-secret-4", &Query::new("q", 5)).await.unwrap_err();
    assert_eq!((e.0.as_str(), e.1), ("treg rejected the API key (HTTP 401)", FailKind::Auth));
}

/// treg's routed answer keeps the serving provider's own row fields (read
/// from its public per-provider examples: Exa's `url`, Serper's `link` and
/// `snippet`, Linkup's `name` and `content`), and a row without a URL is
/// dropped like every other source's.
#[test]
fn treg_rows_keep_the_serving_providers_fields() {
    let v = json!({"output": {"results": [
        {"title": "Exa one", "url": "https://one.example"},
        {"title": "Serper two", "link": "https://two.example", "snippet": "from serper"},
        {"name": "Linkup three", "url": "https://three.example", "content": "from linkup"},
        {"title": "No url", "snippet": "dropped"},
    ], "count": 3}});
    assert_eq!(
        parse_treg(&v),
        vec![
            json!({"title": "Exa one", "href": "https://one.example", "body": ""}),
            json!({"title": "Serper two", "href": "https://two.example", "body": "from serper"}),
            json!({"title": "Linkup three", "href": "https://three.example", "body": "from linkup"}),
        ]
    );
}

/// A provider that answers with passages puts them in a list.
#[test]
fn treg_passage_lists_become_the_body() {
    let v = json!({"output": {"results": [
        {"title": "Parallel", "url": "https://p.example", "excerpts": ["first", "second"]},
        {"title": "Exa", "url": "https://e.example", "highlights": ["one"]},
    ]}});
    assert_eq!(parse_treg(&v)[0]["body"], "first\nsecond");
    assert_eq!(parse_treg(&v)[1]["body"], "one");
}

/// A miss is an empty answer, not an error.
#[test]
fn treg_an_empty_routed_answer_has_no_rows() {
    assert!(parse_treg(&json!({"output": {"results": [], "count": 0}})).is_empty());
}

#[tokio::test]
async fn treg_asks_its_routed_search_with_the_token_in_a_header() {
    let (base, seen) = stub(200, json!({"output": {"results": [{"title": "One", "url": "https://one.example", "snippet": "first"}], "count": 1}})).await;
    let r = treg(&base, "treg-secret-1", &Query::new("rust async", 5)).await.unwrap();
    assert_eq!(r, vec![json!({"title": "One", "href": "https://one.example", "body": "first"})]);
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.starts_with("POST /call/treg.web.search "), "{req}");
    assert!(req.to_ascii_lowercase().contains("x-treg-token: treg-secret-1"), "{req}");
    assert!(req.to_ascii_lowercase().contains("x-treg-route-max-cost: 0.25"), "{req}");
    assert!(req.contains(r#""q":"rust async""#), "{req}");
    assert!(req.contains(r#""limit":5"#), "{req}");
}

/// The key rides on the request, so a redirect must not carry it to another
/// host: treg's answer is refused and the redirect's target gets nothing.
#[tokio::test]
async fn treg_refuses_a_redirect_and_keeps_the_token_off_its_target() {
    let (target, target_seen) = stub(200, json!({"output": {"results": [], "count": 0}})).await;
    appv3_providers::http::skip_system_roots_for_tests();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let location = format!("{target}/call/treg.web.search");
    tokio::spawn(async move {
        let Ok((mut sock, _)) = listener.accept().await else { return };
        let mut buf = [0u8; 4096];
        let _ = sock.read(&mut buf).await;
        let resp = format!("HTTP/1.1 302 Found\r\nlocation: {location}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
        let _ = sock.write_all(resp.as_bytes()).await;
    });
    let e = treg(&base, "treg-secret-2", &Query::new("q", 5)).await.unwrap_err();
    assert_eq!(e.0, "treg redirected the request (HTTP 302)");
    assert!(target_seen.lock().unwrap().is_empty(), "the token reached the redirect's target");
}

/// A wrong key or a proxy page that still answers 200 without `output.results`
/// is an error, not a successful empty search; an empty list is a real miss.
#[tokio::test]
async fn treg_an_answer_without_routed_results_is_an_error() {
    let (base, _) = stub(200, json!({"detail": "not a routed answer"})).await;
    let e = treg(&base, "treg-secret-3", &Query::new("q", 5)).await.unwrap_err();
    assert_eq!(e.0, "treg sent an unexpected answer");
    let (base, _) = stub(200, json!({"output": {}})).await;
    let e = treg(&base, "treg-secret-3", &Query::new("q", 5)).await.unwrap_err();
    assert_eq!(e.0, "treg sent an unexpected answer");
    let (base, _) = stub(200, json!({"output": {"results": [], "count": 0}})).await;
    assert!(treg(&base, "treg-secret-3", &Query::new("q", 5)).await.unwrap().is_empty());
}

/// treg's search is capped: a refusal from its ceiling reads as the ceiling,
/// and a 402 that is not one still reads as an empty account.
#[tokio::test]
async fn treg_a_refusal_over_its_ceiling_reads_as_the_ceiling() {
    let (base, _) = stub(402, json!({"error": "route_max_cost", "max_cost_micro": 250_000, "estimated_cost_micro": 900_000})).await;
    let e = treg(&base, "treg-secret-5", &Query::new("q", 5)).await.unwrap_err();
    assert_eq!(e.0, "treg would cost more than the $0.25 ceiling for one search");
    let (base, _) = stub(402, json!({"detail": "no funds"})).await;
    let e = treg(&base, "treg-secret-5", &Query::new("q", 5)).await.unwrap_err();
    assert_eq!(e.0, "treg account is out of credits (HTTP 402)");
}

/// treg returns at most 50 results per search: a page past the 50th result is
/// empty and asks treg nothing (Exa's and Firecrawl's window is 100).
#[tokio::test]
async fn treg_a_page_past_its_fifty_results_asks_nothing() {
    let (base, seen) = stub(200, json!({"output": {"results": [{"title": "One", "url": "https://one.example"}], "count": 1}})).await;
    let past = Query { page: 11, max: 5, ..Query::new("q", 5) };
    assert!(treg(&base, "treg-secret-6", &past).await.unwrap().is_empty());
    assert!(seen.lock().unwrap().is_empty(), "page 11 still called treg");
    let at_cap = Query { page: 10, max: 5, ..Query::new("q", 5) };
    assert!(treg(&base, "treg-secret-6", &at_cap).await.unwrap().is_empty(), "one row sits before the skipped 45");
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.contains(r#""limit":50"#), "{req}");
}

// ── router ──────────────────────────────────────────────────────────────

/// Stand-in sources: each id answers its scripted outcomes in turn (the
/// last one repeats), and every call is recorded.
struct Fake {
    script: Mutex<std::collections::HashMap<String, Vec<Result<String, SourceError>>>>,
    keys: Mutex<std::collections::HashMap<String, u64>>,
    calls: Mutex<Vec<String>>,
}

impl Fake {
    fn new(script: &[(&str, Vec<Result<&str, SourceError>>)]) -> Self {
        let script = script.iter().map(|(id, outs)| (id.to_string(), outs.iter().map(|o| o.clone().map(String::from)).collect())).collect();
        Self { script: Mutex::new(script), keys: Mutex::default(), calls: Mutex::default() }
    }
    fn calls(&self) -> Vec<String> {
        std::mem::take(&mut *self.calls.lock().unwrap())
    }
}

#[async_trait]
impl Sources for Fake {
    async fn run(&self, id: &str, _q: &Query) -> Result<String, SourceError> {
        self.calls.lock().unwrap().push(id.to_string());
        let mut script = self.script.lock().unwrap();
        let outs = script.get_mut(id).expect("scripted source");
        if outs.len() > 1 {
            outs.remove(0)
        } else {
            outs[0].clone()
        }
    }
    fn key_fingerprint(&self, id: &str) -> Option<u64> {
        self.keys.lock().unwrap().get(id).copied()
    }
}

fn order(ids: &[&str]) -> Vec<String> {
    ids.iter().map(|s| s.to_string()).collect()
}

fn q() -> Query {
    Query::new("rust", 5)
}

#[tokio::test]
async fn the_first_source_that_answers_wins_without_a_note() {
    let f = Fake::new(&[("exa", vec![Ok(r#"[{"title":"exa"}]"#)]), ("free", vec![Ok("free")])]);
    let out = route(&f, &Cooldowns::default(), &order(&["exa", "free"]), &q()).await;
    assert_eq!(out, r#"[{"title":"exa"}]"#);
    assert_eq!(f.calls(), ["exa"]);
}

#[tokio::test]
async fn a_source_out_of_credits_hands_over_and_is_skipped_for_a_while() {
    let f = Fake::new(&[
        ("codex", vec![Err(SourceError("ChatGPT search rate or usage limit reached (HTTP 429)".into(), FailKind::Quota))]),
        ("exa", vec![Ok("from exa")]),
        ("free", vec![Ok("free")]),
    ]);
    let cd = Cooldowns::default();
    let out = route(&f, &cd, &order(&["codex", "exa", "free"]), &q()).await;
    assert_eq!(out, "Note: ChatGPT search rate or usage limit reached (HTTP 429); used Exa instead.\nfrom exa");
    assert_eq!(f.calls(), ["codex", "exa"]);
    let out = route(&f, &cd, &order(&["codex", "exa", "free"]), &q()).await;
    assert_eq!(out, "Note: ChatGPT search rate or usage limit reached (HTTP 429) (skipped for 10 more min); used Exa instead.\nfrom exa");
    assert_eq!(f.calls(), ["exa"], "the cooling source is not called");
}

#[tokio::test]
async fn a_rejected_key_is_skipped_until_the_key_changes() {
    let f = Fake::new(&[("exa", vec![Err(SourceError("Exa rejected the API key (HTTP 401)".into(), FailKind::Auth)), Ok("exa again")]), ("free", vec![Ok("free")])]);
    f.keys.lock().unwrap().insert("exa".into(), 1);
    let cd = Cooldowns::default();
    let out = route(&f, &cd, &order(&["exa", "free"]), &q()).await;
    assert_eq!(out, "Note: Exa rejected the API key (HTTP 401); used the free search instead.\nfree");
    let out = route(&f, &cd, &order(&["exa", "free"]), &q()).await;
    assert!(out.starts_with("Note: Exa rejected the API key (HTTP 401) (skipped until its key changes)"), "{out}");
    assert_eq!(f.calls(), ["exa", "free", "free"]);
    f.keys.lock().unwrap().insert("exa".into(), 2);
    assert_eq!(route(&f, &cd, &order(&["exa", "free"]), &q()).await, "exa again");
}

#[tokio::test]
async fn an_outage_is_retried_on_the_next_search() {
    let f = Fake::new(&[("firecrawl", vec![Err(SourceError::other("Firecrawl is unavailable (HTTP 503)")), Ok("fc")]), ("free", vec![Ok("free")])]);
    let cd = Cooldowns::default();
    assert!(route(&f, &cd, &order(&["firecrawl", "free"]), &q()).await.starts_with("Note: Firecrawl is unavailable (HTTP 503); used the free search instead."));
    assert_eq!(route(&f, &cd, &order(&["firecrawl", "free"]), &q()).await, "fc");
}

#[tokio::test]
async fn an_empty_result_is_an_answer() {
    let f = Fake::new(&[("exa", vec![Ok("No result found")]), ("free", vec![Ok("free")])]);
    assert_eq!(route(&f, &Cooldowns::default(), &order(&["exa", "free"]), &q()).await, "No result found");
    assert_eq!(f.calls(), ["exa"]);
}

#[tokio::test]
async fn when_every_source_fails_the_model_reads_every_reason() {
    let f = Fake::new(&[
        ("exa", vec![Err(SourceError("Exa account is out of credits (HTTP 402)".into(), FailKind::Quota))]),
        ("firecrawl", vec![Err(SourceError("Firecrawl rate limit or quota reached (HTTP 429)".into(), FailKind::Quota))]),
    ]);
    let cd = Cooldowns::default();
    let out = route(&f, &cd, &order(&["exa", "firecrawl"]), &q()).await;
    assert_eq!(out, "Web search failed: Exa account is out of credits (HTTP 402); Firecrawl rate limit or quota reached (HTTP 429).");
    assert_eq!(f.calls(), ["exa", "firecrawl"]);
    let out = route(&f, &cd, &order(&["exa", "firecrawl"]), &q()).await;
    assert!(f.calls().is_empty());
    assert!(out.contains("Retry in 10 min"), "{out}");
}

#[tokio::test]
async fn search_respects_retry_after_and_resumes_on_expiry() {
    let error = appv3_providers::ProviderError::http(429, "limit", String::new(), vec![("retry-after".into(), "90".into())]);
    let f = Fake::new(&[("exa", vec![Err(model::reason("Exa", &error)), Ok("recovered")])]);
    let cd = Cooldowns::default();
    let order = order(&["exa"]);
    route(&f, &cd, &order, &q()).await;
    assert!(matches!(cd.check("exa", None).unwrap().retry_in_s, Some(89..=90)));
    cd.0.lock().unwrap().get_mut("exa").unwrap().until = Some(Instant::now());
    assert_eq!(route(&f, &cd, &order, &q()).await, "recovered");
}

#[tokio::test]
async fn only_free_behaves_as_before_the_ordered_list() {
    let f = Fake::new(&[("free", vec![Ok("No result found")])]);
    assert_eq!(route(&f, &Cooldowns::default(), &WebSearchSettings::default().effective_order(), &q()).await, "No result found");
    assert_eq!(f.calls(), ["free"]);
}

#[test]
fn sources_have_the_names_the_user_knows() {
    assert_eq!(source_label("free"), "Free search");
    assert_eq!(source_label("exa"), "Exa");
    assert_eq!(source_label("treg"), "treg");
    assert_eq!(source_label("codex"), "ChatGPT search");
    assert_eq!(source_label("anthropic"), "Claude search");
    assert!(is_known_source("codex") && is_known_source("openrouter") && is_known_source("treg"));
    assert!(!is_known_source("deepseek") && !is_known_source("copilot") && !is_known_source("bing"));
}

#[test]
fn provider_failures_read_as_reasons_without_urls() {
    use appv3_providers::types::ProviderError;
    let e = ProviderError::http(429, "https://chatgpt.com/backend-api/codex/responses?k=secret", "{}".into(), vec![]);
    let r = model::reason("ChatGPT search", &e);
    assert_eq!((r.0.as_str(), r.1), ("ChatGPT search rate or usage limit reached (HTTP 429)", FailKind::Quota));
    let r = model::reason("Claude search", &ProviderError::http(401, "https://x", String::new(), vec![]));
    assert_eq!(r.1, FailKind::Auth);
    let r = model::reason("Gemini search", &ProviderError::Unconfigured("Google API key is required. Add one in Settings → Model providers.".into()));
    assert_eq!(r.0, "Gemini search: Google API key is required. Add one in Settings → Model providers");
}

// ── provider built-in search, against stand-ins ─────────────────────────

use appv3_providers::types::{Kwargs, LlmProvider};

#[tokio::test]
async fn openai_xai_and_openrouter_search_with_their_tools() {
    let (base, seen) = stub(200, json!({"output": [{"type": "message", "content": [{"type": "output_text", "text": "ok", "annotations": [{"type": "url_citation", "url": "https://a.example", "title": "A"}]}]}]})).await;
    let mut p = appv3_providers::openai::OpenAiProvider::new("sk-1", "gpt-5-mini", &base, Kwargs::new(), appv3_providers::openai::CompletionsDialect::OpenAi, true).unwrap();
    p.provider_name = Some("openai".into());
    let a = p.web_search("q", 5).await.unwrap();
    assert_eq!((a.answer.as_str(), a.results[0].url.as_str()), ("ok", "https://a.example"));
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.starts_with("POST /responses ") && req.contains(r#""type":"web_search""#) && !req.contains("tool_choice"), "{req}");

    // Grok Build's proxy takes the same Responses `web_search` tool.
    let (base, seen) = stub(200, json!({"output": [{"type": "message", "content": [{"type": "output_text", "text": "grok"}]}]})).await;
    let mut p = appv3_providers::openai::OpenAiProvider::new("tok", "grok-4.7", &base, Kwargs::new(), appv3_providers::openai::CompletionsDialect::OpenAi, true).unwrap();
    p.provider_name = Some("grok".into());
    assert_eq!(p.web_search("q", 5).await.unwrap().answer, "grok");
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.starts_with("POST /responses ") && req.contains(r#""type":"web_search""#), "{req}");
    assert!(model::can_search("grok"));
    assert_eq!(model::label("grok"), "Grok search");

    let (base, seen) =
        stub(200, json!({"choices": [{"message": {"content": "yes", "annotations": [{"type": "url_citation", "url_citation": {"url": "https://o.example", "title": "O"}}]}}]}))
            .await;
    let mut p =
        appv3_providers::openai::OpenAiProvider::new("or-1", "openai/gpt-5-mini", &base, Kwargs::new(), appv3_providers::openai::CompletionsDialect::OpenAi, false).unwrap();
    p.provider_name = Some("openrouter".into());
    let a = p.web_search("q", 5).await.unwrap();
    assert_eq!(a.results[0].url, "https://o.example");
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.starts_with("POST /chat/completions ") && req.contains(r#""plugins":[{"id":"web""#), "{req}");

    let mut p = appv3_providers::openai::OpenAiProvider::new("k", "m", &base, Kwargs::new(), appv3_providers::openai::CompletionsDialect::OpenAi, false).unwrap();
    p.provider_name = Some("deepseek".into());
    assert_eq!(p.web_search("q", 5).await.unwrap_err().to_string(), "deepseek has no built-in web search");
}

#[tokio::test]
async fn anthropic_and_gemini_search_with_their_tools() {
    let (base, seen) = stub(200, json!({"content": [{"type": "text", "text": "ok"}]})).await;
    let p = appv3_providers::anthropic::AnthropicProvider::new("sk-ant", "claude-haiku-4-5", &base, Kwargs::new()).unwrap();
    assert_eq!(p.web_search("q", 5).await.unwrap().answer, "ok");
    let req = seen.lock().unwrap()[0].clone();
    let want = format!("x-api-key: {}", ["sk", "ant"].join("-"));
    assert!(req.starts_with("POST /v1/messages ") && req.contains("web_search_20250305") && req.to_ascii_lowercase().contains(&want), "{req}");

    let (base, seen) = stub(200, json!({"candidates": [{"content": {"parts": [{"text": "ok"}]}}]})).await;
    let p = appv3_providers::google::GoogleGenAiProvider::new("AIza-1", "gemini-2.5-flash", &base, Kwargs::new()).unwrap();
    assert_eq!(p.web_search("q", 5).await.unwrap().answer, "ok");
    let req = seen.lock().unwrap()[0].clone();
    assert!(
        req.starts_with("POST /models/gemini-2.5-flash:generateContent ") && req.contains("google_search") && !req.lines().next().unwrap().contains("AIza"),
        "the key goes in a header, not the URL: {req}"
    );

    let (base, _) = stub(200, json!({"candidates": []})).await;
    let p = appv3_providers::google::GoogleGenAiProvider::new("k", "gemini-2.5-flash", &base, Kwargs::new()).unwrap();
    assert_eq!(p.web_search("q", 5).await.unwrap_err().to_string(), "the model's search returned nothing");
}
