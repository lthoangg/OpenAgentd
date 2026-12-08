//! Where the agent's tools resolve paths: the workspace root, the session's
//! artifacts dir, and how a path the model writes becomes an absolute one.
//! Nothing here refuses a path: the tools reach whatever the user can.

use crate::ToolError;
use std::path::{Component, Path, PathBuf};

pub const SESSIONS_DIR: &str = "sessions";

pub fn sessions_root() -> PathBuf {
    appv3_core::settings().data_dir.join(SESSIONS_DIR)
}

pub fn session_artifacts_dir(session_id: Option<&str>) -> PathBuf {
    match session_id {
        Some(s) if !s.is_empty() => sessions_root().join(s),
        _ => sessions_root(),
    }
}

/// Where the bundled skills are materialised (`appv3_agent::skills`).
pub fn builtin_skills_root() -> PathBuf {
    appv3_core::settings().cache_dir.join("v3-builtin-skills")
}

/// Lexical + symlink-resolving `Path.resolve()` (non-strict: missing tails ok).
///
/// Walks the path one component at a time and canonicalizes the prefix after
/// each step, so a symlink is followed wherever it sits, even before a
/// missing component and a `..` (`link/missing/../file` is `file` inside
/// the link's target, which is what the OS opens).
pub fn resolve(p: &Path) -> PathBuf {
    if let Ok(c) = dunce::canonicalize(p) {
        return c;
    }
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => {
                out.push(other.as_os_str());
                if let Ok(c) = dunce::canonicalize(&out) {
                    out = c;
                }
            }
        }
    }
    out
}

/// The paths of one tool call: its workspace and its session.
#[derive(Debug)]
pub struct WorkspacePaths {
    pub workspace_root: PathBuf,
    pub session_id: Option<String>,
}

impl WorkspacePaths {
    pub fn new(workspace: &Path, session_id: Option<String>) -> Self {
        let _ = std::fs::create_dir_all(workspace);
        Self { workspace_root: resolve(workspace), session_id }
    }

    /// `path` as the model wrote it, made absolute (relative paths are
    /// workspace-relative) and resolved through symlinks. A `~` path is
    /// refused rather than guessed: the model names the home folder in full.
    pub fn resolve_input(&self, path: &str) -> Result<PathBuf, ToolError> {
        if path.starts_with('~') {
            return Err(ToolError::Execution(format!("Tilde paths are not allowed: {path}")));
        }
        let p = Path::new(path);
        Ok(resolve(&if p.is_absolute() { p.to_path_buf() } else { self.workspace_root.join(p) }))
    }

    pub fn display_path(&self, resolved: &Path) -> String {
        match resolved.strip_prefix(&self.workspace_root) {
            Ok(r) => {
                let s = r.display().to_string();
                if s.is_empty() {
                    ".".into()
                } else {
                    s
                }
            }
            Err(_) => resolved.display().to_string(),
        }
    }

    /// For a missing absolute `raw` path whose workspace-relative reading
    /// exists (`/web/src` for the workspace's `web/src`): a sentence naming
    /// it, prefixed with a space. Empty otherwise. Paths are not rewritten:
    /// `/` stays the machine root.
    pub fn absolute_path_hint(&self, raw: &str) -> String {
        let p = Path::new(raw);
        if !raw.starts_with('/') || p.exists() {
            return String::new();
        }
        let rel = raw.trim_start_matches('/').trim_end_matches('/');
        if rel.is_empty() || !self.workspace_root.join(rel).exists() {
            return String::new();
        }
        format!(" `{raw}` is an absolute path. Did you mean `{rel}` (workspace-relative)?")
    }
}

#[cfg(test)]
mod tests;
