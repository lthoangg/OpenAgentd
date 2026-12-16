//! JavaScript / TypeScript plugins, run in embedded QuickJS (`rquickjs`).
//!
//! A plugin bundle's code is loaded with [`JsPlugin::load_with`] and a
//! [`Sandbox`]: its default export, `export default { tools, hooks, provider }`,
//! adds tools ([`JsPlugin::tools`], [`JsPlugin::run_tool`]), tool hooks and a
//! provider, and the host natives check every access against the bundle's
//! permissions. See [`JsPlugin`] for how consumers reach each part.
#![forbid(unsafe_code)]

mod host;
mod runtime;
pub mod script;
pub mod transpile;

pub use appv3_plugin_host::{
    is_plain_provider_id, parse_iso_ts, parse_qs, register_native, set_credentials_gate, set_settings_source, url_query, which, CallResult, Callback, CallbackFn, CommandCtx,
    CredentialsGate, Limits, LoadOptions, LoadedPlugin, Mode, NativeFn, PluginError, PluginRuntime, RuntimeKind, Sandbox, SettingsSource, Target, ToolCtx, ToolSpec,
    BLOCKING_CALL_TIMEOUT, BUSY_LIMIT, LOAD_TIMEOUT,
};
pub use runtime::JsPlugin;

/// Backwards-compatible alias for [`PluginError`].
pub type JsError = PluginError;

use std::path::Path;
use std::sync::Arc;

/// The `openagentd` module's type declarations (for plugin authors' editors).
pub const TYPES: &str = include_str!("../openagentd.d.ts");

/// QuickJS implementation of [`PluginRuntime`] for `.ts` and `.js` plugin files.
pub struct JsRuntime;

impl PluginRuntime for JsRuntime {
    fn kind(&self) -> RuntimeKind {
        RuntimeKind::Js
    }
    fn supports(&self, path: &Path) -> bool {
        matches!(path.extension().and_then(|e| e.to_str()), Some("ts" | "js"))
    }
    fn load(&self, path: &Path, opts: LoadOptions) -> Result<Arc<dyn LoadedPlugin>, String> {
        Ok(JsPlugin::load_with(path, opts)?)
    }
}

/// Register the QuickJS runtime with `appv3-plugin-host`.
pub fn register() {
    appv3_plugin_host::register_runtime(Arc::new(JsRuntime));
}
