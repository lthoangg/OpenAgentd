//! The connector gallery: ready-made connectors a user turns on in one click.
//!
//! The list is the marketplace's `connectors` list ([`crate::marketplace`]
//! fetches and caches it). Entries are data only: an `https` address and
//! how it signs in, never a program to run.

use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// The marketplace list this module reads.
const KIND: &str = "connectors";
/// The longest logo path the gallery accepts.
const MAX_ICON_PATH: usize = 4096;

#[derive(Clone, Debug, PartialEq)]
pub enum Auth {
    /// Works without an account.
    None,
    /// Signs in at the service (MCP authorization).
    OAuth,
    /// The user pastes a key; it goes in `header` as `template` with `{key}` replaced.
    Key { header: String, template: String, key_url: Option<String>, key_label: Option<String> },
}

/// A connector's logo: one SVG path the app draws in the text colour.
#[derive(Clone, Debug, PartialEq)]
pub struct Icon {
    pub path: String,
    pub view_box: String,
}

impl Icon {
    pub fn to_json(&self) -> Value {
        json!({"path": self.path, "view_box": self.view_box})
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub id: String,
    pub name: String,
    pub description: String,
    /// One thing a user might ask once it is added, shown under the description.
    pub example: Option<String>,
    pub category: String,
    pub url: String,
    pub auth: Auth,
    /// Addresses this connector had before: a server still on one is offered the update.
    pub previous_urls: Vec<String>,
    pub icon: Option<Icon>,
}

impl Entry {
    pub fn to_json(&self) -> Value {
        let auth = match &self.auth {
            Auth::None => json!("none"),
            Auth::OAuth => json!("oauth"),
            Auth::Key { header, template, key_url, key_label } => json!({"header": header, "template": template, "key_url": key_url, "key_label": key_label}),
        };
        json!({"type": "connector", "id": self.id, "name": self.name, "description": self.description, "example": self.example, "category": self.category, "url": self.url, "auth": auth, "icon": self.icon.as_ref().map(Icon::to_json)})
    }
}

#[derive(Clone, Debug)]
pub struct Gallery {
    pub entries: Vec<Entry>,
    /// `cloud` (fetched now), `cache` (an earlier fetch) or `none` (no list:
    /// the fetch failed with no valid cache, or the gallery is off).
    pub source: &'static str,
}

impl Gallery {
    fn none() -> Self {
        Gallery { entries: vec![], source: "none" }
    }
}

// ── parsing ─────────────────────────────────────────────────────────────────

fn version_tuple(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.trim().trim_start_matches('v').split(['.', '-', '+']).map(|p| p.parse::<u64>().ok());
    Some((it.next()??, it.next().flatten().unwrap_or(0), it.next().flatten().unwrap_or(0)))
}

/// Whether this build is at least `min`.
fn app_at_least(min: &str, app: &str) -> bool {
    match (version_tuple(min), version_tuple(app)) {
        (Some(m), Some(a)) => a >= m,
        _ => false,
    }
}

fn https_url(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?;
    let u = reqwest::Url::parse(s).ok()?;
    // Debug builds also take a plain-HTTP address on this machine, for a local test list.
    let local_test = cfg!(debug_assertions) && u.scheme() == "http" && matches!(u.host_str(), Some("127.0.0.1" | "localhost"));
    ((u.scheme() == "https" || local_test) && u.host_str().is_some() && u.username().is_empty() && u.password().is_none()).then(|| s.to_string())
}

fn short_str(v: Option<&Value>, max: usize) -> Option<String> {
    let s = v?.as_str()?.trim();
    (!s.is_empty() && s.chars().count() <= max).then(|| s.to_string())
}

fn valid_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty() && b.len() <= 40 && b[0].is_ascii_lowercase() && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

/// A logo the app can draw safely: path commands and numbers only (never
/// markup), within a size cap, on a four-number view box. Anything else is
/// dropped and the entry keeps its monogram.
fn parse_icon(v: Option<&Value>) -> Option<Icon> {
    let o = v?.as_object()?;
    let path = o.get("path")?.as_str()?;
    let path_ok = !path.is_empty() && path.len() <= MAX_ICON_PATH && path.bytes().all(|c| b"MmLlHhVvCcSsQqTtAaZz0123456789 .,eE+-".contains(&c));
    let view_box = o.get("view_box")?.as_str()?;
    let nums: Vec<&str> = view_box.split(' ').collect();
    let box_ok = nums.len() == 4 && nums.iter().all(|n| n.parse::<f64>().is_ok_and(f64::is_finite));
    (path_ok && box_ok).then(|| Icon { path: path.to_string(), view_box: view_box.to_string() })
}

/// One connector entry, or `None` when this build should not show it: an
/// auth kind it does not know, a newer `min_app`, or anything malformed.
fn parse_entry(v: &Value, app: &str) -> Option<Entry> {
    if let Some(min) = v.get("min_app") {
        if !app_at_least(min.as_str()?, app) {
            return None;
        }
    }
    let id = v.get("id")?.as_str()?.to_string();
    if !valid_id(&id) {
        return None;
    }
    let auth = match v.get("auth")? {
        Value::String(s) if s == "none" => Auth::None,
        Value::String(s) if s == "oauth" => Auth::OAuth,
        Value::Object(o) => {
            let header = short_str(o.get("header"), 64).filter(|h| h.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-'))?;
            let template = short_str(o.get("template"), 200).filter(|t| t.contains("{key}"))?;
            Auth::Key { header, template, key_url: https_url(o.get("key_url")), key_label: short_str(o.get("key_label"), 60) }
        }
        _ => return None,
    };
    let previous_urls = v.get("previous_urls").and_then(Value::as_array).map(|a| a.iter().filter_map(|u| https_url(Some(u))).collect()).unwrap_or_default();
    Some(Entry {
        id,
        name: short_str(v.get("name"), 60)?,
        description: short_str(v.get("description"), 300)?,
        example: short_str(v.get("example"), 160),
        category: short_str(v.get("category"), 30).unwrap_or_else(|| "other".into()),
        url: https_url(v.get("url"))?,
        auth,
        previous_urls,
        icon: parse_icon(v.get("icon")),
    })
}

/// The entries of a connectors list this build can show.
pub fn parse(text: &str, app: &str) -> Result<Vec<Entry>, String> {
    let doc: Value = serde_json::from_str(text).map_err(|e| format!("not JSON: {e}"))?;
    let entries = crate::marketplace::items(&doc, KIND)?;
    let mut out: Vec<Entry> = vec![];
    for e in entries.iter().filter_map(|v| parse_entry(v, app)) {
        if !out.iter().any(|o| o.id == e.id) {
            out.push(e);
        }
    }
    Ok(out)
}

// ── the list ────────────────────────────────────────────────────────────────

fn read(body: &str) -> Option<Vec<Entry>> {
    parse(body, env!("CARGO_PKG_VERSION")).map_err(|e| tracing::warn!("gallery_unreadable error={}", e)).ok()
}

/// The entries `known()` hands out, and when they were read.
static KNOWN: Mutex<Option<(Instant, Arc<Vec<Entry>>)>> = Mutex::new(None);
const KNOWN_FOR: Duration = Duration::from_secs(60);

pub(crate) fn remember(entries: &[Entry]) {
    *KNOWN.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), Arc::new(entries.to_vec())));
}

/// The last good list, from memory: re-read from disk at most once a
/// minute. The connectors list polls every
/// second and names each connector's gallery entry with this.
pub fn known() -> Arc<Vec<Entry>> {
    if let Some((at, entries)) = KNOWN.lock().unwrap_or_else(|e| e.into_inner()).as_ref() {
        if at.elapsed() < KNOWN_FOR {
            return entries.clone();
        }
    }
    let entries = last_good().entries;
    remember(&entries);
    Arc::new(entries)
}

/// The last good list without calling out: the cache, else none. For the
/// agent's view of the gallery.
pub fn last_good() -> Gallery {
    match crate::marketplace::cached(KIND, read) {
        Some(entries) => Gallery { entries, source: "cache" },
        None => Gallery::none(),
    }
}

/// Let the agent's `mcp(action='servers')` list the gallery.
pub fn install_agent_view() {
    use appv3_mcp::admin::{GalleryAuth, GalleryHint};
    appv3_mcp::admin::set_gallery_source(|| {
        last_good()
            .entries
            .into_iter()
            .map(|e| GalleryHint {
                auth: match e.auth {
                    Auth::None => GalleryAuth::None,
                    Auth::OAuth => GalleryAuth::OAuth,
                    Auth::Key { .. } => GalleryAuth::Key,
                },
                id: e.id,
                name: e.name,
                url: e.url,
            })
            .collect()
    });
}

/// The gallery: the cloud list when it is on and reads (a fetch at most
/// every 15 minutes, or now with `refresh`), else the last good one, else
/// none.
pub async fn load(refresh: bool) -> Gallery {
    let g = load_uncached(refresh).await;
    remember(&g.entries);
    g
}

async fn load_uncached(refresh: bool) -> Gallery {
    match crate::marketplace::load(KIND, refresh, read).await {
        Some((entries, source)) => Gallery { entries, source },
        None => Gallery::none(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn entries_this_build_cannot_show_are_skipped() {
        let doc = json!({"version": 1, "connectors": [
            {"id": "ok", "name": "Ok", "description": "d", "url": "https://ok.example/mcp", "auth": "none"},
            {"id": "kit", "name": "Kit", "description": "d", "source": "https://github.com/a/b", "rev": "abc", "sha256": "00"},
            {"id": "future", "name": "F", "description": "d", "url": "https://f.example/mcp", "auth": "none", "min_app": "99.0.0"},
            {"id": "newauth", "name": "N", "description": "d", "url": "https://n.example/mcp", "auth": "passkey"},
            {"id": "plain", "name": "P", "description": "d", "url": "http://p.example/mcp", "auth": "none"},
            {"id": "Bad Id", "name": "B", "description": "d", "url": "https://b.example/mcp", "auth": "none"},
            {"id": "ok", "name": "Dup", "description": "d", "url": "https://dup.example/mcp", "auth": "none"},
            {"id": "older", "name": "O", "description": "d", "url": "https://o.example/mcp", "auth": "none", "min_app": "1.0.0"}
        ]});
        let ids: Vec<String> = parse(&doc.to_string(), "3.60.0").unwrap().into_iter().map(|e| e.id).collect();
        assert_eq!(ids, ["ok", "older"]);
        assert!(parse(r#"{"version": 2, "connectors": []}"#, "3.60.0").is_err());
    }

    #[test]
    fn an_icon_is_kept_only_when_it_is_plain_path_data() {
        let entry = |icon: Value| {
            let doc = json!({"version": 1, "connectors": [{"id": "x", "name": "X", "description": "d", "url": "https://x.example/mcp", "auth": "none", "icon": icon}]});
            parse(&doc.to_string(), "3.60.0").unwrap().remove(0)
        };
        let good = entry(json!({"path": "M24 0V24l-9.365-8.045V24H0V0Z", "view_box": "0 0 24 24"}));
        assert_eq!(good.icon, Some(Icon { path: "M24 0V24l-9.365-8.045V24H0V0Z".into(), view_box: "0 0 24 24".into() }));
        assert_eq!(good.to_json()["icon"]["view_box"], "0 0 24 24");
        for bad in [
            json!({"path": "M0 0\"/><script>", "view_box": "0 0 24 24"}),
            json!({"path": "M0 0", "view_box": "0 0 24"}),
            json!({"path": "M0 0", "view_box": "0 0 NaN 24"}),
            json!({"path": "M0 ".repeat(2000), "view_box": "0 0 24 24"}),
            json!("notion.svg"),
        ] {
            let e = entry(bad.clone());
            assert_eq!(e.icon, None, "{bad}");
            assert_eq!(e.id, "x", "the entry stays");
        }
    }
}
