//! Automatic plugin updates (the `plugin_updates` module).
//!
//! Ten minutes after the server starts and then once a day, it runs
//! `agentd plugin update --auto` (this binary, argument list only). That
//! installs a marketplace plugin's newer pin when it asks for nothing new
//! and records one that asks for more as pending, for the user's OK in
//! Settings → Plugins (`POST /api/plugins/bundles/{name}/update`, which runs
//! `agentd plugin update <name> --yes`). Plugins from a folder, a link or a
//! git URL the user gave are never touched (`appv3_core::plugin_installs`).
//!
//! After each run the server reloads its plugins, and an updated plugin
//! that now fails to load is put back to its previous version.
//!
//! Off with `plugin_auto_update: false` in `settings.yaml` (Settings →
//! Plugins, `GET|PUT /api/plugins/updates`), or with the marketplace off.

use appv3_core::plugin_installs::{self, Installs};
use appv3_core::runtime_settings as rs;
use serde_json::{json, Value};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::task::JoinHandle;

const FIRST_CHECK: Duration = Duration::from_secs(600);
const CHECK_EVERY: Duration = Duration::from_secs(24 * 3600);
/// Longest one run may take (fetching every plugin that moved).
const RUN_TIMEOUT: Duration = Duration::from_secs(600);

/// Whether the user's setting allows automatic updates.
pub fn enabled() -> bool {
    rs::load_runtime_settings().map(|c| c.plugin_auto_update != Some(false)).unwrap_or(true)
}

pub fn set_enabled(on: bool) -> anyhow::Result<()> {
    rs::update_runtime_settings(|cfg| {
        cfg.plugin_auto_update = if on { None } else { Some(false) };
        Ok::<_, anyhow::Error>(())
    })
}

fn records() -> Installs {
    plugin_installs::load(&appv3_core::settings().config_dir).unwrap_or_else(|e| {
        tracing::warn!("plugin_installs_unreadable error={:#}", e);
        Installs::default()
    })
}

/// What `GET /api/plugins/updates` answers.
pub fn status_json() -> Value {
    json!({"auto": enabled(), "marketplace": crate::marketplace::base().is_some(), "plugins": records().plugins})
}

/// Runs `agentd <args>`; `Ok` with its output when it exits 0.
async fn run_cli(args: &[&str]) -> Result<String, String> {
    let mut cmd = tokio::process::Command::new(appv3_core::release::current_exe());
    cmd.args(args).env(appv3_core::settings::MODE_ENV, &appv3_core::settings().app_env).env("NO_COLOR", "1").stdin(std::process::Stdio::null()).kill_on_drop(true);
    appv3_core::proctree::hide_window(&mut cmd);
    let out = match tokio::time::timeout(RUN_TIMEOUT, cmd.output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => return Err(format!("Couldn't run the update: {e}")),
        Err(_) => return Err("The update took too long and was stopped.".to_string()),
    };
    let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)).trim().to_string();
    if out.status.success() {
        Ok(text)
    } else {
        Err(text)
    }
}

/// Reloads the plugins and puts back any plugin that moved since `before`
/// and now fails to load.
async fn settle(before: &Installs) {
    crate::plugins::reload().await;
    let config_dir = appv3_core::settings().config_dir.clone();
    let mut rolled = false;
    for (name, rec) in &records().plugins {
        if before.plugins.get(name).is_some_and(|b| b.rev == rec.rev) {
            continue;
        }
        let failed = crate::plugins::bundles_json().iter().any(|b| b["name"] == name.as_str() && b["state"] == "failed");
        let Some(folder) = crate::plugins::found().into_iter().find(|f| &f.name == name).map(|f| f.path) else { continue };
        if failed {
            match plugin_installs::roll_back(&config_dir, name, &folder) {
                Ok(()) => tracing::warn!("plugin_update_rolled_back plugin={} rev={}", name, rec.rev),
                Err(e) => tracing::warn!("plugin_update_roll_back_failed plugin={} error={:#}", name, e),
            }
            rolled = true;
        }
    }
    if rolled {
        crate::plugins::reload().await;
    }
    appv3_agent::broadcaster::publish(crate::config_watch::EVENT, json!({"resources": ["plugins"]}));
}

/// One unattended check.
pub async fn check() {
    let before = records();
    if !enabled() || crate::marketplace::base().is_none() || !before.plugins.values().any(|r| r.marketplace) {
        return;
    }
    match run_cli(&["plugin", "update", "--auto"]).await {
        Ok(_) => tracing::info!("plugin_update_check_done"),
        Err(out) => tracing::warn!("plugin_update_check_failed output={}", out),
    }
    settle(&before).await;
}

/// Installs `name`'s newest pin now, the user having seen what it asks for.
pub async fn update_now(name: &str) -> Result<String, String> {
    let before = records();
    let out = run_cli(&["plugin", "update", name, "--yes"]).await;
    settle(&before).await;
    out
}

fn task() -> &'static Mutex<Option<JoinHandle<()>>> {
    static T: OnceLock<Mutex<Option<JoinHandle<()>>>> = OnceLock::new();
    T.get_or_init(Default::default)
}

pub fn start() {
    let mut g = task().lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().is_some_and(|t| !t.is_finished()) {
        return;
    }
    *g = Some(tokio::spawn(async {
        tokio::time::sleep(FIRST_CHECK).await;
        loop {
            check().await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    }));
}

pub fn stop() {
    if let Some(t) = task().lock().unwrap_or_else(|e| e.into_inner()).take() {
        t.abort();
    }
}
