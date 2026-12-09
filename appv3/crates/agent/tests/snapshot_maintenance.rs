//! Every 16th snapshot of a session repacks its repo. That repack used to run
//! inside `track`, so the turn start or end that took the snapshot waited for
//! it (seconds on a large repo). It now runs after `track` returns, under the
//! same per-session lock.

use crate::common;

use appv3_agent::snapshot;
use std::path::Path;

fn loose_objects(gitdir: &Path) -> usize {
    let Ok(rd) = std::fs::read_dir(gitdir.join("objects")) else {
        return 0;
    };
    rd.flatten().filter(|e| e.file_name().len() == 2).map(|e| std::fs::read_dir(e.path()).map(|d| d.count()).unwrap_or(0)).sum()
}

fn packs(gitdir: &Path) -> usize {
    std::fs::read_dir(gitdir.join("objects/pack")).map(|d| d.flatten().filter(|e| e.path().extension().is_some_and(|x| x == "pack")).count()).unwrap_or(0)
}

async fn track_sixteen(sid: &str, ws: &Path) {
    for i in 0..16 {
        std::fs::write(ws.join("notes.txt"), format!("turn {i}")).unwrap();
        snapshot::track(sid, ws).await.expect("snapshot taken");
    }
}

// One thread: a task `track` spawns cannot run until this test awaits, so
// what the repo looks like when `track` returns is what the turn waited for.
#[tokio::test(flavor = "current_thread")]
async fn the_snapshot_that_triggers_a_repack_returns_before_it_runs() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
    if !snapshot::is_available() {
        return;
    }
    let ws = root.join("proj");
    std::fs::create_dir_all(&ws).unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    track_sixteen(&sid, &ws).await;
    let gitdir = snapshot::snapshot_dir(&sid);
    assert!(loose_objects(&gitdir) > 0, "the 16th snapshot waited for the repack");

    snapshot::maintenance_settled(&sid).await;

    assert_eq!(loose_objects(&gitdir), 0, "the repack after the 16th snapshot did not run");
    assert!(packs(&gitdir) >= 1);
    std::fs::write(ws.join("notes.txt"), "later").unwrap();
    assert!(snapshot::track(&sid, &ws).await.is_some(), "the repo takes snapshots after the repack");
}

/// Deleting the session while its repack waits leaves nothing behind: the
/// repack is cancelled, not run against a deleted or re-created repo.
#[tokio::test(flavor = "current_thread")]
async fn removing_the_session_cancels_a_pending_repack() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
    if !snapshot::is_available() {
        return;
    }
    let ws = root.join("proj");
    std::fs::create_dir_all(&ws).unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    track_sixteen(&sid, &ws).await;
    snapshot::remove(&sid).await;
    snapshot::maintenance_settled(&sid).await;
    assert!(!snapshot::snapshot_dir(&sid).exists());
}
