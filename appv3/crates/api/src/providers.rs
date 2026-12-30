//! Provider connection state & model discovery used by the settings/agents
//! routes: credential and connection status, model discovery and OpenCode
//! access checks. `all_providers()` is the builtin catalog plus provider
//! plugins: the providers of running plugin bundles.

use appv3_core::runtime_settings::{self as rs, ProviderUiSettings};
pub use appv3_providers::creds::CredentialStore;
use appv3_providers::plugin::find_provider_plugin;
use serde_json::Value;
use std::collections::HashMap;
use std::time::Duration;

pub const OPENCODE_PROVIDER_IDS: [&str; 2] = ["opencode", "opencode-go"];
pub const DAEMON_PROVIDER_IDS: [&str; 3] = ["local", "router9", "cliproxy"];
const TIMEOUT: Duration = Duration::from_secs(3);

/// The catalog now. Owned: plugin bundles add and remove providers while
/// the server runs.
pub fn all_providers() -> Vec<Value> {
    appv3_providers::catalog::all_providers()
}

pub fn find(id: &str) -> Option<Value> {
    appv3_providers::catalog::find(id)
}

pub fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(|x| x.as_str()).unwrap_or("")
}

/// Whether the provider keeps several stored credentials (builtins and
/// plugins that opted in with `supportsMultipleCredentials`).
pub fn supports_multiple_credentials(id: &str) -> bool {
    appv3_providers::pool::is_poolable(id)
}

/// A plugin that keeps the single-credential contract (it never opted in):
/// extra accounts and credential-specific OAuth/usage calls are refused.
pub fn is_legacy_plugin(id: &str) -> bool {
    !supports_multiple_credentials(id) && find_provider_plugin(id).is_some()
}

/// A plugin that opted in to multiple credentials (its OAuth reads and
/// writes need an account-scoped store).
pub fn is_optin_plugin(id: &str) -> bool {
    find_provider_plugin(id).is_some_and(|p| p.info().supports_multiple_credentials)
}

/// Whether this provider exposes a usage reader at any scope.
pub fn supports_usage(id: &str) -> bool {
    hosted(id) || matches!(id, "openrouter" | "deepseek" | "codex" | "copilot" | "grok") || find_provider_plugin(id).is_some_and(|p| p.has_usage())
}

/// The hosted model: its account, models and allowance come from the
/// OpenAgentd account this server is signed in to, not from saved settings.
pub fn hosted(id: &str) -> bool {
    id == appv3_providers::hosted_model::PROVIDER_ID && appv3_providers::hosted_model::enabled()
}

/// Whether usage can be read for one named credential.
pub fn supports_credential_usage(id: &str) -> bool {
    matches!(id, "openrouter" | "deepseek" | "codex" | "copilot" | "grok") || find_provider_plugin(id).is_some_and(|p| p.info().supports_multiple_credentials && p.has_usage())
}

/// Whether one stored credential of a multi-credential plugin is usable:
/// the plugin's own `isConfigured` on that account's scoped store, else its
/// OAuth document or required fields. Never reads legacy token files.
fn plugin_credential_configured(plugin: &dyn appv3_providers::plugin::ProviderPlugin, c: &appv3_core::credentials::Credential) -> bool {
    let info = plugin.info();
    let store = CredentialStore::for_account(&info.id, &c.id);
    if let Some(ok) = plugin.is_configured(&store) {
        return ok;
    }
    if c.oauth.is_some() {
        return true;
    }
    let required: Vec<_> = info.credentials.iter().filter(|f| f.required).collect();
    if required.is_empty() {
        return info.credentials.iter().any(|f| !store.get(&f.name).is_empty());
    }
    required.iter().all(|f| !store.get(&f.name).is_empty())
}

fn plugin_legacy_configured(plugin: &dyn appv3_providers::plugin::ProviderPlugin, store: &CredentialStore) -> bool {
    if let Some(ok) = plugin.is_configured(store) {
        return ok;
    }
    plugin.info().credentials.iter().filter(|f| f.required).all(|f| !store.get(&f.name).is_empty())
}

/// `provider_is_configured(entry)` — static, no network.
pub fn provider_is_configured(entry: &Value) -> bool {
    let kind = s(entry, "kind");
    let id = s(entry, "id");
    if let Some(plugin) = find_provider_plugin(id) {
        if plugin.info().supports_multiple_credentials {
            let f = appv3_core::credentials::snapshot();
            let enabled = f.enabled(id);
            if enabled.iter().any(|c| plugin_credential_configured(&*plugin, c)) {
                return true;
            }
            // An OAuth plugin is only as connected as its stored accounts. A
            // key plugin can also be configured by an exported variable (a
            // deployment pin), alone or beside stored rows. That check sees
            // the environment only, never a stored account's values.
            let env_only = CredentialStore::for_credential(id, Default::default());
            return plugin.info().kind != "oauth" && (enabled.is_empty() || appv3_providers::pool::env_pinned(id)) && plugin_legacy_configured(&*plugin, &env_only);
        }
        return plugin_legacy_configured(&*plugin, &CredentialStore::for_provider(id, HashMap::new()));
    }
    let env = |n: &str| appv3_core::env::os_environ(n).filter(|v| !v.is_empty()).is_some();
    let st = CredentialStore::for_provider(id, HashMap::new());
    match kind {
        // A local server counts as configured only once its base URL is set.
        "local" => !st.get("LOCALAI_BASE_URL").is_empty(),
        // Signed in to an OpenAgentd account on this server.
        "account" => appv3_providers::hosted_model::account().is_some(),
        "oauth" => {
            if id == "copilot" && appv3_providers::copilot::env_github_token().is_some() {
                return true;
            }
            appv3_providers::oauth::is_builtin(id) && appv3_core::credentials::snapshot().enabled(id).iter().any(|c| c.has_secret())
        }
        "cloud_creds" => {
            if id == "bedrock" {
                return !st.get("AWS_BEARER_TOKEN_BEDROCK").is_empty() || !st.get("AWS_BEDROCK_PROFILE").is_empty() || env("AWS_PROFILE");
            }
            entry.get("env_vars").and_then(|v| v.as_array()).map(|a| a.iter().all(|n| !st.get(n.as_str().unwrap_or("")).is_empty())).unwrap_or(true)
        }
        _ => {
            let var = s(entry, "env_var");
            !var.is_empty() && !st.get(var).is_empty()
        }
    }
}

/// `_provider_saved_overrides(entry)`.
pub fn saved_overrides(entry: &Value) -> HashMap<String, String> {
    let st = CredentialStore::for_provider(s(entry, "id"), HashMap::new());
    let mut names: Vec<String> = vec![];
    if !s(entry, "env_var").is_empty() {
        names.push(s(entry, "env_var").into());
    }
    for n in entry.get("env_vars").and_then(|v| v.as_array()).into_iter().flatten() {
        names.push(n.as_str().unwrap_or("").into());
    }
    for f in entry.get("credentials").and_then(|v| v.as_array()).into_iter().flatten() {
        let n = s(f, "name");
        if !n.is_empty() {
            names.push(n.into());
        }
    }
    names.extend(["ROUTER9_BASE_URL", "CLIPROXY_BASE_URL"].map(String::from));
    names
        .into_iter()
        .filter_map(|n| {
            let v = st.get(&n);
            (!v.is_empty()).then_some((n, v))
        })
        .collect()
}

/// `_provider_saved_display_credentials(entry)`.
/// Only non-secret fields are shown, which is where the local provider's
/// base URL lives.
pub fn saved_display_credentials(entry: &Value) -> serde_json::Map<String, Value> {
    let saved = saved_overrides(entry);
    let visible: Vec<&str> = entry
        .get("credentials")
        .and_then(|v| v.as_array())
        .into_iter()
        .flatten()
        .filter(|f| !s(f, "name").is_empty() && !f.get("secret").and_then(|v| v.as_bool()).unwrap_or(false))
        .map(|f| s(f, "name"))
        .collect();
    let mut keys: Vec<&String> = saved.keys().filter(|k| visible.contains(&k.as_str())).collect();
    keys.sort_by_key(|k| visible.iter().position(|v| v == k));
    keys.into_iter().map(|k| (k.clone(), Value::String(saved[k].clone()))).collect()
}

/// Model ids that are not chat models. Audio-input chat models (`gpt-audio`)
/// are chat models: `read` gives them audio where an encoder can send it.
const NON_AGENT_MARKERS: [&str; 15] =
    ["embedding", "embed", "rerank", "moderation", "whisper", "tts", "dall-e", "davinci", "gpt-image", "imagen", "image", "lyria", "nano-banana", "sora", "veo"];

pub fn is_agent_model_id(id: &str) -> bool {
    let l = id.to_lowercase();
    !NON_AGENT_MARKERS.iter().any(|m| l.contains(m))
}

pub fn filter_agent_model_ids(ids: Vec<String>) -> Vec<String> {
    ids.into_iter().filter(|m| is_agent_model_id(m)).collect()
}

/// Whether `provider`'s list is its source's own, kept as it answered: the
/// hosted model's endpoint says which models the account has, so no marker in an
/// id (`image`, `embed`) says it is not one. Every other provider lists
/// everything it serves, and its list is cleaned by [`is_agent_model_id`].
pub fn catalog_is_trusted(provider: &str) -> bool {
    provider == appv3_providers::hosted_model::PROVIDER_ID
}

/// `ids`, a listing of `provider`'s models, as the models an agent can use.
pub fn agent_models(provider: &str, ids: Vec<String>) -> Vec<String> {
    if catalog_is_trusted(provider) {
        ids
    } else {
        filter_agent_model_ids(ids)
    }
}

/// `opencode.access.model_is_accessible`.
pub fn model_is_accessible(provider: &str, model: &str, has_credentials: bool) -> bool {
    if !OPENCODE_PROVIDER_IDS.contains(&provider) {
        return true;
    }
    if !has_credentials {
        return false;
    }
    !(provider == "opencode" && appv3_providers::registry::get_model_cost(Some(&format!("opencode:{model}"))).input == Some(0.0))
}

pub fn filter_opencode_models_for_access(provider: &str, models: &[String], has_credentials: bool) -> Vec<String> {
    if !OPENCODE_PROVIDER_IDS.contains(&provider) {
        return models.to_vec();
    }
    if !has_credentials {
        return vec![];
    }
    models.iter().filter(|m| model_is_accessible(provider, m, true)).cloned().collect()
}

/// `pinned` reads one named credential: a name it lacks falls back to the
/// exported environment, never to the credential next in turn (that would send
/// this account's key to another account's endpoint).
fn resolve(overrides: &HashMap<String, String>, name: &str, default: &str, pinned: bool) -> String {
    if let Some(v) = overrides.get(name) {
        return v.clone();
    }
    if pinned {
        return appv3_core::credentials::env_override(name).unwrap_or_else(|| default.to_string());
    }
    let owner = appv3_providers::credentials_migration::owner_of(name);
    Some(appv3_core::credentials::lookup(owner.as_deref(), name)).filter(|v| !v.is_empty()).unwrap_or_else(|| default.to_string())
}

/// The non-empty values of one stored credential; `None` when it is gone.
pub fn stored_credential_values(provider_id: &str, credential_id: &str) -> Option<HashMap<String, String>> {
    let f = appv3_core::credentials::snapshot();
    let c = f.find(provider_id, credential_id)?;
    Some(c.values.iter().filter(|(_, v)| !v.is_empty()).map(|(k, v)| (k.clone(), v.clone())).collect())
}

/// The store of one account of a multi-credential plugin: that row only,
/// plus `typed` values being tried before they are saved. A row that is gone
/// reads empty; it never falls back to the credential next in turn.
pub fn scoped_store(provider_id: &str, credential_id: &str, typed: &HashMap<String, String>) -> CredentialStore {
    if typed.is_empty() {
        return CredentialStore::for_account(provider_id, credential_id);
    }
    let mut values = stored_credential_values(provider_id, credential_id).unwrap_or_default();
    values.extend(typed.iter().map(|(k, v)| (k.clone(), v.clone())));
    CredentialStore::for_credential_id(provider_id, credential_id, values.into_iter().collect())
}

async fn get_json(url: &str, headers: &[(&str, String)]) -> anyhow::Result<Value> {
    let client = reqwest_client();
    let mut req = client.get(url).timeout(TIMEOUT);
    for (k, v) in headers {
        req = req.header(*k, v);
    }
    let resp = req.send().await?.error_for_status()?;
    Ok(resp.json::<Value>().await?)
}

pub fn reqwest_client() -> reqwest::Client {
    appv3_providers::openai::shared_client()
}

fn ids_from_data(v: &Value, key: &str) -> Vec<String> {
    let mut out: Vec<String> = v.get(key).and_then(|d| d.as_array()).into_iter().flatten().filter_map(|i| i.get("id").and_then(|x| x.as_str()).map(String::from)).collect();
    out.sort();
    out
}

async fn openai_compatible_list(base_url: &str, token: &str) -> anyhow::Result<Value> {
    let headers = if token.is_empty() { vec![] } else { vec![("Authorization", format!("Bearer {token}"))] };
    get_json(&format!("{}/models", base_url.trim_end_matches('/')), &headers).await
}

async fn openai_compatible_models(base_url: &str, token: &str) -> anyhow::Result<Vec<String>> {
    Ok(ids_from_data(&openai_compatible_list(base_url, token).await?, "data"))
}

/// What a check with one key learned about why it failed, so the settings
/// card can say the right thing: the provider itself refused the key, or
/// the provider could not be reached — which says nothing about the key.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckFailureKind {
    KeyRejected,
    Unreachable,
    Other,
}

impl CheckFailureKind {
    /// The wire name the settings routes send as `reason_kind`.
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::KeyRejected => "key_rejected",
            Self::Unreachable => "unreachable",
            Self::Other => "other",
        }
    }
}

/// A discovery failure with a known kind ([`CheckFailureKind`]) and the
/// provider's own words, which only the `Other` case needs on screen.
#[derive(Debug)]
pub struct ProviderCheckError {
    pub kind: CheckFailureKind,
    pub message: String,
}

impl std::fmt::Display for ProviderCheckError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ProviderCheckError {}

/// Verifies one OpenRouter key at the provider's own endpoint, the way
/// the usage read does (`usage.rs`). OpenRouter lists its models without
/// a valid key, so the settings Test and Save — the only place a person
/// tests a key — ask here first: 401 or 403 is a rejected key; a timeout,
/// a connection failure or a 5xx is a provider that could not be reached,
/// never "bad key". The ordinary model list never asks, so an outage of
/// this endpoint hides no models from the picker.
pub async fn check_openrouter_key(base: &str, key: &str) -> Result<(), ProviderCheckError> {
    let url = format!("{}/auth/key", base.trim_end_matches('/'));
    let resp = reqwest_client().get(&url).bearer_auth(key).timeout(TIMEOUT).send().await;
    match resp {
        Err(e) => Err(ProviderCheckError { kind: CheckFailureKind::Unreachable, message: format!("OpenRouter could not be reached: {e}") }),
        Ok(r) => {
            let st = r.status().as_u16();
            if st == 401 || st == 403 {
                Err(ProviderCheckError { kind: CheckFailureKind::KeyRejected, message: "OpenRouter rejected this key".into() })
            } else if r.status().is_success() {
                Ok(())
            } else if st >= 500 {
                Err(ProviderCheckError { kind: CheckFailureKind::Unreachable, message: format!("OpenRouter returned HTTP {st}") })
            } else {
                Err(ProviderCheckError { kind: CheckFailureKind::Other, message: format!("OpenRouter returned HTTP {st}") })
            }
        }
    }
}

/// The catalog address a compat provider without a base-URL override lists
/// from. Test-only seam: [`set_test_openrouter_base`] redirects OpenRouter's
/// fixed address at a local stand-in, so this module's unit tests can drive
/// the key check and the list without the network. Other builds do not
/// compile the redirect in and always list from the catalog address.
fn catalog_base(id: &str, catalog: &str) -> String {
    #[cfg(test)]
    if id == "openrouter" {
        if let Some(base) = TEST_OPENROUTER_BASE.get() {
            return base.clone();
        }
    }
    #[cfg(not(test))]
    let _ = id;
    catalog.to_string()
}

#[cfg(test)]
static TEST_OPENROUTER_BASE: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Test-only: redirect OpenRouter's base for this process's unit tests. The
/// first call wins; production builds do not compile this in.
#[cfg(test)]
fn set_test_openrouter_base(base: &str) {
    let _ = TEST_OPENROUTER_BASE.set(base.to_string());
}

/// `discover_provider_models(entry, overrides=...)` — `[]` on failure. The
/// ordinary list: the model picker, the CLI and startup use it, and it never
/// verifies a key, so an outage of a provider's key-check endpoint hides no
/// models from them.
pub async fn discover_provider_models(entry: &Value, overrides: &HashMap<String, String>) -> Vec<String> {
    discover(entry, overrides, None, false).await.unwrap_or_default()
}

/// [`discover_provider_models`] or why the provider could not be asked, and
/// the one listing that verifies a key first: when the values being tried
/// carry an OpenRouter key (or one stored credential's do, when
/// `credential_id` is given: that row's values plus `overrides`, never the
/// credential next in turn), the key is checked at the provider's own endpoint
/// before the list — OpenRouter lists its models for anyone, so a rejected
/// key must not pass as a connection. Only the settings Test and Save use
/// it (the `provider_models` route in `routes/settings.rs`), and a failed
/// `Test` shows the reason there.
pub async fn discover_provider_models_checked_for(entry: &Value, overrides: &HashMap<String, String>, credential_id: Option<&str>) -> anyhow::Result<Vec<String>> {
    discover(entry, overrides, credential_id, true).await
}

/// One list ask, logging why it failed. `verify_key` adds the check only a
/// person testing a key gets ([`check_openrouter_key`]).
async fn discover(entry: &Value, overrides: &HashMap<String, String>, credential_id: Option<&str>, verify_key: bool) -> anyhow::Result<Vec<String>> {
    let result = try_discover_provider_models(entry, overrides, credential_id, verify_key).await;
    if let Err(e) = &result {
        tracing::info!("provider_models_unavailable provider={} error={}", s(entry, "id"), e);
    }
    result
}

/// The list itself, or why the provider could not be asked.
async fn try_discover_provider_models(entry: &Value, overrides: &HashMap<String, String>, credential_id: Option<&str>, verify_key: bool) -> anyhow::Result<Vec<String>> {
    let id = s(entry, "id");
    let pinned = credential_id.is_some();
    let merged;
    let typed = overrides;
    let overrides = match credential_id {
        Some(cid) => {
            let Some(mut row) = stored_credential_values(id, cid) else { return Ok(vec![]) };
            row.extend(overrides.iter().map(|(k, v)| (k.clone(), v.clone())));
            merged = row;
            &merged
        }
        None => overrides,
    };
    let res: anyhow::Result<Vec<String>> = async {
        if id == appv3_providers::hosted_model::PROVIDER_ID {
            return Ok(appv3_providers::hosted_model::refresh_models().await?);
        }
        if id == "openai" {
            return openai_compatible_models("https://api.openai.com/v1", &resolve(overrides, "OPENAI_API_KEY", "", pinned)).await;
        }
        if let Some(spec) = appv3_providers::factory::compat_spec(id) {
            let base = match spec.base_url_env_var {
                Some(var) => resolve(overrides, var, spec.base_url, pinned),
                None => catalog_base(id, spec.base_url),
            };
            if base.is_empty() {
                anyhow::bail!("{} needs its base URL set first", spec.label);
            }
            let mut key = resolve(overrides, spec.env_var, "", pinned);
            if key.is_empty() {
                key = spec.default_api_key.to_string();
            }
            // A person testing a key (the settings Test and Save) verifies it
            // at the provider's own endpoint first: OpenRouter lists its
            // models for anyone, so a rejected key must not pass as a
            // connection. The ordinary list never asks, so an outage of that
            // endpoint hides no models from the picker.
            if verify_key && id == "openrouter" && !key.is_empty() {
                check_openrouter_key(&base, &key).await?;
            }
            let list = openai_compatible_list(&base, &key).await?;
            // A self-hosted server's list says how much context each model
            // was started with.
            if id == "local" {
                appv3_providers::registry::remember_self_hosted_models(&list);
            }
            let models = ids_from_data(&list, "data");
            return Ok(filter_opencode_models_for_access(id, &models, !key.is_empty()));
        }
        match id {
            "zai" => openai_compatible_models("https://api.z.ai/api/paas/v4", &resolve(overrides, "ZAI_API_KEY", "", pinned)).await,
            "googlegenai" => {
                let key = resolve(overrides, "GOOGLE_API_KEY", "", pinned);
                if key.is_empty() {
                    return Ok(vec![]);
                }
                let v = get_json("https://generativelanguage.googleapis.com/v1beta/models", &[("x-goog-api-key", key)]).await?;
                let mut out: Vec<String> = v
                    .get("models")
                    .and_then(|m| m.as_array())
                    .into_iter()
                    .flatten()
                    .filter(|i| i.get("supportedGenerationMethods").and_then(|m| m.as_array()).map(|a| a.iter().any(|x| x == "generateContent")).unwrap_or(false))
                    .filter_map(|i| i.get("name").and_then(|n| n.as_str()).map(|n| n.strip_prefix("models/").unwrap_or(n).to_string()))
                    .collect();
                out.sort();
                Ok(out)
            }
            "anthropic" => {
                let key = resolve(overrides, "ANTHROPIC_API_KEY", "", pinned);
                if key.is_empty() {
                    return Ok(vec![]);
                }
                let base = resolve(overrides, "ANTHROPIC_BASE_URL", "https://api.anthropic.com", pinned);
                let v = get_json(&format!("{}/v1/models", base.trim_end_matches('/')), &[("x-api-key", key), ("anthropic-version", "2023-06-01".into())]).await?;
                Ok(ids_from_data(&v, "data"))
            }
            "copilot" => Ok(appv3_providers::copilot::discover_models().await),
            "codex" => Ok(appv3_providers::codex::model_ids(appv3_providers::codex::load_catalog(false).await.as_ref())),
            "grok" => appv3_providers::grok::discover_models().await.map_err(|e| anyhow::anyhow!(e)),
            "bedrock" => appv3_providers::bedrock::discover_models(overrides).await.map_err(|e| anyhow::anyhow!(e)),
            "cf" => {
                use appv3_providers::cloudflare as cf;
                let values: HashMap<String, String> = [cf::ACCOUNT_VAR, cf::TOKEN_VAR].into_iter().map(|n| (n.to_string(), resolve(overrides, n, "", pinned))).collect();
                cf::discover_models(&cf::store_from(&values)).await.map_err(|e| anyhow::anyhow!(e))
            }
            _ => match find_provider_plugin(id) {
                Some(p) if p.has_discover_models() => {
                    let store = match credential_id {
                        Some(cid) if p.info().supports_multiple_credentials => scoped_store(id, cid, typed),
                        // No account named: an opted-in plugin reads the
                        // account next in turn, scoped (its OAuth needs a row). It
                        // reads provider-wide only when no account exists.
                        None if p.info().supports_multiple_credentials => match appv3_providers::pool::active_credential(id) {
                            Some(c) => scoped_store(id, &c.id, typed),
                            None => CredentialStore::for_provider(id, overrides.clone()),
                        },
                        _ => CredentialStore::for_provider(id, overrides.clone()),
                    };
                    p.discover_models(&store).await.map_err(|e| anyhow::anyhow!(e))
                }
                _ => Ok(vec![]),
            },
        }
    }
    .await;
    res.map(|ids| agent_models(id, ids))
}

pub fn daemon_base_url(id: &str) -> String {
    let (var, default): (&str, Option<&str>) = match id {
        "local" => ("LOCALAI_BASE_URL", None),
        "cliproxy" => ("CLIPROXY_BASE_URL", Some("http://localhost:8317/v1")),
        "router9" => ("ROUTER9_BASE_URL", Some("http://localhost:20128/v1")),
        _ => return String::new(),
    };
    Some(appv3_core::credentials::lookup(Some(id), var)).filter(|v| !v.is_empty()).or_else(|| default.map(str::to_string)).unwrap_or_default()
}

fn reach_cache() -> &'static std::sync::Mutex<HashMap<String, (std::time::Instant, bool)>> {
    static C: std::sync::OnceLock<std::sync::Mutex<HashMap<String, (std::time::Instant, bool)>>> = std::sync::OnceLock::new();
    C.get_or_init(Default::default)
}

/// Whether a daemon-backed provider answers (10 s cache, 3 s timeout: a
/// self-hosted server across a network can take over a second to answer).
/// `local` sends its key when one is set; the keyless local servers ignore it.
pub async fn local_provider_reachable(id: &str) -> bool {
    let now = std::time::Instant::now();
    if let Some((t, ok)) = reach_cache().lock().unwrap().get(id).copied() {
        if now.duration_since(t) < Duration::from_secs(10) {
            return ok;
        }
    }
    let base = daemon_base_url(id);
    let mut ok = false;
    if !base.is_empty() {
        let key = appv3_core::credentials::lookup(Some(id), "LOCALAI_API_KEY");
        let mut req = reqwest_client().get(format!("{}/models", base.trim_end_matches('/'))).timeout(Duration::from_secs(3));
        if id == "local" && !key.is_empty() {
            req = req.bearer_auth(key);
        }
        ok = match req.send().await {
            Ok(r) => r.status().as_u16() < 500,
            Err(_) => false,
        };
    }
    reach_cache().lock().unwrap().insert(id.to_string(), (now, ok));
    ok
}

/// Whether a provider entry is reachable.
pub async fn provider_is_reachable(entry: &Value) -> bool {
    let id = s(entry, "id");
    if DAEMON_PROVIDER_IDS.contains(&id) {
        if !provider_is_configured(entry) {
            return false;
        }
        return local_provider_reachable(id).await;
    }
    provider_is_configured(entry)
}

pub fn ui(cfg: &rs::RuntimeSettings, id: &str) -> ProviderUiSettings {
    let mut ui = cfg.providers.get(id).cloned().unwrap_or_default();
    if id == appv3_providers::hosted_model::PROVIDER_ID {
        // The hosted model's models are the signed-in account's, read from the
        // endpoint and kept in memory (never in the settings file, which
        // outlives a sign-out).
        ui.cached_models = appv3_providers::hosted_model::cached_models();
    }
    ui
}

/// Keeps `provider`'s model list for the pickers. The hosted model's list is
/// already held for its account in memory ([`ui`]).
pub fn remember_models(provider: &str, models: &[String]) {
    if provider != appv3_providers::hosted_model::PROVIDER_ID {
        let _ = rs::set_provider_cached_models(provider, models);
    }
}

/// Fetches and saves `provider`'s model list when it is connected and has
/// none. Only the app's model routes list models, so an install that has
/// used nothing but the CLI knows no model until this runs.
///
/// `Err` says why a list that was asked for is still missing (the request
/// failed, or the provider named no model): a model of that provider is
/// then unchecked, not unknown.
pub async fn list_models_if_none(provider: &str) -> Result<(), String> {
    let Some(entry) = find(provider) else { return Ok(()) };
    let pui = ui(&rs::load_runtime_settings().unwrap_or_default(), provider);
    if hosted(provider) && !appv3_providers::hosted_model::implicit_probe_allowed() {
        return Ok(());
    }
    if pui.is_disconnected || !pui.cached_models.is_empty() || !provider_is_configured(&entry) {
        return Ok(());
    }
    let found = try_discover_provider_models(&entry, &saved_overrides(&entry), None, false).await.map_err(|e| {
        tracing::info!("provider_models_unavailable provider={} error={}", provider, e);
        format!("{e:#}")
    })?;
    if found.is_empty() {
        return Err("it named no model".into());
    }
    remember_models(provider, &found);
    Ok(())
}

/// `is_registered_model_id(model_id)`.
pub fn is_registered_model_id(model_id: &str) -> bool {
    let Some((provider, model)) = model_id.split_once(':') else { return false };
    if provider.is_empty() || model.is_empty() {
        return false;
    }
    let Some(entry) = find(provider) else { return false };
    let cfg = rs::load_runtime_settings().unwrap_or_default();
    let pui = ui(&cfg, provider);
    if pui.is_disconnected {
        return false;
    }
    let configured = provider_is_configured(&entry);
    if !configured {
        if !pui.cached_models.is_empty() {
            let _ = rs::forget_provider_models(provider);
        }
        if !OPENCODE_PROVIDER_IDS.contains(&provider) {
            return false;
        }
    }
    let visible = pui.effective_visible_models();
    if !visible.is_empty() && !visible.iter().any(|m| m == model) {
        return false;
    }
    if !model_is_accessible(provider, model, configured) {
        return false;
    }
    (catalog_is_trusted(provider) || is_agent_model_id(model)) && pui.cached_models.iter().any(|m| m == model)
}

#[cfg(test)]
mod tests {
    //! The ordinary model list and the settings key check read OpenRouter's
    //! key endpoint differently: only a person testing a key asks it. Driven
    //! against a local stand-in through the test-only base redirect, which
    //! OpenRouter's fixed catalog address otherwise leaves no way in.

    use super::{discover_provider_models, discover_provider_models_checked_for, find, set_test_openrouter_base, CheckFailureKind, ProviderCheckError};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// A local stand-in for OpenRouter whose key endpoint answers 503 — an
    /// outage that says nothing about the key — while its model list works.
    async fn outage_fake() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    return;
                };
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    let n = sock.read(&mut buf).await.unwrap_or(0);
                    let request = String::from_utf8_lossy(&buf[..n]).to_ascii_lowercase();
                    let (status, body) = if request.contains("/auth/key") { (503, "{}".to_string()) } else { (200, r#"{"data":[{"id":"fake-model"}]}"#.to_string()) };
                    let resp = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });
        base
    }

    /// The ordinary list never asks the key endpoint: an outage there hides
    /// no models from the picker, the CLI or startup. The settings check —
    /// the one path that asks it — reads the same outage as `unreachable`,
    /// which says nothing about the key.
    #[tokio::test]
    async fn openrouter_key_outage_hides_no_models_and_says_unreachable() {
        set_test_openrouter_base(&outage_fake().await);
        let entry = find("openrouter").expect("the builtin OpenRouter entry");
        let mut overrides = std::collections::HashMap::new();
        overrides.insert("OPENROUTER_API_KEY".to_string(), "sk-or-test".to_string());
        let models = discover_provider_models(&entry, &overrides).await;
        assert_eq!(models, vec!["fake-model".to_string()], "the list asks only the model endpoint");
        let err = discover_provider_models_checked_for(&entry, &overrides, None).await.unwrap_err();
        let check = err.downcast_ref::<ProviderCheckError>().expect("the check's own error");
        assert_eq!(check.kind, CheckFailureKind::Unreachable, "an outage says nothing about the key");
    }
}
