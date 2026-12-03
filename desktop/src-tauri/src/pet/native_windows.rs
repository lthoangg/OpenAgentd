/// Out of screen sharing: the window is a transparent sheet over the
/// whole work area, so a meeting app's window picker listed or picked it
/// instead of the window behind it. A tool window is left out of window
/// lists (Alt-Tab, Chrome's and Zoom's pickers), and the display
/// affinity keeps it out of captures (Windows 10 2004 and later).
pub fn configure(window: &tauri::WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongPtrW, SetWindowDisplayAffinity, SetWindowLongPtrW, GWL_EXSTYLE, WDA_EXCLUDEFROMCAPTURE, WS_EX_TOOLWINDOW,
    };
    let Ok(hwnd) = window.hwnd() else { return };
    // SAFETY: `hwnd` is this app window's live handle; both calls only
    // change its own styles.
    unsafe {
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let tool = WS_EX_TOOLWINDOW.0 as isize;
        if ex & tool == 0 {
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex | tool);
        }
        if let Err(e) = SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) {
            log::warn!("pet: cannot keep the window out of screen captures: {e}");
        }
    }
}

pub fn show(window: &tauri::WebviewWindow) {
    let _ = window.show();
}

pub fn on_screen(_window: &tauri::WebviewWindow) -> bool {
    true
}

/// A full-screen app (a game, a video) or a presentation is in front,
/// as Windows decides it for its own notifications.
pub fn fullscreen_app_in_front() -> bool {
    use windows::Win32::UI::Shell::{
        SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
    };
    // SAFETY: takes no arguments and only reads the shell's state.
    match unsafe { SHQueryUserNotificationState() } {
        Ok(state) => state == QUNS_BUSY || state == QUNS_RUNNING_D3D_FULL_SCREEN || state == QUNS_PRESENTATION_MODE,
        Err(_) => false,
    }
}

/// The taskbar's height (logical px) while it hides itself at the
/// bottom of the screen.
pub fn hidden_bar_height() -> Option<f64> {
    use windows::Win32::UI::Shell::{SHAppBarMessage, ABE_BOTTOM, ABM_GETSTATE, ABM_GETTASKBARPOS, ABS_AUTOHIDE, APPBARDATA};
    /// The Windows 11 taskbar; Windows 10's is a little shorter.
    const TASKBAR_HEIGHT: f64 = 48.0;
    let mut data = APPBARDATA { cbSize: std::mem::size_of::<APPBARDATA>() as u32, ..Default::default() };
    // SAFETY: `data` is a valid, sized APPBARDATA for both queries.
    let state = unsafe { SHAppBarMessage(ABM_GETSTATE, &mut data) } as u32;
    if state & ABS_AUTOHIDE == 0 {
        return None;
    }
    // SAFETY: as above.
    let found = unsafe { SHAppBarMessage(ABM_GETTASKBARPOS, &mut data) } != 0;
    (found && data.uEdge == ABE_BOTTOM).then_some(TASKBAR_HEIGHT)
}

/// Other apps' ordinary windows on screen, front first, in physical
/// pixels (the app is per-monitor DPI aware). Reads frames only.
pub fn other_windows(_scale: f64) -> Vec<super::geometry::ScreenWindow> {
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, LPARAM, RECT};
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED, DWMWA_EXTENDED_FRAME_BOUNDS};
    use windows::Win32::UI::WindowsAndMessaging::{
        EnumWindows, GetWindowLongW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, WS_EX_TOOLWINDOW,
    };

    struct Found {
        own_pid: u32,
        windows: Vec<super::geometry::ScreenWindow>,
    }

    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        // SAFETY: `lparam` is the `Found` passed to EnumWindows below,
        // alive and not otherwise borrowed for the whole enumeration.
        let found = unsafe { &mut *(lparam.0 as *mut Found) };
        // SAFETY: plain queries about a window EnumWindows handed us.
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() {
                return BOOL(1);
            }
            if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 {
                return BOOL(1);
            }
            let mut pid = 0u32;
            GetWindowThreadProcessId(hwnd, Some(&mut pid));
            if pid == found.own_pid {
                return BOOL(1);
            }
            // Suspended UWP apps and windows on other virtual desktops
            // are "cloaked": visible to the API, not on screen.
            let mut cloaked = 0u32;
            let size = std::mem::size_of::<u32>() as u32;
            if DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), size).is_ok() && cloaked != 0 {
                return BOOL(1);
            }
            // The frame without the invisible resize borders.
            let mut rect = RECT::default();
            let size = std::mem::size_of::<RECT>() as u32;
            if DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, (&mut rect as *mut RECT).cast(), size).is_err() {
                return BOOL(1);
            }
            found.windows.push(super::geometry::ScreenWindow {
                id: hwnd.0 as usize as u64,
                x: f64::from(rect.left),
                y: f64::from(rect.top),
                width: f64::from(rect.right - rect.left),
                height: f64::from(rect.bottom - rect.top),
            });
        }
        BOOL(1)
    }

    let mut found = Found { own_pid: std::process::id(), windows: Vec::new() };
    // SAFETY: `each` only touches `found` through `lparam`, and the
    // enumeration finishes before `found` goes out of scope.
    let _ = unsafe { EnumWindows(Some(each), LPARAM(&mut found as *mut Found as isize)) };
    found.windows
}
