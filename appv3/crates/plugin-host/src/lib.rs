//! Runtime-agnostic plugin host: sandbox policy, host natives, shared call
//! types, and the [`LoadedPlugin`] / [`PluginRuntime`] seam that decouples
//! consumers (`providers`, `agent`, `api`, `cli`) from specific scripting
//! engines (`appv3-jsplugin`, `appv3-luauplugin`).
#![forbid(unsafe_code)]

pub mod calls;
pub mod host;
pub mod re;
pub mod sandbox;
pub mod types;

pub use calls::{register_call_workspace, set_credentials_source, CallGuard, CallWorkspace, CredentialsSource};
pub use host::{async_call, envelope, parse_iso_ts, parse_qs, register_native, sync_call, url_query, which, Callback, CallbackFn, HostState, NativeError, NativeFn};
pub use sandbox::{
    blocked_redirect, dispatch_ui, is_plain_provider_id, plain_component, set_credentials_gate, set_settings_source, set_ui_sink, settings_of, Access, CredentialsGate, Denied,
    ImportJail, Limits, LoadOptions, Policy, Sandbox, SettingsSource, UiAction, UiSink, SANDBOX_KEY,
};
pub use types::{CallResult, CommandCtx, Mode, PluginError, RuntimeKind, Target, ToolCtx, ToolSpec, BLOCKING_CALL_TIMEOUT, BUSY_LIMIT, LOAD_TIMEOUT};

use async_trait::async_trait;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, RwLock};

/// A loaded plugin instance, regardless of whether it runs in QuickJS or Luau.
#[async_trait]
pub trait LoadedPlugin: Send + Sync + std::fmt::Debug {
    fn runtime_kind(&self) -> RuntimeKind;
    fn path(&self) -> &Path;
    fn file_name(&self) -> &str;
    fn stem(&self) -> &str;
    fn describe(&self) -> &Value;
    fn tools(&self) -> &[ToolSpec];
    fn commands(&self) -> &[String];
    fn warnings(&self) -> &[String];

    #[allow(clippy::result_large_err)]
    async fn run_tool(&self, name: &str, args: Value, ctx: ToolCtx) -> Result<Value, PluginError>;

    #[allow(clippy::result_large_err)]
    async fn run_command(&self, name: &str, ctx: CommandCtx) -> Result<Value, PluginError>;

    #[allow(clippy::result_large_err)]
    async fn call(&self, target: &Target, method: &str, args: &[Value], mode: Mode) -> Result<CallResult, PluginError>;

    #[allow(clippy::result_large_err)]
    fn call_blocking(&self, target: &Target, method: &str, args: &[Value], mode: Mode) -> Result<CallResult, PluginError>;

    fn release(&self, handle: u64);

    /// Cleanly shut down plugin code (calling any `dispose` / `onUnload` hook).
    async fn dispose(&self) {}
}

/// A scripting engine that can load plugin files for its extensions (e.g.
/// `ts`/`js` for QuickJS, `luau` for Luau).
pub trait PluginRuntime: Send + Sync {
    fn kind(&self) -> RuntimeKind;
    fn supports(&self, path: &Path) -> bool;
    fn load(&self, path: &Path, opts: LoadOptions) -> Result<Arc<dyn LoadedPlugin>, String>;
}

fn runtimes() -> &'static RwLock<Vec<Arc<dyn PluginRuntime>>> {
    static R: OnceLock<RwLock<Vec<Arc<dyn PluginRuntime>>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

/// Register a language runtime (idempotent by [`RuntimeKind`]).
pub fn register_runtime(rt: Arc<dyn PluginRuntime>) {
    let mut list = runtimes().write().unwrap_or_else(|p| p.into_inner());
    if let Some(slot) = list.iter_mut().find(|r| r.kind() == rt.kind()) {
        *slot = rt;
    } else {
        list.push(rt);
    }
}

/// Load a plugin file through the registered runtime that supports its extension.
pub fn load_plugin(path: &Path, opts: LoadOptions) -> Result<Arc<dyn LoadedPlugin>, String> {
    let rt = {
        let list = runtimes().read().unwrap_or_else(|p| p.into_inner());
        list.iter().find(|r| r.supports(path)).cloned()
    };
    let Some(rt) = rt else {
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
        return Err(format!("no plugin runtime registered for '.{ext}' ({})", path.display()));
    };
    rt.load(path, opts)
}

fn problem_list() -> &'static Mutex<Vec<(PathBuf, String)>> {
    static P: OnceLock<Mutex<Vec<(PathBuf, String)>>> = OnceLock::new();
    P.get_or_init(Default::default)
}

/// Record why a single-file plugin failed to load or was rejected by a consumer,
/// so the plugin status API can show it.
pub fn report_problem(path: &Path, message: impl Into<String>) {
    let message = message.into();
    let mut list = problem_list().lock().unwrap();
    if !list.iter().any(|(p, m)| p == path && *m == message) {
        list.push((path.to_path_buf(), message));
    }
}

/// Problems recorded for single-file plugins (in report order).
pub fn problems() -> Vec<(PathBuf, String)> {
    problem_list().lock().unwrap().clone()
}
