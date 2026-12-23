//! The island's IPC commands: its state and fit, retry and key fixing, the
//! app windows' read and viewing reports, and the island settings.

use super::*;

/// The island's current snapshot, notch geometry and settings, read when it
/// mounts. Only the island may call it.
#[tauri::command]
pub fn island_state(app: AppHandle, window: WebviewWindow) -> Result<IslandView, String> {
    if window.label() != ISLAND_WINDOW {
        return Err("only the island reads its state".into());
    }
    // Sync commands run on the main thread, where AppKit may be read.
    let _ = refresh_geometry(&app);
    let s = shared().lock().unwrap();
    Ok(IslandView { status: s.status.clone(), geometry: s.geometry, settings: s.settings })
}

/// The pill's size and sideways shift (its hit area for clicks and hover),
/// and whether the island has anything to show.
#[tauri::command]
pub fn island_fit(app: AppHandle, window: WebviewWindow, width: f64, height: f64, visible: bool, shift: Option<f64>) {
    if window.label() != ISLAND_WINDOW {
        return;
    }
    {
        let mut s = shared().lock().unwrap();
        s.size = fit_size(width, height);
        s.shift = shift.filter(|value| value.is_finite()).unwrap_or(0.0);
        s.wants_visible = visible;
    }
    schedule_apply(&app);
}

/// A click on a server the island says it can't reach (`server`, its
/// [`ServerId::key`]): try it now, not at the next backoff.
#[tauri::command]
pub fn island_retry(window: WebviewWindow, server: Option<String>) {
    if window.label() == ISLAND_WINDOW {
        retry_now(server.as_deref());
    }
}

/// A click on a server that refused the saved access key. Trying again
/// would be refused again, so the app shows Settings → Local servers, where the
/// key is fixed; saving it there wakes the feed (`servers_changed`).
#[tauri::command]
pub fn island_fix_key(window: WebviewWindow) {
    if window.label() == ISLAND_WINDOW {
        crate::window::emit_frontend_command(window.app_handle(), "settings_connection");
    }
}

/// Open Dashboard in the island's list: the app window shows the Dashboard.
/// A fixed route, so the island still cannot open any other page.
#[tauri::command]
pub fn island_open_dashboard(window: WebviewWindow) {
    if window.label() == ISLAND_WINDOW {
        crate::window::emit_frontend_command(window.app_handle(), "dashboard");
    }
}

/// An app window read a session (its sidebar cleared the unread mark): the
/// island and the other windows clear it too.
#[tauri::command]
pub fn session_read(app: AppHandle, window: WebviewWindow, session_id: String) {
    if crate::window::is_overlay_window(window.label()) || session_id.is_empty() {
        return;
    }
    mark_session_read(&app, &session_id, Some(window.label()));
}

/// An app window reports the session it shows (None: none). Showing it in
/// the focused window reads it, unless the Dashboard or a list covers it.
#[tauri::command]
pub fn island_viewing(app: AppHandle, window: WebviewWindow, session_id: Option<String>, covered: Option<bool>) {
    let label = window.label().to_string();
    if crate::window::is_overlay_window(&label) {
        return;
    }
    crate::window_session::note_session(&label, session_id.as_deref());
    let key = session_id.as_deref().map(id_key);
    let covered = covered.unwrap_or(false);
    {
        let mut s = shared().lock().unwrap();
        match &key {
            Some(key) => s.viewing.insert(label, key.clone()),
            None => s.viewing.remove(&label),
        };
        if covered {
            s.covered.insert(window.label().to_string());
        } else {
            s.covered.remove(window.label());
        }
    }
    if let Some(key) = key.filter(|_| !covered && window.is_focused().unwrap_or(false)) {
        mark_session_read(&app, &key, Some(window.label()));
    }
}

/// The island settings, or None where there is no island (off macOS).
#[tauri::command]
pub fn island_settings() -> Option<IslandSettings> {
    cfg!(target_os = "macos").then(|| shared().lock().unwrap().settings)
}

/// Each followed server's background connection state, by base URL (the
/// builtin by [`crate::servers::BUNDLED_KEY`]), for Settings → Local servers.
/// A saved server that is not followed has no entry.
#[tauri::command]
pub fn app_server_watch_states() -> HashMap<String, WatchState> {
    shared()
        .lock()
        .unwrap()
        .feeds
        .watch_states()
        .into_iter()
        .map(|(server, watch)| (server.key().to_string(), watch))
        .collect()
}

/// Change some island settings and remember them; returns all of them.
#[tauri::command]
pub fn island_update_settings(app: AppHandle, patch: IslandSettingsPatch) -> Result<IslandSettings, String> {
    if !cfg!(target_os = "macos") {
        return Err("The notch status is only available on macOS.".into());
    }
    let current = shared().lock().unwrap().settings;
    let next = current.with(patch);
    crate::config::save_island_settings(&app, &next).map_err(|e| format!("{e:#}"))?;
    shared().lock().unwrap().settings = next;
    if next.enabled != current.enabled {
        wake_feed();
    }
    if !next.show_finished {
        edit_unread(&app, Vec::clear);
    }
    log::info!("island: settings={next:?}");
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        #[cfg(target_os = "macos")]
        if next.enabled {
            if let Err(e) = ensure_island(&handle) {
                log::warn!("island: build failed: {e:#}");
            }
        }
        apply(&handle);
    });
    let _ = app.emit(ISLAND_SETTINGS_EVENT, next);
    Ok(next)
}
