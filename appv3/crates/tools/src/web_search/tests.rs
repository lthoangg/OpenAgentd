use super::keyed::{exa, firecrawl, parse_exa, parse_firecrawl};
use super::model::{parse_anthropic, parse_gemini, parse_model, parse_openai, search_at};
use super::*;
use serde_json::json;
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// A one-route HTTP stand-in: answers every request with `status` and
/// `body`, and keeps each request's raw text.
async fn stub(status: u16, body: Value) -> (String, Arc<Mutex<Vec<String>>>) {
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
}

#[tokio::test]
async fn a_failed_source_falls_back_with_a_note() {
    let out = compose("Exa", Err(SourceError("Exa rate limit or quota reached (HTTP 429)".into())), true, || async { r#"[{"title":"free"}]"#.to_string() }).await;
    assert_eq!(out, "Note: Exa rate limit or quota reached (HTTP 429); used the free search instead.\n[{\"title\":\"free\"}]");
    let out = compose("Exa", Err(SourceError("no Exa API key is set".into())), false, || async { unreachable!("fallback is off") }).await;
    assert_eq!(out, "Web search failed: no Exa API key is set.");
}

#[tokio::test]
async fn working_sources_reach_the_model_unchanged() {
    let v = json!([{"title": "A", "href": "https://a.example", "body": "b"}]);
    let out = compose("Exa", Ok(v.clone()), true, || async { unreachable!("no fallback on success") }).await;
    assert_eq!(out, v.to_string());
    let out = compose("Exa", Ok(json!([])), true, || async { unreachable!() }).await;
    assert_eq!(out, "No result found");
}

#[test]
fn only_providers_with_built_in_search_are_accepted() {
    assert_eq!(parse_model("openai:gpt-5-mini").unwrap().3, "gpt-5-mini");
    assert_eq!(parse_model("googlegenai:gemini-2.5-flash").unwrap().1, "Gemini");
    assert!(parse_model("deepseek:chat").unwrap_err().0.contains("no built-in web search"));
    assert!(parse_model("openai").is_err());
}

#[test]
fn openai_answers_list_cited_then_searched_pages() {
    let v = json!({"output": [
        {"type": "web_search_call", "action": {"type": "search", "sources": [{"type": "url", "url": "https://b.example"}, {"type": "url", "url": "https://a.example"}]}},
        {"type": "message", "content": [{"type": "output_text", "text": "Answer.", "annotations": [{"type": "url_citation", "url": "https://a.example", "title": "A"}]}]},
    ]});
    let (answer, r) = parse_openai(&v);
    assert_eq!(answer, "Answer.");
    assert_eq!(r.iter().map(|x| x["href"].as_str().unwrap()).collect::<Vec<_>>(), ["https://a.example", "https://b.example"]);
}

#[test]
fn anthropic_answers_keep_cited_text_and_report_search_errors() {
    let v = json!({"content": [
        {"type": "server_tool_use", "id": "s1", "name": "web_search", "input": {"query": "q"}},
        {"type": "web_search_tool_result", "tool_use_id": "s1", "content": [{"type": "web_search_result", "url": "https://b.example", "title": "B", "encrypted_content": "x"}]},
        {"type": "text", "text": "It is so.", "citations": [{"type": "web_search_result_location", "url": "https://a.example", "title": "A", "cited_text": "so it is"}]},
    ]});
    let (answer, r) = parse_anthropic(&v).unwrap();
    assert_eq!(answer, "It is so.");
    assert_eq!(r, vec![json!({"title": "A", "href": "https://a.example", "body": "so it is"}), json!({"title": "B", "href": "https://b.example", "body": ""})]);
    let failed = json!({"content": [{"type": "web_search_tool_result", "content": {"type": "web_search_tool_result_error", "error_code": "max_uses_exceeded"}}]});
    assert_eq!(parse_anthropic(&failed).unwrap_err().0, "Anthropic search failed (max_uses_exceeded)");
}

#[test]
fn gemini_grounding_chunks_become_results_with_supported_text() {
    let v = json!({"candidates": [{"content": {"parts": [{"text": "Fact one. "}, {"text": "Fact two."}]}, "groundingMetadata": {
        "groundingChunks": [{"web": {"uri": "https://g.example/1", "title": "one.example"}}, {"web": {"uri": "https://g.example/2", "title": "two.example"}}],
        "groundingSupports": [{"segment": {"text": "Fact one."}, "groundingChunkIndices": [0]}, {"segment": {"text": "Fact two."}, "groundingChunkIndices": [0, 1]}],
    }}]});
    let (answer, r) = parse_gemini(&v);
    assert_eq!(answer, "Fact one. Fact two.");
    assert_eq!(r[0], json!({"title": "one.example", "href": "https://g.example/1", "body": "Fact one. Fact two."}));
    assert_eq!(r[1]["body"], "Fact two.");
}

#[tokio::test]
async fn model_search_requests_each_providers_search_tool() {
    let (base, seen) = stub(200, json!({"output": [{"type": "message", "content": [{"type": "output_text", "text": "ok", "annotations": [{"type": "url_citation", "url": "https://a.example", "title": "A"}]}]}]})).await;
    let v = search_at("openai", &base, "sk-1", "gpt-5-mini", &Query::new("q", 5)).await.unwrap();
    assert_eq!(v["answer"], "ok");
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.starts_with("POST /responses ") && req.contains(r#""type":"web_search""#), "{req}");

    let (base, seen) = stub(200, json!({"content": [{"type": "text", "text": "ok"}]})).await;
    search_at("anthropic", &base, "sk-ant", "claude-haiku-4-5", &Query::new("q", 5)).await.unwrap();
    let req = seen.lock().unwrap()[0].clone();
    assert!(req.starts_with("POST /v1/messages ") && req.contains("web_search_20250305") && req.to_ascii_lowercase().contains("x-api-key: sk-ant"), "{req}");

    let (base, seen) = stub(200, json!({"candidates": [{"content": {"parts": [{"text": "ok"}]}}]})).await;
    search_at("googlegenai", &base, "AIza-1", "gemini-2.5-flash", &Query::new("q", 5)).await.unwrap();
    let req = seen.lock().unwrap()[0].clone();
    assert!(
        req.starts_with("POST /models/gemini-2.5-flash:generateContent ") && req.contains("google_search") && !req.lines().next().unwrap().contains("AIza"),
        "the key goes in a header, not the URL: {req}"
    );
}

#[tokio::test]
async fn an_empty_model_answer_is_a_failure_so_fallback_runs() {
    let (base, _) = stub(200, json!({"candidates": []})).await;
    let e = search_at("googlegenai", &base, "k", "gemini-2.5-flash", &Query::new("q", 5)).await.unwrap_err();
    assert_eq!(e.0, "the model's search returned nothing");
}
