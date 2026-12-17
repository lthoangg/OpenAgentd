//! Plugin updates (automatic and approved), and installs and removals the
//! user starts in Settings → Plugins.
//!
//! Ten minutes after the server starts and then once a day, it runs
//! `agentd plugin update --auto` (this binary, argument list only). That
//! installs a marketplace plugin's newer pin when it asks for nothing new
//! and records one that asks for more as pending, for the user's OK in
//! Settings → Plugins (`POST /api/plugins/bundles/{name}/update` with the
//! pending commit, which runs `agentd plugin update <name> --rev <commit>
//! --yes`: only the version whose asks the user saw installs). Plugins from
//! a folder, a link or a git URL the user gave are never touched
//! (`appv3_core::plugin_installs`).
//!
//! After each run the server reloads its plugins, and an updated plugin
//! that still fails to load a moment later is put back to its previous
//! version. One run at a time in this server ([`RUNS`]); the CLI's lock file
//! keeps out a run from a terminal. A run is its own task, so a client that
//! hangs up never stops it between moving folders.
//!
//! Off with `plugin_auto_update: false` in `settings.yaml` (Settings →
//! Plugins, `GET|PUT /api/plugins/updates`), or with the marketplace off;
//! also off while `settings.yaml` cannot be read.
//!
//! Installs and removals run the same way, in the same queue:
//! [`install_now`] runs `agentd plugin add <id> --rev <commit> --yes` for a
//! marketplace entry still at the commit the user saw, and [`remove_now`]
//! runs `agentd plugin remove <name> --yes` for a plugin the server found
//! in a plugin folder. The request names a plugin, never a source or a path.

use appv3_core::plugin_installs::{self, Installs};
use appv3_core::runtime_settings as rs;
use serde_json::{json, Map, Value};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::io::AsyncReadExt;
use tokio::task::JoinHandle;

const FIRST_CHECK: Duration = Duration::from_secs(600);
const CHECK_EVERY: Duration = Duration::from_secs(24 * 3600);
/// Longest one run may take (fetching every plugin that moved).
const RUN_TIMEOUT: Duration = Duration::from_secs(600);
/// How long a plugin that failed after an update gets before it is put back.
const SETTLE_RETRY: Duration = Duration::from_secs(3);

/// One update run at a time in this server.
static RUNS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Whether the user's setting allows automatic updates; off when the
/// settings cannot be read, so a choice to turn them off is never lost.
pub fn enabled() -> bool {
    match rs::load_runtime_settings() {
        Ok(c) => c.plugin_auto_update != Some(false),
        Err(e) => {
            tracing::warn!("plugin_auto_update_off_settings_unreadable error={:#}", e);
            false
        }
    }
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

/// What `GET /api/plugins/updates` answers: marketplace records only, and
/// not where they came from.
pub fn status_json() -> Value {
    let plugins: Map<String, Value> = records()
        .plugins
        .into_iter()
        .filter(|(_, r)| r.marketplace)
        .map(|(name, r)| {
            let mut v = serde_json::to_value(r).unwrap_or_default();
            if let Some(o) = v.as_object_mut() {
                o.remove("source");
                o.remove("path");
            }
            (name, v)
        })
        .collect();
    json!({"auto": enabled(), "marketplace": crate::marketplace::base().is_some(), "plugins": plugins})
}

/// How `agentd <args>` ended: its exit code (none when it was stopped) and output.
struct Ran {
    code: Option<i32>,
    output: String,
}

/// Runs `agentd <args>`; past [`RUN_TIMEOUT`] its whole process tree is stopped.
async fn run_cli(args: &[&str]) -> std::io::Result<Ran> {
    let mut cmd = tokio::process::Command::new(appv3_core::release::current_exe());
    cmd.args(args)
        .env(appv3_core::settings::MODE_ENV, &appv3_core::settings().app_env)
        .env("NO_COLOR", "1")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    appv3_core::proctree::configure(&mut cmd);
    let mut child = cmd.spawn()?;
    let tree = appv3_core::proctree::ProcessTree::attach(&child);
    let (mut out, mut err) = (child.stdout.take(), child.stderr.take());
    let ran = tokio::time::timeout(RUN_TIMEOUT, async {
        let (mut a, mut b) = (Vec::new(), Vec::new());
        let read_out = async {
            if let Some(p) = out.as_mut() {
                let _ = p.read_to_end(&mut a).await;
            }
        };
        let read_err = async {
            if let Some(p) = err.as_mut() {
                let _ = p.read_to_end(&mut b).await;
            }
        };
        tokio::join!(read_out, read_err);
        let status = child.wait().await;
        (a, b, status)
    })
    .await;
    match ran {
        Ok((a, b, status)) => {
            let output = format!("{}{}", String::from_utf8_lossy(&a), String::from_utf8_lossy(&b)).trim().to_string();
            Ok(Ran { code: status?.code(), output })
        }
        Err(_) => {
            tree.terminate(&mut child, Duration::from_secs(5)).await;
            Ok(Ran { code: None, output: "stopped after the time limit".to_string() })
        }
    }
}

/// Updated plugins (their pin moved since `before`) that fail to load now.
fn failed_since(before: &Installs) -> Vec<String> {
    let bundles = crate::plugins::bundles_json();
    records()
        .plugins
        .into_iter()
        .filter(|(name, rec)| !before.plugins.get(name).is_some_and(|b| b.rev == rec.rev))
        .filter(|(name, _)| bundles.iter().any(|b| b["name"] == name.as_str() && b["state"] == "failed"))
        .map(|(name, _)| name)
        .collect()
}

/// Reloads the plugins and puts back any plugin that moved since `before`
/// and still fails to load after a second try (an MCP server may fail once
/// while the network settles). Public for the tests; runs after each update.
pub async fn settle(before: &Installs) {
    crate::plugins::reload().await;
    if !failed_since(before).is_empty() {
        tokio::time::sleep(SETTLE_RETRY).await;
        crate::plugins::reload().await;
    }
    let failed = failed_since(before);
    if !failed.is_empty() {
        let folders: Vec<(String, std::path::PathBuf)> =
            failed.into_iter().filter_map(|name| crate::plugins::found().into_iter().find(|f| f.name == name).map(|f| (name, f.path))).collect();
        let config_dir = appv3_core::settings().config_dir.clone();
        crate::util::blocking(move || {
            let _lock = match plugin_installs::lock(&config_dir) {
                Ok(l) => l,
                Err(e) => return tracing::warn!("plugin_update_roll_back_failed error={:#}", e),
            };
            for (name, folder) in folders {
                match plugin_installs::roll_back(&config_dir, &name, &folder) {
                    Ok(()) => tracing::warn!("plugin_update_rolled_back plugin={}", name),
                    Err(e) => tracing::warn!("plugin_update_roll_back_failed plugin={} error={:#}", name, e),
                }
            }
        })
        .await;
        crate::plugins::reload().await;
    }
    appv3_agent::broadcaster::publish(crate::config_watch::EVENT, json!({"resources": ["plugins"]}));
}

/// One unattended check.
pub async fn check() {
    let _run = RUNS.lock().await;
    let before = records();
    if !enabled() || crate::marketplace::base().is_none() || !before.plugins.values().any(|r| r.marketplace) {
        return;
    }
    match run_cli(&["plugin", "update", "--auto"]).await {
        Ok(Ran { code: Some(0), .. }) => tracing::info!("plugin_update_check_done"),
        Ok(ran) => tracing::warn!("plugin_update_check_failed code={:?} output={}", ran.code, ran.output),
        Err(e) => tracing::warn!("plugin_update_check_failed error={}", e),
    }
    settle(&before).await;
}

/// Why [`update_now`], [`install_now`] or [`remove_now`] changed nothing.
#[derive(Debug)]
pub enum ChangeError {
    /// No such marketplace entry, or no such installed plugin.
    NotFound(String),
    /// Nothing waits for an OK at that commit, or the marketplace moved on
    /// (for an update, its new asks are recorded as pending), or the plugin
    /// is already installed.
    Conflict(String),
    Failed(String),
}

/// Installs the pending commit `rev` of `name`, the user having seen what
/// it asks for. Runs as its own task, so it finishes even when the request
/// that started it is dropped.
pub async fn update_now(name: String, rev: String) -> Result<(), ChangeError> {
    tokio::spawn(async move {
        let _run = RUNS.lock().await;
        let before = records();
        let waiting = before.plugins.get(&name).and_then(|r| r.pending.as_ref()).map(|p| p.rev.clone());
        match waiting {
            None => return Err(ChangeError::Conflict(format!("No update of {name} is waiting for your OK."))),
            Some(p) if p != rev => return Err(ChangeError::Conflict(format!("A newer version of {name} is waiting; check what it asks for again."))),
            Some(_) => {}
        }
        let ran = run_cli(&["plugin", "update", &name, "--rev", &rev, "--yes"]).await;
        settle(&before).await;
        let ran = ran.map_err(|e| {
            tracing::warn!("plugin_update_failed plugin={} error={}", name, e);
            ChangeError::Failed("Couldn't run the update.".to_string())
        })?;
        match ran.code {
            Some(0) => Ok(()),
            Some(3) => Err(ChangeError::Conflict(format!("The marketplace has a newer version of {name} than the one you approved; check what it asks for again."))),
            code => {
                tracing::warn!("plugin_update_failed plugin={} code={:?} output={}", name, code, ran.output);
                Err(ChangeError::Failed(match code {
                    None => "The update took too long and was stopped; the installed version is kept.".to_string(),
                    Some(_) => format!("Couldn't update {name}; the installed version is kept. The app log says why."),
                }))
            }
        }
    })
    .await
    .unwrap_or_else(|e| Err(ChangeError::Failed(format!("The update stopped: {e}"))))
}

/// Installs marketplace entry `id` at commit `rev`, the one whose summary
/// the user saw. Its own task, like [`update_now`].
pub async fn install_now(id: String, rev: String) -> Result<(), ChangeError> {
    tokio::spawn(async move {
        let _run = RUNS.lock().await;
        let (entries, _) = crate::marketplace::plugins::load(false).await;
        let Some(entry) = entries.into_iter().find(|e| e.id == id) else {
            return Err(ChangeError::NotFound(format!("No plugin named {id} in the marketplace.")));
        };
        let name = entry.name;
        if crate::plugins::found().iter().any(|f| f.name == id) {
            return Err(ChangeError::Conflict(format!("{name} is already installed.")));
        }
        let moved = || ChangeError::Conflict(format!("The marketplace has a newer version of {name}. Check what it adds again."));
        if !entry.rev.eq_ignore_ascii_case(&rev) {
            return Err(moved());
        }
        let ran = run_cli(&["plugin", "add", "--rev", &rev, "--yes", "--", &id]).await;
        changed().await;
        let ran = ran.map_err(|e| {
            tracing::warn!("plugin_install_failed plugin={} error={}", id, e);
            ChangeError::Failed("Couldn't run the install.".to_string())
        })?;
        match ran.code {
            Some(0) => Ok(()),
            Some(3) => Err(moved()),
            code => {
                tracing::warn!("plugin_install_failed plugin={} code={:?} output={}", id, code, ran.output);
                Err(ChangeError::Failed(match code {
                    None => format!("Installing {name} took too long and was stopped; nothing was installed."),
                    Some(_) => format!("Couldn't install {name}. The app log says why."),
                }))
            }
        }
    })
    .await
    .unwrap_or_else(|e| Err(ChangeError::Failed(format!("The install stopped: {e}"))))
}

/// Removes installed plugin `name` as `agentd plugin remove` does: its
/// folder (only the link, for a link) goes, its data folder stays. Its own
/// task, like [`update_now`].
pub async fn remove_now(name: String) -> Result<(), ChangeError> {
    tokio::spawn(async move {
        let _run = RUNS.lock().await;
        if !crate::plugins::found().iter().any(|f| f.name == name) {
            return Err(ChangeError::NotFound(format!("No plugin named {name} is installed.")));
        }
        let ran = run_cli(&["plugin", "remove", "--yes", "--", &name]).await;
        changed().await;
        let ran = ran.map_err(|e| {
            tracing::warn!("plugin_remove_failed plugin={} error={}", name, e);
            ChangeError::Failed("Couldn't run the removal.".to_string())
        })?;
        match ran.code {
            Some(0) => Ok(()),
            code => {
                tracing::warn!("plugin_remove_failed plugin={} code={:?} output={}", name, code, ran.output);
                Err(ChangeError::Failed(match code {
                    None => format!("Removing {name} took too long and was stopped."),
                    Some(_) => format!("Couldn't remove {name}. The app log says why."),
                }))
            }
        }
    })
    .await
    .unwrap_or_else(|e| Err(ChangeError::Failed(format!("The removal stopped: {e}"))))
}

/// After an install or a removal: reload, and tell every open app.
async fn changed() {
    crate::plugins::reload().await;
    appv3_agent::broadcaster::publish(crate::config_watch::EVENT, json!({"resources": ["plugins"]}));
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
