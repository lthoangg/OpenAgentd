//! The usage count: how many installs are in use, without knowing who uses
//! them or what for.
//!
//! At most once a UTC day the server sends `POST /v1/ping` to the cloud's
//! API host with a random install id made on this computer, the version,
//! the OS, the CPU architecture, and whether the desktop app started it.
//! Nothing else: no account, workspace, file, prompt, model or provider.
//! The cloud keeps a hash of the id, never the id or the IP address.
//!
//! It is on by default and stops at once when turned off: the switch in
//! Settings → About (`usage_count: false` in `settings.yaml`, through
//! `GET|PUT /api/settings/usage-count`), `DO_NOT_TRACK=1`, or
//! `OPENAGENTD_NO_USAGE_COUNT=1`. Nothing is sent before the user has been
//! told: the desktop app shows a notice once, and a server started from a
//! terminal prints one line. Development builds and source checkouts, CI,
//! and the phone apps (which run no server) never send it. On Windows, an
//! unticked box in the installer turns it off (`windows/usage-count.wxs`).
//!
//! State (`state_dir/usage-count.json`): the install id, the last day sent,
//! and whether the notice was shown. A failed request is retried on the
//! next hourly check, never in a loop.

use appv3_core::runtime_settings as rs;
use appv3_core::settings;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tokio::task::JoinHandle;

/// Turns the count off for this process when set to anything but `0`/`false`.
pub const OFF_ENV: &str = "OPENAGENTD_NO_USAGE_COUNT";
/// Debug builds only: count as a release build would, against
/// `OPENAGENTD_CLOUD_API`, to try the whole path against a local cloud.
#[cfg(debug_assertions)]
pub const DEV_ENV: &str = "OPENAGENTD_USAGE_COUNT_DEV";

const FIRST_CHECK: Duration = Duration::from_secs(60);
const CHECK_EVERY: Duration = Duration::from_secs(3600);

/// The line a server started outside the desktop app prints once.
pub const SERVER_NOTICE: &str = "OpenAgentd sends an anonymous usage count once a day (a random install id, version, OS and CPU type; never your sessions, files or account). Turn it off with `usage_count: false` in settings.yaml, DO_NOT_TRACK=1, or Settings → About. Details: https://openagentd.dev/privacy/#usage-count";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct State {
    pub install_id: String,
    /// Days since the Unix epoch (UTC) of the last count the cloud accepted.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_sent_day: Option<i64>,
    pub notice_seen: bool,
}

fn state_path() -> PathBuf {
    settings().state_dir.join("usage-count.json")
}

fn lock() -> &'static Mutex<()> {
    static L: OnceLock<Mutex<()>> = OnceLock::new();
    L.get_or_init(Default::default)
}

/// The saved state; a missing or unreadable file reads as a fresh one.
pub fn load_state() -> State {
    std::fs::read(state_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn save_state(state: &State) -> std::io::Result<()> {
    let path = state_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_vec(state).unwrap_or_default())?;
    std::fs::rename(tmp, path)
}

/// Changes the saved state under one lock, so the timer and a route never
/// overwrite each other.
pub fn update_state(change: impl FnOnce(&mut State)) -> State {
    let _g = lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut state = load_state();
    change(&mut state);
    if let Err(e) = save_state(&state) {
        tracing::warn!("usage_count_state_unwritable error={}", e);
    }
    state
}

/// Whether the user's setting allows the count (`usage_count: false` turns it off).
pub fn enabled() -> bool {
    rs::load_runtime_settings().map(|c| c.usage_count != Some(false)).unwrap_or(true)
}

/// Saves the switch. The notice counts as seen: the user chose.
pub fn set_enabled(on: bool) -> anyhow::Result<()> {
    rs::update_runtime_settings(|cfg| {
        cfg.usage_count = if on { None } else { Some(false) };
        Ok::<_, anyhow::Error>(())
    })?;
    update_state(|s| s.notice_seen = true);
    tracing::info!("usage_count_saved enabled={}", on);
    Ok(())
}

fn truthy(v: Option<String>) -> bool {
    v.map(|v| v.trim().to_ascii_lowercase()).is_some_and(|v| !v.is_empty() && v != "0" && v != "false" && v != "no" && v != "off")
}

/// The environment variable that turns the count off for this process, if any.
pub fn env_off(get: impl Fn(&str) -> Option<String>) -> Option<&'static str> {
    ["DO_NOT_TRACK", OFF_ENV, "CI"].into_iter().find(|k| truthy(get(k)))
}

/// Whether this build counts at all: an installed release build on a
/// supported OS. Debug builds count only with [`DEV_ENV`].
pub fn counting_build() -> bool {
    if os().is_none() {
        return false;
    }
    #[cfg(debug_assertions)]
    {
        truthy(std::env::var(DEV_ENV).ok())
    }
    #[cfg(not(debug_assertions))]
    {
        settings().app_env == "production"
    }
}

fn os() -> Option<&'static str> {
    match std::env::consts::OS {
        "macos" => Some("macos"),
        "windows" => Some("windows"),
        "linux" => Some("linux"),
        _ => None,
    }
}

/// `desktop` when the desktop app started this server, else `server`.
pub fn kind() -> &'static str {
    if appv3_core::auth::is_desktop_session() {
        "desktop"
    } else {
        "server"
    }
}

/// Why nothing is sent now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hold {
    Build,
    Env(&'static str),
    Off,
    NoNotice,
    SentToday,
}

/// What decides whether a count goes out now. Pure, so every rule is tested.
pub struct Facts {
    pub counting_build: bool,
    pub env_off: Option<&'static str>,
    pub enabled: bool,
    pub notice_seen: bool,
    pub last_sent_day: Option<i64>,
    pub today: i64,
}

pub fn hold(f: &Facts) -> Option<Hold> {
    if !f.counting_build {
        Some(Hold::Build)
    } else if let Some(k) = f.env_off {
        Some(Hold::Env(k))
    } else if !f.enabled {
        Some(Hold::Off)
    } else if !f.notice_seen {
        Some(Hold::NoNotice)
    } else if f.last_sent_day == Some(f.today) {
        Some(Hold::SentToday)
    } else {
        None
    }
}

fn today() -> i64 {
    chrono::Utc::now().timestamp().div_euclid(86_400)
}

fn facts(state: &State) -> Facts {
    Facts {
        counting_build: counting_build(),
        env_off: env_off(|k| std::env::var(k).ok()),
        enabled: enabled(),
        notice_seen: state.notice_seen,
        last_sent_day: state.last_sent_day,
        today: today(),
    }
}

/// The request body. The install id is made on first use.
pub fn body(install_id: &str) -> serde_json::Value {
    serde_json::json!({
        "install_id": install_id,
        "version": appv3_core::VERSION,
        "os": os().unwrap_or("unknown"),
        "arch": std::env::consts::ARCH,
        "kind": kind(),
    })
}

async fn send(install_id: &str) -> Result<(), String> {
    let url = format!("{}/v1/ping", openagentd_cloud::endpoints::Endpoints::current().api);
    let client = reqwest::Client::builder().user_agent(format!("openagentd/{}", appv3_core::VERSION)).timeout(Duration::from_secs(10)).build().map_err(|e| e.to_string())?;
    let res = client.post(url).json(&body(install_id)).send().await.map_err(|e| e.to_string())?;
    if res.status().is_success() {
        Ok(())
    } else {
        Err(format!("status {}", res.status().as_u16()))
    }
}

/// One check: send the count if nothing holds it.
pub async fn tick() {
    let state = update_state(|s| {
        if s.install_id.is_empty() {
            s.install_id = uuid::Uuid::new_v4().simple().to_string();
        }
    });
    if let Some(h) = hold(&facts(&state)) {
        tracing::debug!("usage_count_held reason={:?}", h);
        return;
    }
    match send(&state.install_id).await {
        Ok(()) => {
            let day = today();
            update_state(|s| s.last_sent_day = Some(day));
            tracing::info!("usage_count_sent");
        }
        Err(e) => tracing::info!("usage_count_failed error={}", e),
    }
}

/// A server outside the desktop app tells its terminal once, then counts.
/// The desktop app shows its own notice (`PUT /api/settings/usage-count`).
fn tell_terminal() {
    if kind() != "server" {
        return;
    }
    let state = load_state();
    let f = facts(&state);
    if matches!(hold(&f), Some(Hold::NoNotice)) {
        eprintln!("{SERVER_NOTICE}");
        tracing::info!("usage_count_notice_printed");
        update_state(|s| s.notice_seen = true);
    }
}

fn task() -> &'static Mutex<Option<JoinHandle<()>>> {
    static T: OnceLock<Mutex<Option<JoinHandle<()>>>> = OnceLock::new();
    T.get_or_init(Default::default)
}

/// Starts the hourly check (the `usage_count` module).
pub fn start() {
    windows_installer::apply_choice();
    tell_terminal();
    let mut g = task().lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().is_some_and(|t| !t.is_finished()) {
        return;
    }
    *g = Some(tokio::spawn(async {
        tokio::time::sleep(FIRST_CHECK).await;
        loop {
            tick().await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    }));
}

pub fn stop() {
    if let Some(t) = task().lock().unwrap_or_else(|e| e.into_inner()).take() {
        t.abort();
    }
}

/// What `GET /api/settings/usage-count` answers.
pub fn status_json() -> serde_json::Value {
    let state = load_state();
    let f = facts(&state);
    serde_json::json!({
        "enabled": f.enabled,
        "notice_seen": state.notice_seen,
        "counting_build": f.counting_build,
        "env_off": f.env_off,
        "kind": kind(),
        "sends": ["install_id", "version", "os", "arch", "kind"],
    })
}

/// The Windows installer's box: unticked, the MSI writes
/// `HKLM\Software\OpenAgentd\Installer\UsageCountOff = 1`. The first start
/// after that saves `usage_count: false`, so an update that reinstalls
/// without the box keeps the choice.
mod windows_installer {
    /// Whether `reg query` output shows the value set to 1.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn off_in(reg_output: &str) -> bool {
        reg_output.lines().any(|l| {
            let mut parts = l.split_whitespace();
            parts.next() == Some("UsageCountOff") && parts.next() == Some("REG_DWORD") && parts.next().is_some_and(|v| v.eq_ignore_ascii_case("0x1"))
        })
    }

    #[cfg(windows)]
    pub(super) fn apply_choice() {
        let mut cmd = std::process::Command::new("reg");
        cmd.args(["query", r"HKLM\Software\OpenAgentd\Installer", "/v", "UsageCountOff"]);
        appv3_core::proctree::hide_window_std(&mut cmd);
        let Ok(out) = cmd.output() else { return };
        if !off_in(&String::from_utf8_lossy(&out.stdout)) {
            return;
        }
        if super::load_state().notice_seen {
            return;
        }
        let saved = appv3_core::runtime_settings::update_runtime_settings(|cfg| {
            let first = cfg.usage_count.is_none();
            if first {
                cfg.usage_count = Some(false);
            }
            Ok::<_, anyhow::Error>(first)
        });
        if let Ok(true) = saved {
            super::update_state(|s| s.notice_seen = true);
            tracing::info!("usage_count_off_from_installer");
        }
    }

    #[cfg(not(windows))]
    pub(super) fn apply_choice() {}
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> Facts {
        Facts { counting_build: true, env_off: None, enabled: true, notice_seen: true, last_sent_day: Some(99), today: 100 }
    }

    #[test]
    fn sends_once_a_day_when_nothing_holds_it() {
        assert_eq!(hold(&facts()), None);
        assert_eq!(hold(&Facts { last_sent_day: None, ..facts() }), None);
        assert_eq!(hold(&Facts { last_sent_day: Some(100), ..facts() }), Some(Hold::SentToday));
    }

    #[test]
    fn the_switch_the_environment_and_the_build_each_stop_it() {
        assert_eq!(hold(&Facts { enabled: false, ..facts() }), Some(Hold::Off));
        assert_eq!(hold(&Facts { env_off: Some("DO_NOT_TRACK"), ..facts() }), Some(Hold::Env("DO_NOT_TRACK")));
        assert_eq!(hold(&Facts { counting_build: false, ..facts() }), Some(Hold::Build));
    }

    #[test]
    fn nothing_goes_out_before_the_notice() {
        assert_eq!(hold(&Facts { notice_seen: false, last_sent_day: None, ..facts() }), Some(Hold::NoNotice));
    }

    #[test]
    fn environment_variables_that_turn_it_off() {
        let env = |pairs: &'static [(&'static str, &'static str)]| move |k: &str| pairs.iter().find(|(n, _)| *n == k).map(|(_, v)| v.to_string());
        assert_eq!(env_off(env(&[])), None);
        assert_eq!(env_off(env(&[("DO_NOT_TRACK", "1")])), Some("DO_NOT_TRACK"));
        assert_eq!(env_off(env(&[("DO_NOT_TRACK", "0")])), None);
        assert_eq!(env_off(env(&[(OFF_ENV, "true")])), Some(OFF_ENV));
        assert_eq!(env_off(env(&[("CI", "true")])), Some("CI"));
        assert_eq!(env_off(env(&[("CI", "false")])), None);
    }

    #[test]
    fn the_body_carries_only_the_five_fields() {
        let b = body("0123456789abcdef0123456789abcdef");
        let keys: Vec<&String> = b.as_object().unwrap().keys().collect();
        assert_eq!(keys.len(), 5, "{b}");
        assert_eq!(b["install_id"], "0123456789abcdef0123456789abcdef");
        assert_eq!(b["version"], appv3_core::VERSION);
        assert!(["desktop", "server"].contains(&b["kind"].as_str().unwrap()));
    }

    #[test]
    fn debug_builds_do_not_count_unless_asked() {
        if std::env::var(DEV_ENV).is_err() {
            assert!(!counting_build());
        }
    }

    #[test]
    fn reads_the_windows_installer_choice() {
        let off = "\r\nHKEY_LOCAL_MACHINE\\Software\\OpenAgentd\\Installer\r\n    UsageCountOff    REG_DWORD    0x1\r\n\r\n";
        assert!(windows_installer::off_in(off));
        assert!(!windows_installer::off_in(&off.replace("0x1", "0x0")));
        assert!(!windows_installer::off_in("ERROR: The system was unable to find the specified registry key or value."));
    }
}
