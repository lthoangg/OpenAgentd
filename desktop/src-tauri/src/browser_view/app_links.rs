//! Links a page asks to open in another app (`mailto:`, `vscode://`…):
//! never followed by the view, only offered to the user, who may open the
//! last one with a click.

use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_opener::OpenerExt;
use url::Url;

use super::{app_window, err, view_label, BrowserViews, Reporter, ViewEvent};

/// Longest link to another app that is offered to the user.
const MAX_APP_LINK: usize = 2048;

/// A link that opens another app, which the user may choose to open. Never
/// a scheme that reaches files, network shares, this app or script.
pub(super) fn is_app_link(url: &Url) -> bool {
    const NEVER: &[&str] = &[
        "http", "https", "about", "blob", "data", "file", "javascript", "vbscript", "tauri", "asset", "ipc", "openagentd", "ws", "wss", "ftp", "ftps", "sftp", "smb",
        "afp", "nfs", "cifs", "webdav", "dav", "ssh", "telnet", "vnc", "search", "search-ms", "ms-msdt", "ms-officecmd", "shell", "res", "jar", "view-source",
        "x-apple-helpbasic", "applescript",
    ];
    let scheme = url.scheme();
    url.as_str().len() <= MAX_APP_LINK && !NEVER.contains(&scheme)
}

/// What a view does with a navigation it refuses: a link of another app is
/// offered to the user, anything else is reported as blocked.
pub(super) fn refuse(app: &AppHandle, label: &str, reporter: &Reporter, url: &Url) {
    if is_app_link(url) {
        if let Some(views) = app.try_state::<BrowserViews>() {
            views.records().entry(label.to_string()).or_default().app_link = Some(url.to_string());
        }
        reporter.send(ViewEvent::AppLink { url: url.to_string() });
    } else {
        reporter.send(ViewEvent::Blocked { url: url.to_string() });
    }
}

/// Open the link of another app view `id`'s page asked to open last: only
/// on the user's click, and only that link.
#[tauri::command]
pub fn browser_view_open_app_link(app: AppHandle, window: WebviewWindow, views: tauri::State<'_, BrowserViews>, id: String, url: String) -> Result<(), String> {
    app_window(&window)?;
    let label = view_label(window.label(), &id)?;
    let asked = views.records().get_mut(&label).and_then(|r| if r.app_link.as_deref() == Some(url.as_str()) { r.app_link.take() } else { None });
    let link = asked.and_then(|raw| Url::parse(&raw).ok()).filter(is_app_link).ok_or_else(|| "The page did not ask to open that link.".to_string())?;
    log::info!("browser view: app link opened scheme={}", link.scheme());
    app.opener().open_url(link.as_str(), None::<&str>).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_of_other_apps_are_offered_but_not_files_shares_or_script() {
        let link = |raw: &str| is_app_link(&Url::parse(raw).unwrap());
        for ok in ["mailto:a@example.com", "tel:+123", "vscode://file/x", "x-github-client://openRepo/https://github.com/a/b", "zoommtg://zoom.us/join", "slack://open"] {
            assert!(link(ok), "{ok} should be offered");
        }
        for refused in ["file:///etc/passwd", "javascript:alert(1)", "smb://host/share", "openagentd://open", "tauri://localhost/", "search-ms:query=x", "https://example.com/", "ftp://e.com/"] {
            assert!(!link(refused), "{refused} should not be offered");
        }
        assert!(!link(&format!("mailto:{}", "a".repeat(MAX_APP_LINK))));
    }
}
