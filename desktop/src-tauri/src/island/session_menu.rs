//! A session row's actions: open it (a click), dismiss a finished one (its
//! ×), and the right-click menu (Open, Open in new window, Dismiss), with
//! errors shown as a dialog.

use super::*;

fn report_island_error(app: &AppHandle, title: &str, error: &anyhow::Error) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    log::warn!("island: {title}: {error:#}");
    app.dialog().message("The session or its server may no longer be available. Try again from OpenAgentd.")
        .title(title)
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}

fn dispatch_session_action(app: &AppHandle, session_id: String, action: SessionAction) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = run_session_action(&app, &session_id, action).await {
            report_island_error(&app, "Could not open or dismiss session", &error);
        }
    });
}

/// "Mark all read" in the island's list: every finished row is read, here,
/// in the pet and in the app windows, and each server is told it was seen
/// (so the phone is not told later). The rows behind "+N more" too: the
/// feed keeps all of them, not only the ones on show.
#[tauri::command]
pub fn island_mark_all_read(app: AppHandle, window: WebviewWindow) {
    if window.label() != ISLAND_WINDOW {
        return;
    }
    let rows: Vec<(String, Option<ServerId>)> =
        shared().lock().unwrap().feeds.unread.iter().map(|u| (u.id.clone(), u.server_id.clone())).collect();
    log::info!("island: marking {} finished sessions read", rows.len());
    for (session_id, server) in rows {
        mark_session_read(&app, &session_id, None);
        if let Some(server) = server {
            seen_by_shell(&app, server, &session_id);
        }
    }
}

/// Called by the app's single menu listener, not a new listener per popup.
pub fn handle_menu_event(app: &AppHandle, id: &str) -> bool {
    let Some((action, session_id)) = menu_selection(id) else {
        return false;
    };
    dispatch_session_action(app, session_id.to_string(), action);
    true
}

/// Open a session the island is showing, in an app window on its server.
#[tauri::command]
pub fn island_open_session(app: AppHandle, window: WebviewWindow, session_id: String) {
    if window.label() == ISLAND_WINDOW {
        dispatch_session_action(&app, session_id, SessionAction::Open);
    }
}

/// The × on a finished row: the session is read, as "Dismiss" in its menu
/// and the pet's ×, so the phone is not told about it later. Only finished
/// rows can be dismissed ([`action_session`]).
#[tauri::command]
pub fn island_dismiss_session(app: AppHandle, window: WebviewWindow, session_id: String) {
    if window.label() == ISLAND_WINDOW {
        dispatch_session_action(&app, session_id, SessionAction::Dismiss);
    }
}

/// Keep the IPC promise pending until native menu tracking ends.
#[tauri::command]
pub async fn island_context_menu(app: AppHandle, window: WebviewWindow, session_id: String, x: f64, y: f64) -> Result<(), String> {
    if window.label() != ISLAND_WINDOW {
        return Err("Only the island can show its session menu.".into());
    }
    if !x.is_finite() || !y.is_finite() || !(0.0..=CANVAS_WIDTH).contains(&x) || !(0.0..=CANVAS_HEIGHT).contains(&y) {
        return Err("Invalid menu position.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let result = show_session_menu(&handle, &window, &session_id, x, y);
            if let Err(error) = &result {
                report_island_error(&handle, "Could not show session menu", error);
            }
            let _ = tx.send(result.map_err(|error| error.to_string()));
        }).map_err(|error| error.to_string())?;
        rx.await.map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, session_id);
        Err("The notch status is only available on macOS.".into())
    }
}

#[cfg(target_os = "macos")]
fn show_session_menu(app: &AppHandle, window: &WebviewWindow, session_id: &str, x: f64, y: f64) -> Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};

    if !window.is_visible()? {
        return Ok(());
    }
    let session = {
        let s = shared().lock().unwrap();
        if s.menu_open {
            return Ok(());
        }
        action_session(&s.status, session_id, SessionAction::Open)?
    };
    let menu = Menu::new(app)?;
    for action in menu_actions(&session) {
        if action == SessionAction::Dismiss {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }
        menu.append(&MenuItem::with_id(app, format!("island:{}:{session_id}", action.key()), action.title(), true, None::<&str>)?)?;
    }
    // AppKit runs a nested loop here: pointer/focus updates must leave the
    // island alone, and no shared-state mutex may be held while tracking.
    shared().lock().unwrap().menu_open = true;
    let result = window.popup_menu_at(&menu, tauri::LogicalPosition::new(x, y));
    shared().lock().unwrap().menu_open = false;
    apply(app);
    result.context("Show session menu")
}
