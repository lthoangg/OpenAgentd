//! Out-of-tree Git-based workspace snapshots for session undo/redo.
//!
//! One bare repo per session (`{STATE_DIR}/snapshot/<sid>`), refs under
//! `refs/openagentd/snapshots/<tree>`, objects seeded from the workspace repo
//! through alternates. `track`/`restore` run in process on `gix`
//! (`snapshot_gix`); diffs, repack and prune maintenance use the git CLI and
//! are skipped when git is missing.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};

use appv3_core::settings::settings;
use appv3_db::SnapshotMark;
use tokio::io::AsyncWriteExt;

pub mod retention;

#[derive(Debug, Clone, Default, PartialEq)]
pub struct RestoreResult {
    pub ok: bool,
    /// Why it failed: the snapshot is no longer kept (the sweep's age or size
    /// limit dropped it).
    pub gone: bool,
    pub added: Vec<String>,
    pub modified: Vec<String>,
    pub removed: Vec<String>,
    /// Folders left as they are because they hold a git repository or files no snapshot has.
    pub kept_folders: Vec<String>,
}

impl RestoreResult {
    fn fail() -> Self {
        Self::default()
    }
    fn gone() -> Self {
        Self { gone: true, ..Self::default() }
    }
}

const MAX_FILE_SIZE: u64 = 2 * 1024 * 1024;
/// Most new (untracked, not ignored) files one snapshot stages. The turn
/// waits for its snapshot before it starts, so a workspace past this (a
/// folder of run outputs with no `.gitignore`) goes without one rather than
/// hold the turn while every file is hashed.
pub(crate) const MAX_NEW_FILES: usize = 20_000;
const CORE_FLAGS: &[&str] =
    &["--no-optional-locks", "-c", "core.longpaths=true", "-c", "core.symlinks=true", "-c", "core.autocrlf=false", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
const MAINTENANCE_INTERVAL: u64 = 16;
pub(crate) const SNAPSHOT_REF_PREFIX: &str = "refs/openagentd/snapshots";
const SIZE_CAP_ROUNDS: usize = 12;

type Lock = Arc<tokio::sync::Mutex<()>>;
static LOCKS: LazyLock<Mutex<HashMap<String, Lock>>> = LazyLock::new(Default::default);
static LAST_HASHES: LazyLock<Mutex<HashMap<(String, PathBuf), String>>> = LazyLock::new(Default::default);
static TRACK_COUNTS: LazyLock<Mutex<HashMap<String, u64>>> = LazyLock::new(Default::default);
static SEED_ATTEMPTED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
/// The repack a session's 16th, 32nd, … snapshot started, while it runs.
static REPACKS: LazyLock<Mutex<HashMap<String, tokio::task::JoinHandle<()>>>> = LazyLock::new(Default::default);

/// `OPENAGENTD_SNAPSHOT_SEED_OBJECTS` (default on).
pub fn seed_objects_enabled() -> bool {
    match appv3_core::settings::env_var("OPENAGENTD_SNAPSHOT_SEED_OBJECTS") {
        None => true,
        Some(v) => matches!(v.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on"),
    }
}

fn lock(session_id: &str) -> Lock {
    LOCKS.lock().unwrap().entry(session_id.to_string()).or_default().clone()
}

fn resolve(p: &Path) -> PathBuf {
    dunce::canonicalize(p).unwrap_or_else(|_| if p.is_absolute() { p.to_path_buf() } else { std::env::current_dir().map(|c| c.join(p)).unwrap_or_else(|_| p.to_path_buf()) })
}

/// On-disk `GIT_DIR` for the session's snapshot repo.
pub fn snapshot_dir(session_id: &str) -> PathBuf {
    resolve(&settings().state_dir).join("snapshot").join(session_id)
}

/// `shutil.which("git") is not None`.
pub fn is_available() -> bool {
    appv3_core::which::which("git").is_some()
}

struct Out {
    code: i32,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

impl Out {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }
    fn err(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }
}

/// Never fails: spawn errors surface as exit code 1.
async fn git(args: &[&str], cwd: Option<&Path>, env: &[(&str, &str)], stdin: Option<Vec<u8>>) -> Out {
    let mut cmd = tokio::process::Command::new("git");
    appv3_core::proctree::hide_window(&mut cmd).args(args).envs(env.iter().copied());
    if let Some(c) = cwd {
        cmd.current_dir(c);
    }
    cmd.stdin(if stdin.is_some() { std::process::Stdio::piped() } else { std::process::Stdio::null() })
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!("snapshot_git_spawn_failed args={:?} error={}", args, e);
            return Out { code: 1, stdout: vec![], stderr: e.to_string().into_bytes() };
        }
    };
    if let (Some(data), Some(mut w)) = (stdin, child.stdin.take()) {
        tokio::spawn(async move {
            let _ = w.write_all(&data).await;
            let _ = w.shutdown().await;
        });
    }
    match child.wait_with_output().await {
        Ok(o) => Out { code: o.status.code().unwrap_or(1), stdout: o.stdout, stderr: o.stderr },
        Err(e) => Out { code: 1, stdout: vec![], stderr: e.to_string().into_bytes() },
    }
}

fn p(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn gd_args<'a>(gd: &'a str, rest: &[&'a str]) -> Vec<&'a str> {
    let mut v = vec!["--git-dir", gd];
    v.extend_from_slice(rest);
    v
}

fn snapshot_ref(tree: &str) -> String {
    format!("{SNAPSHOT_REF_PREFIX}/{tree}")
}

async fn repack(gitdir: &Path) {
    prune_dead_alternates(gitdir);
    let gd = p(gitdir);
    let mut a: Vec<&str> = CORE_FLAGS.to_vec();
    a.extend(["--git-dir", &gd, "repack", "-a", "-d", "-q", "-l"]);
    let mut o = git(&a, None, &[], None).await;
    if o.code != 0 && missing_objects(&o.err()) && drop_unreadable_refs(gitdir).await > 0 {
        o = git(&a, None, &[], None).await;
    }
    // The staging index (seeded from the workspace repo's) can name the same
    // lost blobs; it is only a cache, so the next snapshot rebuilds it.
    if o.code != 0 && missing_objects(&o.err()) && std::fs::remove_file(gitdir.join("index")).is_ok() {
        tracing::warn!("snapshot_index_dropped gitdir={} reason=missing_objects", gd);
        o = git(&a, None, &[], None).await;
    }
    if o.code != 0 {
        tracing::warn!("snapshot_repack_failed gitdir={} stderr={}", gd, o.err());
    }
}

/// git's stderr when an object a ref reaches is gone.
fn missing_objects(stderr: &str) -> bool {
    ["bad tree object", "unable to read", "missing blob", "missing tree", "bad object"].iter().any(|m| stderr.contains(m))
}

/// Delete the snapshot refs that reach an object no longer in the repo or
/// its alternates (a deleted workspace repo they borrowed from). Such a
/// snapshot cannot be restored, and keeping its ref makes every repack
/// fail. Readable snapshots are untouched. Returns how many were dropped.
async fn drop_unreadable_refs(gitdir: &Path) -> usize {
    let gd = p(gitdir);
    let mut dropped = 0usize;
    for r in list_snapshot_refs(gitdir).await.into_values() {
        let o = git(&gd_args(&gd, &["rev-list", "--objects", "--missing=print", &r]), None, &[], None).await;
        let broken = o.text().lines().any(|l| l.starts_with('?')) || (o.code != 0 && missing_objects(&o.err()));
        if broken && git(&gd_args(&gd, &["update-ref", "-d", &r]), None, &[], None).await.code == 0 {
            dropped += 1;
        }
    }
    if dropped > 0 {
        tracing::warn!("snapshot_broken_refs_dropped gitdir={} dropped={}", gd, dropped);
    }
    dropped
}

/// Drop `objects/info/alternates` entries whose directory is gone (the
/// workspace repo was deleted or moved). git refuses to repack with an
/// unreadable alternate ("unable to normalize alternate object path"), so
/// one deleted repo would otherwise fail every maintenance run. Objects that
/// lived only there are already unreadable; dropping the line loses nothing.
fn prune_dead_alternates(gitdir: &Path) {
    let objects = gitdir.join("objects");
    let file = objects.join("info").join("alternates");
    let Ok(raw) = std::fs::read_to_string(&file) else {
        return;
    };
    let mut dropped = 0usize;
    let kept: Vec<&str> = raw
        .lines()
        .filter(|line| {
            let e = line.trim();
            if e.is_empty() || e.starts_with('#') {
                return true;
            }
            let c = PathBuf::from(e);
            let alive = if c.is_absolute() { c.is_dir() } else { objects.join(c).is_dir() };
            if !alive {
                dropped += 1;
            }
            alive
        })
        .collect();
    if dropped == 0 {
        return;
    }
    let res =
        if kept.iter().all(|l| l.trim().is_empty() || l.trim().starts_with('#')) { std::fs::remove_file(&file) } else { std::fs::write(&file, format!("{}\n", kept.join("\n"))) };
    match res {
        Ok(()) => tracing::info!("snapshot_alternates_pruned gitdir={} dropped={} kept={}", p(gitdir), dropped, kept.len()),
        Err(e) => tracing::warn!("snapshot_alternates_prune_failed gitdir={} error={}", p(gitdir), e),
    }
}

async fn prune_loose(gitdir: &Path) {
    let gd = p(gitdir);
    let o = git(&gd_args(&gd, &["prune", "--expire=now"]), None, &[], None).await;
    if o.code != 0 {
        tracing::warn!("snapshot_prune_failed gitdir={} stderr={}", gd, o.err());
    }
}

fn clean_temp_packs(gitdir: &Path) {
    if let Ok(rd) = std::fs::read_dir(gitdir.join("objects").join("pack")) {
        for e in rd.flatten() {
            if e.file_name().to_string_lossy().starts_with("tmp_pack_") {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
}

/// The periodic repack after every [`MAINTENANCE_INTERVAL`] snapshots.
/// Geometric: it rolls the new loose objects and small packs into one pack
/// and leaves the big pack alone, so its cost follows what the last turns
/// wrote, not the repo's size (a full `-a` repack of a 775 MB repo took
/// ~2.9 s). Reclaiming dropped snapshots stays with [`prune`]'s full repack.
async fn maintain_repo(gitdir: &Path) {
    prune_dead_alternates(gitdir);
    let gd = p(gitdir);
    let mut a: Vec<&str> = CORE_FLAGS.to_vec();
    a.extend(["--git-dir", &gd, "repack", "-d", "-q", "-l", "--geometric=2"]);
    let o = git(&a, None, &[], None).await;
    if o.code != 0 {
        // An older git without `--geometric`, or objects gone missing: the
        // full repack knows how to recover from the latter.
        tracing::debug!("snapshot_geometric_repack_failed gitdir={} stderr={}", gd, o.err());
        repack(gitdir).await;
    }
    clean_temp_packs(gitdir);
}

/// Run [`maintain_repo`] after the snapshot that asked for it, so the turn
/// start or end waiting on that snapshot does not wait for the repack. It
/// takes the session's lock like every other writer of the repo, and
/// [`remove`] cancels it.
fn schedule_maintenance(session_id: &str, gitdir: PathBuf) {
    let mut repacks = REPACKS.lock().unwrap();
    if repacks.get(session_id).is_some_and(|h| !h.is_finished()) {
        return;
    }
    let sid = session_id.to_string();
    let l = lock(session_id);
    repacks.insert(
        sid.clone(),
        tokio::spawn(async move {
            let _g = l.lock().await;
            if gitdir.join("HEAD").exists() {
                let started = std::time::Instant::now();
                maintain_repo(&gitdir).await;
                tracing::debug!("snapshot_maintained session_id={} elapsed_ms={}", sid, started.elapsed().as_millis());
            }
        }),
    );
}

/// Wait for the session's pending repack, if any.
pub async fn maintenance_settled(session_id: &str) {
    let h = REPACKS.lock().unwrap().remove(session_id);
    if let Some(h) = h {
        let _ = h.await;
    }
}

async fn ensure_ref(gitdir: &Path, tree: &str) {
    if tree.is_empty() {
        return;
    }
    let gd = p(gitdir);
    let r = snapshot_ref(tree);
    if git(&gd_args(&gd, &["rev-parse", "--verify", "--quiet", &r]), None, &[], None).await.code == 0 {
        return;
    }
    let o = git(&gd_args(&gd, &["commit-tree", tree, "-m", "snapshot"]), None, &[], None).await;
    if o.code != 0 {
        tracing::warn!("snapshot_ref_commit_failed gitdir={} tree={} stderr={}", gd, tree, o.err());
        return;
    }
    let commit = o.text().trim().to_string();
    if commit.is_empty() {
        return;
    }
    let o = git(&gd_args(&gd, &["update-ref", &r, &commit]), None, &[], None).await;
    if o.code != 0 {
        tracing::warn!("snapshot_ref_update_failed gitdir={} tree={} stderr={}", gd, tree, o.err());
    }
}

async fn list_snapshot_refs(gitdir: &Path) -> HashMap<String, String> {
    let gd = p(gitdir);
    let o = git(&gd_args(&gd, &["for-each-ref", "--format=%(refname)", SNAPSHOT_REF_PREFIX]), None, &[], None).await;
    let mut refs = HashMap::new();
    if o.code != 0 {
        return refs;
    }
    for line in o.text().lines() {
        let name = line.trim();
        let tree = name.rsplit('/').next().unwrap_or("");
        if !tree.is_empty() {
            refs.insert(tree.to_string(), name.to_string());
        }
    }
    refs
}

async fn present_trees(gitdir: &Path, trees: &[String]) -> HashSet<String> {
    if trees.is_empty() {
        return HashSet::new();
    }
    let gd = p(gitdir);
    let stdin = format!("{}\n", trees.join("\n")).into_bytes();
    let o = git(&gd_args(&gd, &["cat-file", "--batch-check=%(objectname)"]), None, &[], Some(stdin)).await;
    if o.code != 0 {
        return trees.iter().cloned().collect();
    }
    o.text().lines().map(str::trim).filter(|v| !v.is_empty() && !v.ends_with("missing")).map(String::from).collect()
}

async fn local_size(gitdir: &Path) -> u64 {
    let gd = p(gitdir);
    let o = git(&gd_args(&gd, &["count-objects", "-v"]), None, &[], None).await;
    if o.code != 0 {
        return 0;
    }
    let mut kib = 0u64;
    for line in o.text().lines() {
        let (k, v) = line.split_once(':').unwrap_or((line, ""));
        if matches!(k.trim(), "size" | "size-pack") {
            kib += v.trim().parse::<u64>().unwrap_or(0);
        }
    }
    kib * 1024
}

/// Local object-store bytes for this session's snapshot repo.
pub async fn local_size_bytes(session_id: &str) -> u64 {
    let gd = snapshot_dir(session_id);
    if !gd.join("HEAD").exists() {
        return 0;
    }
    local_size(&gd).await
}

/// Bytes only the `history` trees reach: what dropping all of them could
/// free. Objects the `floor` trees (the newest snapshot, the redo anchor) or
/// the staging index also reach stay either way, so they do not count.
/// `None` when git cannot tell (`--disk-usage` needs git 2.38).
async fn history_bytes(gitdir: &Path, history: &[String], floor: &[String]) -> Option<u64> {
    if history.is_empty() {
        return Some(0);
    }
    let gd = p(gitdir);
    let mut args: Vec<&str> = vec!["rev-list", "--objects", "--disk-usage"];
    args.extend(history.iter().map(String::as_str));
    args.push("--not");
    args.push("--indexed-objects");
    args.extend(floor.iter().map(String::as_str));
    let o = git(&gd_args(&gd, &args), None, &[], None).await;
    if o.code != 0 {
        tracing::debug!("snapshot_history_size_failed gitdir={} stderr={}", gd, o.err());
        return None;
    }
    o.text().trim().parse().ok()
}

/// Report a session whose workspace alone outweighs the cap once per process,
/// not on every sweep.
fn warn_floor_once(gitdir: &str, size: u64, max_bytes: u64) {
    static WARNED: LazyLock<Mutex<HashSet<String>>> = LazyLock::new(Default::default);
    if WARNED.lock().unwrap().insert(gitdir.to_string()) {
        tracing::warn!("snapshot_size_cap_exceeded gitdir={} size={} cap={} reason=current_workspace_state", gitdir, size, max_bytes);
    }
}

/// Keep the session's undo history (what only older snapshots reach) within
/// `max_bytes`, dropping the oldest snapshots first. The newest snapshot and
/// `protected` ones are the floor: the workspace's current state, which the
/// cap does not bound, so a large workspace keeps its undo points.
async fn enforce_size_cap(gitdir: &Path, ordered: &[String], max_bytes: u64, protected: &HashSet<String>) {
    let gd = p(gitdir);
    let newest = ordered.last();
    let floor: Vec<String> = ordered.iter().filter(|t| protected.contains(*t) || Some(*t) == newest).cloned().collect();
    let mut remaining: Vec<String> = ordered.to_vec();
    for _ in 0..SIZE_CAP_ROUNDS {
        let size = local_size(gitdir).await;
        if size <= max_bytes {
            return;
        }
        let droppable: Vec<String> = remaining.iter().filter(|t| !floor.contains(*t)).cloned().collect();
        let history = match history_bytes(gitdir, &droppable, &floor).await {
            Some(h) => h,
            // Without a measure, bound the whole repo as before.
            None => size,
        };
        if droppable.is_empty() || history <= max_bytes {
            warn_floor_once(&gd, size, max_bytes);
            return;
        }
        let per = (history / (droppable.len() as u64)).max(1);
        let n = (droppable.len() as u64).min(((history - max_bytes) / per + 1).max(1)) as usize;
        for tree in &droppable[..n] {
            let r = snapshot_ref(tree);
            git(&gd_args(&gd, &["update-ref", "-d", &r]), None, &[], None).await;
            remaining.retain(|t| t != tree);
        }
        repack(gitdir).await;
        prune_loose(gitdir).await;
    }
}

/// Reclaim snapshot objects the session no longer references.
pub async fn prune(session_id: &str, keep: &[String], max_bytes: Option<u64>, protected: &[String]) {
    if !is_available() {
        return;
    }
    let gitdir = snapshot_dir(session_id);
    if !gitdir.join("HEAD").exists() {
        return;
    }
    let mut seen = HashSet::new();
    let candidates: Vec<String> = keep.iter().filter(|t| !t.is_empty() && seen.insert((*t).clone())).cloned().collect();
    let present = present_trees(&gitdir, &candidates).await;
    let ordered: Vec<String> = candidates.into_iter().filter(|t| present.contains(t)).collect();
    let protected: HashSet<String> = protected.iter().filter(|t| !t.is_empty()).cloned().collect();
    let l = lock(session_id);
    let _g = l.lock().await;
    // The last snapshot may go below; an unchanged workspace would then be
    // given its hash again instead of being written.
    LAST_HASHES.lock().unwrap().retain(|k, _| k.0 != session_id);
    let existing = list_snapshot_refs(&gitdir).await;
    let wanted: HashSet<&String> = ordered.iter().collect();
    for tree in &ordered {
        if !existing.contains_key(tree) {
            ensure_ref(&gitdir, tree).await;
        }
    }
    let gd = p(&gitdir);
    for (tree, r) in &existing {
        if !wanted.contains(tree) {
            git(&gd_args(&gd, &["update-ref", "-d", r]), None, &[], None).await;
        }
    }
    repack(&gitdir).await;
    prune_loose(&gitdir).await;
    if let Some(cap) = max_bytes {
        enforce_size_cap(&gitdir, &ordered, cap, &protected).await;
    }
    let refs = list_snapshot_refs(&gitdir).await;
    crate::snapshot_gix::prune_skipped(&gitdir, |tree| refs.contains_key(tree));
    clean_temp_packs(&gitdir);
}

fn read_alternates(objects_dir: &Path) -> Vec<PathBuf> {
    let Ok(raw) = std::fs::read(objects_dir.join("info").join("alternates")) else {
        return vec![];
    };
    String::from_utf8_lossy(&raw)
        .lines()
        .map(str::trim)
        .filter(|e| !e.is_empty() && !e.starts_with('#'))
        .map(|e| {
            let c = PathBuf::from(e);
            if c.is_absolute() {
                c
            } else {
                resolve(&objects_dir.join(c))
            }
        })
        .collect()
}

fn alternate_object_dirs(source: &Path) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for c in std::iter::once(source.to_path_buf()).chain(read_alternates(source)) {
        if !c.is_dir() {
            continue;
        }
        let t = p(&c);
        if !out.contains(&t) {
            out.push(t);
        }
    }
    out
}

async fn seed_objects(gitdir: &Path, worktree: &Path, copy_index: bool) -> bool {
    if !seed_objects_enabled() {
        return false;
    }
    let wt = worktree.to_path_buf();
    let Ok(Some(common)) = tokio::task::spawn_blocking(move || crate::snapshot_gix::common_git_dir(&wt)).await else {
        return false;
    };
    let common = p(&common);
    let alts = alternate_object_dirs(&Path::new(&common).join("objects"));
    if alts.is_empty() {
        return false;
    }
    let info = gitdir.join("objects").join("info");
    if std::fs::create_dir_all(&info).is_err() || std::fs::write(info.join("alternates"), format!("{}\n", alts.join("\n"))).is_err() {
        return false;
    }
    if copy_index {
        let src = Path::new(&common).join("index");
        if src.is_file() {
            if let Err(e) = std::fs::copy(&src, gitdir.join("index")) {
                tracing::debug!("snapshot_seed_index_failed gitdir={} error={}", p(gitdir), e);
            }
        }
    }
    tracing::info!("snapshot_seeded_objects gitdir={} alternates={}", p(gitdir), alts.len());
    true
}

async fn ensure_seed(gitdir: &Path, worktree: &Path, copy_index: bool) {
    if !SEED_ATTEMPTED.lock().unwrap().insert(p(gitdir)) {
        return;
    }
    seed_objects(gitdir, worktree, copy_index).await;
}

async fn init_repo(gitdir: &Path, worktree: &Path) -> bool {
    let _ = std::fs::create_dir_all(gitdir);
    if gitdir.join("HEAD").exists() {
        ensure_seed(gitdir, worktree, false).await;
        return true;
    }
    let gd = p(gitdir);
    let (g2, w2) = (gitdir.to_path_buf(), worktree.to_path_buf());
    match tokio::task::spawn_blocking(move || crate::snapshot_gix::init(&g2, &w2)).await {
        Ok(Ok(())) => {
            ensure_seed(gitdir, worktree, true).await;
            tracing::info!("snapshot_initialised session_gitdir={}", gd);
            true
        }
        Ok(Err(e)) => {
            tracing::warn!("snapshot_init_failed gitdir={} error={}", gd, e);
            false
        }
        Err(e) => {
            tracing::warn!("snapshot_init_failed gitdir={} error={}", gd, e);
            false
        }
    }
}

/// Snapshot the workspace and return its tree hash; `None` when
/// [`track_mark`] has none.
pub async fn track(session_id: &str, workspace: &Path) -> Option<String> {
    track_mark(session_id, workspace).await?.taken()
}

/// Snapshot the workspace: its tree hash, or why there is none (a failure, or
/// more than [`MAX_NEW_FILES`] new files). `None` for a chat workspace or a
/// missing folder, which have no snapshots.
pub async fn track_mark(session_id: &str, workspace: &Path) -> Option<SnapshotMark> {
    if !workspace.is_dir() {
        return None;
    }
    if settings().is_chat_workspace(Some(workspace)) {
        return None;
    }
    let started = std::time::Instant::now();
    let gitdir = snapshot_dir(session_id);
    let key = (session_id.to_string(), resolve(workspace));
    let l = lock(session_id);
    let _g = l.lock().await;
    if !init_repo(&gitdir, workspace).await {
        return Some(SnapshotMark::Skipped(SnapshotMark::FAILED));
    }
    let hash = match track_gix(session_id, &gitdir, workspace, &key).await {
        SnapshotMark::Taken(hash) => hash,
        skipped => return Some(skipped),
    };
    LAST_HASHES.lock().unwrap().insert(key, hash.clone());
    let n = {
        let mut c = TRACK_COUNTS.lock().unwrap();
        let e = c.entry(session_id.to_string()).or_insert(0);
        *e += 1;
        *e
    };
    if n % MAINTENANCE_INTERVAL == 0 && is_available() {
        schedule_maintenance(session_id, gitdir);
    }
    tracing::debug!("snapshot_tracked session_id={} hash={} elapsed_ms={}", session_id, hash, started.elapsed().as_millis());
    Some(SnapshotMark::Taken(hash))
}

async fn track_gix(session_id: &str, gitdir: &Path, workspace: &Path, key: &(String, PathBuf)) -> SnapshotMark {
    let last = LAST_HASHES.lock().unwrap().get(key).cloned();
    let (g2, w2) = (gitdir.to_path_buf(), workspace.to_path_buf());
    match tokio::task::spawn_blocking(move || crate::snapshot_gix::track(&g2, &w2, last.as_deref(), MAX_FILE_SIZE, MAX_NEW_FILES)).await {
        Ok(Ok(h)) => SnapshotMark::Taken(h),
        Ok(Err(e)) if e.is::<crate::snapshot_gix::TooManyNewFiles>() => {
            tracing::warn!("snapshot_skipped session_id={} reason=too_many_new_files limit={} workspace={}", session_id, MAX_NEW_FILES, workspace.display());
            SnapshotMark::Skipped(SnapshotMark::TOO_MANY_NEW_FILES)
        }
        Ok(Err(e)) => {
            tracing::warn!("snapshot_track_failed session_id={} error={}", session_id, e);
            SnapshotMark::Skipped(SnapshotMark::FAILED)
        }
        Err(e) => {
            tracing::warn!("snapshot_track_failed session_id={} error={}", session_id, e);
            SnapshotMark::Skipped(SnapshotMark::FAILED)
        }
    }
}

/// `diff-tree -r --no-renames` between two of the session's snapshot trees,
/// as `(--name-status -z, --numstat -z)` output. `None` without git, without
/// the snapshot repo, or when git fails (a tree pruned away).
pub(crate) async fn diff_trees(session_id: &str, from: &str, to: &str) -> Option<(String, String)> {
    if !is_available() || from.is_empty() || to.is_empty() {
        return None;
    }
    let gitdir = snapshot_dir(session_id);
    if !gitdir.join("HEAD").exists() {
        return None;
    }
    diff_trees_in(&gitdir, from, to).await.inspect_err(|e| tracing::warn!("snapshot_diff_failed session_id={} from={} to={} stderr={}", session_id, from, to, e)).ok()
}

async fn diff_trees_in(gitdir: &Path, from: &str, to: &str) -> Result<(String, String), String> {
    let gd = p(gitdir);
    let args = |flag: &'static str| -> Vec<&str> {
        let mut v: Vec<&str> = CORE_FLAGS.to_vec();
        v.extend(["--git-dir", gd.as_str(), "diff-tree", "-r", "-z", "--no-renames", flag, from, to]);
        v
    };
    let (names, counts) = (args("--name-status"), args("--numstat"));
    let (n, c) = tokio::join!(git(&names, None, &[], None), git(&counts, None, &[], None));
    if n.code != 0 || c.code != 0 {
        return Err(format!("{}{}", n.err(), c.err()));
    }
    Ok((n.text(), c.text()))
}

/// Restore the workspace to the given snapshot tree.
pub async fn restore(session_id: &str, workspace: &Path, snapshot: &str, skip_stage: bool) -> RestoreResult {
    if snapshot.is_empty() {
        return RestoreResult::fail();
    }
    let gitdir = snapshot_dir(session_id);
    if !gitdir.join("HEAD").exists() {
        tracing::warn!("snapshot_restore_no_repo session_id={} hash={}", session_id, snapshot);
        return RestoreResult::gone();
    }
    let _ = std::fs::create_dir_all(workspace);
    let l = lock(session_id);
    let _g = l.lock().await;
    let (g2, w2, s2) = (gitdir.clone(), workspace.to_path_buf(), snapshot.to_string());
    match tokio::task::spawn_blocking(move || crate::snapshot_gix::restore(&g2, &w2, &s2, skip_stage, MAX_FILE_SIZE, MAX_NEW_FILES)).await {
        Ok(Ok(r)) => {
            delete_extras(workspace, &r.removed);
            tracing::debug!("snapshot_restored session_id={} hash={} checkout={} extras={}", session_id, snapshot, r.added.len() + r.modified.len(), r.removed.len());
            RestoreResult { ok: true, gone: false, added: r.added, modified: r.modified, removed: r.removed, kept_folders: r.kept_folders }
        }
        Ok(Err(e)) if e.is::<crate::snapshot_gix::TooManyNewFiles>() => {
            tracing::warn!("snapshot_restore_skipped session_id={} reason=too_many_new_files limit={}", session_id, MAX_NEW_FILES);
            RestoreResult::fail()
        }
        Ok(Err(e)) if e.is::<crate::snapshot_gix::SnapshotGone>() => {
            tracing::warn!("snapshot_restore_gone session_id={} hash={}", session_id, snapshot);
            RestoreResult::gone()
        }
        Ok(Err(e)) => {
            tracing::warn!("snapshot_restore_failed session_id={} hash={} error={}", session_id, snapshot, e);
            RestoreResult::fail()
        }
        Err(e) => {
            tracing::warn!("snapshot_restore_failed session_id={} hash={} error={}", session_id, snapshot, e);
            RestoreResult::fail()
        }
    }
}

fn delete_extras(workspace: &Path, extras: &[String]) {
    let root = resolve(workspace);
    let mut parents: HashSet<PathBuf> = HashSet::new();
    let uniq: HashSet<&String> = extras.iter().collect();
    for rel in uniq {
        let rp = Path::new(rel);
        if rp.is_absolute() || rp.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
            continue;
        }
        let target = root.join(rp);
        let Some(parent) = target.parent() else {
            continue;
        };
        if !resolve(parent).starts_with(&root) {
            continue;
        }
        if let Err(e) = std::fs::remove_file(&target) {
            tracing::debug!("snapshot_extra_unlink_failed path={} error={}", p(&target), e);
        }
        let mut d = parent.to_path_buf();
        while d != root && d.starts_with(&root) {
            parents.insert(d.clone());
            if !d.pop() {
                break;
            }
        }
    }
    let mut dirs: Vec<PathBuf> = parents.into_iter().collect();
    dirs.sort_by_key(|d| std::cmp::Reverse(d.components().count()));
    for d in dirs {
        let _ = std::fs::remove_dir(&d);
    }
}

/// Delete the session's snapshot repo (best effort).
pub async fn remove(session_id: &str) {
    let gitdir = snapshot_dir(session_id);
    let pending = REPACKS.lock().unwrap().remove(session_id);
    if let Some(h) = pending {
        h.abort();
        let _ = h.await;
    }
    {
        let l = lock(session_id);
        let _g = l.lock().await;
        if gitdir.exists() {
            let g2 = gitdir.clone();
            let _ = tokio::task::spawn_blocking(move || std::fs::remove_dir_all(g2)).await;
        }
        LAST_HASHES.lock().unwrap().retain(|k, _| k.0 != session_id);
        TRACK_COUNTS.lock().unwrap().remove(session_id);
        SEED_ATTEMPTED.lock().unwrap().remove(&p(&gitdir));
    }
    crate::util::forget_unused_lock(&mut LOCKS.lock().unwrap(), &session_id.to_string());
}

/// Snapshot the session workspace (only when queued rows
/// exist) and promote every queued row, stamping the snapshot on each.
pub async fn release_queued(pool: &appv3_db::DbPool, session_id: &str) -> anyhow::Result<Vec<appv3_db::SessionMessage>> {
    release_queued_with(pool, session_id, true).await
}

/// [`release_queued`] for a turn about to run on what it moves:
/// [`appv3_db::Released::starts_turn`] says whether one should.
pub async fn release_queued_for_turn(pool: &appv3_db::DbPool, session_id: &str) -> anyhow::Result<appv3_db::Released> {
    let snap = snapshot_for_queue(pool, session_id, true).await?;
    // Given up on a locked database, the rows would wait for the user's next message.
    appv3_db::retry_while_locked(|| appv3_db::release_queued_for_turn(pool, session_id, snap.as_ref())).await
}

/// What a running turn reads before its next step: [`release_queued`]
/// without the rows held until the turn ends.
pub async fn release_queued_steers(pool: &appv3_db::DbPool, session_id: &str) -> anyhow::Result<Vec<appv3_db::SessionMessage>> {
    release_queued_with(pool, session_id, false).await
}

async fn release_queued_with(pool: &appv3_db::DbPool, session_id: &str, include_held: bool) -> anyhow::Result<Vec<appv3_db::SessionMessage>> {
    let snap = snapshot_for_queue(pool, session_id, include_held).await?;
    appv3_db::release_queued_user_messages_with(pool, session_id, snap.as_ref(), include_held).await
}

/// The snapshot mark the rows a release moves are stamped with, taken
/// only when there is something to move.
async fn snapshot_for_queue(pool: &appv3_db::DbPool, session_id: &str, include_held: bool) -> anyhow::Result<Option<SnapshotMark>> {
    let mut snap = None;
    let any = if include_held { appv3_db::has_queued_user_messages(pool, session_id).await? } else { appv3_db::has_queued_steers(pool, session_id).await? };
    if any {
        if let Some(row) = appv3_db::get_session(pool, session_id).await? {
            let ws = crate::session::session_workspace_dir(session_id, Some(&row.workspace));
            snap = track_mark(session_id, &ws).await;
        }
    }
    Ok(snap)
}

#[cfg(test)]
mod tests;
