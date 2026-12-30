//! Every 16th snapshot of a session repacks its repo. That repack used to run
//! inside `track`, so the turn start or end that took the snapshot waited for
//! it (seconds on a large repo). It now runs after `track` returns, under the
//! same per-session lock.

use crate::common;

use appv3_agent::snapshot;
use std::path::Path;
use std::time::Duration;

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

/// `known` sessions in the database and `unknown` ids it never had, each
/// with a snapshot repo. The file is over 1 KiB because git reports a repo's
/// size in whole KiB, and on Windows it counts file bytes, not disk blocks.
async fn repos(pool: &appv3_db::DbPool, ws: &Path, known: usize, unknown: usize) -> (Vec<String>, Vec<String>) {
    std::fs::create_dir_all(ws).unwrap();
    std::fs::write(ws.join("asset.bin"), common::noise(8 * 1024, 1)).unwrap();
    let (mut owned, mut orphans) = (vec![], vec![]);
    for i in 0..known + unknown {
        let id = uuid::Uuid::now_v7();
        if i < known {
            appv3_db::create_session(pool, appv3_db::NewSession { id: Some(id), workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
            owned.push(id.to_string());
        } else {
            orphans.push(id.to_string());
        }
        snapshot::track(&id.to_string(), ws).await.expect("snapshot taken");
    }
    (owned, orphans)
}

fn on_disk(sids: &[String]) -> usize {
    sids.iter().filter(|s| snapshot::snapshot_dir(s).exists()).count()
}

#[tokio::test]
async fn a_repo_no_session_owns_is_removed_once_idle() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
    if !snapshot::is_available() {
        return;
    }
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let (owned, orphans) = repos(&pool, &root.join("proj"), 2, 1).await;
    let stray = snapshot::snapshot_dir("not-a-session");
    std::fs::create_dir_all(&stray).unwrap();

    snapshot::retention::remove_orphans(&pool, Duration::from_secs(3600)).await.unwrap();
    assert_eq!(on_disk(&orphans), 1, "a repo touched within the idle time was removed");

    let (removed, freed) = snapshot::retention::remove_orphans(&pool, Duration::ZERO).await.unwrap();
    assert_eq!((removed, on_disk(&orphans)), (1, 0));
    assert!(freed > 0);
    assert_eq!(on_disk(&owned), 2, "a live session lost its undo history");
    assert!(stray.exists(), "a folder that is not a session's was removed");
}

/// A server run on another database but this state folder knows almost none
/// of the sessions here: their repos are not its to delete.
#[tokio::test]
async fn a_database_that_does_not_know_most_repos_removes_none() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
    if !snapshot::is_available() {
        return;
    }
    let pool = appv3_db::create_pool(root.join("other.db")).await.unwrap();
    let (_, foreign) = repos(&pool, &root.join("proj"), 1, 2).await;

    let (removed, _) = snapshot::retention::remove_orphans(&pool, Duration::ZERO).await.unwrap();

    assert_eq!((removed, on_disk(&foreign)), (0, 2));
}

/// A snapshot's age is that of the newest message naming it. The newest
/// snapshot and the last prompt's stay whatever their age.
#[tokio::test]
async fn the_age_limit_counts_from_the_last_message_that_names_a_snapshot() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let id = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: "/w".into(), ..Default::default() }).await.unwrap();
    let save = |snap: &'static str, days: i64, from_agent: bool| {
        let pool = pool.clone();
        async move {
            let mut extra = serde_json::json!({"snapshot": snap});
            if from_agent {
                extra["from_agent"] = "helper".into();
            }
            let message = appv3_db::NewMessage { extra: extra.as_object().cloned(), ..appv3_db::NewMessage::user("go") };
            let row = appv3_db::save_message(&pool, &id.to_string(), message).await.unwrap();
            let at = appv3_db::codec::dt_db(&(chrono::Utc::now() - chrono::Duration::days(days)));
            sqlx::query("UPDATE session_messages SET created_at = ? WHERE id = ?").bind(at).bind(row.id).execute(&pool).await.unwrap();
        }
    };
    let kept = |days: Option<u64>| {
        let pool = pool.clone();
        async move {
            let age = days.map(|d| Duration::from_secs(d * 24 * 3600));
            snapshot::retention::collect_keep_snapshots(&pool, &appv3_db::codec::db_id(&id.to_string()), age).await.unwrap().0
        }
    };
    for (snap, days) in [("reused", 90), ("old", 80), ("reused", 10), ("prompt", 9)] {
        save(snap, days, false).await;
    }
    save("agents", 8, true).await;
    save("agents-newest", 7, true).await;

    assert_eq!(kept(None).await, ["old", "reused", "prompt", "agents", "agents-newest"]);
    assert_eq!(kept(Some(30)).await, ["reused", "prompt", "agents", "agents-newest"]);
    assert_eq!(kept(Some(1)).await, ["prompt", "agents-newest"]);
}
