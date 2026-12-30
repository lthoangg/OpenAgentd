//! Where the agent's tools resolve paths: the workspace root, the session's
//! artifacts dir, and how a path the model writes becomes an absolute one.
//! By default nothing here refuses a path: the tools reach whatever the user
//! can. With `permissions.workspace_only` the file tools stay inside the
//! workspace and the session's own artifacts dir; a shell command is not
//! confined by it, so a real boundary also needs the shell turned off.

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
    /// Refuse a path that resolves outside the workspace and this session's
    /// artifacts dir (`permissions.workspace_only`).
    pub workspace_only: bool,
}

impl WorkspacePaths {
    pub fn new(workspace: &Path, session_id: Option<String>) -> Self {
        let _ = std::fs::create_dir_all(workspace);
        Self { workspace_root: resolve(workspace), session_id, workspace_only: false }
    }

    pub fn workspace_only(mut self, on: bool) -> Self {
        self.workspace_only = on;
        self
    }

    /// `path` as the model wrote it, made absolute (relative paths are
    /// workspace-relative) and resolved through symlinks. A `~` path is
    /// refused rather than guessed: the model names the home folder in full.
    /// Under [`Self::workspace_only`] the check runs on the resolved path, so
    /// `..` and a symlink pointing out are refused like an absolute path.
    pub fn resolve_input(&self, path: &str) -> Result<PathBuf, ToolError> {
        self.allowed(path, resolve(&self.absolute(path)?))
    }

    /// [`Self::resolve_input`] for a call that removes or renames what is at
    /// `path`: a symlink there is named itself, not what it points to.
    pub fn resolve_entry(&self, path: &str) -> Result<PathBuf, ToolError> {
        let p = self.absolute(path)?;
        match (p.parent(), p.file_name()) {
            (Some(dir), Some(name)) => self.allowed(path, resolve(dir).join(name)),
            _ => self.resolve_input(path),
        }
    }

    fn absolute(&self, path: &str) -> Result<PathBuf, ToolError> {
        if path.starts_with('~') {
            return Err(ToolError::Execution(format!("Tilde paths are not allowed: {path}")));
        }
        Ok(self.workspace_root.join(path))
    }

    fn allowed(&self, path: &str, resolved: PathBuf) -> Result<PathBuf, ToolError> {
        if self.workspace_only && !self.inside(&resolved) {
            return Err(ToolError::Execution(format!("File access is limited to the workspace: {path}")));
        }
        Ok(resolved)
    }

    fn inside(&self, resolved: &Path) -> bool {
        if resolved.starts_with(&self.workspace_root) {
            return true;
        }
        // Only this session's artifacts: without a session the dir is every session's.
        let sid = self.session_id.as_deref().filter(|s| !s.is_empty());
        sid.is_some_and(|s| resolved.starts_with(resolve(&session_artifacts_dir(Some(s)))))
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
