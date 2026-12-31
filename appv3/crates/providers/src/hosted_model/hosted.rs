//! What the hosted endpoint says about itself, read with the account's
//! model token: `GET /models` (which models there are) and `GET /usage`
//! (how much of the allowance is used, and when it resets).
//!
//! - The endpoint is the only source. A model id is whatever `/models`
//!   lists; an empty or unreadable answer lists none, and no id, quota or
//!   reset is ever supplied here.
//! - The last catalog is kept in memory for the account that read it
//!   ([`cached_models`]). A new token source (a sign-in, a sign-out, another
//!   account) forgets it, and a read that finishes after the account changed
//!   is dropped. A service that cannot answer leaves the catalog as it was;
//!   a refusal, an empty or an unreadable answer clears it.
//! - A failed read starts a short back-off for *implicit* probes of that
//!   account (a registry read, a restart: [`implicit_probe_allowed`]), so a
//!   service that is down does not slow every registry fetch. A person's own
//!   read ([`refresh_models`]) is never held back, and a good answer ends it.
//! - The catalog also says which models take a continued body
//!   ([`continues`]); an endpoint that then refuses one is not asked again
//!   before the next read. Likewise which models take video, and how much
//!   of it ([`files_offer`]).
//! - A 401 gets one new token and one retry, as a chat request does
//!   ([`super::with_token`]).

use super::{base_url, with_token, ModelToken, PROVIDER_ID, SIGN_IN, UNAVAILABLE};
use crate::media::MAX_MEDIA_BYTES;
use crate::openai::shared_client;
use crate::plugin::{usage_response, UsageLimit, UsageTokens, UsageWindow};
use crate::types::ProviderError;
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, Instant};

const TIMEOUT: Duration = Duration::from_secs(10);

/// Why the endpoint's models or allowance could not be read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HostedError {
    /// No account on this device, or this device is no longer in it.
    SignedOut,
    /// The account has no access: the cloud issues it no token, or the
    /// endpoint refuses the token it has.
    NotAvailable,
    /// No usable answer now (offline, busy, an error): worth asking again.
    Unreachable(String),
    /// An answer that is not the documented shape.
    Malformed,
    /// A readable catalog with no model in it.
    NoModels,
}

impl HostedError {
    /// The name the API and the web client branch on.
    pub fn code(&self) -> &'static str {
        match self {
            HostedError::SignedOut => "signed_out",
            HostedError::NotAvailable => "unavailable",
            HostedError::Unreachable(_) => "unreachable",
            HostedError::Malformed => "malformed",
            HostedError::NoModels => "empty",
        }
    }
}

impl std::fmt::Display for HostedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            HostedError::SignedOut => SIGN_IN,
            HostedError::NotAvailable => UNAVAILABLE,
            HostedError::Unreachable(_) => "The free model can't be reached right now.",
            HostedError::Malformed => "The free model's service gave an answer the app can't read.",
            HostedError::NoModels => "The free model lists no model for this account.",
        })
    }
}

impl std::error::Error for HostedError {}

impl From<ProviderError> for HostedError {
    fn from(e: ProviderError) -> Self {
        match e {
            ProviderError::Auth(m) if m == SIGN_IN => HostedError::SignedOut,
            ProviderError::Auth(_) | ProviderError::Unconfigured(_) => HostedError::NotAvailable,
            ProviderError::Http { status, .. } if matches!(status, 408 | 429) || status >= 500 => HostedError::Unreachable(format!("HTTP {status}")),
            ProviderError::Http { .. } => HostedError::NotAvailable,
            ProviderError::Invalid(_) => HostedError::Malformed,
            ProviderError::Network(m) | ProviderError::NetworkPermanent(m) | ProviderError::StreamCut(m) | ProviderError::Other(m) => HostedError::Unreachable(m),
        }
    }
}

/// `GET <base>/<path>` with a model token, as JSON. `Null` for a 404 when
/// `missing_ok` (the gate has no such route: it reports nothing).
async fn get(path: &str, missing_ok: bool) -> Result<Value, HostedError> {
    let url = format!("{}/{path}", base_url().ok_or(HostedError::NotAvailable)?);
    let body = with_token(|token: &ModelToken| {
        let request = shared_client()
            .get(&url)
            .bearer_auth(token.expose())
            .header("User-Agent", format!("openagentd/{}", appv3_core::VERSION))
            .header("Accept", "application/json")
            .timeout(TIMEOUT);
        async move {
            let response = request.send().await.map_err(|e| ProviderError::Network(e.without_url().to_string()))?;
            let status = response.status();
            let text = response.text().await.map_err(|e| ProviderError::Network(e.without_url().to_string()))?;
            if status.is_success() {
                Ok(text)
            } else {
                Err(ProviderError::Http { status: status.as_u16(), body: text, headers: vec![], message: format!("HTTP {status}") })
            }
        }
    })
    .await;
    let body = match body {
        Err(ProviderError::Http { status: 404, .. }) if missing_ok => return Ok(Value::Null),
        other => other.map_err(HostedError::from).inspect_err(|e| tracing::info!("hosted_model_read_failed path={path} reason={}", e.code()))?,
    };
    serde_json::from_str(&body).map_err(|_| HostedError::Malformed)
}

// ── models ──────────────────────────────────────────────────────────────────

/// The catalog last read, and the account that read it.
static CATALOG: Mutex<Option<(String, Vec<String>)>> = Mutex::new(None);

/// The models the endpoint listed to the signed-in account at the last
/// read; none for any other account, and before the first read.
pub fn cached_models() -> Vec<String> {
    let now = super::account();
    match &*CATALOG.lock().expect("catalog lock") {
        Some((account, models)) if now.as_deref() == Some(account.as_str()) => models.clone(),
        _ => vec![],
    }
}

/// The listed models that take a continued body ([`super::continued`]), by
/// lowercased id, as of the last read.
static CONTINUES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Whether the endpoint said `model` takes a continued body.
pub(super) fn continues(model: &str) -> bool {
    CONTINUES.lock().expect("features lock").contains(&model.to_lowercase())
}

/// Send whole bodies until the models are read again.
pub(super) fn stop_continuing() {
    CONTINUES.lock().expect("features lock").clear();
}

fn has_feature(model: &Value, feature: &str) -> bool {
    model.get("features").and_then(Value::as_array).is_some_and(|f| f.iter().any(|f| f == feature))
}

fn continuing_models(list: &Value) -> Vec<String> {
    let items = list.get("data").and_then(Value::as_array).into_iter().flatten();
    items.filter(|m| has_feature(m, "continue_body")).filter_map(|m| Some(m.get("id")?.as_str()?.trim().to_lowercase())).collect()
}

/// What a model takes as uploaded video ([`super::files`]).
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct FilesOffer {
    pub(crate) max_bytes: u64,
    pub(crate) max_seconds: u64,
    /// Different clips in one request, the whole history included.
    pub(crate) max_per_request: usize,
}

/// The listed models that take video, by lowercased id, as of the last read.
static FILES: Mutex<Vec<(String, FilesOffer)>> = Mutex::new(Vec::new());

/// What the endpoint said `model` takes as video, if it takes any.
pub(crate) fn files_offer(model: &str) -> Option<FilesOffer> {
    let model = model.to_lowercase();
    FILES.lock().expect("files lock").iter().find(|(id, _)| *id == model).map(|(_, offer)| *offer)
}

fn file_offers(list: &Value) -> Vec<(String, FilesOffer)> {
    let items = list.get("data").and_then(Value::as_array).into_iter().flatten();
    let offer = |m: &Value| {
        let limit = |k: &str, default: u64| m.pointer(&format!("/files/{k}")).and_then(Value::as_u64).filter(|n| *n > 0).unwrap_or(default);
        FilesOffer {
            max_bytes: limit("max_bytes", MAX_MEDIA_BYTES).min(MAX_MEDIA_BYTES),
            max_seconds: limit("max_seconds", 600),
            max_per_request: limit("max_per_request", 2) as usize,
        }
    };
    items.filter(|m| has_feature(m, "files")).filter_map(|m| Some((m.get("id")?.as_str()?.trim().to_lowercase(), offer(m)))).collect()
}

/// The account whose last read failed, and when.
static FAILED: Mutex<Option<(String, Instant)>> = Mutex::new(None);

/// How long an implicit probe waits after a failed read.
const PROBE_COOLDOWN: Duration = Duration::from_secs(60);

/// Forgets what was read: the token source changed.
pub(super) fn forget_all() {
    *CATALOG.lock().expect("catalog lock") = None;
    *FAILED.lock().expect("probe lock") = None;
    FILES.lock().expect("files lock").clear();
    stop_continuing();
}

/// Whether a read nobody asked for (a registry read, a restart) may ask the
/// endpoint now: an account is signed in and its last read did not fail
/// within [`PROBE_COOLDOWN`].
pub fn implicit_probe_allowed() -> bool {
    probe_allowed(super::account().as_deref(), &FAILED.lock().expect("probe lock"), Instant::now())
}

fn probe_allowed(account: Option<&str>, failed: &Option<(String, Instant)>, now: Instant) -> bool {
    match (account, failed) {
        (None, _) => false,
        (Some(a), Some((who, at))) if who == a => now.duration_since(*at) >= PROBE_COOLDOWN,
        _ => true,
    }
}

/// Asks the endpoint for its models, and keeps the answer for this account.
pub async fn refresh_models() -> Result<Vec<String>, HostedError> {
    let account = super::account().ok_or(HostedError::SignedOut)?;
    let listed = get("models", false).await;
    let found = listed.as_ref().map_err(Clone::clone).and_then(parse_models);
    let listed = listed.unwrap_or(Value::Null);
    let mut held = CATALOG.lock().expect("catalog lock");
    if super::account().as_deref() != Some(account.as_str()) {
        return Err(HostedError::Unreachable("the account changed".into()));
    }
    *FAILED.lock().expect("probe lock") = found.is_err().then(|| (account.clone(), Instant::now()));
    match &found {
        Ok(models) => {
            *held = Some((account, models.clone()));
            *CONTINUES.lock().expect("features lock") = continuing_models(&listed);
            *FILES.lock().expect("files lock") = file_offers(&listed);
            drop(held);
            remember_served_entries(&listed);
        }
        Err(HostedError::Unreachable(_)) => {}
        Err(_) => {
            *held = None;
            FILES.lock().expect("files lock").clear();
            stop_continuing();
        }
    }
    found
}

/// What each listed model reports about itself, as registry fields, by lowercased id.
static SERVED: Mutex<Option<serde_json::Map<String, Value>>> = Mutex::new(None);

/// Registry fields from a `/models` answer: `max_model_len` (a positive
/// whole number) becomes the context limit, and `thinking_levels` (plain
/// strings) the levels the pickers offer. `files` among its `features` says
/// it takes video. A model with none of them is left out.
fn served_entries(list: &Value) -> serde_json::Map<String, Value> {
    let items = list.get("data").and_then(Value::as_array).into_iter().flatten();
    items
        .filter_map(|m| {
            let id = m.get("id")?.as_str()?.trim().to_lowercase();
            let mut entry = serde_json::Map::new();
            if let Some(n) = m.get("max_model_len").and_then(Value::as_i64).filter(|n| *n > 0) {
                entry.insert("limits".into(), serde_json::json!({"context_length": n}));
            }
            let levels: Vec<&str> = m.get("thinking_levels").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
            if !levels.is_empty() {
                entry.insert("thinking".into(), serde_json::json!({"levels": levels}));
            }
            if has_feature(m, "files") {
                entry.insert("capabilities".into(), serde_json::json!({"input": {"video": true}}));
            }
            (!entry.is_empty()).then(|| (id, Value::Object(entry)))
        })
        .collect()
}

/// Keep a fresh list's entries, and rebuild the registry when they changed.
fn remember_served_entries(list: &Value) {
    let next = served_entries(list);
    let mut held = SERVED.lock().expect("served lock");
    if held.as_ref() != Some(&next) {
        *held = Some(next);
        drop(held);
        crate::registry::clear_model_registry_caches();
    }
}

fn overlay_of(entries: &serde_json::Map<String, Value>) -> crate::registry::Registry {
    entries.iter().map(|(id, entry)| (format!("{PROVIDER_ID}:{id}"), entry.clone())).collect()
}

/// The served models' own fields as registry entries (`agentd:<id>: {limits, thinking, capabilities}`).
pub fn model_registry_overlay() -> crate::registry::Registry {
    SERVED.lock().expect("served lock").as_ref().map(overlay_of).unwrap_or_default()
}

/// The ids of `{"object":"list","data":[{"id":…}]}`, each once, in order.
/// An entry without a plain-text id is left out.
fn parse_models(v: &Value) -> Result<Vec<String>, HostedError> {
    let data = v.get("data").and_then(Value::as_array).ok_or(HostedError::Malformed)?;
    let mut ids: Vec<String> = vec![];
    for id in data.iter().filter_map(|m| m.get("id")?.as_str()).map(str::trim) {
        if !id.is_empty() && id.len() <= 200 && !id.chars().any(char::is_control) && !ids.iter().any(|seen| seen == id) {
            ids.push(id.to_string());
        }
    }
    if ids.is_empty() {
        return Err(HostedError::NoModels);
    }
    Ok(ids)
}

// ── allowance ───────────────────────────────────────────────────────────────

/// The allowance the endpoint reports for the signed-in account, in the
/// shape of every provider's usage (`plugin::usage_response`). Nothing is
/// kept: the caller caches it, per account.
pub async fn usage() -> Result<Value, HostedError> {
    let account = super::account().ok_or(HostedError::SignedOut)?;
    let body = get("usage", true).await?;
    if super::account().as_deref() != Some(account.as_str()) {
        return Err(HostedError::Unreachable("the account changed".into()));
    }
    if body.is_null() {
        // A gate without a quota object: no limits to show, none guessed.
        return Ok(usage_response(PROVIDER_ID, vec![]));
    }
    let limits: Vec<UsageLimit> = body.get("limits").and_then(Value::as_array).ok_or(HostedError::Malformed)?.iter().filter_map(parse_limit).collect();
    if limits.is_empty() {
        return Err(HostedError::Malformed);
    }
    Ok(usage_response(PROVIDER_ID, limits))
}

fn parse_limit(v: &Value) -> Option<UsageLimit> {
    let text = |k: &str| v.get(k).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(String::from);
    let int = |k: &str| v.get(k).and_then(Value::as_i64);
    Some(UsageLimit {
        limit_id: Some(text("limit_id")?),
        limit_name: text("limit_name"),
        primary: Some(parse_window(v.get("primary")?)?),
        secondary: v.get("secondary").and_then(parse_window),
        tokens: v.get("tokens").and_then(parse_tokens),
        days: int("days").filter(|d| *d > 0),
        period_start_at: int("period_start_at"),
        period_end_at: int("period_end_at"),
        ..Default::default()
    })
}

/// An allowance's whole token counts: a total above zero, nothing negative.
fn parse_tokens(v: &Value) -> Option<UsageTokens> {
    let count = |k: &str| v.get(k)?.as_i64().filter(|n| *n >= 0);
    Some(UsageTokens { total: count("total").filter(|n| *n > 0)?, used: count("used")?, left: count("left")? })
}

/// A window needs a percent used; its length and reset are shown only when
/// given (`resets_at`: unix seconds, or null).
fn parse_window(v: &Value) -> Option<UsageWindow> {
    let used_percent = v.get("used_percent")?.as_f64().filter(|p| p.is_finite() && *p >= 0.0)?;
    let resets_at = match v.get("resets_at") {
        None | Some(Value::Null) => None,
        Some(at) => Some(at.as_i64()?),
    };
    Some(UsageWindow { used_percent, window_minutes: v.get("window_minutes").and_then(Value::as_i64).filter(|m| *m > 0), resets_at })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The context each served model reports (`max_model_len`) becomes its
    /// registry limit, so the app compacts at the length the endpoint serves
    /// rather than at a catalog's guess for the same name.
    #[test]
    fn a_listed_context_length_becomes_the_models_limit() {
        let list = serde_json::json!({"data": [
            {"id": "Qwen4-35B-A3B", "max_model_len": 524_288},
            {"id": "no-length"},
            {"id": "bad", "max_model_len": -1},
        ]});
        let overlay = overlay_of(&served_entries(&list));
        assert_eq!(overlay["agentd:qwen4-35b-a3b"]["limits"]["context_length"], 524_288);
        assert_eq!(overlay.len(), 1);
    }

    /// The levels a served model lists become the levels the pickers offer;
    /// a model that lists none keeps no levels, so no picker shows.
    #[test]
    fn listed_thinking_levels_become_the_models_levels() {
        let list = serde_json::json!({"data": [
            {"id": "Qwen4-35B-A3B", "max_model_len": 524_288, "thinking_levels": ["none", "low", "high", 7]},
            {"id": "plain", "max_model_len": 1000},
        ]});
        let overlay = overlay_of(&served_entries(&list));
        assert_eq!(overlay["agentd:qwen4-35b-a3b"]["thinking"]["levels"], serde_json::json!(["none", "low", "high"]));
        assert_eq!(overlay["agentd:qwen4-35b-a3b"]["limits"]["context_length"], 524_288);
        assert!(overlay["agentd:plain"].get("thinking").is_none());
    }

    /// An allowance keeps its tokens, its length and its period, as the gate
    /// gave them; tokens that are not whole, non-negative counts are dropped,
    /// and the limit still shows by its share used.
    #[test]
    fn an_allowance_keeps_its_tokens_days_and_period() {
        let month = serde_json::json!({
            "limit_id": "beta-2026-12", "limit_name": "Free month",
            "primary": {"used_percent": 38.0, "window_minutes": null, "resets_at": null},
            "tokens": {"total": 100_000_000, "used": 38_000_000, "left": 62_000_000},
            "days": 30, "period_start_at": 1_767_000_000, "period_end_at": 1_769_592_000,
        });
        let limit = parse_limit(&month).unwrap();
        let tokens = limit.tokens.unwrap();
        assert_eq!((tokens.total, tokens.used, tokens.left), (100_000_000, 38_000_000, 62_000_000));
        assert_eq!((limit.days, limit.period_start_at, limit.period_end_at), (Some(30), Some(1_767_000_000), Some(1_769_592_000)));
        for bad in [serde_json::json!({"total": 0, "used": 0, "left": 0}), serde_json::json!({"total": 10, "used": -1, "left": 11}), serde_json::json!("lots")] {
            let mut odd = month.clone();
            odd["tokens"] = bad;
            let limit = parse_limit(&odd).unwrap();
            assert!(limit.tokens.is_none() && limit.primary.is_some());
        }
        let windows = serde_json::json!({"limit_id": "hosted", "primary": {"used_percent": 1.0, "window_minutes": 300}});
        let limit = parse_limit(&windows).unwrap();
        assert!(limit.tokens.is_none() && limit.days.is_none() && limit.period_end_at.is_none());
    }

    /// Only `files` among the features makes a model take video; its limits
    /// are the endpoint's, never more than the app itself takes.
    #[test]
    fn a_model_takes_video_only_while_it_lists_files() {
        let list = serde_json::json!({"data": [
            {"id": "Sees-Video", "max_model_len": 1000, "features": ["files"], "input_modalities": ["text", "video"], "files": {"max_bytes": 1000, "max_seconds": 60, "max_per_request": 3}},
            {"id": "bare", "features": ["files"], "files": {"max_bytes": u64::MAX}},
            {"id": "not-now", "max_model_len": 1000, "input_modalities": ["text", "video"], "files": {"max_bytes": 1000}},
        ]});
        let offers = file_offers(&list);
        assert_eq!(offers[0], ("sees-video".into(), FilesOffer { max_bytes: 1000, max_seconds: 60, max_per_request: 3 }));
        assert_eq!(offers[1], ("bare".into(), FilesOffer { max_bytes: MAX_MEDIA_BYTES, max_seconds: 600, max_per_request: 2 }));
        assert_eq!(offers.len(), 2);
        let overlay = overlay_of(&served_entries(&list));
        assert_eq!(overlay["agentd:sees-video"], serde_json::json!({"limits": {"context_length": 1000}, "capabilities": {"input": {"video": true}}}));
        assert_eq!(overlay["agentd:not-now"], serde_json::json!({"limits": {"context_length": 1000}}));
    }

    #[test]
    fn a_failed_read_holds_back_implicit_probes_for_that_account_for_a_minute() {
        let now = Instant::now();
        let failed = Some(("a".to_string(), now));
        assert!(!probe_allowed(Some("a"), &failed, now + Duration::from_secs(59)));
        assert!(probe_allowed(Some("a"), &failed, now + PROBE_COOLDOWN));
        assert!(probe_allowed(Some("b"), &failed, now), "another account has its own record");
        assert!(probe_allowed(Some("a"), &None, now));
        assert!(!probe_allowed(None, &None, now), "nobody signed in: nothing to probe");
    }
}
