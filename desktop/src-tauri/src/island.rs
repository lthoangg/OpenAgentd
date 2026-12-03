// size-ceiling: 1260 — still holds the session router, answering and the IPC commands: give them island/router.rs and island/commands.rs
//! Agent status island in the MacBook notch (macOS).
//!
//! A borderless black webview (`web/island.html`) sits over the notch, or
//! hangs from the middle of the menu bar on a Mac without one. It shows
//! whether any session is running or waiting on the user, and the sessions
//! that finished since you last looked at them (unread).
//!
//! It covers the builtin while it runs and every server an app window is on
//! (`servers::followed_servers`): windows can each be on a different server,
//! and a session waiting on you matters whichever window it is in. A saved
//! server no window is on is
//! followed only when the user enabled it (Settings → Connection), so its
//! sessions show with no window open, and a click opens a window on it.
//! With more than one server, each row names its server.
//!
//! The island never sees the backend credentials. The Rust process follows
//! each server's global event stream and treats each turn event only as a
//! signal to refetch `GET /api/agent/sessions?active=true`. That list is the
//! source of truth: every top-level session that is running or waiting on
//! the user, the same data the sidebar's "Needs you" list uses. A lead whose
//! turn ended while its subagents (or another workspace) still work for it
//! is listed with `background_work` and counts as running: its work is not
//! finished until their reports have run it again. The island gets a
//! snapshot of all servers over IPC (`island-status`).
//!
//! The window is a fixed transparent canvas over the notch, so the pill can
//! morph inside it with CSS (window resizes can't be animated smoothly). The
//! webview reports the pill's size and whether it has anything to show
//! (`island_fit`); Rust decides whether the canvas is up (the feature is on,
//! the webview has something to show, and OpenAgentd is not frontmost unless
//! the user opted in).
//!
//! WebKit tracks the mouse only in the key window (with overlay scrollbars,
//! the trackpad default), and the island never becomes key so it cannot take
//! focus. So while the canvas is up, Rust polls the pointer: inside the pill
//! the canvas takes clicks and the webview gets the position
//! (`island-pointer`, for hover); outside it, clicks pass through to the
//! menu bar.
//!
//! Unread is the shell's own: a session whose turn completed or failed is
//! kept until you open it. App windows report the session they show
//! (`island_viewing`), so one finishing on screen in the focused window is
//! never unread, and focusing a window clears the one it shows. A turn the
//! user stopped, a background idle compaction, or a turn only agents worked
//! in (`quiet`: another workspace's request) has nothing new to read, the
//! same rules as the sidebar's unread mark. A turn that ends before any list
//! saw it (a failure within moments) is unread from its notification. A
//! session only finishes on its own server: a server that can't be reached
//! shows no rows, but its last list is kept so what finished meanwhile is
//! reported once it is back; one that is no longer followed (its last
//! window closed) drops out, unread rows and all, without reporting anything.
//! A session another workspace's send started is left out while its sender
//! is listed (the sidebar nests it there), unless it waits on the user.
//! Clicking a row opens it in a window on its server, or focuses the window
//! that already shows it: [`open_session`] is the one router every path
//! that opens a session goes through (this island, the pet, the tray, an OS
//! notification, "Open in new window"), so a session is in one window.
//!
//! Reading is shared: opening or dismissing a session here, on the desktop
//! pet, or in an app window goes through [`mark_session_read`], which clears
//! it from this list, drops the pet's bubbles about it, and tells the other
//! app windows (`session-read`) so their sidebars clear its unread mark.
//!
//! A session waiting on the user carries the question the server holds for
//! it. The row only shows it: a click opens the session, where it is
//! answered. An OS notification can still answer one plain single-choice
//! question in place (`crate::answers`, [`answer_question`]); after an answer
//! the row clears at once and the next refetch confirms it.
//!
//! A session working toward a goal shows how far it has got (the list's
//! `goal_turns_used` / `goal_max_turns`), and when its last turn ends the row
//! says what became of the goal, from the `goal` the finishing turn's
//! `desktop_notification` carries, so the notch and the notification agree.
//!
//! The feed runs on every desktop platform, island or not: the tray's
//! "Needs you" list and mark read it too.

#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

pub(crate) mod feeds;
mod geometry;
#[cfg(target_os = "macos")]
mod native;
pub(crate) mod stream;

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

use crate::servers::ServerId;
use feeds::{Asked, Feeds, WatchState};
#[cfg(target_os = "macos")]
use geometry::{canvas_point, display_changed, island_frame, notch_geometry, pick_screen, pill_frame, pointer_poll_interval};
use geometry::{fit_size, NotchGeometry, PointerPayload, Rect, ScreenInfo, CANVAS_HEIGHT, CANVAS_WIDTH, FALLBACK_MENU_BAR_HEIGHT, FALLBACK_PILL_WIDTH};
use stream::{feed_wake, refresh_saved, request_refresh, run_feed, wake_feed};

pub const ISLAND_WINDOW: &str = "island";
/// Snapshot of the active sessions, sent to the island webview.
pub const ISLAND_STATUS_EVENT: &str = "island-status";
/// The notch (or menu bar) geometry changed, e.g. a display was plugged in.
pub const ISLAND_GEOMETRY_EVENT: &str = "island-geometry";
/// Where the pointer is over the canvas, while it is over the pill.
pub const ISLAND_POINTER_EVENT: &str = "island-pointer";
/// The island settings changed; sent to every window.
pub const ISLAND_SETTINGS_EVENT: &str = "island-settings-changed";
/// A session was read somewhere (an app window, the island, the pet); sent
/// to the app windows that did not read it, to clear their unread mark.
pub const SESSION_READ_EVENT: &str = "session-read";

/// Window focus moves in two steps (old window loses it, new one gains it);
/// decide whether the app is frontmost once it has settled.
const FOCUS_SETTLE: Duration = Duration::from_millis(150);
/// Built this long after launch, so its page load does not compete with
/// the main window's.
const PREWARM_DELAY: Duration = Duration::from_secs(3);
/// How often the shown island checks that it is still on the right display
/// ([`display_changed`]).
const DISPLAY_CHECK: Duration = Duration::from_secs(2);

// ── Settings ────────────────────────────────────────────────────────────────

/// What the user chose in Settings → Desktop (`desktop-island.json`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct IslandSettings {
    pub enabled: bool,
    /// Also show while an OpenAgentd window is in front.
    pub show_when_frontmost: bool,
    /// Keep finished sessions ("Done" / "Failed") until they are opened.
    pub show_finished: bool,
    /// Open the list when the pointer rests on the pill. Off by default: the
    /// pill opens when clicked, so a 400 px black panel never lands over the
    /// menu bar or the window beneath it on a stray hover.
    pub expand_on_hover: bool,
}

impl Default for IslandSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            show_when_frontmost: false,
            show_finished: true,
            expand_on_hover: false,
        }
    }
}

/// A partial update; absent fields keep their value.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandSettingsPatch {
    pub enabled: Option<bool>,
    pub show_when_frontmost: Option<bool>,
    pub show_finished: Option<bool>,
    pub expand_on_hover: Option<bool>,
}

impl IslandSettings {
    pub fn with(self, patch: IslandSettingsPatch) -> Self {
        Self {
            enabled: patch.enabled.unwrap_or(self.enabled),
            show_when_frontmost: patch.show_when_frontmost.unwrap_or(self.show_when_frontmost),
            show_finished: patch.show_finished.unwrap_or(self.show_finished),
            expand_on_hover: patch.expand_on_hover.unwrap_or(self.expand_on_hover),
        }
    }
}

// ── Snapshot model ──────────────────────────────────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    Running,
    NeedsInput,
    /// Finished, not opened yet.
    Done,
    /// Failed, not opened yet.
    Failed,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandSession {
    pub id: String,
    pub title: String,
    /// Last path component of the session's workspace.
    pub workspace: Option<String>,
    pub state: SessionState,
    /// What the agent asked, while it waits on the user.
    pub question: Option<String>,
    /// The server's name, when the island follows more than one.
    pub server: Option<String>,
    /// The server the session lives on.
    #[serde(skip)]
    pub server_id: Option<ServerId>,
    /// The session's goal: its progress while it runs, what became of it
    /// once its last turn ended.
    pub goal: Option<IslandGoal>,
    /// The open question's id, while the session waits on the user.
    pub question_id: Option<String>,
    /// The session another workspace's send started it from (its id), if one did.
    #[serde(skip)]
    pub sent_from: Option<String>,
    /// On a finished row: which finish this is, so a new one is never
    /// mistaken for one put off with "Later".
    #[serde(rename = "finishedSeq", skip_serializing_if = "Option::is_none")]
    pub finished_seq: Option<u64>,
}

/// A session's goal, as the island shows it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum IslandGoal {
    /// Working: the turn it is on, of its limit.
    Active {
        turn: i64,
        #[serde(rename = "maxTurns")]
        max_turns: i64,
    },
    Achieved,
    Paused,
    Blocked,
}

impl IslandGoal {
    /// What became of a goal, from a notification's `goal`.
    fn outcome(goal: &str) -> Option<Self> {
        match goal {
            "achieved" => Some(Self::Achieved),
            "paused" => Some(Self::Paused),
            "blocked" => Some(Self::Blocked),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandStatus {
    /// Bumped on every change, so the webview can drop a stale snapshot.
    pub seq: u64,
    /// Waiting-on-the-user sessions first.
    pub sessions: Vec<IslandSession>,
    /// Finished sessions not opened yet, newest first.
    pub unread: Vec<IslandSession>,
    /// Servers that dropped off after being followed, or refuse the key.
    pub unreachable: Vec<UnreachableServer>,
    /// Sessions ([`id_key`]s) that waited on the user when their server was
    /// last reached: it can't be now, so whether they still wait is unknown.
    /// For the pet, which keeps their questions meanwhile.
    #[serde(skip)]
    pub held: Vec<String>,
}

/// A followed server the shell can't talk to: its rows are gone, and the
/// island says so instead of showing nothing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnreachableServer {
    /// [`ServerId::key`].
    pub id: String,
    /// What rows call it.
    pub name: String,
    /// `unreachable` or `key_rejected`.
    pub reason: &'static str,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SessionAction {
    Open,
    NewWindow,
    Dismiss,
}

impl SessionAction {
    fn key(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::NewWindow => "new-window",
            Self::Dismiss => "dismiss",
        }
    }

    fn title(self) -> &'static str {
        match self {
            Self::Open => "Open",
            Self::NewWindow => "Open in new window",
            Self::Dismiss => "Dismiss",
        }
    }
}

fn menu_actions(session: &IslandSession) -> Vec<SessionAction> {
    let mut actions = vec![SessionAction::Open, SessionAction::NewWindow];
    if matches!(session.state, SessionState::Done | SessionState::Failed) {
        actions.push(SessionAction::Dismiss);
    }
    actions
}

fn action_session(status: &IslandStatus, session_id: &str, action: SessionAction) -> Result<IslandSession> {
    let session = status.sessions.iter().chain(&status.unread).find(|s| s.id == session_id)
        .context("This session is no longer shown in the notch.")?;
    if session.server_id.is_none() {
        bail!("The session's server is no longer available.");
    }
    if !menu_actions(session).contains(&action) {
        bail!("Only finished sessions can be dismissed.");
    }
    Ok(session.clone())
}

fn menu_selection(id: &str) -> Option<(SessionAction, &str)> {
    let (action, session_id) = id.strip_prefix("island:")?.split_once(':')?;
    let action = match action {
        "open" => SessionAction::Open,
        "new-window" => SessionAction::NewWindow,
        "dismiss" => SessionAction::Dismiss,
        _ => return None,
    };
    Some((action, session_id))
}

/// One row of `GET /api/agent/sessions`; only the fields the island uses.
#[derive(Debug, Deserialize)]
pub struct SessionRow {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub workspace: Option<String>,
    #[serde(default)]
    pub running: bool,
    #[serde(default)]
    pub needs_input: bool,
    /// The session's turn ended, but subagents (or another workspace) still
    /// work for it. Missing from older backends.
    #[serde(default)]
    pub background_work: bool,
    #[serde(default)]
    pub parent_session_id: Option<String>,
    /// The live goal's status and progress; missing without one, or from
    /// older backends.
    #[serde(default)]
    pub goal_status: Option<String>,
    #[serde(default)]
    pub goal_turns_used: Option<i64>,
    #[serde(default)]
    pub goal_max_turns: Option<i64>,
    /// Who started the session from another workspace; missing when the
    /// user did, or from older backends.
    #[serde(default)]
    pub sent_from: Option<SentFrom>,
}

/// The `sent_from` of a session row: the session that sent it.
#[derive(Debug, Default, Deserialize)]
pub struct SentFrom {
    #[serde(default)]
    pub session_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SessionPage {
    #[serde(default)]
    data: Vec<SessionRow>,
}

/// Session ids reach us hyphenated (API rows) and bare (some events).
pub fn id_key(id: &str) -> String {
    id.chars().filter(|c| *c != '-').flat_map(char::to_lowercase).collect()
}

fn workspace_label(path: &str) -> Option<String> {
    let name = path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next()?;
    (!name.is_empty()).then(|| name.to_string())
}

/// The Chat workspace is the home directory by default, so its folder name
/// would be the user's login name; show it as "Chat" like the app does.
fn session_workspace_label(path: &str, chat_root: Option<&str>) -> Option<String> {
    let trim = |p: &str| p.trim_end_matches(['/', '\\']).to_string();
    if chat_root.is_some_and(|root| !root.trim().is_empty() && trim(root) == trim(path)) {
        return Some("Chat".to_string());
    }
    workspace_label(path)
}

fn session_title(title: Option<&str>) -> String {
    match title.map(str::trim) {
        Some(t) if !t.is_empty() => t.to_string(),
        _ => "Untitled session".to_string(),
    }
}

/// The island's list from an active-sessions page. A v2 server ignores
/// `active=true` and returns a normal page, so the flags are checked here too.
pub fn active_sessions(rows: Vec<SessionRow>, questions: &HashMap<String, Asked>, chat_root: Option<&str>) -> Vec<IslandSession> {
    let mut sessions: Vec<IslandSession> = rows
        .into_iter()
        .filter(|row| row.parent_session_id.is_none() && (row.running || row.background_work || row.needs_input))
        .map(|row| {
            let state = if row.needs_input { SessionState::NeedsInput } else { SessionState::Running };
            let asked = row.needs_input.then(|| questions.get(&id_key(&row.id))).flatten();
            // The turn that runs, or between turns (subagents) the last one taken.
            let goal = match (row.goal_status.as_deref(), row.goal_turns_used, row.goal_max_turns) {
                (Some("active"), Some(used), Some(max)) => {
                    Some(IslandGoal::Active { turn: if row.running { (used + 1).min(max) } else { used.max(1) }, max_turns: max })
                }
                _ => None,
            };
            IslandSession {
                title: session_title(row.title.as_deref()),
                workspace: row.workspace.as_deref().and_then(|w| session_workspace_label(w, chat_root)),
                id: row.id,
                state,
                question: asked.and_then(|a| a.text.clone()),
                question_id: asked.and_then(|a| a.id.clone()),
                server: None,
                server_id: None,
                goal,
                sent_from: row.sent_from.and_then(|s| s.session_id),
                finished_seq: None,
            }
        })
        .collect();
    // Stable: keeps the server's order within each group.
    sessions.sort_by_key(|s| s.state != SessionState::NeedsInput);
    sessions
}

pub fn should_show(settings: &IslandSettings, frontmost: bool, wants_visible: bool) -> bool {
    settings.enabled && wants_visible && (!frontmost || settings.show_when_frontmost)
}

// ── Shared state ────────────────────────────────────────────────────────────

struct Shared {
    /// What the island shows: every followed server merged, as last sent.
    status: IslandStatus,
    feeds: Feeds,
    geometry: NotchGeometry,
    settings: IslandSettings,
    /// An OpenAgentd app window has focus.
    frontmost: bool,
    /// The webview has something to show, with the pill at `size`.
    wants_visible: bool,
    size: (f64, f64),
    /// How far the pill sits from the canvas centre ([`pill_frame`]).
    shift: f64,
    /// The canvas and the pill inside it, on screen, while shown.
    canvas: Option<Rect>,
    pill: Option<Rect>,
    /// The pointer as last told to the webview.
    pointer: Option<PointerPayload>,
    /// Native menu tracking must not hide or resize the window beneath it.
    menu_open: bool,
    /// The session each app window shows, by window label ([`id_key`]s).
    viewing: HashMap<String, String>,
    /// The saved servers, as last read from the config file: which are
    /// enabled, and their names. Refreshed by [`servers_changed`].
    saved: Vec<crate::config::SavedAppServer>,
    /// What each computer calls itself, read with `saved`.
    names: openagentd_shell_core::ComputerNames,
    /// Servers whose list should be fetched again soon (an answer was sent),
    /// without waiting for an event.
    refresh_requested: HashSet<ServerId>,
}

impl Shared {
    /// Merge the feeds into `status`. The new snapshot, if it changed.
    fn rebuild(&mut self) -> Option<IslandStatus> {
        let (sessions, unread) = self.feeds.lists();
        let unreachable = self.feeds.unreachable();
        let held = self.feeds.held();
        if self.status.sessions == sessions && self.status.unread == unread && self.status.unreachable == unreachable && self.status.held == held {
            return None;
        }
        self.status = IslandStatus { seq: self.status.seq + 1, sessions, unread, unreachable, held };
        Some(self.status.clone())
    }
}

fn shared() -> &'static Mutex<Shared> {
    static SHARED: OnceLock<Mutex<Shared>> = OnceLock::new();
    SHARED.get_or_init(|| {
        Mutex::new(Shared {
            status: IslandStatus::default(),
            feeds: Feeds::default(),
            geometry: NotchGeometry::default(),
            settings: IslandSettings { enabled: false, ..IslandSettings::default() },
            frontmost: false,
            wants_visible: false,
            size: (FALLBACK_PILL_WIDTH, FALLBACK_MENU_BAR_HEIGHT),
            shift: 0.0,
            canvas: None,
            pill: None,
            pointer: None,
            menu_open: false,
            viewing: HashMap::new(),
            saved: Vec::new(),
            names: Default::default(),
            refresh_requested: HashSet::new(),
        })
    })
}

/// Wakes the pointer watch when the canvas is shown. Hidden (or with the
/// feature off), the watch sleeps until then instead of polling.
fn pointer_wake() -> &'static tokio::sync::Notify {
    static WAKE: OnceLock<tokio::sync::Notify> = OnceLock::new();
    WAKE.get_or_init(tokio::sync::Notify::new)
}

static FOCUS_GENERATION: AtomicU64 = AtomicU64::new(0);

// ── Lifecycle ───────────────────────────────────────────────────────────────

/// Start the feed, and build the island shortly after launch (macOS only).
/// The feed runs on every platform, whenever the app does: the desktop pet
/// (`pet.rs`) and the tray's count mark read it too, with the island off.
pub fn start(app: &AppHandle) {
    refresh_saved(app);
    tauri::async_runtime::spawn(run_feed(app.clone()));
    #[cfg(target_os = "macos")]
    {
        let settings = crate::config::load_island_settings(app);
        shared().lock().unwrap().settings = settings;
        tauri::async_runtime::spawn(run_pointer_watch(app.clone()));
        if settings.enabled {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(PREWARM_DELAY).await;
                let handle = app.clone();
                let _ = app.run_on_main_thread(move || {
                    if let Err(e) = ensure_island(&handle) {
                        log::warn!("island: build failed: {e:#}");
                    }
                });
            });
        }
    }
}

/// The island window, built on first use. Main thread only.
#[cfg(target_os = "macos")]
fn ensure_island(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(window) = app.get_webview_window(ISLAND_WINDOW) {
        return Ok(window);
    }
    let window = tauri::WebviewWindowBuilder::new(app, ISLAND_WINDOW, tauri::WebviewUrl::App("island.html".into()))
        .title("OpenAgentd status")
        .inner_size(CANVAS_WIDTH, CANVAS_HEIGHT)
        .visible(false)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        // Never take keyboard focus from the app the user is typing in, but
        // let the first click on a row count as a click.
        .focusable(false)
        .focused(false)
        .accept_first_mouse(true)
        .skip_taskbar(true)
        .build()?;
    native::configure(&window);
    log::info!("island: window built at_ms={}", crate::launch_ms());
    Ok(window)
}

/// Show, place, or hide the canvas to match the shared state. Main thread only.
#[cfg(target_os = "macos")]
fn apply(app: &AppHandle) {
    let (show, (width, height), shift) = {
        let s = shared().lock().unwrap();
        if s.menu_open {
            return;
        }
        (should_show(&s.settings, s.frontmost, s.wants_visible), s.size, s.shift)
    };
    let Some(window) = app.get_webview_window(ISLAND_WINDOW) else {
        return;
    };
    if !show {
        {
            let mut s = shared().lock().unwrap();
            s.canvas = None;
            s.pill = None;
        }
        send_pointer(app, None);
        let _ = window.hide();
        return;
    }
    let Some(screen) = refresh_geometry(app) else {
        return;
    };
    let canvas = island_frame(&screen, CANVAS_WIDTH, CANVAS_HEIGHT);
    let pill = pill_frame(&screen, width, height, shift);
    let moved = {
        let mut s = shared().lock().unwrap();
        s.pill = Some(pill);
        s.canvas.replace(canvas) != Some(canvas)
    };
    // A resize of the pill is CSS's job; the canvas only moves on a new show
    // or a display change.
    if moved {
        native::place(&window, canvas);
        // Placing resets click-through; the pointer watch starts over.
        send_pointer(app, None);
        pointer_wake().notify_one();
    }
}

#[cfg(not(target_os = "macos"))]
fn apply(_app: &AppHandle) {}

fn schedule_apply(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || apply(&handle));
}

/// Tell the webview where the pointer is, if that changed. `None`: gone.
fn send_pointer(app: &AppHandle, pointer: Option<PointerPayload>) {
    let changed = {
        let mut s = shared().lock().unwrap();
        // Once outside, only the first "left" matters.
        let same = match (s.pointer, pointer) {
            (Some(a), Some(b)) => a == b || (!a.inside && !b.inside),
            (None, None) => true,
            (Some(a), None) | (None, Some(a)) => !a.inside,
        };
        s.pointer = pointer;
        !same
    };
    if changed {
        let payload = pointer.unwrap_or(PointerPayload { inside: false, x: -1.0, y: -1.0 });
        let _ = app.emit_to(ISLAND_WINDOW, ISLAND_POINTER_EVENT, payload);
    }
}

/// Poll the pointer while the canvas is up (see the module docs for why).
#[cfg(target_os = "macos")]
async fn run_pointer_watch(app: AppHandle) {
    let mut displays_checked = std::time::Instant::now();
    loop {
        let (canvas, pointer) = {
            let s = shared().lock().unwrap();
            (s.canvas, s.pointer)
        };
        let Some(canvas) = canvas else {
            pointer_wake().notified().await;
            continue;
        };
        let inside = pointer.is_some_and(|p| p.inside);
        // The same loop keeps the island on the right display: it only runs
        // while the island is up, and a hidden one is placed when it shows.
        let check_displays = displays_checked.elapsed() >= DISPLAY_CHECK;
        if check_displays {
            displays_checked = std::time::Instant::now();
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let (pill, geometry) = {
                let s = shared().lock().unwrap();
                if s.menu_open {
                    return;
                }
                // The canvas may have moved or hidden since it was read.
                if s.canvas != Some(canvas) {
                    return;
                }
                (s.pill, s.geometry)
            };
            if check_displays && display_changed(&canvas, &geometry, &native::screens()) {
                // Moves the canvas, tells the webview the new notch, and
                // starts the pointer over.
                log::info!("island: the displays changed, placing it again");
                apply(&handle);
                return;
            }
            let (Some(pill), Some((x, y))) = (pill, native::mouse_location()) else {
                return;
            };
            let now_inside = pill.contains(x, y);
            if now_inside != inside {
                if let Some(window) = handle.get_webview_window(ISLAND_WINDOW) {
                    native::set_click_through(&window, !now_inside);
                }
            }
            let (cx, cy) = canvas_point(&canvas, x, y);
            send_pointer(&handle, Some(PointerPayload { inside: now_inside, x: cx, y: cy }));
        });
        tokio::time::sleep(pointer_poll_interval(&canvas, pointer)).await;
    }
}

/// Re-read the screen and tell the webview if the notch changed. Main thread
/// only; returns the screen the island belongs on.
#[cfg(target_os = "macos")]
fn refresh_geometry(app: &AppHandle) -> Option<ScreenInfo> {
    let screen = pick_screen(&native::screens())?;
    let geometry = notch_geometry(&screen);
    let changed = {
        let mut s = shared().lock().unwrap();
        std::mem::replace(&mut s.geometry, geometry) != geometry
    };
    if changed {
        let _ = app.emit_to(ISLAND_WINDOW, ISLAND_GEOMETRY_EVENT, geometry);
    }
    Some(screen)
}

#[cfg(not(target_os = "macos"))]
fn refresh_geometry(_app: &AppHandle) -> Option<ScreenInfo> {
    None
}

/// An app window gained or lost focus: hide the island while OpenAgentd is
/// frontmost, the way iOS hides a Live Activity while its app is open.
/// The pet steps aside the same way.
pub fn on_app_focus_changed(app: &AppHandle) {
    let generation = FOCUS_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FOCUS_SETTLE).await;
        if FOCUS_GENERATION.load(Ordering::SeqCst) != generation {
            return;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            let focused = crate::window::focused_webview_window(&handle)
                .filter(|w| !crate::window::is_overlay_window(w.label()));
            let frontmost = focused.is_some();
            let changed = {
                let mut s = shared().lock().unwrap();
                std::mem::replace(&mut s.frontmost, frontmost) != frontmost
            };
            // Coming back to a window reads the session it shows.
            if let Some(window) = focused {
                let shown = shared().lock().unwrap().viewing.get(window.label()).cloned();
                if let Some(key) = shown {
                    mark_session_read(&handle, &key, Some(window.label()));
                }
            }
            if changed {
                apply(&handle);
                crate::pet::refresh(&handle);
            }
        });
    });
}

/// An OpenAgentd app window has focus (as last settled).
pub fn app_frontmost() -> bool {
    shared().lock().unwrap().frontmost
}

// ── Feed ────────────────────────────────────────────────────────────────────

/// Send a new snapshot to the island, the pet and the tray.
fn send_status(app: &AppHandle, status: &IslandStatus) {
    let _ = app.emit_to(ISLAND_WINDOW, ISLAND_STATUS_EVENT, status);
    crate::pet::status_changed(app, status);
    crate::menu::update_tray_needs_you(app, status);
}

/// Change the feeds, and tell the island if that changed what it shows.
fn edit_feeds(app: &AppHandle, edit: impl FnOnce(&mut Feeds) -> bool) {
    let status = {
        let mut s = shared().lock().unwrap();
        if !edit(&mut s.feeds) {
            return;
        }
        match s.rebuild() {
            Some(status) => status,
            None => return,
        }
    };
    send_status(app, &status);
}

/// Change the unread list, and tell the island if that changed it.
fn edit_unread(app: &AppHandle, edit: impl FnOnce(&mut Vec<IslandSession>)) {
    edit_feeds(app, |feeds| {
        let before = feeds.unread.clone();
        edit(&mut feeds.unread);
        feeds.unread != before
    });
}

/// The session (an [`id_key`]) was opened: it is read.
fn mark_read(app: &AppHandle, key: &str) {
    edit_unread(app, |unread| unread.retain(|u| id_key(&u.id) != key));
}

/// The app windows to tell that a session was read: every one but the
/// overlays and the window that read it (it already knows).
pub fn read_recipients(labels: impl IntoIterator<Item = String>, source: Option<&str>) -> Vec<String> {
    labels
        .into_iter()
        .filter(|label| !crate::window::is_overlay_window(label) && Some(label.as_str()) != source)
        .collect()
}

/// `session_id` was read or dismissed somewhere (`source`: the app window
/// that read it, if one did): it is read everywhere. The island drops its
/// row, the pet its bubbles, and the other app windows their unread mark.
pub(crate) fn mark_session_read(app: &AppHandle, session_id: &str, source: Option<&str>) {
    let key = id_key(session_id);
    log::info!("read: session={key} from={}", source.unwrap_or("shell"));
    mark_read(app, &key);
    crate::pet::forget_session(app, &key);
    crate::notifications::session_read(&key);
    let payload = serde_json::json!({ "sessionId": session_id });
    for label in read_recipients(app.webview_windows().into_keys(), source) {
        let _ = app.emit_to(label.as_str(), SESSION_READ_EVENT, &payload);
    }
}

/// The session on screen in the focused app window, while OpenAgentd is in front.
pub(crate) fn viewed_session(app: &AppHandle) -> Option<String> {
    let label = crate::window::target_window_label(app);
    let s = shared().lock().unwrap();
    if !s.frontmost {
        return None;
    }
    s.viewing.get(&label).cloned()
}

/// The snapshot as last sent, for a surface switched on since (the pet).
pub(crate) fn current_status() -> IslandStatus {
    shared().lock().unwrap().status.clone()
}

/// The id and server of a listed session (an [`id_key`]).
pub(crate) fn session_server(key: &str) -> Option<(String, ServerId)> {
    let s = shared().lock().unwrap();
    s.status
        .sessions
        .iter()
        .chain(&s.status.unread)
        .find(|session| id_key(&session.id) == key)
        .and_then(|session| Some((session.id.clone(), session.server_id.clone()?)))
}

// ── Commands ────────────────────────────────────────────────────────────────

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IslandView {
    status: IslandStatus,
    geometry: NotchGeometry,
    settings: IslandSettings,
}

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

async fn run_session_action(app: &AppHandle, session_id: &str, action: SessionAction) -> Result<()> {
    let session = action_session(&shared().lock().unwrap().status, session_id, action)?;
    let server = session.server_id.context("The session's server is no longer available.")?;
    if action == SessionAction::Dismiss {
        mark_session_read(app, session_id, None);
        seen_by_shell(app, server, session_id);
        return Ok(());
    }
    let mode = if action == SessionAction::NewWindow { OpenIn::NewWindow } else { OpenIn::Existing };
    // The island is a widget: opening from it leaves focus where it is.
    open_session(app, server.clone(), session_id, mode, true).await?;
    mark_session_read(app, session_id, None);
    // Focus stayed where it was, so the window will not report it seen itself.
    seen_by_shell(app, server, session_id);
    Ok(())
}

/// The user opened or dismissed `session_id`'s notification on a shell
/// surface (the island, the pet): tell its server it was seen, so the phone
/// push it holds is dropped (`cloud/letters.rs`). An app window reports its
/// own sessions (`web/src/api/client/session-seen.ts`). Best effort.
pub(crate) fn seen_by_shell(app: &AppHandle, server: ServerId, session_id: &str) {
    let (app, session_id) = (app.clone(), session_id.to_string());
    tauri::async_runtime::spawn(async move {
        match crate::answers::report_seen(&app, &server, &session_id).await {
            Ok(()) => log::info!("seen: session={} reported", id_key(&session_id)),
            Err(e) => log::debug!("seen: could not report session={}: {e:#}", id_key(&session_id)),
        }
    });
}

// ── The session → window router ─────────────────────────────────────────────

/// Where a session opens when no window shows it yet.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OpenIn {
    /// The server's window: the focused one, the active one, any other.
    Existing,
    /// A window of its own ("Open in new window").
    NewWindow,
}

/// Bring forward the app window that already shows `session_id`, if one
/// does (every app window reports its session: [`island_viewing`]). One
/// session lives in one window, so this comes before any other choice.
pub(crate) fn focus_window_showing(app: &AppHandle, session_id: &str) -> bool {
    let key = id_key(session_id);
    let windows = crate::servers::app_window_labels(app);
    let focused = crate::servers::focused_app_window(app);
    let label = {
        let s = shared().lock().unwrap();
        crate::servers::window_showing_session(&key, &s.viewing, focused.as_deref(), &windows)
    };
    match label.and_then(|label| app.get_webview_window(&label)) {
        Some(window) => {
            crate::window::show_window(&window);
            true
        }
        None => false,
    }
}

/// Open `session_id` of `server`. The one router behind every way to open a
/// session (the island, the pet, the tray, an OS notification, "Open in new
/// window", a session path given to `app_new_window`):
///
/// 1. a window that already shows it comes forward;
/// 2. else, for [`OpenIn::NewWindow`], a new window opens on the server;
/// 3. else the server's window shows it (the focused one, the active one,
///    any other), and with no window on that server (an enabled saved server
///    watched in the background, or its last window just closed) one opens
///    there. Never on another server, where the session is not found.
///
/// `quiet`: a widget (the island, the pet) opens it, and the page does not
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
fn open_path(session_id: &str, quiet: bool) -> String {
    if quiet {
        format!("/{session_id}?quiet=1")
    } else {
        format!("/{session_id}")
    }
}

/// What a window that switches to `session_id` is sent, with `quiet` only
/// when set. `id` lets the page open it once although it is sent repeatedly.
fn open_payload(session_id: &str, quiet: bool, id: u64) -> serde_json::Value {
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

// ── Answering in place ──────────────────────────────────────────────────────

/// Post an answer to `session_id`'s open question on `server`, and clear the
/// question on every surface, whether the server took it (`Answered`) or had
/// already lost it (`Gone`: answered in the app or on another device).
pub(crate) async fn answer_question(
    app: &AppHandle,
    server: &ServerId,
    session_id: &str,
    question_id: &str,
    answers: &[Vec<String>],
) -> Result<crate::answers::AnswerOutcome> {
    let outcome = crate::answers::submit(app, server, session_id, question_id, answers).await?;
    log::info!("answer: session={} outcome={outcome:?}", id_key(session_id));
    mark_answered(app, session_id);
    request_refresh(server);
    Ok(outcome)
}

/// `session_id`'s question is answered: the island's row stops waiting, the
/// pet drops the question's bubble, and the tray reloads.
pub(crate) fn mark_answered(app: &AppHandle, session_id: &str) {
    let key = id_key(session_id);
    edit_feeds(app, |feeds| feeds.resolve_question(&key));
    crate::pet::question_answered(app, &key);
}

/// A click on a server the island says it can't reach: try now, not at the
/// next backoff.
#[tauri::command]
pub fn island_retry(window: WebviewWindow) {
    if window.label() == ISLAND_WINDOW {
        wake_feed();
    }
}

/// A click on a server that refused the saved access key. Trying again
/// would be refused again, so the app shows Settings → Server, where the
/// key is fixed; saving it there wakes the feed (`servers_changed`).
#[tauri::command]
pub fn island_fix_key(window: WebviewWindow) {
    if window.label() == ISLAND_WINDOW {
        crate::window::emit_frontend_command(window.app_handle(), "settings_connection");
    }
}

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

/// An app window read a session (its sidebar cleared the unread mark): the
/// island, the pet and the other windows clear it too.
#[tauri::command]
pub fn session_read(app: AppHandle, window: WebviewWindow, session_id: String) {
    if crate::window::is_overlay_window(window.label()) || session_id.is_empty() {
        return;
    }
    mark_session_read(&app, &session_id, Some(window.label()));
}

/// An app window reports the session it shows (None: none). Showing it in
/// the focused window reads it.
#[tauri::command]
pub fn island_viewing(app: AppHandle, window: WebviewWindow, session_id: Option<String>) {
    let label = window.label().to_string();
    if crate::window::is_overlay_window(&label) {
        return;
    }
    crate::window_session::note_session(&label, session_id.as_deref());
    let key = session_id.as_deref().map(id_key);
    {
        let mut s = shared().lock().unwrap();
        match &key {
            Some(key) => s.viewing.insert(label, key.clone()),
            None => s.viewing.remove(&label),
        };
    }
    if let Some(key) = key.filter(|_| window.is_focused().unwrap_or(false)) {
        mark_session_read(&app, &key, Some(window.label()));
    }
}

/// A closed window shows nothing; its label may be reused by a new one.
pub fn forget_window(label: &str) {
    shared().lock().unwrap().viewing.remove(label);
}

/// The island settings, or None where there is no island (off macOS).
#[tauri::command]
pub fn island_settings() -> Option<IslandSettings> {
    cfg!(target_os = "macos").then(|| shared().lock().unwrap().settings)
}

/// Each followed server's background connection state, by base URL (the
/// builtin by [`crate::servers::BUNDLED_KEY`]), for Settings → Connection.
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
        feed_wake().notify_waiters();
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

#[cfg(test)]
#[path = "tests/island.rs"]
mod tests;
