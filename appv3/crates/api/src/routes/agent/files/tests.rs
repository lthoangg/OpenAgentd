use super::*;
use appv3_tools::ignores::MAX_IGNORED_DIR_FILES;
use std::time::{Duration, Instant};

pub(super) fn git_ok(dir: &Path, args: &[&str]) {
    let o = std::process::Command::new("git").arg("-C").arg(dir).args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).output().unwrap();
    assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
}

/// A repo whose index is stale for `a.txt`: same content, newer mtime.
pub(super) fn repo_on_main() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    git_ok(d.path(), &["init", "-q", "-b", "main"]);
    // Git for Windows defaults to core.autocrlf=true, which would check files out as CRLF.
    git_ok(d.path(), &["config", "core.autocrlf", "false"]);
    std::fs::write(d.path().join("a.txt"), "a\n").unwrap();
    git_ok(d.path(), &["add", "a.txt"]);
    git_ok(d.path(), &["commit", "-qm", "init"]);
    d
}

pub(super) fn commit(dir: &Path, file: &str) {
    std::fs::write(dir.join(file), file).unwrap();
    git_ok(dir, &["add", file]);
    git_ok(dir, &["commit", "-qm", file]);
}

pub(super) fn ws_query(dir: &Path, extra: &str) -> Qs {
    Qs::parse(&format!("workspace={}{extra}", form_urlencoded::byte_serialize(dir.to_str().unwrap().as_bytes()).collect::<String>()))
}

fn listed(root: &Path) -> Vec<String> {
    list_files(root, None).0.iter().map(|f| f["path"].as_str().unwrap().to_string()).collect()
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

async fn stat_json(root: &Path, path: &str) -> ApiResult<Value> {
    let q = ws_query(root, &format!("&path={}", form_urlencoded::byte_serialize(path.as_bytes()).collect::<String>()));
    let res = stat_workspace_file(q).await?;
    Ok(serde_json::from_slice(&axum::body::to_bytes(res.into_body(), usize::MAX).await.unwrap()).unwrap())
}

#[tokio::test]
async fn stat_finds_a_file_the_listing_leaves_out() {
    let d = repo_on_main();
    ignored_tree(d.path());
    // `build/` is too big to list, yet a file cited inside it still opens.
    assert!(!listed(d.path()).contains(&"build/7.o".to_string()));
    let info = stat_json(d.path(), "build/7.o").await.unwrap();
    assert_eq!(info["path"], "build/7.o");
    assert_eq!(info["name"], "7.o");
    assert_eq!(info["size"], 1);
    assert_eq!(info["ignored"], true);
    assert_eq!(stat_json(d.path(), "a.txt").await.unwrap().get("ignored"), None);
}

#[tokio::test]
async fn stat_refuses_missing_files_and_paths_outside_the_workspace() {
    let d = repo_on_main();
    std::fs::create_dir_all(d.path().join("src")).unwrap();
    assert_eq!(stat_json(d.path(), "nope.txt").await.unwrap_err().status, axum::http::StatusCode::NOT_FOUND);
    assert_eq!(stat_json(d.path(), "src").await.unwrap_err().status, axum::http::StatusCode::NOT_FOUND);
    assert_eq!(stat_json(d.path(), "../outside.txt").await.unwrap_err().status, axum::http::StatusCode::BAD_REQUEST);
    assert_eq!(stat_json(d.path(), "/etc/hosts").await.unwrap_err().status, axum::http::StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn listing_answers_304_while_unchanged() {
    let d = repo_on_main();
    let first = with_etag(&HeaderMap::new(), list_workspace_files(ws_query(d.path(), "")).await.unwrap()).await;
    assert_eq!(first.status(), 200);
    let tag = first.headers()[axum::http::header::ETAG].clone();
    let mut h = HeaderMap::new();
    h.insert(axum::http::header::IF_NONE_MATCH, tag.clone());
    let again = with_etag(&h, list_workspace_files(ws_query(d.path(), "")).await.unwrap()).await;
    assert_eq!(again.status(), 304);
    assert!(axum::body::to_bytes(again.into_body(), usize::MAX).await.unwrap().is_empty());
    std::fs::write(d.path().join("new.txt"), "n").unwrap();
    // The first call started a watcher, so the listing may be reused
    // until its event for `new.txt` arrives.
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let changed = with_etag(&h, list_workspace_files(ws_query(d.path(), "")).await.unwrap()).await;
        if changed.status() == 200 {
            assert_ne!(changed.headers()[axum::http::header::ETAG], tag);
            break;
        }
        assert!(Instant::now() < deadline, "the listing never showed new.txt");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}
