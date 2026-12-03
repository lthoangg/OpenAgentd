use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

// Backend-server config, URL normalisation, and their file format are shared
// with the mobile shell in `openagentd-shell-core`; this module keeps the
// desktop names and adds the `AppHandle` → path adapters.
pub use openagentd_shell_core::backend_config::normalize_base_url as normalize_external_base_url;
pub use openagentd_shell_core::backend_config::{
    normalize_server_name, AppBackendConfig, SavedAppServer,
};
use openagentd_shell_core::backend_config::{
    load_backend_config_from, remove_backend_server_at, save_backend_server_to,
    set_backend_server_enabled_at,
};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct SavedWindowState {
    pub width: u32,
    pub height: u32,
    /// Outer position in physical pixels. Older files have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<i32>,
}

impl SavedWindowState {
    /// The same size with no position, for a window the OS should place.
    pub fn size_only(self) -> Self {
        Self { x: None, y: None, ..self }
    }
}

/// A monitor's area in physical pixels.
#[derive(Clone, Copy, Debug)]
pub struct ScreenArea {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

/// The saved position, if the window's title bar would be on a screen there:
/// its top edge inside one, with at least 100 px of it showing. Otherwise
/// the window opens where the OS puts it (e.g. after a screen was unplugged).
pub fn restorable_position(state: &SavedWindowState, screens: &[ScreenArea]) -> Option<(i32, i32)> {
    const TITLE_BAR: i64 = 40;
    const SHOWING: i64 = 100;
    let (x, y) = (i64::from(state.x?), i64::from(state.y?));
    let right = x + i64::from(state.width);
    screens
        .iter()
        .any(|s| {
            let (sx, sy) = (i64::from(s.x), i64::from(s.y));
            let overlap = right.min(sx + i64::from(s.width)) - x.max(sx);
            y >= sy && y + TITLE_BAR <= sy + i64::from(s.height) && overlap >= SHOWING
        })
        .then_some((x as i32, y as i32))
}

/// Where New Window opens beside `opener`, the way AppKit cascades
/// document windows: the opener's size, one `step` (physical pixels) down
/// and right of it. When that would run past the right or bottom edge of
/// the opener's screen there is no position, and the OS starts the cascade
/// again at the top-left of the screen.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn cascaded_from(opener: &SavedWindowState, screens: &[ScreenArea], step: i32) -> SavedWindowState {
    let placed = (|| {
        let (x, y) = (i64::from(opener.x?), i64::from(opener.y?));
        let screen = screens.iter().find(|s| {
            let (sx, sy) = (i64::from(s.x), i64::from(s.y));
            (sx..sx + i64::from(s.width)).contains(&x) && (sy..sy + i64::from(s.height)).contains(&y)
        })?;
        let (nx, ny) = (x + i64::from(step), y + i64::from(step));
        let fits = nx + i64::from(opener.width) <= i64::from(screen.x) + i64::from(screen.width)
            && ny + i64::from(opener.height) <= i64::from(screen.y) + i64::from(screen.height);
        fits.then(|| (i32::try_from(nx).ok(), i32::try_from(ny).ok()))
    })();
    match placed {
        Some((Some(x), Some(y))) => SavedWindowState { x: Some(x), y: Some(y), ..*opener },
        _ => opener.size_only(),
    }
}

#[derive(Clone, Serialize)]
pub struct AppBackendStatus {
    pub base_url: String,
    pub token: Option<String>,
    pub mode: String,
    pub sidecar_running: bool,
    pub backend_starting: bool,
    pub backend_failed: bool,
    pub external: bool,
    pub supports_bundled: bool,
    pub servers: Vec<SavedAppServer>,
    /// Set while the window is on an account bridge: the computer it
    /// reaches (`account.rs`). Absent on any other server.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_device: Option<crate::account::AccountDevice>,
    /// What each computer called itself when the app was last on it, by
    /// account device id or saved server base URL (shell-core
    /// `computer_names`). Shown in place of a key or an address.
    #[serde(skip_serializing_if = "openagentd_shell_core::ComputerNames::is_empty")]
    pub computer_names: openagentd_shell_core::ComputerNames,
}

pub fn app_config_file(app: &AppHandle, name: &str) -> Result<PathBuf> {
    let dir = app
        .path()
        .app_config_dir()
        .context("resolve app config dir")?;
    std::fs::create_dir_all(&dir).context("create app config dir")?;
    Ok(dir.join(name))
}

pub fn app_backend_config_path(app: &AppHandle) -> Result<PathBuf> {
    app_config_file(app, "desktop-backend.json")
}

pub fn computer_names_path(app: &AppHandle) -> Result<PathBuf> {
    app_config_file(app, "computer-names.json")
}

/// The remembered names; none when the file cannot be read.
pub fn load_computer_names(app: &AppHandle) -> openagentd_shell_core::ComputerNames {
    computer_names_path(app)
        .map(|path| openagentd_shell_core::load_computer_names_from(&path))
        .unwrap_or_default()
}

pub fn window_state_path(app: &AppHandle) -> Result<PathBuf> {
    app_config_file(app, "window-state.json")
}

pub fn load_window_state(app: &AppHandle) -> Result<Option<SavedWindowState>> {
    let path = window_state_path(app)?;
    if !path.exists() {
        return Ok(None);
    }
    let bytes = std::fs::read(&path).with_context(|| format!("read {}", path.display()))?;
    let state: SavedWindowState =
        serde_json::from_slice(&bytes).with_context(|| format!("parse {}", path.display()))?;
    if state.width < 760 || state.height < 560 {
        return Ok(None);
    }
    Ok(Some(state))
}

/// The size worth remembering for a window in this state: `None` while it is
/// minimized or maximized, or smaller than the minimum we restore.
pub fn rememberable_size(
    width: u32,
    height: u32,
    minimized: bool,
    maximized: bool,
) -> Option<SavedWindowState> {
    if minimized || maximized || width < 760 || height < 560 {
        return None;
    }
    Some(SavedWindowState { width, height, x: None, y: None })
}

/// The current size and position of `window`, if it is one worth remembering.
pub fn window_size(window: &tauri::WebviewWindow) -> Option<SavedWindowState> {
    let size = window.inner_size().ok()?;
    let state = rememberable_size(
        size.width,
        size.height,
        window.is_minimized().unwrap_or(false),
        window.is_maximized().unwrap_or(false),
    )?;
    let position = window.outer_position().ok();
    Some(SavedWindowState { x: position.map(|p| p.x), y: position.map(|p| p.y), ..state })
}

pub fn save_window_state(app: &AppHandle, window: &tauri::WebviewWindow) -> Result<()> {
    let Some(state) = window_size(window) else {
        return Ok(());
    };
    let path = window_state_path(app)?;
    let bytes = serde_json::to_vec_pretty(&state).context("serialize window state")?;
    std::fs::write(&path, bytes).with_context(|| format!("write {}", path.display()))
}

pub fn load_app_backend_config(app: &AppHandle) -> Result<AppBackendConfig> {
    load_backend_config_from(&app_backend_config_path(app)?)
}

/// Save `base_url`/`name` to the server list. A server added now starts
/// enabled (watched in the background); one already saved keeps its switch.
pub fn save_app_backend_config(
    app: &AppHandle,
    base_url: Option<&str>,
    name: Option<&str>,
    activate: bool,
) -> Result<()> {
    save_backend_server_to(&app_backend_config_path(app)?, base_url, name, activate, true)
}

pub fn set_app_backend_server_enabled(app: &AppHandle, base_url: &str, enabled: bool) -> Result<()> {
    set_backend_server_enabled_at(&app_backend_config_path(app)?, base_url, enabled)
}

pub fn remove_app_backend_server(app: &AppHandle, base_url: &str) -> Result<()> {
    remove_backend_server_at(&app_backend_config_path(app)?, base_url)
}

/// The notch island's settings (`desktop-island.json`). A missing or
/// unreadable file, or a missing key, takes the default.
#[cfg(any(target_os = "macos", test))]
fn island_settings_from(bytes: Option<&[u8]>) -> crate::island::IslandSettings {
    bytes
        .and_then(|b| serde_json::from_slice(b).ok())
        .unwrap_or_default()
}

#[cfg(target_os = "macos")]
pub fn load_island_settings(app: &AppHandle) -> crate::island::IslandSettings {
    let bytes = app_config_file(app, "desktop-island.json")
        .ok()
        .and_then(|path| std::fs::read(path).ok());
    island_settings_from(bytes.as_deref())
}

pub fn save_island_settings(app: &AppHandle, settings: &crate::island::IslandSettings) -> Result<()> {
    let path = app_config_file(app, "desktop-island.json")?;
    let bytes = serde_json::to_vec_pretty(settings).context("serialize island settings")?;
    std::fs::write(&path, bytes).with_context(|| format!("write {}", path.display()))
}

/// The desktop pet's settings (`desktop-pet.json`). A missing or unreadable
/// file, or a missing key, takes the default (the pet off).
fn pet_settings_from(bytes: Option<&[u8]>) -> crate::pet::settings::PetSettings {
    bytes
        .and_then(|b| serde_json::from_slice(b).ok())
        .unwrap_or_default()
}

pub fn load_pet_settings(app: &AppHandle) -> crate::pet::settings::PetSettings {
    match app_config_file(app, "desktop-pet.json") {
        Ok(path) => read_pet_settings(&path),
        Err(_) => crate::pet::settings::PetSettings::default(),
    }
}

pub fn save_pet_settings(app: &AppHandle, settings: &crate::pet::settings::PetSettings) -> Result<()> {
    write_pet_settings(&app_config_file(app, "desktop-pet.json")?, settings)
}

/// The settings at `path`; defaults when there are none. A file that does
/// not read is kept beside it (`.unreadable`) and said in the log, rather
/// than silently replaced by the next save.
fn read_pet_settings(path: &std::path::Path) -> crate::pet::settings::PetSettings {
    let Ok(bytes) = std::fs::read(path) else {
        return crate::pet::settings::PetSettings::default();
    };
    if serde_json::from_slice::<serde_json::Value>(&bytes).is_err() {
        log::warn!("pet: {} does not read; kept as .unreadable, using defaults", path.display());
        let _ = std::fs::copy(path, path.with_extension("json.unreadable"));
    }
    pet_settings_from(Some(&bytes))
}

/// Replace the file whole (a temp file renamed into place): a crash leaves
/// the old settings or the new, never half of them.
fn write_pet_settings(path: &std::path::Path, settings: &crate::pet::settings::PetSettings) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(settings).context("serialize pet settings")?;
    openagentd_shell_core::private_file::write(path, &bytes).with_context(|| format!("write {}", path.display()))
}

/// Each app window's explicit theme pick (`desktop-window-theme.json`, label
/// → `"light"` / `"dark"`). The page keeps its preference in webview
/// storage, which the shell cannot read before the page loads; this copy
/// lets a new window open with the background its page will paint.
type WindowThemes = BTreeMap<String, String>;

fn window_themes_from(bytes: Option<&[u8]>) -> WindowThemes {
    bytes
        .and_then(|b| serde_json::from_slice(b).ok())
        .unwrap_or_default()
}

fn theme_named(name: &str) -> Option<tauri::Theme> {
    match name {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    }
}

/// The pick saved for `label`; `None` follows the system.
fn window_theme_in(themes: &WindowThemes, label: &str) -> Option<tauri::Theme> {
    themes.get(label).and_then(|name| theme_named(name))
}

/// `themes` with `label` set to `theme`, or cleared for the system theme.
fn with_window_theme(mut themes: WindowThemes, label: &str, theme: Option<tauri::Theme>) -> WindowThemes {
    match theme {
        Some(tauri::Theme::Dark) => themes.insert(label.to_string(), "dark".into()),
        Some(_) => themes.insert(label.to_string(), "light".into()),
        None => themes.remove(label),
    };
    themes
}

fn read_window_themes(app: &AppHandle) -> WindowThemes {
    let bytes = app_config_file(app, "desktop-window-theme.json")
        .ok()
        .and_then(|path| std::fs::read(path).ok());
    window_themes_from(bytes.as_deref())
}

pub fn saved_window_theme(app: &AppHandle, label: &str) -> Option<tauri::Theme> {
    window_theme_in(&read_window_themes(app), label)
}

pub fn save_window_theme(app: &AppHandle, label: &str, theme: Option<tauri::Theme>) -> Result<()> {
    let themes = read_window_themes(app);
    if window_theme_in(&themes, label) == theme {
        return Ok(());
    }
    let path = app_config_file(app, "desktop-window-theme.json")?;
    let bytes = serde_json::to_vec_pretty(&with_window_theme(themes, label, theme))
        .context("serialize window themes")?;
    std::fs::write(&path, bytes).with_context(|| format!("write {}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn window_theme_picks_are_kept_per_window_and_cleared_for_system() {
        let themes = with_window_theme(WindowThemes::new(), "main", Some(tauri::Theme::Dark));
        let themes = with_window_theme(themes, "main-2", Some(tauri::Theme::Light));
        assert_eq!(window_theme_in(&themes, "main"), Some(tauri::Theme::Dark));
        assert_eq!(window_theme_in(&themes, "main-2"), Some(tauri::Theme::Light));
        assert_eq!(window_theme_in(&themes, "main-3"), None);

        let themes = with_window_theme(themes, "main", None);
        assert_eq!(window_theme_in(&themes, "main"), None);
        assert_eq!(window_theme_in(&themes, "main-2"), Some(tauri::Theme::Light));
    }

    #[test]
    fn unreadable_window_theme_files_follow_the_system() {
        assert!(window_themes_from(None).is_empty());
        assert!(window_themes_from(Some(b"not json")).is_empty());
        let odd = window_themes_from(Some(br#"{"main": "sepia"}"#));
        assert_eq!(window_theme_in(&odd, "main"), None);
    }

    #[test]
    fn island_settings_default_per_key_and_read_older_files() {
        let defaults = crate::island::IslandSettings::default();
        assert_eq!(island_settings_from(None), defaults);
        assert_eq!(island_settings_from(Some(b"not json")), defaults);
        // The first version stored only the switch.
        let old = island_settings_from(Some(br#"{"enabled": false}"#));
        assert_eq!(old, crate::island::IslandSettings { enabled: false, ..defaults });
        let opted_in = island_settings_from(Some(br#"{"showWhenFrontmost": true}"#));
        assert!(opted_in.enabled && opted_in.show_when_frontmost);
    }

    #[test]
    fn pet_settings_survive_a_round_trip_and_default_per_key() {
        use crate::pet::settings::{PetColour, PetPosition, PetSettings};
        let defaults = PetSettings::default();
        assert_eq!(pet_settings_from(None), defaults);
        assert_eq!(pet_settings_from(Some(b"not json")), defaults);
        let partial = pet_settings_from(Some(br#"{"enabled": true, "colour": "bark"}"#));
        assert_eq!(partial, PetSettings { enabled: true, colour: PetColour::Bark, ..PetSettings::default() });
        let saved = PetSettings {
            enabled: true,
            position: Some(PetPosition { display: "LG".into(), x: 0.4, y: 0.6, at: None }),
            ..PetSettings::default()
        };
        let bytes = serde_json::to_vec(&saved).unwrap();
        assert_eq!(pet_settings_from(Some(&bytes)), saved);
    }

    // A crash mid-save could leave half a file, which read as "no settings":
    // the pet turned itself off and forgot its place without a word.
    #[test]
    fn pet_settings_are_replaced_whole_and_an_unreadable_file_is_set_aside() {
        use crate::pet::settings::PetSettings;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("desktop-pet.json");
        let on = PetSettings { enabled: true, ..PetSettings::default() };
        write_pet_settings(&path, &on).unwrap();
        assert_eq!(read_pet_settings(&path), on);
        let names = |dir: &std::path::Path| {
            let mut names: Vec<String> = std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
            names.sort();
            names
        };
        assert_eq!(names(dir.path()), ["desktop-pet.json"], "no temp file left behind");

        std::fs::write(&path, br#"{"enabled": tr"#).unwrap();
        assert_eq!(read_pet_settings(&path), PetSettings::default());
        assert_eq!(names(dir.path()), ["desktop-pet.json", "desktop-pet.json.unreadable"]);
        assert_eq!(std::fs::read(dir.path().join("desktop-pet.json.unreadable")).unwrap(), br#"{"enabled": tr"#);
    }

    #[test]
    fn a_normal_window_size_is_remembered() {
        let size = rememberable_size(1600, 1000, false, false).unwrap();
        assert_eq!((size.width, size.height), (1600, 1000));
    }

    #[test]
    fn minimized_maximized_or_tiny_windows_are_not_remembered() {
        assert!(rememberable_size(1600, 1000, true, false).is_none());
        assert!(rememberable_size(1600, 1000, false, true).is_none());
        assert!(rememberable_size(700, 1000, false, false).is_none());
        assert!(rememberable_size(1600, 500, false, false).is_none());
    }

    #[test]
    fn window_state_files_without_a_position_still_restore_the_size() {
        let old: SavedWindowState = serde_json::from_slice(br#"{"width": 1600, "height": 1000}"#).unwrap();
        assert_eq!((old.width, old.height, old.x, old.y), (1600, 1000, None, None));
    }

    fn at(x: i32, y: i32) -> SavedWindowState {
        SavedWindowState { width: 1280, height: 820, x: Some(x), y: Some(y) }
    }

    const LAPTOP: ScreenArea = ScreenArea { x: 0, y: 0, width: 2880, height: 1800 };
    const EXTERNAL: ScreenArea = ScreenArea { x: 2880, y: -200, width: 3840, height: 2160 };

    #[test]
    fn a_window_reopens_where_it_was_on_any_screen() {
        assert_eq!(restorable_position(&at(100, 80), &[LAPTOP]), Some((100, 80)));
        assert_eq!(restorable_position(&at(3000, -100), &[LAPTOP, EXTERNAL]), Some((3000, -100)));
    }

    #[test]
    fn a_window_whose_title_bar_is_off_screen_opens_at_the_default_place() {
        // The external screen was unplugged.
        assert_eq!(restorable_position(&at(3000, -100), &[LAPTOP]), None);
        // Title bar above the top of the screen, or only a sliver showing.
        assert_eq!(restorable_position(&at(100, -300), &[LAPTOP]), None);
        assert_eq!(restorable_position(&at(2850, 80), &[LAPTOP]), None);
        // No position saved yet.
        let size_only = SavedWindowState { x: None, y: None, ..at(0, 0) };
        assert_eq!(restorable_position(&size_only, &[LAPTOP]), None);
    }

    // ── cascaded_from ───────────────────────────────────────────────────

    #[test]
    fn a_new_window_opens_one_step_down_and_right_of_its_opener() {
        let next = cascaded_from(&at(400, 160), &[LAPTOP], 44);
        assert_eq!((next.width, next.height, next.x, next.y), (1280, 820, Some(444), Some(204)));
    }

    #[test]
    fn a_new_window_cascades_on_its_openers_screen() {
        let next = cascaded_from(&at(3000, -100), &[LAPTOP, EXTERNAL], 44);
        assert_eq!((next.x, next.y), (Some(3044), Some(-56)));
    }

    #[test]
    fn a_cascade_that_would_leave_the_screen_starts_again_where_the_os_puts_it() {
        // Past the bottom edge (1800), then past the right edge (2880).
        let low = cascaded_from(&at(100, 960), &[LAPTOP], 44);
        assert_eq!((low.width, low.height, low.x, low.y), (1280, 820, None, None));
        let right = cascaded_from(&at(1580, 100), &[LAPTOP], 44);
        assert_eq!((right.x, right.y), (None, None));
    }

    #[test]
    fn an_opener_without_a_position_gives_only_its_size() {
        let unplaced = SavedWindowState { x: None, y: None, ..at(0, 0) };
        let next = cascaded_from(&unplaced, &[LAPTOP], 44);
        assert_eq!((next.width, next.x, next.y), (1280, None, None));
    }
}
