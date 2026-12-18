//! `skills.json`: the skills this app leaves out of its own list, while every
//! file in the skill's folder stays exactly as it is.
//!
//! `{"schema_version": 1, "disabled": ["/Users/me/.agents/skills/deploy"]}`.
//! An entry names a skill's resolved folder, not its name or a flag inside
//! `SKILL.md`: another tool reading the folder still sees the skill, an edit
//! to the file keeps the skill off, and a skill later created elsewhere is
//! never silently off. Discovery marks an entry's skill off for this app only
//! (the session's skill list); the `skill` tool refuses it while `/name` still
//! runs it, and Delete removes the folder and clears its entry.
//!
//! The entries are absolute folders on this computer, so the file is
//! machine-local: a config folder copied to another machine names no folder
//! there and leaves every skill on, which is the safe reading.

use crate::schema_version::{Format, SchemaVersion};
use anyhow::Result;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// `skills.json`'s format. Add a migration here when its shape changes.
pub const FORMAT: Format = Format { file: "skills.json", current: 1, oldest: 1, migrations: &[] };

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SkillState {
    pub schema_version: SchemaVersion<{ FORMAT.current }>,
    /// The resolved folder of each skill this app leaves out, sorted.
    pub disabled: Vec<String>,
}

pub fn path() -> PathBuf {
    crate::settings().config_dir.join(FORMAT.file)
}

/// A skill folder as an entry stores it: with symlinks resolved, so the same
/// folder reached through a link is one entry.
fn folder(dir: &Path) -> PathBuf {
    dunce::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf())
}

fn entry(dir: &Path) -> String {
    folder(dir).display().to_string()
}

/// The file at `path`, or no entries when it is missing.
pub fn load_from(path: &Path) -> Result<SkillState> {
    if !path.exists() {
        return Ok(SkillState::default());
    }
    let mut raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path)?)?;
    FORMAT.upgrade_value(&mut raw).map_err(anyhow::Error::msg)?;
    serde_json::from_value(raw).map_err(anyhow::Error::from)
}

/// Writes `state` to `path`; a file from a newer OpenAgentd is not overwritten.
pub fn save_to(path: &Path, state: SkillState) -> Result<SkillState> {
    if path.exists() {
        let mut raw: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path)?).unwrap_or_default();
        if raw.is_object() {
            FORMAT.upgrade_value(&mut raw).map_err(anyhow::Error::msg)?;
        }
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let mut text = serde_json::to_string_pretty(&state)?;
    text.push('\n');
    crate::secret_files::write_atomic(path, &text)?;
    remember(path, &state.disabled);
    Ok(state)
}

/// What identifies a version of the file, so discovery's read is served from
/// memory until it changes.
#[derive(Clone, PartialEq, Eq)]
struct Stamp {
    modified: Option<std::time::SystemTime>,
    len: u64,
}

fn stamp(path: &Path) -> Stamp {
    match std::fs::metadata(path) {
        Ok(m) => Stamp { modified: m.modified().ok(), len: m.len() },
        Err(_) => Stamp { modified: None, len: 0 },
    }
}

/// `(path, its stamp, the folders it disabled at that stamp)`.
type Cache = Option<(PathBuf, Stamp, Arc<Vec<String>>)>;

static CACHE: OnceLock<Mutex<Cache>> = OnceLock::new();
/// Held while the file is read, changed and written back, so two toggles in
/// one process never lose each other's entry.
static WRITE: Mutex<()> = Mutex::new(());

fn remember(path: &Path, folders: &[String]) {
    let entry = (path.to_path_buf(), stamp(path), Arc::new(folders.to_vec()));
    *CACHE.get_or_init(Default::default).lock().unwrap() = Some(entry);
}

/// The folders `path` disables, read again only when the file changed: skill
/// discovery asks on every turn.
fn disabled_of(path: &Path) -> Arc<Vec<String>> {
    let now = stamp(path);
    let shared = CACHE.get_or_init(Default::default);
    let mut cached = shared.lock().unwrap();
    if let Some((cached_path, cached_stamp, folders)) = cached.as_ref() {
        if cached_path == path && *cached_stamp == now {
            return folders.clone();
        }
    }
    let folders = match load_from(path) {
        Ok(state) => state.disabled,
        Err(e) => {
            // Fail open: a file this build cannot read must not hide every skill.
            tracing::warn!("skill_state_unreadable path={} error={}", path.display(), e);
            vec![]
        }
    };
    let folders = Arc::new(folders);
    *cached = Some((path.to_path_buf(), now, folders.clone()));
    folders
}

/// Whether this app leaves out the skill in `dir`.
pub fn is_disabled(dir: &Path) -> bool {
    let wanted = entry(dir);
    disabled_of(&path()).contains(&wanted)
}

/// [`is_disabled`] with the file named, for a caller that keeps its own config.
fn set_disabled_in(path: &Path, dir: &Path, on: bool) -> Result<()> {
    let _writing = WRITE.lock().unwrap();
    let mut state = load_from(path)?;
    let wanted = entry(dir);
    state.disabled.retain(|f| *f != wanted);
    if on {
        state.disabled.push(wanted);
    }
    state.disabled.sort();
    // A folder removed outside the app would otherwise keep a skill of the
    // same path off before it exists; this drops such an entry on the next write.
    state.disabled.retain(|f| Path::new(f).is_dir());
    save_to(path, state).map(|_| ())
}

/// Leaves the skill in `dir` out of this app's list (`on`), or puts it back.
pub fn set_disabled(dir: &Path, on: bool) -> Result<()> {
    set_disabled_in(&path(), dir, on)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn skill_in(root: &Path, name: &str) -> PathBuf {
        let dir = root.join(name);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("SKILL.md"), "---\nname: x\ndescription: d\n---\nbody\n").unwrap();
        dir
    }

    #[test]
    fn an_entry_survives_a_reload_and_is_cleared_by_its_folder() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("config/skills.json");
        let deploy = skill_in(d.path(), "deploy");
        let notes = skill_in(d.path(), "notes");

        assert_eq!(load_from(&file).unwrap(), SkillState::default(), "a missing file disables nothing");
        set_disabled_in(&file, &deploy, true).unwrap();
        set_disabled_in(&file, &notes, true).unwrap();
        set_disabled_in(&file, &deploy, true).unwrap();
        let saved = load_from(&file).unwrap();
        assert_eq!(saved.disabled, vec![entry(&deploy), entry(&notes)], "one entry per folder, sorted; a second toggle adds none",);

        set_disabled_in(&file, &deploy, false).unwrap();
        assert_eq!(load_from(&file).unwrap().disabled, vec![entry(&notes)], "Enable removes exactly that entry");
        assert!(std::fs::read_to_string(&file).unwrap().contains("\"schema_version\": 1"));
    }

    #[test]
    fn a_folder_that_is_gone_does_not_keep_its_path_off() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("skills.json");
        let deploy = skill_in(d.path(), "deploy");
        let notes = skill_in(d.path(), "notes");
        set_disabled_in(&file, &deploy, true).unwrap();
        std::fs::remove_dir_all(&deploy).unwrap();
        set_disabled_in(&file, &notes, true).unwrap();
        assert_eq!(load_from(&file).unwrap().disabled, vec![entry(&notes)], "an entry whose folder is gone is dropped on the next write");
    }

    #[test]
    fn a_newer_file_is_refused_rather_than_misread() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("skills.json");
        let deploy = skill_in(d.path(), "deploy");
        std::fs::write(&file, r#"{"schema_version": 2, "disabled": []}"#).unwrap();
        assert!(load_from(&file).unwrap_err().to_string().contains("Update OpenAgentd"));
        assert!(set_disabled_in(&file, &deploy, true).is_err());
        assert!(save_to(&file, SkillState::default()).is_err(), "a save never overwrites a file from a newer OpenAgentd");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), r#"{"schema_version": 2, "disabled": []}"#);
    }

    #[test]
    fn a_read_is_served_from_memory_until_the_file_changes() {
        let d = tempfile::tempdir().unwrap();
        let file = d.path().join("skills.json");
        let deploy = skill_in(d.path(), "deploy");
        let notes = skill_in(d.path(), "notes");
        assert!(disabled_of(&file).is_empty());
        let first = disabled_of(&file);
        assert!(Arc::ptr_eq(&first, &disabled_of(&file)), "an unchanged file is not parsed again");

        // A write outside the app is seen, so an editor's edit still counts.
        save_to(&file, SkillState { disabled: vec![entry(&deploy)], ..Default::default() }).unwrap();
        assert_eq!(*disabled_of(&file), vec![entry(&deploy)]);
        std::fs::write(&file, format!("{}\n", serde_json::json!({"schema_version": 1, "disabled": [entry(&notes)]}))).unwrap();
        assert_eq!(*disabled_of(&file), vec![entry(&notes)]);
    }
}
