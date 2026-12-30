//! What `patch` finds and puts on disk: a file's bytes and mode, or a
//! symbolic link itself, staged beside its place and renamed into it.

use super::verr;
use crate::ToolError;
use std::path::{Path, PathBuf};

pub(super) const DEFAULT_FILE_MODE: u32 = 0o644;

#[derive(Clone, PartialEq)]
pub(super) struct FileState {
    pub content: Vec<u8>,
    pub mode: u32,
    /// Where the link points, for a link a patch deletes or moves; its
    /// `content` is empty.
    pub link: Option<PathBuf>,
}

impl FileState {
    pub fn file(content: Vec<u8>, mode: u32) -> Self {
        Self { content, mode, link: None }
    }
}

fn file_mode(p: &Path) -> u32 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::metadata(p).map(|m| m.permissions().mode() & 0o7777).unwrap_or(DEFAULT_FILE_MODE)
    }
    #[cfg(not(unix))]
    {
        let _ = p;
        DEFAULT_FILE_MODE
    }
}

/// The file at `p`, or with `as_link` the link there. `None` when missing.
pub(super) fn read_state(p: &Path, as_link: bool) -> Result<Option<FileState>, ToolError> {
    if as_link {
        return Ok(std::fs::read_link(p).ok().map(|to| FileState { content: vec![], mode: 0, link: Some(to) }));
    }
    if !p.exists() {
        return Ok(None);
    }
    if !p.is_file() {
        return Err(verr(format!("Path is a directory: {}", p.display())));
    }
    Ok(Some(FileState::file(std::fs::read(p)?, file_mode(p))))
}

/// Flush staged bytes before the rename so a crash can't publish a truncated
/// file. On Apple platforms `sync_all` is `F_FULLFSYNC` (~5 ms per file, it
/// also drains the drive cache); plain `fsync(2)` (~0.5 ms) is enough for
/// workspace edits, so the full flush is kept only for memory pages.
fn flush_staged(f: &std::fs::File, full: bool) -> std::io::Result<()> {
    #[cfg(target_vendor = "apple")]
    if !full {
        return nix::unistd::fsync(f).map_err(std::io::Error::from);
    }
    let _ = full;
    f.sync_all()
}

/// Write `state` to a temporary name beside `path`, to rename into place.
pub(super) fn stage(path: &Path, state: &FileState, full_sync: bool) -> std::io::Result<PathBuf> {
    let parent = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(parent)?;
    let prefix = format!(".{}.", path.file_name().unwrap_or_default().to_string_lossy());
    let mut builder = tempfile::Builder::new();
    builder.prefix(&prefix).suffix(".tmp");
    if let Some(to) = &state.link {
        let tmp = builder.make_in(parent, |at| make_link(to, at))?;
        return tmp.into_temp_path().keep().map_err(|e| e.error);
    }
    let mut tmp = builder.tempfile_in(parent)?;
    use std::io::Write;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tmp.as_file().set_permissions(std::fs::Permissions::from_mode(state.mode))?;
    }
    tmp.write_all(&state.content)?;
    flush_staged(tmp.as_file(), full_sync)?;
    let (_, p) = tmp.keep().map_err(|e| e.error)?;
    Ok(p)
}

fn make_link(to: &Path, at: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    return std::os::unix::fs::symlink(to, at);
    #[cfg(windows)]
    {
        // Windows has two kinds of link; a relative one starts at its folder.
        if at.parent().unwrap_or(Path::new(".")).join(to).is_dir() {
            std::os::windows::fs::symlink_dir(to, at)
        } else {
            std::os::windows::fs::symlink_file(to, at)
        }
    }
}

/// Remove a file, or a link without following it.
pub(super) fn remove(p: &Path) -> std::io::Result<()> {
    let removed = std::fs::remove_file(p);
    // A link to a folder is removed like a folder on Windows.
    if cfg!(windows) && removed.is_err() && p.is_symlink() {
        return std::fs::remove_dir(p);
    }
    removed
}

/// Whether `to` names the entry `from` in another letter case: the
/// filesystem finds it, though the folder lists no entry of that name.
pub(super) fn is_case_rename(from: &Path, to: &Path) -> bool {
    let (Some(dir), Some(name)) = (to.parent(), to.file_name()) else { return false };
    let same_but_case = from.file_name().is_some_and(|f| f != name && f.to_string_lossy().to_lowercase() == name.to_string_lossy().to_lowercase());
    same_but_case
        && from.parent() == Some(dir)
        && std::fs::symlink_metadata(to).is_ok()
        && std::fs::read_dir(dir).is_ok_and(|entries| !entries.flatten().any(|e| e.file_name() == name))
}
