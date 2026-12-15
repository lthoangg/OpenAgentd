//! `/api/settings`.

use crate::error::{ApiError, ApiResult};
use crate::providers::{self as prov, s};
use crate::schema::Body;
use crate::usage::{self, UsageError};
use crate::util::*;
use crate::AppState;
use appv3_core::credentials as cred_store;
use appv3_core::runtime_settings as rs;
use appv3_providers::registry::{get_model_cost, ModelCost};
use axum::extract::Path as AxPath;
use axum::response::Response;
use axum::routing::{get, post, put};
use axum::Router;
use bytes::Bytes;
use serde_json::{json, Map, Value};

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/lsp", get(get_lsp).put(put_lsp))
        .route("/lsp/typescript/install", post(install_typescript))
        .route("/summarization", get(get_summarization).put(put_summarization))
        .route("/title-generation", get(get_title).put(put_title))
        .route("/goals", get(get_goals).put(put_goals))
        .route("/questions", get(get_questions).put(put_questions))
        .route("/permissions", get(super::permissions::get_permissions).put(super::permissions::put_permissions))
        .route("/telemetry", get(get_telemetry).put(put_telemetry))
        .route("/usage-count", get(get_usage_count).put(put_usage_count))
        .route("/providers", get(list_providers))
        .route("/providers/usage-summary", get(usage_summary).put(|b: Bytes| save_provider_named("usage-summary".into(), b)))
        .route("/providers/{id}/models", post(provider_models))
        .route("/providers/{id}/usage", get(provider_usage))
        .route("/providers/{id}/reset", post(provider_reset))
        .route("/providers/{id}/visible-models", put(visible_models))
        .route("/providers/{id}/model-settings", put(model_settings))
        .route("/providers/{id}/disconnect", put(disconnect))
        .route("/providers/{id}/test", post(test_provider))
        .route("/providers/{id}/credentials", get(list_credentials).post(add_credential))
        .route("/providers/{id}/credentials/order", put(order_credentials))
        .route("/providers/{id}/credentials/{credential_id}", axum::routing::patch(update_credential).delete(delete_credential))
        .route("/providers/{id}", put(save_provider))
        .route("/default-model", post(default_model))
}

fn internal(e: impl std::fmt::Display) -> ApiError {
    ApiError::internal(e)
}

// ── LSP (managed language servers) ──────────────────────────────────────────

/// The status, with `languages`: each checked language, its servers, where
/// they come from and how many projects run one (`appv3_tools::lsp::languages`).
fn lsp_body(st: &appv3_tools::lsp::ManagedLspStatus, languages: Value) -> Value {
    use appv3_tools::lsp::managed::{TYPESCRIPT_LANGUAGE_SERVER_VERSION, TYPESCRIPT_VERSION};
    json!({
        "enabled": appv3_tools::lsp::enabled(),
        "downloads_enabled": st.downloads_enabled,
        "python": {"ty": st.ty_available, "ruff": st.ruff_available},
        "typescript": {"state": st.state, "detail": st.detail, "language_server_version": TYPESCRIPT_LANGUAGE_SERVER_VERSION, "typescript_version": TYPESCRIPT_VERSION},
        "languages": languages,
    })
}

async fn get_lsp() -> Response {
    let languages = appv3_tools::lsp::languages::languages().await;
    json(blocking(move || lsp_body(&appv3_tools::lsp::managed_lsp_tools().status(), languages)).await)
}

/// `enabled` saves the switch; off stops the running servers.
async fn put_lsp(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let enabled = b.bool("enabled", None);
    b.finish(&["enabled"])?;
    appv3_tools::lsp::set_enabled(enabled).await.map_err(internal)?;
    Ok(get_lsp().await)
}

async fn install_typescript() -> ApiResult<Response> {
    use appv3_tools::lsp::managed::InstallError;
    // Its own task: a client that goes away mid-download leaves the install
    // to finish, rather than cutting it off part-way.
    let install = tokio::spawn(appv3_tools::lsp::managed_lsp_tools().install_typescript()).await.map_err(ApiError::internal)?;
    match install {
        Ok(st) => {
            let languages = appv3_tools::lsp::languages::languages().await;
            Ok(json(blocking(move || lsp_body(&st, languages)).await))
        }
        Err(InstallError::Permission(msg)) => Err(ApiError::new(403, msg)),
        Err(e) => {
            let ty = match e {
                InstallError::Value(_) => "ValueError",
                InstallError::Runtime(_) => "RuntimeError",
                _ => "Exception",
            };
            tracing::warn!("managed_lsp_install_request_failed error_type={}", ty);
            Err(ApiError::new(502, "TypeScript language-server installation failed; check backend logs."))
        }
    }
}

// ── summarization / title generation ────────────────────────────────────────

fn summarization_json(s: &rs::SummarizationSettings) -> Value {
    json!({
        "prompt_token_threshold": s.prompt_token_threshold,
        "idle_compaction": s.idle_compaction,
        "idle_compaction_percent": s.idle_compaction_percent,
    })
}

async fn get_summarization() -> ApiResult<Response> {
    let cfg = rs::load_runtime_settings().map_err(internal)?;
    Ok(json(summarization_json(&cfg.summarization)))
}

/// `idle_compaction` and `idle_compaction_percent` (v3 only) keep their
/// stored values when the body omits them, so older clients that send only
/// the threshold leave them alone.
async fn put_summarization(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let t = b.opt_int("prompt_token_threshold");
    let has = |k: &str| v.as_object().is_some_and(|o| o.contains_key(k));
    let idle = if has("idle_compaction") { Some(b.bool("idle_compaction", Some(false))) } else { None };
    let percent = if has("idle_compaction_percent") { Some(b.opt_int("idle_compaction_percent")) } else { None };
    b.finish(&["prompt_token_threshold", "idle_compaction", "idle_compaction_percent"])?;
    if matches!(t, Some(x) if x < 1) {
        return Err(ApiError::unprocessable("prompt_token_threshold must be a positive integer or null"));
    }
    if matches!(percent, Some(Some(p)) if !(1..=100).contains(&p)) {
        return Err(ApiError::unprocessable("idle_compaction_percent must be an integer from 1 to 100 or null"));
    }
    let saved = rs::update_runtime_settings(|cfg| -> anyhow::Result<_> {
        cfg.summarization.prompt_token_threshold = t;
        if let Some(on) = idle {
            cfg.summarization.idle_compaction = on;
        }
        if let Some(p) = percent {
            cfg.summarization.idle_compaction_percent = p;
        }
        Ok(cfg.summarization.clone())
    })
    .map_err(internal)?;
    Ok(json(summarization_json(&saved)))
}

fn title_json(t: &rs::TitleGenerationSettings) -> Value {
    json!({
        "enabled": t.enabled,
        "model": t.model.clone().unwrap_or_default(),
        "update_after_compaction": t.update_after_compaction,
    })
}

async fn get_title() -> ApiResult<Response> {
    let cfg = rs::load_runtime_settings().map_err(internal)?;
    Ok(json(title_json(&cfg.title_generation)))
}

/// `update_after_compaction` (v3 only) keeps its stored value when the body
/// omits it, so older clients leave it alone. `wait_timeout_seconds`, which
/// clients before v3.49 still send, is accepted and ignored: nothing waits
/// for a title any more.
async fn put_title(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let enabled = b.bool("enabled", None);
    let model = b.str("model", Some(""));
    let has_update = v.as_object().is_some_and(|o| o.contains_key("update_after_compaction"));
    let update = if has_update { Some(b.bool("update_after_compaction", Some(false))) } else { None };
    b.finish(&["enabled", "model", "wait_timeout_seconds", "update_after_compaction"])?;
    let m = crate::routes::library::py_strip(&model);
    let saved = rs::update_runtime_settings(|cfg| -> anyhow::Result<_> {
        cfg.title_generation.enabled = enabled;
        cfg.title_generation.model = (!m.is_empty()).then_some(m);
        if let Some(on) = update {
            cfg.title_generation.update_after_compaction = on;
        }
        Ok(cfg.title_generation.clone())
    })
    .map_err(internal)?;
    Ok(json(title_json(&saved)))
}

// ── goals (v3 only) ─────────────────────────────────────────────────────────

fn goals_json(g: &rs::GoalSettings) -> Value {
    json!({
        "max_turns": g.max_turns(),
        "default_max_turns": rs::DEFAULT_GOAL_MAX_TURNS,
        "allow_questions": g.allow_questions,
        "keep_going_default": g.keep_going_default,
    })
}

async fn get_goals() -> ApiResult<Response> {
    let cfg = rs::load_runtime_settings().map_err(internal)?;
    Ok(json(goals_json(&cfg.goals)))
}

/// Fields the body omits keep their stored values; `max_turns: null`
/// restores the default.
async fn put_goals(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let has = |k: &str| v.as_object().is_some_and(|o| o.contains_key(k));
    let max_turns = if has("max_turns") { Some(b.opt_int("max_turns")) } else { None };
    let allow_questions = if has("allow_questions") { Some(b.bool("allow_questions", Some(false))) } else { None };
    let keep_going_default = if has("keep_going_default") { Some(b.bool("keep_going_default", Some(false))) } else { None };
    b.finish(&["max_turns", "allow_questions", "keep_going_default"])?;
    if matches!(max_turns, Some(Some(n)) if !(1..=rs::MAX_GOAL_MAX_TURNS).contains(&n)) {
        return Err(ApiError::unprocessable(format!("max_turns must be an integer from 1 to {} or null", rs::MAX_GOAL_MAX_TURNS)));
    }
    let saved = rs::update_runtime_settings(|cfg| -> anyhow::Result<_> {
        if let Some(n) = max_turns {
            cfg.goals.max_turns = n.filter(|n| *n != rs::DEFAULT_GOAL_MAX_TURNS);
        }
        if let Some(on) = allow_questions {
            cfg.goals.allow_questions = on;
        }
        if let Some(on) = keep_going_default {
            cfg.goals.keep_going_default = on;
        }
        Ok(cfg.goals.clone())
    })
    .map_err(internal)?;
    Ok(json(goals_json(&saved)))
}

// ── telemetry retention (v3 only) ───────────────────────────────────────────

fn questions_json(q: &rs::questions::QuestionSettings) -> Value {
    json!({
        "on_no_reply": q.on_no_reply.as_str(),
        "reply_window_seconds": rs::questions::QUESTION_REPLY_WINDOW_SECONDS,
    })
}

async fn get_questions() -> ApiResult<Response> {
    let cfg = rs::load_runtime_settings().map_err(internal)?;
    Ok(json(questions_json(&cfg.questions)))
}

async fn put_questions(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let on_no_reply = b.str("on_no_reply", None);
    b.finish(&["on_no_reply"])?;
    let Some(action) = rs::questions::NoReplyAction::parse(&on_no_reply) else {
        return Err(ApiError::unprocessable("on_no_reply must be \"stop\" or \"recommend\""));
    };
    let saved = rs::update_runtime_settings(|cfg| -> anyhow::Result<_> {
        cfg.questions.on_no_reply = action;
        Ok(cfg.questions.clone())
    })
    .map_err(internal)?;
    Ok(json(questions_json(&saved)))
}

fn telemetry_json(t: &rs::TelemetrySettings) -> Value {
    json!({
        "retention_days": t.retention_days(),
        "default_retention_days": rs::DEFAULT_TELEMETRY_RETENTION_DAYS,
        "max_retention_days": rs::MAX_TELEMETRY_RETENTION_DAYS,
    })
}

async fn get_telemetry() -> ApiResult<Response> {
    let cfg = rs::load_runtime_settings().map_err(internal)?;
    Ok(json(telemetry_json(&cfg.telemetry)))
}

/// `retention_days: 0` keeps telemetry forever; `null` restores the default.
/// A new value is applied by sweeping right away, so lowering it frees space
/// without a restart.
async fn put_telemetry(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let has = v.as_object().is_some_and(|o| o.contains_key("retention_days"));
    let days = if has { Some(b.opt_int("retention_days")) } else { None };
    b.finish(&["retention_days"])?;
    if matches!(days, Some(Some(n)) if !(0..=rs::MAX_TELEMETRY_RETENTION_DAYS).contains(&n)) {
        return Err(ApiError::unprocessable(format!("retention_days must be an integer from 0 (keep forever) to {} or null", rs::MAX_TELEMETRY_RETENTION_DAYS)));
    }
    let Some(n) = days else {
        return Ok(json(telemetry_json(&rs::load_runtime_settings().map_err(internal)?.telemetry)));
    };
    let saved = rs::update_runtime_settings(|cfg| -> anyhow::Result<_> {
        cfg.telemetry.retention_days = n.filter(|n| *n != rs::DEFAULT_TELEMETRY_RETENTION_DAYS);
        Ok(cfg.telemetry.clone())
    })
    .map_err(internal)?;
    tracing::info!("telemetry_retention_saved days={}", saved.retention_days());
    appv3_core::otel::sweep_retention_now();
    Ok(json(telemetry_json(&saved)))
}

// ── providers ───────────────────────────────────────────────────────────────

async fn get_usage_count() -> ApiResult<Response> {
    Ok(json(crate::usage_count::status_json()))
}

/// `enabled` saves the switch.
async fn put_usage_count(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let has = |k: &str| v.as_object().is_some_and(|o| o.contains_key(k));
    let enabled = if has("enabled") { Some(b.bool("enabled", None)) } else { None };
    b.finish(&["enabled"])?;
    if let Some(on) = enabled {
        crate::usage_count::set_enabled(on).map_err(internal)?;
    }
    Ok(json(crate::usage_count::status_json()))
}

fn cost_empty(c: &ModelCost) -> bool {
    c.input.is_none() && c.output.is_none() && c.cache_read.is_none() && c.cache_write.is_none()
}

/// Per-model cost entries for a provider's models.
fn model_costs(provider: &str, models: &[String]) -> Value {
    let mut out = Map::new();
    for m in models {
        let mut c = get_model_cost(Some(&format!("{provider}:{m}")));
        if cost_empty(&c) {
            c = get_model_cost(Some(m));
        }
        if !cost_empty(&c) {
            out.insert(m.clone(), json!({"input": c.input, "output": c.output, "cache_read": c.cache_read, "cache_write": c.cache_write}));
        }
    }
    Value::Object(out)
}

fn get_or<'a>(e: &'a Value, k: &str, d: &'a Value) -> &'a Value {
    e.get(k).unwrap_or(d)
}

async fn list_providers() -> ApiResult<Response> {
    let entries = prov::all_providers();
    let rt = rs::load_runtime_settings().map_err(internal)?;
    let saved: Vec<bool> = entries.iter().map(prov::provider_is_configured).collect();
    let reach = futures::future::join_all(entries.iter().map(prov::provider_is_reachable)).await;
    let empty_list = json!([]);
    let mut out = vec![];
    for ((entry, is_saved), is_configured) in entries.iter().zip(saved).zip(reach) {
        let id = s(entry, "id");
        let pui = prov::ui(&rt, id);
        let (cached, visible) = if !is_saved {
            if !pui.cached_models.is_empty() || !pui.visible_models.is_empty() {
                let _ = rs::forget_provider_models(id);
            }
            (vec![], vec![])
        } else {
            (prov::filter_opencode_models_for_access(id, &pui.cached_models, is_saved), pui.effective_visible_models())
        };
        out.push(json!({
            "id": id,
            "label": s(entry, "label"),
            "description": s(entry, "description"),
            "kind": s(entry, "kind"),
            "credentials": get_or(entry, "credentials", &empty_list),
            "saved_credentials": prov::saved_display_credentials(entry),
            "env_var": s(entry, "env_var"),
            "env_vars": get_or(entry, "env_vars", &empty_list),
            "oauth_command": s(entry, "oauth_command"),
            "docs_url": s(entry, "docs_url"),
            "is_configured": is_configured,
            "is_saved": is_saved,
            "is_reachable": if is_saved { json!(is_configured) } else { Value::Null },
            "cached_models": cached,
            "visible_models": visible,
            "is_disconnected": pui.is_disconnected,
            "public_access": entry.get("public_access").and_then(|v| v.as_bool()).unwrap_or(false),
            "model_costs": model_costs(id, &cached),
            "model_settings": model_settings_json(id, &cached, &pui),
            "stored_credentials": credentials_json(entry),
            "env_pinned": appv3_providers::pool::env_pinned(id),
            "supports_multiple_credentials": prov::supports_multiple_credentials(id),
            "supports_credential_usage": prov::supports_credential_usage(id),
            "supports_usage": prov::supports_usage(id),
        }));
    }
    let any = out.iter().any(|p| p["is_configured"] == json!(true));
    Ok(json(json!({"providers": out, "has_any_configured": any})))
}

fn find_or_404(id: &str) -> ApiResult<Value> {
    prov::find(id).ok_or_else(|| ApiError::not_found(format!("Unknown provider '{id}'")))
}

/// Credential override pairs for a provider entry.
fn build_overrides(entry: &Value, token: &str, extra: &[(String, String)]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = vec![];
    let creds = entry.get("credentials").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    if !token.is_empty() && !s(entry, "env_var").is_empty() {
        out.push((s(entry, "env_var").into(), token.into()));
    } else if !token.is_empty() && !creds.is_empty() {
        let name = s(&creds[0], "name");
        if !name.is_empty() {
            out.push((name.into(), token.into()));
        }
    }
    for (k, v) in extra {
        if !v.is_empty() {
            out.retain(|(n, _)| n != k);
            out.push((k.clone(), v.clone()));
        }
    }
    out
}

async fn provider_models(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let token = b.str("api_key", Some(""));
    let extra = b.dict_str("extra");
    let credential_id = b.opt_str("credential_id").filter(|c| !c.is_empty());
    b.finish(&["api_key", "extra", "credential_id"])?;
    let entry = &find_or_404(&id)?;
    if rs::provider_is_disconnected(&id) {
        return Err(ApiError::conflict(format!("Provider '{id}' is disconnected. Reconnect it first.")));
    }
    let typed: std::collections::HashMap<String, String> = build_overrides(entry, &token, &extra).into_iter().collect();
    let discovery = match credential_id.as_deref() {
        // One credential: its own stored values plus what is being tried,
        // never the values of the credential in use.
        Some(cid) => {
            ensure_credential(&id, cid)?;
            prov::discover_provider_models_result_for(entry, &typed, Some(cid)).await
        }
        None => {
            // An opted-in plugin's values come from its scoped account (see
            // `discover_provider_models_for`), not a merge of the active one.
            let mut overrides = if prov::is_optin_plugin(&id) { Default::default() } else { prov::saved_overrides(entry) };
            overrides.extend(typed);
            prov::discover_provider_models_result_for(entry, &overrides, None).await
        }
    };
    // The provider's own error, when it could not be asked. Surfaced on the
    // response so the settings card can say why the test failed instead of the
    // generic "did not answer".
    let reason = match &discovery {
        Err(e) => Some(format!("{e:#}")),
        Ok(_) => None,
    };
    let found = prov::filter_agent_model_ids(discovery.unwrap_or_default());
    if !found.is_empty() {
        if token.is_empty() && extra.is_empty() && credential_id.is_none() {
            let _ = rs::set_provider_cached_models(&id, &found);
        }
        let costs = model_costs(&id, &found);
        return Ok(json(json!({"provider": id, "models": found, "source": "provider", "model_costs": costs})));
    }
    Ok(json(json!({"provider": id, "models": [], "source": "provider", "model_costs": {}, "reason": reason})))
}

async fn usage_summary(q: Qs) -> ApiResult<Response> {
    let force = q.bool("force_refresh", false)?;
    Ok(json(usage::usage_summary(force).await))
}

async fn provider_usage(AxPath(id): AxPath<String>, q: Qs) -> ApiResult<Response> {
    let credential_id = q.opt("credential_id").filter(|c| !c.is_empty());
    let force = q.bool("force_refresh", false)?;
    match usage::get_usage(&id, credential_id.as_deref(), force).await {
        Ok(v) => Ok(json(v)),
        Err(error) => Err(usage_error(error)),
    }
}

fn usage_error(error: UsageError) -> ApiError {
    match error {
        UsageError::RateLimited { retry_after, retry_at, last_good } => ApiError::with_detail(
            429,
            json!({
                "code": "usage_rate_limited", "message": "Usage is rate-limited.", "retry_after": retry_after,
                "retry_at": retry_at, "last_good": last_good,
            }),
        )
        .header("retry-after", &retry_after.unwrap_or(60).to_string()),
        UsageError::Unsupported(_) => ApiError::with_detail(404, json!({"code":"usage_unsupported", "message":"Usage monitoring is not supported for this provider."})),
        UsageError::Credentials(_) => ApiError::with_detail(404, json!({"code":"usage_credentials", "message":"Reconnect this account to check usage."})),
        UsageError::Rejected(_) => ApiError::with_detail(422, json!({"code":"usage_rejected", "message":"Usage is not available for this account."})),
        UsageError::Unavailable(_) => ApiError::with_detail(502, json!({"code":"usage_unavailable", "message":"Provider usage is unavailable right now."})),
        UsageError::UnavailableWithData(last_good) => {
            ApiError::with_detail(502, json!({"code":"usage_unavailable", "message":"Provider usage is unavailable right now.", "last_good":last_good}))
        }
    }
}

async fn provider_reset(AxPath(id): AxPath<String>, q: Qs) -> ApiResult<Response> {
    let credential_id = q.opt("credential_id").filter(|c| !c.is_empty());
    match usage::consume_provider_reset(&id, credential_id.as_deref()).await {
        Ok(v) => Ok(json(v)),
        Err(error) => Err(usage_error(error)),
    }
}

async fn visible_models(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let models = b.list_str("models");
    b.finish(&["models"])?;
    find_or_404(&id)?;
    rs::set_provider_visible_models(&id, &models).map_err(internal)?;
    Ok(json(json!({"provider": id, "visible_models": rs::provider_ui(&id).visible_models})))
}

/// The self-hosted provider's per-model choices, as each model runs now
/// (a registry `transport` entry counts when nothing was chosen). Other
/// providers pick their API themselves.
fn model_settings_json(id: &str, models: &[String], pui: &rs::ProviderUiSettings) -> Value {
    if id != "local" {
        return json!({});
    }
    let uses = |m: &String| appv3_providers::factory::local_model_uses_responses(m, pui.model_settings.get(m).and_then(|s| s.responses_api));
    models.iter().map(|m| (m.clone(), json!({"responses_api": uses(m)}))).collect::<serde_json::Map<_, _>>().into()
}

async fn model_settings(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let model = b.str("model", None);
    let responses_api = b.bool("responses_api", None);
    b.finish(&["model", "responses_api"])?;
    find_or_404(&id)?;
    if id != "local" {
        return Err(ApiError::bad_request("Only self-hosted models have per-model settings."));
    }
    let model = model.trim();
    if model.is_empty() {
        return Err(ApiError::bad_request("model must not be empty."));
    }
    rs::set_model_responses_api(&id, model, Some(responses_api)).map_err(internal)?;
    Ok(json(json!({"provider": id, "model": model, "responses_api": responses_api})))
}

async fn disconnect(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let d = b.bool("disconnected", None);
    b.finish(&["disconnected"])?;
    find_or_404(&id)?;
    rs::set_provider_disconnected(&id, d).map_err(internal)?;
    Ok(json(json!({"provider": id, "is_disconnected": rs::provider_is_disconnected(&id)})))
}

/// Candidate values for one credential: the primary secret (`api_key`)
/// under the provider's main field name, plus `extra` named fields.
fn entry_values(entry: &Value, token: &str, extra: &[(String, String)]) -> Vec<(String, String)> {
    let mut creds: Vec<(String, String)> = vec![];
    let set = |creds: &mut Vec<(String, String)>, k: String, v: String| match creds.iter_mut().find(|(n, _)| *n == k) {
        Some(slot) => slot.1 = v,
        None => creds.push((k, v)),
    };
    let extra_get = |k: &str| extra.iter().find(|(n, _)| n == k).map(|(_, v)| v.clone());
    let fields = entry.get("credentials").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    if !fields.is_empty() {
        if !token.is_empty() {
            let target = fields.iter().find(|f| f.get("secret").and_then(|v| v.as_bool()).unwrap_or(false)).unwrap_or(&fields[0]);
            set(&mut creds, s(target, "name").to_string(), token.to_string());
        }
        for f in &fields {
            let name = s(f, "name");
            if let Some(val) = extra_get(name) {
                set(&mut creds, name.to_string(), val);
            }
        }
    } else if !s(entry, "env_var").is_empty() && !token.is_empty() {
        set(&mut creds, s(entry, "env_var").to_string(), token.to_string());
    }
    for (k, val) in extra {
        if !creds.iter().any(|(n, _)| n == k) {
            creds.push((k.clone(), val.clone()));
        }
    }
    creds
}

/// Only names that configure this provider may be stored on it.
fn check_value_names(id: &str, values: &[(String, String)]) -> ApiResult<()> {
    for (k, _) in values {
        if appv3_providers::credentials_migration::owner_of(k).as_deref() != Some(id) {
            return Err(ApiError::unprocessable(format!("'{k}' is not a setting of provider '{id}'.")));
        }
    }
    Ok(())
}

/// 404 unless the provider has a stored credential `cid`.
fn ensure_credential(id: &str, cid: &str) -> ApiResult<()> {
    cred_store::load()?;
    if prov::stored_credential_values(id, cid).is_none() {
        return Err(ApiError::not_found(format!("Credential '{cid}' not found for '{id}'.")));
    }
    Ok(())
}

/// Stored values of one credential (none when `None` is given), as
/// overrides for discovery and tests of a single-credential plugin.
fn credential_overrides(id: &str, credential_id: Option<&str>) -> ApiResult<std::collections::HashMap<String, String>> {
    let Some(cid) = credential_id.filter(|c| !c.is_empty()) else { return Ok(Default::default()) };
    let f = cred_store::load()?;
    let c = f.find(id, cid).ok_or_else(|| ApiError::not_found(format!("Credential '{cid}' not found for '{id}'.")))?;
    Ok(c.values.iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| (k.clone(), v.clone())).collect())
}

async fn test_provider(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let token = b.str("api_key", Some(""));
    let model = b.str("model", None);
    let extra = b.dict_str("extra");
    let credential_id = b.opt_str("credential_id").filter(|c| !c.is_empty());
    b.finish(&["api_key", "model", "extra", "credential_id"])?;
    let entry = &find_or_404(&id)?;
    // Builtins and opted-in plugins test one account through its own scoped
    // store; a single-credential plugin keeps the stored-values-as-overrides
    // behavior.
    let scoped = credential_id.clone().filter(|_| prov::supports_multiple_credentials(&id));
    let mut overrides = match &scoped {
        Some(cid) => {
            ensure_credential(&id, cid)?;
            Default::default()
        }
        None => credential_overrides(&id, credential_id.as_deref())?,
    };
    overrides.extend(entry_values(entry, &token, &extra).into_iter().filter(|(_, v)| !v.is_empty()));
    let started = std::time::Instant::now();
    let res: Result<(), String> = async {
        let pm = format!("{id}:{model}");
        let p = blocking(move || match scoped {
            Some(cid) => appv3_providers::factory::build_provider_for_credential(Some(&pm), Default::default(), &cid, overrides),
            None => appv3_providers::factory::build_provider_with_overrides(Some(&pm), Default::default(), overrides),
        })
        .await
        .map_err(|e| e.to_string())?;
        let mut kw = appv3_providers::Kwargs::new();
        kw.insert("max_tokens".into(), json!(1));
        p.chat(&[appv3_providers::ChatMessage::user("ping")], None, &kw).await.map_err(|e| e.to_string())?;
        Ok(())
    }
    .await;
    Ok(json(match res {
        Ok(()) => json!({"ok": true, "latency_ms": started.elapsed().as_millis() as i64, "error": null}),
        Err(e) => {
            tracing::warn!("provider_test_failed provider={} error={}", id, e);
            json!({"ok": false, "latency_ms": null, "error": e})
        }
    }))
}

async fn save_provider(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    save_provider_named(id, raw).await
}

/// `PUT /providers/{id}`: set values on one credential — `credential_id`,
/// else the credential in use — creating the provider's first credential
/// when it has none. An empty value clears that field.
async fn save_provider_named(id: String, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let token = b.str("api_key", Some(""));
    let extra = b.dict_str("extra");
    let credential_id = b.opt_str("credential_id");
    b.finish(&["api_key", "extra", "credential_id"])?;
    let entry = &find_or_404(&id)?;
    let values = entry_values(entry, &token, &extra);
    if values.is_empty() {
        return Ok(json(json!({"saved": false})));
    }
    check_value_names(&id, &values)?;
    let explicit = credential_id.is_some();
    let requested = credential_id.clone().unwrap_or_default();
    let current = cred_store::current(&id);
    let pid = id.clone();
    let names: Vec<String> = values.iter().map(|(k, _)| k.clone()).collect();
    let cid = blocking(move || {
        cred_store::update(|f| {
            // The target is resolved against the file as locked here, so a
            // credential removed since `current` was recorded is not
            // chosen: the first stored one is updated instead.
            let existing = match &credential_id {
                Some(t) => f.find(&pid, t).map(|c| c.id.clone()),
                None => current.as_deref().and_then(|t| f.find(&pid, t)).or_else(|| f.provider(&pid).first()).map(|c| c.id.clone()),
            };
            let c = match existing {
                Some(eid) => f.find_mut(&pid, &eid).expect("exists"),
                // A named credential that is gone is not silently recreated.
                None if explicit => return None,
                None => {
                    f.provider_mut(&pid).push(cred_store::Credential::new("Default"));
                    f.provider_mut(&pid).last_mut().expect("pushed")
                }
            };
            for (k, val) in values {
                if val.is_empty() {
                    c.values.shift_remove(&k);
                } else {
                    c.values.insert(k, val);
                }
            }
            Some(c.id.clone())
        })
    })
    .await?
    .ok_or_else(|| ApiError::not_found(format!("Credential '{requested}' not found for '{id}'.")))?;
    cred_store::clear_cooldown(&id, &cid);
    usage::invalidate_usage(&id, Some(&cid));
    let _ = rs::clear_provider_cached_models(&id);
    tracing::info!("provider_credentials_saved provider={} credential={} names={:?}", id, cid, names);
    let default_model = configure_default_model_for(&id).await;
    Ok(json(json!({"saved": true, "credential_id": cid, "default_model": default_model})))
}

/// After a provider gains a credential: when the agent still waits for a
/// model, give it the provider's suggested one (`appv3_providers::suggest`),
/// read from its live model list. A model the user chose is never replaced.
/// Returns the model set (`None` when nothing changed).
async fn configure_default_model_for(id: &str) -> Option<String> {
    if blocking(appv3_agent::manager::agent_model_configured).await {
        return None;
    }
    let entry = prov::find(id)?;
    let live = prov::discover_provider_models(&entry, &prov::saved_overrides(&entry)).await;
    let Some(pm) = appv3_providers::suggest::suggested_model(id, &live) else {
        tracing::info!("default_model_not_set provider={} reason=no_models", id);
        return None;
    };
    let set = set_default_model(pm.clone()).await;
    tracing::info!("default_model_set provider_model={} set={}", pm, set);
    set.then_some(pm)
}

/// Give the default agent (`openagentd.md`) `model` unless it has one.
async fn set_default_model(model: String) -> bool {
    let dir = appv3_agent::profiles::global_dir();
    match blocking(move || appv3_agent::profiles::default::set_model_if_unset(&dir, &model, None)).await {
        Ok(set) => set,
        Err(e) => {
            tracing::warn!("default_model_save_failed error={}", e);
            false
        }
    }
}

// ── credential list ─────────────────────────────────────────────────────────

/// Last four characters of a secret, for telling keys apart.
fn mask(v: &str) -> String {
    let chars: Vec<char> = v.chars().collect();
    if chars.len() <= 8 {
        return "••••".into();
    }
    format!("…{}", chars[chars.len() - 4..].iter().collect::<String>())
}

/// Public metadata of one stored credential (never a secret value).
pub fn credential_meta(entry: &Value, c: &cred_store::Credential, in_use: bool) -> Value {
    let id = s(entry, "id");
    let oauth_kind = s(entry, "kind") == "oauth";
    let cooldown = cred_store::cooldown(id, &c.id);
    let primary = if s(entry, "env_var").is_empty() {
        entry.get("credentials").and_then(|v| v.as_array()).and_then(|a| a.first()).map(|f| s(f, "name").to_string()).unwrap_or_default()
    } else {
        s(entry, "env_var").to_string()
    };
    let secret_names: Vec<String> = entry
        .get("credentials")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter(|f| f.get("secret").and_then(|v| v.as_bool()).unwrap_or(false))
        .map(|f| s(f, "name").to_string())
        .chain(std::iter::once(primary.clone()))
        .collect();
    let hint = match (&c.oauth, c.value(&primary)) {
        (Some(_), _) => Value::Null,
        (None, Some(v)) => json!(mask(v)),
        _ => Value::Null,
    };
    // An opted-in OAuth plugin's values are settings (region, client), not a
    // connected account: without a token document the row needs a reconnect.
    let needs_reconnect = oauth_kind && c.oauth.is_none() && (prov::is_optin_plugin(id) || !c.has_secret());
    let status = if c.disabled {
        "disabled"
    } else if needs_reconnect {
        "needs_reconnect"
    } else if cooldown.is_some() {
        "cooling_down"
    } else {
        "ready"
    };
    let settings_shown: Map<String, Value> = c.values.iter().filter(|(k, _)| !secret_names.contains(k)).map(|(k, v)| (k.clone(), json!(v))).collect();
    json!({
        "id": c.id,
        "label": c.label,
        "disabled": c.disabled,
        "kind": if c.oauth.is_some() || oauth_kind { "oauth" } else { "api_key" },
        "hint": hint,
        "settings": settings_shown,
        "status": status,
        "in_use": in_use && !c.disabled,
        "cooldown_until": cooldown.as_ref().map(|c| c.until as i64),
        "cooldown_reason": cooldown.map(|c| c.reason),
    })
}

/// The credential the provider's next request uses.
fn in_use_id(provider_id: &str, f: &cred_store::CredentialsFile) -> Option<String> {
    cred_store::select(provider_id, &appv3_providers::pool::enabled_credentials(provider_id, f)).map(|c| c.id.clone())
}

/// Every stored credential of `entry`'s provider, in priority order.
pub fn credentials_json(entry: &Value) -> Value {
    let id = s(entry, "id");
    let f = cred_store::snapshot();
    let in_use = in_use_id(id, &f);
    Value::Array(f.provider(id).iter().map(|c| credential_meta(entry, c, in_use.as_deref() == Some(c.id.as_str()))).collect())
}

async fn list_credentials(AxPath(id): AxPath<String>) -> ApiResult<Response> {
    let entry = &find_or_404(&id)?;
    cred_store::load()?;
    Ok(json(json!({
        "provider": id,
        "credentials": credentials_json(entry),
        "env_pinned": appv3_providers::pool::env_pinned(&id),
        "supports_multiple_credentials": prov::supports_multiple_credentials(&id),
        "supports_credential_usage": prov::supports_credential_usage(&id),
        "supports_usage": prov::supports_usage(&id),
    })))
}

async fn add_credential(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let label = b.str("label", Some(""));
    let token = b.str("api_key", Some(""));
    let extra = b.dict_str("extra");
    b.finish(&["label", "api_key", "extra"])?;
    let entry = &find_or_404(&id)?;
    if prov::is_legacy_plugin(&id) && !cred_store::load()?.provider(&id).is_empty() {
        return Err(ApiError::unprocessable(format!("Provider '{id}' keeps a single credential: update the saved one instead of adding another. Existing credentials are kept.")));
    }
    if s(entry, "kind") == "oauth" && token.is_empty() && extra.is_empty() {
        return Err(ApiError::unprocessable("OAuth accounts are added by signing in (GET /api/auth/{provider}/login)."));
    }
    let values: Vec<(String, String)> = entry_values(entry, &token, &extra).into_iter().filter(|(_, v)| !v.is_empty()).collect();
    if values.is_empty() {
        return Err(ApiError::unprocessable("Provide api_key or extra values for the new credential."));
    }
    check_value_names(&id, &values)?;
    let pid = id.clone();
    let label = crate::routes::library::py_strip(&label);
    let c = blocking(move || {
        cred_store::update(|f| {
            let n = f.provider(&pid).len() + 1;
            let mut c = cred_store::Credential::new(if label.is_empty() { format!("Key {n}") } else { label });
            c.values = values.into_iter().collect();
            f.provider_mut(&pid).push(c.clone());
            c
        })
    })
    .await?;
    let _ = rs::clear_provider_cached_models(&id);
    tracing::info!("provider_credential_added provider={} credential={}", id, c.id);
    let mut meta = credential_meta(entry, &c, false);
    let default_model = configure_default_model_for(&id).await;
    if let Some(o) = meta.as_object_mut() {
        o.insert("default_model".into(), json!(default_model));
    }
    Ok(json_code(201, meta))
}

async fn update_credential(AxPath((id, cid)): AxPath<(String, String)>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let has = |k: &str| v.as_object().is_some_and(|o| o.contains_key(k));
    let label = b.opt_str("label");
    let disabled = if has("disabled") { Some(b.bool("disabled", None)) } else { None };
    let token = b.str("api_key", Some(""));
    let extra = b.dict_str("extra");
    b.finish(&["label", "disabled", "api_key", "extra"])?;
    let entry = &find_or_404(&id)?;
    let values = entry_values(entry, &token, &extra);
    check_value_names(&id, &values)?;
    let (pid, c2) = (id.clone(), cid.clone());
    let updated = blocking(move || {
        cred_store::update(|f| {
            let c = f.find_mut(&pid, &c2)?;
            if let Some(l) = label {
                c.label = crate::routes::library::py_strip(&l);
            }
            if let Some(d) = disabled {
                c.disabled = d;
            }
            for (k, val) in values {
                if val.is_empty() {
                    c.values.shift_remove(&k);
                } else {
                    c.values.insert(k, val);
                }
            }
            Some(c.clone())
        })
    })
    .await?;
    let c = updated.ok_or_else(|| ApiError::not_found(format!("Credential '{cid}' not found for '{id}'.")))?;
    if !token.is_empty() || !extra.is_empty() {
        usage::invalidate_usage(&id, Some(&cid));
        cred_store::clear_cooldown(&id, &cid);
        let _ = rs::clear_provider_cached_models(&id);
    }
    let in_use = in_use_id(&id, &cred_store::snapshot());
    Ok(json(credential_meta(entry, &c, in_use.as_deref() == Some(cid.as_str()))))
}

async fn delete_credential(AxPath((id, cid)): AxPath<(String, String)>) -> ApiResult<Response> {
    let entry = &find_or_404(&id)?;
    let (pid, c2) = (id.clone(), cid.clone());
    let removed = blocking(move || cred_store::update(|f| f.remove(&pid, &c2).is_some())).await?;
    if !removed {
        return Err(ApiError::not_found(format!("Credential '{cid}' not found for '{id}'.")));
    }
    cred_store::clear_cooldown(&id, &cid);
    usage::invalidate_usage(&id, Some(&cid));
    if !prov::provider_is_configured(entry) {
        let _ = rs::forget_provider_models(&id);
    }
    tracing::info!("provider_credential_removed provider={} credential={}", id, cid);
    Ok(json(json!({"ok": true, "provider": id, "credential_id": cid})))
}

async fn order_credentials(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let ids = b.list_str("ids");
    b.finish(&["ids"])?;
    let entry = &find_or_404(&id)?;
    let pid = id.clone();
    let ok = blocking(move || {
        cred_store::update(|f| {
            let Some(list) = f.providers.get_mut(&pid) else { return ids.is_empty() };
            let mut have: Vec<&str> = list.iter().map(|c| c.id.as_str()).collect();
            let mut want: Vec<&str> = ids.iter().map(String::as_str).collect();
            have.sort_unstable();
            want.sort_unstable();
            if have != want {
                return false;
            }
            list.sort_by_key(|c| ids.iter().position(|i| *i == c.id));
            true
        })
    })
    .await?;
    if !ok {
        return Err(ApiError::unprocessable("ids must list every credential of the provider exactly once."));
    }
    // A reorder states the user's preference now: the next request uses the
    // new first ready credential instead of sticking to the current one.
    cred_store::clear_current(&id);
    tracing::info!("provider_credentials_reordered provider={}", id);
    Ok(json(json!({"provider": id, "credentials": credentials_json(entry)})))
}

/// `POST /settings/default-model`: give the default agent (`openagentd.md`)
/// a model when it has none yet. Takes `provider_model`
/// (`<provider>:<model>`), or `provider` to use that provider's suggested
/// model from its live list.
async fn default_model(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let pm = b.opt_str("provider_model").map(|p| crate::routes::library::py_strip(&p));
    let provider = b.opt_str("provider").map(|p| crate::routes::library::py_strip(&p)).filter(|p| !p.is_empty());
    if b.errs.is_empty() && pm.is_none() && provider.is_none() {
        b.value_error("provider_model", "Provide provider_model or provider", Value::Null);
    }
    if b.errs.is_empty() && pm.as_deref().is_some_and(|p| !p.contains(':')) {
        let input = v.get("provider_model").cloned().unwrap_or(Value::Null);
        b.value_error("provider_model", "provider_model must use '<provider>:<model>' format", input);
    }
    b.finish(&["provider_model", "provider"])?;
    let pm = match pm {
        Some(pm) => pm,
        None => {
            let id = provider.unwrap_or_default();
            let entry = &find_or_404(&id)?;
            let live = prov::discover_provider_models(entry, &prov::saved_overrides(entry)).await;
            appv3_providers::suggest::suggested_model(&id, &live).ok_or_else(|| ApiError::unprocessable(format!("{} lists no models to use.", s(entry, "label"))))?
        }
    };
    let set = set_default_model(pm.clone()).await;
    Ok(json(json!({"provider_model": pm, "set": set})))
}
