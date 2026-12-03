// size-ceiling: 1061 — still holds the bubbles (PetBubble, bubble_from_*, display_title) and the window loop (apply, tick): give the bubbles their own module next
//! The desktop pet (macOS and Windows): a small pixel cat that stands
//! wherever it was dragged on a display (the bottom edge, above the Dock or
//! taskbar, by default), walks left and right at that height, and shows
//! agent notifications in a speech bubble instead of the system banner.
//!
//! The window (`web/pet.html`) is transparent and covers only a lane of the
//! display's work area: the full width, and just the height of what the pet
//! needs now (the pet and its marks, a bubble, a jump, a fall; the whole
//! area while it is dragged). Everywhere else the desktop has no
//! window of ours, so a meeting app's window picker can pick what is behind
//! the pet. The page works in the work area's CSS pixels ("area" pixels) and
//! asks for the frame it needs in `pet_fit`; this module clamps it to the
//! work area and moves the window ([`window_frame`]), then tells the page
//! the frame it got (`pet-frame`), so the page can draw at the right offset.
//! The lane never moves sideways, and the page hides the pet for a moment
//! while the lane's top edge moves, so no frame shows it displaced.
//!
//! Hit areas, the pointer, other windows' ledges and the saved position are
//! all in area pixels, whatever the window's frame is. Clicks pass through
//! the window except over the hit areas the page reports (`pet_fit`): Rust
//! polls the pointer and switches the window's click-through, like the notch
//! island does. The window never takes keyboard focus.
//!
//! Its data comes from the island's server feed (`island.rs`), which runs
//! whenever the app does: the active-session snapshot drives the pet's pose
//! and lists what each waiting session asks ([`PetStatus::waiting`]), and
//! each `desktop_notification` event the feed sees is offered to the pet
//! ([`on_feed_notification`]). It works with every app window closed, and,
//! like the island, never sees the backend token.
//!
//! The pet replaces a system banner only while it is actually on screen
//! ([`claims`]): `show_desktop_notification` asks [`take_banner`] and the
//! feed asks the same question, so a notification shows in exactly one
//! place. Hidden (a full-screen app, OpenAgentd in front with that option
//! off, the screen locked), the banner is used as before.
//!
//! A question stays with the pet until it is answered: "Later" only folds
//! its bubble behind the badge, and the right-click menu lists it first.
//! The page keeps one question bubble per waiting session from the status:
//! it adds one it missed (asked while the pet was hidden, or before the page
//! loaded) and drops one answered anywhere, but keeps those of a server that
//! can't be reached right now ([`PetStatus::held`]).
//! The bubble only tells: a click on it opens the session ([`pet_open`]),
//! where the question is answered.

#![cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::island::{id_key, IslandStatus, SessionState};
use crate::servers::ServerId;
use geometry::{
    edge_fraction, height_fraction, initial_request, leave_room_for_hidden_bar, local_point, near_hits, page_frame, page_size, page_windows, pet_frame, pick_display, pointer_near_pet,
    takes_clicks, window_frame, Area, DisplayInfo, HitRect, PageFrame, PageSize, PageWindow,
};
use menu::PET_SESSION_READ_EVENT;
use settings::{PetMovement, PetPosition, PetSettings, PetSettingsPatch};

mod geometry;
pub mod menu;
pub mod settings;

#[cfg(target_os = "macos")]
#[path = "pet/native_macos.rs"]
mod native;
#[cfg(target_os = "windows")]
#[path = "pet/native_windows.rs"]
mod native;
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
#[path = "pet/native_other.rs"]
mod native;

#[cfg(test)]
#[path = "tests/pet.rs"]
mod tests;

pub const PET_WINDOW: &str = "pet";
/// Settings and agent status, sent to the pet page.
pub const PET_STATE_EVENT: &str = "pet-state";
/// A notification for the pet's bubble.
pub const PET_NOTIFICATION_EVENT: &str = "pet-notification";
/// The pointer near the pet, in the page's CSS pixels, or null once it leaves.
pub const PET_POINTER_EVENT: &str = "pet-pointer";
/// A session's question was answered somewhere: the page drops its bubble.
pub const PET_QUESTION_ANSWERED_EVENT: &str = "pet-question-answered";
/// Other apps' windows the pet can climb, front first, in the page's CSS pixels.
pub const PET_WINDOWS_EVENT: &str = "pet-windows";
/// The window's frame changed: the work area and the window in it (CSS px).
pub const PET_FRAME_EVENT: &str = "pet-frame";
/// The pet settings changed; sent to every window.
pub const PET_SETTINGS_EVENT: &str = "pet-settings-changed";
/// The tray menu item that turns the pet on or off.
pub const MENU_TOGGLE_PET: &str = "toggle_pet";

/// Built this long after launch, so its page load does not compete with
/// the main window's.
const PREWARM_DELAY: Duration = Duration::from_secs(3);
/// Pointer polling: often while it is near the pet, rarely far from it
/// or while the pet is hidden (then only the full-screen state is checked).
const POLL_NEAR: Duration = Duration::from_millis(50);
const POLL_FAR: Duration = Duration::from_millis(250);
const POLL_HIDDEN: Duration = Duration::from_secs(1);
/// How close (logical px from the pet or a bubble) counts as near.
const NEAR: f64 = 200.0;
/// How often the displays are re-read (plugged in, resolution, Dock moved).
const GEOMETRY_EVERY: Duration = Duration::from_secs(2);
/// How often the Dock or taskbar settings (hiding, size, side) are re-read.
const BAR_EVERY: Duration = Duration::from_secs(15);
const MAX_SEEN: usize = 64;
const MAX_ROUTES: usize = 50;
/// How long a question's bubble waits for the server to say what its
/// options are; past it the bubble shows without them, and a click on it
/// opens the session to answer there.
const QUESTION_WAIT: Duration = Duration::from_secs(3);
/// How often the other windows are read while the pet climbs.
const WINDOWS_EVERY: Duration = Duration::from_millis(200);

/// The platforms with a pet. Linux (Wayland) can't place an always-on-top
/// window or let clicks through it.
pub fn supported() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

// ── Decisions ───────────────────────────────────────────────────────────────

/// Whether the pet should be on screen. It always steps aside for a
/// full-screen app or presentation (macOS keeps it off their Spaces).
pub fn should_show(settings: &PetSettings, frontmost: bool, fullscreen: bool) -> bool {
    settings.enabled && (!frontmost || settings.show_when_frontmost) && !fullscreen
}

/// Whether the pet climbs onto other windows, so the page needs them.
pub fn climbs(settings: &PetSettings) -> bool {
    settings.climb && matches!(settings.movement, PetMovement::Playful | PetMovement::Chaotic)
}

/// Whether a notification of `kind` goes to the pet's bubble instead of the
/// system banner: only while the pet is on screen (`visible`).
pub fn claims(settings: &PetSettings, visible: bool, kind: &str) -> bool {
    settings.enabled && visible && settings.bubbles && settings.bubble_kinds.allows(kind)
}

/// How the bubble looks: a question, a failed turn (or a goal that cannot
/// go on), or done. `outcome` is the notification's own word for how the
/// turn ended (see [`crate::island::feeds::Finish`]).
pub fn bubble_tone(kind: &str, outcome: Option<&str>, title: &str) -> &'static str {
    match kind {
        "input_needed" => "input",
        _ => match crate::island::feeds::Finish::of(outcome, title) {
            crate::island::feeds::Finish::Failed | crate::island::feeds::Finish::GoalBlocked => "failed",
            crate::island::feeds::Finish::Done => "done",
        },
    }
}

/// A notification's title in the app's one vocabulary. The backend titles a
/// question "Needs input · web"; every surface (the bubble, the system
/// notification, the lists) says "Needs you".
pub fn display_title(kind: &str, title: &str) -> String {
    match title.strip_prefix("Needs input").filter(|_| kind == "input_needed") {
        Some(rest) => format!("Needs you{rest}"),
        None => title.to_string(),
    }
}

/// How many sessions run and how many wait on the user (the pet's pose),
/// and what each waiting one asks (its question bubble).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetStatus {
    pub running: usize,
    pub needs_input: usize,
    /// The sessions waiting on the user now: the page keeps a question
    /// bubble for each, adding one it missed (it arrived while the pet was
    /// hidden, or before the page loaded) and dropping one answered anywhere.
    pub waiting: Vec<WaitingQuestion>,
    /// Sessions ([`id_key`]s) that waited when their server was last reached;
    /// it can't be now, so their bubbles stay as they are.
    pub held: Vec<String>,
}

/// A session waiting on the user, as its question bubble shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitingQuestion {
    /// The bubble's id: one per session and question.
    pub id: String,
    pub session_id: String,
    pub session_key: String,
    pub title: String,
    pub body: String,
    pub question_id: Option<String>,
}

/// The bubble id of a question the status lists (see [`waiting_route`]).
const WAITING_PREFIX: &str = "waiting:";

pub fn pet_status(status: &IslandStatus) -> PetStatus {
    let count = |state| status.sessions.iter().filter(|s| s.state == state).count();
    let waiting = status
        .sessions
        .iter()
        .filter(|s| s.state == SessionState::NeedsInput)
        .map(|s| {
            let key = id_key(&s.id);
            let title = match s.workspace.as_deref() {
                Some(ws) => format!("Needs you · {ws}"),
                None => "Needs you".to_string(),
            };
            WaitingQuestion {
                id: format!("{WAITING_PREFIX}{key}:{}", s.question_id.as_deref().unwrap_or_default()),
                session_id: s.id.clone(),
                session_key: key,
                title,
                body: s.question.clone().unwrap_or_else(|| s.title.clone()),
                question_id: s.question_id.clone(),
            }
        })
        .collect();
    PetStatus { running: count(SessionState::Running), needs_input: count(SessionState::NeedsInput), waiting, held: status.held.clone() }
}

/// The session key a bubble id from [`PetStatus::waiting`] is about.
fn waiting_route(notification_id: &str) -> Option<&str> {
    notification_id.strip_prefix(WAITING_PREFIX)?.split(':').next().filter(|key| !key.is_empty())
}

/// Where the bubble `notification_id` opens: the route its notification
/// left, else, for a question the status listed (not a notification), the
/// session `session_of` finds for its key.
fn bubble_route(routes: &[Route], notification_id: &str, session_of: impl Fn(&str) -> Option<(String, ServerId)>) -> Option<Route> {
    routes.iter().find(|r| r.notification_id == notification_id).cloned().or_else(|| {
        let (session_id, server) = session_of(waiting_route(notification_id)?)?;
        Some(Route { notification_id: notification_id.to_string(), session_id, server, kind: "input_needed".into() })
    })
}

/// Whether the menu can open the row for `notification_id`: exactly when a
/// click on its bubble would.
fn menu_openable(routes: &[Route], notification_id: &str, session_of: impl Fn(&str) -> Option<(String, ServerId)>) -> bool {
    bubble_route(routes, notification_id, session_of).is_some()
}


/// Move and resize the pet window to `frame` (physical px). Main thread only.
/// Size first: it keeps the window's top-left, and the page hides the pet
/// while the frame changes, so no half-way frame is seen.
fn set_window_frame(window: &WebviewWindow, frame: Area) {
    let _ = window.set_size(tauri::PhysicalSize::new(frame.width, frame.height));
    let _ = window.set_position(tauri::PhysicalPosition::new(frame.x, frame.y));
}

/// What the page is told about its window: the world (the work area) and
/// where the window is in it.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct FrameView {
    pub area: PageSize,
    pub frame: PageFrame,
}

fn frame_view() -> Option<FrameView> {
    let s = shared().lock().unwrap();
    let (work, window) = (s.strip?, s.window?);
    Some(FrameView { area: page_size(&work), frame: page_frame(&window, &work) })
}

/// The window moved or was resized: tell the page where it is now.
fn emit_frame(app: &AppHandle) {
    if let Some(view) = frame_view() {
        let _ = app.emit_to(PET_WINDOW, PET_FRAME_EVENT, view);
    }
}


/// The self-hiding bar's height, as last read off the main thread
/// ([`refresh_hidden_bar`]).
fn hidden_bar() -> &'static Mutex<Option<f64>> {
    static BAR: OnceLock<Mutex<Option<f64>>> = OnceLock::new();
    BAR.get_or_init(|| Mutex::new(None))
}

/// Re-read the Dock or taskbar settings; true when they changed.
async fn refresh_hidden_bar() -> bool {
    let height = tauri::async_runtime::spawn_blocking(native::hidden_bar_height).await.ok().flatten();
    std::mem::replace(&mut *hidden_bar().lock().unwrap(), height) != height
}

/// Remember a key in a capped list; false when it was already there.
fn remember(seen: &mut VecDeque<String>, key: &str, cap: usize) -> bool {
    if seen.iter().any(|k| k == key) {
        return false;
    }
    if seen.len() >= cap {
        seen.pop_front();
    }
    seen.push_back(key.to_string());
    true
}

// ── Shared state ────────────────────────────────────────────────────────────

/// Where a bubble's session lives, to open it on a click.
#[derive(Clone, Debug)]
struct Route {
    notification_id: String,
    session_id: String,
    server: ServerId,
    /// The notification's kind: a question is never read away by a dismiss.
    kind: String,
}

struct Shared {
    settings: PetSettings,
    /// Windows: a full-screen app or a presentation is in front.
    fullscreen: bool,
    /// macOS: the window is not visible on the current Space (a full-screen
    /// app, the lock screen), although it was shown.
    occluded: bool,
    /// The window is ordered on screen.
    shown: bool,
    strip: Option<Area>,
    /// The window's frame on screen (physical px): a lane of `strip`.
    window: Option<Area>,
    hits: Vec<HitRect>,
    /// A drag is under way: keep taking clicks wherever the pointer is.
    capture: bool,
    /// The window takes clicks now.
    taking_clicks: bool,
    /// The pointer near the pet as last sent to the page, rounded.
    pointer: Option<(i32, i32)>,
    /// Other windows as last sent to the page, and when they were read.
    windows: Vec<PageWindow>,
    windows_read: Option<Instant>,
    status: PetStatus,
    seen: VecDeque<String>,
    routes: VecDeque<Route>,
}

fn shared() -> &'static Mutex<Shared> {
    static SHARED: OnceLock<Mutex<Shared>> = OnceLock::new();
    SHARED.get_or_init(|| {
        Mutex::new(Shared {
            settings: PetSettings::default(),
            fullscreen: false,
            occluded: false,
            shown: false,
            strip: None,
            window: None,
            hits: Vec::new(),
            capture: false,
            taking_clicks: false,
            pointer: None,
            windows: Vec::new(),
            windows_read: None,
            status: PetStatus::default(),
            seen: VecDeque::new(),
            routes: VecDeque::new(),
        })
    })
}

/// Wakes the pointer watch when the pet is switched on.
fn wake() -> &'static tokio::sync::Notify {
    static WAKE: OnceLock<tokio::sync::Notify> = OnceLock::new();
    WAKE.get_or_init(tokio::sync::Notify::new)
}

pub fn is_enabled() -> bool {
    supported() && shared().lock().unwrap().settings.enabled
}

/// An app window asks for a system banner: when the pet is on screen and
/// handles this kind, it shows the bubble instead (once, whether this or
/// its own feed gets there first) and the banner is skipped. True when the
/// pet took it.
pub fn take_banner(app: &AppHandle, window_label: &str, bubble: PetBubble) -> bool {
    if !supported() {
        return false;
    }
    let server = crate::servers::window_server(window_label, &crate::servers::external_map(app));
    offer(app, &server, bubble)
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

/// Load the settings and, when the pet is on, show it shortly after launch.
pub fn start(app: &AppHandle) {
    if !supported() {
        return;
    }
    let settings = crate::config::load_pet_settings(app);
    let enabled = settings.enabled;
    shared().lock().unwrap().settings = settings;
    tauri::async_runtime::spawn(run_watch(app.clone()));
    if enabled {
        crate::island::stream::wake_feed();
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(PREWARM_DELAY).await;
            refresh(&app);
        });
    }
}

/// Re-decide whether and where the pet shows, on the main thread.
pub fn refresh(app: &AppHandle) {
    if !supported() {
        return;
    }
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || apply(&handle));
}

/// The pet window, built on first use. Main thread only.
fn ensure_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(PET_WINDOW) {
        return Ok(window);
    }
    let window = tauri::WebviewWindowBuilder::new(app, PET_WINDOW, tauri::WebviewUrl::App("pet.html".into()))
        .title("OpenAgentd pet")
        .inner_size(800.0, 600.0)
        .visible(false)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        // Never take keyboard focus from the app the user is typing in, but
        // let the first click on the pet or a bubble count as a click.
        .focusable(false)
        .focused(false)
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .build()?;
    let _ = window.set_ignore_cursor_events(true);
    log::info!("pet: window built");
    Ok(window)
}

fn displays(app: &AppHandle) -> Vec<DisplayInfo> {
    let info = |m: &tauri::Monitor| DisplayInfo {
        name: m.name().cloned().unwrap_or_default(),
        work: Area {
            x: m.work_area().position.x,
            y: m.work_area().position.y,
            width: m.work_area().size.width,
            height: m.work_area().size.height,
            scale: m.scale_factor(),
        },
        bottom: m.position().y + m.size().height as i32,
    };
    let primary = app.primary_monitor().ok().flatten().map(|m| info(&m));
    let mut list: Vec<DisplayInfo> = primary.iter().cloned().collect();
    for monitor in app.available_monitors().unwrap_or_default() {
        let display = info(&monitor);
        if !list.contains(&display) {
            list.push(display);
        }
    }
    list
}

/// Show, place, or hide the pet to match the shared state. Main thread only.
fn apply(app: &AppHandle) {
    // Read before taking the pet's lock: never hold both.
    let frontmost = crate::island::app_frontmost();
    let (show, settings) = {
        let s = shared().lock().unwrap();
        (should_show(&s.settings, frontmost, s.fullscreen), s.settings.clone())
    };
    if !show || !supported() {
        let was_shown = {
            let mut s = shared().lock().unwrap();
            s.strip = None;
            s.window = None;
            s.taking_clicks = false;
            std::mem::replace(&mut s.shown, false)
        };
        if let Some(window) = app.get_webview_window(PET_WINDOW) {
            let _ = window.hide();
            let _ = window.set_ignore_cursor_events(true);
        }
        if was_shown {
            log::info!("pet: hidden");
            emit_state(app);
        }
        return;
    }
    let window = match ensure_window(app) {
        Ok(window) => window,
        Err(e) => {
            log::warn!("pet: build failed: {e:#}");
            return;
        }
    };
    native::configure(&window);
    let list = displays(app);
    let Some(display) = pick_display(&list, settings.position.as_ref().map(|p| p.display.as_str())) else {
        return;
    };
    let bar = *hidden_bar().lock().unwrap();
    let frame = pet_frame(leave_room_for_hidden_bar(display.work, display.bottom, bar));
    let lane = window_frame(Some(&initial_request(settings.position.as_ref(), settings.size, &frame)), &frame, false);
    let (moved, was_shown) = {
        let mut s = shared().lock().unwrap();
        let moved = s.strip.replace(frame) != Some(frame);
        if moved {
            s.window = Some(lane);
        }
        (moved, s.shown)
    };
    if moved {
        set_window_frame(&window, lane);
    }
    if !was_shown {
        native::show(&window);
        let _ = window.set_ignore_cursor_events(true);
        {
            let mut s = shared().lock().unwrap();
            s.shown = true;
            s.occluded = false;
            s.taking_clicks = false;
        }
        log::info!("pet: shown on {:?} {}x{} (window {}x{})", display.name, frame.width, frame.height, lane.width, lane.height);
        wake().notify_one();
    }
    if moved || !was_shown {
        emit_state(app);
    }
}

/// Poll the pointer (click-through), the full-screen state and the
/// displays while the pet is on.
async fn run_watch(app: AppHandle) {
    let mut last_geometry = Instant::now();
    let mut last_bar: Option<Instant> = None;
    loop {
        if !is_enabled() {
            wake().notified().await;
            continue;
        }
        // The Dock or taskbar settings are read off the main thread, now
        // and then; a change re-places the pet at once.
        let bar_changed = if last_bar.map_or(true, |at| at.elapsed() >= BAR_EVERY) {
            last_bar = Some(Instant::now());
            refresh_hidden_bar().await
        } else {
            false
        };
        let geometry_due = bar_changed || last_geometry.elapsed() >= GEOMETRY_EVERY;
        if geometry_due {
            last_geometry = Instant::now();
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let _ = tx.send(tick(&handle, geometry_due));
        });
        let interval = rx.await.unwrap_or(POLL_HIDDEN);
        let _ = tokio::time::timeout(interval, wake().notified()).await;
    }
}

/// One poll. Main thread only. Returns how long until the next.
fn tick(app: &AppHandle, geometry_due: bool) -> Duration {
    // Full-screen apps (Windows; macOS hides the window from their Space).
    if geometry_due || !shared().lock().unwrap().shown {
        let fullscreen = native::fullscreen_app_in_front();
        let changed = {
            let mut s = shared().lock().unwrap();
            std::mem::replace(&mut s.fullscreen, fullscreen) != fullscreen
        };
        if changed || geometry_due {
            apply(app);
        }
    }
    let Some(window) = app.get_webview_window(PET_WINDOW) else {
        return POLL_HIDDEN;
    };
    let (strip, hits, capture, taking) = {
        let s = shared().lock().unwrap();
        if !s.shown {
            return POLL_HIDDEN;
        }
        (s.strip, s.hits.clone(), s.capture, s.taking_clicks)
    };
    let Some(strip) = strip else {
        return POLL_HIDDEN;
    };
    let occluded = !native::on_screen(&window);
    let point = app.cursor_position().ok().map(|p| local_point(&strip, p.x, p.y));
    let take = takes_clicks(&hits, capture, point);
    if take != taking {
        let _ = window.set_ignore_cursor_events(!take);
    }
    let near = pointer_near_pet(&hits, point);
    let rounded = near.map(|(x, y)| (x.round() as i32, y.round() as i32));
    let pointer_moved = {
        let mut s = shared().lock().unwrap();
        s.taking_clicks = take;
        s.occluded = occluded;
        std::mem::replace(&mut s.pointer, rounded) != rounded
    };
    if pointer_moved {
        let payload = near.map(|(x, y)| serde_json::json!({ "x": x, "y": y }));
        let _ = app.emit_to(PET_WINDOW, PET_POINTER_EVENT, payload);
    }
    send_windows(app, &strip);
    if near_hits(&hits, capture, point) {
        POLL_NEAR
    } else {
        POLL_FAR
    }
}

// ── Feed ────────────────────────────────────────────────────────────────────

/// Send the page the other apps' windows while the pet climbs (at most
/// every [`WINDOWS_EVERY`], and only when they changed), or an empty list
/// once it stops. Main thread only.
fn send_windows(app: &AppHandle, strip: &Area) {
    let (climbing, due) = {
        let s = shared().lock().unwrap();
        (climbs(&s.settings), s.windows_read.map_or(true, |at| at.elapsed() >= WINDOWS_EVERY))
    };
    let next = if climbing {
        if !due {
            return;
        }
        page_windows(&native::other_windows(strip.scale), strip)
    } else {
        Vec::new()
    };
    let changed = {
        let mut s = shared().lock().unwrap();
        s.windows_read = climbing.then(Instant::now);
        if s.windows == next {
            false
        } else {
            s.windows = next.clone();
            true
        }
    };
    if changed {
        let _ = app.emit_to(PET_WINDOW, PET_WINDOWS_EVENT, next);
    }
}

/// The pet's view of the agents, as the page reads it.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetView {
    settings: PetSettings,
    status: PetStatus,
    shown: bool,
    /// The world the page draws in (the work area) and the window's frame in
    /// it, in CSS px; absent until the window is placed.
    area: Option<PageSize>,
    frame: Option<PageFrame>,
}

fn view() -> PetView {
    let s = shared().lock().unwrap();
    let frames = s.strip.zip(s.window).map(|(work, window)| (page_size(&work), page_frame(&window, &work)));
    PetView { settings: s.settings.clone(), status: s.status.clone(), shown: s.shown, area: frames.map(|f| f.0), frame: frames.map(|f| f.1) }
}

fn emit_state(app: &AppHandle) {
    let _ = app.emit_to(PET_WINDOW, PET_STATE_EVENT, view());
}

/// The island's snapshot changed: update the pet's pose.
pub fn status_changed(app: &AppHandle, status: &IslandStatus) {
    let next = pet_status(status);
    let changed = {
        let mut s = shared().lock().unwrap();
        s.settings.enabled && s.status != next && {
            s.status = next;
            true
        }
    };
    if changed {
        emit_state(app);
    }
}

/// What the page shows in a bubble.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PetBubble {
    pub id: String,
    pub kind: String,
    pub tone: &'static str,
    pub session_id: Option<String>,
    pub title: String,
    pub body: String,
    /// A question's id, once the server has said it (see [`with_question`]).
    pub question_id: Option<String>,
}

/// The bubble for a `desktop_notification` event, if it is one.
pub fn bubble_from_event(data: &str) -> Option<PetBubble> {
    let v: serde_json::Value = serde_json::from_str(data).ok()?;
    let id = v["notification_id"].as_str()?.to_string();
    let kind = v["kind"].as_str()?.to_string();
    let title = display_title(&kind, v["title"].as_str()?);
    let body = v["body"].as_str().unwrap_or_default().to_string();
    let session_id = v["session_id"].as_str().map(str::to_string);
    Some(PetBubble { tone: bubble_tone(&kind, v["outcome"].as_str(), &title), id, kind, session_id, title, body, question_id: None })
}

/// The feed saw a notification on `server`: show it in the bubble when the
/// pet takes it.
pub fn on_feed_notification(app: &AppHandle, server: &ServerId, data: &str) {
    if let Some(bubble) = bubble_from_event(data) {
        offer(app, server, bubble);
    }
}

/// Show `bubble` when the pet takes its kind right now. True when the pet
/// took it: shown now, shown already (the feed and the app window both
/// offer each notification), or about the session on screen, which needs
/// neither a bubble nor a banner.
fn offer(app: &AppHandle, server: &ServerId, bubble: PetBubble) -> bool {
    let viewed = crate::island::viewed_session(app);
    {
        let mut s = shared().lock().unwrap();
        if !claims(&s.settings, s.shown && !s.occluded, &bubble.kind) {
            return false;
        }
        // A server reached through two URLs sends it twice, too.
        if !remember(&mut s.seen, &bubble.id, MAX_SEEN) {
            return true;
        }
        if bubble.session_id.as_deref().map(id_key).is_some_and(|key| viewed.as_deref() == Some(key.as_str())) {
            return true;
        }
        if let Some(session_id) = bubble.session_id.clone() {
            evict_route(&mut s.routes);
            s.routes.push_back(Route { notification_id: bubble.id.clone(), session_id, server: server.clone(), kind: bubble.kind.clone() });
        }
    }
    log::info!("pet: bubble kind={} tone={}", bubble.kind, bubble.tone);
    if bubble.kind == "input_needed" && bubble.session_id.is_some() {
        // The notification only says what was asked; the options and the id
        // to answer come from the server.
        let (app, server) = (app.clone(), server.clone());
        tauri::async_runtime::spawn(async move {
            let bubble = with_question(&app, &server, bubble).await;
            let _ = app.emit_to(PET_WINDOW, PET_NOTIFICATION_EVENT, bubble);
        });
    } else {
        let _ = app.emit_to(PET_WINDOW, PET_NOTIFICATION_EVENT, bubble);
    }
    true
}

/// Make room for a route at the cap: the oldest finished turn or reminder
/// goes first, so a question still shown keeps its way to its session.
fn evict_route(routes: &mut VecDeque<Route>) {
    if routes.len() < MAX_ROUTES {
        return;
    }
    match routes.iter().position(|r| r.kind != "input_needed") {
        Some(index) => {
            routes.remove(index);
        }
        None => {
            routes.pop_front();
        }
    }
}

/// `bubble` with the options and the id of the question its session holds.
/// Best effort: without them the bubble only opens its session.
async fn with_question(app: &AppHandle, server: &ServerId, bubble: PetBubble) -> PetBubble {
    let Some(session_id) = bubble.session_id.clone() else {
        return bubble;
    };
    match tokio::time::timeout(QUESTION_WAIT, crate::answers::fetch_question(app, server, &session_id)).await {
        Ok(Ok(Some(question))) => with_open_question(bubble, &question),
        Ok(Ok(None)) => bubble,
        Ok(Err(e)) => {
            log::debug!("pet: could not read the question of {session_id}: {e:#}");
            bubble
        }
        Err(_) => bubble,
    }
}

/// `bubble` carrying what `question` says: its id. The notification's own
/// body stays unless it was empty.
pub fn with_open_question(mut bubble: PetBubble, question: &crate::answers::OpenQuestion) -> PetBubble {
    bubble.question_id = Some(question.id.clone());
    if bubble.body.trim().is_empty() {
        bubble.body = question.text().unwrap_or_default().to_string();
    }
    bubble
}

/// A bubble for a notification an app window asked to show. `outcome` is
/// the event's, passed on by the window.
pub fn bubble_from_request(kind: &str, notification_id: Option<&str>, session_id: Option<&str>, title: &str, body: &str, outcome: Option<&str>) -> PetBubble {
    PetBubble {
        // Backend notifications always carry an id; without one, the text
        // stands in so a repeat is still shown once.
        id: notification_id.map(str::to_string).unwrap_or_else(|| format!("{kind}\n{title}\n{body}")),
        kind: kind.to_string(),
        tone: bubble_tone(kind, outcome, title),
        session_id: session_id.map(str::to_string),
        title: display_title(kind, title),
        body: body.to_string(),
        question_id: None,
    }
}

// ── Commands ────────────────────────────────────────────────────────────────

/// The pet's settings and status, read when the page mounts.
#[tauri::command]
pub fn pet_state(window: WebviewWindow) -> Result<PetView, String> {
    if window.label() != PET_WINDOW {
        return Err("only the pet reads its state".into());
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

fn open_notification(app: &AppHandle, notification_id: &str) {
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
fn dismissed_sessions(routes: &VecDeque<Route>, notification_ids: &[String]) -> Vec<String> {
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
fn seen_sessions(routes: &VecDeque<Route>, notification_ids: &[String]) -> Vec<(String, ServerId)> {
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

// ── Right-click menu ────────────────────────────────────────────────────────

/// The pet was dropped with its left edge at `x` and its feet at `y` (CSS
/// pixels in the window). Dropped over another display, it moves there.
#[tauri::command]
pub fn pet_drag_end(app: AppHandle, window: WebviewWindow, x: f64, y: f64) {
    if window.label() != PET_WINDOW {
        return;
    }
    let Some(strip) = shared().lock().unwrap().strip else {
        return;
    };
    let list = displays(&app);
    let cursor = app.cursor_position().ok();
    let current = shared().lock().unwrap().settings.position.as_ref().map(|p| p.display.clone());
    let here = pick_display(&list, current.as_deref()).map(|d| d.name.clone());
    let dropped_on = cursor.and_then(|c| list.iter().find(|d| d.work.contains(c.x, c.y)).map(|d| (d.clone(), c)));
    let position = match dropped_on {
        Some((display, c)) if Some(&display.name) != here.as_ref() => PetPosition {
            x: edge_fraction(c.x - f64::from(display.work.x), f64::from(display.work.width)),
            y: height_fraction(c.y - f64::from(display.work.y), f64::from(display.work.height)),
            display: display.name,
        },
        _ => PetPosition {
            display: here.unwrap_or_default(),
            x: edge_fraction(x, f64::from(strip.width) / strip.scale),
            y: height_fraction(y, f64::from(strip.height) / strip.scale),
        },
    };
    let settings = {
        let mut s = shared().lock().unwrap();
        s.capture = false;
        s.settings.position = Some(position);
        s.settings.clone()
    };
    if let Err(e) = crate::config::save_pet_settings(&app, &settings) {
        log::warn!("pet: could not save its position: {e:#}");
    }
    apply(&app);
    emit_state(&app);
}

/// The pet settings, or None where there is no pet (Linux).
#[tauri::command]
pub fn pet_settings() -> Option<PetSettings> {
    supported().then(|| shared().lock().unwrap().settings.clone())
}

/// Change some pet settings and remember them; returns all of them.
#[tauri::command]
pub fn pet_update_settings(app: AppHandle, patch: PetSettingsPatch) -> Result<PetSettings, String> {
    update_settings(&app, patch).map_err(|e| format!("{e:#}"))
}

fn update_settings(app: &AppHandle, patch: PetSettingsPatch) -> Result<PetSettings> {
    anyhow::ensure!(supported(), "The desktop pet is only available on macOS and Windows.");
    let current = shared().lock().unwrap().settings.clone();
    let next = current.clone().with(patch);
    crate::config::save_pet_settings(app, &next).context("save pet settings")?;
    shared().lock().unwrap().settings = next.clone();
    if next.enabled != current.enabled {
        crate::island::stream::wake_feed();
        wake().notify_waiters();
        if !next.enabled {
            let mut s = shared().lock().unwrap();
            s.status = PetStatus::default();
            s.routes.clear();
        } else {
            // The feed only says what changes: start from where it stands.
            let status = pet_status(&crate::island::current_status());
            shared().lock().unwrap().status = status;
        }
    }
    log::info!("pet: settings={next:?}");
    refresh(app);
    emit_state(app);
    let _ = app.emit(PET_SETTINGS_EVENT, &next);
    crate::menu::update_tray_pet(app, next.enabled);
    Ok(next)
}

/// The tray's "Desktop Pet" item.
pub fn toggle(app: &AppHandle) {
    let enabled = shared().lock().unwrap().settings.enabled;
    let patch = PetSettingsPatch { enabled: Some(!enabled), ..PetSettingsPatch::default() };
    if let Err(e) = update_settings(app, patch) {
        log::warn!("pet: toggle failed: {e:#}");
    }
}
