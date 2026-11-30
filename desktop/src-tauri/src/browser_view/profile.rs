//! What the browser profile keeps of a site's sign-in: importing a site's
//! cookies, signing out of one site, and clearing the whole profile.

use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};
use url::Url;

use super::{address, app_window, build, err, existing, is_browser_window, view_label};

/// What an import did. Counts only: no cookie leaves the shell again.
#[derive(Debug, Serialize, PartialEq)]
pub struct ImportReport {
    /// The site the cookies were kept for.
    site: String,
    imported: usize,
    /// Cookies of other sites, which were left out.
    other_sites: usize,
    /// Entries that were not cookies this app can store.
    unreadable: usize,
}

/// Put the cookies of the pasted export `text` that belong to view `id`'s
/// site into the profile, and load the page again. For a site that will
/// not sign in inside the app: the user exports its cookies from a browser
/// where they are signed in.
#[tauri::command]
pub async fn browser_view_import_cookies(app: AppHandle, window: WebviewWindow, id: String, text: String) -> Result<ImportReport, String> {
    let (_, view) = existing(&app, &window, &id)?;
    let host = address(&view).unwrap_or_default().host();
    if host.is_empty() {
        return Err("Open a page of the site first.".to_string());
    }
    let (cookies, unreadable) = crate::browser_cookies::parse_export(&text)?;
    let (own, others): (Vec<_>, Vec<_>) = cookies.into_iter().partition(|c| crate::browser_cookies::belongs_to(&c.domain, &host));
    let site = host.strip_prefix("www.").unwrap_or(&host).to_string();
    if own.is_empty() {
        return Err(format!("None of these cookies are for {site}. Open the site they are from, then import them there."));
    }
    let imported = own.iter().filter(|cookie| view.set_cookie(cookie.to_cookie()).is_ok()).count();
    if imported == 0 {
        return Err("The cookies could not be saved.".to_string());
    }
    view.reload().map_err(err)?;
    log::info!("browser view: cookies imported count={imported} other_sites={} unreadable={unreadable}", others.len());
    Ok(ImportReport { site, imported, other_sites: others.len(), unreadable })
}

/// Delete the cookies view `id`'s page is sent (which signs the user out
/// of that site) and load the page again. Returns how many there were.
#[tauri::command]
pub async fn browser_view_clear_cookies(app: AppHandle, window: WebviewWindow, id: String) -> Result<usize, String> {
    let (_, view) = existing(&app, &window, &id)?;
    let url = address(&view).and_then(|at| at.url).ok_or_else(|| "Open a page of the site first.".to_string())?;
    let cookies = view.cookies_for_url(url).map_err(err)?;
    for cookie in &cookies {
        let _ = view.delete_cookie(cookie.clone());
        // One that covers subdomains is stored with a leading dot, which
        // the cookie type drops (see `browser_cookies::to_cookie`).
        if let Some(domain) = cookie.domain() {
            let mut dotted = cookie.clone();
            dotted.set_domain(format!("..{domain}"));
            let _ = view.delete_cookie(dotted);
        }
    }
    view.reload().map_err(err)?;
    log::info!("browser view: site cookies cleared count={}", cookies.len());
    Ok(cookies.len())
}

/// Delete everything the profile holds (cookies, storage, caches): every
/// site in the Browser tab is signed out. Open pages load again.
#[tauri::command]
pub async fn browser_profile_clear(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    app_window(&window)?;
    let open: Vec<WebviewWindow> = app.webview_windows().into_iter().filter(|(label, _)| is_browser_window(label)).map(|(_, view)| view).collect();
    // The data is removed through a view of the profile; with none open, one is made for it.
    let (view, temporary) = match open.first() {
        Some(view) => (view.clone(), false),
        None => {
            let label = view_label(window.label(), "clear-data")?;
            let blank = Url::parse("about:blank").map_err(err)?;
            (build(&app, &window, &label, "clear-data", blank, None)?, true)
        }
    };
    view.clear_all_browsing_data().map_err(err)?;
    // The removal finishes a moment after the call returns.
    tokio::time::sleep(Duration::from_millis(600)).await;
    if temporary {
        let _ = view.destroy();
    }
    for view in &open {
        let _ = view.reload();
    }
    log::info!("browser view: profile cleared");
    Ok(())
}
