//! The status bar tap on iOS, told to the page as `status-bar-tap`.
//!
//! iOS scrolls a page's main scroll view on a status bar tap; this app
//! scrolls inside elements, so the native side catches the tap instead:
//! `ios-widget/App/StatusBarTapBridge.swift` answers the web view's own
//! scroll view when iOS asks whether the tap may scroll it, and this module
//! emits the event. The page takes the topmost visible scroller to its
//! start (`web/src/lib/page/status-bar-scroll.ts`).
//!
//! The iOS 27 simulator never asks that question, so only a real iPhone
//! shows whether the tap arrives.

#[cfg(target_os = "ios")]
use std::sync::OnceLock;
use tauri::AppHandle;

/// The event the page gets after a status bar tap (iOS).
#[cfg(target_os = "ios")]
pub const STATUS_BAR_TAP_EVENT: &str = "status-bar-tap";

#[cfg(target_os = "ios")]
static APP: OnceLock<AppHandle> = OnceLock::new();

#[cfg(target_os = "ios")]
extern "C" fn tapped() {
    use tauri::Emitter;
    if let Some(app) = APP.get() {
        let _ = app.emit(STATUS_BAR_TAP_EVENT, "tap");
    }
}

/// Starts catching status bar taps. Call once from `setup`, after the
/// windows exist.
pub fn install(app: &AppHandle) {
    #[cfg(target_os = "ios")]
    {
        extern "C" {
            fn openagentd_status_bar_tap_install(on_tap: Option<extern "C" fn()>);
        }
        let _ = APP.set(app.clone());
        unsafe { openagentd_status_bar_tap_install(Some(tapped)) };
    }
    #[cfg(not(target_os = "ios"))]
    let _ = app;
}
