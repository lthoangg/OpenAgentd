pub fn configure(_window: &tauri::WebviewWindow) {}

pub fn show(window: &tauri::WebviewWindow) {
    let _ = window.show();
}

pub fn on_screen(_window: &tauri::WebviewWindow) -> bool {
    true
}

pub fn fullscreen_app_in_front() -> bool {
    false
}

pub fn hidden_bar_height() -> Option<f64> {
    None
}

pub fn other_windows(_scale: f64) -> Vec<super::geometry::ScreenWindow> {
    Vec::new()
}
