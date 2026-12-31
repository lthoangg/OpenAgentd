//! Provider usage snapshots, plus
//! the usage modules (`openrouter`, `deepseek`, `codex`, `copilot`, `grok`).

use crate::providers::{self as prov, CredentialStore};
use appv3_core::runtime_settings as rs;
use appv3_providers::oauth::TokenSlot;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::time::Duration;

#[derive(Clone, Debug)]
pub enum UsageError {
    Unsupported(String),
    Credentials(String),
    Unavailable(String),
    UnavailableWithData(Value),
    /// The request names a credential the provider cannot scope to (a
    /// plugin that has not opted in to multiple credentials).
    Rejected(String),
    RateLimited {
        retry_after: Option<u64>,
        retry_at: Option<i64>,
        last_good: Option<Value>,
    },
}

impl UsageError {
    pub fn msg(&self) -> String {
        match self {
            UsageError::Unsupported(m) | UsageError::Credentials(m) | UsageError::Unavailable(m) | UsageError::Rejected(m) => m.clone(),
            UsageError::RateLimited { .. } => "Usage is rate-limited.".into(),
            UsageError::UnavailableWithData(_) => "Provider usage is unavailable right now.".into(),
        }
    }

    pub(crate) fn rate_limited(retry_after: Option<u64>) -> Self {
        Self::RateLimited { retry_after, retry_at: None, last_good: None }
    }
}

const BUILTIN_USAGE_PROVIDERS: [(&str, &str); 5] =
    [("codex", "ChatGPT"), ("copilot", "GitHub Copilot"), ("grok", "Grok Build"), ("openrouter", "OpenRouter"), ("deepseek", "DeepSeek")];

fn oauth_err(e: appv3_providers::codex::UsageError) -> UsageError {
    match e {
        appv3_providers::codex::UsageError::Credentials(m) => UsageError::Credentials(m),
        appv3_providers::codex::UsageError::Unavailable(m) => UsageError::Unavailable(m),
        appv3_providers::codex::UsageError::RateLimited { retry_after } => UsageError::rate_limited(retry_after),
    }
}

fn limit(limit_id: &str, limit_name: &str, credits: Value, spend: Value, plan_type: &str) -> Value {
    json!({
        "limit_id": limit_id, "limit_name": limit_name, "primary": null, "secondary": null,
        "credits": credits, "spend": spend, "plan_type": plan_type, "rate_limit_reached_type": null,
        "reset_credits_available": null, "period_start_at": null, "period_end_at": null,
    })
}

fn resolve_key(var: &str, missing: &str, credential: Option<(&str, &str)>) -> Result<String, UsageError> {
    if let Some((pid, cid)) = credential {
        let f = appv3_core::credentials::snapshot();
        let Some(c) = f.find(pid, cid) else { return Err(UsageError::Credentials(format!("Credential '{cid}' not found."))) };
        return c.value(var).map(String::from).ok_or_else(|| UsageError::Credentials(missing.into()));
    }
    let owner = appv3_providers::credentials_migration::owner_of(var);
    let k = CredentialStore::for_provider(owner.as_deref().unwrap_or(""), HashMap::new()).get(var);
    if k.is_empty() {
        return Err(UsageError::Credentials(missing.into()));
    }
    Ok(k)
}

fn client() -> reqwest::Client {
    prov::reqwest_client()
}

fn num(v: Option<&Value>) -> Option<f64> {
    v.filter(|x| x.is_number()).and_then(|x| x.as_f64())
}

fn fmt_balance(a: f64) -> String {
    if 0.0 < a && a < 0.01 {
        format!("${a:.4}")
    } else {
        format!("${a:.2}")
    }
}

async fn openrouter_usage(credential_id: Option<&str>) -> Result<Value, UsageError> {
    let key = resolve_key("OPENROUTER_API_KEY", "OpenRouter API key not configured.", credential_id.map(|c| ("openrouter", c)))?;
    let auth = format!("Bearer {key}");
    let c = client();
    let get = |url: &'static str| c.get(url).header("Authorization", auth.clone()).header("Accept", "application/json").timeout(Duration::from_secs(5)).send();
    let mut credits: Option<Value> = None;
    if let Ok(r) = get("https://openrouter.ai/api/v1/credits").await {
        if r.status().as_u16() == 200 {
            if let Ok(b) = r.json::<Value>().await {
                credits = b.get("data").filter(|d| d.is_object()).cloned();
            }
        }
    }
    let mut keyd: Option<Value> = None;
    match get("https://openrouter.ai/api/v1/auth/key").await {
        Err(e) => return Err(UsageError::Unavailable(e.to_string())),
        Ok(r) => {
            let st = r.status().as_u16();
            if st == 401 || st == 403 {
                return Err(UsageError::Credentials("Invalid OpenRouter API key.".into()));
            }
            if st == 200 {
                let b = r.json::<Value>().await.map_err(|e| UsageError::Unavailable(e.to_string()))?;
                keyd = b.get("data").filter(|d| d.is_object()).cloned();
            } else if st >= 500 {
                return Err(UsageError::Unavailable(format!("OpenRouter key API returned HTTP {st}")));
            }
        }
    }
    if credits.is_none() && keyd.is_none() {
        return Err(UsageError::Unavailable("Unable to reach OpenRouter usage API.".into()));
    }
    let (mut balance, mut has_credits, mut unlimited) = (None::<String>, true, false);
    if let Some(cd) = &credits {
        if let Some(tc) = num(cd.get("total_credits")) {
            let used = num(cd.get("total_usage")).unwrap_or(0.0);
            let remaining = (tc - used).max(0.0);
            balance = Some(fmt_balance(remaining));
            has_credits = remaining > 0.0 || tc > used;
        }
    }
    let (mut spend, mut label, mut free) = (Value::Null, None::<String>, false);
    if let Some(kd) = &keyd {
        label = kd.get("label").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
        free = kd.get("is_free_tier").map(|v| v.as_bool().unwrap_or(!v.is_null())).unwrap_or(false);
        let key_limit = num(kd.get("limit"));
        let key_usage = num(kd.get("usage")).unwrap_or(0.0);
        let remaining = num(kd.get("limit_remaining"));
        match key_limit {
            Some(l) if l > 0.0 => {
                let rem = remaining.unwrap_or((l - key_usage).max(0.0));
                let reached = key_usage >= l || remaining.map(|r| r <= 0.0).unwrap_or(false);
                spend = json!({"reached": reached, "source": null, "limit": l, "used": key_usage, "remaining": rem, "used_percent": key_usage / l * 100.0, "resets_at": null});
            }
            Some(0.0) => {
                spend = json!({"reached": true, "source": null, "limit": 0.0, "used": key_usage, "remaining": 0.0, "used_percent": 100.0, "resets_at": null});
            }
            _ => {}
        }
        if balance.is_none() {
            if let Some(r) = remaining {
                balance = Some(fmt_balance(r));
                has_credits = r > 0.0;
                unlimited = false;
            } else if key_limit.is_none() {
                has_credits = true;
                unlimited = true;
                if key_usage > 0.0 {
                    balance = Some(format!("{} used", fmt_balance(key_usage)));
                }
            } else {
                has_credits = true;
                unlimited = false;
            }
        }
    }
    let plan = if free { "Free tier".to_string() } else { label.clone().unwrap_or_else(|| "Pay-as-you-go".into()) };
    let name = match &label {
        Some(l) => format!("OpenRouter ({l})"),
        None => "OpenRouter Credits".into(),
    };
    let credits_obj = json!({"has_credits": has_credits, "unlimited": unlimited, "balance": balance});
    Ok(json!({"provider": "openrouter", "limits": [limit("openrouter", &name, credits_obj, spend, &plan)]}))
}

fn py_float(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        Value::Bool(b) => Some(f64::from(u8::from(*b))),
        _ => None,
    }
}

fn fmt_currency(amount: &Value, currency: &str) -> String {
    let Some(val) = py_float(amount) else {
        let shown = match amount {
            Value::String(s) => s.clone(),
            o => appv3_core::pyjson::py_str(o),
        };
        return format!("{shown} {currency}");
    };
    match currency.to_uppercase().as_str() {
        "USD" => format!("${val:.2}"),
        "CNY" => format!("¥{val:.2}"),
        _ => format!("{val:.2} {currency}"),
    }
}

async fn deepseek_usage(credential_id: Option<&str>) -> Result<Value, UsageError> {
    let key = resolve_key("DEEPSEEK_API_KEY", "DeepSeek API key not configured.", credential_id.map(|c| ("deepseek", c)))?;
    let r = client()
        .get("https://api.deepseek.com/user/balance")
        .header("Authorization", format!("Bearer {key}"))
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| UsageError::Unavailable(e.to_string()))?;
    let st = r.status().as_u16();
    if st == 401 || st == 403 {
        return Err(UsageError::Credentials("Invalid DeepSeek API key.".into()));
    }
    if st != 200 {
        return Err(UsageError::Unavailable(format!("DeepSeek balance API returned HTTP {st}")));
    }
    let data: Value = r.json().await.map_err(|e| UsageError::Unavailable(e.to_string()))?;
    if !data.is_object() {
        return Err(UsageError::Unavailable("Malformed DeepSeek balance response".into()));
    }
    let available = data.get("is_available").map(|v| v.as_bool().unwrap_or(!v.is_null())).unwrap_or(false);
    let infos: Vec<Value> = data.get("balance_infos").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut formatted = vec![];
    let mut positive = false;
    for item in &infos {
        if !item.is_object() {
            continue;
        }
        let currency = item.get("currency").map(|c| c.as_str().map(String::from).unwrap_or_else(|| appv3_core::pyjson::py_str(c))).unwrap_or_else(|| "USD".into());
        let total = item.get("total_balance").cloned().unwrap_or(json!("0.00"));
        if py_float(&total).unwrap_or(0.0) > 0.0 {
            positive = true;
            formatted.push(fmt_currency(&total, &currency));
        }
    }
    let balance = if !formatted.is_empty() {
        formatted.join(" / ")
    } else if let Some(first) = infos.first() {
        let curr = first.get("currency").and_then(|c| c.as_str()).unwrap_or("USD");
        let tot = first.get("total_balance").cloned().unwrap_or(json!("0.00"));
        fmt_currency(&tot, curr)
    } else {
        "$0.00".into()
    };
    let credits = json!({"has_credits": available || positive, "unlimited": false, "balance": balance});
    Ok(json!({"provider": "deepseek", "limits": [limit("deepseek", "DeepSeek Balance", credits, Value::Null, "Pay-as-you-go")]}))
}

/// The OAuth account `credential_id` names, else the one next in turn.
fn slot(provider_id: &str, credential_id: Option<&str>) -> Result<TokenSlot, UsageError> {
    match credential_id {
        Some(cid) => {
            let s = TokenSlot::new(provider_id, cid);
            if !s.exists() {
                return Err(UsageError::Credentials(format!("Credential '{cid}' not found.")));
            }
            Ok(s)
        }
        None if appv3_providers::pool::env_pinned(provider_id) => Ok(TokenSlot::new(provider_id, "")),
        None => Ok(TokenSlot::active(provider_id)),
    }
}

/// `get_provider_usage` — of one stored credential when `credential_id`
/// is given, else of the credential next in turn.
async fn fetch_provider_usage(provider_id: &str, credential_id: Option<&str>) -> Result<Value, UsageError> {
    match provider_id {
        appv3_providers::hosted_model::PROVIDER_ID => appv3_providers::hosted_model::usage().await.map_err(hosted_error),
        "openrouter" => openrouter_usage(credential_id).await,
        "deepseek" => deepseek_usage(credential_id).await,
        "codex" => appv3_providers::codex::get_usage_for(&slot("codex", credential_id)?).await.map_err(oauth_err),
        "copilot" => appv3_providers::copilot::get_usage_for(&slot("copilot", credential_id)?).await.map_err(oauth_err),
        "grok" => appv3_providers::grok::get_usage_for(&slot("grok", credential_id)?).await.map_err(oauth_err),
        id => match appv3_providers::plugin::find_provider_plugin(id) {
            Some(p) if p.has_usage() => {
                let store = plugin_usage_store(id, p.info().supports_multiple_credentials, credential_id)?;
                p.get_usage(&store).await.map_err(|e| match e {
                    appv3_providers::plugin::PluginUsageError::Value(m) => UsageError::Credentials(m),
                    appv3_providers::plugin::PluginUsageError::Other(m) => UsageError::Unavailable(m),
                    appv3_providers::plugin::PluginUsageError::RateLimited { retry_after } => UsageError::rate_limited(retry_after),
                })
            }
            _ => Err(UsageError::Unsupported(id.to_string())),
        },
    }
}

/// Drops the hosted model's allowance of every account: the sign-in changed.
pub(crate) fn forget_hosted_usage() {
    cache().invalidate(appv3_providers::hosted_model::PROVIDER_ID, None);
}

fn hosted_error(e: appv3_providers::hosted_model::HostedError) -> UsageError {
    use appv3_providers::hosted_model::HostedError as H;
    match e {
        H::SignedOut => UsageError::Credentials(e.to_string()),
        H::NotAvailable => UsageError::Rejected(e.to_string()),
        H::Unreachable(_) | H::Malformed | H::NoModels => UsageError::Unavailable(e.to_string()),
    }
}

fn cache() -> &'static crate::usage_cache::UsageCache {
    static CACHE: std::sync::OnceLock<crate::usage_cache::UsageCache> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

fn usage_key(provider: &str, credential_id: Option<&str>) -> Result<crate::usage_cache::Key, UsageError> {
    if !prov::supports_usage(provider) {
        return Err(UsageError::Unsupported(provider.into()));
    }
    // The hosted model's allowance is the signed-in account's: cached under its
    // scope, and never served to, or kept past, another. A client that asks
    // for an account's scope (`credential_id`) gets nothing once it is gone.
    if prov::hosted(provider) {
        let signed_out = || hosted_error(appv3_providers::hosted_model::HostedError::SignedOut);
        let scope = appv3_providers::hosted_model::account_scope().ok_or_else(signed_out)?;
        if credential_id.is_some_and(|c| c != scope) {
            return Err(signed_out());
        }
        return Ok(crate::usage_cache::Key { provider: provider.into(), credential: Some(scope) });
    }
    if credential_id.is_some() && !prov::supports_credential_usage(provider) {
        return Err(UsageError::Rejected("This provider does not support per-account usage.".into()));
    }
    let credential = match credential_id {
        Some(id) => {
            let file = appv3_core::credentials::snapshot();
            let account = file.find(provider, id).ok_or_else(|| UsageError::Credentials("Account not found.".into()))?;
            if account.disabled {
                return Err(UsageError::Rejected("Usage is paused for this disabled account.".into()));
            }
            let oauth = prov::find(provider).is_some_and(|entry| prov::s(&entry, "kind") == "oauth");
            if oauth && account.oauth.is_none() && (prov::is_optin_plugin(provider) || !account.has_secret()) {
                return Err(UsageError::Credentials("Reconnect this account to check usage.".into()));
            }
            Some(id.to_string())
        }
        None if !prov::supports_credential_usage(provider) || appv3_providers::pool::env_pinned(provider) => None,
        None => appv3_providers::pool::active_credential(provider).map(|account| account.id),
    };
    Ok(crate::usage_cache::Key { provider: provider.into(), credential })
}

/// Both summary and profile reads resolve to the same account gate before fetching.
pub async fn get_usage(provider: &str, credential_id: Option<&str>, force: bool) -> Result<Value, UsageError> {
    let key = usage_key(provider, credential_id)?;
    let resolved = key.credential.clone();
    let usage = cache()
        .get(key, force, || async {
            let result = fetch_provider_usage(provider, resolved.as_deref()).await;
            // A token refresh can revoke the sign-in without going through an API route.
            usage_key(provider, resolved.as_deref())?;
            result
        })
        .await?;
    if let Some(id) = resolved.as_deref() {
        let now = chrono::Utc::now().timestamp() as f64;
        appv3_core::credentials::note_nearly_full(provider, id, nearly_full_until(&usage, now));
        appv3_core::credentials::note_usage_limit(provider, id, limit_reached_until(&usage, now));
    }
    Ok(usage)
}

/// Percent used from which the account rotation starts new sessions elsewhere.
const NEARLY_FULL_PERCENT: f64 = 90.0;
/// A usage reading says nothing about the rotation after this long.
const READING_AGE_S: f64 = 30.0 * 60.0;

/// Until when (unix seconds) a reading says its account is nearly full:
/// when the last of its nearly used-up limits resets, or the reading is too
/// old. `None` with room. Only the first limit's windows are the account's,
/// the others belong to one model; a spend cap counts from any limit (as
/// `usageLimitReached` in `web/src/lib/run-settings.ts` reads them).
fn nearly_full_until(usage: &Value, now: f64) -> Option<f64> {
    let limits = usage.get("limits")?.as_array()?;
    let windows = limits.first().into_iter().flat_map(|l| [&l["primary"], &l["secondary"]]);
    let resets = windows
        .chain(limits.iter().map(|l| &l["spend"]))
        .filter(|w| w["used_percent"].as_f64().is_some_and(|p| p >= NEARLY_FULL_PERCENT) || w["reached"] == json!(true))
        .map(|w| w["resets_at"].as_f64().unwrap_or(f64::INFINITY))
        .filter(|at| *at > now);
    resets.reduce(f64::max).map(|at| at.min(now + READING_AGE_S))
}

/// Until when (unix seconds) a reading says its account is at an
/// account-wide limit: the last of its reached limits that reset in the
/// future. `None` with room, with no reset time, or when the limit has
/// reset since. Only the first limit's windows are the account's, the
/// others belong to one model; a spend cap counts from any limit (as
/// `usageLimitReached` in `web/src/lib/run-settings.ts` reads them).
fn limit_reached_until(usage: &Value, now: f64) -> Option<f64> {
    let limits = usage.get("limits")?.as_array()?;
    let windows = limits.first().into_iter().flat_map(|l| [&l["primary"], &l["secondary"]]);
    let resets = windows
        .filter(|w| w["used_percent"].as_f64().is_some_and(|p| p >= 100.0))
        .chain(limits.iter().map(|l| &l["spend"]).filter(|s| s["reached"] == json!(true)))
        .filter_map(|w| w["resets_at"].as_f64())
        .filter(|at| *at > now);
    resets.reduce(f64::max)
}

pub fn invalidate_usage(provider: &str, credential_id: Option<&str>) {
    if let Some(id) = credential_id {
        appv3_core::credentials::note_nearly_full(provider, id, None);
        appv3_core::credentials::note_usage_limit(provider, id, None);
    }
    cache().invalidate(provider, credential_id.filter(|_| prov::supports_credential_usage(provider)));
}

/// The store a plugin's `getUsage` reads. A plugin that opted in to
/// multiple credentials gets the named account's scoped store, else the
/// account next in turn (so its OAuth reads bind to a real row). A legacy plugin
/// has one credential: naming one is refused, not silently ignored.
fn plugin_usage_store(id: &str, multiple: bool, credential_id: Option<&str>) -> Result<CredentialStore, UsageError> {
    match (credential_id, multiple) {
        (Some(cid), true) => {
            if appv3_core::credentials::snapshot().find(id, cid).is_none() {
                return Err(UsageError::Credentials(format!("Credential '{cid}' not found.")));
            }
            Ok(CredentialStore::for_account(id, cid))
        }
        (Some(_), false) => Err(UsageError::Rejected(format!("Provider '{id}' does not support per-credential usage; it keeps a single credential."))),
        (None, true) if appv3_providers::pool::env_pinned(id) => Ok(CredentialStore::for_provider(id, HashMap::new())),
        (None, true) => Ok(match appv3_providers::pool::active_credential(id) {
            Some(c) => CredentialStore::for_account(id, &c.id),
            None => CredentialStore::for_provider(id, HashMap::new()),
        }),
        (None, false) => Ok(CredentialStore::for_provider(id, HashMap::new())),
    }
}

/// `consume_provider_reset` — codex only.
pub async fn consume_provider_reset(provider_id: &str, credential_id: Option<&str>) -> Result<Value, UsageError> {
    if provider_id == "codex" {
        let key = usage_key(provider_id, credential_id)?;
        let res = appv3_providers::codex::consume_reset(None, &slot("codex", credential_id)?).await.map_err(oauth_err)?;
        cache().invalidate_measurements(&key).await;
        if let Some(id) = key.credential.as_deref() {
            appv3_core::credentials::note_nearly_full(provider_id, id, None);
            // The redeemed reset gives the account room: the reading's
            // cooldown lifts, a refusal's stays.
            appv3_core::credentials::note_usage_limit(provider_id, id, None);
        }
        return Ok(res);
    }
    Err(UsageError::Unsupported(format!("Rate limit reset unsupported for '{provider_id}'.")))
}

// ── summary ─────────────────────────────────────────────────────────────────

const ITEM_TIMEOUT: Duration = Duration::from_secs(6);

fn candidates(rt: &rs::RuntimeSettings) -> Vec<(String, String)> {
    let mut out = vec![];
    for (id, fallback) in BUILTIN_USAGE_PROVIDERS {
        if rt.providers.get(id).map(|p| p.is_disconnected).unwrap_or(false) {
            continue;
        }
        let entry = prov::find(id).unwrap_or_else(|| json!({"id": id, "label": fallback, "kind": "oauth"}));
        if !prov::provider_is_configured(&entry) {
            continue;
        }
        let label = entry.get("label").and_then(|v| v.as_str()).unwrap_or(fallback);
        out.push((id.to_string(), label.to_string()));
    }
    // The hosted model, once its card says Connected: signed in, with
    // models listed for the account.
    let hosted = appv3_providers::hosted_model::PROVIDER_ID;
    let hosted_ui = prov::ui(rt, hosted);
    if prov::hosted(hosted) && !hosted_ui.is_disconnected && !hosted_ui.cached_models.is_empty() {
        if let Some(entry) = prov::find(hosted).filter(prov::provider_is_configured) {
            let label = entry.get("label").and_then(|v| v.as_str()).unwrap_or(hosted);
            out.push((hosted.to_string(), label.to_string()));
        }
    }
    for p in appv3_providers::plugin::provider_plugins() {
        if !p.has_usage() {
            continue;
        }
        let info = p.info();
        if rt.providers.get(&info.id).map(|x| x.is_disconnected).unwrap_or(false) {
            continue;
        }
        let entry = prov::find(&info.id).unwrap_or_else(|| json!({"id": info.id, "label": info.label, "kind": info.kind}));
        if !prov::provider_is_configured(&entry) {
            continue;
        }
        out.push((info.id.clone(), info.label.clone()));
    }
    out
}

fn norm(s: &str) -> String {
    s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect()
}

fn filter_visible(mut usage: Value, visible: &[String]) -> Value {
    let vis: Vec<String> = visible.iter().map(|m| norm(m)).filter(|m| !m.is_empty()).collect();
    let Some(limits) = usage.get("limits").and_then(|l| l.as_array()).cloned() else { return usage };
    if vis.is_empty() || limits.is_empty() {
        return usage;
    }
    let kept: Vec<Value> = limits
        .into_iter()
        .filter(|l| {
            let n = l.get("limit_id").and_then(|v| v.as_str()).map(norm).unwrap_or_default();
            !n.is_empty() && vis.iter().any(|v| n.contains(v.as_str()) || v.contains(n.as_str()))
        })
        .collect();
    if !kept.is_empty() {
        usage["limits"] = Value::Array(kept);
    }
    usage
}

fn item(provider: &str, label: &str, status: &str, error: Option<String>, usage: Value) -> Value {
    json!({"provider": provider, "label": label, "status": status, "error": error, "usage": usage, "stale": false})
}

async fn fetch_item(provider: String, label: String, visible: Vec<String>, force: bool) -> Value {
    let res = tokio::time::timeout(ITEM_TIMEOUT, get_usage(&provider, None, force)).await;
    let err = match res {
        Ok(Ok(u)) => {
            return item(&provider, &label, "ok", None, filter_visible(u, &visible));
        }
        Ok(Err(UsageError::RateLimited { retry_after, retry_at, last_good })) => {
            let stale = last_good.is_some();
            let mut it = item(&provider, &label, "rate_limited", Some("Usage is rate-limited.".into()), last_good.map(|u| filter_visible(u, &visible)).unwrap_or(Value::Null));
            it["stale"] = json!(stale);
            it["retry_after"] = json!(retry_after);
            it["retry_at"] = json!(retry_at);
            return it;
        }
        Ok(Err(UsageError::UnavailableWithData(usage))) => {
            let mut it = item(&provider, &label, "unavailable", Some("Provider usage is unavailable right now.".into()), filter_visible(usage, &visible));
            it["stale"] = json!(true);
            return it;
        }
        Ok(Err(UsageError::Credentials(_))) => return item(&provider, &label, "credentials_missing", Some("Reconnect this account to check usage.".into()), Value::Null),
        Ok(Err(_)) => "Provider usage is unavailable right now.".to_string(),
        Err(_) => "Timed out waiting for provider usage.".to_string(),
    };
    let last_good = match usage_key(&provider, None) {
        Ok(key) => cache().last_good(&key).await,
        Err(_) => None,
    };
    let stale = last_good.is_some();
    let mut it = item(&provider, &label, "unavailable", Some(err), last_good.map(|u| filter_visible(u, &visible)).unwrap_or(Value::Null));
    it["stale"] = json!(stale);
    it
}

/// The account the provider's next new session uses, named, when it pools more
/// than one: the tray says whose limits it shows. One account (or one an
/// exported variable overrides) needs no name.
fn next_account(provider: &str) -> Option<String> {
    use appv3_providers::pool;
    if !pool::is_poolable(provider) || pool::env_pinned(provider) {
        return None;
    }
    let file = appv3_core::credentials::snapshot();
    if pool::enabled_credentials(provider, &file).len() < 2 {
        return None;
    }
    pool::active_credential(provider).map(|c| pool::label_of(&c))
}

async fn fresh_snapshot(force: bool) -> Value {
    let rt = rs::load_runtime_settings().unwrap_or_default();
    let cands = candidates(&rt);
    let items = futures::future::join_all(cands.into_iter().map(|(p, l)| {
        let vis = rt.providers.get(&p).map(|x| x.visible_models.clone()).unwrap_or_default();
        let account = next_account(&p);
        async move {
            let mut it = fetch_item(p, l, vis, force).await;
            it["account"] = json!(account);
            it
        }
    }))
    .await;
    json!({"items": items, "checked_at": chrono::Utc::now().timestamp(), "cached": false})
}

/// `get_connected_provider_usage_summary`.
pub async fn usage_summary(force_refresh: bool) -> Value {
    fresh_snapshot(force_refresh).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reading_marks_an_account_nearly_full_until_its_limits_reset() {
        let until = |limits: Value| nearly_full_until(&json!({"limits": limits}), 1000.0);
        let window = |used: f64, at: Value| json!({"used_percent": used, "resets_at": at});
        assert_eq!(until(json!([{"primary": window(89.9, json!(1600)), "secondary": null, "spend": null}])), None);
        assert_eq!(until(json!([{"primary": window(90.0, json!(1600)), "secondary": window(10.0, json!(9000))}])), Some(1600.0));
        assert_eq!(until(json!([{"primary": window(95.0, json!(1300)), "secondary": window(92.0, json!(1700))}])), Some(1700.0), "the last of them");
        assert_eq!(until(json!([{"primary": window(99.0, json!(90000))}])), Some(2800.0), "no longer than a reading counts");
        assert_eq!(until(json!([{"primary": window(99.0, Value::Null)}])), Some(2800.0));
        assert_eq!(until(json!([{"primary": window(100.0, json!(900))}])), None, "it has reset since");
        assert_eq!(until(json!([{"primary": window(5.0, Value::Null)}, {"primary": window(100.0, Value::Null)}])), None, "another model's limit");
        assert_eq!(until(json!([{}, {"spend": {"reached": true, "resets_at": null}}])), Some(2800.0));
        assert_eq!(until(json!([])), None);
        assert_eq!(nearly_full_until(&json!({}), 1000.0), None);
    }

    /// What cools the whole account: an account-wide limit reached, with a
    /// reset in the future. A model's own limit, a reached limit with no
    /// reset time, and one that has reset since do not cool it.
    #[test]
    fn a_reading_cools_an_account_only_for_an_account_wide_limit_with_a_reset() {
        let until = |limits: Value| limit_reached_until(&json!({"limits": limits}), 1000.0);
        let window = |used: f64, at: Value| json!({"used_percent": used, "resets_at": at});
        assert_eq!(until(json!([{"primary": window(100.0, json!(1600))}])), Some(1600.0));
        assert_eq!(until(json!([{"primary": window(20.0, json!(1600)), "secondary": window(100.0, json!(2000))}])), Some(2000.0), "the last of the account's windows");
        assert_eq!(until(json!([{"primary": window(99.9, json!(1600))}])), None, "not reached");
        assert_eq!(until(json!([{}, {"primary": window(100.0, json!(9000))}])), None, "another model's limit");
        assert_eq!(until(json!([{"primary": window(100.0, Value::Null)}])), None, "no reset time");
        assert_eq!(until(json!([{"primary": window(100.0, json!(900))}])), None, "it has reset since");
        assert_eq!(until(json!([{}, {"spend": {"reached": true, "resets_at": json!(1500)}}])), Some(1500.0), "a spend cap is the account's");
        assert_eq!(until(json!([{"spend": {"reached": true, "resets_at": Value::Null}}])), None);
        assert_eq!(until(json!([])), None);
        assert_eq!(limit_reached_until(&json!({}), 1000.0), None);
    }
}
