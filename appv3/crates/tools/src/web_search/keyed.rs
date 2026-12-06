//! Exa and Firecrawl search with the user's own key.
//!
//! Keys live in `credentials.yaml` under the providers `exa` / `firecrawl`
//! (`EXA_API_KEY` / `FIRECRAWL_API_KEY`); a variable exported before the
//! server started wins, like every other key. `EXA_BASE_URL` and
//! `FIRECRAWL_API_URL` (Firecrawl's own name, for self-hosted servers) point
//! a source elsewhere.

use super::{hit, post_json, Query, SourceError};
use appv3_core::credentials;
use serde_json::{json, Value};

/// A keyed search service.
pub struct Service {
    /// Provider id the key is stored under in `credentials.yaml`.
    pub provider: &'static str,
    pub label: &'static str,
    pub key_name: &'static str,
    base_name: &'static str,
    default_base: &'static str,
}

impl Service {
    pub const EXA: Service = Service { provider: "exa", label: "Exa", key_name: "EXA_API_KEY", base_name: "EXA_BASE_URL", default_base: "https://api.exa.ai" };
    pub const FIRECRAWL: Service =
        Service { provider: "firecrawl", label: "Firecrawl", key_name: "FIRECRAWL_API_KEY", base_name: "FIRECRAWL_API_URL", default_base: "https://api.firecrawl.dev" };

    pub fn by_provider(id: &str) -> Option<&'static Service> {
        [&Self::EXA, &Self::FIRECRAWL].into_iter().find(|s| s.provider == id)
    }
    /// Base URL without a trailing slash.
    pub fn base(&self) -> String {
        let b = credentials::lookup(Some(self.provider), self.base_name);
        let b = if b.trim().is_empty() { self.default_base.to_string() } else { b };
        b.trim().trim_end_matches('/').to_string()
    }
    /// The key to use: `typed` when given, else the exported or stored one.
    pub fn key(&self, typed: Option<&str>) -> Result<String, SourceError> {
        let k = match typed.map(str::trim).filter(|k| !k.is_empty()) {
            Some(k) => k.to_string(),
            None => self.stored_key(),
        };
        if k.trim().is_empty() {
            return Err(SourceError(format!("no {} API key is set", self.label), super::FailKind::Auth));
        }
        Ok(k.trim().to_string())
    }
    /// The exported or stored key (empty when unset).
    pub fn stored_key(&self) -> String {
        credentials::lookup(Some(self.provider), self.key_name)
    }
    /// Whether the key comes from the server's environment (a deployment pin).
    pub fn env_pinned(&self) -> bool {
        credentials::env_override(self.key_name).is_some()
    }
}

/// Characters kept from one result's text. Exa's highlights run to several
/// thousand characters a page by default; five of those would cost the model
/// more than reading the page it picks.
pub(crate) const SNIPPET_CHARS: usize = 1000;

/// The first [`SNIPPET_CHARS`] characters, with "…" when more was cut.
fn clip(text: &str) -> String {
    match text.char_indices().nth(SNIPPET_CHARS) {
        Some((i, _)) => format!("{}…", &text[..i]),
        None => text.to_string(),
    }
}

/// `POST {base}/search` on Exa.
pub async fn exa(base: &str, key: &str, q: &Query) -> Result<Vec<Value>, SourceError> {
    let (n, skip) = q.window(100);
    if n <= skip {
        return Ok(vec![]);
    }
    let body = json!({"query": q.text, "numResults": n, "type": "auto", "contents": {"highlights": {"maxCharacters": SNIPPET_CHARS}}});
    let v = post_json("Exa", &format!("{base}/search"), &[("x-api-key", key)], &body, 30).await?;
    Ok(parse_exa(&v).into_iter().skip(skip).take(q.max).collect())
}

pub(crate) fn parse_exa(v: &Value) -> Vec<Value> {
    let items = v.get("results").and_then(Value::as_array).cloned().unwrap_or_default();
    items
        .iter()
        .filter_map(|r| {
            let url = r.get("url").and_then(Value::as_str).filter(|u| !u.is_empty())?;
            let title = r.get("title").and_then(Value::as_str).unwrap_or("");
            let highlights: Vec<&str> = r.get("highlights").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
            let body = if !highlights.is_empty() { highlights.join("\n") } else { r.get("summary").or_else(|| r.get("text")).and_then(Value::as_str).unwrap_or("").to_string() };
            Some(hit(title, url, &clip(&body)))
        })
        .collect()
}

/// `POST {base}/v2/search` on Firecrawl.
pub async fn firecrawl(base: &str, key: &str, q: &Query) -> Result<Vec<Value>, SourceError> {
    let (n, skip) = q.window(100);
    if n <= skip {
        return Ok(vec![]);
    }
    let body = json!({"query": q.text, "limit": n});
    let auth = format!("Bearer {key}");
    let v = post_json("Firecrawl", &format!("{base}/v2/search"), &[("authorization", &auth)], &body, 45).await?;
    if v.get("success").and_then(Value::as_bool) == Some(false) {
        return Err(SourceError::other("Firecrawl reported the search failed"));
    }
    Ok(parse_firecrawl(&v).into_iter().skip(skip).take(q.max).collect())
}

/// v2 answers `data.web[]`; v1 (older self-hosted servers) `data[]`.
pub(crate) fn parse_firecrawl(v: &Value) -> Vec<Value> {
    let data = v.get("data");
    let items = data.and_then(|d| d.get("web")).and_then(Value::as_array).or_else(|| data.and_then(Value::as_array)).cloned().unwrap_or_default();
    items
        .iter()
        .filter_map(|r| {
            let url = r.get("url").and_then(Value::as_str).filter(|u| !u.is_empty())?;
            let title = r.get("title").and_then(Value::as_str).unwrap_or("");
            let body = r.get("description").and_then(Value::as_str).unwrap_or("");
            Some(hit(title, url, &clip(body)))
        })
        .collect()
}
