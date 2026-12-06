//! `/api/settings/web-search` (v3 only): where the `web_search` tool gets
//! results, the Exa / Firecrawl keys, and a test search.
//!
//! Keys are stored in `credentials.yaml` under the providers `exa` and
//! `firecrawl`; they go in through `PUT .../keys/{service}` only and come
//! back as a masked hint.

use crate::error::{ApiError, ApiResult};
use crate::schema::Body;
use crate::util::*;
use crate::AppState;
use appv3_core::credentials as cred_store;
use appv3_core::runtime_settings::{self as rs, WebSearchSource};
use appv3_tools::web_search::{self as ws, keyed::Service, model, Query};
use axum::extract::Path as AxPath;
use axum::response::Response;
use axum::routing::{get, post, put};
use axum::Router;
use bytes::Bytes;
use serde_json::{json, Value};

pub fn router() -> Router<AppState> {
    Router::new().route("/", get(get_settings).put(put_settings)).route("/keys/{service}", put(put_key)).route("/test", post(test_search))
}

/// Last four characters of a key, for telling keys apart.
fn hint(v: &str) -> Option<String> {
    let c: Vec<char> = v.trim().chars().collect();
    match c.len() {
        0 => None,
        1..=8 => Some("••••".into()),
        n => Some(format!("…{}", c[n - 4..].iter().collect::<String>())),
    }
}

fn key_json(s: &Service) -> Value {
    let key = s.stored_key();
    json!({"saved": !key.trim().is_empty(), "hint": hint(&key), "env_pinned": s.env_pinned()})
}

fn settings_json(cfg: &rs::WebSearchSettings) -> Value {
    json!({
        "source": cfg.source().as_str(),
        "model": cfg.model.clone().unwrap_or_default(),
        "fallback": cfg.fallback,
        "keys": {"exa": key_json(&Service::EXA), "firecrawl": key_json(&Service::FIRECRAWL)},
        "model_providers": model::PROVIDERS.iter().map(|(id, label, _)| json!({"id": id, "label": label})).collect::<Vec<_>>(),
    })
}

async fn get_settings() -> ApiResult<Response> {
    let cfg = blocking(rs::load_runtime_settings).await.map_err(ApiError::internal)?;
    Ok(json(blocking(move || settings_json(&cfg.web_search)).await))
}

fn has(v: &Value, k: &str) -> bool {
    v.as_object().is_some_and(|o| o.contains_key(k))
}

/// Fields the body omits keep their stored values.
async fn put_settings(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let source = if has(&v, "source") { Some(b.str("source", None)) } else { None };
    let model_id = if has(&v, "model") { Some(b.str("model", Some(""))) } else { None };
    let fallback = if has(&v, "fallback") { Some(b.bool("fallback", None)) } else { None };
    b.finish(&["source", "model", "fallback"])?;
    let source = match source {
        Some(s) => Some(WebSearchSource::parse(&s).ok_or_else(|| ApiError::unprocessable("source must be one of: free, exa, firecrawl, model"))?),
        None => None,
    };
    let model_id = model_id.map(|m| m.trim().to_string());
    if let Some(m) = model_id.as_deref().filter(|m| !m.is_empty()) {
        model::parse_model(m).map_err(|e| ApiError::unprocessable(e.0))?;
    }
    let mut cfg = rs::load_runtime_settings().map_err(ApiError::internal)?;
    let w = &mut cfg.web_search;
    if let Some(s) = source {
        w.source = s.as_str().into();
    }
    if let Some(m) = model_id {
        w.model = (!m.is_empty()).then_some(m);
    }
    if let Some(f) = fallback {
        w.fallback = f;
    }
    if w.source() == WebSearchSource::Model && w.model.is_none() {
        return Err(ApiError::unprocessable("Choose a model for model search."));
    }
    rs::save_runtime_settings(&cfg).map_err(ApiError::internal)?;
    tracing::info!("web_search_settings_saved source={} model={} fallback={}", cfg.web_search.source, cfg.web_search.model.as_deref().unwrap_or(""), cfg.web_search.fallback);
    let w = cfg.web_search;
    Ok(json(blocking(move || settings_json(&w)).await))
}

fn service(id: &str) -> ApiResult<&'static Service> {
    Service::by_provider(id).ok_or_else(|| ApiError::not_found(format!("Unknown search service '{id}'")))
}

/// `PUT /keys/{exa|firecrawl}` with `{api_key}`; an empty key removes it.
async fn put_key(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let key = b.str("api_key", None);
    b.finish(&["api_key"])?;
    let s = service(&id)?;
    let key = key.trim().to_string();
    let (pid, name, cleared) = (s.provider, s.key_name, key.is_empty());
    blocking(move || {
        cred_store::update(|f| {
            if key.is_empty() {
                f.providers.shift_remove(pid);
                return;
            }
            let list = f.provider_mut(pid);
            if list.is_empty() {
                list.push(cred_store::Credential::new("Default"));
            }
            list[0].values.insert(name.to_string(), key);
        })
    })
    .await?;
    tracing::info!("web_search_key_saved service={} cleared={}", id, cleared);
    Ok(json(blocking(move || key_json(s)).await))
}

/// `POST /test`: one search through a source, without fallback. `api_key`
/// tries a key before it is saved; `model` a model before it is chosen.
async fn test_search(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let source = b.str("source", None);
    let key = b.opt_str("api_key");
    let model_id = b.opt_str("model");
    let query = b.str("query", Some("OpenAgentd AI agent"));
    b.finish(&["source", "api_key", "model", "query"])?;
    let source = WebSearchSource::parse(&source).ok_or_else(|| ApiError::unprocessable("source must be one of: free, exa, firecrawl, model"))?;
    let model_id = match model_id.filter(|m| !m.trim().is_empty()) {
        Some(m) => Some(m),
        None => blocking(rs::web_search_settings).await.model,
    };
    let started = std::time::Instant::now();
    let outcome = ws::run_source(source, model_id.as_deref(), key.as_deref(), &Query::new(query, 5)).await;
    let latency = started.elapsed().as_millis() as i64;
    Ok(json(match outcome {
        Ok(v) => {
            let results: Vec<Value> = v.get("results").unwrap_or(&v).as_array().into_iter().flatten().take(3).cloned().collect();
            json!({"ok": true, "count": ws::result_count(&v), "latency_ms": latency, "error": null, "results": results, "answer": v.get("answer")})
        }
        Err(e) => {
            tracing::warn!("web_search_test_failed source={} reason={}", source.as_str(), e.0);
            json!({"ok": false, "count": 0, "latency_ms": latency, "error": e.0, "results": [], "answer": null})
        }
    }))
}
