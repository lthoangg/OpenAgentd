//! Disposable quota deadlines. No credential material, account labels, pins
//! or session assignments are read or written here.
use super::{now_s, state, Cooldown};
use crate::digest::sha256_hex;
use std::collections::HashMap;
use std::io;
use std::path::Path;
use std::sync::{Mutex, Once, OnceLock};

type Deadlines = HashMap<String, Cooldown>;
static ROOT: OnceLock<std::path::PathBuf> = OnceLock::new();
// Serialize snapshot publication, never holding the pool lock over I/O.
static SYNC: Mutex<()> = Mutex::new(());

pub fn enable_shared_cooldowns() {
    let settings = crate::settings();
    ROOT.get_or_init(|| settings.cache_dir.join("quota").join(sha256_hex(settings.config_dir.as_os_str().as_encoded_bytes())));
}

pub(super) fn key(provider: &str, id: &str) -> String {
    sha256_hex(format!("{}:{provider}{id}", provider.len()))
}

fn load(path: &Path) -> io::Result<Deadlines> {
    let data = match std::fs::read(path) {
        Ok(data) => data,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Deadlines::new()),
        Err(e) => return Err(e),
    };
    let mut values: Deadlines = serde_json::from_slice(&data)?;
    let now = now_s();
    values.retain(|_, v| v.until > now && matches!(v.reason.as_str(), "rate_limit" | "quota" | "spend_limit" | "usage_limit"));
    Ok(values)
}

fn update(root: &Path, k: String, value: Option<&Cooldown>) -> io::Result<Deadlines> {
    std::fs::create_dir_all(root)?;
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).read(true).write(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let lock = opts.open(root.join("deadlines.lock"))?;
    lock.lock()?;
    let path = root.join("deadlines.json");
    let mut values = load(&path)?;
    match value {
        Some(v) if values.get(&k).is_none_or(|old| old.until < v.until) => {
            values.insert(k, v.clone());
        }
        None => {
            values.remove(&k);
        }
        _ => return Ok(values),
    }
    crate::secret_files::write_secret_file(&path, &serde_json::to_string(&values)?)?;
    Ok(values)
}

fn publish(result: io::Result<Deadlines>) -> bool {
    match result {
        Ok(values) => {
            state().lock().unwrap().shared = values;
            true
        }
        Err(_) => {
            static WARN: Once = Once::new();
            WARN.call_once(|| tracing::warn!("quota_cache_unavailable using local cooldowns"));
            false
        }
    }
}

pub(super) fn refresh() {
    if let Some(root) = ROOT.get() {
        let _guard = SYNC.lock().unwrap();
        publish(load(&root.join("deadlines.json")));
    }
}

pub(super) fn save(provider: &str, id: &str, value: Option<&Cooldown>) -> bool {
    let Some(root) = ROOT.get() else { return false };
    let _guard = SYNC.lock().unwrap();
    publish(update(root, key(provider, id), value))
}

#[cfg(test)]
mod tests {
    use super::super::{cooldown, set_cooldown};
    use super::*;

    #[test]
    fn a_shorter_cooldown_does_not_shorten_a_longer_one() {
        let pid = "test-cooldown-max";
        set_cooldown(pid, "a", now_s() + 600.0, "quota");
        set_cooldown(pid, "a", now_s() + 5.0, "rate_limit");
        assert_eq!(cooldown(pid, "a").unwrap().reason, "quota");
    }

    #[test]
    fn concurrent_cooldowns_keep_longest_expiry_and_prune_expired() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let now = now_s().floor();
        std::thread::scope(|scope| {
            for delay in [-10, 100, 500, 20] {
                scope.spawn(move || {
                    let v = Cooldown { until: now + f64::from(delay), reason: "quota".into() };
                    update(root, key("p", if delay < 0 { "old" } else { "active" }), Some(&v)).unwrap();
                });
            }
        });
        let entries = load(&root.join("deadlines.json")).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[&key("p", "active")].until, now + 500.0);
    }

    #[test]
    fn unavailable_cooldown_cache_keeps_local_deadlines() {
        let file = tempfile::NamedTempFile::new().unwrap();
        ROOT.set(file.path().to_owned()).unwrap();
        super::super::set_cooldown("p", "a", now_s() + 60.0, "quota");
        assert!(super::super::cooldown("p", "a").is_some());
    }
}
