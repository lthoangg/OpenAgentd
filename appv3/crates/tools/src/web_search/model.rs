//! Search through a model provider's built-in web search. The provider is
//! built like the agent's own (stored keys, OAuth logins, several
//! credentials), and asked for one search; the answer comes back as
//! `{answer, results}`.

use super::{hit, FailKind, Query, SourceError};
use appv3_core::runtime_settings as rs;
use appv3_providers::types::{Kwargs, ProviderError};
use serde_json::{json, Value};

/// Built-in providers with a built-in search: (id, name the user knows).
pub const PROVIDERS: [(&str, &str); 8] = [
    ("codex", "ChatGPT"),
    ("grok", "Grok"),
    ("openai", "OpenAI"),
    ("anthropic", "Claude"),
    ("googlegenai", "Gemini"),
    ("vertexai", "Vertex AI"),
    ("xai", "xAI"),
    ("openrouter", "OpenRouter"),
];

/// Whether provider `id` can search: a built-in one above, or a plugin on
/// the Anthropic base (its models are Anthropic's).
pub fn can_search(id: &str) -> bool {
    PROVIDERS.iter().any(|(p, _)| *p == id) || plugin_label(id).is_some()
}

fn plugin_label(id: &str) -> Option<String> {
    let p = appv3_providers::plugin::find_provider_plugin(id)?;
    let info = p.info();
    (info.metadata_source_provider == "anthropic" || info.models_dev_provider_id == "anthropic").then(|| info.label.clone())
}

/// What a provider source is called: "ChatGPT search", "Claude OAuth search".
pub fn label(id: &str) -> String {
    match PROVIDERS.iter().find(|(p, _)| *p == id) {
        Some((_, name)) => format!("{name} search"),
        None => format!("{} search", plugin_label(id).unwrap_or_else(|| id.to_string())),
    }
}

/// The model provider `id` searches with: the chosen one, else the agent's
/// default model when it is on the same provider.
pub fn model_for(id: &str, chosen: Option<&str>) -> Option<String> {
    if let Some(m) = chosen.map(str::trim).filter(|m| !m.is_empty()) {
        return Some(m.strip_prefix(&format!("{id}:")).unwrap_or(m).to_string());
    }
    let agent = rs::load_runtime_settings().ok()?.agent?.model?;
    agent.strip_prefix(&format!("{id}:")).filter(|m| !m.is_empty()).map(String::from)
}

/// Why a provider's search failed, without secrets or request URLs.
pub(crate) fn reason(label: &str, e: &ProviderError) -> SourceError {
    match e.status() {
        Some(401 | 403) => SourceError(format!("{label} sign-in or key was rejected (HTTP {})", e.status().unwrap_or(401)), FailKind::Auth),
        Some(402) => SourceError(format!("{label} is out of credits (HTTP 402)"), FailKind::Quota),
        Some(429) => SourceError(format!("{label} rate or usage limit reached (HTTP 429)"), FailKind::Quota).retry_after(e.header("retry-after")),
        Some(s) => SourceError(format!("{label} is unavailable (HTTP {s})"), FailKind::Other),
        None => match e {
            ProviderError::Network(_) | ProviderError::NetworkPermanent(_) => SourceError(format!("{label} could not be reached"), FailKind::Other),
            ProviderError::Auth(_) => SourceError(format!("{label} sign-in was rejected"), FailKind::Auth),
            other => SourceError(format!("{label}: {}", first_line(&other.to_string())), FailKind::Other),
        },
    }
}

fn first_line(s: &str) -> &str {
    s.lines().next().unwrap_or("").trim_end_matches('.')
}

/// One search through provider `id` with `model`.
pub async fn search(id: &str, model: Option<&str>, q: &Query) -> Result<Value, SourceError> {
    let label = label(id);
    let Some(model) = model_for(id, model) else {
        return Err(SourceError::other(format!("no model is chosen for {label}")));
    };
    let model_id = format!("{id}:{model}");
    // Builds can block (an OAuth refresh, a plugin's runtime).
    let built = tokio::task::spawn_blocking(move || appv3_providers::factory::build_provider(Some(&model_id), Kwargs::new())).await;
    let provider = match built {
        Ok(Ok(p)) => p,
        Ok(Err(e)) => return Err(reason(&label, &e)),
        Err(_) => return Err(SourceError::other(format!("{label} could not start"))),
    };
    let a = provider.web_search(&q.text, q.max).await.map_err(|e| reason(&label, &e))?;
    let results: Vec<Value> = a.results.iter().map(|r| hit(&r.title, &r.url, &r.snippet)).collect();
    Ok(json!({"answer": a.answer, "results": results}))
}
