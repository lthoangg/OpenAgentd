//! `/api/settings/web-search` (v3 only): the ordered sources the
//! `web_search` tool tries, the model each provider source searches with,
//! the Exa / Firecrawl keys, and a test search.
//!
//! Keys are stored in `credentials.yaml` under the providers `exa` and
//! `firecrawl`; they go in through `PUT .../keys/{service}` only and come
//! back as a masked hint. Saving a key adds its service to the order just
//! above the free search; removing it takes the service out.

use crate::error::{ApiError, ApiResult};
use crate::providers as prov;
use crate::schema::Body;
use crate::util::*;
use appv3_core::credentials as cred_store;
use appv3_core::runtime_settings::{self as rs, WebSearchSettings};
use appv3_tools::web_search::{self as ws, keyed::Service, model, Cooldowns, Query};
use axum::extract::Path as AxPath;
use axum::response::Response;
use axum::routing::{get, post, put};
use axum::Router;
use bytes::Bytes;
use serde_json::{json, Value};

use crate::AppState;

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

/// Provider ids whose built-in search can be a source: the built-in ones,
/// then plugins on the Anthropic base.
fn provider_source_ids() -> Vec<String> {
    let mut ids: Vec<String> = model::PROVIDERS.iter().map(|(id, _)| id.to_string()).collect();
    for p in appv3_providers::plugin::provider_plugins() {
        let id = p.info().id.clone();
        if model::can_search(&id) && !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

fn provider_entry(id: &str) -> Option<Value> {
    prov::all_providers().into_iter().find(|e| prov::s(e, "id") == id)
}

/// Whether source `id` can search now: the free search always, a keyed
/// service once its key is saved, a provider once it is connected.
fn available(id: &str) -> bool {
    match id {
        "free" => true,
        _ => match Service::by_provider(id) {
            Some(s) => !s.stored_key().trim().is_empty(),
            None => model::can_search(id) && provider_entry(id).is_some_and(|e| prov::provider_is_configured(&e)),
        },
    }
}

fn source_json(id: &str, cfg: &WebSearchSettings) -> Value {
    let enabled = cfg.effective_order().iter().any(|o| o == id);
    let service = Service::by_provider(id);
    let cooling = Cooldowns::global().check(id, ws::key_fingerprint(id)).map(|c| json!({"reason": c.reason, "retry_in_s": c.retry_in_s}));
    let kind = match id {
        "free" => "free",
        _ if service.is_some() => "key",
        _ => "provider",
    };
    let mut v = json!({
        "id": id,
        "label": ws::source_label(id),
        "kind": kind,
        "available": available(id),
        "enabled": enabled,
        "cooling": cooling,
    });
    if kind == "provider" {
        v["provider_label"] = json!(provider_entry(id).map(|e| prov::s(&e, "label").to_string()).unwrap_or_else(|| id.to_string()));
        v["model"] = json!(model::model_for(id, cfg.models.get(id).map(String::as_str)));
    }
    if let Some(s) = service {
        v["key"] = key_json(s);
    }
    v
}

fn settings_json(cfg: &WebSearchSettings) -> Value {
    let mut ids = vec!["free".to_string(), "exa".into(), "firecrawl".into()];
    ids.extend(provider_source_ids());
    // Enabled sources first, in the order they are tried; then the rest.
    let order = cfg.effective_order();
    let mut sorted: Vec<String> = order.iter().filter(|id| ids.contains(id)).cloned().collect();
    sorted.extend(ids.into_iter().filter(|id| !order.contains(id)));
    // Connected providers that have no built-in search, for the page's hint.
    let no_search: Vec<String> = prov::all_providers()
        .iter()
        .filter(|e| !model::can_search(prov::s(e, "id")) && prov::provider_is_configured(e))
        .map(|e| prov::s(e, "label").to_string())
        .collect();
    json!({
        "order": order,
        "models": cfg.models,
        "sources": sorted.iter().map(|id| source_json(id, cfg)).collect::<Vec<_>>(),
        "keys": {"exa": key_json(&Service::EXA), "firecrawl": key_json(&Service::FIRECRAWL)},
        "no_search_providers": no_search,
    })
}

async fn get_settings() -> ApiResult<Response> {
    let cfg = blocking(rs::load_runtime_settings).await.map_err(ApiError::internal)?;
    Ok(json(blocking(move || settings_json(&cfg.web_search)).await))
}

fn has(v: &Value, k: &str) -> bool {
    v.as_object().is_some_and(|o| o.contains_key(k))
}

/// `PUT` with `{order?, models?}`; fields the body omits keep their values.
/// Every source in `order` must be known and set up, and a provider source
/// needs a model.
async fn put_settings(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let order = if has(&v, "order") { Some(b.list_str("order")) } else { None };
    let models = if has(&v, "models") { Some(b.dict_str("models")) } else { None };
    b.finish(&["order", "models"])?;
    let saved = blocking(move || -> ApiResult<WebSearchSettings> {
        let mut cfg = rs::load_runtime_settings().map_err(ApiError::internal)?;
        let w = &mut cfg.web_search;
        if let Some(models) = models {
            for (id, m) in models {
                let (id, m) = (id.trim().to_string(), m.trim().to_string());
                if !model::can_search(&id) {
                    return Err(ApiError::unprocessable(format!("'{id}' has no built-in web search")));
                }
                if m.is_empty() {
                    w.models.shift_remove(&id);
                } else {
                    w.models.insert(id.clone(), m.strip_prefix(&format!("{id}:")).unwrap_or(&m).to_string());
                }
            }
        }
        if let Some(order) = order {
            let mut next: Vec<String> = vec![];
            for id in order.iter().map(|s| s.trim()).filter(|s| !s.is_empty()) {
                if !ws::is_known_source(id) {
                    return Err(ApiError::unprocessable(format!("'{id}' is not a web search source")));
                }
                if !available(id) {
                    return Err(ApiError::unprocessable(format!("{} is not set up yet.", ws::source_label(id))));
                }
                if !next.iter().any(|n| n == id) {
                    next.push(id.to_string());
                }
            }
            if next.is_empty() {
                return Err(ApiError::unprocessable("Keep at least one search source."));
            }
            w.order = next;
        }
        for id in w.order.iter().filter(|id| model::can_search(id) && !matches!(id.as_str(), "free" | "exa" | "firecrawl")) {
            if model::model_for(id, w.models.get(id).map(String::as_str)).is_none() {
                return Err(ApiError::unprocessable(format!("Choose a model for {}.", ws::source_label(id))));
            }
        }
        rs::save_runtime_settings(&cfg).map_err(ApiError::internal)?;
        Ok(cfg.web_search)
    })
    .await?;
    tracing::info!("web_search_settings_saved order={} models={}", saved.order.join(","), saved.models.len());
    Ok(json(blocking(move || settings_json(&saved)).await))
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
    // Saving a key opts its service in; removing it takes it out.
    blocking(move || -> ApiResult<()> {
        let mut cfg = rs::load_runtime_settings().map_err(ApiError::internal)?;
        let mut order = cfg.web_search.effective_order();
        let had = order.iter().any(|o| o == pid);
        if cleared && had {
            order.retain(|o| o != pid);
            if order.is_empty() {
                order.push("free".into());
            }
        } else if !cleared && !had && available(pid) {
            let at = order.iter().position(|o| o == "free").unwrap_or(order.len());
            order.insert(at, pid.to_string());
        } else {
            return Ok(());
        }
        cfg.web_search.order = order;
        rs::save_runtime_settings(&cfg).map_err(ApiError::internal)
    })
    .await?;
    Cooldowns::global().clear(pid);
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
    let source = source.trim().to_string();
    if !ws::is_known_source(&source) {
        return Err(ApiError::unprocessable(format!("'{source}' is not a web search source")));
    }
    let model_id = match model_id.filter(|m| !m.trim().is_empty()) {
        Some(m) => Some(m),
        None => {
            let id = source.clone();
            blocking(move || rs::web_search_settings().models.get(&id).cloned()).await
        }
    };
    let started = std::time::Instant::now();
    let outcome = ws::run_source(&source, model_id.as_deref(), key.as_deref(), &Query::new(query, 5)).await;
    let latency = started.elapsed().as_millis() as i64;
    Ok(json(match outcome {
        Ok(v) => {
            Cooldowns::global().clear(&source);
            let results: Vec<Value> = v.get("results").unwrap_or(&v).as_array().into_iter().flatten().take(3).cloned().collect();
            json!({"ok": true, "count": ws::result_count(&v), "latency_ms": latency, "error": null, "results": results, "answer": v.get("answer")})
        }
        Err(e) => {
            tracing::warn!("web_search_test_failed source={} reason={}", source, e.0);
            json!({"ok": false, "count": 0, "latency_ms": latency, "error": e.0, "results": [], "answer": null})
        }
    }))
}
