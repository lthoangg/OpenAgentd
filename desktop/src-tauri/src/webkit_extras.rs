//! What a browser does that wry's WebKit views leave out, for the Browser
//! tab's pages (macOS):
//!
//! - `alert`, `confirm` and `prompt` show a sheet ("example.com says:")
//!   instead of doing nothing (`confirm` answered Cancel, so "Are you
//!   sure?" buttons never went through);
//! - a pop-up's `window.close()` closes its window;
//! - a response marked `Content-Disposition: attachment` downloads, even
//!   when WebKit could show it (a text key, JSON, a PDF).
//!
//! wry defines the delegate classes (named `<module>::<Class><version>` by
//! objc2); the methods are added to them at run time, before the first
//! browser view is built (WebKit reads which methods a delegate has when it
//! is set). Each method acts only for a browser
//! window ([`crate::browser_view`]) and does what wry does for any other.
//! If a wry update renames a class, nothing is added and a warning is
//! logged: the pages then behave as before.

use std::cell::Cell;
use std::ffi::{c_void, CStr};
use std::sync::{Once, OnceLock};

use block2::{Block, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Bool, Imp, Sel};
use objc2::{class, msg_send, sel};
use objc2_foundation::{NSPoint, NSRect, NSSize, NSString};
use tauri::{AppHandle, Manager};

use crate::browser_view;

static APP: OnceLock<AppHandle> = OnceLock::new();
static INSTALL: Once = Once::new();
/// wry's own answer to a navigation response, for every case not changed here.
static RESPONSE_POLICY: OnceLock<Imp> = OnceLock::new();

/// Longest message shown in a dialog.
const MAX_MESSAGE: usize = 1000;
/// `NSAlertFirstButtonReturn`.
const FIRST_BUTTON: isize = 1000;
/// `WKNavigationResponsePolicyDownload`.
const POLICY_DOWNLOAD: isize = 2;

type Id = *mut AnyObject;
type ResponsePolicy = unsafe extern "C-unwind" fn(&AnyObject, Sel, Id, Id, *mut Block<dyn Fn(isize)>);

/// Add the methods, once. Call before building a browser view.
pub fn install(app: &AppHandle) {
    INSTALL.call_once(|| {
        let _ = APP.set(app.clone());
        // SAFETY: the functions match the selectors' signatures and type
        // encodings (a block is `@?`), and run on the main thread, where
        // WebKit calls its delegates.
        unsafe {
            match wry_class("WryWebViewUIDelegate") {
                Some(ui) => {
                    let ui = ui as *const AnyClass as *mut AnyClass;
                    add(ui, sel!(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:), alert as *const c_void, c"v@:@@@@?");
                    add(ui, sel!(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:), confirm as *const c_void, c"v@:@@@@?");
                    add(ui, sel!(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:), prompt as *const c_void, c"v@:@@@@@?");
                    add(ui, sel!(webViewDidClose:), did_close as *const c_void, c"v@:@");
                }
                None => log::warn!("webkit extras: no WryWebViewUIDelegate class; page dialogs stay off"),
            }
            match wry_class("WryNavigationDelegate") {
                Some(nav) => {
                    let nav = nav as *const AnyClass as *mut AnyClass;
                    let imp: Imp = std::mem::transmute::<*const c_void, Imp>(response_policy as *const c_void);
                    let old = objc2::ffi::class_replaceMethod(nav, sel!(webView:decidePolicyForNavigationResponse:decisionHandler:), imp, c"v@:@@@?".as_ptr());
                    match old {
                        Some(old) => {
                            let _ = RESPONSE_POLICY.set(old);
                        }
                        None => log::warn!("webkit extras: wry has no navigation response policy"),
                    }
                }
                None => log::warn!("webkit extras: no WryNavigationDelegate class; attachments that WebKit can show stay pages"),
            }
        }
        log::info!("webkit extras installed");
    });
}

unsafe fn add(class: *mut AnyClass, sel: Sel, imp: *const c_void, types: &CStr) {
    let imp: Imp = std::mem::transmute::<*const c_void, Imp>(imp);
    if !objc2::ffi::class_addMethod(class, sel, imp, types.as_ptr()).as_bool() {
        log::warn!("webkit extras: {} was already there", sel.name().to_string_lossy());
    }
}

/// wry's class `name`: objc2 registers it as
/// `wry::<module path>::<name><wry version>`.
fn wry_class(name: &str) -> Option<&'static AnyClass> {
    AnyClass::classes().iter().copied().find(|class| is_wry_class(&class.name().to_string_lossy(), name))
}

fn is_wry_class(registered: &str, name: &str) -> bool {
    let Some(rest) = registered.strip_prefix("wry::") else { return false };
    let Some((_, last)) = rest.rsplit_once("::") else { return false };
    last.strip_prefix(name).is_some_and(|version| version.starts_with(|c: char| c.is_ascii_digit()))
}

/// The label of the browser window `webview` is in, or None for any other
/// window.
unsafe fn browser_label(webview: Id) -> Option<String> {
    if webview.is_null() {
        return None;
    }
    let window: Id = msg_send![webview, window];
    if window.is_null() {
        return None;
    }
    let app = APP.get()?;
    app.webview_windows()
        .into_iter()
        .find(|(label, w)| browser_view::is_browser_window(label) && w.ns_window().is_ok_and(|p| p == window.cast::<c_void>()))
        .map(|(label, _)| label)
}

unsafe fn text(value: Id) -> String {
    if value.is_null() {
        return String::new();
    }
    let value = &*(value as *const NSString);
    value.to_string()
}

fn shorten(message: &str) -> String {
    match message.char_indices().nth(MAX_MESSAGE) {
        Some((i, _)) => format!("{}…", &message[..i]),
        None => message.to_string(),
    }
}

/// The site a frame is on, as the dialog names it.
unsafe fn frame_host(frame: Id) -> String {
    if frame.is_null() {
        return String::new();
    }
    let origin: Id = msg_send![frame, securityOrigin];
    if origin.is_null() {
        return String::new();
    }
    let host: Id = msg_send![origin, host];
    text(host)
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Alert,
    Confirm,
    Prompt,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Alert => "alert",
            Kind::Confirm => "confirm",
            Kind::Prompt => "prompt",
        }
    }
}

/// Show the dialog as a sheet of the page's window and call `done` with the
/// answer: `Some` for OK (with the text, for a prompt), None for Cancel. A
/// page out of sight, or of no browser window, gets None at once, as
/// before: nobody could answer it.
unsafe fn present(webview: Id, frame: Id, kind: Kind, message: Id, default_text: Option<Id>, done: impl Fn(Option<String>) + 'static) {
    let message = shorten(&text(message));
    let Some(label) = browser_label(webview) else {
        done(None);
        return;
    };
    let reported = message.clone();
    let report = move |answer: &Option<String>, shown: bool| {
        let Some(app) = APP.get() else { return };
        let answer = match kind {
            Kind::Alert => None,
            Kind::Confirm => Some(if answer.is_some() { "OK" } else { "Cancel" }.to_string()),
            Kind::Prompt => answer.clone(),
        };
        browser_view::report_dialog(app, &label, kind.name(), reported.clone(), answer, shown);
    };
    let window: Id = msg_send![webview, window];
    let alpha: f64 = msg_send![window, alphaValue];
    if alpha < 0.5 {
        // Out of sight (the agent is using the page): nobody can answer, so
        // it gets what a page with no dialogs got, Cancel for a question.
        report(&None, false);
        done(None);
        return;
    }
    let host = frame_host(frame);
    let alert: Retained<AnyObject> = msg_send![class!(NSAlert), new];
    let title = NSString::from_str(&if host.is_empty() { "This page says:".to_string() } else { format!("{host} says:") });
    let _: () = msg_send![&*alert, setMessageText: &*title];
    let body = NSString::from_str(&message);
    let _: () = msg_send![&*alert, setInformativeText: &*body];
    let ok = NSString::from_str("OK");
    let _: Id = msg_send![&*alert, addButtonWithTitle: &*ok];
    if kind != Kind::Alert {
        let cancel = NSString::from_str("Cancel");
        let _: Id = msg_send![&*alert, addButtonWithTitle: &*cancel];
    }
    let field: Option<Retained<AnyObject>> = if kind == Kind::Prompt {
        let start = NSString::from_str(&default_text.map(|t| text(t)).unwrap_or_default());
        let field: Retained<AnyObject> = msg_send![class!(NSTextField), textFieldWithString: &*start];
        let _: () = msg_send![&*field, setFrame: NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(280.0, 24.0))];
        let _: () = msg_send![&*alert, setAccessoryView: &*field];
        Some(field)
    } else {
        None
    };
    let done = Cell::new(Some(done));
    let (kept_alert, kept_field) = (alert.clone(), field.clone());
    let block = RcBlock::new(move |response: isize| {
        let _keep = &kept_alert;
        let answer = (response == FIRST_BUTTON).then(|| match &kept_field {
            // SAFETY: an NSTextField, on the main thread (AppKit ends a sheet there).
            Some(field) => unsafe {
                let value: Id = msg_send![&**field, stringValue];
                text(value)
            },
            None => String::new(),
        });
        report(&answer, true);
        if let Some(done) = done.take() {
            done(answer);
        }
    });
    let _: () = msg_send![&*alert, beginSheetModalForWindow: window, completionHandler: &*block];
    if let Some(field) = &field {
        let sheet: Id = msg_send![&*alert, window];
        let _: bool = msg_send![sheet, makeFirstResponder: &**field];
    }
}

unsafe extern "C-unwind" fn alert(_this: &AnyObject, _cmd: Sel, webview: Id, message: Id, frame: Id, handler: *mut Block<dyn Fn()>) {
    let Some(handler) = RcBlock::copy(handler) else { return };
    present(webview, frame, Kind::Alert, message, None, move |_| handler.call(()));
}

unsafe extern "C-unwind" fn confirm(_this: &AnyObject, _cmd: Sel, webview: Id, message: Id, frame: Id, handler: *mut Block<dyn Fn(Bool)>) {
    let Some(handler) = RcBlock::copy(handler) else { return };
    present(webview, frame, Kind::Confirm, message, None, move |answer| handler.call((Bool::new(answer.is_some()),)));
}

unsafe extern "C-unwind" fn prompt(_this: &AnyObject, _cmd: Sel, webview: Id, message: Id, default_text: Id, frame: Id, handler: *mut Block<dyn Fn(*mut NSString)>) {
    let Some(handler) = RcBlock::copy(handler) else { return };
    present(webview, frame, Kind::Prompt, message, Some(default_text), move |answer| match answer {
        Some(answer) => {
            let value = NSString::from_str(&answer);
            handler.call((Retained::as_ptr(&value) as *mut NSString,));
        }
        None => handler.call((std::ptr::null_mut(),)),
    });
}

/// A pop-up's page called `window.close()`: its window closes, as in a
/// browser. A view's own page cannot close the view.
unsafe extern "C-unwind" fn did_close(_this: &AnyObject, _cmd: Sel, webview: Id) {
    let Some(label) = browser_label(webview) else { return };
    if !browser_view::is_popup_window(&label) {
        return;
    }
    let Some(app) = APP.get().cloned() else { return };
    // Not while WebKit is still in this call.
    let _ = app.clone().run_on_main_thread(move || {
        if let Some(window) = app.get_webview_window(&label) {
            log::info!("browser view: pop-up closed by its page label={label}");
            let _ = window.destroy();
        }
    });
}

/// Text that marks the dialog plugin's page script.
const DIALOG_PLUGIN_MARK: &str = "plugin:dialog|message";

/// Take the dialog plugin's script out of a browser view. Tauri adds every
/// plugin's script to every webview, and this one replaces `alert` and
/// `confirm` with ones that call the app, which a page of the web cannot:
/// `alert` showed nothing and `confirm` returned a Promise, which a page
/// reads as OK. Without it the page has WebKit's own dialogs, which the
/// delegate methods above show. Its pop-ups share its scripts.
pub fn keep_native_dialogs(view: &tauri::WebviewWindow) {
    let _ = view.with_webview(|webview| {
        // SAFETY: on macOS `inner()` is the live WKWebView, and this runs on
        // the main thread. The scripts are retained while the list is rebuilt.
        unsafe {
            let webview = webview.inner().cast::<AnyObject>();
            if webview.is_null() {
                return;
            }
            let configuration: Id = msg_send![webview, configuration];
            let controller: Id = msg_send![configuration, userContentController];
            if controller.is_null() {
                return;
            }
            let scripts: Option<Retained<AnyObject>> = msg_send![controller, userScripts];
            let Some(scripts) = scripts else { return };
            let count: usize = msg_send![&*scripts, count];
            let mut keep: Vec<Retained<AnyObject>> = Vec::with_capacity(count);
            for i in 0..count {
                let script: Option<Retained<AnyObject>> = msg_send![&*scripts, objectAtIndex: i];
                let Some(script) = script else { continue };
                let source: Id = msg_send![&*script, source];
                if !text(source).contains(DIALOG_PLUGIN_MARK) {
                    keep.push(script);
                }
            }
            if keep.len() == count {
                return;
            }
            let _: () = msg_send![controller, removeAllUserScripts];
            for script in &keep {
                let _: () = msg_send![controller, addUserScript: &**script];
            }
            log::info!("webkit extras: dialog plugin script left out of a browser view");
        }
    });
}

/// Is `value` a `Content-Disposition` that asks for a download?
fn is_attachment(value: &str) -> bool {
    value.trim_start().get(..10).is_some_and(|start| start.eq_ignore_ascii_case("attachment"))
}

/// Download a browser page's response marked as an attachment, as browsers
/// do; anything else is wry's decision.
unsafe extern "C-unwind" fn response_policy(this: &AnyObject, cmd: Sel, webview: Id, response: Id, handler: *mut Block<dyn Fn(isize)>) {
    if !handler.is_null() && browser_label(webview).is_some() && attachment(response) {
        (*handler).call((POLICY_DOWNLOAD,));
        return;
    }
    if let Some(original) = RESPONSE_POLICY.get() {
        let original: ResponsePolicy = std::mem::transmute::<Imp, ResponsePolicy>(*original);
        original(this, cmd, webview, response, handler);
    }
}

unsafe fn attachment(navigation_response: Id) -> bool {
    if navigation_response.is_null() {
        return false;
    }
    let response: Id = msg_send![navigation_response, response];
    if response.is_null() {
        return false;
    }
    let http: bool = msg_send![response, isKindOfClass: class!(NSHTTPURLResponse)];
    if !http {
        return false;
    }
    let name = NSString::from_str("Content-Disposition");
    let value: Id = msg_send![response, valueForHTTPHeaderField: &*name];
    is_attachment(&text(value))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_attachment_disposition_downloads() {
        for yes in ["attachment", "attachment; filename=\"AuthKey_A.p8\"", "  Attachment;filename=a", "ATTACHMENT"] {
            assert!(is_attachment(yes), "{yes}");
        }
        for no in ["", "inline", "inline; filename=a.pdf", "attach", "form-data; name=x"] {
            assert!(!is_attachment(no), "{no}");
        }
    }

    #[test]
    fn wry_classes_are_found_by_their_objc2_names() {
        assert!(is_wry_class("wry::wkwebview::class::wry_web_view_ui_delegate::WryWebViewUIDelegate0.57.0", "WryWebViewUIDelegate"));
        assert!(!is_wry_class("wry::wkwebview::class::x::WryWebViewUIDelegateX0.57.0", "WryWebViewUIDelegate"));
        assert!(!is_wry_class("other::WryWebViewUIDelegate0.57.0", "WryWebViewUIDelegate"));
    }

    #[test]
    fn a_long_message_is_cut() {
        assert_eq!(shorten("hi"), "hi");
        let long = "é".repeat(MAX_MESSAGE + 5);
        assert_eq!(shorten(&long).chars().count(), MAX_MESSAGE + 1);
    }

    /// The methods are added to classes of wry by name. A wry update may
    /// rename them, and then pages lose their dialogs with only a log line:
    /// this fails first, so the update is checked in the app.
    #[test]
    fn wry_is_the_version_these_classes_were_checked_with() {
        let lock = include_str!("../Cargo.lock");
        let wry = lock.split("[[package]]").find(|p| p.contains("\nname = \"wry\"\n")).expect("wry in Cargo.lock");
        assert!(
            wry.contains("\nversion = \"0.57.0\"\n"),
            "wry changed: check that WryWebViewUIDelegate and WryNavigationDelegate (and decidePolicyForNavigationResponse) are still there, test the Browser tab's dialogs, pop-ups and attachments, then update this version"
        );
    }
}
