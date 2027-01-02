//! The page the agent holds, as an app loads it: where it is, at which
//! screen size, and the page that frames it for the desktop shell.

use crate::{parse_url_target, url_path, Entry};
use serde_json::Value;

/// The width and height a page is laid out at for `device`: taller than wide
/// for `portrait`, wider for `landscape`, else the device's own way up.
pub fn device_size(device: &str, orientation: Option<&str>) -> (u32, u32) {
    let (w, h) = match device {
        "phone" => (390, 844),
        "tablet" => (768, 1024),
        _ => (1440, 900),
    };
    match orientation {
        Some("portrait") => (w.min(h), w.max(h)),
        Some("landscape") => (w.max(h), w.min(h)),
        _ => (w, h),
    }
}

/// The path of what the agent opened (an [`Entry::agent_page`]) on its listener.
pub fn served_path(target: &Value) -> String {
    match (target["url"].as_str(), target["path"].as_str()) {
        (Some(url), _) => parse_url_target(url).map(|(_, path)| path).unwrap_or_else(|_| "/".into()),
        (None, Some(rel)) => url_path(rel),
        _ => "/".into(),
    }
}

/// A page that only frames the agent's page, for the desktop shell's hidden
/// window. `None` when the agent holds none here.
///
/// It is served from `127.0.0.1` like the page itself, on another port:
/// WebKit keeps the cookies of a framed page only when the window's own page
/// is on the same site, so from the app's own address (`tauri://`) the agent
/// could not sign in to anything. The other port keeps the two apart.
pub fn host_page(entry: &Entry) -> Option<String> {
    let target = entry.agent_page()?;
    let src = format!("{}{}", entry.info().origin, served_path(&target)).replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;");
    let size = target["device"].as_str().map(|d| device_size(d, target["orientation"].as_str()));
    let style = size.map(|(w, h)| format!(" style=\"width:{w}px;height:{h}px\"")).unwrap_or_default();
    Some(format!(
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>OpenAgentd page</title>\
         <style>html,body{{margin:0;height:100%}}iframe{{display:block;border:0;width:100%;height:100%}}</style></head>\
         <body><iframe title=\"Agent page\" src=\"{src}\" sandbox=\"allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads\"{style}></iframe></body></html>"
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{global, static_backend, Audience};
    use serde_json::json;

    #[test]
    fn a_device_keeps_its_way_up_unless_told() {
        assert_eq!(device_size("phone", None), (390, 844));
        assert_eq!(device_size("phone", Some("landscape")), (844, 390));
        assert_eq!(device_size("desktop", Some("landscape")), (1440, 900));
        assert_eq!(device_size("desktop", Some("portrait")), (900, 1440));
        assert_eq!(device_size("tablet", Some("portrait")), (768, 1024));
    }

    #[tokio::test]
    async fn the_host_page_frames_what_the_agent_holds_and_nothing_else() {
        let dir = tempfile::tempdir().unwrap();
        let info = global().ensure(&dir.path().to_string_lossy(), Audience::Agent, static_backend(dir.path()), None).await.unwrap();
        let entry = global().get(&info.id).unwrap();
        assert_eq!(host_page(&entry), None);

        entry.agent_opened("s", json!({"kind": "file", "path": "a \"b\".html"}));
        let html = host_page(&entry).unwrap();
        assert!(html.contains(&format!("src=\"{}/a%20%22b%22.html\"", info.origin)), "{html}");
        assert!(!html.contains(" style="), "no device: it fills the window");

        entry.agent_opened("s", json!({"kind": "url", "url": "http://localhost:5173/a?b=1&c=\"><script>", "device": "phone", "orientation": "landscape"}));
        let html = host_page(&entry).unwrap();
        assert!(html.contains("/a?b=1&amp;c=") && !html.contains("<script"), "{html}");
        assert!(html.contains("style=\"width:844px;height:390px\""), "{html}");
        global().close(&info.id);
    }
}
