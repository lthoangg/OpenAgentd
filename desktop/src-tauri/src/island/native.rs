//! AppKit calls for the island window and the displays (macOS only).

use super::geometry::{Rect, ScreenInfo};
use objc2::runtime::NSObjectProtocol;
use objc2::{sel, MainThreadMarker};
use objc2_app_kit::{NSEvent, NSMainMenuWindowLevel, NSScreen, NSWindow, NSWindowCollectionBehavior};
use objc2_foundation::{NSPoint, NSRect, NSSize};

fn rect(r: NSRect) -> Rect {
    Rect { x: r.origin.x, y: r.origin.y, width: r.size.width, height: r.size.height }
}

fn info(screen: &NSScreen) -> ScreenInfo {
    let frame = rect(screen.frame());
    let visible = rect(screen.visibleFrame());
    // The notch APIs arrived in macOS 12; the app supports 11.
    let (safe_top, aux_left_width, aux_right_width) = if screen.respondsToSelector(sel!(safeAreaInsets))
        && screen.respondsToSelector(sel!(auxiliaryTopLeftArea))
    {
        (
            screen.safeAreaInsets().top,
            screen.auxiliaryTopLeftArea().size.width,
            screen.auxiliaryTopRightArea().size.width,
        )
    } else {
        (0.0, 0.0, 0.0)
    };
    let scale = screen.backingScaleFactor();
    ScreenInfo { frame, visible_top: visible.y + visible.height, safe_top, aux_left_width, aux_right_width, scale }
}

/// Every display, primary first. Empty off the main thread.
pub fn screens() -> Vec<ScreenInfo> {
    let Some(mtm) = MainThreadMarker::new() else {
        return Vec::new();
    };
    NSScreen::screens(mtm).iter().map(|screen| info(&screen)).collect()
}

/// The pointer in screen coordinates (the same space as window frames).
/// None off the main thread.
pub fn mouse_location() -> Option<(f64, f64)> {
    MainThreadMarker::new()?;
    let point = NSEvent::mouseLocation();
    Some((point.x, point.y))
}

fn with_ns_window(window: &tauri::WebviewWindow, f: impl FnOnce(&NSWindow)) {
    if MainThreadMarker::new().is_none() {
        log::warn!("island: AppKit call off the main thread skipped");
        return;
    }
    match window.ns_window() {
        // SAFETY: Tauri hands out the window's live NSWindow, and we are on
        // the main thread, where AppKit objects may be used.
        Ok(ptr) if !ptr.is_null() => f(unsafe { &*(ptr as *const NSWindow) }),
        _ => log::warn!("island: no native window"),
    }
}

/// Above the menu bar, on every Space but full-screen ones (macOS keeps
/// a plain window off them), out of Cmd-` cycling and Mission Control.
pub fn configure(window: &tauri::WebviewWindow) {
    with_ns_window(window, |ns| {
        ns.setLevel(NSMainMenuWindowLevel + 3);
        ns.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        ns.setHasShadow(false);
        // Clicks pass through until the pointer is over the pill.
        ns.setIgnoresMouseEvents(true);
    });
}

/// Move to `frame` and bring to the front without activating the app.
/// Clicks pass through until the pointer is over the pill again.
pub fn place(window: &tauri::WebviewWindow, frame: Rect) {
    with_ns_window(window, |ns| {
        let target = NSRect::new(NSPoint::new(frame.x, frame.y), NSSize::new(frame.width, frame.height));
        ns.setFrame_display(target, true);
        ns.setIgnoresMouseEvents(true);
        ns.orderFrontRegardless();
    });
}

/// Let clicks through to whatever is below (the menu bar), or take them.
pub fn set_click_through(window: &tauri::WebviewWindow, through: bool) {
    with_ns_window(window, |ns| ns.setIgnoresMouseEvents(through));
}
