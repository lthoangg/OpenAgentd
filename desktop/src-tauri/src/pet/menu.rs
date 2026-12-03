//! The pet's right-click menu.

use anyhow::{Context, Result};
use serde::Deserialize;
use tauri::{AppHandle, WebviewWindow};

use super::settings::{PetCharacter, PetMovement, PetSettingsPatch};
use super::*;

/// Sent to the pet page when a menu item changes its bubbles.
pub const PET_MENU_EVENT: &str = "pet-menu-action";
/// Sent to the pet page when a session was read somewhere.
pub const PET_SESSION_READ_EVENT: &str = "pet-session-read";
/// Unread notifications listed in the menu, at most.
const MENU_MAX_UNREAD: usize = 6;
/// A notification title in the menu is cut to this many characters.
const MENU_TITLE_MAX: usize = 48;

/// An unread bubble the page lists in the menu.
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct MenuUnread {
    pub id: String,
    pub title: String,
}

/// What a pet menu item does. Items the tray has too (open the app, a new
/// session, settings, hide the pet) reuse the tray's ids instead.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PetMenuAction<'a> {
    Open(&'a str),
    Clear,
    Movement(PetMovement),
    Character(PetCharacter),
    /// Back to its default place: the primary display's bottom edge.
    Home,
    /// Onto the bottom edge of the display at this index ([`display_rows`]).
    Display(usize),
}

fn movement_key(movement: PetMovement) -> &'static str {
    match movement {
        PetMovement::Still => "still",
        PetMovement::Calm => "calm",
        PetMovement::Playful => "playful",
        PetMovement::Chaotic => "chaotic",
    }
}

const CHARACTERS: [(PetCharacter, &str, &str); 3] = [(PetCharacter::Cat, "cat", "Cat"), (PetCharacter::Duck, "duck", "Duck"), (PetCharacter::Crab, "crab", "Crab")];

fn character_key(character: PetCharacter) -> &'static str {
    CHARACTERS.iter().find(|(c, _, _)| *c == character).map_or("cat", |(_, key, _)| key)
}

pub fn menu_id(action: PetMenuAction) -> String {
    match action {
        PetMenuAction::Open(id) => format!("pet:open:{id}"),
        PetMenuAction::Clear => "pet:clear".to_string(),
        PetMenuAction::Movement(m) => format!("pet:movement:{}", movement_key(m)),
        PetMenuAction::Character(c) => format!("pet:character:{}", character_key(c)),
        PetMenuAction::Home => "pet:home".to_string(),
        PetMenuAction::Display(index) => format!("pet:display:{index}"),
    }
}

/// The displays to offer under "Show on Display" (none with only one): the
/// index, a name (two of one model numbered), and whether the pet is there.
pub fn display_rows(displays: &[DisplayInfo], saved: Option<&PetPosition>) -> Vec<(usize, String, bool)> {
    if displays.len() < 2 {
        return Vec::new();
    }
    let here = pick_display(displays, saved);
    displays
        .iter()
        .enumerate()
        .map(|(index, d)| {
            let twins: Vec<usize> = displays.iter().enumerate().filter(|(_, o)| o.name == d.name).map(|(i, _)| i).collect();
            let name = if d.name.trim().is_empty() { "Display".to_string() } else { d.name.clone() };
            let label = match twins.iter().position(|&i| i == index) {
                Some(n) if twins.len() > 1 => format!("{name} ({})", n + 1),
                _ => name,
            };
            (index, label, here.is_some_and(|h| same_display(h, d)))
        })
        .collect()
}

/// Where "Show on Display" puts the pet: the middle of its bottom edge.
pub fn position_on(display: &DisplayInfo) -> PetPosition {
    PetPosition { display: display.name.clone(), x: 0.5, y: 1.0, at: Some((display.work.x, display.work.y)) }
}

pub fn parse_menu_id(id: &str) -> Option<PetMenuAction<'_>> {
    let rest = id.strip_prefix("pet:")?;
    if rest == "clear" {
        return Some(PetMenuAction::Clear);
    }
    if rest == "home" {
        return Some(PetMenuAction::Home);
    }
    if let Some(index) = rest.strip_prefix("display:") {
        return index.parse().ok().map(PetMenuAction::Display);
    }
    if let Some(notification_id) = rest.strip_prefix("open:").filter(|n| !n.is_empty()) {
        return Some(PetMenuAction::Open(notification_id));
    }
    if let Some(key) = rest.strip_prefix("character:") {
        return CHARACTERS.iter().find(|(_, k, _)| *k == key).map(|(c, _, _)| PetMenuAction::Character(*c));
    }
    let movement = match rest.strip_prefix("movement:")? {
        "still" => PetMovement::Still,
        "calm" => PetMovement::Calm,
        "playful" => PetMovement::Playful,
        "chaotic" => PetMovement::Chaotic,
        _ => return None,
    };
    Some(PetMenuAction::Movement(movement))
}

/// The rows of one menu section (questions, or unread): the newest few,
/// titles cut to fit, and whether each can be opened (only a notification
/// about a session can).
pub fn unread_rows(unread: &[MenuUnread], openable: impl Fn(&str) -> bool) -> Vec<(String, String, bool)> {
    unread
        .iter()
        .take(MENU_MAX_UNREAD)
        .map(|u| {
            let title = u.title.trim();
            let title = if title.chars().count() > MENU_TITLE_MAX {
                format!("{}…", title.chars().take(MENU_TITLE_MAX - 1).collect::<String>())
            } else if title.is_empty() {
                "Notification".to_string()
            } else {
                title.to_string()
            };
            (u.id.clone(), title, openable(&u.id))
        })
        .collect()
}

/// Called by the app's single menu listener. False when `id` is not a pet item.
pub fn handle_menu_event(app: &AppHandle, id: &str) -> bool {
    let Some(action) = parse_menu_id(id) else {
        return false;
    };
    match action {
        PetMenuAction::Open(notification_id) => {
            super::commands::open_notification(app, notification_id);
            let _ = app.emit_to(PET_WINDOW, PET_MENU_EVENT, serde_json::json!({ "action": "dismiss", "id": notification_id }));
        }
        PetMenuAction::Clear => {
            let _ = app.emit_to(PET_WINDOW, PET_MENU_EVENT, serde_json::json!({ "action": "clear" }));
        }
        PetMenuAction::Movement(movement) => {
            let patch = PetSettingsPatch { movement: Some(movement), ..PetSettingsPatch::default() };
            if let Err(e) = update_settings(app, patch) {
                log::warn!("pet: could not change movement: {e:#}");
            }
        }
        PetMenuAction::Character(character) => {
            let patch = PetSettingsPatch { character: Some(character), ..PetSettingsPatch::default() };
            if let Err(e) = update_settings(app, patch) {
                log::warn!("pet: could not change character: {e:#}");
            }
        }
        PetMenuAction::Home => place(app, None),
        PetMenuAction::Display(index) => {
            // The displays are read again: one may have gone since the menu opened.
            if let Some(display) = displays(app).get(index) {
                place(app, Some(position_on(display)));
            }
        }
    }
    true
}

/// Right-click on the pet: a native menu at (`x`, `y`), CSS pixels in the
/// pet window, listing what waits on the user (`questions`) before what was
/// missed (`unread`). The promise stays pending until the menu closes.
#[tauri::command]
pub async fn pet_menu(
    app: AppHandle,
    window: WebviewWindow,
    x: f64,
    y: f64,
    unread: Vec<MenuUnread>,
    questions: Option<Vec<MenuUnread>>,
) -> Result<(), String> {
    if window.label() != PET_WINDOW {
        return Err("Only the pet can show its menu.".into());
    }
    let size = window.inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(window.scale_factor().unwrap_or(1.0));
    if !x.is_finite() || !y.is_finite() || !(0.0..=size.width).contains(&x) || !(0.0..=size.height).contains(&y) {
        return Err("Invalid menu position.".into());
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let result = show_menu(&handle, &window, x, y, &questions.unwrap_or_default(), &unread);
        if let Err(e) = &result {
            log::warn!("pet: could not show its menu: {e:#}");
        }
        let _ = tx.send(result.map_err(|e| e.to_string()));
    })
    .map_err(|e| e.to_string())?;
    rx.await.map_err(|e| e.to_string())?
}

/// Main thread only.
fn show_menu(app: &AppHandle, window: &WebviewWindow, x: f64, y: f64, questions: &[MenuUnread], unread: &[MenuUnread]) -> Result<()> {
    use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};

    let (movement, character, routes) = {
        let s = shared().lock().unwrap();
        (s.settings.movement, s.settings.character, s.routes.iter().cloned().collect::<Vec<Route>>())
    };
    let openable = |id: &str| menu_openable(&routes, id, crate::island::session_server);
    let (question_rows, rows) = (unread_rows(questions, openable), unread_rows(unread, openable));
    let menu = Menu::new(app)?;
    // What waits on the user comes first.
    if !question_rows.is_empty() {
        menu.append(&MenuItem::with_id(app, "pet:heading:needs-you", "Needs you", false, None::<&str>)?)?;
        for (id, title, openable) in &question_rows {
            menu.append(&MenuItem::with_id(app, menu_id(PetMenuAction::Open(id)), title, *openable, None::<&str>)?)?;
        }
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    if !rows.is_empty() {
        menu.append(&MenuItem::with_id(app, "pet:heading:unread", "Unread", false, None::<&str>)?)?;
        for (id, title, openable) in &rows {
            menu.append(&MenuItem::with_id(app, menu_id(PetMenuAction::Open(id)), title, *openable, None::<&str>)?)?;
        }
        menu.append(&MenuItem::with_id(app, menu_id(PetMenuAction::Clear), "Clear Notifications", true, None::<&str>)?)?;
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(app, crate::menu::MENU_SHOW, "Open OpenAgentd", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, crate::menu::MENU_NEW_SESSION, "New Session", true, None::<&str>)?)?;
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    let moves = Submenu::with_id(app, "pet:movement", "Movement", true)?;
    for (choice, label) in [(PetMovement::Still, "Stay Put"), (PetMovement::Calm, "Calm"), (PetMovement::Playful, "Playful"), (PetMovement::Chaotic, "Chaotic")] {
        moves.append(&CheckMenuItem::with_id(app, menu_id(PetMenuAction::Movement(choice)), label, true, choice == movement, None::<&str>)?)?;
    }
    menu.append(&moves)?;
    let characters = Submenu::with_id(app, "pet:character", "Character", true)?;
    for (choice, _, label) in CHARACTERS {
        characters.append(&CheckMenuItem::with_id(app, menu_id(PetMenuAction::Character(choice)), label, true, choice == character, None::<&str>)?)?;
    }
    menu.append(&characters)?;
    // A way back for a pet stranded by a display change.
    let saved = shared().lock().unwrap().settings.position.clone();
    let screens = display_rows(&displays(app), saved.as_ref());
    if !screens.is_empty() {
        let on = Submenu::with_id(app, "pet:displays", "Show on Display", true)?;
        for (index, label, here) in screens {
            on.append(&CheckMenuItem::with_id(app, menu_id(PetMenuAction::Display(index)), label, true, here, None::<&str>)?)?;
        }
        menu.append(&on)?;
    }
    menu.append(&MenuItem::with_id(app, menu_id(PetMenuAction::Home), "Bring It Home", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, crate::menu::MENU_SETTINGS, "Desktop Pet Settings…", true, None::<&str>)?)?;
    menu.append(&MenuItem::with_id(app, MENU_TOGGLE_PET, "Hide Desktop Pet", true, None::<&str>)?)?;
    // Keep taking clicks while the menu tracks the pointer (AppKit runs a
    // nested loop), and hold no lock across it.
    shared().lock().unwrap().capture = true;
    let result = window.popup_menu_at(&menu, tauri::LogicalPosition::new(x, y));
    shared().lock().unwrap().capture = false;
    wake().notify_one();
    result.context("show the pet menu")
}
