use super::super::tests::{commit, git_ok, repo_on_main, ws_query};
use super::*;
use appv3_agent::workspace_listing::git_stdout;
use axum::response::IntoResponse;

#[test]
fn normpath_matches_python() {
    assert_eq!(normpath("a/./b/../c"), "a/c");
    assert_eq!(normpath("../x"), "../x");
    assert_eq!(normpath("/a/../../b"), "/b");
    assert_eq!(normpath(""), ".");
}

#[test]
fn porcelain() {
    let p = parse_porcelain_v2("# branch.head main\n# branch.upstream origin/main\n# branch.ab +2 -1\n1 M. N... a\n1 .M N... b\n? c\n");
    assert_eq!((p.branch.as_deref(), p.staged, p.unstaged, p.untracked, p.ahead, p.behind), (Some("main"), 1, 1, 1, Some(2), Some(1)));
}

/// Any git call that refreshes the index here rewrites `.git/index`,
/// which it can only do while holding `.git/index.lock`.
fn stat_dirty_repo() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    git_ok(d.path(), &["init", "-q"]);
    std::fs::write(d.path().join("a.txt"), "a\n").unwrap();
    git_ok(d.path(), &["add", "a.txt"]);
    git_ok(d.path(), &["commit", "-qm", "init"]);
    let f = std::fs::File::options().write(true).open(d.path().join("a.txt")).unwrap();
    f.set_modified(std::time::SystemTime::now() + Duration::from_secs(60)).unwrap();
    d
}

/// The status endpoint runs on every agent tool call. If it takes
/// `.git/index.lock`, the agent's own `git add`/`commit` collides with
/// it, and a killed status strands the lock.
#[tokio::test]
async fn status_does_not_lock_the_index() {
    let d = stat_dirty_repo();
    let index = d.path().join(".git/index");
    let before = std::fs::read(&index).unwrap();
    assert!(git(d.path().to_str().unwrap(), &["status", "--porcelain=v2", "--branch"]).await.is_some());
    assert!(std::fs::read(&index).unwrap() == before, "`git status` refreshed .git/index, so it held index.lock");
}

/// `git diff` ignores `--no-optional-locks` and refreshes the index on
/// its own unless `diff.autoRefreshIndex` is off.
#[tokio::test]
async fn diff_does_not_lock_the_index() {
    let d = stat_dirty_repo();
    let index = d.path().join(".git/index");
    let before = std::fs::read(&index).unwrap();
    let (_, stderr, code, _) = bounded_git_diff(d.path().to_str().unwrap(), &["diff", "HEAD", "--", "."], 1024).await.unwrap();
    assert_eq!(code, 0, "{stderr}");
    assert!(std::fs::read(&index).unwrap() == before, "`git diff` refreshed .git/index, so it held index.lock");
}

async fn body_of(r: Response) -> Value {
    serde_json::from_slice(&axum::body::to_bytes(r.into_body(), usize::MAX).await.unwrap()).unwrap()
}

async fn status_of(dir: &Path) -> Value {
    body_of(workspace_status(ws_query(dir, "")).await.unwrap()).await
}

fn upstream_fields(v: &Value) -> (Value, Value, Value) {
    (v["upstream"].clone(), v["commits_ahead"].clone(), v["commits_behind"].clone())
}

#[tokio::test]
async fn status_on_main_without_remote_has_no_upstream() {
    let d = repo_on_main();
    std::fs::write(d.path().join("a.txt"), "changed\n").unwrap();
    std::fs::write(d.path().join("new.txt"), "n").unwrap();
    let v = status_of(d.path()).await;
    assert_eq!(v["branch"], "main");
    assert_eq!(v["dirty"], json!({"staged": 0, "unstaged": 1, "untracked": 1}));
    assert_eq!(v["head"]["subject"], "init");
    assert_eq!(upstream_fields(&v), (Value::Null, Value::Null, Value::Null));
}

#[tokio::test]
async fn status_without_remote_compares_a_branch_with_local_main() {
    let d = repo_on_main();
    git_ok(d.path(), &["checkout", "-qb", "feature"]);
    commit(d.path(), "b.txt");
    commit(d.path(), "c.txt");
    assert_eq!(upstream_fields(&status_of(d.path()).await), (json!("main"), json!(2), json!(0)));
}

#[tokio::test]
async fn status_uses_the_tracking_upstream() {
    let origin = repo_on_main();
    let d = tempfile::tempdir().unwrap();
    git_ok(d.path(), &["clone", "-q", origin.path().to_str().unwrap(), "."]);
    commit(d.path(), "b.txt");
    commit(origin.path(), "o.txt");
    git_ok(d.path(), &["fetch", "-q"]);
    assert_eq!(upstream_fields(&status_of(d.path()).await), (json!("origin/main"), json!(1), json!(1)));
}

#[tokio::test]
async fn status_prefers_origin_branch_when_nothing_is_tracked() {
    let origin = repo_on_main();
    git_ok(origin.path(), &["checkout", "-qb", "feature"]);
    commit(origin.path(), "f.txt");
    git_ok(origin.path(), &["checkout", "-q", "main"]);
    let d = tempfile::tempdir().unwrap();
    git_ok(d.path(), &["clone", "-q", origin.path().to_str().unwrap(), "."]);
    // Local `feature` with no tracking config, one commit past origin/feature.
    git_ok(d.path(), &["checkout", "-q", "--no-track", "-b", "feature", "origin/feature"]);
    commit(d.path(), "g.txt");
    assert_eq!(upstream_fields(&status_of(d.path()).await), (json!("origin/feature"), json!(1), json!(0)));
}

#[tokio::test]
async fn history_pages_the_current_branch_with_no_graph() {
    let d = repo_on_main();
    commit(d.path(), "b.txt");
    commit(d.path(), "c.txt");
    // Another branch's commit never shows, even to an older client that
    // still sends the removed `all=true`.
    git_ok(d.path(), &["checkout", "-q", "-b", "side"]);
    commit(d.path(), "side.txt");
    git_ok(d.path(), &["checkout", "-q", "main"]);
    let v = body_of(git_history(ws_query(d.path(), "&limit=2&all=true")).await.unwrap()).await;
    let subjects: Vec<&str> = v["commits"].as_array().unwrap().iter().map(|c| c["subject"].as_str().unwrap()).collect();
    assert_eq!(subjects, ["c.txt", "b.txt"]);
    assert_eq!(v["commits"][0]["refs"], "HEAD -> main");
    assert_eq!(v["next_cursor"], v["commits"][1]["sha"]);
    assert!(v.get("graph").is_none(), "{v}");
    let cursor = v["next_cursor"].as_str().unwrap().to_string();
    let next = body_of(git_history(ws_query(d.path(), &format!("&limit=2&cursor={cursor}"))).await.unwrap()).await;
    assert_eq!(next["commits"].as_array().unwrap().len(), 1);
    assert_eq!(next["commits"][0]["subject"], "init");
    assert_eq!(next["next_cursor"], Value::Null);
    let plain = tempfile::tempdir().unwrap();
    let none = body_of(git_history(ws_query(plain.path(), "")).await.unwrap()).await;
    assert_eq!(none["is_git_repo"], false);
    assert!(none.get("graph").is_none(), "{none}");
}

#[tokio::test]
async fn diff_covers_tracked_and_untracked_changes() {
    let d = repo_on_main();
    std::fs::write(d.path().join("a.txt"), "changed\n").unwrap();
    std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
    let v = body_of(git_diff(ws_query(d.path(), "")).await.unwrap()).await;
    let diff = v["diff"].as_str().unwrap();
    assert!(diff.contains("+changed") && diff.contains("new.txt"), "{diff}");
    assert_eq!(v["untracked"], json!(["new.txt"]));
    assert_eq!(v["truncated"], false);
    let scoped = body_of(git_diff(ws_query(d.path(), "&paths=new.txt")).await.unwrap()).await;
    assert_eq!(scoped["untracked"], json!(["new.txt"]));
    assert!(!scoped["diff"].as_str().unwrap().contains("+changed"));
}

#[tokio::test]
async fn diff_works_before_the_first_commit() {
    let d = tempfile::tempdir().unwrap();
    git_ok(d.path(), &["init", "-q"]);
    std::fs::write(d.path().join("a.txt"), "a\n").unwrap();
    git_ok(d.path(), &["add", "a.txt"]);
    std::fs::write(d.path().join("b.txt"), "b\n").unwrap();
    let v = body_of(git_diff(ws_query(d.path(), "")).await.unwrap()).await;
    assert_eq!(v["is_git_repo"], true);
    assert_eq!(v["untracked"], json!(["b.txt"]));
    assert!(v["diff"].as_str().unwrap().contains("b.txt"));
}

/// A tracked diff of `bytes` characters in `big.txt`.
fn big_tracked_change(dir: &Path, bytes: usize) {
    std::fs::write(dir.join("big.txt"), "x\n").unwrap();
    git_ok(dir, &["add", "big.txt"]);
    git_ok(dir, &["commit", "-qm", "big"]);
    std::fs::write(dir.join("big.txt"), "y\n".repeat(bytes / 2)).unwrap();
}

#[tokio::test]
async fn diff_keeps_the_untracked_list_when_the_tracked_diff_is_cut() {
    let d = repo_on_main();
    big_tracked_change(d.path(), MAX_GIT_DIFF_CHARS * 2);
    std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
    let v = body_of(git_diff(ws_query(d.path(), "")).await.unwrap()).await;
    assert_eq!(v["truncated"], true);
    assert_eq!(v["untracked"], json!(["new.txt"]));
}

/// One file's diff (the diff tab, the Changes peek) is shown in full up to
/// `MAX_FILE_DIFF_CHARS`, far past the whole-workspace cap.
#[tokio::test]
async fn a_scoped_diff_shows_a_big_file_in_full() {
    let d = repo_on_main();
    big_tracked_change(d.path(), MAX_GIT_DIFF_CHARS * 2);
    let v = body_of(git_diff(ws_query(d.path(), "&paths=big.txt")).await.unwrap()).await;
    assert_eq!(v["truncated"], false);
    assert_eq!(v["diff"].as_str().unwrap().matches("\n+y").count(), MAX_GIT_DIFF_CHARS);
    // The whole workspace's diff keeps its smaller cap.
    assert_eq!(body_of(git_diff(ws_query(d.path(), "")).await.unwrap()).await["truncated"], true);
}

#[tokio::test]
async fn a_scoped_diff_shows_a_big_new_file_in_full() {
    let d = repo_on_main();
    let lines = MAX_UNTRACKED_DIFF_BYTES as usize; // twice the old limit in bytes
    std::fs::write(d.path().join("new.txt"), "n\n".repeat(lines)).unwrap();
    let v = body_of(git_diff(ws_query(d.path(), "&paths=new.txt")).await.unwrap()).await;
    let diff = v["diff"].as_str().unwrap();
    assert!(!diff.contains("Binary or large file not shown"), "{}", &diff[..200]);
    assert_eq!(diff.matches("\n+n").count(), lines);
    assert_eq!(v["truncated"], false);
}

#[tokio::test]
async fn a_scoped_diff_past_its_cap_is_cut_and_says_so() {
    let d = repo_on_main();
    big_tracked_change(d.path(), MAX_FILE_DIFF_CHARS + 4096);
    let v = body_of(git_diff(ws_query(d.path(), "&paths=big.txt")).await.unwrap()).await;
    assert_eq!(v["truncated"], true);
    assert_eq!(v["diff"].as_str().unwrap().chars().count(), MAX_FILE_DIFF_CHARS);
}

/// A scoped diff names one file; glob characters in it (Next.js
/// `[id].tsx` routes) must not be read as a pathspec pattern.
#[tokio::test]
async fn scoped_diff_treats_paths_literally() {
    let d = repo_on_main();
    commit(d.path(), "[id].txt");
    commit(d.path(), "i.txt");
    std::fs::write(d.path().join("[id].txt"), "changed\n").unwrap();
    std::fs::write(d.path().join("i.txt"), "changed\n").unwrap();
    let v = body_of(git_diff(ws_query(d.path(), "&paths=%5Bid%5D.txt")).await.unwrap()).await;
    let diff = v["diff"].as_str().unwrap();
    assert!(diff.contains("diff --git a/[id].txt b/[id].txt"), "{diff}");
    assert!(!diff.contains("a/i.txt"), "{diff}");
}

async fn changed_files(dir: &Path) -> Value {
    body_of(git_diff_files(ws_query(dir, "")).await.unwrap()).await
}

/// `(path, status, additions, deletions)` per listed file.
fn rows(v: &Value) -> Vec<(String, String, Value, Value)> {
    v["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| (f["path"].as_str().unwrap().to_string(), f["status"].as_str().unwrap().to_string(), f["additions"].clone(), f["deletions"].clone()))
        .collect()
}

fn paths_of(v: &Value) -> Vec<String> {
    rows(v).into_iter().map(|r| r.0).collect()
}

#[tokio::test]
async fn changed_files_lists_every_file_past_the_diff_cap() {
    let d = repo_on_main();
    commit(d.path(), "zz.txt");
    big_tracked_change(d.path(), MAX_GIT_DIFF_CHARS * 2);
    std::fs::write(d.path().join("zz.txt"), "after the cut\n").unwrap();
    std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
    // The diff body stops inside big.txt: zz.txt and new.txt are not in it.
    let view = body_of(git_diff(ws_query(d.path(), "")).await.unwrap()).await;
    assert!(!view["diff"].as_str().unwrap().contains("zz.txt"));
    let v = changed_files(d.path()).await;
    assert_eq!(paths_of(&v), ["big.txt", "new.txt", "zz.txt"]);
    assert_eq!((v["total"].clone(), v["truncated"].clone()), (json!(3), json!(false)));
}

#[tokio::test]
async fn changed_files_report_status_and_line_counts() {
    let d = repo_on_main();
    commit(d.path(), "gone.txt");
    commit(d.path(), "old.txt");
    std::fs::write(d.path().join("bin.dat"), [0u8, 1, 2]).unwrap();
    git_ok(d.path(), &["add", "bin.dat"]);
    git_ok(d.path(), &["commit", "-qm", "bin"]);
    std::fs::write(d.path().join("a.txt"), "a\nb\n").unwrap();
    std::fs::remove_file(d.path().join("gone.txt")).unwrap();
    git_ok(d.path(), &["mv", "old.txt", "renamed.txt"]);
    std::fs::write(d.path().join("bin.dat"), [0u8, 1, 3]).unwrap();
    std::fs::write(d.path().join("new.txt"), "1\r\n2\n3").unwrap();
    std::fs::write(d.path().join("large.txt"), "z".repeat(MAX_UNTRACKED_DIFF_BYTES as usize + 1)).unwrap();
    let v = changed_files(d.path()).await;
    let row = |p: &str, s: &str, a: i64, d: i64| (p.to_string(), s.to_string(), json!(a), json!(d));
    assert_eq!(
        rows(&v),
        [
            row("a.txt", "M", 1, 0),
            row("bin.dat", "M", 0, 0),
            row("gone.txt", "D", 0, 1),
            row("large.txt", "A", 0, 0),
            row("new.txt", "A", 3, 0),
            row("old.txt", "D", 0, 1),
            row("renamed.txt", "A", 1, 0),
        ]
    );
}

/// An undo writes the old content back, so git's index holds stale stat data
/// for a file that equals HEAD.
#[tokio::test]
async fn changed_files_leave_out_a_file_put_back_as_it_was() {
    let d = stat_dirty_repo();
    let v = changed_files(d.path()).await;
    assert_eq!((v["files"].clone(), v["total"].clone()), (json!([]), json!(0)));
}

/// Real changes that count no lines stay listed.
#[cfg(unix)]
#[tokio::test]
async fn changed_files_list_mode_changes_and_empty_files() {
    use std::os::unix::fs::PermissionsExt;
    let d = repo_on_main();
    std::fs::write(d.path().join("empty.txt"), "").unwrap();
    git_ok(d.path(), &["add", "empty.txt"]);
    git_ok(d.path(), &["commit", "-qm", "empty"]);
    std::fs::remove_file(d.path().join("empty.txt")).unwrap();
    std::fs::set_permissions(d.path().join("a.txt"), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(d.path().join("staged.txt"), "").unwrap();
    git_ok(d.path(), &["add", "staged.txt"]);
    let v = changed_files(d.path()).await;
    assert_eq!(paths_of(&v), ["a.txt", "empty.txt", "staged.txt"]);
}

#[tokio::test]
async fn changed_files_cap_the_list_and_report_the_total() {
    let d = repo_on_main();
    std::fs::create_dir(d.path().join("gen")).unwrap();
    for i in 0..=MAX_FILES_LISTED {
        std::fs::write(d.path().join(format!("gen/{i:05}.txt")), "g\n").unwrap();
    }
    let v = changed_files(d.path()).await;
    assert_eq!(v["files"].as_array().unwrap().len(), MAX_FILES_LISTED);
    assert_eq!((v["total"].clone(), v["truncated"].clone()), (json!(MAX_FILES_LISTED + 1), json!(true)));
}

#[tokio::test]
async fn changed_files_stop_counting_untracked_lines_past_the_read_budget() {
    let d = repo_on_main();
    let size = MAX_UNTRACKED_DIFF_BYTES as usize - 1;
    let n = UNTRACKED_COUNT_BUDGET_BYTES as usize / size + 2;
    for i in 0..n {
        std::fs::write(d.path().join(format!("u{i:03}.txt")), "u\n".repeat(size / 2)).unwrap();
    }
    let v = changed_files(d.path()).await;
    let files = v["files"].as_array().unwrap();
    assert_eq!(files[0]["additions"], json!(size / 2));
    assert_eq!(files[n - 1]["additions"], Value::Null);
}

#[tokio::test]
async fn changed_files_work_before_the_first_commit_and_outside_git() {
    let d = tempfile::tempdir().unwrap();
    let v = changed_files(d.path()).await;
    assert_eq!((v["is_git_repo"].clone(), v["files"].clone()), (json!(false), json!([])));
    git_ok(d.path(), &["init", "-q"]);
    std::fs::write(d.path().join("b.txt"), "b\n").unwrap();
    let v = changed_files(d.path()).await;
    assert_eq!(v["is_git_repo"], true);
    assert_eq!(rows(&v), [("b.txt".to_string(), "A".to_string(), json!(1), json!(0))]);
}

fn ws_body(dir: &Path, extra: Value) -> Bytes {
    let mut b = json!({"workspace": dir.to_str().unwrap()});
    b.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    Bytes::from(b.to_string())
}

fn head_subject(dir: &Path) -> String {
    let o = std::process::Command::new("git").arg("-C").arg(dir).args(["log", "-1", "--format=%s"]).output().unwrap();
    String::from_utf8_lossy(&o.stdout).trim().to_string()
}

#[tokio::test]
async fn discard_restores_a_tracked_file_and_deletes_an_added_one() {
    let d = repo_on_main();
    std::fs::write(d.path().join("a.txt"), "changed\n").unwrap();
    std::fs::write(d.path().join("new.txt"), "n").unwrap();
    let v = body_of(git_discard(ws_body(d.path(), json!({"path": "a.txt", "status": "M"}))).await.unwrap()).await;
    assert_eq!(v, json!({"workspace": d.path().to_str().unwrap(), "path": "a.txt", "status": "M"}));
    assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "a\n");
    body_of(git_discard(ws_body(d.path(), json!({"path": "new.txt", "status": "A"}))).await.unwrap()).await;
    assert!(!d.path().join("new.txt").exists());
    let status = |r: ApiResult<Response>| r.err().map(|e| e.into_response().status().as_u16());
    assert_eq!(status(git_discard(ws_body(d.path(), json!({"path": "../x", "status": "M"}))).await), Some(400));
    assert_eq!(status(git_discard(ws_body(d.path(), json!({"path": "", "status": "M"}))).await), Some(400));
    assert_eq!(status(git_discard(ws_body(d.path(), json!({"path": "a.txt"}))).await), Some(422));
    let plain = tempfile::tempdir().unwrap();
    assert_eq!(status(git_discard(ws_body(plain.path(), json!({"path": "a.txt", "status": "M"}))).await), Some(400));
}

/// Discarding an untracked symlink must delete the link itself, never the
/// file it points to.
#[cfg(unix)]
#[tokio::test]
async fn discard_symlink_removes_the_link_not_its_target() {
    let d = repo_on_main();
    std::fs::write(d.path().join("target.txt"), "target\n").unwrap();
    git_ok(d.path(), &["add", "target.txt"]);
    git_ok(d.path(), &["commit", "-qm", "target"]);
    std::os::unix::fs::symlink("target.txt", d.path().join("link.txt")).unwrap();
    body_of(git_discard(ws_body(d.path(), json!({"path": "link.txt", "status": "A"}))).await.unwrap()).await;
    assert!(std::fs::symlink_metadata(d.path().join("link.txt")).is_err(), "the link itself is gone");
    assert_eq!(std::fs::read_to_string(d.path().join("target.txt")).unwrap(), "target\n", "the target is untouched");
}

/// A link whose target is outside the workspace: discarding removes the
/// link and leaves the outside file alone.
#[cfg(unix)]
#[tokio::test]
async fn discard_symlink_to_outside_the_workspace_removes_only_the_link() {
    let d = repo_on_main();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.txt"), "secret\n").unwrap();
    std::os::unix::fs::symlink(outside.path().join("secret.txt"), d.path().join("out-link")).unwrap();
    body_of(git_discard(ws_body(d.path(), json!({"path": "out-link", "status": "A"}))).await.unwrap()).await;
    assert!(std::fs::symlink_metadata(d.path().join("out-link")).is_err(), "the link itself is gone");
    assert_eq!(std::fs::read_to_string(outside.path().join("secret.txt")).unwrap(), "secret\n");
}

/// A parent directory that links outside the workspace: refused, and the
/// outside file stays.
#[cfg(unix)]
#[tokio::test]
async fn discard_symlink_refuses_a_parent_directory_that_links_outside() {
    let d = repo_on_main();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("f.txt"), "x\n").unwrap();
    std::os::unix::fs::symlink(outside.path(), d.path().join("outlink")).unwrap();
    let status = |r: ApiResult<Response>| r.err().map(|e| e.into_response().status().as_u16());
    assert_eq!(status(git_discard(ws_body(d.path(), json!({"path": "outlink/f.txt", "status": "A"}))).await), Some(400));
    assert_eq!(std::fs::read_to_string(outside.path().join("f.txt")).unwrap(), "x\n");
}

/// A refused discard changes nothing: here the file was staged before its
/// directory became a link to somewhere outside.
#[cfg(unix)]
#[tokio::test]
async fn discard_symlink_refusal_leaves_the_index_alone() {
    let d = repo_on_main();
    let outside = tempfile::tempdir().unwrap();
    let dir = d.path().join("sub");
    std::fs::create_dir(&dir).unwrap();
    std::fs::write(dir.join("f.txt"), "x\n").unwrap();
    git_ok(d.path(), &["add", "sub/f.txt"]);
    std::fs::remove_dir_all(&dir).unwrap();
    std::os::unix::fs::symlink(outside.path(), &dir).unwrap();
    let refused = git_discard(ws_body(d.path(), json!({"path": "sub/f.txt", "status": "A"}))).await;
    assert_eq!(refused.err().map(|e| e.into_response().status().as_u16()), Some(400));
    let listed = git_stdout(d.path(), &["ls-files", "--", "sub/f.txt"]).unwrap();
    assert_eq!(listed.trim(), "sub/f.txt", "the refused discard took it out of the index");
}

/// Git's own files are not changes, and a trailing slash names a folder.
#[tokio::test]
async fn discard_refuses_git_files_and_folder_paths() {
    let d = repo_on_main();
    std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
    for path in [".git/config", ".GIT/config", "new.txt/"] {
        let refused = git_discard(ws_body(d.path(), json!({"path": path, "status": "A"}))).await;
        assert_eq!(refused.err().map(|e| e.into_response().status().as_u16()), Some(400), "{path}");
    }
    assert!(d.path().join(".git/config").exists());
    assert!(d.path().join("new.txt").exists());
}

/// Discard restores a file fully from HEAD and treats its name literally:
/// `git checkout -- <rel>` restores from the index (staged edits stay) and
/// reads the name as a pathspec pattern.
#[tokio::test]
async fn discard_literal_restores_head_over_staged_edits() {
    let d = repo_on_main();
    std::fs::write(d.path().join("a.txt"), "staged\n").unwrap();
    git_ok(d.path(), &["add", "a.txt"]);
    std::fs::write(d.path().join("a.txt"), "worktree\n").unwrap();
    body_of(git_discard(ws_body(d.path(), json!({"path": "a.txt", "status": "M"}))).await.unwrap()).await;
    assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "a\n");
    // The index matches HEAD again: nothing is left staged.
    let staged = git_stdout(d.path(), &["diff", "--cached", "--name-only"]).unwrap();
    assert!(staged.trim().is_empty(), "still staged: {staged}");
}

#[tokio::test]
async fn discard_literal_treats_glob_names_literally() {
    let d = repo_on_main();
    std::fs::write(d.path().join("[a].txt"), "[a].txt").unwrap();
    git_ok(d.path(), &["add", "--", ":(literal)[a].txt"]);
    git_ok(d.path(), &["commit", "-qm", "glob"]);
    std::fs::write(d.path().join("[a].txt"), "changed\n").unwrap();
    std::fs::write(d.path().join("a.txt"), "changed\n").unwrap();
    body_of(git_discard(ws_body(d.path(), json!({"path": "[a].txt", "status": "M"}))).await.unwrap()).await;
    assert_eq!(std::fs::read_to_string(d.path().join("[a].txt")).unwrap(), "[a].txt");
    assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "changed\n", "a.txt was left alone");
}

/// The dock reports a staged new file as "A", like an untracked one:
/// discarding it must leave the index too.
#[tokio::test]
async fn discard_literal_removes_a_staged_new_file_from_the_index_too() {
    let d = repo_on_main();
    std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
    git_ok(d.path(), &["add", "new.txt"]);
    body_of(git_discard(ws_body(d.path(), json!({"path": "new.txt", "status": "A"}))).await.unwrap()).await;
    assert!(!d.path().join("new.txt").exists());
    let listed = git_stdout(d.path(), &["ls-files", "--", "new.txt"]).unwrap();
    assert!(listed.trim().is_empty(), "still in the index: {listed}");
}

/// Staged as new, then edited again: its staged content matches neither the
/// file nor HEAD, which a plain `git rm --cached` refuses.
#[tokio::test]
async fn discard_literal_removes_a_staged_new_file_edited_again() {
    let d = repo_on_main();
    std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
    git_ok(d.path(), &["add", "new.txt"]);
    std::fs::write(d.path().join("new.txt"), "n\nmore\n").unwrap();
    body_of(git_discard(ws_body(d.path(), json!({"path": "new.txt", "status": "A"}))).await.unwrap()).await;
    assert!(!d.path().join("new.txt").exists());
    let listed = git_stdout(d.path(), &["ls-files", "--", "new.txt"]).unwrap();
    assert!(listed.trim().is_empty(), "still in the index: {listed}");
}

#[tokio::test]
async fn discard_literal_restores_a_deleted_file() {
    let d = repo_on_main();
    std::fs::remove_file(d.path().join("a.txt")).unwrap();
    body_of(git_discard(ws_body(d.path(), json!({"path": "a.txt", "status": "D"}))).await.unwrap()).await;
    assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "a\n");
}

/// A rename reaches the dock as a delete of the old path plus an add of
/// the new one (the changed-files list runs `--no-renames`).
#[tokio::test]
async fn discard_literal_handles_a_rename_as_the_dock_sends_it() {
    let d = repo_on_main();
    git_ok(d.path(), &["mv", "a.txt", "renamed.txt"]);
    let v = changed_files(d.path()).await;
    assert_eq!(paths_of(&v), ["a.txt", "renamed.txt"]);
    // Discard the add: the new file leaves the work tree and the index.
    body_of(git_discard(ws_body(d.path(), json!({"path": "renamed.txt", "status": "A"}))).await.unwrap()).await;
    assert!(!d.path().join("renamed.txt").exists());
    assert!(git_stdout(d.path(), &["ls-files", "--", "renamed.txt"]).unwrap().trim().is_empty());
    // Discard the delete: the old file comes back from HEAD.
    body_of(git_discard(ws_body(d.path(), json!({"path": "a.txt", "status": "D"}))).await.unwrap()).await;
    assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "a\n");
}

/// A repo with no commits: the removal is correct without a HEAD, and a
/// restore says clearly that there is nothing to restore from.
#[tokio::test]
async fn discard_literal_in_a_repo_with_no_commits() {
    let d = tempfile::tempdir().unwrap();
    git_ok(d.path(), &["init", "-q", "-b", "main"]);
    std::fs::write(d.path().join("a.txt"), "a\n").unwrap();
    body_of(git_discard(ws_body(d.path(), json!({"path": "a.txt", "status": "A"}))).await.unwrap()).await;
    assert!(!d.path().join("a.txt").exists());
    std::fs::write(d.path().join("b.txt"), "b\n").unwrap();
    let err = git_discard(ws_body(d.path(), json!({"path": "b.txt", "status": "M"}))).await.unwrap_err();
    assert_eq!(err.status, axum::http::StatusCode::BAD_REQUEST);
    assert!(err.detail.to_string().to_lowercase().contains("commit"), "{}", err.detail);
    assert_eq!(std::fs::read_to_string(d.path().join("b.txt")).unwrap(), "b\n", "the file was left alone");
}

/// A repo's own `.git/config` and `.gitattributes` can command programs:
/// `core.fsmonitor`, a diff driver's `command` (an external diff) or
/// `textconv`. The panels' read-only git calls run after every agent tool
/// call and must never run them — and their diffs must still be correct.
#[cfg(unix)]
#[tokio::test]
async fn git_config_commands_never_run() {
    use std::os::unix::fs::PermissionsExt;
    let marks = tempfile::tempdir().unwrap();
    let d = repo_on_main();
    // One script per hook: it records that it ran by creating a marker.
    let hook = |name: &str| {
        let script = marks.path().join(format!("{name}.sh"));
        std::fs::write(&script, format!("#!/bin/sh\ntouch '{}'\n", marks.path().join(name).display())).unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
        script
    };
    let (fsmonitor, ext, textconv) = (hook("fsmonitor"), hook("ext"), hook("textconv"));
    let gpg = hook("gpg");
    std::fs::write(d.path().join(".gitattributes"), "*.txt diff=ext\n*.md diff=tc\n").unwrap();
    commit(d.path(), "x.md");
    std::fs::write(d.path().join("a.txt"), "changed\n").unwrap();
    std::fs::write(d.path().join("x.md"), "changed\n").unwrap();
    std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
    let config = d.path().join(".git/config");
    let mut text = std::fs::read_to_string(&config).unwrap();
    text.push_str(&format!(
        "[core]\n\tfsmonitor = {}\n[diff \"ext\"]\n\tcommand = {}\n[diff \"tc\"]\n\ttextconv = {}\n[log]\n\tshowSignature = true\n[gpg]\n\tprogram = {}\n",
        fsmonitor.display(),
        ext.display(),
        textconv.display(),
        gpg.display()
    ));
    std::fs::write(&config, text).unwrap();
    // A signed commit: `git log` and `git show` verify it and run
    // `gpg.program` while `log.showSignature` is on.
    sign_head(d.path());
    let sha = git_stdout(d.path(), &["rev-parse", "HEAD"]).unwrap().trim().to_string();

    // Every read-only panel call over this repo.
    status_of(d.path()).await;
    let full = body_of(git_diff(ws_query(d.path(), "")).await.unwrap()).await;
    body_of(git_diff(ws_query(d.path(), "&paths=a.txt")).await.unwrap()).await;
    changed_files(d.path()).await;
    let one = body_of(commit_diff(ws_query(d.path(), &format!("&sha={sha}"))).await.unwrap()).await;
    body_of(git_history(ws_query(d.path(), "")).await.unwrap()).await;

    for name in ["fsmonitor", "ext", "textconv", "gpg"] {
        assert!(!marks.path().join(name).exists(), "the {name} hook ran");
    }
    // The diffs are still the repo's real ones.
    let diff = full["diff"].as_str().unwrap();
    assert!(diff.contains("+changed"), "{diff}");
    assert_eq!(full["untracked"], json!([".gitattributes", "new.txt"]));
    assert!(one["diff"].as_str().unwrap().contains("+++ b/x.md"), "{one}");
}

/// Give HEAD a (fake) signature, so a `git log` or `git show` with
/// `log.showSignature` on verifies it and runs `gpg.program`.
#[cfg(unix)]
fn sign_head(dir: &Path) {
    let commit = std::process::Command::new("git").arg("-C").arg(dir).args(["cat-file", "commit", "HEAD"]).output().unwrap();
    let text = String::from_utf8(commit.stdout).unwrap();
    let (headers, message) = text.split_once("\n\n").unwrap_or((text.as_str(), ""));
    let signed = format!("{headers}\ngpgsig -----BEGIN PGP SIGNATURE-----\n\nwsBcBAABCAAQBQJm\n-----END PGP SIGNATURE-----\n\n{message}");
    let mut child = std::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(["hash-object", "-w", "-t", "commit", "--stdin"])
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    std::io::Write::write_all(child.stdin.as_mut().unwrap(), signed.as_bytes()).unwrap();
    drop(child.stdin.take());
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
    let sha = String::from_utf8(out.stdout).unwrap().trim().to_string();
    let upd = std::process::Command::new("git").arg("-C").arg(dir).args(["update-ref", "HEAD", &sha]).output().unwrap();
    assert!(upd.status.success(), "{}", String::from_utf8_lossy(&upd.stderr));
}

/// A tracked symlink whose target is outside the workspace: git restores the
/// link itself, so discarding replaces the link and leaves the target alone.
/// The same holds for a type change to such a link.
#[cfg(unix)]
#[tokio::test]
async fn discard_restores_a_tracked_symlink_pointing_outside() {
    let d = repo_on_main();
    let outside = tempfile::tempdir().unwrap();
    let target = outside.path().join("secret.txt");
    std::fs::write(&target, "secret\n").unwrap();
    // A second file outside, so the modified link still points somewhere
    // that exists: a dangling link resolves lexically and would hide the
    // escape from the old whole-path check.
    let other = outside.path().join("other.txt");
    std::fs::write(&other, "other\n").unwrap();
    std::os::unix::fs::symlink(&target, d.path().join("link.txt")).unwrap();
    git_ok(d.path(), &["add", "--", ":(literal)link.txt"]);
    git_ok(d.path(), &["commit", "-qm", "link"]);
    // The link's target string changes: a tracked modification.
    std::fs::remove_file(d.path().join("link.txt")).unwrap();
    std::os::unix::fs::symlink(&other, d.path().join("link.txt")).unwrap();
    body_of(git_discard(ws_body(d.path(), json!({"path": "link.txt", "status": "M"}))).await.unwrap()).await;
    assert_eq!(std::fs::read_link(d.path().join("link.txt")).unwrap(), target);
    assert_eq!(std::fs::read_to_string(&target).unwrap(), "secret\n");
    // A type change to the link: a tracked file takes its place.
    std::fs::remove_file(d.path().join("link.txt")).unwrap();
    std::fs::write(d.path().join("link.txt"), "plain\n").unwrap();
    body_of(git_discard(ws_body(d.path(), json!({"path": "link.txt", "status": "M"}))).await.unwrap()).await;
    let back = std::fs::read_link(d.path().join("link.txt")).unwrap();
    assert_eq!(back, target, "the link is back");
    assert!(std::fs::symlink_metadata(d.path().join("link.txt")).unwrap().file_type().is_symlink());
}

/// With `[a].txt` and `a.txt` both staged as new, discarding `[a].txt` leaves
/// `a.txt` staged and on disk.
#[tokio::test]
async fn discard_literal_deletes_only_the_glob_named_added_file() {
    let d = tempfile::tempdir().unwrap();
    git_ok(d.path(), &["init", "-q", "-b", "main"]);
    std::fs::write(d.path().join("[a].txt"), "g\n").unwrap();
    std::fs::write(d.path().join("a.txt"), "a\n").unwrap();
    git_ok(d.path(), &["add", "--", ":(literal)[a].txt", "a.txt"]);
    body_of(git_discard(ws_body(d.path(), json!({"path": "[a].txt", "status": "A"}))).await.unwrap()).await;
    assert!(!d.path().join("[a].txt").exists());
    assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "a\n");
    assert!(!git_stdout(d.path(), &["ls-files", "--", "a.txt"]).unwrap().trim().is_empty(), "a.txt stays staged");
}

/// An index that cannot be read: the lookup fails, so nothing is deleted
/// while its entry stays.
#[tokio::test]
async fn discard_literal_refuses_when_the_index_cannot_be_read() {
    let d = repo_on_main();
    std::fs::write(d.path().join("new.txt"), "n\n").unwrap();
    git_ok(d.path(), &["add", "new.txt"]);
    std::fs::write(d.path().join(".git/index"), b"garbage").unwrap();
    let err = git_discard(ws_body(d.path(), json!({"path": "new.txt", "status": "A"}))).await.unwrap_err();
    assert_eq!(err.status, axum::http::StatusCode::INTERNAL_SERVER_ERROR);
    assert_eq!(std::fs::read_to_string(d.path().join("new.txt")).unwrap(), "n\n", "the file was not deleted");
}

/// A conflicted file (a merge left it `UU`, which the dock reports as "M"):
/// discarding restores HEAD's version and clears every conflict stage.
#[tokio::test]
async fn discard_literal_resolves_a_conflicted_file() {
    let d = repo_on_main();
    git_ok(d.path(), &["checkout", "-qb", "side"]);
    std::fs::write(d.path().join("a.txt"), "side\n").unwrap();
    git_ok(d.path(), &["commit", "-qam", "side"]);
    git_ok(d.path(), &["checkout", "-q", "main"]);
    std::fs::write(d.path().join("a.txt"), "main\n").unwrap();
    git_ok(d.path(), &["commit", "-qam", "main"]);
    let merge = std::process::Command::new("git").arg("-C").arg(d.path()).args(["-c", "user.name=t", "-c", "user.email=t@t", "merge", "side"]).output().unwrap();
    // Exit 1 is a conflict; git refuses to start a merge with other codes.
    assert_eq!(merge.status.code(), Some(1), "the merge was supposed to conflict: {}", String::from_utf8_lossy(&merge.stderr));
    let v = changed_files(d.path()).await;
    assert_eq!(rows(&v)[0].1, "M", "the dock reports it as M");
    body_of(git_discard(ws_body(d.path(), json!({"path": "a.txt", "status": "M"}))).await.unwrap()).await;
    assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "main\n", "HEAD's version is back");
    assert!(git_stdout(d.path(), &["ls-files", "-u", "--", "a.txt"]).unwrap().trim().is_empty(), "no conflict stage survived");
}

#[tokio::test]
async fn commit_diff_shows_one_commit_and_rejects_a_bad_sha() {
    let d = repo_on_main();
    commit(d.path(), "b.txt");
    let sha = git_stdout(d.path(), &["rev-parse", "HEAD"]).unwrap().trim().to_string();
    let v = body_of(commit_diff(ws_query(d.path(), &format!("&sha={sha}"))).await.unwrap()).await;
    assert_eq!(v["sha"], json!(sha));
    assert!(v["diff"].as_str().unwrap().contains("+++ b/b.txt"), "{v}");
    let status = |r: ApiResult<Response>| r.err().map(|e| e.into_response().status().as_u16());
    assert_eq!(status(commit_diff(ws_query(d.path(), "&sha=xyz")).await), Some(422));
    assert_eq!(status(commit_diff(ws_query(d.path(), "&sha=abcdef0")).await), Some(404));
    assert_eq!(status(commit_diff(ws_query(d.path(), "")).await), Some(422));
}

#[tokio::test]
async fn undo_moves_head_back_one_commit() {
    let d = repo_on_main();
    commit(d.path(), "b.txt");
    let v = body_of(git_undo(ws_body(d.path(), json!({}))).await.unwrap()).await;
    assert_eq!(v, json!({"workspace": d.path().to_str().unwrap(), "success": true}));
    assert_eq!(head_subject(d.path()), "init");
    assert!(d.path().join("b.txt").exists(), "a soft reset keeps the files");
    // The first commit is undone by deleting HEAD; then nothing is left.
    body_of(git_undo(ws_body(d.path(), json!({}))).await.unwrap()).await;
    let status = |r: ApiResult<Response>| r.err().map(|e| e.into_response().status().as_u16());
    assert_eq!(status(git_undo(ws_body(d.path(), json!({}))).await), Some(400));
    assert_eq!(status(git_undo(Bytes::from(r#"{"workspace": ""}"#)).await), Some(400));
}

#[tokio::test]
async fn revert_adds_a_reverting_commit() {
    let d = repo_on_main();
    git_ok(d.path(), &["config", "user.name", "t"]);
    git_ok(d.path(), &["config", "user.email", "t@t"]);
    git_ok(d.path(), &["config", "commit.gpgsign", "false"]);
    commit(d.path(), "b.txt");
    let sha = git_stdout(d.path(), &["rev-parse", "HEAD"]).unwrap().trim().to_string();
    let v = body_of(git_revert(ws_body(d.path(), json!({"sha": sha}))).await.unwrap()).await;
    assert_eq!(v, json!({"workspace": d.path().to_str().unwrap(), "sha": sha, "success": true}));
    assert_eq!(head_subject(d.path()), "Revert \"b.txt\"");
    assert!(!d.path().join("b.txt").exists());
    let status = |r: ApiResult<Response>| r.err().map(|e| e.into_response().status().as_u16());
    assert_eq!(status(git_revert(ws_body(d.path(), json!({"sha": "xyz"}))).await), Some(422));
    assert_eq!(status(git_revert(ws_body(d.path(), json!({"sha": "abcdef0"}))).await), Some(400));
    assert_eq!(status(git_revert(ws_body(d.path(), json!({}))).await), Some(422));
}
