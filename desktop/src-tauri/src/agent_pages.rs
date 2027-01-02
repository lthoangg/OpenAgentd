//! The agent's local pages, loaded out of sight by the shell.
//!
//! The agent drives a page through the page's own injected script, which
//! runs only while something loads the page. For the bundled server the
//! shell does it: one hidden window per page, loading the server's
//! `/agent-page/{id}`, which frames the page. Framed, the page's script
//! polls the server for the agent's commands by itself.
//!
//! The shell, not an app window, because macOS pauses the scripts of a
//! window that is minimized or on another Space: pages an app window
//! framed stopped answering whenever it was out of sight. These windows
//! run with background throttling off. App windows on the bundled server
//! frame nothing themselves (the web's `PreviewKeepAlive`).
//!
//! The server lists the pages (`GET /api/preview`, `agent_page`) and says
//! when the list changes (`preview_agent_pages` on the event stream the
//! island feed follows). A page leaves the list when the agent closes it,
//! its session is deleted, or it lapses unused.
//!
//! Rules:
//! - Only the agent's own pages. A Preview tab on the same address has a page
//!   of its own, which the agent never touches.
//! - A copy keeps its cookies and storage to itself, in memory: the agent and
//!   the human cannot sign each other out of a local site.
//! - Copies only while another window (an app window, the tray popup, the
//!   island) keeps the app running: a hidden window must not stop closing
//!   the last window from quitting the app where it quits today.
//! - Local pages of the bundled server only.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::Deserialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

/// Label prefix of the hidden windows (no capability matches it).
pub const AGENT_PAGE_PREFIX: &str = "agent-page/";
/// The list is read again this often, as app windows do.
const RESYNC_EVERY: Duration = Duration::from_secs(60);
/// How long a list or open request may take.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// A page lays out at a real desktop size.
const PAGE_SIZE: (f64, f64) = (1280.0, 800.0);

pub fn is_agent_page_window(label: &str) -> bool {
    label.starts_with(AGENT_PAGE_PREFIX)
}

fn label_of(preview_id: &str) -> String {
    format!("{AGENT_PAGE_PREFIX}{preview_id}")
}

/// One row of `GET /api/preview`.
#[derive(Debug, Clone, Deserialize)]
pub struct PreviewRow {
    pub id: String,
    #[serde(default)]
    pub agent_page: Option<serde_json::Value>,
    /// Which load of the page this is: another one loads the copy anew.
    #[serde(default)]
    pub agent_load: u64,
}

#[derive(Deserialize)]
struct PreviewList {
    previews: Vec<PreviewRow>,
}

/// Whether hidden copies may run, from the labels of the windows that stay
/// open: while any other window keeps the app running (copies do not count).
pub fn copies_allowed<'a>(labels: impl IntoIterator<Item = &'a str>) -> bool {
    labels.into_iter().any(|label| !is_agent_page_window(label))
}

/// The pages that get a hidden copy: the local pages an agent holds, by
/// preview id. The value is the reason a copy loads anew: its size, or a page
/// that no longer answers. A new address is none: the agent's `open` moves a
/// loaded page itself, and a reload would throw away what it just read.
pub fn wanted(rows: &[PreviewRow]) -> HashMap<String, String> {
    let held = |row: &PreviewRow| {
        let page = row.agent_page.as_ref().filter(|page| !page.is_null())?;
        Some((row.id.clone(), format!("{}|{}|{}", page["device"], page["orientation"], row.agent_load)))
    };
    rows.iter().filter_map(held).collect()
}

/// What to do to go from `current` to `wanted` copies, by preview id.
#[derive(Debug, Default, PartialEq)]
pub struct Changes {
    pub open: Vec<String>,
    pub reload: Vec<String>,
    pub close: Vec<String>,
}

pub fn changes(current: &HashMap<String, String>, wanted: &HashMap<String, String>) -> Changes {
    let mut out = Changes::default();
    for (id, load) in wanted {
        match current.get(id) {
            None => out.open.push(id.clone()),
            Some(old) if old != load => out.reload.push(id.clone()),
            Some(_) => {}
        }
    }
    out.close = current.keys().filter(|id| !wanted.contains_key(*id)).cloned().collect();
    out.open.sort();
    out.reload.sort();
    out.close.sort();
    out
}

/// Navigation a copy's window allows. The policy sees the framed page's own
/// loads too, so web addresses pass; the frame's sandbox already stops the
/// page from moving the window. A copy never becomes an app window.
pub fn navigation_allowed(url: &tauri::Url) -> bool {
    matches!(url.scheme(), "http" | "https" | "about" | "data" | "blob") && url.host_str() != Some("tauri.localhost")
}

/// The open copies, as [`wanted`] had them.
fn copies() -> &'static Mutex<HashMap<String, String>> {
    static COPIES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    COPIES.get_or_init(Default::default)
}

fn wake() -> &'static tokio::sync::Notify {
    static WAKE: OnceLock<tokio::sync::Notify> = OnceLock::new();
    WAKE.get_or_init(tokio::sync::Notify::new)
}

/// Start keeping copies in step with the server and the open windows.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let client = reqwest::Client::builder().timeout(REQUEST_TIMEOUT).build().unwrap_or_default();
        loop {
            let _ = tokio::time::timeout(RESYNC_EVERY, wake().notified()).await;
            sync(&app, &client).await;
        }
    });
}

/// The server's list or the windows changed: check the copies now.
pub fn changed() {
    wake().notify_one();
}

/// The island feed of `server` connected or dropped (`event` None), or
/// carried `event`. Only the bundled server's pages get copies; its feed
/// connecting or dropping means the pages may have changed unseen.
pub fn feed_changed(server: &crate::servers::ServerId, event: Option<&str>) {
    if *server == crate::servers::ServerId::Bundled && matches!(event, None | Some(AGENT_PAGES_EVENT)) {
        changed();
    }
}

/// The server's event that the list of agent pages changed.
const AGENT_PAGES_EVENT: &str = "preview_agent_pages";

/// An app window is closing. When no copy may run once it is gone, the
/// copies close first, so the app quits as it does without them.
pub fn app_window_closing(app: &AppHandle, label: &str) {
    let windows = app.webview_windows();
    if !copies_allowed(windows.keys().map(String::as_str).filter(|l| *l != label)) {
        close_all(app);
    }
    changed();
}

async fn sync(app: &AppHandle, client: &reqwest::Client) {
    let state: tauri::State<'_, crate::AppState> = app.state();
    let quitting = state.quitting.load(std::sync::atomic::Ordering::SeqCst);
    if quitting || !copies_allowed(app.webview_windows().keys().map(String::as_str)) {
        close_all(app);
        return;
    }
    let Some((base, token)) = crate::servers::endpoint(app, &crate::servers::ServerId::Bundled).await else {
        close_all(app);
        return;
    };
    let base = base.trim_end_matches('/');
    let rows = match list(client, base, token.as_deref()).await {
        Ok(rows) => rows,
        Err(e) => {
            // The server may be restarting: keep what is there until it answers.
            log::debug!("agent pages: could not list pages: {e:#}");
            return;
        }
    };
    let next = wanted(&rows);
    // Windows may have opened while the server answered.
    if copies_allowed(app.webview_windows().keys().map(String::as_str)) {
        apply(app, base, &next);
    } else {
        close_all(app);
    }
}

async fn list(client: &reqwest::Client, base: &str, token: Option<&str>) -> anyhow::Result<Vec<PreviewRow>> {
    let mut request = client.get(format!("{base}/api/preview"));
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    Ok(request.send().await?.error_for_status()?.json::<PreviewList>().await?.previews)
}

/// Open, reload and close copies until they match `next`, from the server at `base`. The lock covers
/// only the bookkeeping: building a window waits for the main thread, which
/// may itself be closing an app window and calling this.
fn apply(app: &AppHandle, base: &str, next: &HashMap<String, String>) {
    let current = || copies().lock().unwrap_or_else(|e| e.into_inner());
    let todo = {
        let mut current = current();
        // A copy whose window went away (closed by the system, crashed) is opened again.
        current.retain(|id, _| app.get_webview_window(&label_of(id)).is_some());
        changes(&current, next)
    };
    for id in &todo.close {
        if let Some(window) = app.get_webview_window(&label_of(id)) {
            let _ = window.destroy();
        }
        current().remove(id);
        log::info!("agent pages: closed the hidden copy of {id}");
    }
    for id in todo.reload.iter().chain(&todo.open) {
        let Ok(url) = tauri::Url::parse(&format!("{base}/agent-page/{id}")) else { continue };
        let loaded = match app.get_webview_window(&label_of(id)) {
            Some(window) => window.navigate(url),
            None => build(app, id, url),
        };
        match loaded {
            Ok(()) => {
                current().insert(id.clone(), next[id].clone());
                log::info!("agent pages: loading {id} in a hidden window");
            }
            Err(e) => log::warn!("agent pages: could not load {id} in a hidden window: {e:#}"),
        }
    }
}

fn close_all(app: &AppHandle) {
    apply(app, "", &HashMap::new());
}

fn build(app: &AppHandle, id: &str, url: tauri::Url) -> tauri::Result<()> {
    let builder = WebviewWindowBuilder::new(app, label_of(id), WebviewUrl::External(url))
        .title("OpenAgentd page")
        .inner_size(PAGE_SIZE.0, PAGE_SIZE.1)
        .position(0.0, 0.0)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .closable(false)
        .skip_taskbar(true)
        .focused(false)
        // The agent uses the page while nothing shows it: the engine would
        // otherwise slow or stop the page's timers.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        // Its own cookies and storage, in memory: apart from the human's.
        .incognito(true)
        .on_navigation(navigation_allowed)
        // Nobody sees this page: it opens no window and saves no file.
        .on_new_window(|_url, _features| tauri::webview::NewWindowResponse::Deny)
        .on_download(|_webview, _event| false);
    #[cfg(target_os = "macos")]
    let builder = builder.transparent(true);
    // Elsewhere hidden as browser views are (unverified: whether the engine
    // slows a hidden page there).
    #[cfg(not(target_os = "macos"))]
    let builder = builder.visible(false);
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    hide_on_screen(app, &window);
    #[cfg(not(target_os = "macos"))]
    let _ = window;
    Ok(())
}

/// macOS slows the timers of a page whose window is ordered out or off the
/// screen (about nine times, measured), so the window stays on screen,
/// transparent, click-through and behind every other window, on every Space,
/// and out of Mission Control and window cycling.
#[cfg(target_os = "macos")]
fn hide_on_screen(app: &AppHandle, window: &tauri::WebviewWindow) {
    let window = window.clone();
    let _ = app.run_on_main_thread(move || {
        use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};
        match window.ns_window() {
            // SAFETY: Tauri hands out the window's live NSWindow, and this
            // runs on the main thread, where AppKit objects may be used.
            Ok(ptr) if !ptr.is_null() => {
                let ns = unsafe { &*(ptr as *const NSWindow) };
                ns.setAlphaValue(0.0);
                ns.setIgnoresMouseEvents(true);
                ns.setExcludedFromWindowsMenu(true);
                ns.setCollectionBehavior(
                    NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::Transient | NSWindowCollectionBehavior::IgnoresCycle,
                );
                ns.orderBack(None);
            }
            _ => log::warn!("agent pages: no native window"),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(id: &str, page: Option<serde_json::Value>) -> PreviewRow {
        PreviewRow { id: id.into(), agent_page: page, agent_load: 1 }
    }

    #[test]
    fn copies_run_while_any_window_keeps_the_app() {
        assert!(copies_allowed(["main"].iter().copied()), "an app window, open or minimized");
        assert!(copies_allowed(["main-2", crate::island::ISLAND_WINDOW].iter().copied()));
        assert!(copies_allowed([crate::island::ISLAND_WINDOW].iter().copied()));
        assert!(copies_allowed([crate::tray_popup::TRAY_POPUP_WINDOW, "agent-page/a"].iter().copied()));
        assert!(!copies_allowed(std::iter::empty()), "nothing keeps the app: closing the last window quits it");
        assert!(!copies_allowed(["agent-page/a"].iter().copied()), "a copy does not keep the app by itself");
    }

    #[test]
    fn only_pages_an_agent_holds_get_a_copy() {
        let rows = vec![
            row("held", Some(serde_json::json!({"kind": "url", "url": "http://localhost:5173"}))),
            row("file", Some(serde_json::json!({"kind": "file", "path": "a.html"}))),
            row("users", None),
            row("null", Some(serde_json::Value::Null)),
        ];
        let wanted = wanted(&rows);
        let mut ids: Vec<&str> = wanted.keys().map(String::as_str).collect();
        ids.sort_unstable();
        assert_eq!(ids, ["file", "held"]);

    }

    #[test]
    fn changes_open_reload_and_close_copies() {
        let copies = |list: &[(&str, &str)]| list.iter().map(|(id, load)| (id.to_string(), load.to_string())).collect::<HashMap<_, _>>();
        let next = copies(&[("b", "phone"), ("c", "")]);
        assert_eq!(
            changes(&copies(&[("a", ""), ("b", "")]), &next),
            Changes { open: vec!["c".into()], reload: vec!["b".into()], close: vec!["a".into()] }
        );
        assert_eq!(changes(&next, &next), Changes::default());
        assert_eq!(changes(&next, &HashMap::new()).close, ["b", "c"]);
    }

    #[test]
    fn a_copy_loads_anew_for_a_size_or_a_dead_page_but_not_for_an_address() {
        let at = |path: &str, device: &str, load: u64| {
            let page = serde_json::json!({"kind": "url", "url": format!("http://localhost:5173{path}"), "device": device});
            wanted(&[PreviewRow { agent_load: load, ..row("a", Some(page)) }])
        };
        let before = at("/login", "phone", 1);
        assert_eq!(at("/pricing", "phone", 1), before, "the agent's open moves the page");
        assert_ne!(at("/login", "tablet", 1), before);
        assert_ne!(at("/login", "phone", 2), before, "the page no longer answered");
    }

    #[test]
    fn a_copy_loads_web_addresses_and_never_the_app() {
        let ok = |s: &str| navigation_allowed(&tauri::Url::parse(s).unwrap());
        assert!(ok("http://127.0.0.1:8783/agent-page/x"), "its host page");
        assert!(ok("http://127.0.0.1:52011/pricing"), "the framed page");
        assert!(ok("https://www.youtube.com/embed/x"), "the page's own embeds");
        assert!(ok("about:blank"));
        assert!(!ok("tauri://localhost/index.html"));
        assert!(!ok("http://tauri.localhost/"));
        assert!(!ok("file:///etc/passwd"));
    }

    #[test]
    fn copies_are_shell_windows_not_app_windows() {
        assert!(crate::window::is_overlay_window("agent-page/x"));
        // The page in a copy may call no app command: no capability names it.
        for file in [
            include_str!("../capabilities/default.json"),
            include_str!("../capabilities/island.json"),
            include_str!("../capabilities/tray.json"),
        ] {
            let capability: serde_json::Value = serde_json::from_str(file).unwrap();
            for pattern in capability["windows"].as_array().unwrap().iter().filter_map(|w| w.as_str()) {
                let matches = match pattern.strip_suffix('*') {
                    Some(prefix) => "agent-page/x".starts_with(prefix),
                    None => pattern == "agent-page/x",
                };
                assert!(!matches, "{pattern} matches a copy");
            }
        }
    }
}
