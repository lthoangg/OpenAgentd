//! `schema_version`: the format version of a file users and the community
//! write (`settings.yaml`, `server.yaml`, `mcp.json`, `plugins.json`,
//! `plugin-settings/*.json`, keymaps, theme files).
//!
//! A file without the key is version 1. Reading runs the file's migrations
//! from its version up to the current one, in memory; the next save writes
//! the current version, so a file is migrated once. A file from a newer
//! OpenAgentd is refused rather than misread. Each migration is kept for at
//! least two minor releases (about six months), then removed together with
//! support for that version (AGENTS.md → data compatibility).

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// The key every versioned file carries.
pub const KEY: &str = "schema_version";

/// A struct field holding a file's version: `N` by default, so a saved
/// struct always writes the current version.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SchemaVersion<const N: u32>(pub u32);

impl<const N: u32> Default for SchemaVersion<N> {
    fn default() -> Self {
        Self(N)
    }
}

/// Changes a document from version `n` to `n + 1`.
pub type Migration = fn(&mut Map<String, Value>);

/// One versioned file format.
pub struct Format {
    /// The file's name, for messages.
    pub file: &'static str,
    /// The version this OpenAgentd writes.
    pub current: u32,
    /// The oldest version it still reads (raised as old migrations are removed).
    pub oldest: u32,
    /// `migrations[i]` takes version `oldest + i` to `oldest + i + 1`.
    pub migrations: &'static [Migration],
}

impl Format {
    /// Brings `doc` to [`Format::current`] and stamps it. A missing version is 1.
    pub fn upgrade(&self, doc: &mut Map<String, Value>) -> Result<(), String> {
        debug_assert_eq!(self.migrations.len() as u32, self.current - self.oldest, "{}: one migration per version step", self.file);
        let version = match doc.get(KEY) {
            None | Some(Value::Null) => 1,
            Some(v) => v.as_u64().and_then(|n| u32::try_from(n).ok()).filter(|n| *n >= 1).ok_or_else(|| format!("{}: {KEY} must be a whole number from 1, not {v}", self.file))?,
        };
        if version > self.current {
            return Err(format!("{} was written by a newer OpenAgentd ({KEY} {version}; this one reads up to {}). Update OpenAgentd.", self.file, self.current));
        }
        if version < self.oldest {
            return Err(format!(
                "{} uses {KEY} {version}, which this OpenAgentd no longer reads (oldest {}). Open it with an earlier release to migrate it, or recreate it.",
                self.file, self.oldest
            ));
        }
        for migrate in &self.migrations[(version - self.oldest) as usize..] {
            migrate(doc);
        }
        doc.insert(KEY.into(), Value::from(self.current));
        Ok(())
    }

    /// [`Format::upgrade`] for a document that must be a JSON/YAML mapping.
    pub fn upgrade_value(&self, doc: &mut Value) -> Result<(), String> {
        match doc {
            Value::Object(map) => self.upgrade(map),
            _ => Err(format!("{} must contain a mapping.", self.file)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn rename_a_to_b(doc: &mut Map<String, Value>) {
        if let Some(v) = doc.remove("a") {
            doc.insert("b".into(), v);
        }
    }

    const V2: Format = Format { file: "demo.json", current: 2, oldest: 1, migrations: &[rename_a_to_b] };
    const V1: Format = Format { file: "demo.json", current: 1, oldest: 1, migrations: &[] };

    fn up(f: &Format, v: Value) -> Result<Value, String> {
        let mut v = v;
        f.upgrade_value(&mut v).map(|()| v)
    }

    #[test]
    fn a_file_without_a_version_is_version_1_and_is_stamped() {
        assert_eq!(up(&V1, json!({"x": 1})).unwrap(), json!({"x": 1, "schema_version": 1}));
    }

    #[test]
    fn an_older_file_runs_its_migrations_once() {
        assert_eq!(up(&V2, json!({"a": 5})).unwrap(), json!({"b": 5, "schema_version": 2}));
        assert_eq!(up(&V2, json!({"b": 5, "schema_version": 2})).unwrap(), json!({"b": 5, "schema_version": 2}));
    }

    #[test]
    fn a_newer_or_malformed_version_is_refused() {
        assert!(up(&V1, json!({"schema_version": 2})).unwrap_err().contains("Update OpenAgentd"));
        assert!(up(&V1, json!({"schema_version": "one"})).unwrap_err().contains("whole number"));
        assert!(up(&V1, json!({"schema_version": 0})).is_err());
        assert!(up(&V1, json!([1])).is_err());
    }

    #[test]
    fn a_version_older_than_the_oldest_read_is_refused() {
        const V3: Format = Format { file: "demo.json", current: 3, oldest: 2, migrations: &[rename_a_to_b] };
        assert!(up(&V3, json!({"a": 1})).unwrap_err().contains("no longer reads"));
        assert_eq!(up(&V3, json!({"a": 1, "schema_version": 2})).unwrap(), json!({"b": 1, "schema_version": 3}));
    }

    #[test]
    fn the_field_defaults_to_the_current_version() {
        assert_eq!(SchemaVersion::<3>::default().0, 3);
        assert_eq!(serde_json::to_value(SchemaVersion::<3>::default()).unwrap(), json!(3));
    }
}
