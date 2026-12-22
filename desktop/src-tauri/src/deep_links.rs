//! Deep links: one window per link, delivered once.
//!
//! The plugin reports every URL to the whole app (`deep-link://new-url`) and
//! keeps the last one for replay (`getCurrent`). A window other than `main`
//! would miss the link, and a new `main` window would run an old one again.
//! The shell routes instead: each URL goes to the last active normal window —
//! one is created when none is open — once, as `desktop-deep-link` to that
//! window's page, which runs every delivery id once (its hooks). Links may
//! carry one-time codes, so nothing here is logged.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Listener, Manager};

use crate::AppState;

/// How long routing waits for the window the launch path is building before
/// creating one itself. A launch builds its window well within this; a link
/// that arrives with no window open (every window closed, a launch at login)
/// waits it out once.
const WINDOW_WAIT: Duration = Duration::from_secs(2);
/// The page registers its listener while it mounts, which can outlast a slow
/// backend start: each delivery is repeated until then. The page runs every
/// id once, so the repeats are harmless.
const DELIVERY_ATTEMPTS: u32 = 40;
const DELIVERY_GAP: Duration = Duration::from_millis(500);

static NEXT_DELIVERY_ID: AtomicU64 = AtomicU64::new(1);

/// The run's start, in whole milliseconds since the epoch. Delivery ids
/// carry it, so they stay unique across app runs: the page remembers the ids
/// it ran (sessionStorage), and a remembered id from an earlier run must
/// never drop a new run's link.
fn run_start_ms() -> u64 {
    static RUN_START: OnceLock<u64> = OnceLock::new();
    *RUN_START.get_or_init(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| u64::try_from(since.as_millis()).unwrap_or(u64::MAX))
    })
}

/// One delivery's id: the run's start and the delivery's counter, as a
/// string. The page runs every id once, across reloads.
fn delivery_id(run_start_ms: u64, counter: u64) -> String {
    format!("{run_start_ms}-{counter}")
}

/// One routing: the delivery id the page runs once, and the links.
#[derive(Clone, serde::Serialize)]
struct Delivery {
    id: String,
    urls: Vec<String>,
}

/// Route the deep links the plugin reports, and the ones its startup kept.
///
/// The plugin's own startup emit runs before this listener exists (its init
/// reads the command line; on Windows/Linux a second instance's links arrive
/// through the single-instance plugin before the app is built). The URLs it
/// kept are routed here, once, at startup.
pub fn start(app: AppHandle) {
    if let Some(plugin) = app.try_state::<tauri_plugin_deep_link::DeepLink<tauri::Wry>>() {
        if let Ok(Some(urls)) = plugin.get_current() {
            let urls: Vec<String> = urls.into_iter().map(|url| url.to_string()).collect();
            if !urls.is_empty() {
                route(app.clone(), urls);
            }
        }
    }
    let handle = app.clone();
    app.listen("deep-link://new-url", move |event| {
        let Ok(urls) = serde_json::from_str::<Vec<String>>(event.payload()) else {
            return;
        };
        if urls.is_empty() {
            return;
        }
        route(handle.clone(), urls);
    });
}

fn route(app: AppHandle, urls: Vec<String>) {
    tauri::async_runtime::spawn(async move {
        let Some(label) = target_window(&app).await else {
            return;
        };
        let delivery = Delivery {
            id: delivery_id(run_start_ms(), NEXT_DELIVERY_ID.fetch_add(1, Ordering::Relaxed)),
            urls,
        };
        for _ in 0..DELIVERY_ATTEMPTS {
            if app.get_webview_window(label.as_str()).is_none() {
                return;
            }
            let _ = app.emit_to(
                tauri::EventTarget::webview_window(label.as_str()),
                "desktop-deep-link",
                delivery.clone(),
            );
            tokio::time::sleep(DELIVERY_GAP).await;
        }
    });
}

/// The window a link goes to: the last active normal window, else one that
/// appears within [`WINDOW_WAIT`] (the launch path is still building it),
/// else a new one. `None` only when even a new window cannot be built.
async fn target_window(app: &AppHandle) -> Option<String> {
    if let Some(label) = existing_target(app) {
        return Some(label);
    }
    let deadline = Instant::now() + WINDOW_WAIT;
    while Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(100)).await;
        if let Some(label) = existing_target(app) {
            return Some(label);
        }
    }
    match crate::window::create_app_window(app, None, None).await {
        Ok(window) => Some(window.label().to_string()),
        Err(e) => {
            log::warn!("deep link: could not open a window for it: {e:#}");
            None
        }
    }
}

/// The last active normal window, else any normal window. Overlays (tray
/// popup, island, agent pages) are never a target: they hold no backend and
/// run no app page.
fn existing_target(app: &AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let active = state.active_window_label.lock().unwrap().clone();
    let open: Vec<String> = app.webview_windows().into_keys().collect();
    normal_target(&active, &open)
}

/// The open window a link goes to: the last active one when it is open and
/// normal, else the first normal window in `open`, else `None` (only
/// overlays open, or none open).
fn normal_target(active: &str, open: &[String]) -> Option<String> {
    let is_open = |label: &str| open.iter().any(|open_label| open_label == label);
    if is_open(active) && !crate::window::is_overlay_window(active) {
        return Some(active.to_string());
    }
    open.iter()
        .find(|label| !crate::window::is_overlay_window(label))
        .cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opened(labels: &[&str]) -> Vec<String> {
        labels.iter().map(|l| l.to_string()).collect()
    }

    #[test]
    fn a_link_goes_to_the_active_normal_window_else_to_a_normal_one() {
        let open = opened(&["main", "main-2"]);
        assert_eq!(normal_target("main-2", &open).as_deref(), Some("main-2"));
        // The active label points at a closed window: a normal window takes it.
        assert_eq!(normal_target("main-9", &open).as_deref(), Some("main"));
        // An overlay is never a target, even as the active label.
        let mixed = opened(&[crate::island::ISLAND_WINDOW, "main"]);
        assert_eq!(normal_target(crate::island::ISLAND_WINDOW, &mixed).as_deref(), Some("main"));
        let overlays_only = opened(&[crate::tray_popup::TRAY_POPUP_WINDOW, crate::island::ISLAND_WINDOW]);
        assert_eq!(normal_target("main", &overlays_only), None);
        // No window open: routing creates one.
        assert_eq!(normal_target("main", &[]), None);
    }

    #[test]
    fn delivery_ids_carry_the_run_start_so_a_restart_never_repeats_one() {
        assert_eq!(delivery_id(1_700_000_000_123, 7), "1700000000123-7");
        // The same counter in a later run is a different id.
        assert_ne!(delivery_id(1_700_000_000_123, 7), delivery_id(1_700_000_000_124, 7));
        // The same run counts up.
        assert_ne!(delivery_id(1_700_000_000_123, 7), delivery_id(1_700_000_000_123, 8));
    }
}
