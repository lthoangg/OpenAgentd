//! What a plugin tool reaches on behalf of the call that is running it: the
//! calling session's workspace (`ctx.files`) and the user's saved provider
//! credentials (`credentials.get`).
//!
//! Both are set by higher layers. The agent registers a [`CallWorkspace`] for
//! the length of one tool call, keyed by the call id the tool sees in its
//! `ctx`, so a plugin can only name the workspace of a call made to it. The
//! server sets a [`CredentialsSource`] that knows how each provider stores its
//! key or sign-in (and renews a sign-in that expired).

use serde_json::Value;
use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::{Arc, Mutex, OnceLock, RwLock};

/// The workspace of one tool call, with the same path rules as the built-in tools.
pub trait CallWorkspace: Send + Sync {
    /// The absolute path `raw` (relative to the workspace, or absolute inside
    /// it) names, when the session may read it (`write` false) or write it.
    fn resolve(&self, raw: &str, write: bool) -> Result<PathBuf, String>;
    /// How the built-in tools show `resolved` to the model (relative to the workspace).
    fn display(&self, resolved: &Path) -> String;
}

struct Entry {
    plugin: String,
    workspace: Arc<dyn CallWorkspace>,
}

fn calls() -> &'static Mutex<HashMap<String, Entry>> {
    static C: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// Keeps a call's workspace registered; dropping it ends the registration.
#[must_use = "the workspace is unregistered when the guard is dropped"]
pub struct CallGuard(String);

impl Drop for CallGuard {
    fn drop(&mut self) {
        calls().lock().unwrap_or_else(|p| p.into_inner()).remove(&self.0);
    }
}

/// Registers `workspace` for the tool call `call_id` of plugin `plugin`, until the guard drops.
pub fn register_call_workspace(call_id: &str, plugin: &str, workspace: Arc<dyn CallWorkspace>) -> CallGuard {
    calls().lock().unwrap_or_else(|p| p.into_inner()).insert(call_id.to_string(), Entry { plugin: plugin.to_string(), workspace });
    CallGuard(call_id.to_string())
}

/// The workspace of call `call_id`, when that call is running a tool of `plugin`.
pub(crate) fn call_workspace(call_id: &str, plugin: &str) -> Option<Arc<dyn CallWorkspace>> {
    let map = calls().lock().unwrap_or_else(|p| p.into_inner());
    map.get(call_id).filter(|e| e.plugin == plugin).map(|e| e.workspace.clone())
}

/// Resolves a provider's saved credential: `{ "apiKey" }` for a key, or
/// `{ "accessToken", "accountId" }` for a sign-in; an error says what the
/// user should set up.
pub type CredentialsSource = Arc<dyn Fn(String) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send>> + Send + Sync>;

fn credentials_source() -> &'static RwLock<Option<CredentialsSource>> {
    static S: OnceLock<RwLock<Option<CredentialsSource>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

/// Sets (or replaces) where `credentials.get(provider)` gets its answer.
pub fn set_credentials_source(source: CredentialsSource) {
    *credentials_source().write().unwrap_or_else(|p| p.into_inner()) = Some(source);
}

pub(crate) fn credentials_source_get() -> Option<CredentialsSource> {
    credentials_source().read().unwrap_or_else(|p| p.into_inner()).as_ref().cloned()
}
