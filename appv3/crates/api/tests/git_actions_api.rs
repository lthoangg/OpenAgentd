//! The workspace's destructive git actions through the router
//! (`POST /api/agent/workspace/git/…`): what they do to the work tree and
//! the answer's shape, and the refusals (missing fields, a path outside
//! the workspace, a folder that is not a repository, no commits).

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use axum::http::StatusCode;
use axum::Router;
use serde_json::{json, Value};

fn git(dir: &std::path::Path, args: &[&str]) -> String {
    let o = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
    String::from_utf8_lossy(&o.stdout).trim().to_string()
}

/// A repository with one commit on `main` and git identities set, so the
/// actions that commit (revert) can run.
fn repo() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    git(d.path(), &["init", "-q", "-b", "main"]);
    // Git for Windows defaults to core.autocrlf=true, which would check files out as CRLF.
    for (k, v) in [("user.name", "t"), ("user.email", "t@t"), ("commit.gpgsign", "false"), ("core.autocrlf", "false")] {
        git(d.path(), &["config", k, v]);
    }
    std::fs::write(d.path().join("a.txt"), "a\n").unwrap();
    git(d.path(), &["add", "a.txt"]);
    git(d.path(), &["commit", "-qm", "init"]);
    d
}

async fn post(app: &Router, uri: &str, body: Value) -> (StatusCode, Value) {
    local_app::call(app, "POST", uri, Some(body)).await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn git_actions_answer_through_the_router() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());

    // Discard: a tracked file goes back to HEAD, and the answer echoes the
    // request.
    let d = repo();
    let ws = d.path().display().to_string();
    std::fs::write(d.path().join("a.txt"), "changed\n").unwrap();
    let (st, v) = post(&app, "/api/agent/workspace/git/discard", json!({"workspace": ws, "path": "a.txt", "status": "M"})).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v, json!({"workspace": ws, "path": "a.txt", "status": "M"}));
    assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "a\n");

    // Refusals: an empty workspace, a missing field, a path outside the
    // workspace, and a folder that is not a repository.
    let (st, v) = post(&app, "/api/agent/workspace/git/discard", json!({"workspace": "", "path": "a.txt", "status": "M"})).await;
    assert_eq!((st.as_u16(), v["detail"].clone()), (400, json!("workspace and path are required.")), "{v}");
    let (st, _) = post(&app, "/api/agent/workspace/git/discard", json!({"workspace": ws, "path": "a.txt"})).await;
    assert_eq!(st, 422);
    let (st, v) = post(&app, "/api/agent/workspace/git/discard", json!({"workspace": ws, "path": "../x", "status": "M"})).await;
    assert_eq!((st.as_u16(), v["detail"].clone()), (400, json!("Invalid file path.")), "{v}");
    let plain = root.path().join("plain");
    std::fs::create_dir_all(&plain).unwrap();
    let (st, v) = post(&app, "/api/agent/workspace/git/discard", json!({"workspace": plain.display().to_string(), "path": "a.txt", "status": "M"})).await;
    assert_eq!((st.as_u16(), v["detail"].clone()), (400, json!("Not a git repository.")), "{v}");

    // Undo: the newest commit goes back, its files stay.
    std::fs::write(d.path().join("b.txt"), "b\n").unwrap();
    git(d.path(), &["add", "b.txt"]);
    git(d.path(), &["commit", "-qm", "second"]);
    let (st, v) = post(&app, "/api/agent/workspace/git/undo", json!({"workspace": ws})).await;
    assert_eq!((st.as_u16(), v.clone()), (200, json!({"workspace": ws, "success": true})), "{v}");
    assert_eq!(git(d.path(), &["log", "-1", "--format=%s"]), "init");
    assert!(d.path().join("b.txt").exists(), "a soft reset keeps the files");

    // Undo refusals: an empty workspace, and a repository with no commits.
    let (st, v) = post(&app, "/api/agent/workspace/git/undo", json!({"workspace": ""})).await;
    assert_eq!((st.as_u16(), v["detail"].clone()), (400, json!("workspace is required.")), "{v}");
    let empty = tempfile::tempdir().unwrap();
    git(empty.path(), &["init", "-q"]);
    let (st, v) = post(&app, "/api/agent/workspace/git/undo", json!({"workspace": empty.path().display().to_string()})).await;
    assert_eq!((st.as_u16(), v["detail"].clone()), (400, json!("No commits to undo.")), "{v}");

    // Revert: a reverting commit lands, and the answer carries the sha.
    let d2 = repo();
    let ws2 = d2.path().display().to_string();
    std::fs::write(d2.path().join("b.txt"), "b\n").unwrap();
    git(d2.path(), &["add", "b.txt"]);
    git(d2.path(), &["commit", "-qm", "second"]);
    let sha = git(d2.path(), &["rev-parse", "HEAD"]);
    let (st, v) = post(&app, "/api/agent/workspace/git/revert", json!({"workspace": ws2, "sha": sha})).await;
    assert_eq!(st, 200, "{v}");
    assert_eq!(v, json!({"workspace": ws2, "sha": sha, "success": true}));
    assert_eq!(git(d2.path(), &["log", "-1", "--format=%s"]), "Revert \"second\"");
    assert!(!d2.path().join("b.txt").exists(), "the revert removed the commit's file");

    // Revert refusals: a bad sha, and a missing sha.
    let (st, v) = post(&app, "/api/agent/workspace/git/revert", json!({"workspace": ws2, "sha": "xyz"})).await;
    assert_eq!((st.as_u16(), v["detail"].clone()), (422, json!("Invalid commit SHA format.")), "{v}");
    let (st, v) = post(&app, "/api/agent/workspace/git/revert", json!({"workspace": ws2})).await;
    assert_eq!(st, 422, "{v}");
}
