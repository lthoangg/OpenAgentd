//! Built-in web search for the OpenAI-shaped providers: the Responses
//! `web_search` tool (OpenAI, Codex, xAI, Grok Build) and OpenRouter's `web`
//! plugin.

use super::{OpenAiProvider, ResponsesHandler};
use crate::sse;
use crate::types::*;
use crate::web_search::{self as ws, WebSearchAnswer};
use futures::StreamExt;
use serde_json::{json, Value};
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(120);

pub(super) async fn run(p: &OpenAiProvider, query: &str, max: usize) -> ProviderResult<WebSearchAnswer> {
    match p.provider_name.as_deref() {
        Some("openai" | "codex" | "xai" | "grok") => responses(&p.responses, &p.client, query, max).await,
        Some("openrouter") => openrouter(p, query, max).await,
        other => Err(ws::unsupported(other)),
    }
}

/// The Responses request body. Codex only streams, takes the instructions
/// apart from the input, and searches reliably only when the tool is forced.
pub(super) fn responses_body(model: &str, query: &str, codex: bool) -> Value {
    let mut body = json!({
        "model": model,
        "tools": [{"type": "web_search"}],
        "include": ["web_search_call.action.sources"],
        "store": false,
    });
    if codex {
        body["instructions"] = json!(ws::INSTRUCTIONS);
        body["input"] = json!([{"type": "message", "role": "user", "content": [{"type": "input_text", "text": format!("Query: {query}")}]}]);
        body["tool_choice"] = json!({"type": "web_search"});
        body["stream"] = json!(true);
    } else {
        body["input"] = json!(ws::prompt(query));
        body["max_output_tokens"] = json!(ws::MAX_OUTPUT_TOKENS);
    }
    body
}

async fn responses(h: &ResponsesHandler, client: &reqwest::Client, query: &str, max: usize) -> ProviderResult<WebSearchAnswer> {
    let codex = h.codex().is_some();
    let body = responses_body(&h.model, query, codex);
    let req = h.request(client, &body, &Kwargs::new());
    if !codex {
        let resp = sse::send_checked(req.timeout(TIMEOUT), "openai_web_search").await?;
        let data: Value = resp.json().await.map_err(ProviderError::from_reqwest)?;
        let (answer, results) = ws::parse_responses(&data);
        return ws::finish(answer, results, max);
    }
    let resp = sse::send_stream(req, Some(TIMEOUT), "codex_web_search").await?;
    let mut output = vec![];
    let lines = sse::lines_idle(resp, Some(TIMEOUT));
    futures::pin_mut!(lines);
    while let Some(line) = lines.next().await {
        let line = line?;
        let Some(data) = sse::data(line.trim()) else { continue };
        if data == "[DONE]" {
            break;
        }
        let Ok(event) = serde_json::from_str::<Value>(data) else { continue };
        output.extend(collect_event(&event)?);
    }
    let (answer, results) = ws::parse_responses(&json!({ "output": output }));
    ws::finish(answer, results, max)
}

/// The finished output item a streamed event carries; a failed response is
/// an error.
pub(super) fn collect_event(event: &Value) -> ProviderResult<Option<Value>> {
    match event.get("type").and_then(Value::as_str).unwrap_or("") {
        "response.output_item.done" => Ok(event.get("item").cloned()),
        "response.failed" | "error" => {
            let msg = event.pointer("/response/error/message").or_else(|| event.pointer("/error/message")).or_else(|| event.get("message")).and_then(Value::as_str);
            Err(ProviderError::Other(format!("the search failed ({})", msg.unwrap_or("no reason given"))))
        }
        _ => Ok(None),
    }
}

/// OpenRouter: any model, with the `web` plugin (billed by OpenRouter).
async fn openrouter(p: &OpenAiProvider, query: &str, max: usize) -> ProviderResult<WebSearchAnswer> {
    let body = json!({
        "model": p.model,
        "messages": [{"role": "user", "content": ws::prompt(query)}],
        "plugins": [{"id": "web", "max_results": max.clamp(1, 10)}],
        "max_tokens": ws::MAX_OUTPUT_TOKENS,
    });
    let req = p.completions.request(&p.client, &body, &Kwargs::new());
    let resp = sse::send_checked(req.timeout(TIMEOUT), "openrouter_web_search").await?;
    let data: Value = resp.json().await.map_err(ProviderError::from_reqwest)?;
    let (answer, results) = ws::parse_chat_annotations(&data);
    ws::finish(answer, results, max)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_forces_the_search_tool_and_streams() {
        let b = responses_body("gpt-5.4-mini", "rust release", true);
        assert_eq!(b["tool_choice"], json!({"type": "web_search"}));
        assert_eq!(b["stream"], true);
        assert_eq!(b["input"][0]["content"][0]["text"], "Query: rust release");
        assert!(b.get("max_output_tokens").is_none(), "Codex rejects max_output_tokens");
        let b = responses_body("gpt-5-mini", "q", false);
        assert!(b.get("tool_choice").is_none() && b.get("stream").is_none());
        assert_eq!(b["tools"], json!([{"type": "web_search"}]));
    }

    #[test]
    fn streamed_items_are_collected_and_failures_end_the_search() {
        let done = json!({"type": "response.output_item.done", "item": {"type": "web_search_call"}});
        assert_eq!(collect_event(&done).unwrap(), Some(json!({"type": "web_search_call"})));
        assert_eq!(collect_event(&json!({"type": "response.output_text.delta"})).unwrap(), None);
        let failed = json!({"type": "response.failed", "response": {"error": {"message": "quota"}}});
        assert_eq!(collect_event(&failed).unwrap_err().to_string(), "the search failed (quota)");
    }
}
