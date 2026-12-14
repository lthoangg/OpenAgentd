//! Profile files as text, for Settings → Agents: read one, save it back,
//! start a new one from a template, delete one. A file is named by where it
//! is ([`Place`]) and its file name in that folder, never by a path, so a
//! request cannot reach a file outside the agents folders.
//!
//! A save keeps the text as typed, even when it no longer loads: the list
//! then shows the file under its skip reason, as for a hand edit. A save
//! carries the etag the text was read with, so an edit made meanwhile (by
//! hand, or by an agent) is not overwritten ([`FileError::Changed`]).
//! Plugin files are read-only: the plugin owns them.

use super::{global_dir, parse::valid_name, plugin_agents, project_dir, MAX_FILE_BYTES};
use std::path::{Path, PathBuf};

/// The folder a profile file is in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    Global,
    /// The project's `.agents/agents` of this workspace.
    Project(String),
    /// The `agents/` folder of this plugin.
    Plugin(String),
}

/// One profile file's text.
#[derive(Debug, Clone, PartialEq)]
pub struct FileText {
    pub file: String,
    pub path: PathBuf,
    pub content: String,
    pub etag: String,
    pub read_only: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum FileError {
    NotFound(String),
    /// The file changed since the text being saved was read.
    Changed,
    /// A new file's name is taken.
    Exists(String),
    Invalid(String),
    ReadOnly,
    Io(String),
}

impl std::fmt::Display for FileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FileError::NotFound(file) => write!(f, "There is no agent file `{file}` here."),
            FileError::Changed => write!(f, "The file changed since it was opened. Reload it, then make your edit again."),
            FileError::Exists(file) => write!(f, "`{file}` already exists."),
            FileError::Invalid(why) => write!(f, "{why}"),
            FileError::ReadOnly => write!(f, "A plugin's agent file is read-only."),
            FileError::Io(why) => write!(f, "{why}"),
        }
    }
}

/// A file name the folder can hold: `<something>.md`, no folder in it.
fn check_file_name(file: &str) -> Result<(), FileError> {
    let ok = file.len() <= 128 && file.ends_with(".md") && file.len() > 3 && !file.starts_with('.') && !file.contains(['/', '\\', '\0']) && !file.contains("..");
    if ok {
        Ok(())
    } else {
        Err(FileError::Invalid(format!("`{file}` is not an agent file name.")))
    }
}

fn inside(root: &Path, path: &Path) -> bool {
    appv3_tools::paths::resolve(path).starts_with(appv3_tools::paths::resolve(root))
}

/// The writable folder of `place`, and the root it must stay inside.
fn folder(place: &Place) -> Result<(PathBuf, Option<PathBuf>), FileError> {
    match place {
        Place::Global => Ok((global_dir(), None)),
        Place::Project(ws) => {
            let dir = project_dir(Some(ws)).ok_or_else(|| FileError::Invalid("Project agents need a workspace folder.".into()))?;
            let root = dir.parent().and_then(Path::parent).map(Path::to_path_buf);
            Ok((dir, root))
        }
        Place::Plugin(_) => Err(FileError::ReadOnly),
    }
}

/// The path of `file` in `place`, and whether it may be written.
fn locate(place: &Place, file: &str) -> Result<(PathBuf, bool), FileError> {
    check_file_name(file)?;
    if let Place::Plugin(name) = place {
        let found = plugin_agents().into_iter().filter(|p| p.plugin == *name).flat_map(|p| p.files.clone()).find(|f| f.file_name().is_some_and(|n| n == file));
        return found.map(|f| (f, false)).ok_or_else(|| FileError::NotFound(file.into()));
    }
    let (dir, root) = folder(place)?;
    let path = dir.join(file);
    if root.is_some_and(|r| !inside(&r, &path)) {
        return Err(FileError::Invalid("That file leads outside the project.".into()));
    }
    Ok((path, true))
}

fn text_of(path: PathBuf, file: &str, writable: bool) -> Result<FileText, FileError> {
    let raw = match std::fs::read(&path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(FileError::NotFound(file.into())),
        Err(e) => return Err(FileError::Io(format!("cannot read {}: {e}", path.display()))),
    };
    let etag = appv3_memory::compute_etag(&raw);
    Ok(FileText { file: file.into(), path, content: String::from_utf8_lossy(&raw).into_owned(), etag, read_only: !writable })
}

fn write_atomic(path: &Path, content: &str) -> Result<(), FileError> {
    let io = |e: std::io::Error| FileError::Io(format!("cannot write {}: {e}", path.display()));
    let dir = path.parent().unwrap_or(Path::new("."));
    std::fs::create_dir_all(dir).map_err(io)?;
    // A dot file: the folder's listing skips it.
    let tmp = dir.join(format!(".{}.tmp", path.file_name().and_then(|n| n.to_str()).unwrap_or("agent")));
    std::fs::write(&tmp, content).and_then(|_| std::fs::rename(&tmp, path)).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        io(e)
    })
}

pub fn read(place: &Place, file: &str) -> Result<FileText, FileError> {
    let (path, writable) = locate(place, file)?;
    text_of(path, file, writable)
}

/// Save `content` as `file`. With `if_match`, only over the text that etag names.
pub fn write(place: &Place, file: &str, content: &str, if_match: Option<&str>) -> Result<FileText, FileError> {
    let (path, writable) = locate(place, file)?;
    if !writable {
        return Err(FileError::ReadOnly);
    }
    if content.len() as u64 > MAX_FILE_BYTES {
        return Err(FileError::Invalid(format!("An agent file holds at most {} KB.", MAX_FILE_BYTES / 1024)));
    }
    if let Some(expected) = if_match {
        match text_of(path.clone(), file, true) {
            Ok(now) if now.etag == expected => {}
            Ok(_) | Err(FileError::NotFound(_)) => return Err(FileError::Changed),
            Err(e) => return Err(e),
        }
    }
    write_atomic(&path, content)?;
    text_of(path, file, true)
}

/// Start `<name>.md` from the template, with the default agent's model.
pub fn create(place: &Place, name: &str) -> Result<FileText, FileError> {
    if !valid_name(name) {
        return Err(FileError::Invalid("A name takes lowercase letters, digits and -.".into()));
    }
    let file = format!("{name}.md");
    let (path, writable) = locate(place, &file)?;
    if !writable {
        return Err(FileError::ReadOnly);
    }
    if path.exists() {
        return Err(FileError::Exists(file));
    }
    let model = super::default::default_settings().model.unwrap_or_default();
    write_atomic(&path, &template(name, &model))?;
    text_of(path, &file, true)
}

fn template(name: &str, model: &str) -> String {
    format!(
        "---\nname: {name}\ndescription: Say what this agent does and when another agent should hand it work.\nmodel: {model}\n---\nThis agent's instructions, in the second person: its job, its limits, how it reports.\n"
    )
}

/// Delete `file`. With `if_match`, only the text that etag names.
pub fn delete(place: &Place, file: &str, if_match: Option<&str>) -> Result<(), FileError> {
    let (path, writable) = locate(place, file)?;
    if !writable {
        return Err(FileError::ReadOnly);
    }
    let now = text_of(path.clone(), file, true)?;
    if if_match.is_some_and(|e| e != now.etag) {
        return Err(FileError::Changed);
    }
    std::fs::remove_file(&path).map_err(|e| FileError::Io(format!("cannot remove {}: {e}", path.display())))
}
