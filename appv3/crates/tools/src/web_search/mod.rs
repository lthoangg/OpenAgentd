//! The `web` tool's search half. Where results come from is an ordered list of
//! sources (Settings → Web search, `web_search.order` in `settings.yaml`),
//! tried top to bottom:
//!
//! - `free`: DuckDuckGo, then Exa's free endpoint ([`crate::web::free_search`]).
//! - `exa` / `firecrawl` / `treg`: the user's own key ([`keyed`]).
//! - a model provider id (`codex`, `anthropic`, a plugin, …): that
//!   provider's built-in search through the user's own login ([`model`]).
//!
//! A source that fails (no key, bad key, quota, outage) hands the search to
//! the next one, and the model is told why in one line. A source out of
//! quota is skipped for its retry interval or [`QUOTA_COOLDOWN`]; one whose key was rejected until
//! that key changes. An empty result is an answer and ends the search.
//! Keys never appear in what the model or the log sees: errors are built
//! from status codes, never from request URLs or response bodies.

pub mod keyed;
pub mod model;
#[cfg(test)]
mod tests;

use crate::args::Args;
use crate::web::{free_search, model_json};
use crate::{ToolOutput, ToolResult};
use appv3_core::runtime_settings::{self as rs, WebSearchSettings};
use async_trait::async_trait;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// How long a source that ran out of quota is skipped.
pub const QUOTA_COOLDOWN: Duration = Duration::from_secs(600);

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

/// What kind of failure a source had, which decides how long it is skipped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailKind {
    /// Out of credits or rate limited: skipped for [`QUOTA_COOLDOWN`].
    Quota,
    /// A rate limit with an explicit Retry-After interval.
    RetryAfter(Duration),
    /// The key or login was rejected: skipped until the key changes.
    Auth,
    /// Anything else: tried again on the next search.
    Other,
}

/// Why a source gave no results, in words the model and the user can read
/// (e.g. "Exa rejected the API key (HTTP 401)"). Never holds a secret.
#[derive(Debug, Clone, PartialEq)]
pub struct SourceError(pub String, pub FailKind);

impl SourceError {
    fn retry_after(mut self, header: Option<&str>) -> Self {
        if let Some(seconds) = header.and_then(|s| s.trim().parse::<u64>().ok()).filter(|&s| s > 0) {
            self.1 = FailKind::RetryAfter(Duration::from_secs(seconds.min(86_400)));
        }
        self
    }

    pub fn other(reason: impl Into<String>) -> Self {
        Self(reason.into(), FailKind::Other)
    }
}

/// The reason for a non-2xx answer from `name`.
pub(crate) fn http_error(name: &str, status: u16) -> SourceError {
    match status {
        401 | 403 => SourceError(format!("{name} rejected the API key (HTTP {status})"), FailKind::Auth),
        402 => SourceError(format!("{name} account is out of credits (HTTP 402)"), FailKind::Quota),
        429 => SourceError(format!("{name} rate limit or quota reached (HTTP 429)"), FailKind::Quota),
        _ => SourceError::other(format!("{name} is unavailable (HTTP {status})")),
    }
}

fn http() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| appv3_providers::http::client_builder().build().expect("http client"))
}

/// A client that never follows a redirect: the request's key header must not
/// travel to a host the configured base URL did not name.
fn http_no_redirect() -> &'static reqwest::Client {
    static C: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    C.get_or_init(|| appv3_providers::http::client_builder().redirect(reqwest::redirect::Policy::none()).build().expect("http client"))
}

/// POST a JSON body and read a JSON answer; failures become [`SourceError`]s
/// that never carry the URL (some proxies take keys in it).
pub(crate) async fn post_json(name: &str, url: &str, headers: &[(&str, &str)], body: &Value, timeout_s: u64) -> Result<Value, SourceError> {
    post_json_on(http(), name, url, headers, body, timeout_s, None).await
}

/// [`post_json`] with redirects refused: a 3xx is an error. `ceiling`, when
/// given, is the USD cap the request set; a 402 naming `route_max_cost` then
/// reads as that cap rather than an empty account.
pub(crate) async fn post_json_no_redirect(name: &str, url: &str, headers: &[(&str, &str)], body: &Value, timeout_s: u64, ceiling: Option<&str>) -> Result<Value, SourceError> {
    post_json_on(http_no_redirect(), name, url, headers, body, timeout_s, ceiling).await
}

async fn post_json_on(
    client: &reqwest::Client,
    name: &str,
    url: &str,
    headers: &[(&str, &str)],
    body: &Value,
    timeout_s: u64,
    ceiling: Option<&str>,
) -> Result<Value, SourceError> {
    let mut req = client.post(url).timeout(Duration::from_secs(timeout_s)).header("content-type", "application/json").body(body.to_string());
    for (k, v) in headers {
        req = req.header(*k, *v);
    }
    let resp = req.send().await.map_err(|e| SourceError::other(format!("{name} could not be reached ({})", if e.is_timeout() { "timed out" } else { "network error" })))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        if (300..400).contains(&status) {
            return Err(SourceError::other(format!("{name} redirected the request (HTTP {status})")));
        }
        if status == 429 {
            return Err(http_error(name, status).retry_after(resp.headers().get("retry-after").and_then(|h| h.to_str().ok())));
        }
        // Only a capped request's 402 reads its body: any other failure keeps
        // its status as the reason, even when the error body cannot be read.
        if let (402, Some(cap)) = (status, ceiling) {
            let body = resp.json::<Value>().await.unwrap_or_default();
            if body.get("error").and_then(Value::as_str) == Some("route_max_cost") {
                return Err(SourceError::other(format!("{name} would cost more than the ${cap} ceiling for one search")));
            }
        }
        return Err(http_error(name, status));
    }
    let text = resp.text().await.map_err(|_| SourceError::other(format!("{name} answer could not be read")))?;
    serde_json::from_str(&text).map_err(|_| SourceError::other(format!("{name} sent an answer that is not JSON")))
}

/// One result as every source reports it.
pub(crate) fn hit(title: &str, href: &str, body: &str) -> Value {
    serde_json::json!({"title": title.trim(), "href": href.trim(), "body": body.trim()})
}

/// Display name of a source, for notes, logs and the settings page.
pub fn source_label(id: &str) -> String {
    match id {
        "free" => "Free search".into(),
        "exa" => "Exa".into(),
        "firecrawl" => "Firecrawl".into(),
        "treg" => "treg".into(),
        other => model::label(other),
    }
}

/// Whether `id` names a source this build knows.
pub fn is_known_source(id: &str) -> bool {
    matches!(id, "free" | "exa" | "firecrawl" | "treg") || model::can_search(id)
}

/// Run one source, without fallback. `key` replaces the stored key and
/// `model` the chosen model (the settings page tests them before saving).
/// The value is a result list, or for a model search `{answer, results}`.
pub async fn run_source(id: &str, model_id: Option<&str>, key: Option<&str>, q: &Query) -> Result<Value, SourceError> {
    match id {
        "free" => {
            let text = free_search(&q.text, q.max, q.page, &q.safesearch).await;
            if let Some(e) = text.strip_prefix("Error: ") {
                return Err(SourceError::other(format!("Free search failed ({e})")));
            }
            Ok(serde_json::from_str(&text).unwrap_or(Value::Array(vec![])))
        }
        "exa" => keyed::exa(&keyed::Service::EXA.base(), &keyed::Service::EXA.key(key)?, q).await.map(Value::Array),
        "firecrawl" => keyed::firecrawl(&keyed::Service::FIRECRAWL.base(), &keyed::Service::FIRECRAWL.key(key)?, q).await.map(Value::Array),
        "treg" => keyed::treg(&keyed::Service::TREG.base(), &keyed::Service::TREG.key(key)?, q).await.map(Value::Array),
        other if model::can_search(other) => model::search(other, model_id, q).await,
        other => Err(SourceError::other(format!("'{other}' is not a web search source here"))),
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

/// What the model sees for a source's value.
fn render(v: &Value) -> String {
    if result_count(v) == 0 && v.get("answer").and_then(Value::as_str).is_none_or(str::is_empty) {
        "No result found".into()
    } else {
        model_json(v)
    }
}

/// Where the router gets results (the live sources, or stand-ins in tests).
#[async_trait]
pub trait Sources: Send + Sync {
    /// One search through source `id`: the text the model sees.
    async fn run(&self, id: &str, q: &Query) -> Result<String, SourceError>;
    /// A fingerprint of the key source `id` uses now (keyed sources only), so
    /// a source whose key was rejected is tried again once the key changes.
    fn key_fingerprint(&self, _id: &str) -> Option<u64> {
        None
    }
}

/// The real sources under the saved settings.
pub struct LiveSources<'a> {
    pub settings: &'a WebSearchSettings,
}

#[async_trait]
impl Sources for LiveSources<'_> {
    async fn run(&self, id: &str, q: &Query) -> Result<String, SourceError> {
        if id == "free" {
            // The free search's own text, as before the ordered list.
            let text = free_search(&q.text, q.max, q.page, &q.safesearch).await;
            return match text.strip_prefix("Error: ") {
                Some(e) => Err(SourceError::other(format!("Free search failed ({e})"))),
                None => Ok(text),
            };
        }
        run_source(id, self.settings.models.get(id).map(String::as_str), None, q).await.map(|v| render(&v))
    }
    fn key_fingerprint(&self, id: &str) -> Option<u64> {
        key_fingerprint(id)
    }
}

/// A fingerprint of the key keyed source `id` uses now (in memory only).
pub fn key_fingerprint(id: &str) -> Option<u64> {
    use std::hash::{Hash, Hasher};
    let key = keyed::Service::by_provider(id)?.stored_key();
    let mut h = std::collections::hash_map::DefaultHasher::new();
    key.trim().hash(&mut h);
    Some(h.finish())
}

/// Why a source is being skipped.
#[derive(Debug, Clone)]
struct Cooling {
    reason: String,
    /// Skipped until then (quota and other timed cooldowns).
    until: Option<Instant>,
    /// Skipped while the source's key has this fingerprint.
    key: Option<u64>,
}

/// Sources skipped after a quota or key failure, in memory.
#[derive(Default)]
pub struct Cooldowns(Mutex<HashMap<String, Cooling>>);

/// A cooling source as the settings page shows it.
#[derive(Debug, Clone, PartialEq)]
pub struct CoolingInfo {
    pub reason: String,
    /// Seconds left; `None` while it waits for a new key.
    pub retry_in_s: Option<u64>,
}

impl Cooldowns {
    /// The process-wide cooldowns the tool uses.
    pub fn global() -> &'static Cooldowns {
        static C: std::sync::OnceLock<Cooldowns> = std::sync::OnceLock::new();
        C.get_or_init(Cooldowns::default)
    }

    fn mark(&self, id: &str, e: &SourceError, key: Option<u64>) {
        let cooling = match e.1 {
            FailKind::RetryAfter(delay) => Cooling { reason: e.0.clone(), until: Some(Instant::now() + delay), key: None },
            FailKind::Quota => Cooling { reason: e.0.clone(), until: Some(Instant::now() + QUOTA_COOLDOWN), key: None },
            // A rejected key waits for a new key; a rejected login (no key
            // to watch) waits like a quota.
            FailKind::Auth if key.is_some() => Cooling { reason: e.0.clone(), until: None, key },
            FailKind::Auth => Cooling { reason: e.0.clone(), until: Some(Instant::now() + QUOTA_COOLDOWN), key: None },
            FailKind::Other => return,
        };
        self.0.lock().unwrap().insert(id.to_string(), cooling);
    }

    /// Whether `id` is cooling now, given its current key fingerprint.
    pub fn check(&self, id: &str, key: Option<u64>) -> Option<CoolingInfo> {
        let mut map = self.0.lock().unwrap();
        let c = map.get(id)?;
        let active = match (c.until, c.key) {
            (Some(until), _) => Instant::now() < until,
            (None, k) => k == key,
        };
        if !active {
            map.remove(id);
            return None;
        }
        let retry_in_s = c.until.map(|u| u.saturating_duration_since(Instant::now()).as_secs().max(1));
        Some(CoolingInfo { reason: c.reason.clone(), retry_in_s })
    }

    pub fn clear(&self, id: &str) {
        self.0.lock().unwrap().remove(id);
    }
}

/// How a cooling source is named in a note.
fn skipped(label: &str, c: &CoolingInfo) -> String {
    let when = match c.retry_in_s {
        Some(s) => format!("skipped for {} more min", s.div_ceil(60)),
        None => "skipped until its key changes".into(),
    };
    // The reason names the source already ("Exa account is out of credits …").
    if c.reason.starts_with(label) {
        format!("{} ({when})", c.reason)
    } else {
        format!("{label}: {} ({when})", c.reason)
    }
}

/// One `web_search` call: try `order` top to bottom until a source answers.
pub async fn route(sources: &dyn Sources, cooldowns: &Cooldowns, order: &[String], q: &Query) -> String {
    let mut notes: Vec<String> = vec![];
    let mut earliest = None;
    let mut tried = false;
    for id in order {
        let label = source_label(id);
        if let Some(c) = cooldowns.check(id, sources.key_fingerprint(id)) {
            notes.push(skipped(&label, &c));
            if let Some(secs) = c.retry_in_s {
                earliest = Some(earliest.map_or(secs, |old: u64| old.min(secs)));
            }
            continue;
        }
        tried = true;
        match attempt(sources, cooldowns, id, q).await {
            Ok(text) => return with_notes(&notes, id, &label, text),
            Err(reason) => notes.push(reason),
        }
    }
    tracing::info!("web_search_failed sources={} attempted={tried}", order.len());
    if notes.is_empty() {
        return "Web search failed: no search source is set up.".into();
    }
    if !tried {
        let action = earliest.map_or_else(|| "Update a rejected key in Settings.".to_string(), |s| format!("Retry in {} min.", s.div_ceil(60)));
        return format!("Web search failed: {}. {action}", notes.join("; "));
    }
    format!("Web search failed: {}.", notes.join("; "))
}

async fn attempt(sources: &dyn Sources, cooldowns: &Cooldowns, id: &str, q: &Query) -> Result<String, String> {
    match sources.run(id, q).await {
        Ok(text) => {
            cooldowns.clear(id);
            Ok(text)
        }
        Err(e) => {
            tracing::warn!("web_search_source_failed source={} kind={:?} reason={}", id, e.1, e.0);
            cooldowns.mark(id, &e, sources.key_fingerprint(id));
            Err(e.0)
        }
    }
}

fn with_notes(notes: &[String], id: &str, label: &str, text: String) -> String {
    if notes.is_empty() {
        return text;
    }
    let used = if id == "free" { "the free search".to_string() } else { label.to_string() };
    format!("Note: {}; used {used} instead.\n{text}", notes.join("; "))
}

/// One search under `cfg`.
pub async fn search(cfg: &WebSearchSettings, q: &Query) -> String {
    route(&LiveSources { settings: cfg }, Cooldowns::global(), &cfg.effective_order(), q).await
}

/// A `web` call with a `query`: search under the user's sources
/// (`crate::web::WebTool` picks this).
pub(crate) async fn run_search(args: &Value) -> ToolResult {
    let mut a = Args::new(crate::web::tool::WEB_TOOL, args);
    let text = a.req_str(&["query", "q", "search_query"]);
    let max = a.opt_int(&["max_results"], Some(1), Some(20)).unwrap_or(5) as usize;
    let page = a.opt_int(&["page"], Some(1), None).unwrap_or(1);
    let safesearch = a.literal(&["safesearch"], &["on", "moderate", "off"], "moderate");
    a.finish()?;
    let cfg = tokio::task::spawn_blocking(rs::web_search_settings).await.unwrap_or_default();
    Ok(ToolOutput::Text(search(&cfg, &Query { text, max, page, safesearch }).await))
}
