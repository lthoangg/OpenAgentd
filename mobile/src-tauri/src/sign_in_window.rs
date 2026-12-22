//! The system's sign-in window: it shows the account's sign-in page over the
//! app and, once the person is signed in, closes and hands the app the link
//! the page went to (spec section 4, "Back to the app"). Without it the page
//! opens in the browser and the person approves the phone there.
//!
//! - **iOS:** `ASWebAuthenticationSession`. Only the session that opened the
//!   page gets the link, even when another app claims the scheme.
//! - **Android:** Auth Tab, in browsers that have it (`ShellPlugin`). Not a
//!   plain Custom Tab, whose link any app may claim.
//!
//! The scheme is registered nowhere, so a link opened elsewhere never
//! reaches the app. The pass in it is useless without the device code this
//! process holds.

use std::sync::Mutex;

use openagentd_cloud::api::{Cloud, DeviceCode};
use openagentd_cloud::signed_in::{Handover, Passes};

/// The sign-in that waits: its page, and where the window's link goes.
#[cfg_attr(not(any(test, target_os = "ios", target_os = "android")), allow(dead_code))]
struct Waiting {
    page: String,
    window: Handover,
}

static WAITING: Mutex<Option<Waiting>> = Mutex::new(None);

/// Where the window brings a pass for `code`, and the page that sends it
/// there; neither on a phone without such a window.
pub async fn way_back(cloud: &Cloud, code: &DeviceCode) -> (Option<Passes>, Option<String>) {
    let page = match available().await {
        true => cloud.endpoints.return_page(&code.user_code, "app"),
        false => None,
    };
    let Some(page) = page else {
        return (None, None);
    };
    let (window, passes) = Passes::handed();
    *WAITING.lock().expect("sign-in window") = Some(Waiting { page: page.clone(), window });
    (Some(passes), Some(page))
}

/// Shows the waiting sign-in's page. Returns at once; the person may close
/// the window, and then this opens it again.
#[tauri::command]
pub async fn cloud_open_sign_in() -> Result<(), String> {
    let page = WAITING.lock().expect("sign-in window").as_ref().map(|w| w.page.clone());
    match page {
        Some(page) => open(page).await,
        None => Err("There is no sign-in to open. Start again.".into()),
    }
}

/// The link the window returned.
#[cfg_attr(not(any(test, target_os = "ios", target_os = "android")), allow(dead_code))]
pub fn brought(link: &str) {
    if let Some(waiting) = WAITING.lock().expect("sign-in window").as_ref() {
        waiting.window.bring(link);
    }
}

#[cfg(target_os = "ios")]
async fn available() -> bool {
    true
}

#[cfg(target_os = "ios")]
async fn open(page: String) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    dispatch2::DispatchQueue::main().exec_async(move || {
        let _ = tx.send(ios::open(&page));
    });
    rx.await.map_err(|_| "The sign-in page did not open".to_string())?
}

#[cfg(target_os = "ios")]
mod ios {
    use std::cell::RefCell;

    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, AnyThread, MainThreadMarker, MainThreadOnly};
    use objc2_authentication_services::{ASWebAuthenticationPresentationContextProviding, ASWebAuthenticationSession};
    use objc2_foundation::{NSError, NSObject, NSString, NSURL};
    use objc2_ui_kit::UIWindow;

    use openagentd_cloud::signed_in::SCHEME;

    define_class!(
        /// Says which window the page is shown over.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "OpenAgentdSignInAnchor"]
        struct Anchor;

        unsafe impl NSObjectProtocol for Anchor {}

        // The bindings declare the protocol's one method for macOS only.
        // It belongs in this block all the same: a debug build aborts on a
        // protocol that misses a required method.
        unsafe impl ASWebAuthenticationPresentationContextProviding for Anchor {
            #[unsafe(method_id(presentationAnchorForWebAuthenticationSession:))]
            fn anchor(&self, _session: &ASWebAuthenticationSession) -> Retained<UIWindow> {
                let mtm = self.mtm();
                crate::key_window(mtm).unwrap_or_else(|| UIWindow::new(mtm))
            }
        }
    );

    thread_local! {
        /// The session and its anchor (which it holds weakly) while the page
        /// is up. Main thread only.
        static SHOWN: RefCell<Option<(Retained<ASWebAuthenticationSession>, Retained<Anchor>)>> = const { RefCell::new(None) };
    }

    pub fn open(page: &str) -> Result<(), String> {
        const FAILED: &str = "The sign-in page did not open";
        let mtm = MainThreadMarker::new().ok_or(FAILED)?;
        let url = NSURL::URLWithString(&NSString::from_str(page)).ok_or(FAILED)?;
        let done = RcBlock::new(|link: *mut NSURL, _error: *mut NSError| {
            // No link: the person closed the window. The app still waits, and
            // its page offers to open it again.
            if let Some(link) = unsafe { link.as_ref() }.and_then(|url| url.absoluteString()) {
                super::brought(&link.to_string());
            }
        });
        let anchor: Retained<Anchor> = unsafe { msg_send![Anchor::alloc(mtm), init] };
        // The replacement takes a callback object that needs iOS 17.4.
        #[allow(deprecated)]
        let session = unsafe {
            ASWebAuthenticationSession::initWithURL_callbackURLScheme_completionHandler(
                ASWebAuthenticationSession::alloc(),
                &url,
                Some(&NSString::from_str(SCHEME)),
                RcBlock::as_ptr(&done),
            )
        };
        unsafe { session.setPresentationContextProvider(Some(ProtocolObject::from_ref(&*anchor))) };
        // One window at a time: an earlier one is gone or goes now.
        if let Some((earlier, _)) = SHOWN.with(|shown| shown.borrow_mut().take()) {
            unsafe { earlier.cancel() };
        }
        let started = unsafe { session.start() };
        SHOWN.with(|shown| *shown.borrow_mut() = Some((session, anchor)));
        started.then_some(()).ok_or(FAILED.to_string())
    }
}

#[cfg(target_os = "android")]
type Shell = tauri_plugin_openagentd_android::AndroidShell<tauri::Wry>;

#[cfg(target_os = "android")]
static SHELL: std::sync::OnceLock<Shell> = std::sync::OnceLock::new();

#[cfg(target_os = "android")]
pub fn init(shell: Shell) {
    let _ = SHELL.set(shell);
}

#[cfg(target_os = "android")]
async fn available() -> bool {
    let Some(shell) = SHELL.get() else { return false };
    tauri::async_runtime::spawn_blocking(|| shell.sign_in_window_available()).await.unwrap_or(false)
}

#[cfg(target_os = "android")]
async fn open(page: String) -> Result<(), String> {
    let shell = SHELL.get().ok_or("The sign-in page did not open")?;
    // Answers when the window closes, so nothing waits for it here.
    tauri::async_runtime::spawn_blocking(move || match shell.open_sign_in_window(&page, openagentd_cloud::signed_in::SCHEME) {
        Ok(Some(link)) => brought(&link),
        Ok(None) => {}
        Err(e) => eprintln!("cloud: the sign-in window: {e}"),
    });
    Ok(())
}

// The tests play the window themselves (`brought`).
#[cfg(not(any(target_os = "ios", target_os = "android")))]
async fn available() -> bool {
    cfg!(test)
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
async fn open(_page: String) -> Result<(), String> {
    Err("This build has no sign-in window".into())
}
