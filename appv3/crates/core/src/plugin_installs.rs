//! `plugin-installs.json`: where each plugin installed from the
//! marketplace (or pinned by commit and fingerprint) came from, so it can
//! be updated to a newer pin.
//!
//! `{"schema_version": 1, "plugins": {"<name>": {source, path, rev, sha256,
//! marketplace, installed_at, updated_at, previous_rev, pending}}}`.
//! `pending` holds a newer pin that asks for more than the installed one
//! (`asks`), waiting for the user's OK. A plugin installed from a folder or
//! an unpinned git URL has no record and is never updated by itself.
//!
//! An update keeps the installed folder beside it as
//! `.agentd-backup-<folder>` ([`backup_of`]); [`roll_back`] puts it back
//! when the new version does not load.

use crate::schema_version::{Format, SchemaVersion};
use anyhow::Result;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// `plugin-installs.json`'s format. Add a migration here when its shape changes.
pub const FORMAT: Format = Format { file: "plugin-installs.json", current: 1, oldest: 1, migrations: &[] };

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Installs {
    pub schema_version: SchemaVersion<{ FORMAT.current }>,
    pub plugins: IndexMap<String, Install>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Install {
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub rev: String,
    pub sha256: String,
    /// Installed from a marketplace entry: only these update by themselves.
    pub marketplace: bool,
    /// Seconds since the Unix epoch.
    pub installed_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<u64>,
    /// The commit before the last update, kept for a rollback.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_rev: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_sha256: Option<String>,
    /// A commit that was installed and did not load, so the previous one
    /// was put back.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rolled_back: Option<String>,
    /// The last update was made without asking (nothing new asked for).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub auto_updated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pending: Option<Pending>,
}

/// A newer pin that asks for more than the installed plugin.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Pending {
    pub rev: String,
    /// What it asks for that the installed one does not, in a user's words.
    pub asks: Vec<String>,
}

pub fn path(config_dir: &Path) -> PathBuf {
    config_dir.join("plugin-installs.json")
}

pub fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// Where an update keeps the folder it replaced.
pub fn backup_of(folder: &Path) -> PathBuf {
    let name = folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    folder.with_file_name(format!(".agentd-backup-{name}"))
}

/// Puts the folder an update replaced back in place of `folder`, and the
/// record back to its previous pin, noting the commit that did not load.
pub fn roll_back(config_dir: &Path, name: &str, folder: &Path) -> Result<()> {
    let backup = backup_of(folder);
    anyhow::ensure!(backup.is_dir(), "no previous version of {name} is kept");
    let failed = folder.with_file_name(format!(".agentd-failed-{}", folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
    let _ = std::fs::remove_dir_all(&failed);
    std::fs::rename(folder, &failed)?;
    if let Err(e) = std::fs::rename(&backup, folder) {
        std::fs::rename(&failed, folder)?;
        return Err(e.into());
    }
    let _ = std::fs::remove_dir_all(&failed);
    update(config_dir, |all| {
        if let Some(r) = all.plugins.get_mut(name) {
            if let (Some(rev), Some(sha)) = (r.previous_rev.take(), r.previous_sha256.take()) {
                r.rolled_back = Some(std::mem::replace(&mut r.rev, rev));
                r.sha256 = sha;
            }
            r.auto_updated = false;
        }
    })
}

/// The records, or none when the file is missing.
pub fn load(config_dir: &Path) -> Result<Installs> {
    let p = path(config_dir);
    if !p.exists() {
        return Ok(Installs::default());
    }
    let mut raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&p)?)?;
    FORMAT.upgrade_value(&mut raw).map_err(anyhow::Error::msg)?;
    Ok(serde_json::from_value(raw)?)
}

static WRITE: Mutex<()> = Mutex::new(());

/// Reads the records again, applies `f` and writes them back (atomically).
pub fn update<T>(config_dir: &Path, f: impl FnOnce(&mut Installs) -> T) -> Result<T> {
    let _g = WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = load(config_dir)?;
    let out = f(&mut all);
    std::fs::create_dir_all(config_dir)?;
    let mut text = serde_json::to_string_pretty(&all)?;
    text.push('\n');
    crate::secret_files::write_atomic(&path(config_dir), &text)?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_round_trip_versioned_and_a_newer_file_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()).unwrap(), Installs::default());
        update(dir.path(), |all| {
            all.plugins.insert(
                "office".into(),
                Install { source: "https://example.org/p.git".into(), rev: "a".repeat(40), sha256: "b".repeat(64), marketplace: true, installed_at: 1, ..Default::default() },
            );
        })
        .unwrap();
        let text = std::fs::read_to_string(path(dir.path())).unwrap();
        assert!(text.contains("\"schema_version\": 1"), "{text}");
        assert!(!text.contains("pending"), "{text}");
        assert!(load(dir.path()).unwrap().plugins["office"].marketplace);
        std::fs::write(path(dir.path()), r#"{"schema_version": 2, "plugins": {}}"#).unwrap();
        assert!(load(dir.path()).unwrap_err().to_string().contains("Update OpenAgentd"));
        assert!(update(dir.path(), |_| ()).is_err(), "a newer file is not overwritten");
    }

    #[test]
    fn a_roll_back_puts_the_previous_folder_and_pin_back() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("office");
        for (d, f) in [(&folder, "new.txt"), (&backup_of(&folder), "old.txt")] {
            std::fs::create_dir_all(d).unwrap();
            std::fs::write(d.join(f), "x").unwrap();
        }
        let record = Install {
            rev: "new".into(),
            sha256: "n".into(),
            previous_rev: Some("old".into()),
            previous_sha256: Some("o".into()),
            auto_updated: true,
            marketplace: true,
            ..Default::default()
        };
        update(dir.path(), |all| all.plugins.insert("office".into(), record)).unwrap();
        roll_back(dir.path(), "office", &folder).unwrap();
        assert!(folder.join("old.txt").exists() && !backup_of(&folder).exists());
        let r = &load(dir.path()).unwrap().plugins["office"];
        assert_eq!((r.rev.as_str(), r.sha256.as_str(), r.rolled_back.as_deref(), r.auto_updated), ("old", "o", Some("new"), false));
        assert!(roll_back(dir.path(), "office", &folder).is_err(), "nothing kept to go back to");
    }
}
