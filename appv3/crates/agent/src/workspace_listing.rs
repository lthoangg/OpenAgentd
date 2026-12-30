//! A workspace's file listing (Quick Open, the `@` picker): the git
//! listing and the fallback walk, the ignored files, and the cache per
//! watcher generation.

use appv3_tools::ignores::{is_skipped_in_ignored_dir, load_gitignore, BUILD_DIR_NAMES, MAX_IGNORED_DIR_FILES, NOISE_DIR_NAMES};
use appv3_tools::paths::resolve;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use std::time::Instant;

pub const MAX_FILES_LISTED: usize = 5_000;
// A gitignored directory holding more than `MAX_IGNORED_DIR_FILES` is build
// output or a cache (`target/`, `dist/`), not something to browse, so it is
// left out whole rather than crowding out other ignored files. The file
// watcher uses the same cap.
const JUNK_FILE_NAMES: &[&str] = &[".DS_Store", "Thumbs.db", "desktop.ini"];

/// Ignored files never listed: OS clutter, and `.env` / `.env.*` secrets,
/// which stay out of Quick Open and the `@` picker as they did before ignored
/// files were listed (a tracked `.env.example` is visible, not ignored).
fn is_unlisted_ignored_name(name: &str) -> bool {
    JUNK_FILE_NAMES.contains(&name) || name == ".env" || name.starts_with(".env.")
}

pub fn git_stdout(cwd: &Path, args: &[&str]) -> Option<String> {
    #[cfg(test)]
    tests::count_git_spawn(cwd);
    let out = appv3_core::proctree::hide_window_std(&mut std::process::Command::new("git"))
        .arg("-C")
        .arg(cwd)
        .args(crate::workspace_git::READ_ONLY_GIT)
        .args(args)
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).to_string())
}

/// Tracked + untracked paths, then gitignored ones. Ignored directories come
/// back as `dir/` (git does not descend into them); noise directories and OS
/// clutter are dropped here.
///
/// `base` may be a subdirectory of the work tree: git then lists paths
/// relative to it and still applies every `.gitignore` above it, which the
/// root-only fallback walk cannot (a workspace at `repo/app` would otherwise
/// list `app/target/` because only `repo/.gitignore` names it). `None` outside
/// a work tree, or when `base` itself is ignored (git would only report `./`).
fn git_listed_paths(base: &Path) -> Option<(Vec<String>, Vec<String>)> {
    // Two independent git spawns (~10 ms each): run them side by side. `-t`
    // tags untracked paths `? `. The ignored ones need a call of their own:
    // `--ignored` next to `--cached` would mean "tracked yet ignored".
    let (listed, ignored) = std::thread::scope(|s| {
        let listed = s.spawn(|| git_stdout(base, &["ls-files", "-z", "-t", "--cached", "--others", "--exclude-standard"]));
        let ignored = git_stdout(base, &["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]);
        (listed.join().ok().flatten(), ignored)
    });
    let (listed, ignored) = (listed?, ignored?);
    if ignored.split('\0').any(|r| r == "./") {
        return None;
    }
    let mut paths = BTreeSet::new();
    for row in listed.split('\0') {
        // `<tag> <path>`: one row per stage of a conflicted path, deduplicated here.
        let Some((tag, rel)) = row.split_once(' ') else { continue };
        if tag != "?" {
            paths.insert(rel.to_string());
            continue;
        }
        let parts: Vec<&str> = rel.trim_end_matches('/').split('/').collect();
        if !parts[..parts.len().saturating_sub(1)].iter().any(|p| NOISE_DIR_NAMES.contains(p)) {
            paths.insert(rel.to_string());
        }
    }
    let ignored = ignored.split('\0').filter(|r| !r.is_empty() && !is_noise_path(r)).map(String::from).collect();
    Some((paths.into_iter().collect(), ignored))
}

/// A path inside a noise directory (`node_modules`, `.venv`, …), or an
/// ignored file that is never listed (see [`is_unlisted_ignored_name`]).
fn is_noise_path(rel: &str) -> bool {
    let mut parts = rel.trim_end_matches('/').split('/');
    let name = parts.next_back().unwrap_or_default();
    let is_dir = rel.ends_with('/');
    parts.any(|p| NOISE_DIR_NAMES.contains(&p)) || (if is_dir { NOISE_DIR_NAMES.contains(&name) } else { is_unlisted_ignored_name(name) })
}

pub fn file_info(entry: &Path, root: &Path, root_resolved: &Path, meta: std::fs::Metadata, ignored: bool) -> Option<Value> {
    let meta = if meta.file_type().is_symlink() {
        let r = resolve(entry);
        if !r.starts_with(root_resolved) || !r.is_file() {
            return None;
        }
        std::fs::metadata(&r).ok()?
    } else if !meta.is_file() {
        return None;
    } else {
        meta
    };
    let rel = entry.strip_prefix(root).ok()?.to_string_lossy().replace('\\', "/");
    let mtime = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs() as f64 + d.subsec_nanos() as f64 * 1e-9).unwrap_or(0.0);
    let mut info = json!({"path": rel, "name": name_of(entry), "size": meta.len(), "mtime": mtime, "mime": guess_mime(entry)});
    if ignored {
        info["ignored"] = Value::Bool(true);
    }
    Some(info)
}

/// The listing being built: visible files in walk order, then gitignored ones
/// (flagged `ignored`) once every visible file has a place under the cap.
/// Ignored entries (files and `dir/`s) are only collected during the walk and
/// expanded in [`Listing::finish`], in parallel and only if there is room.
#[derive(Default)]
struct Listing {
    files: Vec<Value>,
    ignored: Vec<PathBuf>,
    truncated: bool,
}

impl Listing {
    fn full(&self) -> bool {
        self.files.len() >= MAX_FILES_LISTED
    }

    fn finish(mut self, root: &Path) -> (Vec<Value>, bool) {
        use rayon::prelude::*;
        let room = MAX_FILES_LISTED.saturating_sub(self.files.len());
        if room == 0 {
            self.truncated |= !self.ignored.is_empty();
            return (self.files, self.truncated);
        }
        let rr = resolve(root);
        // An ignored file, or every file of an ignored directory unless it is
        // too big to be anything but build output.
        let found: Vec<Vec<Value>> = self
            .ignored
            .par_iter()
            .map(|entry| match std::fs::symlink_metadata(entry) {
                Ok(meta) if meta.is_dir() => walk_ignored_dir(root, &rr, entry).unwrap_or_default(),
                Ok(meta) => file_info(entry, root, &rr, meta, true).into_iter().collect(),
                Err(_) => vec![],
            })
            .collect();
        let mut seen = HashSet::new();
        for info in found.into_iter().flatten() {
            if !seen.insert(info["path"].as_str().unwrap_or_default().to_string()) {
                continue;
            }
            if self.files.len() >= MAX_FILES_LISTED {
                self.truncated = true;
                break;
            }
            self.files.push(info);
        }
        (self.files, self.truncated)
    }
}

/// Every file under the gitignored directory `dir`, skipping noise and build
/// directories and OS clutter. `None` for build output by its name (`dist/`)
/// or once it holds more than [`MAX_IGNORED_DIR_FILES`]: names are counted
/// with `readdir` alone, so an oversized `target/` is rejected before a
/// single file is stat'ed. Symlinked directories are not followed.
fn walk_ignored_dir(root: &Path, rr: &Path, dir: &Path) -> Option<Vec<Value>> {
    if dir.file_name().is_some_and(|n| BUILD_DIR_NAMES.contains(&n.to_string_lossy().as_ref())) {
        return None;
    }
    let mut paths = vec![];
    let mut stack = vec![dir.to_path_buf()];
    while let Some(current) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&current) else { continue };
        let (mut dirs, mut files) = (vec![], vec![]);
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            match e.file_type() {
                Ok(t) if t.is_dir() => {
                    if !is_skipped_in_ignored_dir(&n) {
                        dirs.push(n);
                    }
                }
                Ok(_) if !is_unlisted_ignored_name(&n) => files.push(n),
                _ => {}
            }
        }
        if paths.len() + files.len() > MAX_IGNORED_DIR_FILES {
            return None;
        }
        files.sort();
        dirs.sort();
        paths.extend(files.iter().map(|f| current.join(f)));
        stack.extend(dirs.into_iter().rev().map(|d| current.join(d)));
    }
    Some(paths.into_iter().filter_map(|p| file_info(&p, root, rr, std::fs::symlink_metadata(&p).ok()?, true)).collect())
}

/// Fills `out`; returns once the visible files reach the cap.
fn collect_files(root: &Path, base: &Path, out: &mut Listing) {
    match git_listed_paths(base) {
        None => walk_files(root, base, out),
        Some((listed, ignored)) => {
            let rr = resolve(root);
            for rel in listed {
                if out.full() {
                    out.truncated = true;
                    return;
                }
                let entry = base.join(rel.trim_end_matches('/'));
                let Ok(meta) = std::fs::symlink_metadata(&entry) else { continue };
                if meta.is_dir() {
                    collect_files(root, &entry, out);
                    if out.truncated {
                        return;
                    }
                    continue;
                }
                if let Some(info) = file_info(&entry, root, &rr, meta, false) {
                    out.files.push(info);
                }
            }
            out.ignored.extend(ignored.iter().map(|rel| base.join(rel.trim_end_matches('/'))));
        }
    }
}

fn walk_files(root: &Path, base: &Path, out: &mut Listing) {
    let rr = resolve(root);
    let gi = load_gitignore(base);
    let rel_of = |p: &Path| p.strip_prefix(base).map(|r| r.to_string_lossy().replace('\\', "/")).unwrap_or_default();
    let mut stack = vec![base.to_path_buf()];
    // os.walk is top-down, depth-first in sorted-dirname order.
    while let Some(current) = stack.pop() {
        let cur_res = if current == root { rr.clone() } else { resolve(&current) };
        if !cur_res.starts_with(&rr) {
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&current) else { continue };
        let (mut dirs, mut files): (Vec<String>, Vec<String>) = (vec![], vec![]);
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().to_string();
            let is_dir = e.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir {
                dirs.push(n);
            } else {
                files.push(n);
            }
        }
        dirs.retain(|d| !NOISE_DIR_NAMES.contains(&d.as_str()));
        let (ignored_dirs, visible_dirs): (Vec<String>, Vec<String>) = dirs.into_iter().partition(|d| gi.matched(&rel_of(&current.join(d)), true));
        let mut dirs = visible_dirs;
        dirs.sort();
        files.sort();
        for f in files {
            if out.full() {
                out.truncated = true;
                return;
            }
            let entry = current.join(&f);
            if gi.matched(&rel_of(&entry), false) {
                if !is_unlisted_ignored_name(&f) {
                    out.ignored.push(entry);
                }
                continue;
            }
            let Ok(meta) = std::fs::symlink_metadata(&entry) else { continue };
            if let Some(info) = file_info(&entry, root, &rr, meta, false) {
                out.files.push(info);
            }
        }
        out.ignored.extend(ignored_dirs.into_iter().map(|d| current.join(d)));
        for d in dirs.into_iter().rev() {
            stack.push(current.join(d));
        }
    }
}

/// Workspaces whose listing is kept: the file watcher's cap.
const MAX_CACHED_LISTINGS: usize = 16;

/// `(size, mtime_ns)` of a file, `None` when it is missing.
type FileSig = Option<(u64, i128)>;

fn file_sig(p: &Path) -> FileSig {
    let m = std::fs::metadata(p).ok()?;
    let mtime = m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_nanos() as i128).unwrap_or(0);
    Some((m.len(), mtime))
}

/// A workspace listing and what it was computed against.
struct CachedListing {
    generation: u64,
    /// The git index and its signature. The watcher skips `.git/index` (git
    /// status rewrites it), but `git rm --cached` / `git add -f` move a file
    /// between visible and ignored without touching the work tree.
    index: Option<(PathBuf, FileSig)>,
    files: Vec<Value>,
    truncated: bool,
    used: Instant,
}

fn listings() -> &'static Mutex<HashMap<PathBuf, CachedListing>> {
    static L: LazyLock<Mutex<HashMap<PathBuf, CachedListing>>> = LazyLock::new(Mutex::default);
    &L
}

/// The index file of the repo holding `root` (also for a subdirectory or a
/// linked worktree, whose index lives outside it); `None` outside git.
fn git_index_path(root: &Path) -> Option<PathBuf> {
    let out = git_stdout(root, &["rev-parse", "--git-path", "index"])?;
    let p = PathBuf::from(out.trim_end_matches(['\n', '\r']));
    Some(if p.is_absolute() { p } else { root.join(p) })
}

/// The file listing of `root`. `generation` is the workspace's watcher
/// generation, which the caller reads from the watcher (`None` when the
/// workspace is not watched). It is polled after every `patch`/`shell`
/// call, so while the workspace's watcher reports no change and the git
/// index is untouched, the last listing is reused: no git process, no stat
/// per file. A change that lands just before a poll can still be missed
/// until the watcher's event arrives; that event also makes the UI fetch
/// the listing again, by when the generation has moved. The caller has put
/// `root` through `manager::validate_workspace`.
pub fn list_files(root: &Path, generation: Option<u64>) -> (Vec<Value>, bool) {
    if !root.is_dir() {
        return (vec![], false);
    }
    let Ok(key) = dunce::canonicalize(root) else { return list_files_now(root) };
    let Some(generation) = generation else {
        listings().lock().unwrap().remove(&key);
        return list_files_now(root);
    };
    let known_index = {
        let mut cache = listings().lock().unwrap();
        let entry = cache.get_mut(&key);
        let known_index = entry.as_ref().and_then(|c| c.index.as_ref()).map(|(p, _)| p.clone());
        if let Some(hit) = entry.filter(|c| c.generation == generation && c.index.as_ref().is_none_or(|(p, sig)| file_sig(p) == *sig)) {
            hit.used = Instant::now();
            return (hit.files.clone(), hit.truncated);
        }
        known_index
    };
    // Read before listing: a change made meanwhile moves them, so the entry
    // stored below is not reused past it.
    let index = known_index.filter(|p| index_path_still_holds(root, p)).or_else(|| git_index_path(root)).map(|p| {
        let sig = file_sig(&p);
        (p, sig)
    });
    let (files, truncated) = list_files_now(root);
    let mut cache = listings().lock().unwrap();
    cache.insert(key, CachedListing { generation, index, files: files.clone(), truncated, used: Instant::now() });
    while cache.len() > MAX_CACHED_LISTINGS {
        let Some(oldest) = cache.iter().min_by_key(|(_, c)| c.used).map(|(k, _)| k.clone()) else { break };
        cache.remove(&oldest);
    }
    (files, truncated)
}

/// Whether the index path found for `root` earlier can be reused without
/// asking git again (a `git rev-parse` per miss, and every `patch` makes the
/// next poll miss). It moves only when its repo goes away or `root` gets a
/// repo of its own (`git init` in a subdirectory workspace). A root that had
/// no repo is always asked again, so a `git init` there is noticed.
fn index_path_still_holds(root: &Path, index: &Path) -> bool {
    let own_git = root.join(".git");
    index.parent().is_some_and(Path::is_dir) && (!own_git.is_dir() || index.starts_with(&own_git))
}

fn list_files_now(root: &Path) -> (Vec<Value>, bool) {
    let mut out = Listing::default();
    collect_files(root, root, &mut out);
    out.finish(root)
}

/// MIME type guess (TypeScript overrides the stdlib's `video/mp2t`).
pub fn guess_mime(p: &Path) -> String {
    let suffix = p.extension().map(|e| format!(".{}", e.to_string_lossy().to_lowercase())).unwrap_or_default();
    if [".ts", ".mts", ".cts", ".tsx"].contains(&suffix.as_str()) {
        return "text/typescript".into();
    }
    appv3_core::mimetypes::guess_type(&p.to_string_lossy()).unwrap_or_else(|| "application/octet-stream".into())
}

pub fn name_of(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

#[cfg(test)]
mod tests;
