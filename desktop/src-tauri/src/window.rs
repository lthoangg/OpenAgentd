use anyhow::{Context, Result};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tauri::{
    AppHandle, Emitter, EventTarget, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindowBuilder,
};

use crate::AppState;
use crate::config::{load_window_state, restorable_position, window_size, SavedWindowState, ScreenArea};
use crate::servers::ServerId;

pub const MAIN_WINDOW: &str = "main";
pub const SECONDARY_WINDOW_PREFIX: &str = "main-";

// Reserve a label and install its server mapping as one creation operation.
// Otherwise a concurrent failed build can roll back another window's mapping.
static WINDOW_CREATION_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Zoom factor bounds and step. ``ZOOM_STEP`` is the multiplier per
/// ⌘+/⌘- press (≈20%, matching Chrome). Bounds keep the factor from
/// reaching values where the UI becomes unusable.
pub const ZOOM_MIN: f64 = 0.5;
pub const ZOOM_MAX: f64 = 3.0;
pub const ZOOM_STEP: f64 = 1.2;
pub const ZOOM_DEFAULT: f64 = 1.0;

/// The zoom a new window opens at: the window it was opened from, else the
/// one last chosen in any window (`shell_prefs`), kept within bounds.
pub fn initial_zoom(opener: Option<f64>, saved: f64) -> f64 {
    crate::shell_prefs::clamp_zoom(opener.unwrap_or(saved))
}

/// The zoom of the window a new one is opened from. Read before the new
/// window exists: afterwards `target_webview_window` can return the new one.
fn opener_zoom(app: &AppHandle) -> Option<f64> {
    let window = target_webview_window(app)?;
    let state: tauri::State<'_, AppState> = app.state();
    let zoom = state.window_zoom_factors.lock().unwrap().get(window.label()).copied();
    zoom
}

/// The explicit theme pick of the window a new one is opened from (`None`
/// when it follows the system). Read before the new window exists, like
/// [`opener_zoom`].
fn opener_theme(app: &AppHandle) -> Option<tauri::Theme> {
    let window = target_webview_window(app)?;
    crate::config::saved_window_theme(app, window.label())
}

/// Hands the opener's theme pick to a new window's page
/// (`__OAD_OPENER_THEME__`): the page uses it until the window has a pick of
/// its own (`web/public/theme-init.js`, `web/src/lib/theme.ts`).
pub fn opener_theme_init_script(theme: Option<tauri::Theme>) -> String {
    let name = match theme {
        Some(tauri::Theme::Dark) => "dark",
        Some(_) => "light",
        None => return String::new(),
    };
    format!("Object.defineProperty(window, '__OAD_OPENER_THEME__', {{ value: '{name}', writable: true, configurable: true }});")
}

/// The desktop's interface font family, read on the main thread at launch
/// ([`remember_desktop_font`]; Linux only, unset elsewhere).
static DESKTOP_FONT: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();

/// Linux: remember GTK's interface font ("Cantarell 11" → "Cantarell").
/// WebKitGTK does not resolve `system-ui` to it, so every window's page is
/// handed the family ([`desktop_font_init_script`]). GTK is read on the
/// main thread only, so `setup` calls this.
#[cfg(target_os = "linux")]
pub fn remember_desktop_font() {
    use gtk::prelude::*;
    let family = gtk::Settings::default()
        .and_then(|settings| settings.gtk_font_name())
        .and_then(|name| gtk::pango::FontDescription::from_string(&name).family())
        .map(|family| family.to_string());
    let _ = DESKTOP_FONT.set(family);
}

/// Hands the desktop's font family to the page (`__OAD_DESKTOP_FONT__`),
/// which puts it first in its interface font stack
/// (`web/public/theme-init.js`).
pub fn desktop_font_init_script(family: Option<&str>) -> String {
    let Some(family) = family.filter(|family| !family.trim().is_empty()) else {
        return String::new();
    };
    format!(
        "Object.defineProperty(window, '__OAD_DESKTOP_FONT__', {{ value: {}, writable: true, configurable: true }});",
        serde_json::to_string(family).unwrap_or_else(|_| "\"\"".into()),
    )
}

pub const THROTTLE_RESUME_SCRIPT: &str = r#"
try {
    document.documentElement.removeAttribute('data-app-hidden');
    document.dispatchEvent(new Event('visibilitychange'));
} catch (_) {}
"#;
/// Apply platform-specific window chrome.
///
/// macOS uses an overlay title-bar; the traffic lights sit in the header of
/// the first stage panel, which starts 8 pt in from the window's top and left
/// edges (web ``--spacing-stage-gap``), and the React app reserves
/// ``--spacing-mac-traffic-inset`` for them. ``traffic_light_position`` must be set
/// from Rust because the JSON config value is ignored when the window is
/// built via ``WebviewWindowBuilder``. tao resizes the native title-bar to
/// ``button_height + y``; measured through Accessibility on macOS 27, the
/// 16 pt buttons' top lands at ``y - 10`` (y 20 -> 10, y 36 -> 26), so
/// ``y = 28`` centres them at 26 pt, the middle of the panel's 36 pt header
/// (8 + 18). ``x = 20`` keeps them 12 pt inside the panel's rounded edge.
pub fn configure_window_chrome(
    builder: WebviewWindowBuilder<'_, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'_, tauri::Wry, AppHandle> {
    #[cfg(target_os = "macos")]
    {
        use tauri::{LogicalPosition, TitleBarStyle};
        builder
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(LogicalPosition::new(20.0, 28.0))
    }
    #[cfg(not(target_os = "macos"))]
    {
        builder
    }
}

pub fn show_main_window(app: &AppHandle) {
    show_target_window(app);
}

pub fn target_webview_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    // Prefer the actually focused webview over the app-global
    // `active_window_label`. During multi-window reload/bootstrap churn,
    // focus events can race just enough that the cached active label still
    // points at another window, which can make reload-driven queries briefly
    // retarget the wrong backend.
    if let Some(window) = focused_webview_window(app) {
        // The tray popup (and the island) are shell surfaces, never a
        // navigation/command target: when the popup is focused (you just
        // clicked one of its buttons), actions must fall through to the real
        // app window instead of navigating/commanding the popup itself.
        if !is_overlay_window(window.label()) {
            return Some(window);
        }
    }
    let state: tauri::State<'_, AppState> = app.state();
    let label = state.active_window_label.lock().unwrap().clone();
    if let Some(window) = app.get_webview_window(&label) {
        if !is_overlay_window(window.label()) {
            return Some(window);
        }
    }
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        return Some(window);
    }
    app.webview_windows().into_values().find(|window| !is_overlay_window(window.label()))
}

/// The tray popup, the notch island and the agent's hidden pages
/// (`agent_pages`): shell surfaces, never app windows that navigate, take
/// commands, or hold a backend config.
pub fn is_overlay_window(label: &str) -> bool {
    label == crate::tray_popup::TRAY_POPUP_WINDOW
        || label == crate::island::ISLAND_WINDOW
        || crate::agent_pages::is_agent_page_window(label)
}

pub fn focused_webview_window(app: &AppHandle) -> Option<tauri::WebviewWindow> {
    app.webview_windows().into_values().find(|window| {
        window.is_focused().unwrap_or(false)
    })
}

pub fn show_target_window(app: &AppHandle) {
    if let Some(window) = target_webview_window(app) {
        show_window(&window);
    } else {
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            // The first open after a launch at login: the windows of the last run.
            if crate::window_session::restore_if_pending(&handle).await {
                return;
            }
            if let Err(e) = create_app_window(&handle, None, None).await {
                log::error!("failed to create app window: {e:#}");
            }
        });
    }
}

/// Bring one window to the front.
pub fn show_window(window: &tauri::WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    let _ = window.eval(THROTTLE_RESUME_SCRIPT);
}

static NEXT_FRONTEND_COMMAND_ID: AtomicU64 = AtomicU64::new(1);

/// `desktop-command` payload. The web runs each `id` once (see
/// `web/src/lib/desktop-commands.ts`), so repeats below are harmless and a
/// second real press right after still runs.
#[derive(Clone, Debug, serde::Serialize)]
struct FrontendCommand {
    command: String,
    id: u64,
}

fn frontend_command(command: &str) -> FrontendCommand {
    FrontendCommand {
        command: command.to_string(),
        id: NEXT_FRONTEND_COMMAND_ID.fetch_add(1, Ordering::Relaxed),
    }
}

pub fn emit_frontend_command(app: &AppHandle, command: &str) {
    show_target_window(app);
    // Only the window the command is for: every window listens, and a global
    // emit would run the command in all of them. With no window yet, one is
    // being created and a global emit reaches it.
    let label = target_webview_window(app).map(|window| window.label().to_string());
    emit_while_mounting(app, label, "desktop-command", frontend_command(command));
}

/// Next id for an event [`emit_while_mounting`] repeats; the page runs each
/// id once.
pub fn next_event_id() -> u64 {
    NEXT_FRONTEND_COMMAND_ID.fetch_add(1, Ordering::Relaxed)
}

/// Emit `event` to the window `label` (every window when `None`) a few
/// times over half a second: a just-created or still-loading webview has no
/// listener yet, and a single emit would be lost. The payload carries an id
/// the page runs once.
pub fn emit_while_mounting<S: serde::Serialize + Clone + Send + 'static>(app: &AppHandle, label: Option<String>, event: &'static str, payload: S) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        for _ in 0..5 {
            let _ = match &label {
                Some(label) => handle.emit_to(EventTarget::webview_window(label.as_str()), event, payload.clone()),
                None => handle.emit(event, payload.clone()),
            };
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    });
}

/// The Vite dev server URL a debug build loads its UI from. It must stay under
/// `build.devUrl`: Tauri counts URLs there as the app's own origin, which is
/// what grants the dev window IPC without any remote capability.
/// Built from that setting, so `-c '{"build":{"devUrl":"…:5174"}}'` moves
/// every window when 5173 is taken.
pub fn frontend_dev_url(dev_url: Option<&str>, app_id: &str, window_label: &str) -> String {
    let base = dev_url.unwrap_or(DEFAULT_DEV_URL).trim_end_matches('/');
    format!("{base}/?oa-app-id={app_id}&oa-window-id={window_label}")
}

const DEFAULT_DEV_URL: &str = "http://localhost:5173";

/// `build.devUrl` from the running config.
pub fn configured_dev_url<R: tauri::Runtime>(app: &impl Manager<R>) -> Option<String> {
    app.config().build.dev_url.as_ref().map(|url| url.to_string())
}

pub fn frontend_webview_url(app: &AppHandle, window_label: &str) -> Result<WebviewUrl> {
    // Desktop windows share a webview origin. Pass both identifiers so frontend
    // localStorage preferences remain scoped to the individual app window.
    let app_id = &app.config().identifier;
    if cfg!(debug_assertions) {
        Ok(WebviewUrl::External(
            frontend_dev_url(configured_dev_url(app).as_deref(), app_id, window_label)
                .parse()
                .context("parse dev frontend url")?,
        ))
    } else {
        Ok(WebviewUrl::App(
            format!("index.html?oa-app-id={app_id}&oa-window-id={window_label}").into(),
        ))
    }
}

// ── Script-injection guard ──────────────────────────────────────────────
// Every dynamic value interpolated into a webview script (here and in any
// `eval()` call) MUST pass through `serde_json::to_string` first. A raw
// `format!` of a user/config-derived string into JS source is an injection
// vector — the JSON encoding is what makes these interpolations literals.
pub fn frontend_init_script(token: Option<&str>, base_url: &str) -> String {
    frontend_init_script_with_path(token, base_url, None)
}

/// Define the window's identity (`__OAD_APP_ID__` / `__OAD_WINDOW_ID__`) as
/// webview globals.
///
/// These are registered as an *initialization script* (see [`build_app_window`]),
/// so they are re-applied on every document load — including reloads and the
/// reload that follows a per-window backend switch. The frontend keys window
/// state (theme preference, last route) off this identity; the URL query
/// params are only the initial-load carrier and are dropped once the SPA
/// router rewrites `window.location` to a bare route path. Without this,
/// reloaded windows lost their scope and fell back to the shared legacy key.
///
/// Both values are interpolated through `serde_json::to_string` so a
/// window label can never break out of the JS string literal.
pub fn window_identity_init_script(app_id: &str, window_label: &str) -> String {
    format!(
        "Object.defineProperty(window, '__OAD_APP_ID__', {{ value: {app_id_json}, writable: true, configurable: true }});\
Object.defineProperty(window, '__OAD_WINDOW_ID__', {{ value: {window_id_json}, writable: true, configurable: true }});",
        app_id_json = serde_json::to_string(app_id).unwrap_or_else(|_| "\"\"".into()),
        window_id_json = serde_json::to_string(window_label).unwrap_or_else(|_| "\"\"".into()),
    )
}

pub fn frontend_init_script_with_path(
    token: Option<&str>,
    base_url: &str,
    initial_path: Option<&str>,
) -> String {
    let token_define = token.map_or_else(
        || "delete window.__OAD_TOKEN__;".to_string(),
        |t| {
            format!(
                "Object.defineProperty(window, '__OAD_TOKEN__', {{ value: {token_json}, writable: true, configurable: true }});",
                token_json = serde_json::to_string(t).unwrap_or_else(|_| "\"\"".into())
            )
        },
    );
    let route_define = initial_path.map(|r| {
        format!(
            "Object.defineProperty(window, '__OAD_INITIAL_ROUTE__', {{ value: {route_json}, writable: true, configurable: true }});",
            route_json = serde_json::to_string(r).unwrap_or_else(|_| "\"\"".into())
        )
    }).unwrap_or_default();
    format!(
        "Object.defineProperty(window, '__OAD_API_BASE_URL__', {{ value: {base_json}, writable: true, configurable: true }});{token_define}{route_define}",
        base_json = serde_json::to_string(base_url).unwrap_or_else(|_| "\"\"".into())
    )
}

pub fn backend_unavailable_init_script() -> String {
    backend_unavailable_init_script_at("/")
}

/// The same, for a window that opens on `path` once a backend is up (the
/// main window coming back on the session it showed).
pub fn backend_unavailable_init_script_at(path: &str) -> String {
    format!(
        "Object.defineProperty(window, '__OAD_BACKEND_UNAVAILABLE__', {{ value: true, writable: true, configurable: true }});Object.defineProperty(window, '__OAD_INITIAL_ROUTE__', {{ value: {route_json}, writable: true, configurable: true }});",
        route_json = serde_json::to_string(path).unwrap_or_else(|_| "\"/\"".into())
    )
}

/// Marks a window the user opened with New Window. Its first load shows an
/// empty new session instead of reopening the last workspace's latest
/// session (`web/src/lib/fresh-window.ts`). Reloads ignore the flag.
pub const FRESH_WINDOW_INIT_SCRIPT: &str =
    "Object.defineProperty(window, '__OAD_FRESH_WINDOW__', { value: true, writable: true, configurable: true });";

/// The script a new window starts with, on `server` (see
/// [`crate::servers::current_server`]). Without a server, or before the
/// builtin has an address, the window opens unconnected: its loading screen
/// offers Choose Server, and it connects once a backend is up.
pub fn new_window_init_script(
    server: Option<&ServerId>,
    bundled_base_url: Option<&str>,
    desktop_token: Option<&str>,
    initial_path: Option<&str>,
) -> String {
    let initial_path = initial_path.or(Some("/"));
    match (server, bundled_base_url) {
        (Some(ServerId::External(base)), _) => frontend_init_script_with_path(None, base, initial_path),
        (Some(ServerId::Bundled), Some(base)) => frontend_init_script_with_path(desktop_token, base, initial_path),
        _ => backend_unavailable_init_script(),
    }
}

/// The server a new window opens on. An `explicit` server wins over the
/// active window's: an external one always, the builtin only while it runs
/// (`None`, never another server, so the caller can refuse). With no
/// `explicit` server it is [`crate::servers::current_server`].
fn new_window_server(
    explicit: Option<&ServerId>,
    active_window: Option<&str>,
    external: &std::collections::HashMap<String, String>,
    bundled_running: bool,
) -> Option<ServerId> {
    match explicit {
        Some(ServerId::Bundled) => bundled_running.then_some(ServerId::Bundled),
        Some(server) => Some(server.clone()),
        None => crate::servers::current_server(active_window, external, bundled_running),
    }
}

pub fn next_window_label(app: &AppHandle) -> String {
    if app.get_webview_window(MAIN_WINDOW).is_none() {
        return MAIN_WINDOW.to_string();
    }
    for i in 2.. {
        let label = format!("{SECONDARY_WINDOW_PREFIX}{i}");
        if app.get_webview_window(&label).is_none() {
            return label;
        }
    }
    unreachable!("unbounded window-label iterator should always return")
}

/// The boot page's background (`web/index.html`) for `theme`. The window
/// shows it until the page paints, so a dark launch does not flash light.
pub fn window_background(theme: tauri::Theme) -> tauri::window::Color {
    match theme {
        tauri::Theme::Dark => tauri::window::Color(0x15, 0x11, 0x0d, 0xff),
        _ => tauri::window::Color(0xfb, 0xf9, 0xf5, 0xff),
    }
}

/// Two-finger swipes go back and forward through the window's history (the
/// sessions opened in it), as in Safari and other Mac apps. Tauri has no
/// setting for WKWebView's switch, so it is flipped on the platform view.
/// WebKit only starts the gesture once a horizontal scroller (a diff, a code
/// block) has reached its edge.
#[cfg(target_os = "macos")]
fn enable_history_swipe(win: &tauri::WebviewWindow) {
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{msg_send, sel};

    let shown = win.with_webview(|webview| {
        let view = webview.inner().cast::<AnyObject>();
        if view.is_null() {
            return;
        }
        // SAFETY: on macOS `inner()` is the window's live WKWebView, and
        // `with_webview` runs this on the main thread, where AppKit and
        // WebKit objects may be used.
        let view = unsafe { &*view };
        let set = sel!(setAllowsBackForwardNavigationGestures:);
        // SAFETY: WKWebView answers this selector (checked first); it takes one BOOL.
        let responds: bool = unsafe { msg_send![view, respondsToSelector: set] };
        if responds {
            let _: () = unsafe { msg_send![view, setAllowsBackForwardNavigationGestures: Bool::YES] };
        }
    });
    if let Err(e) = shown {
        log::warn!("could not turn on history swipes: {e}");
    }
}

/// Build an app window at `frame` (a window coming back where it was), else
/// at the size and place saved on the last close.
pub async fn build_app_window(
    app: &AppHandle,
    label: String,
    init_script: String,
    frame: Option<SavedWindowState>,
) -> Result<tauri::WebviewWindow> {
    let saved_size = frame.or_else(|| load_window_state(app).ok().flatten());
    build_app_window_sized(app, label, init_script, saved_size).await
}

async fn build_app_window_sized(
    app: &AppHandle,
    label: String,
    init_script: String,
    saved_size: Option<SavedWindowState>,
) -> Result<tauri::WebviewWindow> {
    let url = frontend_webview_url(app, &label)?;
    let opener_zoom = opener_zoom(app);
    let opener_theme = opener_theme(app);
    // Re-applied on every document load by the webview, so the frontend keeps
    // its window identity across reloads even when `window.location` no longer
    // carries the `oa-app-id` / `oa-window-id` query params.
    let identity_script = window_identity_init_script(&app.config().identifier, &label);
    let theme_script = opener_theme_init_script(opener_theme);
    let font_script = desktop_font_init_script(DESKTOP_FONT.get().and_then(|family| family.as_deref()));
    let init_script = format!("{identity_script}{theme_script}{font_script}{init_script}");
    let initial_size = saved_size.unwrap_or(SavedWindowState {
        width: 1280,
        height: 820,
        x: None,
        y: None,
    });
    let mut config = app.config().app.windows.first()
        .cloned()
        .unwrap_or_default();
    config.label = label;
    config.url = url;
    config.drag_drop_enabled = false;
    config.visible = false;
    // Windows: the page's header is the title bar, with its own caption
    // buttons and Snap Layouts (src/caption.rs). The window keeps its drop
    // shadow and resize edges without the system frame.
    #[cfg(target_os = "windows")]
    {
        config.decorations = false;
        config.shadow = true;
    }
    if let Some(size) = saved_size {
        config.width = f64::from(size.width);
        config.height = f64::from(size.height);
    } else {
        config.width = f64::from(initial_size.width);
        config.height = f64::from(initial_size.height);
    }
    let builder = WebviewWindowBuilder::from_config(app, &config)?
        .initialization_script(&init_script)
        // A hidden window may hold the event stream every window reads
        // (web/src/api/stream-hub.ts): slow it down, never suspend it.
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Throttle)
        .on_page_load(|webview, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                log::info!("startup: page loaded window={} at_ms={}", webview.label(), crate::launch_ms());
                if webview.label() == MAIN_WINDOW {
                    crate::tray_popup::prewarm_tray_popup(webview.app_handle());
                }
            }
        });
    let builder = configure_window_chrome(builder);
    let win = builder.build().context("build webview window")?;
    #[cfg(target_os = "macos")]
    enable_history_swipe(&win);
    if let Some(size) = saved_size {
        win.set_size(PhysicalSize::new(size.width, size.height))
            .ok();
        if let Some((x, y)) = restorable_position(&size, &screen_areas(&win)) {
            win.set_position(PhysicalPosition::new(x, y)).ok();
        }
    }
    let state: tauri::State<'_, AppState> = app.state();
    let zoom = initial_zoom(opener_zoom, crate::shell_prefs::load(app).zoom);
    // Recorded so ⌘+/⌘- steps from here, and a window opened from this one
    // inherits it.
    state
        .window_zoom_factors
        .lock()
        .unwrap()
        .insert(win.label().to_string(), zoom);
    win.set_zoom(zoom).ok();
    // Windows and Linux keep the app menu for keyboard accelerators, but the
    // native OpenAgentd/File/Edit/View/Window bar duplicates the in-app
    // chrome. The menu opens from the header's ☰ button (`show_app_menu`).
    #[cfg(target_os = "windows")]
    if let Err(e) = win.hide_menu() {
        log::warn!("could not hide the application menu bar on {}: {e}", win.label());
    }
    #[cfg(target_os = "linux")]
    keep_menu_bar_hidden(&win);
    // A Windows taskbar overlay belongs to one window: this one starts with
    // the count the others show.
    crate::badge::apply_to_window(&win);
    // The page paints its saved theme pick, else the opener's, else the
    // system theme, so match it before the page has painted.
    let theme = crate::config::saved_window_theme(app, win.label())
        .or(opener_theme)
        .or_else(|| win.theme().ok());
    if let Some(theme) = theme {
        win.set_background_color(Some(window_background(theme))).ok();
    }
    win.show().context("show window")?;
    win.set_focus().ok();
    // A window keeps the app running, so the shell's copies of the agent's pages may run.
    crate::agent_pages::changed();
    log::info!("startup: window shown window={} theme={theme:?} at_ms={}", win.label(), crate::launch_ms());
    Ok(win)
}

/// Linux: hide the window's GTK menu bar for good. `hide_menu` does not
/// last there: showing a window is GTK's `show_all`, which shows the bar
/// again, at startup when the show request runs after the hide, and each
/// time the window comes back (tray, a second launch). `no_show_all`
/// exempts the bar from that.
///
/// GTK also fires a menu item's shortcut only while the item is on screen,
/// so with the bar hidden Ctrl+Q, Ctrl+= and the rest did nothing. Each
/// item now answers `can-activate-accel` itself: its shortcut works while
/// it is enabled, as it did with the bar showing.
#[cfg(target_os = "linux")]
fn keep_menu_bar_hidden(win: &tauri::WebviewWindow) {
    let window = win.clone();
    let queued = win.run_on_main_thread(move || {
        use gtk::prelude::*;
        let Ok(vbox) = window.default_vbox() else {
            return;
        };
        // Tauri packs the app menu's bar at the top of this box.
        for bar in vbox.children().into_iter().filter_map(|child| child.downcast::<gtk::MenuBar>().ok()) {
            bar.set_no_show_all(true);
            bar.hide();
            allow_shortcuts_while_hidden(bar.upcast_ref());
        }
    });
    if let Err(e) = queued {
        log::warn!("could not hide the application menu bar on {}: {e}", win.label());
    }
}

#[cfg(target_os = "linux")]
fn allow_shortcuts_while_hidden(shell: &gtk::MenuShell) {
    use gtk::prelude::*;
    for item in shell.children().into_iter().filter_map(|child| child.downcast::<gtk::MenuItem>().ok()) {
        item.connect_can_activate_accel(|item, _signal| item.is_sensitive());
        if let Some(menu) = item.submenu().and_then(|menu| menu.downcast::<gtk::MenuShell>().ok()) {
            allow_shortcuts_while_hidden(&menu);
        }
    }
}

/// Every screen, in physical pixels.
fn screen_areas(win: &tauri::WebviewWindow) -> Vec<ScreenArea> {
    win.available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| ScreenArea {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
        })
        .collect()
}

/// How far each new window steps down and right of its opener on macOS, in
/// points (about a title bar, as AppKit cascades).
#[cfg(target_os = "macos")]
const CASCADE_STEP_POINTS: f64 = 22.0;

/// The size (and, on macOS, the place) of a window opened from `opener`.
/// Windows and Linux place a new window themselves; tao on macOS would put
/// it in the top-left corner over its opener's, so it cascades from it.
fn opened_from(opener: &tauri::WebviewWindow, state: SavedWindowState) -> SavedWindowState {
    #[cfg(target_os = "macos")]
    {
        let scale = opener.scale_factor().unwrap_or(1.0);
        let step = (CASCADE_STEP_POINTS * scale).round() as i32;
        crate::config::cascaded_from(&state, &screen_areas(opener), step)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = opener;
        state.size_only()
    }
}

pub async fn create_app_window(
    app: &AppHandle,
    label: Option<&str>,
    initial_path: Option<&str>,
) -> Result<tauri::WebviewWindow> {
    create_app_window_with(app, label, initial_path, false, None, None).await
}

/// New Window: a window that opens on an empty new session (after a launch
/// at login, beside the windows of the last run).
pub async fn create_fresh_app_window(app: &AppHandle) -> Result<tauri::WebviewWindow> {
    crate::window_session::restore_if_pending(app).await;
    create_app_window_with(app, None, None, true, None, None).await
}

/// A new window on `server`, opened at `initial_path`, whichever window is
/// active. It errors rather than open on another server or unconnected: an
/// explicit [`ServerId::Bundled`] needs the builtin running.
pub async fn create_app_window_on_server(
    app: &AppHandle,
    server: ServerId,
    initial_path: &str,
) -> Result<tauri::WebviewWindow> {
    create_app_window_with(app, None, Some(initial_path), false, Some(&server), None).await
}

/// A window of the last run coming back (`window_session`): its own label
/// (the page keys its theme and storage by it), server, page and frame.
pub async fn restore_app_window(
    app: &AppHandle,
    label: &str,
    server: &ServerId,
    initial_path: &str,
    frame: Option<SavedWindowState>,
) -> Result<tauri::WebviewWindow> {
    create_app_window_with(app, Some(label), Some(initial_path), false, Some(server), frame).await
}

async fn create_app_window_with(
    app: &AppHandle,
    label: Option<&str>,
    initial_path: Option<&str>,
    fresh: bool,
    explicit_server: Option<&ServerId>,
    frame: Option<SavedWindowState>,
) -> Result<tauri::WebviewWindow> {
    let _creation = WINDOW_CREATION_LOCK.lock().await;
    let state: tauri::State<'_, AppState> = app.state();
    let bundled_base_url = state.backend_base_url.lock().await.clone();
    let desktop_token = state.desktop_token.lock().await.clone();
    // An explicit server, else the server of the window you are in, else the
    // builtin while it runs. Never a saved server: those connect only when
    // you choose one.
    let bundled_running = crate::servers::bundled_running(app).await;
    let server = new_window_server(
        explicit_server,
        crate::servers::active_app_window(app).as_deref(),
        &crate::servers::external_map(app),
        bundled_running,
    );
    if let Some(explicit) = explicit_server {
        // Never open unconnected, or on another server, when one was asked for.
        if server.is_none() || (*explicit == ServerId::Bundled && bundled_base_url.is_none()) {
            anyhow::bail!("cannot open a window on the builtin server: it is not running");
        }
    }
    let mut init_script = new_window_init_script(
        server.as_ref(),
        bundled_base_url.as_deref(),
        desktop_token.as_deref(),
        initial_path,
    );
    if fresh {
        init_script.push_str(FRESH_WINDOW_INIT_SCRIPT);
    }
    let window_label = label
        .map(str::to_string)
        .unwrap_or_else(|| next_window_label(app));
    // Register an external server under the new window's own label *before*
    // its frontend bootstraps: `app_backend_status` reads it, and would
    // otherwise report the builtin and override the injected URL. The script
    // and this entry come from the same `server`, so they cannot disagree.
    // `previous` is what the label held, so a failed build can put it back.
    let registered = if let Some(ServerId::External(base)) = server {
        let previous = state
            .window_backend_base_urls
            .lock()
            .unwrap()
            .insert(window_label.clone(), base);
        Some(previous)
    } else {
        None
    };
    // Open at the size of the window you are in, like a browser does, placed
    // the platform's way (`opened_from`). With no window open, reopen at the
    // size and place saved on the last close/quit. A window coming back has
    // its own frame.
    let size = match (frame, target_webview_window(app)) {
        (Some(frame), _) => Some(frame),
        (None, Some(window)) => match window_size(&window) {
            Some(state) => Some(opened_from(&window, state)),
            None => load_window_state(app).ok().flatten().map(SavedWindowState::size_only),
        },
        (None, None) => load_window_state(app).ok().flatten(),
    };
    let built = build_app_window_sized(app, window_label.clone(), init_script, size).await;
    if built.is_err() {
        if let Some(previous) = registered {
            let mut map = state.window_backend_base_urls.lock().unwrap();
            match previous {
                Some(base) => map.insert(window_label, base),
                None => map.remove(&window_label),
            };
        }
    }
    built
}

pub fn target_window_label(app: &AppHandle) -> String {
    let state: tauri::State<'_, AppState> = app.state();
    let label = state.active_window_label.lock().unwrap().clone();
    label
}

/// Multiply the active window's zoom factor by ``factor`` and apply it,
/// clamping to ``[ZOOM_MIN, ZOOM_MAX]`` so the user can't shrink the UI to
/// nothing or blow it up past readable.
pub fn adjust_zoom(app: &AppHandle, factor: f64) {
    let label = target_window_label(app);
    set_window_zoom(app, &label, move |current| current * factor);
}

pub fn set_zoom(app: &AppHandle, value: f64) {
    let label = target_window_label(app);
    set_window_zoom(app, &label, move |_| value);
}

pub fn set_window_zoom(app: &AppHandle, label: &str, update: impl FnOnce(f64) -> f64) {
    // Synchronous: the zoom map is a plain std mutex, so a ⌘+/⌘- press
    // applies immediately from the menu handler instead of taking a
    // spawn → lock → apply detour through the async runtime.
    let state: tauri::State<'_, AppState> = app.state();
    let next = {
        let mut guard = state.window_zoom_factors.lock().unwrap();
        let current = *guard.get(label).unwrap_or(&ZOOM_DEFAULT);
        let next = update(current).clamp(ZOOM_MIN, ZOOM_MAX);
        guard.insert(label.to_string(), next);
        next
    };
    apply_zoom_to_window(app, label, next);
    // The next window opens at the zoom last chosen, here or in any window.
    if let Err(e) = crate::shell_prefs::update(app, |prefs| prefs.zoom = next) {
        log::warn!("could not save the zoom factor: {e:#}");
    }
}

pub fn apply_zoom_to_window(app: &AppHandle, label: &str, factor: f64) {
    if let Some(window) = app.get_webview_window(label) {
        if let Err(e) = window.set_zoom(factor) {
            log::warn!("set_zoom({factor}) failed for {}: {e}", window.label());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_window_takes_the_zoom_of_its_opener_else_the_saved_one() {
        assert_eq!(initial_zoom(Some(1.44), 1.0), 1.44);
        assert_eq!(initial_zoom(None, 1.2), 1.2);
        // An opener at actual size still wins over a saved zoom.
        assert_eq!(initial_zoom(Some(1.0), 1.7), 1.0);
    }

    #[test]
    fn a_new_windows_zoom_stays_within_bounds() {
        assert_eq!(initial_zoom(Some(9.0), 1.0), ZOOM_MAX);
        assert_eq!(initial_zoom(None, 0.1), ZOOM_MIN);
        assert_eq!(initial_zoom(Some(f64::NAN), 1.5), ZOOM_DEFAULT);
    }

    fn external_on(label: &str, base: &str) -> std::collections::HashMap<String, String> {
        std::collections::HashMap::from([(label.to_string(), base.to_string())])
    }

    #[test]
    fn explicit_external_server_overrides_a_bundled_active_window() {
        let other = ServerId::External("https://other.example".into());
        let server = new_window_server(Some(&other), Some("main"), &Default::default(), true);
        assert_eq!(server, Some(other));
    }

    #[test]
    fn explicit_bundled_server_overrides_an_external_active_window() {
        let external = external_on("main", "https://other.example");
        let server = new_window_server(Some(&ServerId::Bundled), Some("main"), &external, true);
        assert_eq!(server, Some(ServerId::Bundled));
    }

    #[test]
    fn explicit_external_server_needs_no_running_builtin() {
        let other = ServerId::External("https://other.example".into());
        assert_eq!(new_window_server(Some(&other), None, &Default::default(), false), Some(other));
    }

    #[test]
    fn explicit_bundled_server_is_refused_while_it_is_not_running() {
        // Never the active window's external server instead.
        let external = external_on("main", "https://other.example");
        assert_eq!(new_window_server(Some(&ServerId::Bundled), Some("main"), &external, false), None);
        assert_eq!(new_window_server(Some(&ServerId::Bundled), None, &Default::default(), false), None);
    }

    #[test]
    fn without_an_explicit_server_the_current_server_is_used() {
        let external = external_on("main-2", "https://other.example");
        for (active, running) in [(Some("main-2"), true), (Some("main"), false), (None, true), (None, false)] {
            assert_eq!(
                new_window_server(None, active, &external, running),
                crate::servers::current_server(active, &external, running),
            );
        }
    }

    #[test]
    fn frontend_commands_carry_a_fresh_id() {
        let first = frontend_command("terminal");
        let second = frontend_command("terminal");
        assert!(second.id > first.id);
        let json = serde_json::to_value(&first).unwrap();
        assert_eq!(json["command"], "terminal");
        assert_eq!(json["id"], first.id);
    }

    #[test]
    fn window_identity_script_defines_both_globals() {
        let script = window_identity_init_script("com.openagentd.desktop", "main-2");

        assert!(script.contains("__OAD_APP_ID__"));
        assert!(script.contains("__OAD_WINDOW_ID__"));
        assert!(script.contains("\"com.openagentd.desktop\""));
        assert!(script.contains("\"main-2\""));
    }

    #[test]
    fn window_identity_script_json_escapes_labels() {
        // A label containing quotes/backslashes must stay a valid JS string
        // literal — `serde_json::to_string` is what guarantees it.
        let script = window_identity_init_script("app", "main\"; alert(1); //");

        assert!(script.contains(r#""main\"; alert(1); //""#));
        assert!(!script.contains(r#"value: "main";"#));
    }

    // The web reads exactly this global (`web/src/lib/fresh-window.ts`).
    #[test]
    fn fresh_window_script_defines_the_web_flag() {
        assert!(FRESH_WINDOW_INIT_SCRIPT.contains("'__OAD_FRESH_WINDOW__', { value: true,"));
    }

    // Release windows load the bundled UI (`frontend_webview_url`) and debug
    // windows a URL under `devUrl`; Tauri counts both as the app's own
    // origin, so no other origin needs IPC. Each remote URL pattern is also
    // compiled once per allowed command at launch: twelve of them cost
    // ~380 ms.
    #[test]
    fn capability_grants_ipc_to_the_app_origin_only() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert!(capability.get("remote").is_none(), "remote origins granted IPC: {}", capability["remote"]);
    }

    // A page of the public web (a browser view or its pop-up) gets Tauri's
    // bridge like every webview, so what keeps it from the app's commands is
    // this: no capability names its window, and none grants another origin.
    #[test]
    fn no_capability_reaches_a_page_of_the_public_web() {
        for (name, file) in [
            ("default", include_str!("../capabilities/default.json")),
            ("island", include_str!("../capabilities/island.json")),
            ("tray", include_str!("../capabilities/tray.json")),
        ] {
            let capability: serde_json::Value = serde_json::from_str(file).unwrap();
            assert!(capability.get("remote").is_none(), "{name} grants IPC to remote origins: {}", capability["remote"]);
            assert!(capability.get("webviews").is_none(), "{name} names webviews, which this test does not check");
            for pattern in capability["windows"].as_array().expect("windows").iter().filter_map(|w| w.as_str()) {
                for label in ["browser/main/shop-example_1a2b", "browser/main-2/shop-example_1a2b/popup-1"] {
                    let matches = match pattern.strip_suffix('*') {
                        Some(prefix) => label.starts_with(prefix),
                        None => pattern == label,
                    };
                    assert!(!matches, "{name}: {pattern} matches the browser view {label}");
                }
            }
        }
    }

    #[test]
    fn dev_window_url_stays_under_dev_url() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let dev_url = config["build"]["devUrl"].as_str().expect("build.devUrl");
        let url = frontend_dev_url(Some(dev_url), "app", "main");
        assert!(
            url.starts_with(&format!("{}/", dev_url.trim_end_matches('/'))),
            "{url} is outside devUrl {dev_url}, so the dev window would get no IPC",
        );
        let moved = frontend_dev_url(Some("http://localhost:5174/"), "app", "main");
        assert!(moved.starts_with("http://localhost:5174/?"), "{moved} ignores an overridden devUrl");
    }

    // The page paints ~150 ms after the window shows; until then the window
    // shows its own background, so it must be the boot page's in each theme.
    #[test]
    fn a_new_window_is_handed_the_openers_theme_pick() {
        assert!(opener_theme_init_script(Some(tauri::Theme::Dark)).contains("__OAD_OPENER_THEME__', { value: 'dark'"));
        assert!(opener_theme_init_script(Some(tauri::Theme::Light)).contains("value: 'light'"));
        // An opener that follows the system hands nothing: the new one follows it too.
        assert_eq!(opener_theme_init_script(None), "");
    }

    // Linux: WebKitGTK does not give system-ui the desktop's font, so the
    // page gets GTK's (web/public/theme-init.js puts it first).
    #[test]
    fn the_desktop_font_reaches_the_page_as_a_js_string() {
        assert!(desktop_font_init_script(Some("Adwaita Sans"))
            .contains("'__OAD_DESKTOP_FONT__', { value: \"Adwaita Sans\","));
        assert!(desktop_font_init_script(Some("Odd\"; alert(1); //")).contains(r#""Odd\"; alert(1); //""#));
        assert_eq!(desktop_font_init_script(None), "");
        assert_eq!(desktop_font_init_script(Some("  ")), "");
    }

    #[test]
    fn window_background_matches_the_boot_page_in_both_themes() {
        let html = include_str!("../../../web/index.html").to_ascii_lowercase();
        let hex = |c: tauri::window::Color| format!("#{:02x}{:02x}{:02x}", c.0, c.1, c.2);
        let light = hex(window_background(tauri::Theme::Light));
        let dark = hex(window_background(tauri::Theme::Dark));
        assert!(html.contains(&format!("background: {light};")), "light {light} is not the boot page's");
        assert!(html.contains(&format!("background: {dark};")), "dark {dark} is not the boot page's");
        assert_ne!(light, dark);
    }
}
