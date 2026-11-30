//! Downloads of a browser view: saved by the engine itself, with the site's
//! cookies, in the Downloads folder (a name already there gets ` (1)`…), as
//! Safari and Chrome do.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use tauri::webview::DownloadEvent;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_opener::OpenerExt;
use url::Url;

use super::{app_window, err, view_label, BrowserViews, Reporter, ViewEvent};

/// Most downloads one view may start in [`DOWNLOAD_WINDOW`]; beyond that a
/// site is refused, so a page cannot fill the Downloads folder.
const MAX_DOWNLOADS: usize = 10;
const DOWNLOAD_WINDOW: Duration = Duration::from_secs(60);
/// Most saved files a view remembers for Show in Finder.
const MAX_SAVED: usize = 50;

/// May one more download start now? Records it when it may.
fn download_allowed(recent: &mut VecDeque<Instant>, now: Instant) -> bool {
    while recent.front().is_some_and(|at| now.duration_since(*at) >= DOWNLOAD_WINDOW) {
        recent.pop_front();
    }
    if recent.len() >= MAX_DOWNLOADS {
        return false;
    }
    recent.push_back(now);
    true
}

/// Where the download of `url` is saved, when the engine did not choose: in
/// `dir`, under the address's last part, with ` (1)`, ` (2)`… added when
/// the name is taken, as browsers do.
fn download_target(dir: &Path, url: &Url, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let last = url.path_segments().and_then(|mut s| s.next_back()).unwrap_or_default();
    let decoded = percent_decode(last);
    let name = openagentd_shell_core::safe_download_filename(if decoded.trim().is_empty() { "download" } else { &decoded });
    let path = dir.join(&name);
    if !taken(&path) {
        return path;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name.as_str(), ""),
    };
    (1..10_000).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !taken(p)).unwrap_or(path)
}

fn percent_decode(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Take where the download of `url` was going (the oldest one of that
/// address).
fn take_pending(pending: &mut Vec<(String, PathBuf)>, url: &str) -> Option<PathBuf> {
    let i = pending.iter().position(|(u, _)| u == url)?;
    Some(pending.remove(i).1)
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// The download handler of view `label` and its pop-ups.
pub(super) fn downloads(app: &AppHandle, label: &str, reporter: &Reporter) -> impl Fn(tauri::Webview, DownloadEvent<'_>) -> bool + Send + Sync + 'static {
    let (app, label, reporter) = (app.clone(), label.to_string(), reporter.clone());
    move |_webview, event| {
        let Some(views) = app.try_state::<BrowserViews>() else { return false };
        match event {
            DownloadEvent::Requested { url, destination } => {
                let mut all = views.records();
                let records = all.entry(label.clone()).or_default();
                let dir = app.path().download_dir().ok();
                if !download_allowed(&mut records.recent, Instant::now()) || (!destination.is_absolute() && dir.is_none()) {
                    drop(all);
                    reporter.send(ViewEvent::DownloadRefused { url: url.to_string() });
                    return false;
                }
                if !destination.is_absolute() {
                    if let Some(dir) = dir {
                        *destination = download_target(&dir, &url, Path::exists);
                    }
                }
                records.pending.push((url.to_string(), destination.clone()));
                drop(all);
                log::info!("browser view: download started label={label}");
                reporter.send(ViewEvent::DownloadStarted { name: file_name(destination), path: destination.display().to_string() });
                true
            }
            DownloadEvent::Finished { url, path, success } => {
                let mut all = views.records();
                let records = all.entry(label.clone()).or_default();
                let recorded = take_pending(&mut records.pending, url.as_str());
                // macOS never says where; the other engines may.
                let path = path.filter(|p| p.is_absolute()).or(recorded).unwrap_or_default();
                let size = if success { std::fs::metadata(&path).ok().map(|m| m.len()) } else { None };
                if success && path.is_absolute() {
                    records.saved.push_back(path.clone());
                    while records.saved.len() > MAX_SAVED {
                        records.saved.pop_front();
                    }
                }
                drop(all);
                log::info!("browser view: download finished label={label} ok={success}");
                reporter.send(ViewEvent::DownloadFinished { name: file_name(&path), path: path.display().to_string(), ok: success, size });
                true
            }
            _ => false,
        }
    }
}

/// Show a file view `id` downloaded in Finder (or the system's file
/// manager). Only a file this view saved.
#[tauri::command]
pub fn browser_view_reveal_download(app: AppHandle, window: WebviewWindow, views: tauri::State<'_, BrowserViews>, id: String, path: String) -> Result<(), String> {
    app_window(&window)?;
    let label = view_label(window.label(), &id)?;
    let path = PathBuf::from(path);
    let known = views.records().get(&label).is_some_and(|r| r.saved.contains(&path));
    if !known {
        return Err("This page did not download that file.".to_string());
    }
    if !path.exists() {
        return Err(format!("{} is no longer there.", file_name(&path)));
    }
    app.opener().reveal_item_in_dir(&path).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downloads_are_capped_per_minute() {
        let mut recent = VecDeque::new();
        let start = Instant::now();
        for _ in 0..MAX_DOWNLOADS {
            assert!(download_allowed(&mut recent, start));
        }
        assert!(!download_allowed(&mut recent, start + Duration::from_secs(30)));
        assert!(download_allowed(&mut recent, start + DOWNLOAD_WINDOW));
    }

    #[test]
    fn a_download_without_a_place_gets_a_free_name_in_the_folder() {
        let dir = Path::new("/home/u/Downloads");
        let url = Url::parse("https://example.com/keys/AuthKey%20ABC.p8?x=1").unwrap();
        assert_eq!(download_target(dir, &url, |_| false), dir.join("AuthKey ABC.p8"));
        let taken = [dir.join("AuthKey ABC.p8"), dir.join("AuthKey ABC (1).p8")];
        assert_eq!(download_target(dir, &url, |p| taken.iter().any(|t| t == p)), dir.join("AuthKey ABC (2).p8"));
        let bare = Url::parse("https://example.com/").unwrap();
        assert_eq!(download_target(dir, &bare, |_| false), dir.join("download"));
        // A name cannot climb out of the folder.
        let sneaky = Url::parse("https://example.com/a/..%2F..%2Fetc%2Fpasswd").unwrap();
        let target = download_target(dir, &sneaky, |_| false);
        assert_eq!(target.parent(), Some(dir));
    }

    #[test]
    fn a_finished_download_finds_where_it_went() {
        let mut pending = vec![("https://e.com/a".to_string(), PathBuf::from("/d/a")), ("https://e.com/a".to_string(), PathBuf::from("/d/a (1)"))];
        assert_eq!(take_pending(&mut pending, "https://e.com/a"), Some(PathBuf::from("/d/a")));
        assert_eq!(take_pending(&mut pending, "https://e.com/b"), None);
        assert_eq!(pending.len(), 1);
    }
}
