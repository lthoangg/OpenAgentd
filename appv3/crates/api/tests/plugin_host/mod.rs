//! The plugin tests' server: one home with a plugin folder, its app, and
//! running a plugin's tool. Settings, the kernel and the plugin registry are
//! process-global, so the plugin tests boot one and run one at a time
//! (`serial`).

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use appv3_tools::{ToolContext, ToolOutput};
use axum::http::{HeaderMap, StatusCode};
use axum::Router;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};

pub struct Env {
    pub root: tempfile::TempDir,
    pub plugins: PathBuf,
    pub app: Router,
}

/// A home ([`local_app::isolated_home`], with file watching and each of
/// `unset` unset too) whose plugin folder is `plugins/`; `seed` runs once its
/// database is migrated, before the app is built.
pub async fn boot(unset: &[&str], seed: impl FnOnce()) -> Env {
    let root = tempfile::tempdir().unwrap();
    let r = root.path();
    local_app::isolated_home(r, unset);
    std::env::remove_var("OPENAGENTD_FS_WATCH");
    std::env::set_var("OPENAGENTD_PLUGINS_DIRS", r.join("plugins"));
    std::fs::create_dir_all(r.join("plugins")).unwrap();
    let pool = local_app::migrated_pool().await;
    seed();
    let app = create_app(AppState { pool }, Policy::from_env());
    Env { plugins: r.join("plugins"), root, app }
}

pub fn serial() -> &'static tokio::sync::Mutex<()> {
    static M: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    M.get_or_init(Default::default)
}

impl Env {
    pub async fn raw(&self, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, HeaderMap, String) {
        local_app::send(&self.app, method, uri, body, &[]).await
    }

    pub async fn call(&self, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        local_app::call(&self.app, method, uri, body).await
    }

    /// Empties the plugin folder and reloads, so no plugin runs.
    pub async fn fresh(&self) {
        for e in std::fs::read_dir(&self.plugins).unwrap().flatten() {
            std::fs::remove_dir_all(e.path()).unwrap();
        }
        appv3_api::plugins::reload().await;
    }

    pub fn bundle(&self, list: &Value, name: &str) -> Value {
        list["bundles"].as_array().unwrap().iter().find(|b| b["name"] == name).cloned().unwrap_or_else(|| panic!("no bundle {name} in {list}"))
    }
}

pub fn write(path: &Path, text: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, text).unwrap();
}

/// A plugin folder `plugins/<name>` whose code is `code` and whose code may read the exported variables
/// `env`; it runs after [`appv3_api::plugins::reload`].
pub fn plugin_folder(plugins: &Path, name: &str, env: &[&str], code: &str) {
    let permissions = serde_json::json!({"dev.openagentd": {"permissions": {"env": env}}});
    write(
        &plugins.join(name).join("plugin.json"),
        &format!(r#"{{"$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json", "name": "{name}", "version": "0.1.0", "extensions": {permissions}}}"#),
    );
    write(&plugins.join(name).join("dev.openagentd/plugin.ts"), code);
}

fn ctx() -> ToolContext {
    ToolContext {
        session_id: None,
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        paths: Arc::new(appv3_tools::WorkspacePaths::new(&std::env::temp_dir(), None)),
        workspace: None,
        output: None,
        metadata: Default::default(),
        messages: None,
    }
}

/// Runs plugin tool `name` (`<plugin>/<tool>`) as the `mcp` tool's `call` does
/// once its checks pass; a failure comes back as `Error: …`.
pub async fn run_tool(name: &str, args: Value) -> String {
    let tools = appv3_agent::plugins::extra_tools();
    let t = tools.iter().find(|t| format!("{}/{}", t.plugin, t.name) == name).unwrap_or_else(|| panic!("no plugin tool {name}"));
    match t.runner.run(&ctx(), args).await {
        Ok(ToolOutput::Text(s)) => s,
        Ok(other) => panic!("{other:?}"),
        Err(e) => format!("Error: {e}"),
    }
}
