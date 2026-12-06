//! Search through a model: one request to a provider with its built-in web
//! search turned on, using the key already saved in Settings → Models. The
//! answer comes back as `{answer, results}`, the results being the pages the
//! provider searched or cited.
//!
//! - OpenAI: Responses API, `web_search` tool, `url_citation` annotations
//!   and the search call's sources.
//! - Anthropic: Messages API, `web_search_20250305` server tool.
//! - Gemini: `generateContent` with `google_search` grounding.

use super::{hit, post_json, Query, SourceError};
use appv3_core::credentials;
use serde_json::{json, Value};

/// Providers with built-in search: (provider id, label, key name).
pub const PROVIDERS: [(&str, &str, &str); 3] =
    [("openai", "OpenAI", "OPENAI_API_KEY"), ("anthropic", "Anthropic", "ANTHROPIC_API_KEY"), ("googlegenai", "Gemini", "GOOGLE_API_KEY")];

/// Output budget: room for reasoning models to think, while the prompt asks
/// for a short answer.
const MAX_OUTPUT_TOKENS: u32 = 4096;
const TIMEOUT_S: u64 = 90;

fn prompt(q: &Query) -> String {
    format!("Search the web for the query below. Answer it briefly (at most 120 words) from what you find, and cite the pages you used.\n\nQuery: {}", q.text)
}

/// Split `<provider>:<model>` and check the provider has built-in search.
pub fn parse_model(model: &str) -> Result<(&'static str, &'static str, &'static str, &str), SourceError> {
    let (pid, name) = model
        .split_once(':')
        .map(|(p, m)| (p.trim(), m.trim()))
        .filter(|(_, m)| !m.is_empty())
        .ok_or_else(|| SourceError(format!("'{model}' is not a <provider>:<model> name")))?;
    let (id, label, key) = PROVIDERS
        .into_iter()
        .find(|(id, _, _)| *id == pid)
        .ok_or_else(|| SourceError(format!("provider '{pid}' has no built-in web search here (use OpenAI, Anthropic or Gemini)")))?;
    Ok((id, label, key, name))
}

/// Search with `model` (`<provider>:<model>`).
pub async fn search(model: &str, q: &Query) -> Result<Value, SourceError> {
    let (pid, label, key_name, name) = parse_model(model)?;
    let key = credentials::lookup(Some(pid), key_name);
    if key.trim().is_empty() {
        return Err(SourceError(format!("no {label} API key is set in Settings → Models")));
    }
    let base = default_base(pid);
    search_at(pid, &base, key.trim(), name, q).await
}

fn default_base(pid: &str) -> String {
    match pid {
        "openai" => appv3_providers::openai::API_BASE_URL.to_string(),
        "anthropic" => {
            let b = credentials::lookup(Some("anthropic"), "ANTHROPIC_BASE_URL");
            if b.trim().is_empty() {
                appv3_providers::anthropic::ANTHROPIC_API_BASE.to_string()
            } else {
                b.trim().trim_end_matches('/').to_string()
            }
        }
        _ => appv3_providers::google::API_BASE_URL.to_string(),
    }
}

/// [`search`] against `base` (tests point it at a local stand-in).
pub async fn search_at(pid: &str, base: &str, key: &str, name: &str, q: &Query) -> Result<Value, SourceError> {
    let (answer, mut results) = match pid {
        "openai" => {
            let body = json!({"model": name, "input": prompt(q), "tools": [{"type": "web_search"}], "include": ["web_search_call.action.sources"], "max_output_tokens": MAX_OUTPUT_TOKENS});
            let auth = format!("Bearer {key}");
            parse_openai(&post_json("OpenAI", &format!("{base}/responses"), &[("authorization", &auth)], &body, TIMEOUT_S).await?)
        }
        "anthropic" => {
            let body = json!({
                "model": name, "max_tokens": MAX_OUTPUT_TOKENS,
                "messages": [{"role": "user", "content": prompt(q)}],
                "tools": [{"type": "web_search_20250305", "name": "web_search", "max_uses": 2}],
            });
            parse_anthropic(&post_json("Anthropic", &format!("{base}/v1/messages"), &[("x-api-key", key), ("anthropic-version", "2023-06-01")], &body, TIMEOUT_S).await?)?
        }
        _ => {
            let body = json!({"contents": [{"role": "user", "parts": [{"text": prompt(q)}]}], "tools": [{"google_search": {}}], "generationConfig": {"maxOutputTokens": MAX_OUTPUT_TOKENS}});
            let model = name.trim_start_matches("models/");
            parse_gemini(&post_json("Gemini", &format!("{base}/models/{model}:generateContent"), &[("x-goog-api-key", key)], &body, TIMEOUT_S).await?)
        }
    };
    results.truncate(q.max);
    if answer.trim().is_empty() && results.is_empty() {
        return Err(SourceError("the model's search returned nothing".into()));
    }
    Ok(json!({"answer": answer.trim(), "results": results}))
}

/// Add a result unless its URL is already listed.
fn push_unique(out: &mut Vec<Value>, title: &str, url: &str, body: &str) {
    if url.is_empty() || out.iter().any(|r| r["href"] == url) {
        return;
    }
    out.push(hit(title, url, body));
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}

fn arr<'a>(v: &'a Value, k: &str) -> impl Iterator<Item = &'a Value> {
    v.get(k).and_then(Value::as_array).into_iter().flatten()
}

pub(crate) fn parse_openai(v: &Value) -> (String, Vec<Value>) {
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
        push_unique(&mut cited, s(&r, "title"), s(&r, "href"), "");
    }
    (answer, cited)
}

pub(crate) fn parse_anthropic(v: &Value) -> Result<(String, Vec<Value>), SourceError> {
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
            return Err(SourceError(format!("Anthropic search failed ({code})")));
        }
    }
    for r in searched {
        push_unique(&mut cited, s(&r, "title"), s(&r, "href"), "");
    }
    Ok((answer, cited))
}

pub(crate) fn parse_gemini(v: &Value) -> (String, Vec<Value>) {
    let Some(cand) = arr(v, "candidates").next() else { return (String::new(), vec![]) };
    let answer: String = cand.get("content").map(|c| arr(c, "parts").map(|p| s(p, "text")).collect()).unwrap_or_default();
    let meta = cand.get("groundingMetadata").cloned().unwrap_or(Value::Null);
    let chunks: Vec<&Value> = arr(&meta, "groundingChunks").collect();
    // The answer's sentences each chunk supports, as that result's snippet.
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
