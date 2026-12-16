//! `plugins.json`: which plugins the user turned off.
//!
//! `{config_dir}/plugins.json` is `{"schema_version": 1, "disabled": ["name", …]}`
//! (`appv3_core::schema_version`). Reading is forgiving (a missing or broken
//! file means nothing is disabled; a file from a newer OpenAgentd is not
//! read and not overwritten); writing is atomic.

use std::collections::BTreeSet;
use std::fs;
use std::io::{self, Write};
use std::path::Path;
use std::sync::Mutex;

use serde_json::{Map, Value};

/// The file in the config dir that lists the disabled plugins.
pub const STATE_FILE: &str = "plugins.json";

/// `plugins.json`'s format version. This crate sits beside `appv3_core` in
/// the layer order, so it applies the same rule (`appv3_core::schema_version`)
/// itself: missing is 1, newer is refused. Add migrations in [`upgrade`].
pub const SCHEMA_VERSION: u64 = 1;

fn upgrade(document: &mut Map<String, Value>) -> Result<(), String> {
    match document.get("schema_version") {
        None | Some(Value::Null) => {}
        Some(v) => match v.as_u64() {
            Some(n) if (1..=SCHEMA_VERSION).contains(&n) => {}
            Some(n) if n > SCHEMA_VERSION => {
                return Err(format!("{STATE_FILE} was written by a newer OpenAgentd (schema_version {n}; this one reads up to {SCHEMA_VERSION}). Update OpenAgentd."))
            }
            _ => return Err(format!("{STATE_FILE}: schema_version must be a whole number from 1, not {v}")),
        },
    }
    document.insert("schema_version".into(), Value::from(SCHEMA_VERSION));
    Ok(())
}

/// Serialises writers in this process, so two `set_enabled` calls cannot
/// lose each other's change. The rename makes each write atomic on disk.
static WRITE_LOCK: Mutex<()> = Mutex::new(());

/// The names of the disabled plugins, from `{config_dir}/plugins.json`. A
/// missing or invalid file disables nothing.
pub fn disabled(config_dir: &Path) -> BTreeSet<String> {
    let path = config_dir.join(STATE_FILE);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(e) => {
            if e.kind() != io::ErrorKind::NotFound {
                tracing::warn!(path = %path.display(), error = %e, "cannot read the plugin state file");
            }
            return BTreeSet::new();
        }
    };
    match serde_json::from_slice::<Value>(&bytes) {
        Ok(mut document) => match document.as_object_mut().map_or(Ok(()), upgrade) {
            Ok(()) => names(document.get("disabled")),
            Err(e) => {
                tracing::warn!(path = %path.display(), error = %e, "the plugin state file cannot be read; no plugin is disabled");
                BTreeSet::new()
            }
        },
        Err(e) => {
            tracing::warn!(path = %path.display(), error = %e, "the plugin state file is not valid JSON; no plugin is disabled");
            BTreeSet::new()
        }
    }
}

/// Enables or disables the plugin `name` and writes `plugins.json`
/// atomically and durably (a synced temporary file, a rename, a synced directory), creating `config_dir` if
/// needed. Other keys in an existing file are kept; an invalid file is
/// replaced.
pub fn set_enabled(config_dir: &Path, name: &str, enabled: bool) -> io::Result<()> {
    if name.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "the plugin name is empty"));
    }
    let _guard = WRITE_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    fs::create_dir_all(config_dir)?;
    let path = config_dir.join(STATE_FILE);

    let mut document = match fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()) {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    };
    // A newer format is left alone rather than rewritten in an older one.
    upgrade(&mut document).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    let mut set = names(document.get("disabled"));
    if enabled {
        set.remove(name);
    } else {
        set.insert(name.to_string());
    }
    document.insert("disabled".to_string(), Value::Array(set.into_iter().map(Value::String).collect()));

    let mut text = serde_json::to_string_pretty(&Value::Object(document)).map_err(io::Error::other)?;
    text.push('\n');
    write_atomic(&path, text.as_bytes())
}

fn names(value: Option<&Value>) -> BTreeSet<String> {
    value.and_then(Value::as_array).map(|items| items.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default()
}

fn write_atomic(path: &Path, data: &[u8]) -> io::Result<()> {
    let temporary = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let result = fs::File::create(&temporary).and_then(|mut file| {
        file.write_all(data)?;
        file.sync_all()
    });
    let result = result.and_then(|()| fs::rename(&temporary, path));
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    } else if let Some(dir) = path.parent() {
        sync_dir(dir);
    }
    result
}

/// Best-effort fsync of a directory, making a rename in it durable. Windows
/// cannot open directories for this (and NTFS journals renames).
fn sync_dir(dir: &Path) {
    #[cfg(unix)]
    if let Ok(d) = fs::File::open(dir) {
        let _ = d.sync_all();
    }
    #[cfg(not(unix))]
    let _ = dir;
}
