//! `server.yaml`: how the server listens (host, port, access key, CORS,
//! log levels).

use crate::runtime_settings::{load_yaml_or_empty, to_pyyaml};
use crate::schema_version::{Format, SchemaVersion};
use crate::secret_files::write_secret_file;
use crate::settings::settings;
use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct ServerYaml {
    /// The file's format version (`crate::schema_version`); written first.
    pub schema_version: SchemaVersion<{ SERVER_FORMAT.current }>,
    pub host: String,
    #[serde(deserialize_with = "lax_int")]
    pub port: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub access_key: Option<String>,
    /// Browser origins allowed besides the first-party ones
    /// (`OPENAGENTD_CORS_ORIGINS` overrides). The four fields below moved
    /// here from `.env` in v3.32.0; unset ones are not written.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cors_origins: Option<Vec<String>>,
    /// Allow LAN origins without an access key (`OPENAGENTD_ALLOW_INSECURE_LAN`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub allow_insecure_lan: Option<bool>,
    /// Console log level (`OPENAGENTD_LOG_LEVEL`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub log_level: Option<String>,
    /// `app.log` level (`OPENAGENTD_FILE_LOG_LEVEL`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_log_level: Option<String>,
}
impl Default for ServerYaml {
    fn default() -> Self {
        Self {
            schema_version: SchemaVersion::default(),
            host: "127.0.0.1".into(),
            port: 4082,
            access_key: None,
            cors_origins: None,
            allow_insecure_lan: None,
            log_level: None,
            file_log_level: None,
        }
    }
}

/// `server.yaml`'s format. Add a migration here when a key changes shape.
pub const SERVER_FORMAT: Format = Format { file: "server.yaml", current: 1, oldest: 1, migrations: &[] };

/// pydantic lax-mode `int`: ints, bools, integral floats, integer strings.
fn lax_int_value(v: &serde_json::Value) -> Option<i64> {
    match v {
        serde_json::Value::Bool(b) => Some(*b as i64),
        serde_json::Value::Number(n) => n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0 && f.abs() < 9.2e18).map(|f| f as i64)),
        serde_json::Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn lax_int<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<i64, D::Error> {
    let v = serde_json::Value::deserialize(d)?;
    lax_int_value(&v).ok_or_else(|| serde::de::Error::custom("Input should be a valid integer"))
}

/// `server.yaml`, or the defaults when it is missing; `Err` when it cannot
/// be read or parsed.
pub fn load_server_settings() -> Result<ServerYaml> {
    Ok(try_read_server_yaml_at(&settings().server_settings_path())?.unwrap_or_default())
}

pub fn save_server_settings(cfg: &ServerYaml) -> Result<()> {
    save_server_yaml_at(&settings().server_settings_path(), cfg)
}

fn save_server_yaml_at(path: &Path, cfg: &ServerYaml) -> Result<()> {
    write_secret_file(path, &to_pyyaml(cfg)?)?;
    Ok(())
}

/// `server.yaml` at `path`, without touching the process settings (which
/// are built from it). `None` when it is missing; `Err` when it cannot be
/// read or parsed.
fn try_read_server_yaml_at(path: &Path) -> Result<Option<ServerYaml>> {
    if !path.exists() {
        return Ok(None);
    }
    let mut raw = load_yaml_or_empty(&std::fs::read_to_string(path)?, "server.yaml")?;
    if !raw.is_object() {
        bail!("server.yaml must contain a YAML mapping.");
    }
    SERVER_FORMAT.upgrade_value(&mut raw).map_err(anyhow::Error::msg)?;
    Ok(Some(serde_json::from_value(raw)?))
}

/// [`try_read_server_yaml_at`] for building settings: a missing or broken
/// file gives `None` (the server then uses its defaults; `agentd doctor`
/// reports the broken file, and the log says why it was not used).
pub fn read_server_yaml_at(path: &Path) -> Option<ServerYaml> {
    try_read_server_yaml_at(path).unwrap_or_else(|e| {
        tracing::warn!("server_yaml_ignored path={} error={:#}", path.display(), e);
        None
    })
}

/// `OPENAGENTD_CORS_ORIGINS` text: a JSON list or comma-separated.
pub fn parse_origins(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_else(|_| raw.split(',').map(|s| s.trim().to_string()).collect())
}

/// Boolean variable text, as the server reads it.
pub fn parse_env_bool(raw: &str) -> bool {
    matches!(raw.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on" | "t" | "y")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_without_a_version_loads_and_saves_with_one_and_a_newer_one_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("server.yaml");
        std::fs::write(&p, "port: 9000\n").unwrap();
        let cfg = try_read_server_yaml_at(&p).unwrap().unwrap();
        assert_eq!(cfg.port, 9000);
        save_server_yaml_at(&p, &cfg).unwrap();
        assert!(std::fs::read_to_string(&p).unwrap().starts_with("schema_version: 1\n"));
        std::fs::write(&p, "schema_version: 7\nport: 9000\n").unwrap();
        assert!(try_read_server_yaml_at(&p).unwrap_err().to_string().contains("Update OpenAgentd"));
        assert_eq!(read_server_yaml_at(&p), None, "the server starts on its defaults");
    }
}
