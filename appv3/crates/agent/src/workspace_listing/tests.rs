use super::*;
use serde_json::json;

fn git_ok(dir: &Path, args: &[&str]) {
    let o = std::process::Command::new("git").arg("-C").arg(dir).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
    assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
}

/// A repo whose index is stale for `a.txt`: same content, newer mtime.
fn repo_on_main() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    git_ok(d.path(), &["init", "-q", "-b", "main"]);
    // Git for Windows defaults to core.autocrlf=true, which would check files out as CRLF.
    git_ok(d.path(), &["config", "core.autocrlf", "false"]);
    std::fs::write(d.path().join("a.txt"), "a\n").unwrap();
    git_ok(d.path(), &["add", "a.txt"]);
    git_ok(d.path(), &["commit", "-qm", "init"]);
    d
}

fn commit(dir: &Path, file: &str) {
    std::fs::write(dir.join(file), file).unwrap();
    git_ok(dir, &["add", file]);
    git_ok(dir, &["commit", "-qm", file]);
}

fn listed(root: &Path) -> Vec<String> {
    list_files(root, None).0.iter().map(|f| f["path"].as_str().unwrap().to_string()).collect()
}

fn listed_gen(root: &Path, generation: u64) -> Vec<String> {
    list_files(root, Some(generation)).0.iter().map(|f| f["path"].as_str().unwrap().to_string()).collect()
}

/// Paths flagged `ignored` in a listing.
fn ignored_of(root: &Path) -> Vec<String> {
    list_files(root, None).0.iter().filter(|f| f["ignored"] == true).map(|f| f["path"].as_str().unwrap().to_string()).collect()
}

/// Paths flagged `ignored` in a listing.
fn ignored_gen(root: &Path, generation: u64) -> Vec<String> {
    list_files(root, Some(generation)).0.iter().filter(|f| f["ignored"] == true).map(|f| f["path"].as_str().unwrap().to_string()).collect()
}

/// Ignored media, a nested noise dir, OS clutter, an oversized build dir and
/// small `dist/` build output (left out by name, at the root and nested).
fn ignored_tree(root: &Path) {
    std::fs::write(root.join(".gitignore"), "out/\nbuild/\n*.log\n.DS_Store\nnode_modules/\n.env\ndist/\n").unwrap();
    for f in [
        "out/clip.mp4",
        "out/nested/frame.png",
        "out/node_modules/p.js",
        "out/.DS_Store",
        "out/dist/bundle.js",
        "web/node_modules/q.js",
        "web/dist/index.js",
        "dist/app.js",
        "debug.log",
        ".DS_Store",
        "keep.txt",
        ".env",
        "out/.env.local",
    ] {
        let p = root.join(f);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, "x").unwrap();
    }
    std::fs::create_dir_all(root.join("build")).unwrap();
    for i in 0..=MAX_IGNORED_DIR_FILES {
        std::fs::write(root.join(format!("build/{i}.o")), "o").unwrap();
    }
}

#[test]
fn list_files_merges_tracked_and_untracked_in_git_order() {
    let d = repo_on_main();
    std::fs::create_dir_all(d.path().join("src/deep")).unwrap();
    std::fs::create_dir_all(d.path().join("node_modules/x")).unwrap();
    std::fs::write(d.path().join("src/deep/t.rs"), "t").unwrap();
    commit(d.path(), "src/deep/t.rs");
    std::fs::write(d.path().join(".gitignore"), "*.log\n").unwrap();
    std::fs::write(d.path().join("b.txt"), "b").unwrap();
    std::fs::write(d.path().join("skip.log"), "l").unwrap();
    std::fs::write(d.path().join("node_modules/x/i.js"), "i").unwrap();
    // Gitignored files come last; untracked noise directories never.
    assert_eq!(listed(d.path()), [".gitignore", "a.txt", "b.txt", "src/deep/t.rs", "skip.log"]);
    // A subdirectory is git-listed too, so the root's ignore rules apply.
    std::fs::write(d.path().join("src/u.rs"), "u").unwrap();
    assert_eq!(listed(&d.path().join("src")), ["deep/t.rs", "u.rs"]);
}

#[test]
fn a_subdirectory_workspace_honours_the_repo_root_gitignore() {
    let d = repo_on_main();
    std::fs::write(d.path().join(".gitignore"), "app/target/\nout/\n").unwrap();
    for f in ["app/src/m.rs", "app/target/debug/a.o", "out/clip.mp4"] {
        let p = d.path().join(f);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, "x").unwrap();
    }
    for i in 0..=MAX_IGNORED_DIR_FILES {
        std::fs::write(d.path().join(format!("app/target/debug/{i}.o")), "o").unwrap();
    }
    // Only the root `.gitignore` names `app/target/`: the old root-only
    // walk of `app/` listed every build artefact as a visible file.
    assert_eq!(listed(&d.path().join("app")), ["src/m.rs"]);
    // A workspace that is itself ignored is walked as before.
    assert_eq!(listed(&d.path().join("out")), ["clip.mp4"]);
}

#[test]
fn list_files_appends_gitignored_files_after_visible_ones() {
    let d = repo_on_main();
    ignored_tree(d.path());
    let all = listed(d.path());
    assert_eq!(all, [".gitignore", "a.txt", "keep.txt", "debug.log", "out/clip.mp4", "out/nested/frame.png"]);
    assert_eq!(ignored_of(d.path()), ["debug.log", "out/clip.mp4", "out/nested/frame.png"]);
}

#[test]
fn walked_listing_appends_gitignored_files_after_visible_ones() {
    let d = tempfile::tempdir().unwrap();
    ignored_tree(d.path());
    assert_eq!(listed(d.path()), [".gitignore", "keep.txt", "debug.log", "out/clip.mp4", "out/nested/frame.png"]);
    assert_eq!(ignored_of(d.path()), ["debug.log", "out/clip.mp4", "out/nested/frame.png"]);
}

#[test]
fn ignored_files_never_displace_visible_ones() {
    let d = tempfile::tempdir().unwrap();
    for f in ["i1", "i2"] {
        std::fs::write(d.path().join(f), "x").unwrap();
    }
    let mut l = Listing { files: (0..MAX_FILES_LISTED - 1).map(|i| json!({"path": format!("v{i}")})).collect(), ..Default::default() };
    l.ignored = vec![d.path().join("i1"), d.path().join("i1"), d.path().join("i2")];
    let (files, truncated) = l.finish(d.path());
    assert_eq!(files.len(), MAX_FILES_LISTED);
    assert_eq!(files.last().unwrap()["path"], "i1");
    assert_eq!(files.last().unwrap()["ignored"], true);
    assert!(truncated);
    // With the visible files at the cap, ignored entries are not expanded.
    let full = Listing { files: (0..MAX_FILES_LISTED).map(|i| json!({"path": format!("v{i}")})).collect(), ignored: vec![d.path().join("i1")], truncated: true };
    assert_eq!(full.finish(d.path()).0.len(), MAX_FILES_LISTED);
}

static GIT_SPAWNS: LazyLock<Mutex<HashMap<PathBuf, usize>>> = LazyLock::new(Mutex::default);

pub(super) fn count_git_spawn(cwd: &Path) {
    *GIT_SPAWNS.lock().unwrap().entry(cwd.to_path_buf()).or_default() += 1;
}

/// Git processes started so far for `root` or a directory inside it.
fn git_spawns(root: &Path) -> usize {
    GIT_SPAWNS.lock().unwrap().iter().filter(|(p, _)| p.starts_with(root)).map(|(_, n)| n).sum()
}

#[test]
fn a_cached_listing_is_reused_until_its_generation_moves() {
    let d = repo_on_main();
    let root = dunce::canonicalize(d.path()).unwrap();
    let first = listed_gen(&root, 1);
    let spawns = git_spawns(&root);
    assert!(spawns > 0);
    assert_eq!(listed_gen(&root, 1), first);
    assert_eq!(git_spawns(&root), spawns, "an unchanged workspace ran git again");

    std::fs::write(root.join("new.txt"), "n").unwrap();
    assert!(listed_gen(&root, 2).contains(&"new.txt".to_string()), "a moved generation never showed new.txt");
    std::fs::remove_file(root.join("a.txt")).unwrap();
    assert!(!listed_gen(&root, 3).contains(&"a.txt".to_string()), "a deleted file stayed listed");

    git_ok(&root, &["checkout", "-q", "-b", "side"]);
    commit(&root, "side.txt");
    git_ok(&root, &["checkout", "-q", "main"]);
    assert!(!listed_gen(&root, 4).contains(&"side.txt".to_string()), "a checkout that removed side.txt was not seen");
}

#[test]
fn untracking_an_ignored_file_is_seen_without_a_new_generation() {
    let d = repo_on_main();
    std::fs::write(d.path().join(".gitignore"), "*.log\n").unwrap();
    std::fs::write(d.path().join("keep.log"), "k").unwrap();
    git_ok(d.path(), &["add", ".gitignore"]);
    git_ok(d.path(), &["add", "-f", "keep.log"]);
    git_ok(d.path(), &["commit", "-qm", "logs"]);
    // Only the cache matters here: the change is one the watcher never reports.
    let root = dunce::canonicalize(d.path()).unwrap();
    listed_gen(&root, 1);
    assert_eq!(listed_gen(&root, 1), [".gitignore", "a.txt", "keep.log"]);
    assert!(ignored_gen(&root, 1).is_empty());
    // Only `.git/index` changes, which the watcher skips.
    git_ok(&root, &["rm", "-q", "--cached", "keep.log"]);
    assert_eq!(ignored_gen(&root, 1), ["keep.log"]);
}

#[test]
fn an_unwatched_workspace_is_listed_afresh_every_time() {
    let d = repo_on_main();
    let root = dunce::canonicalize(d.path()).unwrap();
    listed(&root);
    let spawns = git_spawns(&root);
    listed(&root);
    assert!(git_spawns(&root) > spawns);
    std::fs::write(root.join("new.txt"), "n").unwrap();
    assert!(listed(&root).contains(&"new.txt".to_string()));
}

/// Git processes one listing of `root` starts.
fn spawns_of_one_listing(root: &Path, generation: u64) -> usize {
    let before = git_spawns(root);
    listed_gen(root, generation);
    git_spawns(root) - before
}

fn cached_index(root: &Path) -> Option<PathBuf> {
    listings().lock().unwrap().get(root).expect("a cached listing").index.as_ref().map(|(p, _)| p.clone())
}

#[test]
fn a_cache_miss_reuses_the_known_index_path() {
    let d = repo_on_main();
    let root = dunce::canonicalize(d.path()).unwrap();
    let first = spawns_of_one_listing(&root, 1);
    // A moved generation misses the cache: `git ls-files` for the listing,
    // but no `git rev-parse` for the index again.
    let again = spawns_of_one_listing(&root, 2);
    assert_eq!(again, 2, "a miss on a known root ran {again} git processes (first listing: {first})");
    assert_eq!(first, again + 1);
    assert!(cached_index(&root).is_some());
}

#[test]
fn a_miss_notices_git_init_and_a_removed_git_dir() {
    let d = tempfile::tempdir().unwrap();
    std::fs::write(d.path().join("a.txt"), "a").unwrap();
    let root = dunce::canonicalize(d.path()).unwrap();
    listed_gen(&root, 1);
    assert_eq!(cached_index(&root), None);
    git_ok(&root, &["init", "-q"]);
    listed_gen(&root, 2);
    assert!(cached_index(&root).is_some_and(|p| p.ends_with(".git/index")), "git init was not noticed");
    std::fs::remove_dir_all(root.join(".git")).unwrap();
    listed_gen(&root, 3);
    assert_eq!(cached_index(&root), None, "a removed .git kept its index path");
}

#[test]
fn a_miss_notices_git_init_in_a_subdirectory_workspace() {
    let d = repo_on_main();
    std::fs::create_dir_all(d.path().join("app")).unwrap();
    std::fs::write(d.path().join("app/m.rs"), "m").unwrap();
    let root = dunce::canonicalize(d.path().join("app")).unwrap();
    listed_gen(&root, 1);
    assert!(cached_index(&root).is_some_and(|p| !p.starts_with(root.join(".git"))));
    git_ok(&root, &["init", "-q"]);
    listed_gen(&root, 2);
    assert!(cached_index(&root).is_some_and(|p| p.starts_with(root.join(".git"))), "the workspace's own repo was not noticed");
}

#[test]
fn list_files_handles_conflicts_and_nested_repos() {
    let d = repo_on_main();
    let root = d.path();
    git_ok(root, &["checkout", "-q", "-b", "side"]);
    std::fs::write(root.join("a.txt"), "side\n").unwrap();
    git_ok(root, &["commit", "-qam", "side"]);
    git_ok(root, &["checkout", "-q", "main"]);
    std::fs::write(root.join("a.txt"), "main\n").unwrap();
    git_ok(root, &["commit", "-qam", "main"]);
    // The merge conflicts, so it fails: run it without git_ok's assert. It
    // still needs an identity, or git stops before writing the conflict on
    // a machine without a global user (CI).
    let _ = std::process::Command::new("git").arg("-C").arg(root).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "merge", "-q", "side"]).output();
    assert!(git_stdout(root, &["ls-files", "-u"]).is_some_and(|u| u.lines().count() == 3), "no conflict to list");
    let nested = root.join("vendor/lib");
    std::fs::create_dir_all(&nested).unwrap();
    git_ok(&nested, &["init", "-q"]);
    std::fs::write(nested.join("n.rs"), "n").unwrap();
    std::fs::write(root.join("u.txt"), "u").unwrap();
    // One row per conflicted path; a nested repo is listed through its own git.
    assert_eq!(listed(root), ["a.txt", "u.txt", "vendor/lib/n.rs"]);
}
