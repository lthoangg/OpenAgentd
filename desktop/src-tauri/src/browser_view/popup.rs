//! A page's `window.open` that asks for a window of a size (a sign-in or
//! payment pop-up): a small window of its own, so the page that opened it
//! keeps running and hears back from it. It shares the view's profile,
//! navigation guard and downloads; it has no agent script and is in no
//! capability. Closed with its view.

use tauri::webview::{NewWindowFeatures, NewWindowResponse};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

use super::{downloads::downloads, err, guard, navigation_allowed, BrowserViews, Reporter, ViewEvent};

pub(super) fn build_popup(app: &AppHandle, label: &str, reporter: &Reporter, features: NewWindowFeatures) -> Result<WebviewWindow, String> {
    let n = {
        let views = app.try_state::<BrowserViews>().ok_or_else(|| "no views".to_string())?;
        let mut all = views.records();
        let records = all.entry(label.to_string()).or_default();
        records.popups += 1;
        records.popups
    };
    let popup_label = format!("{label}/popup-{n}");
    let blank = Url::parse("about:blank").map_err(err)?;
    let inner = (app.clone(), popup_label.clone(), reporter.clone());
    let mut builder = WebviewWindowBuilder::new(app, &popup_label, WebviewUrl::External(blank))
        .title("OpenAgentd sign-in window")
        .window_features(features)
        .resizable(true)
        .minimizable(false)
        .on_navigation(guard(app, label, reporter))
        // A link in the pop-up that asks for yet another window opens in it.
        .on_new_window(move |url, _features| {
            let (app, popup, reporter) = &inner;
            if navigation_allowed(&url) && matches!(url.scheme(), "http" | "https") {
                if let Some(window) = app.get_webview_window(popup) {
                    let _ = window.navigate(url);
                }
            } else {
                reporter.send(ViewEvent::Blocked { url: url.to_string() });
            }
            NewWindowResponse::Deny
        })
        .on_document_title_changed(|window, title| {
            let _ = window.set_title(&title);
        })
        .on_download(downloads(app, label, reporter));
    #[cfg(target_os = "macos")]
    {
        builder = builder.user_agent(&super::user_agent(super::macos_major()));
    }
    #[cfg(not(target_os = "macos"))]
    {
        let dir = app.path().app_data_dir().map_err(err)?.join("browser-profile");
        builder = builder.data_directory(dir);
    }
    let popup = builder.build().map_err(err)?;
    // It shares its view's scripts, and building it added Tauri's again,
    // the dialog plugin's among them.
    #[cfg(target_os = "macos")]
    crate::webkit_extras::keep_native_dialogs(&popup);
    log::info!("browser view: pop-up opened label={popup_label}");
    Ok(popup)
}
