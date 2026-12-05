//! Luau plugins, run in embedded Luau (`mlua`) with Luau's built-in sandbox.
//!
//! A plugin bundle's `dev.openagentd/plugin.luau` runs on its own worker
//! thread with a dedicated single-threaded tokio runtime, an uncatchable
//! interrupt watchdog (`BUSY_LIMIT`), a per-VM memory cap, jailed relative
//! `require("./...")`, and the same `openagentd` host API as QuickJS plugins.
#![forbid(unsafe_code)]

mod host;
mod runtime;

pub use runtime::LuauPlugin;

use appv3_plugin_host::{LoadOptions, LoadedPlugin, PluginRuntime, RuntimeKind};
use std::path::Path;
use std::sync::Arc;

/// Luau type declarations for the `@openagentd` module (for plugin authors).
pub const TYPES: &str = include_str!("../openagentd.d.luau");

/// Luau implementation of [`PluginRuntime`] for `.luau` plugin files.
pub struct LuauRuntime;

impl PluginRuntime for LuauRuntime {
    fn kind(&self) -> RuntimeKind {
        RuntimeKind::Luau
    }
    fn supports(&self, path: &Path) -> bool {
        matches!(path.extension().and_then(|e| e.to_str()), Some("luau"))
    }
    fn load(&self, path: &Path, opts: LoadOptions) -> Result<Arc<dyn LoadedPlugin>, String> {
        Ok(LuauPlugin::load_with(path, opts)?)
    }
}

/// Register the Luau runtime with `appv3-plugin-host`.
pub fn register() {
    appv3_plugin_host::register_runtime(Arc::new(LuauRuntime));
}
