//! File → Open Recent, and the same list in the Dock icon's menu on macOS.
//!
//! The page owns the list (the sidebar's workspaces, last used first): it
//! reports it with `set_recent_workspaces` when it changes and when its
//! window takes focus. A choice goes back to the page as a command. Names and
//! paths are only menu text and what is sent back: the shell never opens them.

use std::sync::{Mutex, OnceLock};
use tauri::{
    menu::{MenuItem, Submenu, SubmenuBuilder},
    AppHandle, Wry,
};

/// Prefix of the items' ids; the rest is the workspace's path, so a choice
/// made while the list changes never opens another workspace.
const ITEM_PREFIX: &str = "recent_workspace:";
/// Prefix of the command the page runs (`web/src/lib/desktop-commands.ts`).
const PAGE_COMMAND_PREFIX: &str = "open_recent:";
const MAX_WORKSPACES: usize = 8;
const MAX_NAME_CHARS: usize = 80;
const MAX_PATH_BYTES: usize = 4096;

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize)]
pub struct RecentWorkspace {
    name: String,
    path: String,
}

struct Menu {
    app: AppHandle,
    submenu: Submenu<Wry>,
}

static MENU: OnceLock<Menu> = OnceLock::new();
static LIST: Mutex<Vec<RecentWorkspace>> = Mutex::new(Vec::new());

fn listed() -> Vec<RecentWorkspace> {
    LIST.lock().map(|list| list.clone()).unwrap_or_default()
}

/// The part of a page's report that can be shown, in the page's order.
fn accepted(reported: Vec<RecentWorkspace>) -> Vec<RecentWorkspace> {
    let mut list: Vec<RecentWorkspace> = Vec::new();
    for RecentWorkspace { name, path } in reported {
        let name: String = name.trim().chars().filter(|c| !c.is_control()).take(MAX_NAME_CHARS).collect();
        let shown = !name.is_empty() && !path.is_empty() && path.len() <= MAX_PATH_BYTES && !path.chars().any(char::is_control);
        if shown && !list.iter().any(|other| other.path == path) {
            list.push(RecentWorkspace { name, path });
        }
        if list.len() == MAX_WORKSPACES {
            break;
        }
    }
    list
}

/// The item's text: the workspace's name, with its folder when another
/// listed workspace has the same name.
fn title(workspace: &RecentWorkspace, list: &[RecentWorkspace]) -> String {
    let shared = list.iter().filter(|other| other.name == workspace.name).count() > 1;
    match workspace.path.trim_end_matches(['/', '\\']).rsplit_once(['/', '\\']) {
        Some((folder, _)) if shared && !folder.is_empty() => format!("{} ({folder})", workspace.name),
        _ => workspace.name.clone(),
    }
}

/// The command the page runs to open `path`.
fn page_command(path: &str) -> String {
    format!("{PAGE_COMMAND_PREFIX}{path}")
}

/// The page a new window opens on for `path`: a new session there.
fn new_session_page(path: &str) -> String {
    let query: String = url::form_urlencoded::Serializer::new(String::new()).append_pair("workspace", path).finish();
    format!("/?{query}")
}

/// Open a new session in `path`, unless the list no longer has it: in the
/// window in front, or in a new one. A new window starts on that page, since
/// a command sent while it loads can be lost.
fn open(app: &AppHandle, path: &str) {
    if !listed().iter().any(|workspace| workspace.path == path) {
        return;
    }
    if crate::window::target_webview_window(app).is_some() {
        crate::window::emit_frontend_command(app, &page_command(path));
        return;
    }
    let (app, page) = (app.clone(), new_session_page(path));
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::window::create_app_window(&app, None, Some(&page)).await {
            log::error!("could not open a window for a recent workspace: {e:#}");
        }
    });
}

fn fill(app: &AppHandle, submenu: &Submenu<Wry>, list: &[RecentWorkspace]) -> tauri::Result<()> {
    while submenu.remove_at(0)?.is_some() {}
    if list.is_empty() {
        return submenu.append(&MenuItem::new(app, "No Recent Workspaces", false, None::<&str>)?);
    }
    for workspace in list {
        // A single `&` marks the next letter as the item's key.
        let text = title(workspace, list).replace('&', "&&");
        submenu.append(&MenuItem::with_id(app, format!("{ITEM_PREFIX}{}", workspace.path), text, true, None::<&str>)?)?;
    }
    Ok(())
}

/// The "Open Recent" submenu, empty until a page reports its workspaces.
pub fn submenu(app: &tauri::App) -> tauri::Result<Submenu<Wry>> {
    let submenu = SubmenuBuilder::new(app, "Open Recent").build()?;
    fill(app.handle(), &submenu, &[])?;
    let _ = MENU.set(Menu { app: app.handle().clone(), submenu: submenu.clone() });
    #[cfg(target_os = "macos")]
    dock::install();
    Ok(submenu)
}

/// Called by the app's single menu listener. False when `id` is not one of
/// these items.
pub fn handle_menu_event(app: &AppHandle, id: &str) -> bool {
    let Some(path) = id.strip_prefix(ITEM_PREFIX) else {
        return false;
    };
    open(app, path);
    true
}

/// The page's workspaces, last used first. Windows can be on different
/// servers, and a choice goes to the window last in front, so only that
/// window's list is shown.
#[tauri::command]
pub fn set_recent_workspaces(app: AppHandle, window: tauri::WebviewWindow, workspaces: Vec<RecentWorkspace>) -> Result<(), String> {
    if crate::window::target_webview_window(&app).is_some_and(|target| target.label() != window.label()) {
        return Ok(());
    }
    let list = accepted(workspaces);
    // Menus are only touched on the main thread.
    app.run_on_main_thread(move || {
        let Some(menu) = MENU.get() else { return };
        if let Ok(mut shown) = LIST.lock() {
            if *shown == list {
                return;
            }
            shown.clone_from(&list);
        }
        if let Err(e) = fill(&menu.app, &menu.submenu, &list) {
            log::warn!("could not update Open Recent: {e}");
        }
    })
    .map_err(|e| e.to_string())
}

/// The Dock icon's menu. AppKit asks the app's delegate for it on every
/// right-click; the delegate is tao's and has no such method, so it is added.
#[cfg(target_os = "macos")]
mod dock {
    use objc2::ffi::class_addMethod;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{define_class, msg_send, sel, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSApplication, NSMenu, NSMenuItem};
    use objc2_foundation::{NSObject, NSString};
    use std::cell::OnceCell;

    define_class!(
        // SAFETY: NSObject has no subclassing requirements, and the class has
        // no ivars and no Drop.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "OpenAgentdRecentWorkspaces"]
        struct Target;

        impl Target {
            #[unsafe(method(openRecentWorkspace:))]
            fn open_recent_workspace(&self, item: &NSMenuItem) {
                let path = item.representedObject().and_then(|object| object.downcast::<NSString>().ok());
                if let (Some(menu), Some(path)) = (super::MENU.get(), path) {
                    super::open(&menu.app, &path.to_string());
                }
            }
        }
    );

    thread_local! {
        /// A menu item does not keep its target alive.
        static TARGET: OnceCell<Retained<Target>> = const { OnceCell::new() };
    }

    fn menu(mtm: MainThreadMarker) -> Option<Retained<NSMenu>> {
        let list = super::listed();
        if list.is_empty() {
            return None;
        }
        let target = TARGET.with(|slot| {
            // SAFETY: `init` is NSObject's.
            slot.get_or_init(|| unsafe { msg_send![Target::alloc(mtm), init] }).clone()
        });
        let menu = NSMenu::new(mtm);
        for workspace in &list {
            let item = NSMenuItem::new(mtm);
            item.setTitle(&NSString::from_str(&super::title(workspace, &list)));
            // SAFETY: the target is kept by `TARGET`, implements the action
            // with this signature, and reads the represented object only as
            // an NSString.
            unsafe {
                item.setTarget(Some(&target));
                item.setAction(Some(sel!(openRecentWorkspace:)));
                item.setRepresentedObject(Some(&NSString::from_str(&workspace.path)));
            }
            menu.addItem(&item);
        }
        Some(menu)
    }

    extern "C-unwind" fn application_dock_menu(_this: *mut AnyObject, _cmd: Sel, _app: *mut AnyObject) -> *mut NSMenu {
        let menu = MainThreadMarker::new().and_then(menu);
        menu.map_or(std::ptr::null_mut(), Retained::autorelease_ptr)
    }

    /// Main thread only (checked: off it, nothing happens).
    pub fn install() {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(delegate) = NSApplication::sharedApplication(mtm).delegate() else {
            log::warn!("no application delegate: the Dock menu has no recent workspaces");
            return;
        };
        let delegate: &AnyObject = (*delegate).as_ref();
        let class: *const AnyClass = delegate.class();
        // SAFETY: the function has the signature `applicationDockMenu:`
        // declares (`@@:@`: object, self, selector, application). Adding a
        // method to a registered class is allowed, and `class_addMethod`
        // leaves a method the class already has alone.
        let added = unsafe {
            let imp = std::mem::transmute::<extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject) -> *mut NSMenu, Imp>(application_dock_menu);
            class_addMethod(class.cast_mut(), sel!(applicationDockMenu:), imp, c"@@:@".as_ptr())
        };
        if !added.as_bool() {
            log::warn!("the application delegate has its own Dock menu");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn workspace(name: &str, path: &str) -> RecentWorkspace {
        RecentWorkspace { name: name.into(), path: path.into() }
    }

    #[test]
    fn keeps_the_pages_order_and_the_first_eight() {
        let reported: Vec<_> = (0..12).map(|n| workspace(&format!("w{n}"), &format!("/w{n}"))).collect();
        assert_eq!(accepted(reported.clone()), reported[..8]);
        assert_eq!(accepted(vec![]), vec![]);
    }

    #[test]
    fn leaves_out_what_a_menu_cannot_show() {
        let reported = vec![
            workspace("", "/unnamed"),
            workspace("no path", ""),
            workspace("control", "/a\nb"),
            workspace("long", &"x".repeat(MAX_PATH_BYTES + 1)),
            workspace(" web\u{7} ", "/web"),
            workspace("again", "/web"),
        ];
        assert_eq!(accepted(reported), vec![workspace("web", "/web")]);
        assert_eq!(accepted(vec![workspace(&"n".repeat(200), "/n")])[0].name.len(), MAX_NAME_CHARS);
    }

    #[test]
    fn names_the_folder_only_when_two_workspaces_share_a_name() {
        let list = [workspace("web", "/a/web"), workspace("web", "C:\\b\\web"), workspace("api", "/a/api"), workspace("web", "/web")];
        let titles: Vec<_> = list.iter().map(|w| title(w, &list)).collect();
        assert_eq!(titles, ["web (/a)", "web (C:\\b)", "api", "web"]);
    }

    // The page matches the prefix (`web/src/lib/desktop-commands.ts`).
    #[test]
    fn a_choice_names_its_workspace_to_the_page() {
        assert_eq!(page_command("/a/web"), "open_recent:/a/web");
        assert_eq!(new_session_page("/R&D/my web"), "/?workspace=%2FR%26D%2Fmy+web");
    }
}
