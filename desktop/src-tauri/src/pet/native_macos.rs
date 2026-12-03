use objc2::runtime::{Bool, NSObjectProtocol};
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior, NSWindowOcclusionState, NSWindowSharingType};

fn with_ns_window<T>(window: &tauri::WebviewWindow, f: impl FnOnce(&NSWindow) -> T) -> Option<T> {
    MainThreadMarker::new()?;
    match window.ns_window() {
        // SAFETY: Tauri hands out the window's live NSWindow, and we are on
        // the main thread, where AppKit objects may be used.
        Ok(ptr) if !ptr.is_null() => Some(f(unsafe { &*(ptr as *const NSWindow) })),
        _ => None,
    }
}

/// On every Space but full-screen ones, out of Cmd-` cycling and
/// Mission Control, and out of screen sharing.
pub fn configure(window: &tauri::WebviewWindow) {
    with_ns_window(window, |ns| {
        let behavior = NSWindowCollectionBehavior::CanJoinAllSpaces
            | NSWindowCollectionBehavior::Stationary
            | NSWindowCollectionBehavior::IgnoresCycle;
        if ns.collectionBehavior() != behavior {
            ns.setCollectionBehavior(behavior);
        }
        ns.setHasShadow(false);
        // The window is a transparent sheet over the whole work area, so
        // a meeting app's window picker took it for the window under the
        // pointer and nothing behind it could be picked. Not shareable,
        // it stays out of pickers and captures that honour the flag
        // (ScreenCaptureKit on macOS 15+ may still capture it).
        if ns.sharingType() != NSWindowSharingType::None {
            ns.setSharingType(NSWindowSharingType::None);
        }
        prevent_activation(ns);
    });
}

/// A click on the pet (a poke) must leave the app you are in frontmost.
/// `focusable(false)` only refuses key status: AppKit still activates
/// the whole app on a mouse-down in one of its windows. A
/// non-activating NSPanel avoids that through this same private switch,
/// which plain NSWindows honour too. Windows gets the same from
/// `focusable(false)` (`WS_EX_NOACTIVATE`).
fn prevent_activation(ns: &NSWindow) {
    let set = sel!(_setPreventsActivation:);
    if ns.respondsToSelector(set) {
        // SAFETY: the selector exists on this window (checked above) and
        // takes one BOOL argument.
        let _: () = unsafe { msg_send![ns, _setPreventsActivation: Bool::YES] };
    } else {
        log::warn!("pet: cannot keep clicks from activating the app on this macOS");
    }
}

/// Bring to the front without activating the app.
pub fn show(window: &tauri::WebviewWindow) {
    with_ns_window(window, |ns| ns.orderFrontRegardless());
}

/// Other apps' ordinary windows on screen, front first, in physical
/// pixels of a display at `scale`. Reads frames only (no titles), which
/// needs no Screen Recording permission.
pub fn other_windows(scale: f64) -> Vec<super::geometry::ScreenWindow> {
    use objc2_core_foundation::{CFArray, CFDictionary, CFNumber, CFRetained, CFString, CFType, CGRect};
    use objc2_core_graphics::{
        kCGNullWindowID, kCGWindowAlpha, kCGWindowBounds, kCGWindowLayer, kCGWindowNumber, kCGWindowOwnerPID, CGRectMakeWithDictionaryRepresentation,
        CGWindowListCopyWindowInfo, CGWindowListOption,
    };

    let options = CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
    let Some(list) = CGWindowListCopyWindowInfo(options, kCGNullWindowID) else {
        return Vec::new();
    };
    // SAFETY: CoreGraphics documents the list as an array of
    // dictionaries keyed by CFString.
    let list: CFRetained<CFArray<CFDictionary<CFString, CFType>>> = unsafe { CFRetained::cast_unchecked(list) };
    // SAFETY: the keys are constant CFStrings exported by CoreGraphics.
    let (bounds_key, layer_key, number_key, pid_key, alpha_key) = unsafe { (kCGWindowBounds, kCGWindowLayer, kCGWindowNumber, kCGWindowOwnerPID, kCGWindowAlpha) };
    let own_pid = i64::from(std::process::id());
    let mut found = Vec::new();
    for entry in list.iter() {
        let number = |key: &CFString| entry.get(key).and_then(|v| v.downcast_ref::<CFNumber>().and_then(CFNumber::as_f64));
        if number(layer_key) != Some(0.0) || number(pid_key) == Some(own_pid as f64) || number(alpha_key).is_some_and(|a| a <= 0.0) {
            continue;
        }
        let Some(id) = number(number_key) else { continue };
        let Some(bounds) = entry.get(bounds_key) else { continue };
        let Some(bounds) = bounds.downcast_ref::<CFDictionary>() else { continue };
        let mut rect = CGRect::default();
        // SAFETY: `bounds` is the window's bounds dictionary and `rect`
        // a valid place to write it.
        if !unsafe { CGRectMakeWithDictionaryRepresentation(Some(bounds), &mut rect) } {
            continue;
        }
        found.push(super::geometry::ScreenWindow {
            id: id as u64,
            x: rect.origin.x * scale,
            y: rect.origin.y * scale,
            width: rect.size.width * scale,
            height: rect.size.height * scale,
        });
    }
    found
}

/// Any part of the window is visible: false on a full-screen app's
/// Space, the lock screen, or with the display asleep.
pub fn on_screen(window: &tauri::WebviewWindow) -> bool {
    with_ns_window(window, |ns| ns.occlusionState().contains(NSWindowOcclusionState::Visible)).unwrap_or(true)
}

/// macOS keeps the window off full-screen Spaces itself (see [`configure`]).
pub fn fullscreen_app_in_front() -> bool {
    false
}

/// The Dock's height while it hides itself at the bottom. Blocking:
/// runs `defaults` (once for a Dock that stays up), so call it off the
/// main thread.
pub fn hidden_bar_height() -> Option<f64> {
    super::geometry::read_hidden_dock_height(|key| {
        std::process::Command::new("/usr/bin/defaults")
            .args(["read", "com.apple.dock", key])
            .output()
            .ok()
            .filter(|out| out.status.success())
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
    })
}
