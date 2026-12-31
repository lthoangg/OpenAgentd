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
//! - The endpoint takes text, inline (`data:`) images and, where it offers
//!   that, video uploaded beforehand ([`files`]). A request
//!   with an image link is refused here, before a token is fetched, and the
//!   endpoint's own `400 unsupported_content` gets the same message
//!   ([`IMAGE_LINK`]); neither is retried. With a video in the request that
//!   400 is about the video, and the agent sends the request without it.
//! - It refuses a request with more than [`MAX_PICTURES`] images, so the
//!   oldest are left out of a longer one ([`newest_pictures`]).
//! - The models and the allowance are read from the endpoint with the same
//!   token ([`hosted`]); this crate names no model and keeps what it read
//!   for the account that read it only.
//! - Every request says it is the app ([`call_headers`]): `User-Agent`,
//!   the `prompt_cache_key` as `x-openagentd-session`, and one
//!   `x-openagentd-request` id per call, which every resend keeps.
//! - Where the endpoint offers it, a call sends only what its session added
//!   since the last one ([`continued`]).

mod continued;
mod files;
mod hosted;

pub use hosted::{cached_models, implicit_probe_allowed, model_registry_overlay, refresh_models, usage, HostedError};
pub(crate) use hosted::{files_offer, FilesOffer};

use crate::openai::{CompletionsDialect, CompletionsHandler, DEFAULT_REQUEST_TIMEOUT};
use crate::sse;
use crate::types::*;
use continued::{Body, Thread};
use serde_json::json;
use std::fmt;
use std::future::Future;
use std::sync::{Arc, OnceLock, RwLock};
use std::time::Duration;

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

/// The most images the endpoint takes in one request.
const MAX_PICTURES: usize = 64;
/// How many leave at a time past that. Leaving one out changes the request
/// from there on, which the prompt cache then misses; in batches, most calls
/// keep the start of the one before.
const PICTURE_BATCH: usize = 16;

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
    continued::forget_all();
    files::forget_all();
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

/// `messages` with a note in place of the oldest images when they hold more
/// than [`MAX_PICTURES`]; `None` when all may go.
fn newest_pictures(messages: &[ChatMessage]) -> Option<Vec<ChatMessage>> {
    fn is_picture(b: &ContentBlock) -> bool {
        matches!(b, ContentBlock::ImageUrl { .. } | ContentBlock::ImageData { .. })
    }
    let count = |m: &ChatMessage| match m {
        ChatMessage::User { parts: Some(p), .. } | ChatMessage::Tool { parts: Some(p), .. } => p.iter().filter(|b| is_picture(b)).count(),
        _ => 0,
    };
    let over = messages.iter().map(count).sum::<usize>().checked_sub(MAX_PICTURES).filter(|n| *n > 0)?;
    let mut out = messages.to_vec();
    let pictures = out.iter_mut().filter_map(|m| match m {
        ChatMessage::User { parts, .. } | ChatMessage::Tool { parts, .. } => parts.as_mut(),
        _ => None,
    });
    for b in pictures.flatten().filter(|b| is_picture(b)).take(over.next_multiple_of(PICTURE_BATCH)) {
        *b = ContentBlock::text("[Older image left out to fit the request. Open it again if you need it.]");
    }
    Some(out)
}

/// The `error.code` of the endpoint's refusal.
fn error_code(e: &ProviderError) -> Option<String> {
    let ProviderError::Http { body, .. } = e else { return None };
    Some(serde_json::from_str::<serde_json::Value>(body).ok()?.pointer("/error/code")?.as_str()?.to_string())
}

/// A 400 about a clip in the messages: it says nothing about how the body
/// was sent.
fn about_a_clip(e: &ProviderError) -> bool {
    matches!(error_code(e).as_deref(), Some("file_refused" | "clip_unreadable" | "too_many_clips"))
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
    Ok(Arc::new(HostedModelProvider { model: model.to_string(), provider_name: PROVIDER_ID.to_string(), base_url, kw, client: client() }))
}

/// This endpoint's own client: it holds an unused connection open longer than
/// the shared one's 90 s, so a call after a long tool run or a pause to read
/// does not wait for a new one.
fn client() -> reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| crate::http::client_builder().pool_idle_timeout(Duration::from_secs(290)).build().expect("reqwest client")).clone()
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

    /// Sends the call and returns the answer's head, with what reads it: with
    /// a token ([`with_token`]), after refusing an image link and uploading
    /// its clips.
    async fn call(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, stream: bool, merged: &Kwargs) -> ProviderResult<(CompletionsHandler, reqwest::Response)> {
        if has_image_link(messages) {
            return Err(ProviderError::Invalid(IMAGE_LINK.into()));
        }
        let fewer = newest_pictures(messages);
        let messages = fewer.as_deref().unwrap_or(messages);
        let handler = CompletionsHandler::new(&self.model, &self.base_url, vec![], CompletionsDialect::Legacy);
        let headers = call_headers(merged);
        // The session's own id first: its subagents share its cache key.
        let session = ["session_id", "prompt_cache_key"].iter().find_map(|k| kw_str(merged, k).filter(|s| !s.is_empty()));
        let mut resends = 0;
        loop {
            let placed = self.place_clips(messages).await;
            let body = Body::new(handler.build_request(placed.as_ref().map_or(messages, |p| &p.messages), tools, stream, merged));
            match with_token(|token| self.attempt(token.clone(), &headers, &body, session, stream)).await {
                Ok(response) => return Ok((handler, response)),
                Err(e) if placed.as_ref().is_some_and(|p| files::learn(&e, p, resends)) => resends += 1,
                Err(e) if unsupported_content(&e) && placed.is_none_or(|p| p.clips.is_empty()) => return Err(ProviderError::Invalid(IMAGE_LINK.into())),
                Err(e) => return Err(e),
            }
        }
    }

    /// Sends the body with `token`: only its new part when the endpoint keeps
    /// the rest, and whole when it turns out not to.
    async fn attempt(&self, token: ModelToken, headers: &[(String, String)], body: &Body, session: Option<&str>, stream: bool) -> ProviderResult<reqwest::Response> {
        let thread = session.zip(account_scope()).filter(|_| hosted::continues(&self.model)).and_then(|(session, account)| Thread::new(account, session, body));
        let Some(thread) = thread else { return self.post(&token, headers, &[], body.whole(), stream).await };
        if let Some((base, rest)) = thread.continued(body) {
            match self.post(&token, headers, &[("x-openagentd-base", base), thread.keep()], rest, stream).await {
                Err(e) if matches!(e.status(), Some(400 | 409)) && !about_a_clip(&e) => {
                    tracing::debug!("hosted_model_sent_whole status={}", e.status().unwrap_or(0));
                    thread.forget();
                    if e.status() == Some(400) {
                        hosted::stop_continuing();
                        return self.post(&token, headers, &[], body.whole(), stream).await;
                    }
                }
                done => return done.inspect(|_| thread.remember()),
            }
        }
        self.post(&token, headers, &[thread.keep()], body.whole(), stream).await.inspect(|_| thread.remember())
    }

    /// One request; the token is its only credential.
    async fn post(&self, token: &ModelToken, headers: &[(String, String)], more: &[(&str, String)], bytes: &[u8], stream: bool) -> ProviderResult<reqwest::Response> {
        let mut req = self.client.post(format!("{}/chat/completions", self.base_url)).bearer_auth(token.expose()).header("Content-Type", "application/json");
        for (k, v) in headers.iter().map(|(k, v)| (k.as_str(), v)).chain(more.iter().map(|(k, v)| (*k, v))) {
            req = req.header(k, v);
        }
        let req = req.body(bytes.to_vec());
        if stream {
            sse::send_stream(req, Some(DEFAULT_REQUEST_TIMEOUT), "openai_stream").await
        } else {
            sse::send_checked(req.timeout(DEFAULT_REQUEST_TIMEOUT), "openai_chat").await
        }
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
        let (handler, response) = self.call(messages, tools, false, &merged).await?;
        let data = response.json().await.map_err(ProviderError::from_reqwest)?;
        Ok(handler.parse_response(&data, Some(&self.model)))
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        let merged = self.request_kwargs(kwargs);
        let (handler, response) = self.call(messages, tools, true, &merged).await?;
        Ok(handler.read_stream(response))
    }
}
