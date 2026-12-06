//! The `web_search` tool. Where results come from is a setting
//! (Settings → Web search, `web_search` in `settings.yaml`):
//!
//! - `free`: DuckDuckGo, then Exa's free endpoint ([`crate::web::free_search`]).
//! - `exa` / `firecrawl`: the user's own key ([`keyed`]).
//! - `model`: one request to OpenAI, Anthropic or Gemini with their built-in
//!   search turned on ([`model`]), whatever model the agent itself runs on.
//!
//! A keyed source that fails (no key, bad key, quota, outage) falls back to
//! the free search when `fallback` is on, and the model is told why in one
//! line. Keys never appear in what the model or the log sees: errors are
//! built from status codes, never from request URLs or response bodies.

pub mod keyed;
pub mod model;
#[cfg(test)]
mod tests;

use crate::args::Args;
use crate::web::{free_search, model_json};
use crate::{Tool, ToolContext, ToolOutput, ToolResult};
use appv3_core::runtime_settings::{self as rs, WebSearchSettings, WebSearchSource};
use async_trait::async_trait;
use serde_json::Value;
use std::future::Future;
use std::time::Duration;

/// One search as the model asked for it.
#[derive(Debug, Clone)]
pub struct Query {
    pub text: String,
    pub max: usize,
    pub page: i64,
    pub safesearch: String,
}

impl Query {
    pub fn new(text: impl Into<String>, max: usize) -> Self {
        Self { text: text.into(), max, page: 1, safesearch: "moderate".into() }
    }
    /// APIs without an offset are paged by asking for more and skipping:
    /// (results to request, results to skip), the request capped at `cap`.
    fn window(&self, cap: usize) -> (usize, usize) {
        let skip = (self.page.max(1) as usize - 1).saturating_mul(self.max);
        (skip.saturating_add(self.max).min(cap), skip)
    }
}

/// Why a source gave no results, in words the model and the user can read
/// (e.g. "Exa rejected the API key (HTTP 401)"). Never holds a secret.
#[derive(Debug, Clone, PartialEq)]
pub struct SourceError(pub String);

/// The reason for a non-2xx answer from `name`.
pub(crate) fn http_error(name: &str, status: u16) -> SourceError {
    SourceError(match status {
        401 | 403 => format!("{name} rejected the API key (HTTP {status})"),
        402 => format!("{name} account is out of credits (HTTP 402)"),
        429 => format!("{name} rate limit or quota reached (HTTP 429)"),
        _ => format!("{name} is unavailable (HTTP {status})"),
    })
}

fn http() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(reqwest::Client::new)
}

/// POST a JSON body and read a JSON answer; failures become [`SourceError`]s
/// that never carry the URL (Gemini and some proxies take keys in it).
pub(crate) async fn post_json(name: &str, url: &str, headers: &[(&str, &str)], body: &Value, timeout_s: u64) -> Result<Value, SourceError> {
    let mut req = http().post(url).timeout(Duration::from_secs(timeout_s)).header("content-type", "application/json").body(body.to_string());
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let resp = req.send().await.map_err(|e| SourceError(format!("{name} could not be reached ({})", if e.is_timeout() { "timed out" } else { "network error" })))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(http_error(name, status));
    }
    let text = resp.text().await.map_err(|_| SourceError(format!("{name} answer could not be read")))?;
    serde_json::from_str(&text).map_err(|_| SourceError(format!("{name} sent an answer that is not JSON")))
}

/// One result as every source reports it.
pub(crate) fn hit(title: &str, href: &str, body: &str) -> Value {
    serde_json::json!({"title": title.trim(), "href": href.trim(), "body": body.trim()})
}

/// Display name of a source, for notes and logs.
pub fn source_label(source: WebSearchSource) -> &'static str {
    match source {
        WebSearchSource::Free => "Free search",
        WebSearchSource::Exa => "Exa",
        WebSearchSource::Firecrawl => "Firecrawl",
        WebSearchSource::Model => "Model search",
    }
}

/// Run one keyed or model source. `key` replaces the stored key (the
/// settings page tests a key before saving it). The value is a result list,
/// or for model search `{answer, results}`.
pub async fn run_source(source: WebSearchSource, model_id: Option<&str>, key: Option<&str>, q: &Query) -> Result<Value, SourceError> {
    match source {
        WebSearchSource::Free => Ok(serde_json::from_str(&free_search(&q.text, q.max, q.page, &q.safesearch).await).unwrap_or(Value::Array(vec![]))),
        WebSearchSource::Exa => keyed::exa(&keyed::Service::EXA.base(), &keyed::Service::EXA.key(key)?, q).await.map(Value::Array),
        WebSearchSource::Firecrawl => keyed::firecrawl(&keyed::Service::FIRECRAWL.base(), &keyed::Service::FIRECRAWL.key(key)?, q).await.map(Value::Array),
        WebSearchSource::Model => match model_id.map(str::trim).filter(|m| !m.is_empty()) {
            Some(m) => model::search(m, q).await,
            None => Err(SourceError("no model is chosen for model search".into())),
        },
    }
}

/// How many results a source value holds.
pub fn result_count(v: &Value) -> usize {
    match v {
        Value::Array(a) => a.len(),
        Value::Object(o) => o.get("results").and_then(Value::as_array).map_or(0, Vec::len),
        _ => 0,
    }
}

/// What the model sees for a source's outcome: the results, or — when the
/// source failed — the free search's results under a one-line note (or the
/// failure alone when fallback is off).
pub(crate) async fn compose<F: Future<Output = String>>(label: &str, outcome: Result<Value, SourceError>, fallback: bool, free: impl FnOnce() -> F) -> String {
    match outcome {
        Ok(v) if result_count(&v) == 0 && v.get("answer").and_then(Value::as_str).is_none_or(str::is_empty) => "No result found".into(),
        Ok(v) => model_json(&v),
        Err(SourceError(reason)) => {
            tracing::warn!("web_search_source_failed source={} fallback={} reason={}", label, fallback, reason);
            if fallback {
                format!("Note: {reason}; used the free search instead.\n{}", free().await)
            } else {
                format!("Web search failed: {reason}.")
            }
        }
    }
}

/// One `web_search` call under `cfg`.
pub async fn search(cfg: &WebSearchSettings, q: &Query) -> String {
    let source = cfg.source();
    if source == WebSearchSource::Free {
        return free_search(&q.text, q.max, q.page, &q.safesearch).await;
    }
    let outcome = run_source(source, cfg.model.as_deref(), None, q).await;
    compose(source_label(source), outcome, cfg.fallback, || free_search(&q.text, q.max, q.page, &q.safesearch)).await
}

pub struct WebSearchTool;

#[async_trait]
impl Tool for WebSearchTool {
    fn name(&self) -> &str {
        "web_search"
    }
    async fn run(&self, _ctx: &ToolContext, args: Value) -> ToolResult {
        let mut a = Args::new("web_search", &args);
        let text = a.req_str(&["query", "q", "search_query"]);
        let max = a.opt_int(&["max_results"], Some(1), Some(20)).unwrap_or(5) as usize;
        let page = a.opt_int(&["page"], Some(1), None).unwrap_or(1);
        let safesearch = a.literal(&["safesearch"], &["on", "moderate", "off"], "moderate");
        a.finish()?;
        let cfg = tokio::task::spawn_blocking(rs::web_search_settings).await.unwrap_or_default();
        Ok(ToolOutput::Text(search(&cfg, &Query { text, max, page, safesearch }).await))
    }
}
