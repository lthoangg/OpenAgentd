//! The hosted model: an OpenAI-compatible endpoint that only signed-in
//! OpenAgentd accounts may use (provider id [`PROVIDER_ID`], model keys
//! `agentd:<id>`, the id being what the endpoint's `GET /models` lists).
//!
//! Its credential is a short-lived model token the signed-in device fetches
//! from OpenAgentd Cloud. This crate does not know the cloud: the server
//! hands it a [`ModelTokens`] source ([`set_model_tokens`]). The provider
//! never reads saved keys, so no other provider's key is sent on it, and
//! the token goes only to the endpoint below.
//!
//! - On unless `OPENAGENTD_HOSTED_MODEL=off` ([`enabled`]): off, the id is
//!   not built, and no plugin may take it.
//! - The endpoint is pinned in the build ([`PINNED_BASE_URL`]); debug
//!   builds may point it elsewhere with `OPENAGENTD_HOSTED_MODEL_URL`. It
//!   never comes from the cloud, so the cloud cannot send prompts elsewhere.
//! - The source refreshes a token before it expires. A 401 from the
//!   endpoint drops the token, fetches one more and retries once; a second
//!   401 ends the request with [`UNAVAILABLE`] instead of a retry loop.
//! - It runs online and receives the prompts, files and tool output of its
//!   requests, so no provider is built until the user accepted that
//!   ([`notice_accepted`]), whichever way the model was chosen.
//! - Chat Completions in the self-hosted dialect, so earlier reasoning goes
//!   back as `reasoning_content`. The session's cache root goes as
//!   `prompt_cache_key` (`agent::streaming::routes_by_session`), which keeps
//!   a session on one server; a call with only the session's id (a lead
//!   session, a summary, a goal check) sends that id instead.
//! - The endpoint takes text, inline (`data:`) images and, where its
//!   `/models` says so, inline video; clips from `read` are loaded into user
//!   messages ([`crate::media`]). A request with an image link is refused
//!   here, before a token is fetched, and the endpoint's own `400
//!   unsupported_content` gets the same message ([`IMAGE_LINK`]); neither is
//!   retried. A request with a clip keeps the endpoint's 400, so the agent
//!   asks again without the clip.
//! - The models and the allowance are read from the endpoint with the same
//!   token ([`hosted`]); this crate names no model and keeps what it read
//!   for the account that read it only.
//! - Every request says it is the app ([`call_headers`]): `User-Agent`,
//!   the `prompt_cache_key` as `x-openagentd-session`, and one
//!   `x-openagentd-request` id per call, which the 401 retry keeps.

mod hosted;

pub use hosted::{cached_models, implicit_probe_allowed, model_registry_overlay, refresh_models, usage, HostedError};

use crate::openai::{shared_client, CompletionsDialect, CompletionsHandler};
use crate::types::*;
use serde_json::json;
use std::fmt;
use std::future::Future;
use std::sync::{Arc, RwLock};

pub const PROVIDER_ID: &str = "agentd";

/// `off` turns the hosted model off. On by default.
pub const FLAG_ENV: &str = "OPENAGENTD_HOSTED_MODEL";

/// Points a debug build at another endpoint (a local gate).
pub const BASE_URL_ENV: &str = "OPENAGENTD_HOSTED_MODEL_URL";

/// The endpoint every build uses unless a debug build overrides it.
const PINNED_BASE_URL: &str = "https://model.openagentd.dev/v1";

pub const UNAVAILABLE: &str = "The free model is not available right now.";
pub const SIGN_IN: &str = "Sign in to an OpenAgentd account to use the free model.";
pub const IMAGE_LINK: &str = "This model can't open image links; attach the image instead.";

/// Whether the hosted model is on (anything but `OPENAGENTD_HOSTED_MODEL=off`).
pub fn enabled() -> bool {
    !std::env::var(FLAG_ENV).is_ok_and(|v| v.trim().eq_ignore_ascii_case("off"))
}

/// The endpoint's base URL: the pinned one, or in a debug build the
/// development override.
pub fn base_url() -> Option<String> {
    #[cfg(debug_assertions)]
    if let Some(url) = std::env::var(BASE_URL_ENV).ok().filter(|v| !v.trim().is_empty()) {
        return Some(url.trim().trim_end_matches('/').to_string());
    }
    Some(PINNED_BASE_URL.to_string()).filter(|u| !u.is_empty())
}

/// A model token. Opaque; `Debug` never shows it.
#[derive(Clone, PartialEq, Eq)]
pub struct ModelToken(String);

impl ModelToken {
    pub fn new(token: impl Into<String>) -> Self {
        ModelToken(token.into())
    }
    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for ModelToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("[redacted]")
    }
}

/// Why no token was given.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TokenRefusal {
    /// No account on this device, or this device is no longer in it.
    SignedOut,
    /// The account was not given the hosted model ([`ACCESS_REQUIRED`]).
    NoAccess,
    /// The cloud issues no model tokens to anyone now ([`OFF`]).
    Off,
    /// The cloud issues none to this account now (locked, closing).
    Unavailable,
    /// No answer from the cloud: worth asking again once it is back.
    Unreachable(String),
}

/// The cloud's code for an account without the hosted model.
pub const ACCESS_REQUIRED: &str = "model_access_required";
/// The cloud's code while it issues no model tokens at all.
pub const OFF: &str = "hosted_model_off";

impl From<TokenRefusal> for ProviderError {
    fn from(r: TokenRefusal) -> Self {
        match r {
            TokenRefusal::SignedOut => ProviderError::Auth(SIGN_IN.into()),
            TokenRefusal::NoAccess => refused(ACCESS_REQUIRED),
            TokenRefusal::Off => refused(OFF),
            TokenRefusal::Unavailable => ProviderError::Auth(UNAVAILABLE.into()),
            TokenRefusal::Unreachable(why) => ProviderError::Network(why),
        }
    }
}

/// A cloud refusal in the shape of the endpoint's own (`403` with
/// `error.code`), so the agent reads both one way and a model read takes it
/// as no access.
fn refused(code: &str) -> ProviderError {
    ProviderError::Http { status: 403, body: json!({"error": {"code": code}}).to_string(), headers: vec![], message: UNAVAILABLE.into() }
}

/// Where model tokens come from: the signed-in device.
#[async_trait::async_trait]
pub trait ModelTokens: Send + Sync {
    /// A token with more than a minute to live.
    async fn token(&self) -> Result<ModelToken, TokenRefusal>;
    /// The endpoint refused `used`: do not give it out again.
    fn forget(&self, used: &ModelToken);
    /// The signed-in account these tokens are for: what the models and
    /// allowance read with them belong to.
    fn account(&self) -> Option<String>;
}

static TOKENS: RwLock<Option<Arc<dyn ModelTokens>>> = RwLock::new(None);

/// Sets the token source (the server's cloud module), or removes it.
pub fn set_model_tokens(tokens: Option<Arc<dyn ModelTokens>>) {
    *TOKENS.write().expect("model tokens lock") = tokens;
    hosted::forget_all();
}

/// The account whose tokens this server gives out, if any.
pub fn account() -> Option<String> {
    model_tokens()?.account()
}

/// A short tag of [`account`] that names no one: what a client keys what it
/// holds about the account by, so another account is never shown it.
pub fn account_scope() -> Option<String> {
    use sha2::{Digest, Sha256};
    account().map(|a| hex::encode(&Sha256::digest(a.as_bytes())[..8]))
}

fn model_tokens() -> Option<Arc<dyn ModelTokens>> {
    TOKENS.read().expect("model tokens lock").clone()
}

/// The provider's catalog entry (`catalog::all_providers`): present only
/// while the hosted model is on. Its kind is `account`: no key, no sign-in
/// of its own, only the OpenAgentd account this server is signed in to.
pub fn catalog_entry() -> serde_json::Value {
    json!({
        "id": PROVIDER_ID,
        "label": "OpenAgentd free model",
        "description": "Runs online with your OpenAgentd account. No API key.",
        "kind": "account",
    })
}

/// Whether a message carries an image by link rather than inline.
fn has_image_link(messages: &[ChatMessage]) -> bool {
    messages.iter().any(|m| match m {
        ChatMessage::User { parts: Some(p), .. } | ChatMessage::Tool { parts: Some(p), .. } => {
            p.iter().any(|b| matches!(b, ContentBlock::ImageUrl { url, .. } if !url.starts_with("data:")))
        }
        _ => false,
    })
}

fn unsupported_content(e: &ProviderError) -> bool {
    matches!(e, ProviderError::Http { status: 400, body, .. } if body.contains("unsupported_content"))
}

/// The headers one model call sends on every attempt: the app's version,
/// the session (its `prompt_cache_key`, when it has one that fits in a
/// header) and a new id for this call.
fn call_headers(merged: &Kwargs) -> Vec<(String, String)> {
    let mut h = vec![("User-Agent".to_string(), format!("openagentd/{}", appv3_core::VERSION)), ("x-openagentd-request".to_string(), uuid::Uuid::now_v7().to_string())];
    let session = merged.get("prompt_cache_key").and_then(|v| v.as_str());
    if let Some(key) = session.filter(|k| !k.is_empty() && reqwest::header::HeaderValue::from_str(k).is_ok()) {
        h.push(("x-openagentd-session".to_string(), key.to_string()));
    }
    h
}

/// The provider for `model`, or why there is none.
pub fn build(model: &str, kw: Kwargs) -> ProviderResult<Arc<dyn LlmProvider>> {
    let base_url = base_url().ok_or_else(|| ProviderError::Unconfigured(UNAVAILABLE.into()))?;
    Ok(Arc::new(HostedModelProvider { model: model.to_string(), provider_name: PROVIDER_ID.to_string(), base_url, kw, client: shared_client() }))
}

pub struct HostedModelProvider {
    model: String,
    provider_name: String,
    base_url: String,
    kw: Kwargs,
    client: reqwest::Client,
}

impl HostedModelProvider {
    /// The call's kwargs, with the session's id as `prompt_cache_key` when
    /// the caller gave no cache root: Chat Completions has no other field
    /// that keeps a session on one server.
    fn request_kwargs(&self, call: &Kwargs) -> Kwargs {
        let mut m = self.merged_kwargs(call);
        if m.get("prompt_cache_key").is_none_or(|v| v.is_null()) {
            if let Some(sid) = m.get("session_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                let key = uuid::Uuid::parse_str(sid).map(|u| u.hyphenated().to_string()).unwrap_or_else(|_| sid.to_string());
                m.insert("prompt_cache_key".into(), json!(key));
            }
        }
        m
    }

    /// `messages` with their clips loaded; `None` when there are none.
    async fn lift_media(&self, messages: &[ChatMessage]) -> Option<Vec<ChatMessage>> {
        crate::media::lift_for(messages, Some(format!("{PROVIDER_ID}:{}", self.model))).await
    }

    /// The request's handler: the token is its only credential.
    fn handler(&self, token: &ModelToken, call: &[(String, String)]) -> CompletionsHandler {
        let mut headers = vec![("Authorization".to_string(), format!("Bearer {}", token.expose())), ("Content-Type".to_string(), "application/json".to_string())];
        headers.extend_from_slice(call);
        CompletionsHandler::new(&self.model, &self.base_url, headers, CompletionsDialect::Legacy)
    }

    /// Runs `call` with a token ([`with_token`]), after refusing an image link.
    async fn send<T, Fut: Future<Output = ProviderResult<T>>>(&self, messages: &[ChatMessage], merged: &Kwargs, call: impl Fn(CompletionsHandler) -> Fut) -> ProviderResult<T> {
        if has_image_link(messages) {
            return Err(ProviderError::Invalid(IMAGE_LINK.into()));
        }
        let headers = call_headers(merged);
        let link = |e: &ProviderError| unsupported_content(e) && !crate::media::has_media(messages);
        with_token(|token| call(self.handler(token, &headers))).await.map_err(|e| if link(&e) { ProviderError::Invalid(IMAGE_LINK.into()) } else { e })
    }
}

/// Runs `call` with a token; on a 401, once more with a new one. A second
/// 401 is [`UNAVAILABLE`], not another try.
async fn with_token<T, Fut: Future<Output = ProviderResult<T>>>(call: impl Fn(&ModelToken) -> Fut) -> ProviderResult<T> {
    let tokens = model_tokens().ok_or(TokenRefusal::SignedOut)?;
    let token = tokens.token().await?;
    match call(&token).await {
        Err(e) if e.status() == Some(401) => tokens.forget(&token),
        done => return done,
    }
    tracing::info!("hosted_model_token_refused retry=1");
    let token = tokens.token().await?;
    match call(&token).await {
        Err(e) if e.status() == Some(401) => {
            tokens.forget(&token);
            tracing::warn!("hosted_model_token_refused retry=0");
            Err(ProviderError::Auth(UNAVAILABLE.into()))
        }
        done => done,
    }
}

#[async_trait::async_trait]
impl LlmProvider for HostedModelProvider {
    fn model(&self) -> &str {
        &self.model
    }
    fn provider_name(&self) -> Option<&str> {
        Some(&self.provider_name)
    }
    fn base_kwargs(&self) -> &Kwargs {
        &self.kw
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        let merged = self.request_kwargs(kwargs);
        let lifted = self.lift_media(messages).await;
        let wire = lifted.as_deref().unwrap_or(messages);
        let (client, merged, model) = (&self.client, &merged, self.model.as_str());
        self.send(messages, merged, |h| async move { h.chat(client, wire, tools, merged, Some(model)).await }).await
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        let merged = self.request_kwargs(kwargs);
        let lifted = self.lift_media(messages).await;
        let wire = lifted.as_deref().unwrap_or(messages);
        let (client, merged) = (&self.client, &merged);
        self.send(messages, merged, |h| async move { h.stream(client, wire, tools, merged).await }).await
    }
}
