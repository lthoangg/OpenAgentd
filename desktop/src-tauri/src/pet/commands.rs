//! The pet page's commands about what it shows: its state, where it can be
//! clicked (`pet_fit`), and opening or dismissing its bubbles.

use super::*;

/// The pet's settings and status, read when the page mounts.
#[tauri::command]
pub fn pet_state(window: WebviewWindow, listening: Option<bool>) -> Result<PetView, String> {
    if window.label() != PET_WINDOW {
        return Err("only the pet reads its state".into());
    }
    if listening == Some(true) {
        shared().lock().unwrap().listening = true;
    }
    Ok(view())
}

/// Whether a `pet_fit` needs the pointer read at once instead of at the
/// next poll: it is the first to name a clickable area, a drag started or
/// ended, or the window moved. A walking pet reports its place about ten
/// times a second; that alone waits for the poll (at most [`POLL_FAR`]
/// away, [`POLL_NEAR`] with the pointer close).
pub fn fit_needs_poll(first: bool, was_capture: bool, capture: bool, frame_moved: bool) -> bool {
    first || was_capture != capture || frame_moved
}

/// The page's clickable areas (the pet and its bubbles) in area pixels,
/// whether a drag is under way, and the frame (area pixels) the window
/// should have now: the lane the pet needs, or the whole area while it is
/// dragged. A new frame is applied at once and sent back as `pet-frame`.
#[tauri::command]
pub fn pet_fit(app: AppHandle, window: WebviewWindow, rects: Vec<HitRect>, capture: bool, frame: Option<HitRect>) {
    if window.label() != PET_WINDOW {
        return;
    }
    let next = {
        let mut s = shared().lock().unwrap();
        let (first, was_capture) = (s.hits.is_empty(), s.capture);
        s.hits = rects.into_iter().filter(HitRect::is_valid).take(16).collect();
        s.capture = capture;
        let next = s.strip.filter(|_| frame.is_some()).map(|work| window_frame(frame.as_ref(), &work, capture));
        let next = next.filter(|next| s.window.is_some_and(|now| now != *next)).inspect(|next| s.window = Some(*next));
        (next, fit_needs_poll(first && !s.hits.is_empty(), was_capture, capture, next.is_some()))
    };
    let (next, poll) = next;
    if let Some(next) = next {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = handle.get_webview_window(PET_WINDOW) {
                set_window_frame(&window, next);
            }
            emit_frame(&handle);
        });
    }
    if poll {
        wake().notify_one();
    }
}

/// Open the session a bubble is about, in an app window on its server.
#[tauri::command]
pub fn pet_open(app: AppHandle, window: WebviewWindow, notification_id: String) {
    if window.label() != PET_WINDOW {
        return;
    }
    open_notification(&app, &notification_id);
}

pub(super) fn open_notification(app: &AppHandle, notification_id: &str) {
    // The routes are copied out first: the island's lock is never taken under the pet's.
    let routes: Vec<Route> = shared().lock().unwrap().routes.iter().cloned().collect();
    let Some(route) = bubble_route(&routes, notification_id, crate::island::session_server) else {
        log::warn!("pet: no session for bubble {notification_id}");
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match crate::island::router::open_session(&app, route.server.clone(), &route.session_id, crate::island::router::OpenIn::Existing, true).await {
            Ok(()) => {
                crate::island::mark_session_read(&app, &route.session_id, None);
                crate::island::seen_by_shell(&app, route.server, &route.session_id);
            }
            Err(e) => log::warn!("pet: could not open session: {e:#}"),
        }
    });
}

/// A session's question was answered (an [`id_key`]), here or elsewhere: the
/// page drops its bubble.
pub fn question_answered(app: &AppHandle, key: &str) {
    if !is_enabled() {
        return;
    }
    let _ = app.emit_to(PET_WINDOW, PET_QUESTION_ANSWERED_EVENT, serde_json::json!({ "sessionKey": key }));
}

/// The sessions the dismissed bubbles are about, once each. A question is
/// not one of them: it still waits on the user, so "Later" must not read it away.
pub(super) fn dismissed_sessions(routes: &VecDeque<Route>, notification_ids: &[String]) -> Vec<String> {
    let mut sessions: Vec<String> = Vec::new();
    for id in notification_ids.iter().take(MAX_ROUTES) {
        if let Some(route) = routes.iter().find(|r| &r.notification_id == id && r.kind != "input_needed") {
            if !sessions.iter().any(|s| id_key(s) == id_key(&route.session_id)) {
                sessions.push(route.session_id.clone());
            }
        }
    }
    sessions
}

/// The sessions the dismissed bubbles are about, once each, with their
/// server: each was seen, so its server keeps it off the phone. A question
/// put off with "Later" counts too: it was read, only not answered yet.
pub(super) fn seen_sessions(routes: &VecDeque<Route>, notification_ids: &[String]) -> Vec<(String, ServerId)> {
    let mut sessions: Vec<(String, ServerId)> = Vec::new();
    for id in notification_ids.iter().take(MAX_ROUTES) {
        if let Some(route) = routes.iter().find(|r| &r.notification_id == id) {
            if !sessions.iter().any(|(s, server)| id_key(s) == id_key(&route.session_id) && *server == route.server) {
                sessions.push((route.session_id.clone(), route.server.clone()));
            }
        }
    }
    sessions
}

/// The user dismissed bubbles (×, or Clear Notifications): their sessions
/// are read everywhere, as a dismiss on the island is.
#[tauri::command]
pub fn pet_dismiss(app: AppHandle, window: WebviewWindow, notification_ids: Vec<String>) {
    if window.label() != PET_WINDOW {
        return;
    }
    // Never hold the pet's lock while the island takes its own.
    let (sessions, seen) = {
        let s = shared().lock().unwrap();
        (dismissed_sessions(&s.routes, &notification_ids), seen_sessions(&s.routes, &notification_ids))
    };
    for session_id in sessions {
        crate::island::mark_session_read(&app, &session_id, None);
    }
    for (session_id, server) in seen {
        crate::island::seen_by_shell(&app, server, &session_id);
    }
}

/// A session was read somewhere (an [`id_key`]): the page drops its bubbles
/// about it, except a question still waiting on the user.
pub fn forget_session(app: &AppHandle, key: &str) {
    if !is_enabled() {
        return;
    }
    let _ = app.emit_to(PET_WINDOW, PET_SESSION_READ_EVENT, serde_json::json!({ "sessionKey": key }));
}
