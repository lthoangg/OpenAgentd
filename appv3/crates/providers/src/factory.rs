//! Provider factory.

use crate::anthropic::{AnthropicProvider, ANTHROPIC_API_BASE};
use crate::catalog::supported_providers;
use crate::creds::CredentialStore;
use crate::google::{GoogleGenAiProvider, API_BASE_URL as GOOGLE_BASE};
use crate::oauth::TokenSlot;
use crate::openai::{should_use_responses, CompletionsDialect, OpenAiProvider, API_BASE_URL as OPENAI_BASE};
use crate::registry::{get_model_cost, get_model_limits, get_model_transport};
use crate::types::*;
use serde_json::json;
use std::sync::{Arc, Mutex, OnceLock};

pub struct CompatSpec {
    pub provider_id: &'static str,
    pub label: &'static str,
    pub env_var: &'static str,
    pub base_url: &'static str,
    pub base_url_env_var: Option<&'static str>,
    pub default_api_key: &'static str,
}

pub const COMPAT_SPECS: &[CompatSpec] = &[
    CompatSpec {
        provider_id: "opencode",
        label: "OpenCode Zen",
        env_var: "OPENCODE_ZEN_API_KEY",
        base_url: "https://opencode.ai/zen/v1",
        base_url_env_var: None,
        default_api_key: "",
    },
    CompatSpec {
        provider_id: "opencode-go",
        label: "OpenCode Go",
        env_var: "OPENCODE_GO_API_KEY",
        base_url: "https://opencode.ai/zen/go/v1",
        base_url_env_var: None,
        default_api_key: "",
    },
    CompatSpec {
        provider_id: "openrouter",
        label: "OpenRouter",
        env_var: "OPENROUTER_API_KEY",
        base_url: "https://openrouter.ai/api/v1",
        base_url_env_var: None,
        default_api_key: "",
    },
    CompatSpec { provider_id: "nvidia", label: "NVIDIA", env_var: "NVIDIA_API_KEY", base_url: "https://integrate.api.nvidia.com/v1", base_url_env_var: None, default_api_key: "" },
    CompatSpec {
        provider_id: "router9",
        label: "9Router",
        env_var: "ROUTER9_API_KEY",
        base_url: "http://localhost:20128/v1",
        base_url_env_var: Some("ROUTER9_BASE_URL"),
        default_api_key: "",
    },
    CompatSpec {
        provider_id: "cliproxy",
        label: "CLIProxyAPI",
        env_var: "CLIPROXY_API_KEY",
        base_url: "http://localhost:8317/v1",
        base_url_env_var: Some("CLIPROXY_BASE_URL"),
        default_api_key: "",
    },
    CompatSpec {
        provider_id: "local",
        label: "Self-hosted",
        env_var: "LOCALAI_API_KEY",
        base_url: "",
        base_url_env_var: Some("LOCALAI_BASE_URL"),
        // Local servers may run without a key; the env var, when set, overrides it.
        default_api_key: "local",
    },
    CompatSpec { provider_id: "xai", label: "xAI", env_var: "XAI_API_KEY", base_url: "https://api.grok.com/v1", base_url_env_var: None, default_api_key: "" },
    CompatSpec { provider_id: "deepseek", label: "DeepSeek", env_var: "DEEPSEEK_API_KEY", base_url: "https://api.deepseek.com/v1", base_url_env_var: None, default_api_key: "" },
];

pub fn compat_spec(id: &str) -> Option<&'static CompatSpec> {
    COMPAT_SPECS.iter().find(|s| s.provider_id == id)
}

/// Require an API key, reading `creds` (overrides → exported env →
/// `credentials.yaml`).
pub fn require_api_key(creds: &CredentialStore, env_var: &str, label: &str) -> ProviderResult<String> {
    let v = creds.get(env_var);
    if !v.is_empty() {
        return Ok(v);
    }
    Err(ProviderError::Unconfigured(format!("{label} API key is required. Add one in Settings → Model providers, or export {env_var}.")))
}

pub const UNCONFIGURED_TOKEN: &str = "__PROVIDER_MODEL__";

pub fn unconfigured_message(agent_name: Option<&str>) -> String {
    let subject = match agent_name {
        Some(name) => format!("Agent '{name}' has no model configured."),
        None => "No model is configured yet.".to_string(),
    };
    format!("{subject} Connect a model on the new-session screen or in Settings → Model providers.")
}

#[cfg(test)]
mod unconfigured_message_tests {
    use super::*;

    #[test]
    fn names_the_agent_when_known_and_never_shows_a_question_mark() {
        assert!(unconfigured_message(Some("code")).starts_with("Agent 'code' has no model configured."));
        let anonymous = unconfigured_message(None);
        assert!(anonymous.starts_with("No model is configured yet."));
        assert!(!anonymous.contains('?'));
    }

    #[test]
    fn says_where_to_connect_a_model_in_the_words_the_app_uses() {
        let message = unconfigured_message(None);
        assert!(message.ends_with("Connect a model on the new-session screen or in Settings → Model providers."));
    }
}

/// The `<VAR>_BASE_URL` value in effect for a compat provider, empty when none is set.
fn spec_base_url(name: &str, creds: &CredentialStore) -> String {
    compat_spec(name).and_then(|s| s.base_url_env_var).map(|var| creds.get(var)).filter(|s| !s.is_empty()).unwrap_or_default()
}

fn named<P: LlmProvider + 'static>(p: P) -> Arc<dyn LlmProvider> {
    Arc::new(p)
}

/// Build a provider for `"<provider>:<model>"` with the stored credentials.
pub fn build_provider(model_str: Option<&str>, model_kwargs: Kwargs) -> ProviderResult<Arc<dyn LlmProvider>> {
    let (name, model) = parse_model_str(model_str)?;
    crate::pool::build_pooled(name, model, model_kwargs)
}

/// Build with explicit candidate values (validating credentials before they
/// are saved): `overrides` win over the exported env and the store.
pub fn build_provider_with_overrides(model_str: Option<&str>, model_kwargs: Kwargs, overrides: std::collections::HashMap<String, String>) -> ProviderResult<Arc<dyn LlmProvider>> {
    let (name, model) = parse_model_str(model_str)?;
    if crate::plugin::find_provider_plugin(name).is_some_and(|p| p.info().supports_multiple_credentials) {
        if let Some(c) = crate::pool::active_credential(name) {
            return build_member(name, model, model_kwargs, &CredentialStore::for_account(name, &c.id).with_overrides(overrides), None);
        }
    }
    build_member(name, model, model_kwargs, &CredentialStore::for_provider(name, overrides), None)
}

/// Explicit tests of an account must not fall back to another account's values.
pub fn build_provider_for_credential(
    model_str: Option<&str>,
    model_kwargs: Kwargs,
    credential_id: &str,
    overrides: std::collections::HashMap<String, String>,
) -> ProviderResult<Arc<dyn LlmProvider>> {
    let (name, model) = parse_model_str(model_str)?;
    if appv3_core::credentials::snapshot().find(name, credential_id).is_none() {
        return Err(ProviderError::Invalid(format!("Credential '{credential_id}' not found for '{name}'.")));
    }
    let creds = CredentialStore::for_account(name, credential_id).with_overrides(overrides);
    build_member(name, model, model_kwargs, &creds, Some(&TokenSlot::new(name, credential_id)))
}

/// Split and validate `"<provider>:<model>"`.
pub fn parse_model_str(model_str: Option<&str>) -> ProviderResult<(&str, &str)> {
    let model_str = model_str.unwrap_or("");
    if model_str.is_empty() {
        return Err(ProviderError::Invalid(
            "No model specified. Set 'model' in the agent's .md frontmatter (format: 'provider:model', e.g. 'googlegenai:gemini-4-carbon').".into(),
        ));
    }
    if model_str.contains(UNCONFIGURED_TOKEN) {
        return Err(ProviderError::Unconfigured(unconfigured_message(None)));
    }
    let Some((name, model)) = model_str.split_once(':') else {
        return Err(ProviderError::Invalid(format!("Invalid model format '{model_str}'. Expected 'provider:model' (e.g. 'zai:glm-5-turbo', 'googlegenai:gemini-4-carbon').")));
    };
    Ok((name, model))
}

/// The official OpenAI API. Uses the Responses API unless the model's
/// settings say `responses_api: false`: newer models reason by default and
/// reject function tools on /v1/chat/completions, with no thinking level set.
pub fn openai_provider(key: &str, model: &str, kw: Kwargs) -> ProviderResult<OpenAiProvider> {
    let explicit = kw.contains_key("responses_api");
    let mut p = OpenAiProvider::new(key, model, OPENAI_BASE, kw, CompletionsDialect::OpenAi, true)?;
    if !explicit {
        p.use_responses = true;
    }
    Ok(p)
}

/// A self-hosted server. Chat completions by default, which carry the
/// thinking level through the chat template (the Legacy dialect); servers
/// differ in how far they implement `/responses`. A model opts in with
/// `responses_api: true` in its settings (Settings → Model providers, kept in
/// `settings.yaml`) or `transport: {api_family: responses}` in its
/// `model_registry.yaml` entry; the settings win.
pub fn local_provider(key: &str, model: &str, base_url: &str, kw: Kwargs) -> ProviderResult<OpenAiProvider> {
    let transport = get_model_transport(Some(&format!("local:{model}")));
    let kw = with_saved_responses_api(kw, saved_responses_api(model));
    let use_responses = local_uses_responses(&kw, transport.as_deref());
    let mut p = OpenAiProvider::new(key, model, base_url, kw, CompletionsDialect::Legacy, true)?;
    p.use_responses = use_responses;
    Ok(p)
}

/// Whether self-hosted `model` is called over the Responses API, given its
/// saved choice: the rule `local_provider` follows. Shown as its toggle.
pub fn local_model_uses_responses(model: &str, saved: Option<bool>) -> bool {
    let kw = with_saved_responses_api(Kwargs::new(), saved);
    local_uses_responses(&kw, get_model_transport(Some(&format!("local:{model}"))).as_deref())
}

fn saved_responses_api(model: &str) -> Option<bool> {
    appv3_core::runtime_settings::provider_ui("local").model_settings.get(model).and_then(|m| m.responses_api)
}

/// The model's saved choice, unless the caller already set one.
fn with_saved_responses_api(mut kw: Kwargs, saved: Option<bool>) -> Kwargs {
    if let Some(on) = saved {
        kw.entry("responses_api".to_string()).or_insert(serde_json::json!(on));
    }
    kw
}

fn local_uses_responses(kw: &Kwargs, transport: Option<&str>) -> bool {
    if kw.contains_key("responses_api") {
        return should_use_responses(kw);
    }
    transport == Some("responses")
}

/// Build one concrete provider: API keys and settings come from `creds`,
/// an OAuth provider's tokens from `slot` (the account in use when `None`).
pub fn build_member(name: &str, model: &str, model_kwargs: Kwargs, creds: &CredentialStore, slot: Option<&TokenSlot>) -> ProviderResult<Arc<dyn LlmProvider>> {
    let env = |n: &str| creds.get(n);
    let kw = model_kwargs;
    let pname = Some(name.to_string());
    match name {
        "openai" => {
            let key = require_api_key(creds, "OPENAI_API_KEY", "OpenAI")?;
            let mut p = openai_provider(&key, model, kw)?;
            p.provider_name = pname;
            Ok(named(p))
        }
        // Reads nothing from `creds`: its only credential is the account's model token.
        crate::hosted_model::PROVIDER_ID if crate::hosted_model::enabled() => crate::hosted_model::build(model, kw),
        // A local server with no base URL is not configured, whatever the
        // credential store holds.
        _ if compat_spec(name).is_some() && name == "local" && spec_base_url(name, creds).is_empty() => Err(ProviderError::Unconfigured(
            "The self-hosted provider needs a base URL. Set it in Settings → Model providers (e.g. http://localhost:11434/v1) or export LOCALAI_BASE_URL.".into(),
        )),
        _ if compat_spec(name).is_some() => {
            let spec = compat_spec(name).unwrap();
            let mut key = spec.default_api_key.to_string();
            let configured = env(spec.env_var);
            if !configured.is_empty() {
                key = configured;
            }
            if spec.default_api_key.is_empty() {
                key = require_api_key(creds, spec.env_var, spec.label)?;
            }
            let base_url = spec.base_url_env_var.map(env).filter(|s| !s.is_empty()).unwrap_or_else(|| spec.base_url.to_string());
            match name {
                "opencode" | "opencode-go" => build_opencode(name, model, &key, &base_url, kw),
                "deepseek" => {
                    let mut p = OpenAiProvider::new(&key, model, spec.base_url, kw, CompletionsDialect::DeepSeek, false)?;
                    p.provider_name = pname;
                    Ok(named(p))
                }
                "xai" => {
                    let mut p = OpenAiProvider::new(&key, model, spec.base_url, kw, CompletionsDialect::OpenAi, true)?;
                    p.provider_name = pname;
                    Ok(named(p))
                }
                "local" => {
                    let key = if key.is_empty() { "local".to_string() } else { key };
                    let mut p = local_provider(&key, model, &base_url, kw)?;
                    p.provider_name = pname;
                    Ok(named(p))
                }
                _ => {
                    let mut p = OpenAiProvider::new(&key, model, &base_url, kw, CompletionsDialect::OpenAi, false)?;
                    p.provider_name = pname;
                    Ok(named(p))
                }
            }
        }
        "anthropic" => {
            let key = require_api_key(creds, "ANTHROPIC_API_KEY", "Anthropic")?;
            let base = Some(env("ANTHROPIC_BASE_URL")).filter(|s| !s.is_empty()).unwrap_or_else(|| ANTHROPIC_API_BASE.into());
            let mut p = AnthropicProvider::new(&key, model, &base, kw)?;
            p.provider_name = pname;
            Ok(named(p))
        }
        "googlegenai" => {
            let key = require_api_key(creds, "GOOGLE_API_KEY", "Google")?;
            let mut p = GoogleGenAiProvider::new(&key, model, GOOGLE_BASE, kw)?;
            p.provider_name = pname;
            Ok(named(p))
        }
        "vertexai" => {
            let key = require_api_key(creds, "VERTEXAI_API_KEY", "Vertex AI")?;
            let project = Some(env("GOOGLE_CLOUD_PROJECT")).filter(|s| !s.is_empty());
            let location = Some(env("GOOGLE_CLOUD_LOCATION")).filter(|s| !s.is_empty()).unwrap_or_else(|| "global".into());
            let mut p = GoogleGenAiProvider::vertex(&key, model, project.as_deref(), &location, kw)?;
            p.provider_name = pname;
            Ok(named(p))
        }
        // OAuth / cloud-credential providers name themselves in their builders;
        // `_with_provider_name` then overwrites with the registry name.
        "copilot" => match slot {
            Some(s) => crate::copilot::build_for(model, kw, s),
            None => crate::copilot::build(model, kw),
        },
        "codex" => crate::codex::build_for(model, kw, &slot.cloned().unwrap_or_else(crate::codex::oauth_slot)),
        "grok" => crate::grok::build_for(model, kw, &slot.cloned().unwrap_or_else(crate::grok::oauth_slot)),
        "bedrock" => crate::bedrock::build(model, kw, creds),
        "cf" => crate::cloudflare::build(model, kw, creds),
        "zai" => {
            let key = require_api_key(creds, "ZAI_API_KEY", "ZAI")?;
            let mut p = OpenAiProvider::new(&key, model, "https://api.z.ai/api/paas/v4", kw, CompletionsDialect::Zai, true)?;
            p.provider_name = pname;
            Ok(named(p))
        }
        _ => match crate::plugin::find_provider_plugin(name) {
            Some(plugin) => plugin.build(crate::plugin::BuildContext { provider_id: name.to_string(), model: model.to_string(), model_kwargs: kw, credentials: creds.clone() }),
            None => Err(ProviderError::Unconfigured(format!("Unsupported provider '{name}'. Supported providers: {}", supported_providers().join(", ")))),
        },
    }
}

fn build_opencode(pid: &str, model: &str, key: &str, base_url: &str, kw: Kwargs) -> ProviderResult<Arc<dyn LlmProvider>> {
    if key.is_empty() {
        let env_var = if pid == "opencode-go" { "OPENCODE_GO_API_KEY" } else { "OPENCODE_ZEN_API_KEY" };
        return Err(ProviderError::Invalid(format!("OpenCode API key is required. Set {env_var}.")));
    }
    let model_id = format!("{pid}:{model}");
    if pid == "opencode" && get_model_cost(Some(&model_id)).input == Some(0.0) {
        return Err(ProviderError::Invalid(format!("OpenCode Zen model '{model}' is not supported; free OpenCode models only open using OpenCode's own harness.")));
    }
    let base = base_url.trim_end_matches('/');
    let pname = Some(pid.to_string());
    match get_model_transport(Some(&model_id)).as_deref().unwrap_or("chat_completions") {
        "messages" => {
            let mut kw = kw;
            if !kw.contains_key("max_tokens") {
                if let Some(m) = get_model_limits(Some(&model_id)).max_completion_tokens {
                    kw.insert("max_tokens".into(), json!(m));
                }
            }
            let mut p = AnthropicProvider::new(key, model, base.strip_suffix("/v1").unwrap_or(base), kw)?;
            p.provider_name = pname;
            Ok(named(p))
        }
        "generate_content" => {
            let mut p = GoogleGenAiProvider::new(key, model, base, kw)?;
            p.provider_name = pname;
            Ok(named(p))
        }
        "responses" => {
            let mut p = OpenAiProvider::new(key, model, base, kw, CompletionsDialect::OpenAi, true)?;
            p.use_responses = true;
            p.responses.preserve_stateless_reasoning = true;
            p.provider_name = pname;
            Ok(named(p))
        }
        _ => {
            let dialect = if model.starts_with("deepseek-") { CompletionsDialect::DeepSeek } else { CompletionsDialect::OpenAi };
            let mut p = OpenAiProvider::new(key, model, base, kw, dialect, false)?;
            p.provider_name = pname;
            Ok(named(p))
        }
    }
}

/// Builds the real provider; called again until it succeeds.
pub type ProviderBuilder = Arc<dyn Fn() -> ProviderResult<Arc<dyn LlmProvider>> + Send + Sync>;

/// Stand-in for a provider that failed to build (expired OAuth login, missing
/// key, network blip). Each call retries the build, so fixing credentials
/// takes effect without restarting the app. The first successful build is
/// kept and every later call goes straight to it.
pub struct RetryingProvider {
    builder: ProviderBuilder,
    /// Shown when a failed build gives no message of its own.
    fallback_message: String,
    built: OnceLock<Arc<dyn LlmProvider>>,
    kw: Kwargs,
    /// Passed on once there is a provider to bind.
    session: Mutex<Option<String>>,
}

impl RetryingProvider {
    pub fn new(builder: ProviderBuilder, fallback_message: String) -> Self {
        Self { builder, fallback_message, built: OnceLock::new(), kw: Kwargs::new(), session: Mutex::default() }
    }

    async fn provider(&self) -> ProviderResult<&Arc<dyn LlmProvider>> {
        if let Some(p) = self.built.get() {
            return Ok(p);
        }
        // Plugin builds block on the JS runtime (an OAuth refresh can take a
        // network round trip), so keep them off the async workers.
        let builder = self.builder.clone();
        let built = tokio::task::spawn_blocking(move || builder()).await.map_err(|e| ProviderError::Other(e.to_string()))?;
        match built {
            Ok(p) => {
                tracing::info!("provider_build_recovered model={}", p.model());
                let session = self.session.lock().unwrap();
                if let Some(root) = session.as_deref() {
                    p.bind_session(root);
                }
                Ok(self.built.get_or_init(|| p))
            }
            Err(e) => {
                let msg = e.to_string();
                Err(ProviderError::Unconfigured(if msg.is_empty() { self.fallback_message.clone() } else { msg }))
            }
        }
    }
}

#[async_trait::async_trait]
impl LlmProvider for RetryingProvider {
    fn model(&self) -> &str {
        self.built.get().map(|p| p.model()).unwrap_or("__unconfigured__")
    }
    fn provider_name(&self) -> Option<&str> {
        self.built.get().and_then(|p| p.provider_name())
    }
    fn support_interrupt(&self) -> bool {
        self.built.get().map(|p| p.support_interrupt()).unwrap_or(true)
    }
    fn reports_response_id(&self) -> bool {
        self.built.get().is_some_and(|p| p.reports_response_id())
    }
    fn base_kwargs(&self) -> &Kwargs {
        self.built.get().map(|p| p.base_kwargs()).unwrap_or(&self.kw)
    }
    fn merged_kwargs(&self, call: &Kwargs) -> Kwargs {
        match self.built.get() {
            Some(p) => p.merged_kwargs(call),
            None => call.clone(),
        }
    }
    fn cost_model_id(&self) -> Option<String> {
        match self.built.get() {
            Some(p) => p.cost_model_id(),
            None => Some(self.model().to_string()),
        }
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        self.provider().await?.chat(messages, tools, kwargs).await
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        self.provider().await?.stream(messages, tools, kwargs).await
    }
    async fn web_search(&self, query: &str, max: usize) -> ProviderResult<crate::web_search::WebSearchAnswer> {
        self.provider().await?.web_search(query, max).await
    }
    fn bind_session(&self, root: &str) {
        let mut session = self.session.lock().unwrap();
        *session = Some(root.to_string());
        if let Some(p) = self.built.get() {
            p.bind_session(root);
        }
    }
    fn rotate_credential(&self, err: &ProviderError, reason: &str, cooldown_secs: f64) -> Option<String> {
        self.built.get()?.rotate_credential(err, reason, cooldown_secs)
    }
    fn credential_recovery_secs(&self) -> Option<f64> {
        self.built.get()?.credential_recovery_secs()
    }
    fn served_credential(&self) -> Option<(String, String)> {
        self.built.get()?.served_credential()
    }
    fn pinned_credential(&self) -> Option<String> {
        self.built.get()?.pinned_credential()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Newer OpenAI models reason by default and reject function tools on
    /// /v1/chat/completions ("use /v1/responses"), even with no thinking set.
    #[test]
    fn official_openai_uses_the_responses_api_by_default() {
        assert!(openai_provider("sk-test", "gpt-5.6-terra", Kwargs::new()).unwrap().use_responses);
        let mut kw = Kwargs::new();
        kw.insert("thinking_level".into(), serde_json::json!("none"));
        assert!(openai_provider("sk-test", "gpt-5.6-terra", kw).unwrap().use_responses);
    }

    #[test]
    fn official_openai_keeps_chat_completions_when_configured() {
        let mut kw = Kwargs::new();
        kw.insert("responses_api".into(), serde_json::json!(false));
        assert!(!openai_provider("sk-test", "gpt-6-luna", kw).unwrap().use_responses);
    }

    #[test]
    fn a_self_hosted_model_thinks_over_chat_completions_unless_it_opts_in() {
        let kw = |pairs: &[(&str, serde_json::Value)]| pairs.iter().map(|(k, v)| (k.to_string(), v.clone())).collect::<Kwargs>();
        let high = kw(&[("thinking_level", json!("high"))]);
        assert!(!local_uses_responses(&high, None), "a thinking level alone stays on chat completions");
        assert!(!local_provider("local", "some-model", "http://127.0.0.1:1/v1", high.clone()).unwrap().use_responses);
        assert!(local_uses_responses(&high, Some("responses")), "the registry entry opts in");
        assert!(local_uses_responses(&kw(&[("responses_api", json!(true))]), None), "the model's settings opt in");
        assert!(!local_uses_responses(&kw(&[("responses_api", json!(false))]), Some("responses")), "settings win over the registry");
    }

    #[test]
    fn a_saved_responses_api_choice_reaches_the_kwargs_unless_the_caller_set_one() {
        let on = with_saved_responses_api(Kwargs::new(), Some(true));
        assert_eq!(on.get("responses_api"), Some(&json!(true)));
        assert!(local_uses_responses(&on, None));
        let off = with_saved_responses_api(Kwargs::new(), Some(false));
        assert!(!local_uses_responses(&off, Some("responses")), "a saved off beats the registry");
        assert!(with_saved_responses_api(Kwargs::new(), None).is_empty());
        let mut caller = Kwargs::new();
        caller.insert("responses_api".into(), json!(false));
        assert_eq!(with_saved_responses_api(caller, Some(true)).get("responses_api"), Some(&json!(false)));
    }

    /// The catalogue (`data/provider_catalog.json`) is what Settings offers.
    /// An id it lists without an arm in `build_member` would be offered and
    /// then refused as unsupported on the first message.
    #[test]
    fn every_provider_in_the_catalogue_has_a_builder() {
        let ids = supported_providers();
        assert!(ids.len() >= 18 && ids.contains(&"zai") && ids.contains(&"local"), "{ids:?}");
        for id in ids {
            let creds = CredentialStore::for_credential(id, Default::default());
            if let Err(e) = build_member(id, "some-model", Kwargs::new(), &creds, None) {
                assert!(
                    !e.to_string().starts_with("Unsupported provider"),
                    "{id} is in provider_catalog.json but build_member in providers/src/factory.rs has no arm for it: add the arm, or a COMPAT_SPECS entry"
                );
            }
        }
    }

    #[test]
    fn error_messages_match_v2() {
        let e = build_provider(Some("gpt"), Kwargs::new()).err().unwrap();
        assert!(e.to_string().starts_with("Invalid model format 'gpt'."));
        let e = build_provider(Some("nope:x"), Kwargs::new()).err().unwrap();
        assert!(e.to_string().starts_with("Unsupported provider 'nope'. Supported providers: anthropic, bedrock"));
        assert!(matches!(build_provider(Some("__PROVIDER_MODEL__"), Kwargs::new()), Err(ProviderError::Unconfigured(_))));
    }

    #[test]
    fn only_providers_that_read_the_servers_id_report_it() {
        assert!(openai_provider("sk-test", "gpt-5.6-terra", Kwargs::new()).unwrap().reports_response_id());
        assert!(!crate::mock::MockProvider::new(vec![]).reports_response_id());
    }

    /// A stand-in says what the provider it built says, once it has built one.
    #[tokio::test]
    async fn a_retrying_provider_passes_the_answer_on_once_built() {
        let builder: ProviderBuilder = Arc::new(|| Ok(Arc::new(openai_provider("sk-test", "gpt-6-luna", Kwargs::new())?) as Arc<dyn LlmProvider>));
        let p = RetryingProvider::new(builder, "unconfigured".into());
        assert!(!p.reports_response_id(), "nothing is built yet");
        p.provider().await.unwrap();
        assert!(p.reports_response_id());
    }
}
