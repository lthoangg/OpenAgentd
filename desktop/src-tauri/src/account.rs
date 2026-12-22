//! The account's other computers in this app ("Your computers" in Settings
//! → Server, and ⌘K → Switch Server…).
//!
//! The built-in server holds this computer's account keys, so it owns the
//! links to the other computers and a loopback bridge in front of each
//! (`appv3/crates/api/src/cloud/controller.rs`). Opening a computer asks it
//! for one (`POST /api/cloud/open`), then switches the window to the
//! bridge's origin like a saved server; the bridge key becomes that
//! origin's access key (`secure_get_access_key`), in memory only. The
//! bridge closes once no window uses it.
//!
//! Account calls always go to the built-in server (`desktop_cloud_call`),
//! whatever server the window shows: the account is this computer's. The
//! webview never holds the built-in server's token while it shows another
//! server; this module adds it.

use std::collections::HashMap;
use std::sync::{Mutex as StdMutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::config::AppBackendStatus;
use crate::servers::ServerId;
use crate::AppState;

/// The computer an account bridge reaches, as the built-in server named it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccountDevice {
    pub device_id: String,
    pub fingerprint: String,
    /// "macos", … when the account said (a label, never a check).
    pub kind: Option<String>,
}

impl AccountDevice {
    /// "macOS · 3F9A 21C4": what lists call it (the web UI's `deviceLabel`).
    pub fn label(&self) -> String {
        let kind = match self.kind.as_deref() {
            Some("macos") => Some("macOS"),
            Some("linux") => Some("Linux"),
            Some("windows") => Some("Windows"),
            Some("ios") => Some("iOS"),
            Some("android") => Some("Android"),
            _ => None,
        };
        kind.into_iter()
            .chain([self.fingerprint.as_str()])
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" · ")
    }

    /// What lists and the tray call it: the name the computer gave for
    /// itself once the app has seen it (`computer_names`), else [`label`].
    ///
    /// [`label`]: Self::label
    pub fn title(&self, names: &openagentd_shell_core::ComputerNames) -> String {
        names.get(&self.device_id).cloned().unwrap_or_else(|| self.label())
    }
}

struct BridgeEntry {
    key: String,
    device: AccountDevice,
}

/// Open bridges by origin (`http://127.0.0.1:<port>`).
fn bridges() -> &'static StdMutex<HashMap<String, BridgeEntry>> {
    static B: OnceLock<StdMutex<HashMap<String, BridgeEntry>>> = OnceLock::new();
    B.get_or_init(|| StdMutex::new(HashMap::new()))
}

fn origin_of(base: &str) -> String {
    base.trim()
        .trim_end_matches('/')
        .trim_end_matches("/api")
        .to_string()
}

/// The bridge key for a bridge origin (the web UI's access key for it).
pub fn bridge_key(origin: &str) -> Option<String> {
    bridges()
        .lock()
        .unwrap()
        .get(&origin_of(origin))
        .map(|b| b.key.clone())
}

/// The account computer behind `base`, when it is an open bridge.
pub fn account_device(base: &str) -> Option<AccountDevice> {
    bridges()
        .lock()
        .unwrap()
        .get(&origin_of(base))
        .map(|b| b.device.clone())
}

/// Every open bridge's origin and computer.
pub fn bridged_devices() -> Vec<(String, AccountDevice)> {
    bridges()
        .lock()
        .unwrap()
        .iter()
        .map(|(o, b)| (o.clone(), b.device.clone()))
        .collect()
}

/// One client for calls to the built-in server: no total timeout of its
/// own (approving waits up to 3 minutes for the other device).
fn client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .build()
            .unwrap_or_default()
    })
}

/// Said when the built-in server is not running: it holds the account.
pub const BUILTIN_STOPPED: &str = "OpenAgentd is stopped on this computer. Your account lives there: start it to use your other computers.";

/// What the built-in server answered: its status and body.
#[derive(Debug, Serialize)]
pub struct CloudAnswer {
    pub status: u16,
    pub body: String,
}

/// An account route the web UI may call: `/status`, `/devices`, … under
/// `/api/cloud`. Nothing else goes through here.
fn valid_cloud_path(path: &str) -> bool {
    path.starts_with('/')
        && path.len() <= 64
        && !path.contains("//")
        && path[1..].split('/').all(|seg| {
            !seg.is_empty()
                && seg
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b == b'_' || b == b'-')
        })
}

/// Calls `/api/cloud{path}` on the built-in server with its token.
async fn builtin_call(
    app: &AppHandle,
    method: &str,
    path: &str,
    body: Option<serde_json::Value>,
    proof: Option<&str>,
    timeout: Duration,
) -> Result<CloudAnswer, String> {
    if !valid_cloud_path(path) {
        return Err("Unknown account route.".into());
    }
    let Some((base, token)) = crate::servers::endpoint(app, &ServerId::Bundled).await else {
        return Err(BUILTIN_STOPPED.into());
    };
    let url = format!("{}/api/cloud{path}", base.trim_end_matches('/'));
    let mut request = match method {
        "GET" => client().get(url),
        "POST" => client().post(url),
        _ => return Err("Unknown method.".into()),
    }
    .timeout(timeout);
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    if let Some(proof) = proof {
        request = request.header("X-Agentd-Approval", proof);
    }
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request
        .send()
        .await
        .map_err(|_| "OpenAgentd on this computer did not answer.".to_string())?;
    let status = response.status().as_u16();
    let body = response
        .text()
        .await
        .map_err(|_| "OpenAgentd on this computer did not answer.".to_string())?;
    Ok(CloudAnswer { status, body })
}

/// The `detail` of an error answer, else a plain message.
fn detail_of(answer: &CloudAnswer) -> String {
    serde_json::from_str::<serde_json::Value>(&answer.body)
        .ok()
        .and_then(|v| v["detail"].as_str().map(str::to_string))
        .unwrap_or_else(|| format!("OpenAgentd on this computer answered {}.", answer.status))
}

/// The web UI's account calls (`web/src/api/cloud.ts`): always to the
/// built-in server, whatever server the window shows.
#[tauri::command]
pub async fn desktop_cloud_call(
    app: AppHandle,
    window: tauri::WebviewWindow,
    path: String,
    method: String,
    body: Option<serde_json::Value>,
    proof: Option<String>,
) -> Result<CloudAnswer, String> {
    if crate::window::is_overlay_window(window.label()) {
        return Err("Only app windows can use the account.".into());
    }
    let returns = method == "POST"
        && matches!(path.as_str(), "/login" | "/recover")
        && body.as_ref().is_some_and(|b| b["back"] == true);
    let answer = builtin_call(
        &app,
        &method,
        &path,
        body,
        proof.as_deref(),
        Duration::from_secs(200),
    )
    .await?;
    if returns && (200..300).contains(&answer.status) {
        tauri::async_runtime::spawn(come_back(app, window));
    }
    Ok(answer)
}

/// Whether an account state means the browser finished the sign-in. The
/// others: still waiting (`Some(false)` keeps looking), or it ended.
fn signed_in(state: &str) -> Option<bool> {
    match state {
        "signing_in" => Some(false),
        "recovery" | "joining" | "connected" => Some(true),
        _ => None,
    }
}

/// Brings `window` to the front once the browser finished signing in. The
/// web UI cannot: its timers stop while the browser covers the window. One
/// sign-in is watched at a time, for the 10 minutes its code lives at most;
/// a status that could not be read is read again.
async fn come_back(app: AppHandle, window: tauri::WebviewWindow) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static LATEST: AtomicU64 = AtomicU64::new(0);
    let mine = LATEST.fetch_add(1, Ordering::Relaxed) + 1;
    let started = std::time::Instant::now();
    while LATEST.load(Ordering::Relaxed) == mine && started.elapsed() < Duration::from_secs(600) {
        let answer = builtin_call(&app, "GET", "/status", None, None, Duration::from_secs(5)).await;
        let status = answer.ok().and_then(|a| serde_json::from_str::<serde_json::Value>(&a.body).ok());
        match status.as_ref().and_then(|s| s["state"].as_str()).map_or(Some(false), signed_in) {
            Some(false) => tokio::time::sleep(Duration::from_millis(500)).await,
            Some(true) => return crate::window::show_window(&window),
            None => return,
        }
    }
}

/// Tells the links that the app came back or the network changed.
#[tauri::command]
pub async fn cloud_poke(app: AppHandle, why: String) -> Result<(), String> {
    if !matches!(why.as_str(), "resumed" | "network_changed" | "user_retry") {
        // `background`: the notch still shows sessions, so links keep going.
        return Ok(());
    }
    let _ = builtin_call(
        &app,
        "POST",
        "/poke",
        Some(serde_json::json!({ "why": why })),
        None,
        Duration::from_secs(5),
    )
    .await;
    Ok(())
}

/// The route the built-in server's link to `device_id` is on, for its row:
/// `{ "route": "direct" | "relay" | "connecting" | "down" | "none" }`. The
/// phone's command of the same name answers the same.
#[tauri::command]
pub async fn cloud_link_route(app: AppHandle, device_id: String) -> Result<serde_json::Value, String> {
    let none = serde_json::json!({ "route": "none" });
    let Ok(answer) = builtin_call(
        &app,
        "POST",
        "/link/route",
        Some(serde_json::json!({ "device_id": device_id })),
        None,
        Duration::from_secs(5),
    )
    .await
    else {
        return Ok(none);
    };
    if !(200..300).contains(&answer.status) {
        return Ok(none);
    }
    Ok(serde_json::from_str(&answer.body).unwrap_or(none))
}

#[derive(Serialize)]
pub struct OpenedComputer {
    status: AppBackendStatus,
    /// Always "account": the link picks the route (direct or relay) itself.
    via: &'static str,
}

#[derive(Deserialize)]
struct Opened {
    origin: String,
    key: String,
    device: AccountDevice,
}

/// Opens a computer of the account in this window through the built-in
/// server's link and bridge: directly on the home network or through the
/// account, moving between the two by itself (spec 5.5). A saved server
/// (address and access key) is a separate thing and never used for it:
/// `lan_base_url` is accepted from older pages and ignored. The same
/// command as the phone's, so the web UI's `connectAccountComputer` serves
/// both.
#[tauri::command]
pub async fn cloud_open_computer(
    app: AppHandle,
    window: tauri::WebviewWindow,
    device_id: String,
    lan_base_url: Option<String>,
) -> Result<OpenedComputer, String> {
    if crate::window::is_overlay_window(window.label()) {
        return Err("Only app windows can open a computer.".into());
    }
    let _ = lan_base_url;
    let origin = open_bridge(&app, &device_id).await?;
    let status = crate::commands::point_window_at(&app, &window, &origin).await?;
    Ok(OpenedComputer {
        status,
        via: "account",
    })
}

/// Asks the built-in server for the link and bridge to a computer of the
/// account and answers the bridge's origin, which a window is then pointed
/// at like a saved server. Fails when the computer cannot be reached now.
pub async fn open_bridge(app: &AppHandle, device_id: &str) -> Result<String, String> {
    let answer = builtin_call(
        app,
        "POST",
        "/open",
        Some(serde_json::json!({ "device_id": device_id })),
        None,
        Duration::from_secs(30),
    )
    .await?;
    if !(200..300).contains(&answer.status) {
        return Err(detail_of(&answer));
    }
    let opened: Opened = serde_json::from_str(&answer.body)
        .map_err(|_| "OpenAgentd on this computer answered something unexpected.".to_string())?;
    let origin = origin_of(&opened.origin);
    let local = url::Url::parse(&origin)
        .ok()
        .is_some_and(|u| u.scheme() == "http" && u.host_str() == Some("127.0.0.1"));
    if !local {
        return Err("OpenAgentd on this computer answered something unexpected.".into());
    }
    bridges().lock().unwrap().insert(
        origin.clone(),
        BridgeEntry {
            key: opened.key,
            device: opened.device,
        },
    );
    Ok(origin)
}

/// Closes the bridges no window uses any more (a window switched away or
/// closed). The built-in server ends their links.
pub fn release_unused(app: &AppHandle) {
    let used: Vec<String> = app
        .state::<AppState>()
        .window_backend_base_urls
        .lock()
        .unwrap()
        .values()
        .map(|b| origin_of(b))
        .collect();
    let unused: Vec<AccountDevice> = {
        let mut map = bridges().lock().unwrap();
        let gone: Vec<String> = map.keys().filter(|o| !used.contains(o)).cloned().collect();
        gone.into_iter()
            .filter_map(|o| map.remove(&o))
            .map(|b| b.device)
            .collect()
    };
    if unused.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for device in unused {
            let _ = builtin_call(
                &app,
                "POST",
                "/close",
                Some(serde_json::json!({ "device_id": device.device_id })),
                None,
                Duration::from_secs(5),
            )
            .await;
        }
    });
}

/// Renames a computer of the account without switching the window to it:
/// opens its link through the built-in server (direct or relay), sends
/// `PUT /api/server/name` over the bridge, and closes the link again when
/// no window was using it. Answers what the computer said
/// (`{name, default, custom}`); the page remembers the name itself.
#[tauri::command]
pub async fn cloud_rename_computer(
    app: AppHandle,
    window: tauri::WebviewWindow,
    device_id: String,
    name: String,
) -> Result<serde_json::Value, String> {
    if crate::window::is_overlay_window(window.label()) {
        return Err("Only app windows can rename a computer.".into());
    }
    let answer = builtin_call(
        &app,
        "POST",
        "/open",
        Some(serde_json::json!({ "device_id": device_id })),
        None,
        Duration::from_secs(30),
    )
    .await?;
    if !(200..300).contains(&answer.status) {
        return Err(detail_of(&answer));
    }
    let opened: Opened = serde_json::from_str(&answer.body)
        .map_err(|_| "OpenAgentd on this computer answered something unexpected.".to_string())?;
    let origin = origin_of(&opened.origin);
    let local = url::Url::parse(&origin)
        .ok()
        .is_some_and(|u| u.scheme() == "http" && u.host_str() == Some("127.0.0.1"));
    if !local {
        return Err("OpenAgentd on this computer answered something unexpected.".into());
    }
    let result = put_name_over_bridge(&origin, &opened.key, &name).await;
    // A window on this bridge keeps it; otherwise the link was ours to close.
    if !bridges().lock().unwrap().contains_key(&origin) {
        let _ = builtin_call(
            &app,
            "POST",
            "/close",
            Some(serde_json::json!({ "device_id": device_id })),
            None,
            Duration::from_secs(5),
        )
        .await;
    }
    result
}

async fn put_name_over_bridge(origin: &str, key: &str, name: &str) -> Result<serde_json::Value, String> {
    let response = client()
        .put(format!("{origin}/api/server/name"))
        .bearer_auth(key)
        .json(&serde_json::json!({ "name": name }))
        .timeout(Duration::from_secs(30))
        .send()
        .await
        .map_err(|_| "That computer did not answer.".to_string())?;
    rename_answer(response.status().as_u16(), &response.text().await.unwrap_or_default())
}

/// What a computer answered a rename: its name, or why not.
fn rename_answer(status: u16, body: &str) -> Result<serde_json::Value, String> {
    if status == 404 || status == 405 {
        return Err(NAME_NEEDS_UPDATE.into());
    }
    let answer = CloudAnswer { status, body: body.to_string() };
    if !(200..300).contains(&status) {
        return Err(detail_of(&answer).replace("OpenAgentd on this computer", "That computer"));
    }
    serde_json::from_str(body).map_err(|_| "That computer answered something unexpected.".to_string())
}

/// Said for a computer whose server predates names (the web UI's `NAME_NEEDS_UPDATE`).
pub const NAME_NEEDS_UPDATE: &str = "Update OpenAgentd on this computer to name it.";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_window_comes_back_only_for_a_finished_sign_in() {
        assert_eq!(signed_in("signing_in"), Some(false));
        for state in ["recovery", "joining", "connected"] {
            assert_eq!(signed_in(state), Some(true), "{state}");
        }
        // Cancelled, denied or expired; or a phone scanned the code instead.
        for state in ["guest", "scanned", ""] {
            assert_eq!(signed_in(state), None, "{state}");
        }
    }

    #[test]
    fn a_rename_answers_the_name_or_why_not() {
        let ok = rename_answer(200, r#"{"name":"Work","default":"mini","custom":true}"#).unwrap();
        assert_eq!(ok["name"], "Work");
        assert_eq!(rename_answer(404, "").unwrap_err(), NAME_NEEDS_UPDATE, "an older server has no names");
        assert_eq!(rename_answer(422, r#"{"detail":"name must be a string"}"#).unwrap_err(), "name must be a string");
        assert_eq!(rename_answer(502, "x").unwrap_err(), "That computer answered 502.");
    }

    #[test]
    fn only_account_routes_go_to_the_built_in_server() {
        for p in [
            "/status",
            "/devices",
            "/approve/begin",
            "/invite/poll",
            "/devices/remove",
        ] {
            assert!(valid_cloud_path(p), "{p}");
        }
        for p in [
            "",
            "status",
            "/",
            "//status",
            "/../agent",
            "/status?x=1",
            "/Status",
            "/a b",
            "/devices/",
        ] {
            assert!(!valid_cloud_path(p), "{p}");
        }
    }

    #[test]
    fn a_computer_is_named_like_its_row() {
        let d = |kind: Option<&str>| AccountDevice {
            device_id: "d".into(),
            fingerprint: "3F9A 21C4".into(),
            kind: kind.map(String::from),
        };
        assert_eq!(d(Some("macos")).label(), "macOS · 3F9A 21C4");
        assert_eq!(
            d(Some("plan9")).label(),
            "3F9A 21C4",
            "free text is never shown"
        );
        assert_eq!(d(None).label(), "3F9A 21C4");
    }

    #[test]
    fn a_computer_is_called_by_the_name_it_gave_once_the_app_has_seen_it() {
        let device = AccountDevice {
            device_id: "dev-mac".into(),
            fingerprint: "3F9A 21C4".into(),
            kind: Some("macos".into()),
        };
        let mut names = openagentd_shell_core::ComputerNames::new();
        assert_eq!(device.title(&names), "macOS · 3F9A 21C4", "never connected: system and key");
        names.insert("dev-other".into(), "Personal".into());
        assert_eq!(device.title(&names), "macOS · 3F9A 21C4");
        names.insert("dev-mac".into(), "Work".into());
        assert_eq!(device.title(&names), "Work");
    }

    #[test]
    fn a_bridge_is_found_by_its_origin_and_its_key_stays_in_memory() {
        let origin = "http://127.0.0.1:59999";
        let device = AccountDevice {
            device_id: "dev".into(),
            fingerprint: "AAAA BBBB".into(),
            kind: None,
        };
        bridges().lock().unwrap().insert(
            origin.into(),
            BridgeEntry {
                key: "k".into(),
                device: device.clone(),
            },
        );
        assert_eq!(bridge_key("http://127.0.0.1:59999/").as_deref(), Some("k"));
        assert_eq!(account_device("http://127.0.0.1:59999/api"), Some(device));
        assert_eq!(bridge_key("http://127.0.0.1:59998"), None);
        bridges().lock().unwrap().remove(origin);
    }

    #[test]
    fn an_error_answer_shows_its_detail() {
        let a = CloudAnswer {
            status: 409,
            body: r#"{"detail":"This computer is offline, or not signed in to your account."}"#
                .into(),
        };
        assert_eq!(
            detail_of(&a),
            "This computer is offline, or not signed in to your account."
        );
        assert_eq!(
            detail_of(&CloudAnswer {
                status: 502,
                body: "nope".into()
            }),
            "OpenAgentd on this computer answered 502."
        );
    }
}
