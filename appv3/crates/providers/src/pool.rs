//! A provider backed by every enabled credential of one provider id. Each
//! conversation ([`LlmProvider::bind_session`]) stays on the credential
//! `appv3_core::credentials::claim` gave it, and new ones take turns;
//! `rotate_credential` moves the conversation on after a quota, rate-limit,
//! or auth failure. Without a conversation (a connection test, a web search)
//! requests go to the credential next in turn and take no turn.
//!
//! A session may lock one credential ([`PIN_KWARG`]): its requests start on
//! that credential whenever it is ready, and take no turn. A cooling or
//! rejected lock falls through to the rotation like any other session, and
//! the session goes back to it once it recovers. Only when every credential
//! is cooling does the caller wait.

use crate::creds::CredentialStore;
use crate::factory::build_member;
use crate::oauth::TokenSlot;
use crate::types::*;
use appv3_core::credentials::{self as store, Credential};
use futures::StreamExt;
use indexmap::IndexMap;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

/// Header added to a pooled request's HTTP error naming the credential
/// that served it (never a secret: the stored id).
pub const CREDENTIAL_HEADER: &str = "x-openagentd-credential";

/// Build kwarg naming the credential a session is pinned to
/// (`chat_sessions.credential_id`). The pool takes it out before any member
/// is built, so no provider ever sees it.
pub const PIN_KWARG: &str = "__openagentd_credential_id";

/// Build kwarg naming the conversation the provider is built for, so its
/// first member is already the conversation's own. Taken out like
/// [`PIN_KWARG`]; a provider that outlives a turn is bound with
/// [`LlmProvider::bind_session`] instead.
pub const SESSION_KWARG: &str = "__openagentd_session";

/// How long a credential whose member failed to build (a revoked login, a
/// bad stored value) is skipped.
const BUILD_FAILURE_COOLDOWN: f64 = 600.0;

/// How long a credential whose web search hit a quota or was rejected is
/// skipped (chat turns read real retry hints; a search has none to read).
const WEB_SEARCH_COOLDOWN: f64 = 600.0;

/// The variable that, exported in the server's environment, pins the
/// provider to that value instead of the stored credentials.
pub fn env_pin_var(provider_id: &str) -> Option<&'static str> {
    if let Some(spec) = crate::factory::compat_spec(provider_id) {
        return Some(spec.env_var);
    }
    match provider_id {
        "vertexai" => Some("VERTEXAI_API_KEY"),
        "bedrock" => Some("AWS_BEARER_TOKEN_BEDROCK"),
        _ => crate::catalog::provider_key_var(provider_id),
    }
}

/// Whether an exported variable pins `provider_id` (stored credentials are
/// then not used).
pub fn env_pinned(provider_id: &str) -> bool {
    if !crate::catalog::builtin_providers().iter().any(|e| e["id"] == provider_id) {
        if let Some(p) = crate::plugin::find_provider_plugin(provider_id) {
            return p.info().credentials.iter().any(|f| f.secret && store::env_override(&f.name).is_some());
        }
    }
    if provider_id == "copilot" {
        return crate::copilot::env_github_token().is_some();
    }
    if provider_id == "bedrock" && store::env_override("AWS_BEDROCK_PROFILE").is_some() {
        return true;
    }
    env_pin_var(provider_id).is_some_and(|v| store::env_override(v).is_some())
}

/// Plugins opt in only after their instances and OAuth state are scoped.
pub fn is_poolable(provider_id: &str) -> bool {
    crate::catalog::builtin_providers().iter().any(|e| e["id"] == provider_id)
        || crate::plugin::find_provider_plugin(provider_id).is_some_and(|p| p.info().supports_multiple_credentials)
}

/// Pending sign-ins and revoked plugin accounts remain visible in Settings,
/// but cannot serve a request or become the account shown as next.
pub fn enabled_credentials<'a>(provider_id: &str, f: &'a store::CredentialsFile) -> Vec<&'a Credential> {
    let mut enabled = f.enabled(provider_id);
    if crate::plugin::find_provider_plugin(provider_id).is_some_and(|p| p.info().supports_multiple_credentials && p.info().kind == "oauth") {
        enabled.retain(|c| c.oauth.is_some());
    }
    enabled
}

/// Whether a session can be pinned to credential `id` of `provider_id`
/// now: it is stored and enabled, and the provider pools its credentials
/// (no exported variable overrides them).
pub fn pin_usable(provider_id: &str, id: &str) -> bool {
    is_poolable(provider_id) && !env_pinned(provider_id) && enabled_credentials(provider_id, &store::snapshot()).iter().any(|c| c.id == id)
}

/// The provider a stored credential belongs to.
pub fn credential_provider(id: &str) -> Option<String> {
    store::snapshot().providers.iter().find(|(_, cs)| cs.iter().any(|c| c.id == id)).map(|(p, _)| p.clone())
}

/// How a credential is named to the user.
pub fn label_of(c: &Credential) -> String {
    if c.label.is_empty() {
        c.id.clone()
    } else {
        c.label.clone()
    }
}

/// How stored credential `id` is named to the user, while it exists.
pub fn credential_label_by_id(id: &str) -> Option<String> {
    store::snapshot().providers.values().flat_map(|cs| cs.iter()).find(|c| c.id == id).map(label_of)
}

pub fn active_credential(provider_id: &str) -> Option<Credential> {
    let f = store::snapshot();
    store::select(provider_id, &enabled_credentials(provider_id, &f)).cloned()
}

/// The factory entry for `"<name>:<model>"`.
pub fn build_pooled(name: &str, model: &str, mut kw: Kwargs) -> ProviderResult<Arc<dyn LlmProvider>> {
    // A pin that no longer fits (removed, turned off, another provider's)
    // is dropped; the session notices and clears it.
    let pinned = kw.remove(PIN_KWARG).and_then(|v| v.as_str().map(String::from)).filter(|id| pin_usable(name, id));
    let session = Mutex::new(kw.remove(SESSION_KWARG).and_then(|v| v.as_str().map(String::from)));
    let has_stored = !enabled_credentials(name, &store::snapshot()).is_empty();
    if !is_poolable(name) || env_pinned(name) || !has_stored {
        return build_member(name, model, kw, &CredentialStore::for_provider(name, Default::default()), None);
    }
    let pool = PooledProvider { provider_id: name.into(), model: model.into(), kw, members: Mutex::default(), first: OnceLock::new(), pinned, session, served: Mutex::default() };
    // Build the first member now, so a bad model or credential fails
    // the build as it did before pooling.
    pool.member_blocking()?;
    Ok(Arc::new(pool))
}

/// credential id → (the stored credential it was built from, built provider).
type Members = Mutex<HashMap<String, (Credential, Arc<dyn LlmProvider>)>>;

pub struct PooledProvider {
    provider_id: String,
    model: String,
    kw: Kwargs,
    members: Members,
    /// The first member built; answers the synchronous metadata calls,
    /// which are the same for every credential of a provider and model.
    first: OnceLock<Arc<dyn LlmProvider>>,
    /// The credential a locked session starts on while it is ready.
    pinned: Option<String>,
    /// The conversation the requests belong to: its root session's id.
    session: Mutex<Option<String>>,
    /// The credential the latest request went to.
    served: Mutex<Option<String>>,
}

/// An OAuth document whose access token is (about to be) expired.
fn oauth_expired(c: &Credential) -> bool {
    c.oauth
        .as_ref()
        .and_then(|d| d.get("expires_at"))
        .and_then(|e| e.as_f64().or_else(|| e.as_str().and_then(|s| s.trim().parse().ok())))
        .is_some_and(|at| store::now_s() >= at - 60.0)
}

impl PooledProvider {
    fn build(provider_id: &str, model: &str, kw: Kwargs, c: &Credential) -> ProviderResult<Arc<dyn LlmProvider>> {
        let creds = CredentialStore::for_credential_id(provider_id, &c.id, c.values.clone());
        build_member(provider_id, model, kw, &creds, Some(&TokenSlot::new(provider_id, &c.id)))
    }

    /// The member built for `c`, unless its stored values changed since (a
    /// new key, refreshed tokens) or its access token is about to expire.
    fn cached(&self, c: &Credential) -> Option<Arc<dyn LlmProvider>> {
        if oauth_expired(c) {
            return None;
        }
        self.members.lock().unwrap().get(&c.id).filter(|(built_from, _)| built_from.values == c.values && built_from.oauth == c.oauth).map(|(_, p)| p.clone())
    }

    /// Use a member for the next request: cache a fresh build and keep the
    /// conversation on its credential.
    fn adopt(&self, c: Credential, p: Arc<dyn LlmProvider>, built: bool) -> (String, Arc<dyn LlmProvider>) {
        if built {
            // Re-read: a refresh during the build rewrote the stored tokens.
            let fresh = store::snapshot().find(&self.provider_id, &c.id).cloned().unwrap_or_else(|| c.clone());
            self.members.lock().unwrap().insert(c.id.clone(), (fresh, p.clone()));
            let _ = self.first.set(p.clone());
        }
        // A lock takes no turn, and a cooling pick is only a wait.
        if self.pinned.as_ref() != Some(&c.id) && store::cooldown(&self.provider_id, &c.id).is_none() {
            if let Some(session) = self.session.lock().unwrap().as_deref() {
                store::assign(&self.provider_id, session, &c);
            }
        }
        *self.served.lock().unwrap() = Some(c.id.clone());
        (c.id, p)
    }

    /// Candidates in the order to try: the session's locked credential while
    /// it is ready, else the conversation's own (its turn in the rotation
    /// when it has none), then the other ready ones, backups last.
    fn candidates(&self) -> ProviderResult<Vec<Credential>> {
        let f = store::snapshot();
        let enabled = enabled_credentials(&self.provider_id, &f);
        let ready = |c: &Credential| store::cooldown(&self.provider_id, &c.id).is_none();
        let locked = self.pinned.as_ref().and_then(|pin| enabled.iter().find(|c| &c.id == pin && ready(c)).copied());
        let pick = || match self.session.lock().unwrap().as_deref() {
            Some(session) => store::claim(&self.provider_id, session, &enabled),
            None => store::select(&self.provider_id, &enabled),
        };
        let Some(first) = locked.or_else(pick).cloned() else {
            return Err(ProviderError::Unconfigured(format!("No enabled credential for '{}'. Add or enable one in Settings → Model providers.", self.provider_id)));
        };
        let mut rest: Vec<Credential> = enabled.iter().filter(|c| c.id != first.id && ready(c)).map(|c| (*c).clone()).collect();
        rest.sort_by_key(|c| c.backup);
        Ok(std::iter::once(first).chain(rest).collect())
    }

    /// What the member built for credential `id` sends.
    fn sent_key(&self, id: String) -> SentKey {
        let values = self.members.lock().unwrap().get(&id).filter(|(c, _)| c.oauth.is_none()).map(|(c, _)| c.values.clone()).unwrap_or_default();
        SentKey { provider_id: self.provider_id.clone(), id, values }
    }

    fn on_build_failure(&self, c: &Credential, e: &ProviderError) {
        tracing::warn!("provider_credential_unusable provider={} credential={} error={}", self.provider_id, c.id, e);
        if matches!(e, ProviderError::Auth(_) | ProviderError::Unconfigured(_)) || matches!(e.status(), Some(401 | 403)) {
            store::set_cooldown(&self.provider_id, &c.id, store::now_s() + BUILD_FAILURE_COOLDOWN, "auth");
        }
    }

    /// Synchronous pick (the factory's eager build).
    fn member_blocking(&self) -> ProviderResult<(String, Arc<dyn LlmProvider>)> {
        let mut last = None;
        for c in self.candidates()? {
            if let Some(p) = self.cached(&c) {
                return Ok(self.adopt(c, p, false));
            }
            match Self::build(&self.provider_id, &self.model, self.kw.clone(), &c) {
                Ok(p) => return Ok(self.adopt(c, p, true)),
                Err(e) => {
                    self.on_build_failure(&c, &e);
                    last = Some(e);
                }
            }
        }
        Err(last.expect("at least one candidate"))
    }

    /// The member for the next request; builds run off the async workers
    /// (an OAuth refresh blocks on the network).
    async fn member(&self) -> ProviderResult<(String, Arc<dyn LlmProvider>)> {
        let mut last = None;
        for c in self.candidates()? {
            if let Some(p) = self.cached(&c) {
                return Ok(self.adopt(c, p, false));
            }
            let (pid, model, kw, cc) = (self.provider_id.clone(), self.model.clone(), self.kw.clone(), c.clone());
            let built = tokio::task::spawn_blocking(move || Self::build(&pid, &model, kw, &cc)).await.map_err(|e| ProviderError::Other(e.to_string()))?;
            match built {
                Ok(p) => return Ok(self.adopt(c, p, true)),
                Err(e) => {
                    self.on_build_failure(&c, &e);
                    last = Some(e);
                }
            }
        }
        Err(last.expect("at least one candidate"))
    }
}

/// The stored key a request goes out with. What the provider answers says
/// whether it still takes it, which Settings and the model picker show.
#[derive(Clone)]
struct SentKey {
    provider_id: String,
    id: String,
    /// Empty for a sign-in: its token renews by itself.
    values: IndexMap<String, String>,
}

impl SentKey {
    fn accepted(&self) {
        store::set_rejected(&self.provider_id, &self.id, &self.values, false);
    }

    fn failed(&self, e: ProviderError) -> ProviderError {
        if !self.values.is_empty() && crate::rejection::key_rejected(&e) {
            store::set_rejected(&self.provider_id, &self.id, &self.values, true);
        }
        tag(e, &self.id)
    }
}

/// Name the credential that served a failed request on its HTTP error.
fn tag(e: ProviderError, credential_id: &str) -> ProviderError {
    match e {
        ProviderError::Http { status, body, mut headers, message } => {
            headers.retain(|(k, _)| !k.eq_ignore_ascii_case(CREDENTIAL_HEADER));
            headers.push((CREDENTIAL_HEADER.to_string(), credential_id.to_string()));
            ProviderError::Http { status, body, headers, message }
        }
        ProviderError::Auth(message) => {
            ProviderError::Http { status: 401, body: String::new(), headers: vec![(CREDENTIAL_HEADER.to_string(), credential_id.to_string())], message }
        }
        other => other,
    }
}

#[async_trait::async_trait]
impl LlmProvider for PooledProvider {
    fn model(&self) -> &str {
        self.first.get().map(|p| p.model()).unwrap_or(&self.model)
    }
    fn provider_name(&self) -> Option<&str> {
        self.first.get().and_then(|p| p.provider_name()).or(Some(&self.provider_id))
    }
    fn support_interrupt(&self) -> bool {
        self.first.get().map(|p| p.support_interrupt()).unwrap_or(true)
    }
    fn reports_response_id(&self) -> bool {
        self.first.get().is_some_and(|p| p.reports_response_id())
    }
    fn base_kwargs(&self) -> &Kwargs {
        self.first.get().map(|p| p.base_kwargs()).unwrap_or(&self.kw)
    }
    fn merged_kwargs(&self, call: &Kwargs) -> Kwargs {
        match self.first.get() {
            Some(p) => p.merged_kwargs(call),
            None => call.clone(),
        }
    }
    fn cost_model_id(&self) -> Option<String> {
        match self.first.get() {
            Some(p) => p.cost_model_id(),
            None => Some(format!("{}:{}", self.provider_id, self.model)),
        }
    }
    fn bind_session(&self, root: &str) {
        *self.session.lock().unwrap() = Some(root.to_string());
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        let (id, p) = self.member().await?;
        let key = self.sent_key(id);
        let reply = p.chat(messages, tools, kwargs).await.map_err(|e| key.failed(e))?;
        key.accepted();
        Ok(reply)
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        let (id, p) = self.member().await?;
        let key = self.sent_key(id);
        let s = p.stream(messages, tools, kwargs).await.map_err(|e| key.failed(e))?;
        let mut first = true;
        Ok(Box::pin(s.map(move |r| {
            if r.is_ok() && std::mem::take(&mut first) {
                key.accepted();
            }
            r.map_err(|e| key.failed(e))
        })))
    }
    /// A credential that is out of quota or rejected moves the search to the
    /// next ready credential, as a chat turn would.
    async fn web_search(&self, query: &str, max: usize) -> ProviderResult<crate::web_search::WebSearchAnswer> {
        let tries = enabled_credentials(&self.provider_id, &store::snapshot()).len().max(1);
        let mut last = None;
        for _ in 0..tries {
            let (id, p) = self.member().await?;
            let key = self.sent_key(id);
            match p.web_search(query, max).await.map_err(|e| key.failed(e)) {
                Ok(a) => {
                    key.accepted();
                    return Ok(a);
                }
                Err(e) => {
                    let reason = match e.status() {
                        Some(429 | 402) => "rate_limit",
                        Some(401 | 403) => "auth",
                        _ => return Err(e),
                    };
                    let moved = self.rotate_credential(&e, reason, WEB_SEARCH_COOLDOWN);
                    last = Some(e);
                    if moved.is_none() {
                        break;
                    }
                }
            }
        }
        Err(last.expect("at least one try"))
    }
    fn rotate_credential(&self, err: &ProviderError, reason: &str, cooldown_secs: f64) -> Option<String> {
        let failed = err.header(CREDENTIAL_HEADER)?.to_string();
        let until = store::now_s() + cooldown_secs.max(1.0);
        // Shared: every session skips the credential. A longer cooldown stays.
        store::set_cooldown(&self.provider_id, &failed, until, reason);
        // Where the next request will go.
        let next = self.candidates().ok()?.into_iter().next().filter(|c| store::cooldown(&self.provider_id, &c.id).is_none())?;
        tracing::warn!(
            "provider_credential_switched provider={} from={} to={} reason={} cooldown_s={:.0} locked={}",
            self.provider_id,
            failed,
            next.id,
            reason,
            cooldown_secs,
            self.pinned.is_some()
        );
        Some(label_of(&next))
    }
    fn credential_recovery_secs(&self) -> Option<f64> {
        let f = store::snapshot();
        let enabled = enabled_credentials(&self.provider_id, &f);
        if enabled.len() < 2 {
            return None;
        }
        store::earliest_recovery(&self.provider_id, &enabled, None)
    }
    fn served_credential(&self) -> Option<(String, String)> {
        let id = self.served.lock().unwrap().clone()?;
        let label = store::snapshot().find(&self.provider_id, &id).map(label_of).unwrap_or_else(|| id.clone());
        Some((id, label))
    }
    fn pinned_credential(&self) -> Option<String> {
        let pin = self.pinned.as_ref()?;
        Some(store::snapshot().find(&self.provider_id, pin).map(label_of).unwrap_or_else(|| pin.clone()))
    }
}

/// The label of a pooled error's credential (for messages).
pub fn credential_label(provider_id: &str, err: &ProviderError) -> Option<String> {
    let id = err.header(CREDENTIAL_HEADER)?;
    store::snapshot().find(provider_id, id).map(|c| if c.label.is_empty() { c.id.clone() } else { c.label.clone() })
}
