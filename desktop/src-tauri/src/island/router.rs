//! The session → window router: every way to open a session (the island,
//! the tray, an OS notification, "Open in new window") goes
//! through [`open_session`], which brings forward the window that already
//! shows it.

use anyhow::Result;
use tauri::{AppHandle, Manager};
use std::collections::HashMap;

use super::{id_key, shared};
use crate::servers::ServerId;

/// Where a session opens when no window shows it yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OpenIn {
    /// The server's window: the focused one, the active one, any other.
    Existing,
    /// A window of its own ("Open in new window").
    NewWindow,
}

/// Bring forward the app window that already shows `session_id`, if one
/// does ([`shown_sessions`]). One session lives in one window, so this comes
/// before any other choice.
pub(crate) fn focus_window_showing(app: &AppHandle, session_id: &str) -> bool {
    let key = id_key(session_id);
    let windows = crate::servers::app_window_labels(app);
    let focused = crate::servers::focused_app_window(app);
    // Read before the lock: each read waits on the main thread.
    let paths: Vec<(String, Option<String>)> = windows
        .iter()
        .map(|label| {
            let path = app.get_webview_window(label).and_then(|w| w.url().ok()).map(|url| url.path().to_string());
            (label.clone(), path)
        })
        .collect();
    let label = {
        let s = shared().lock().unwrap();
        let shown = shown_sessions(&s.viewing, &paths);
        crate::servers::window_showing_session(&key, &shown, focused.as_deref(), &windows)
    };
    match label.and_then(|label| app.get_webview_window(&label)) {
        Some(window) => {
            log::info!("open: session={key} is in window={}", window.label());
            crate::window::show_window(&window);
            true
        }
        None => false,
    }
}

/// The session ([`id_key`]) each app window shows: the one in the address it
/// is on (`/<id>`), else the one its page last reported (`viewing`, from
/// [`island_viewing`]: the Dashboard keeps a chat under `/dashboard`). The
/// address is what is on screen; a report can trail it or be lost.
///
/// [`island_viewing`]: super::commands::island_viewing
pub(crate) fn shown_sessions(viewing: &HashMap<String, String>, paths: &[(String, Option<String>)]) -> HashMap<String, String> {
    paths
        .iter()
        .filter_map(|(label, path)| {
            let key = path
                .as_deref()
                .and_then(session_id_from_path)
                .map(|id| id_key(&id))
                .or_else(|| viewing.get(label).cloned())?;
            Some((label.clone(), key))
        })
        .collect()
}

/// Open `session_id` of `server`. The one router behind every way to open a
/// session (the island, the tray, an OS notification, "Open in new
/// window", a session path given to `app_new_window`):
///
/// 1. a window that already shows it comes forward;
/// 2. else, for [`OpenIn::NewWindow`], a new window opens on the server;
/// 3. else the server's window shows it (the focused one, the active one,
///    any other), and with no window on that server (an enabled saved server
///    watched in the background, or its last window just closed) one opens
///    there. Never on another server, where the session is not found.
///
/// `quiet`: a widget (the island) opens it, and the page does not
/// put focus in the composer ([`open_path`], [`open_payload`]).
pub(crate) async fn open_session(app: &AppHandle, server: ServerId, session_id: &str, mode: OpenIn, quiet: bool) -> Result<()> {
    // After a launch at login the windows of the last run come back first,
    // so the one that showed this session is found below.
    crate::window_session::restore_if_pending(app).await;
    if focus_window_showing(app, session_id) {
        return Ok(());
    }
    let path = open_path(session_id, quiet);
    if mode == OpenIn::NewWindow {
        crate::window::create_app_window_on_server(app, server, &path).await?;
        return Ok(());
    }
    let windows = crate::servers::app_window_labels(app);
    let target = crate::servers::window_for_server(
        &server,
        crate::servers::focused_app_window(app).as_deref(),
        crate::servers::active_app_window(app).as_deref(),
        &windows,
        &crate::servers::external_map(app),
    );
    match target.and_then(|label| app.get_webview_window(&label)) {
        Some(target) => {
            log::info!("open: session={} sent to window={}", id_key(session_id), target.label());
            crate::window::show_window(&target);
            // Repeated while the window may still be loading (a reload after
            // a server switch, a window just opened): one emit could land
            // before its listener and the click would open nothing.
            let payload = open_payload(session_id, quiet, crate::window::next_event_id());
            crate::window::emit_while_mounting(app, Some(target.label().to_string()), "desktop-notification-clicked", payload);
        }
        None => {
            crate::window::create_app_window_on_server(app, server, &path).await?;
        }
    }
    Ok(())
}

/// The app path a new window opens `session_id` at; `?quiet=1` asks the page
/// to leave focus alone (`web/src/lib/quiet-open.ts`).
pub(super) fn open_path(session_id: &str, quiet: bool) -> String {
    if quiet {
        format!("/{session_id}?quiet=1")
    } else {
        format!("/{session_id}")
    }
}

/// What a window that switches to `session_id` is sent, with `quiet` only
/// when set. `id` lets the page open it once although it is sent repeatedly.
pub(super) fn open_payload(session_id: &str, quiet: bool, id: u64) -> serde_json::Value {
    let mut payload = serde_json::json!({ "sessionId": session_id, "id": id });
    if quiet {
        payload["quiet"] = serde_json::json!(true);
    }
    payload
}

/// The session id in an app path (`/<id>`, maybe with a query or hash).
pub(crate) fn session_id_from_path(path: &str) -> Option<String> {
    let id = path.trim_start_matches('/').split(['/', '?', '#']).next()?;
    crate::answers::is_id(id).then(|| id.to_string())
}
