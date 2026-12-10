//! The marketplace at marketplace.openagentd.dev: the lists of ready-made connectors and
//! plugins, built from the public `openagentd/plugins` repository, so a new
//! entry reaches every install without an update.
//!
//! Each type is its own list at `<base>/<kind>` (`connectors`, `plugins`),
//! shaped `{"version": 1, "<kind>": [...]}`, fetched and cached on its own.
//! The lists are not signed: HTTPS covers the transport, and what a user
//! turns on is still theirs to approve (a connector's exact address; a
//! plugin's pinned commit, fingerprint and summary). The server keeps each
//! list's last good copy in its cache and falls back to it when a fetch
//! fails; with neither, the list is empty.
//!
//! Settings (environment, or the config dir's `.env`):
//! `OPENAGENTD_MARKETPLACE=off` (or the older `OPENAGENTD_GALLERY=off`)
//! turns it off: no list and no call out;
//! `OPENAGENTD_MARKETPLACE_URL` names an organization's own base (`https`;
//! debug builds also take `http` on this machine). An older
//! `OPENAGENTD_GALLERY_URL` alone turns the marketplace off, so an
//! organization's own list is never swapped for the public one unasked.
//!
//! Installs of a marketplace plugin are counted: [`count_install`] sends the
//! plugin's name and commit and the kind of device (operating system and
//! CPU architecture, values millions of devices share), and nothing else:
//! no device, account or app id, no app version, no cookies.

pub mod plugins;

use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

pub const DEFAULT_BASE: &str = "https://marketplace.openagentd.dev/api/v1";
/// How long a fetched list is used before the next open fetches again.
const FRESH_FOR: Duration = Duration::from_secs(15 * 60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_BYTES: usize = 512 * 1024;
const COUNT_TIMEOUT: Duration = Duration::from_secs(3);

/// Where a list came from: `cloud` (fetched now), `cache` (an earlier fetch)
/// or `none` (no list: the fetch failed with no cache, or it is off).
pub type Source = &'static str;

fn is_off(var: &str) -> bool {
    std::env::var(var).is_ok_and(|v| v.trim().eq_ignore_ascii_case("off"))
}

/// Whether `url` may serve the marketplace: `https`, or in a debug build
/// `http` on this machine (a local test list), with no user information.
pub fn allowed_url(url: &reqwest::Url) -> bool {
    let local_test = cfg!(debug_assertions) && url.scheme() == "http" && matches!(url.host_str(), Some("127.0.0.1" | "localhost"));
    (url.scheme() == "https" || local_test) && url.host_str().is_some() && url.username().is_empty() && url.password().is_none()
}

/// The base address, or `None` when the marketplace is off or the setting
/// names an address it may not use.
pub fn base() -> Option<String> {
    if is_off("OPENAGENTD_MARKETPLACE") || is_off("OPENAGENTD_GALLERY") {
        return None;
    }
    let set = |k: &str| std::env::var(k).ok().filter(|v| !v.trim().is_empty());
    let Some(base) = set("OPENAGENTD_MARKETPLACE_URL").or_else(|| set("OPENAGENTD_GALLERY_URL").is_none().then(|| DEFAULT_BASE.to_string())) else {
        // It named an organization's own signed list, which this build no longer reads.
        tracing::warn!("marketplace_off reason=OPENAGENTD_GALLERY_URL_without_OPENAGENTD_MARKETPLACE_URL");
        return None;
    };
    let base = base.trim().trim_end_matches('/').to_string();
    if !reqwest::Url::parse(&base).is_ok_and(|u| allowed_url(&u)) {
        tracing::warn!("marketplace_url_refused url={}", base);
        return None;
    }
    Some(base)
}

/// Counts one install of the plugin `id` at commit `rev`: the name in the
/// path, `{"rev", "os", "arch"}` in the body. Silent, and given up after 3 seconds;
/// nothing is sent when the marketplace is off.
///
/// Only a plugin the marketplace lists with this exact commit and
/// fingerprint is counted: a plugin of the user's own, pinned the same way,
/// is never named to the marketplace. The list comes from the cache, or one
/// fetch of it.
pub async fn count_install(id: &str, rev: &str, sha256: &str) {
    let Some(base) = base() else { return };
    let (listed, _) = plugins::load(false).await;
    if !listed.iter().any(|p| p.id == id && p.rev == rev && p.sha256 == sha256) {
        return;
    }
    let Ok(mut url) = reqwest::Url::parse(&base) else { return };
    let Ok(mut path) = url.path_segments_mut() else { return };
    path.extend(["plugins", id, "installs"]);
    drop(path);
    let sent = reqwest::Client::new().post(url).timeout(COUNT_TIMEOUT).json(&json!({"rev": rev, "os": std::env::consts::OS, "arch": std::env::consts::ARCH})).send().await;
    if let Err(e) = sent {
        tracing::debug!("marketplace_count_failed error={}", e);
    }
}

/// The items of a list document, when it is version 1 and holds `kind`.
pub fn items<'a>(doc: &'a Value, kind: &str) -> Result<&'a Vec<Value>, String> {
    if doc.get("version").and_then(Value::as_u64) != Some(1) {
        return Err("unknown marketplace version".into());
    }
    doc.get(kind).and_then(Value::as_array).ok_or_else(|| format!("no {kind}"))
}

// ── entry rules (shared by every list) ─────────────────────────────────────

fn version_tuple(v: &str) -> Option<(u64, u64, u64)> {
    let mut it = v.trim().trim_start_matches('v').split(['.', '-', '+']).map(|p| p.parse::<u64>().ok());
    Some((it.next()??, it.next().flatten().unwrap_or(0), it.next().flatten().unwrap_or(0)))
}

/// Whether this build is at least `min`.
pub(crate) fn app_at_least(min: &str, app: &str) -> bool {
    match (version_tuple(min), version_tuple(app)) {
        (Some(m), Some(a)) => a >= m,
        _ => false,
    }
}

/// An address an entry may name (see [`allowed_url`]).
pub(crate) fn https_url(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?;
    reqwest::Url::parse(s).ok().filter(allowed_url).map(|_| s.to_string())
}

/// Trimmed text of 1 to `max` characters.
pub(crate) fn short_str(v: Option<&Value>, max: usize) -> Option<String> {
    let s = v?.as_str()?.trim();
    (!s.is_empty() && s.chars().count() <= max).then(|| s.to_string())
}

/// An entry id: lowercase letters, digits and `-`, from a letter, at most 40.
pub(crate) fn valid_id(id: &str) -> bool {
    let b = id.as_bytes();
    !b.is_empty() && b.len() <= 40 && b[0].is_ascii_lowercase() && b.iter().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == b'-')
}

// ── cache ───────────────────────────────────────────────────────────────────

fn cache_dir(kind: &str) -> PathBuf {
    appv3_core::settings().cache_dir.join("marketplace").join(kind)
}

struct Cached {
    body: String,
    url: String,
    fetched: SystemTime,
}

fn read_cache(d: &Path) -> Option<Cached> {
    let meta: Value = serde_json::from_str(&std::fs::read_to_string(d.join("meta.json")).ok()?).ok()?;
    let fetched = SystemTime::UNIX_EPOCH + Duration::from_secs(meta.get("fetched_at")?.as_u64()?);
    Some(Cached { body: std::fs::read_to_string(d.join("list.json")).ok()?, url: meta.get("url")?.as_str()?.to_string(), fetched })
}

fn write_cache(d: &Path, c: &Cached) -> std::io::Result<()> {
    std::fs::create_dir_all(d)?;
    std::fs::write(d.join("list.json"), &c.body)?;
    let secs = c.fetched.duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    std::fs::write(d.join("meta.json"), json!({"url": c.url, "fetched_at": secs}).to_string())
}

/// The cached list in `dir` for `url`, when `read` accepts it.
fn from_cache<T>(dir: &Path, url: &str, read: impl Fn(&str) -> Option<T>) -> Option<T> {
    read_cache(dir).filter(|c| c.url == url).and_then(|c| read(&c.body))
}

/// The `kind` list's last good copy without calling out.
pub fn cached<T>(kind: &str, read: impl Fn(&str) -> Option<T>) -> Option<T> {
    from_cache(&cache_dir(kind), &format!("{}/{kind}", base()?), read)
}

// ── fetch ───────────────────────────────────────────────────────────────────

async fn get_text(url: &str) -> Result<String, String> {
    let r = reqwest::Client::new().get(url).timeout(FETCH_TIMEOUT).send().await.map_err(|e| e.to_string())?;
    if !r.status().is_success() {
        return Err(format!("HTTP {}", r.status().as_u16()));
    }
    let bytes = r.bytes().await.map_err(|e| e.to_string())?;
    if bytes.len() > MAX_BYTES {
        return Err("too large".into());
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "not UTF-8".into())
}

/// The `kind` list as `read` makes it: fetched when the cache is older than
/// 15 minutes (or now with `refresh`), else the cache; a fetch that fails or
/// that `read` rejects falls back to the cache. `None` when there is neither.
pub async fn load<T>(kind: &str, refresh: bool, read: impl Fn(&str) -> Option<T>) -> Option<(T, Source)> {
    static LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _g = LOCK.lock().await;
    let url = format!("{}/{kind}", base()?);
    let dir = cache_dir(kind);
    let cached = read_cache(&dir).filter(|c| c.url == url);
    let fresh = cached.as_ref().is_some_and(|c| c.fetched.elapsed().is_ok_and(|e| e < FRESH_FOR));
    if fresh && !refresh {
        if let Some(v) = cached.as_ref().and_then(|c| read(&c.body)) {
            return Some((v, "cache"));
        }
    }
    match get_text(&url).await {
        Ok(body) => match read(&body) {
            Some(v) => {
                if let Err(e) = write_cache(&dir, &Cached { body, url, fetched: SystemTime::now() }) {
                    tracing::warn!("marketplace_cache_write_failed kind={} error={}", kind, e);
                }
                return Some((v, "cloud"));
            }
            None => tracing::warn!("marketplace_unreadable kind={}", kind),
        },
        Err(e) => tracing::info!("marketplace_fetch_failed url={} error={}", url, e),
    }
    cached.as_ref().and_then(|c| read(&c.body)).map(|v| (v, "cache"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const URL: &str = "https://list.example/v1/connectors";

    #[test]
    fn a_cache_is_used_only_for_the_same_address_and_when_it_reads() {
        let dir = tempfile::tempdir().unwrap();
        let read = |s: &str| (!s.starts_with('{')).then(|| s.to_string());
        assert_eq!(from_cache(dir.path(), URL, read), None, "no cache: no list, no panic");
        write_cache(dir.path(), &Cached { body: "list".into(), url: URL.into(), fetched: SystemTime::now() }).unwrap();
        assert_eq!(from_cache(dir.path(), URL, read).as_deref(), Some("list"));
        assert_eq!(from_cache(dir.path(), "https://other.example/v1/connectors", read), None, "a cache of another list");
        std::fs::write(dir.path().join("list.json"), "{broken").unwrap();
        assert_eq!(from_cache(dir.path(), URL, read), None, "an unreadable cache is ignored");
    }

    /// Process-wide settings: nextest runs each test in its own process.
    #[test]
    fn an_old_gallery_address_alone_turns_the_marketplace_off() {
        for k in ["OPENAGENTD_MARKETPLACE", "OPENAGENTD_GALLERY", "OPENAGENTD_MARKETPLACE_URL"] {
            std::env::remove_var(k);
        }
        assert_eq!(base().as_deref(), Some(DEFAULT_BASE));
        // An organization's own signed list: never swapped for the public one unasked.
        std::env::set_var("OPENAGENTD_GALLERY_URL", "https://lists.example.com/connectors/v1.json");
        assert_eq!(base(), None);
        std::env::set_var("OPENAGENTD_MARKETPLACE_URL", "https://lists.example.com/marketplace/v1/");
        assert_eq!(base().as_deref(), Some("https://lists.example.com/marketplace/v1"));
        std::env::set_var("OPENAGENTD_MARKETPLACE_URL", "http://lists.example.com/v1");
        assert_eq!(base(), None, "plain http is refused");
    }

    #[test]
    fn a_document_needs_version_one_and_its_kind() {
        let doc = json!({"version": 1, "connectors": [{"id": "x"}]});
        assert_eq!(items(&doc, "connectors").unwrap().len(), 1);
        assert!(items(&doc, "plugins").is_err());
        assert!(items(&json!({"version": 2, "connectors": []}), "connectors").is_err());
    }
}
