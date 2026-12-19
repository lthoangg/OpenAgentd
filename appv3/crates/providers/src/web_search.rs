//! A provider's built-in web search, run once for the `web_search` tool.
//!
//! Each provider that has one sends a single request with its own search
//! turned on. That request goes through the same provider object as chat,
//! so OAuth logins, refresh and pooled credentials work as they do for chat.
//!
//! - OpenAI / Codex / xAI / Grok Build: Responses API, `web_search` tool.
//!   Codex only streams and searches reliably only when the tool is forced.
//! - Anthropic (and plugins on the Anthropic base): `web_search_20250305`.
//! - Gemini / Vertex: `google_search` grounding.
//! - OpenRouter: the `web` plugin on Chat Completions.
//!
//! Results are the pages the provider cited first, then the ones it
//! searched; when it reports neither, links in the answer's Markdown.

use crate::types::{ProviderError, ProviderResult};
use serde_json::Value;

/// Output budget: room for reasoning models to think, while the prompt asks
/// for a short answer.
pub const MAX_OUTPUT_TOKENS: u32 = 4096;

/// What the model is asked to do with the query.
pub const INSTRUCTIONS: &str = "Search the web for the query. Answer it briefly (at most 120 words) from what you find, and cite the pages you used.";

/// One page a search found or cited.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SearchHit {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

/// A built-in search's outcome: the model's short answer and its pages.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct WebSearchAnswer {
    pub answer: String,
    pub results: Vec<SearchHit>,
}

/// The whole prompt, for APIs without a separate instructions field.
pub fn prompt(query: &str) -> String {
    format!("{INSTRUCTIONS}\n\nQuery: {query}")
}

/// The error for a provider without built-in search.
pub fn unsupported(provider: Option<&str>) -> ProviderError {
    ProviderError::Invalid(format!("{} has no built-in web search", provider.filter(|p| !p.is_empty()).unwrap_or("this provider")))
}

/// The answer, its pages cut to `max`; an answer with neither text nor pages
/// is an error so the next search source runs.
pub fn finish(answer: String, mut results: Vec<SearchHit>, max: usize) -> ProviderResult<WebSearchAnswer> {
    if results.is_empty() {
        for (title, url) in markdown_links(&answer) {
            push_unique(&mut results, &title, &url, "");
        }
    }
    results.truncate(max.max(1));
    let answer = answer.trim().to_string();
    if answer.is_empty() && results.is_empty() {
        return Err(ProviderError::Other("the model's search returned nothing".into()));
    }
    Ok(WebSearchAnswer { answer, results })
}

/// Add a page unless its URL is already listed. A missing title, or one that
/// is only a footnote number (xAI's citations), becomes the page's host.
fn push_unique(out: &mut Vec<SearchHit>, title: &str, url: &str, snippet: &str) {
    let url = url.trim();
    if url.is_empty() || out.iter().any(|r| r.url == url) {
        return;
    }
    let title = title.trim();
    let title = if title.chars().all(|c| c.is_ascii_digit()) { host(url) } else { title };
    out.push(SearchHit { title: title.into(), url: url.into(), snippet: snippet.trim().into() });
}

fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, r)| r);
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    host.strip_prefix("www.").unwrap_or(host)
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

fn arr<'a>(v: &'a Value, k: &str) -> impl Iterator<Item = &'a Value> {
    v.get(k).and_then(Value::as_array).into_iter().flatten()
}

/// `[title](https://…)` links in Markdown text, in order.
pub fn markdown_links(text: &str) -> Vec<(String, String)> {
    let mut out = vec![];
    let mut rest = text;
    while let Some(i) = rest.find("](http") {
        let title = rest[..i].rsplit('[').next().unwrap_or("").to_string();
        let tail = &rest[i + 2..];
        let end = tail.find([')', ' ', '\n']).unwrap_or(tail.len());
        out.push((title, tail[..end].to_string()));
        rest = &tail[end..];
    }
    out
}

/// A Responses API answer (`output[]`): text, cited pages, then searched ones.
pub fn parse_responses(v: &Value) -> (String, Vec<SearchHit>) {
    let (mut answer, mut cited, mut searched) = (String::new(), vec![], vec![]);
    for item in arr(v, "output") {
        match s(item, "type") {
            "message" => {
                for c in arr(item, "content").filter(|c| s(c, "type") == "output_text") {
                    answer.push_str(s(c, "text"));
                    for a in arr(c, "annotations").filter(|a| s(a, "type") == "url_citation") {
                        push_unique(&mut cited, s(a, "title"), s(a, "url"), "");
                    }
                }
            }
            "web_search_call" => {
                for src in item.get("action").map(|a| arr(a, "sources")).into_iter().flatten() {
                    push_unique(&mut searched, s(src, "title"), s(src, "url"), "");
                }
            }
            _ => {}
        }
    }
    for r in searched {
        push_unique(&mut cited, &r.title, &r.url, "");
    }
    (answer, cited)
}

/// A Messages API answer; a search that failed outright is an error.
pub fn parse_anthropic(v: &Value) -> ProviderResult<(String, Vec<SearchHit>)> {
    let (mut answer, mut cited, mut searched, mut error) = (String::new(), vec![], vec![], None);
    for block in arr(v, "content") {
        match s(block, "type") {
            "text" => {
                answer.push_str(s(block, "text"));
                for c in arr(block, "citations").filter(|c| s(c, "type") == "web_search_result_location") {
                    push_unique(&mut cited, s(c, "title"), s(c, "url"), s(c, "cited_text"));
                }
            }
            "web_search_tool_result" => match block.get("content") {
                Some(Value::Array(items)) => {
                    for r in items.iter().filter(|r| s(r, "type") == "web_search_result") {
                        push_unique(&mut searched, s(r, "title"), s(r, "url"), "");
                    }
                }
                Some(e) => error = Some(s(e, "error_code").to_string()),
                None => {}
            },
            _ => {}
        }
    }
    if answer.trim().is_empty() && cited.is_empty() && searched.is_empty() {
        if let Some(code) = error {
            return Err(ProviderError::Other(format!("the search failed ({code})")));
        }
    }
    for r in searched {
        push_unique(&mut cited, &r.title, &r.url, "");
    }
    Ok((answer, cited))
}

/// A `generateContent` answer with grounding: each page carries the
/// answer's sentences it supports.
pub fn parse_gemini(v: &Value) -> (String, Vec<SearchHit>) {
    let Some(cand) = arr(v, "candidates").next() else { return (String::new(), vec![]) };
    let answer: String = cand.get("content").map(|c| arr(c, "parts").map(|p| s(p, "text")).collect()).unwrap_or_default();
    let meta = cand.get("groundingMetadata").cloned().unwrap_or(Value::Null);
    let chunks: Vec<&Value> = arr(&meta, "groundingChunks").collect();
    let mut snippets: Vec<Vec<&str>> = vec![vec![]; chunks.len()];
    for sup in arr(&meta, "groundingSupports") {
        let text = sup.get("segment").map(|g| s(g, "text")).unwrap_or("");
        for i in arr(sup, "groundingChunkIndices").filter_map(Value::as_u64) {
            if let Some(list) = snippets.get_mut(i as usize) {
                if !text.is_empty() && !list.contains(&text) {
                    list.push(text);
                }
            }
        }
    }
    let mut out = vec![];
    for (i, c) in chunks.iter().enumerate() {
        if let Some(w) = c.get("web") {
            push_unique(&mut out, s(w, "title"), s(w, "uri"), &snippets[i].join(" "));
        }
    }
    (answer, out)
}

/// A Chat Completions answer with `url_citation` annotations (OpenRouter's
/// `web` plugin).
pub fn parse_chat_annotations(v: &Value) -> (String, Vec<SearchHit>) {
    let Some(msg) = arr(v, "choices").next().and_then(|c| c.get("message")) else { return (String::new(), vec![]) };
    let mut out = vec![];
    for a in arr(msg, "annotations").filter(|a| s(a, "type") == "url_citation") {
        let c = a.get("url_citation").unwrap_or(a);
        push_unique(&mut out, s(c, "title"), s(c, "url"), s(c, "content"));
    }
    (s(msg, "content").to_string(), out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn urls(r: &[SearchHit]) -> Vec<&str> {
        r.iter().map(|h| h.url.as_str()).collect()
    }

    #[test]
    fn responses_answers_list_cited_then_searched_pages() {
        let v = json!({"output": [
            {"type": "web_search_call", "action": {"type": "search", "sources": [{"type": "url", "url": "https://b.example"}, {"type": "url", "url": "https://a.example"}]}},
            {"type": "message", "content": [{"type": "output_text", "text": "Answer.", "annotations": [{"type": "url_citation", "url": "https://a.example", "title": "A"}]}]},
        ]});
        let (answer, r) = parse_responses(&v);
        assert_eq!(answer, "Answer.");
        assert_eq!(urls(&r), ["https://a.example", "https://b.example"]);
        assert_eq!(r[1].title, "b.example", "an untitled page is named by its host");
    }

    /// Grok titles a citation with its footnote number.
    #[test]
    fn footnote_number_titles_become_the_host() {
        let v = json!({"output": [{"type": "message", "content": [{"type": "output_text", "text": "Yes [[1]](https://www.crates.io/crates/tokio).", "annotations": [
            {"type": "url_citation", "url": "https://www.crates.io/crates/tokio", "title": "1"},
        ]}]}]});
        assert_eq!(parse_responses(&v).1[0].title, "crates.io");
    }

    /// Codex can answer with sources only as Markdown links in its text.
    #[test]
    fn markdown_links_are_the_pages_when_nothing_else_is_reported() {
        let text = "Rust 1.100.1 is out. ([blog.rust-lang.org](https://blog.rust-lang.org/x/?utm_source=openai)) See [notes](https://n.example).";
        let a = finish(text.into(), vec![], 5).unwrap();
        assert_eq!(urls(&a.results), ["https://blog.rust-lang.org/x/?utm_source=openai", "https://n.example"]);
        assert_eq!(a.results[0].title, "blog.rust-lang.org");
        assert!(finish("  ".into(), vec![], 5).is_err(), "an empty answer lets the next source run");
    }

    #[test]
    fn anthropic_answers_keep_cited_text_and_report_search_errors() {
        let v = json!({"content": [
            {"type": "web_search_tool_result", "content": [{"type": "web_search_result", "url": "https://b.example", "title": "B"}]},
            {"type": "text", "text": "It is so.", "citations": [{"type": "web_search_result_location", "url": "https://a.example", "title": "A", "cited_text": "so it is"}]},
        ]});
        let (answer, r) = parse_anthropic(&v).unwrap();
        assert_eq!(answer, "It is so.");
        assert_eq!(r[0], SearchHit { title: "A".into(), url: "https://a.example".into(), snippet: "so it is".into() });
        assert_eq!(r[1].url, "https://b.example");
        let failed = json!({"content": [{"type": "web_search_tool_result", "content": {"type": "web_search_tool_result_error", "error_code": "max_uses_exceeded"}}]});
        assert_eq!(parse_anthropic(&failed).unwrap_err().to_string(), "the search failed (max_uses_exceeded)");
    }

    #[test]
    fn gemini_grounding_chunks_become_results_with_supported_text() {
        let v = json!({"candidates": [{"content": {"parts": [{"text": "Fact one. "}, {"text": "Fact two."}]}, "groundingMetadata": {
            "groundingChunks": [{"web": {"uri": "https://g.example/1", "title": "one.example"}}, {"web": {"uri": "https://g.example/2", "title": "two.example"}}],
            "groundingSupports": [{"segment": {"text": "Fact one."}, "groundingChunkIndices": [0]}, {"segment": {"text": "Fact two."}, "groundingChunkIndices": [0, 1]}],
        }}]});
        let (answer, r) = parse_gemini(&v);
        assert_eq!(answer, "Fact one. Fact two.");
        assert_eq!(r[0].snippet, "Fact one. Fact two.");
        assert_eq!(r[1].snippet, "Fact two.");
    }

    #[test]
    fn openrouter_citations_are_read_from_annotations() {
        let v = json!({"choices": [{"message": {"content": "Yes.", "annotations": [{"type": "url_citation", "url_citation": {"url": "https://o.example", "title": "O", "content": "snippet"}}]}}]});
        let (answer, r) = parse_chat_annotations(&v);
        assert_eq!(answer, "Yes.");
        assert_eq!(r, vec![SearchHit { title: "O".into(), url: "https://o.example".into(), snippet: "snippet".into() }]);
    }
}
