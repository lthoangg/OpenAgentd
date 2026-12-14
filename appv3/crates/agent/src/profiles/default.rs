//! The default agent's profile file, `openagentd.md`: coding guidance that
//! is no longer built into the prompt, so a person can edit it. It is
//! written once. `settings.yaml` records that, so a deleted file stays
//! deleted and the default agent then runs on the built-in rules alone.

use super::DEFAULT_NAME;
use appv3_core::runtime_settings as rs;
use std::io::Write;
use std::path::Path;

/// The file as first written.
pub const DEFAULT_PROFILE: &str = include_str!("../../data/openagentd.md");

/// Create `<agents_dir>/openagentd.md` unless it was created before or a
/// file is already there. Returns whether it wrote the file.
pub fn ensure_default_file(agents_dir: &Path, settings_path: &Path) -> anyhow::Result<bool> {
    if rs::load_runtime_settings_from(settings_path)?.default_agent_profile_created {
        return Ok(false);
    }
    std::fs::create_dir_all(agents_dir)?;
    let file = agents_dir.join(format!("{DEFAULT_NAME}.md"));
    let wrote = match std::fs::OpenOptions::new().write(true).create_new(true).open(&file) {
        Ok(mut f) => {
            f.write_all(DEFAULT_PROFILE.as_bytes())?;
            true
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => false,
        Err(e) => return Err(e.into()),
    };
    rs::update_runtime_settings_at::<(), anyhow::Error>(settings_path, |cfg| {
        cfg.default_agent_profile_created = true;
        Ok(())
    })?;
    Ok(wrote)
}
