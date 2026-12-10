//! The tree hash `agentd-plugin-tree-v1`: one fingerprint for a plugin
//! folder as it lands on disk, whether it came from git or an archive.
//!
//! The definition, fixed byte for byte (other implementations, such as the
//! tools that write the gallery list, check themselves against
//! `tests/tree-hash-vectors.json`):
//!
//! - Every folder, file and link under the plugin folder is an entry; the
//!   folder itself is not, and neither is a `.git` directly in it (nor
//!   anything under that `.git`).
//! - Each entry is one line ending in `\n`, by its `/`-separated path
//!   relative to the plugin folder: `dir <path>`, `file <sha256 hex of the
//!   contents> <path>`, or `link <path>\t<target as written>`. A tab cannot
//!   be in a name or a target (control characters are refused), so every
//!   line reads one way only.
//! - The lines are sorted by the UTF-8 bytes of the path.
//! - The hash is the lowercase hex sha256 of `agentd-plugin-tree-v1\n`
//!   followed by the lines.
//!
//! The exec bit and other modes are not part of it. A folder that cannot be
//! hashed is refused rather than hashed partly: a name or link target that is
//! not UTF-8 or holds a control character, a link that is absolute or leads
//! outside the plugin folder, anything that is not a file, folder or link, or
//! a folder over [`Limits`].

use sha2::{Digest, Sha256};
use std::fmt;
use std::io::Read;
use std::path::{Component, Path};

pub const FORMAT: &str = "agentd-plugin-tree-v1";

/// The most a plugin folder may hold.
#[derive(Clone, Copy, Debug)]
pub struct Limits {
    /// Total bytes of every file.
    pub bytes: u64,
    /// Entries (folders, files and links).
    pub entries: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Limits { bytes: 100 * 1024 * 1024, entries: 20_000 }
    }
}

#[derive(Debug)]
pub enum TreeError {
    /// Over a limit; the text names which, as a user reads it.
    TooLarge(String),
    /// An entry the plugin may not hold: its path (escaped) and why.
    Unsafe {
        path: String,
        why: &'static str,
    },
    Io(std::io::Error),
}

impl fmt::Display for TreeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            TreeError::TooLarge(cap) => write!(f, "the plugin is larger than {cap}"),
            TreeError::Unsafe { path, why } => write!(f, "{path} {why}"),
            TreeError::Io(e) => write!(f, "{e}"),
        }
    }
}

impl std::error::Error for TreeError {}

impl From<std::io::Error> for TreeError {
    fn from(e: std::io::Error) -> Self {
        TreeError::Io(e)
    }
}

/// A name or path as text a message can show, with escapes for anything odd.
fn shown(s: &str) -> String {
    s.escape_debug().to_string()
}

fn unsafe_entry(path: &str, why: &'static str) -> TreeError {
    TreeError::Unsafe { path: shown(path), why }
}

/// Whether `target`, written in the link at `link_rel` (a `/`-separated path
/// under the plugin folder), stays inside it by its text.
fn stays_inside(link_rel: &str, target: &str) -> bool {
    let mut depth: i64 = link_rel.matches('/').count() as i64;
    for part in Path::new(target).components() {
        match part {
            Component::Normal(_) => depth += 1,
            Component::CurDir => {}
            Component::ParentDir => {
                depth -= 1;
                if depth < 0 {
                    return false;
                }
            }
            Component::RootDir | Component::Prefix(_) => return false,
        }
    }
    // A backslash is a separator on Windows and a name character elsewhere: refuse it on every system.
    !target.contains('\\')
}

fn utf8_name<'a>(name: &'a std::ffi::OsStr, rel_dir: &str) -> Result<&'a str, TreeError> {
    let Some(name) = name.to_str() else {
        return Err(unsafe_entry(&format!("{rel_dir}{}", name.to_string_lossy()), "has a name that is not UTF-8"));
    };
    if name.chars().any(char::is_control) || name.contains('\\') {
        return Err(unsafe_entry(&format!("{rel_dir}{name}"), "has a control character or a backslash in its name"));
    }
    Ok(name)
}

fn file_hash(path: &Path, total: &mut u64, limits: &Limits) -> Result<String, TreeError> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        *total += n as u64;
        if *total > limits.bytes {
            return Err(TreeError::TooLarge(format!("{} MB unpacked", limits.bytes / (1024 * 1024))));
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex(&hasher.finalize()))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The tree hash of the plugin folder `root`, refusing what may not be in a
/// plugin. A link is never followed for hashing; it must lead to somewhere
/// inside `root` both by its text and once resolved.
pub fn tree_hash(root: &Path, limits: &Limits) -> Result<String, TreeError> {
    let real_root = dunce::canonicalize(root)?;
    let mut lines: Vec<(String, String)> = vec![];
    let mut total = 0u64;
    // (folder on disk, its path relative to root with a trailing '/', or "" for root)
    let mut stack = vec![(real_root.clone(), String::new())];
    while let Some((dir, rel_dir)) = stack.pop() {
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            let file_name = entry.file_name();
            if rel_dir.is_empty() && file_name == ".git" {
                continue;
            }
            let name = utf8_name(&file_name, &rel_dir)?;
            let rel = format!("{rel_dir}{name}");
            if lines.len() >= limits.entries {
                return Err(TreeError::TooLarge(format!("{} files", limits.entries)));
            }
            let kind = entry.file_type()?;
            let line = if kind.is_symlink() {
                let target = std::fs::read_link(entry.path())?;
                let Some(target) = target.to_str().map(str::to_string) else {
                    return Err(unsafe_entry(&rel, "is a link whose target is not UTF-8"));
                };
                if target.is_empty() || target.chars().any(char::is_control) {
                    return Err(unsafe_entry(&rel, "is a link with an empty target or a control character in it"));
                }
                if !stays_inside(&rel, &target) {
                    return Err(unsafe_entry(&rel, "is a link that leads outside the plugin folder"));
                }
                match dunce::canonicalize(entry.path()) {
                    Ok(real) if real.starts_with(&real_root) => {}
                    Ok(_) => return Err(unsafe_entry(&rel, "is a link that leads outside the plugin folder")),
                    Err(_) => return Err(unsafe_entry(&rel, "is a link that cannot be followed")),
                }
                format!("link {rel}\t{target}\n")
            } else if kind.is_dir() {
                stack.push((entry.path(), format!("{rel}/")));
                format!("dir {rel}\n")
            } else if kind.is_file() {
                format!("file {} {rel}\n", file_hash(&entry.path(), &mut total, limits)?)
            } else {
                return Err(unsafe_entry(&rel, "is not a regular file, folder or link"));
            };
            lines.push((rel, line));
        }
    }
    lines.sort_by(|a, b| a.0.as_bytes().cmp(b.0.as_bytes()));
    let mut hasher = Sha256::new();
    hasher.update(FORMAT.as_bytes());
    hasher.update(b"\n");
    for (_, line) in &lines {
        hasher.update(line.as_bytes());
    }
    Ok(hex(&hasher.finalize()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn a_link_target_must_stay_inside_by_its_text() {
        assert!(stays_inside("skills/alias", "real"));
        assert!(stays_inside("skills/alias", "../plugin.json"));
        assert!(stays_inside("a/b/c", "../../x"));
        assert!(!stays_inside("skills/alias", "../../x"));
        assert!(!stays_inside("alias", ".."));
        assert!(!stays_inside("alias", "/etc/passwd"));
        assert!(!stays_inside("alias", "a\\..\\..\\x"));
    }

    #[test]
    fn every_file_counts_toward_the_limits() {
        let d = tempfile::tempdir().unwrap();
        put(d.path(), "a", "12345");
        put(d.path(), "b/c", "67890");
        let tight = Limits { bytes: 9, entries: 100 };
        assert!(matches!(tree_hash(d.path(), &tight), Err(TreeError::TooLarge(cap)) if cap.contains("MB")));
        let few = Limits { bytes: 1000, entries: 2 };
        assert!(matches!(tree_hash(d.path(), &few), Err(TreeError::TooLarge(cap)) if cap.contains("2 files")));
        assert!(tree_hash(d.path(), &Limits { bytes: 10, entries: 3 }).is_ok());
    }

    #[test]
    fn a_name_with_a_newline_is_refused() {
        let d = tempfile::tempdir().unwrap();
        if std::fs::write(d.path().join("bad\nname"), "x").is_err() {
            return; // Windows cannot create it at all.
        }
        let e = tree_hash(d.path(), &Limits::default()).unwrap_err();
        assert!(matches!(e, TreeError::Unsafe { .. }) && e.to_string().contains("bad\\nname"), "{e}");
    }

    #[cfg(unix)]
    #[test]
    fn links_out_of_the_folder_are_refused() {
        let d = tempfile::tempdir().unwrap();
        let outside = d.path().join("outside.txt");
        std::fs::write(&outside, "secret").unwrap();
        for (target, why) in [("../outside.txt", "leads outside"), (outside.to_str().unwrap(), "leads outside"), ("missing", "cannot be followed")] {
            let root = d.path().join("plugin");
            let _ = std::fs::remove_dir_all(&root);
            put(&root, "plugin.json", "{}");
            std::os::unix::fs::symlink(target, root.join("link")).unwrap();
            let e = tree_hash(&root, &Limits::default()).unwrap_err();
            assert!(e.to_string().contains(why), "{target}: {e}");
        }
        // A link to the folder itself makes `link/..` lead out once resolved.
        let root = d.path().join("self");
        put(&root, "plugin.json", "{}");
        std::os::unix::fs::symlink(".", root.join("here")).unwrap();
        std::os::unix::fs::symlink("here/..", root.join("up")).unwrap();
        assert!(tree_hash(&root, &Limits::default()).unwrap_err().to_string().contains("leads outside"));
    }

    #[cfg(unix)]
    #[test]
    #[allow(unsafe_code)]
    fn a_fifo_is_refused() {
        let d = tempfile::tempdir().unwrap();
        let fifo = std::ffi::CString::new(d.path().join("pipe").to_str().unwrap()).unwrap();
        // SAFETY: `fifo` is a NUL-terminated path that outlives the call.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o644) }, 0);
        assert!(tree_hash(d.path(), &Limits::default()).unwrap_err().to_string().contains("not a regular file"));
    }
}
