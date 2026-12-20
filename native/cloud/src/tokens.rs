//! Relay and model tokens: fetched with a signed request, kept in memory
//! only, and reused until a minute before they expire.

use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime};

use reqwest::Method;
use serde::Deserialize;
use serde_json::json;

use crate::api::{ApiError, ApiResult, Cloud, Secret};

/// A relay token and when to stop using it.
#[derive(Debug, Clone)]
pub struct RelayToken {
    pub token: Secret,
    pub expires_in: u64,
    pub roster_version: u64,
}

/// A relay token is reused until this long before it expires.
pub const RELAY_TOKEN_MARGIN: Duration = Duration::from_secs(60);

/// A model token (`POST /v1/model/token`): the hosted model's credential.
/// Opaque to this client; it goes only to the hosted model's endpoint.
#[derive(Debug, Clone)]
pub struct ModelToken {
    pub token: Secret,
    pub expires_in: u64,
}

/// A model token is reused until this long before it expires.
pub const MODEL_TOKEN_MARGIN: Duration = Duration::from_secs(60);

/// The cloud's answer when it issues no model tokens at all.
pub const HOSTED_MODEL_OFF: &str = "hosted_model_off";

/// The cloud's answer for an account that was not given the hosted model.
pub const MODEL_ACCESS_REQUIRED: &str = "model_access_required";

/// Longest model token taken (the endpoint refuses longer ones).
const MODEL_TOKEN_MAX: usize = 1024;

/// A token in use, and when it stops being reused: by the wall clock and
/// by the monotonic one (which stands still while a phone sleeps),
/// whichever says so first.
struct CachedToken<T> {
    token: T,
    until_wall: SystemTime,
    until: Instant,
}

impl<T> CachedToken<T> {
    fn fresh(&self) -> bool {
        Instant::now() < self.until && SystemTime::now() < self.until_wall
    }
}

/// The token every user of one client shares (memory only).
pub(crate) struct TokenCache<T> {
    token: Mutex<Option<CachedToken<T>>>,
    /// One fetch at a time: users that ask together share it.
    fetching: tokio::sync::Mutex<()>,
}

impl<T> Default for TokenCache<T> {
    fn default() -> Self {
        TokenCache { token: Mutex::new(None), fetching: tokio::sync::Mutex::new(()) }
    }
}

impl<T: Clone> TokenCache<T> {
    fn get(&self) -> Option<T> {
        let held = self.token.lock().expect("token lock");
        held.as_ref().filter(|c| c.fresh()).map(|c| c.token.clone())
    }

    /// The token in use until `margin` before it expires, else one from
    /// `fetch`, kept for its life (`expires_in` seconds) less `margin`.
    async fn get_or_fetch<F: std::future::Future<Output = ApiResult<T>>>(&self, margin: Duration, expires_in: fn(&T) -> u64, fetch: F) -> ApiResult<T> {
        if let Some(t) = self.get() {
            return Ok(t);
        }
        let _one = self.fetching.lock().await;
        if let Some(t) = self.get() {
            return Ok(t);
        }
        let token = fetch.await?;
        let life = Duration::from_secs(expires_in(&token)).saturating_sub(margin);
        let cached = (!life.is_zero()).then(|| CachedToken { token: token.clone(), until_wall: SystemTime::now() + life, until: Instant::now() + life });
        *self.token.lock().expect("token lock") = cached;
        Ok(token)
    }

    fn clear(&self) {
        self.token.lock().expect("token lock").take();
    }

    /// Drops the token in use if `is_used` says it is the one refused.
    fn clear_if(&self, is_used: impl Fn(&T) -> bool) {
        let mut held = self.token.lock().expect("token lock");
        if held.as_ref().is_some_and(|c| is_used(&c.token)) {
            held.take();
        }
    }
}

impl Cloud {
    // ---- 5. Relay tokens ------------------------------------------------

    /// The relay token for this client's sockets: the one in use until
    /// [`RELAY_TOKEN_MARGIN`] before it expires, else a new one. Sockets
    /// that open together share one fetch. A token is valid for 15 minutes
    /// and may be used for many sockets; fetching one per socket spent the
    /// device's token allowance on retries.
    pub async fn relay_token(&self) -> ApiResult<RelayToken> {
        self.relay_tokens.get_or_fetch(RELAY_TOKEN_MARGIN, |t| t.expires_in, self.fetch_relay_token()).await
    }

    /// Drops the relay token in use, so the next socket fetches a new one:
    /// after a roster change, and on sign-out.
    pub fn forget_relay_token(&self) {
        self.relay_tokens.clear();
    }

    /// Drops `used` if it is still the token in use (the relay refused it).
    pub fn forget_relay_token_if(&self, used: &Secret) {
        self.relay_tokens.clear_if(|t| &t.token == used);
    }

    /// A new relay token from the cloud, bypassing the one in use.
    pub async fn fetch_relay_token(&self) -> ApiResult<RelayToken> {
        #[derive(Deserialize)]
        struct Raw {
            token: String,
            expires_in: u64,
            roster_version: u64,
        }
        let body = match &self.app_version {
            Some(v) => json!({ "app_version": v }),
            None => json!({}),
        };
        let raw: Raw = self.signed(Method::POST, "/v1/relay/token", Some(body)).await?;
        Ok(RelayToken { token: Secret::new(raw.token), expires_in: raw.expires_in, roster_version: raw.roster_version })
    }

    // ---- Model tokens ---------------------------------------------------

    /// The model token for the hosted model: the one in use until
    /// [`MODEL_TOKEN_MARGIN`] before it expires, else a new one, so a
    /// request never starts with a token about to lapse. Requests that ask
    /// together share one fetch. `403 hosted_model_off` and the account
    /// errors come back as they are: states, not reasons to ask again.
    pub async fn model_token(&self) -> ApiResult<ModelToken> {
        self.model_tokens.get_or_fetch(MODEL_TOKEN_MARGIN, |t| t.expires_in, self.fetch_model_token()).await
    }

    /// Drops `used` if it is still the model token in use (the endpoint
    /// refused it), so the next request fetches a new one.
    pub fn forget_model_token_if(&self, used: &Secret) {
        self.model_tokens.clear_if(|t| &t.token == used);
    }

    /// Drops the model token in use: on sign-out.
    pub fn forget_model_token(&self) {
        self.model_tokens.clear();
    }

    async fn fetch_model_token(&self) -> ApiResult<ModelToken> {
        #[derive(Deserialize)]
        struct Raw {
            token: String,
            expires_in: u64,
        }
        let raw: Raw = self.signed(Method::POST, "/v1/model/token", Some(json!({}))).await?;
        // It goes into an `Authorization` header: printable ASCII only.
        if raw.token.is_empty() || raw.token.len() > MODEL_TOKEN_MAX || !raw.token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(ApiError::bad_response());
        }
        Ok(ModelToken { token: Secret::new(raw.token), expires_in: raw.expires_in })
    }
}
