//! The snapshot size cap bounds a session's undo history, not the workspace
//! itself. A workspace whose current state alone is larger than the cap used
//! to lose every undo point on each sweep and still stay over the cap.

use crate::common;

use appv3_agent::snapshot;
use std::path::Path;

/// Incompressible bytes, so pack sizes follow file sizes.
fn noise(len: usize, seed: u64) -> Vec<u8> {
    let mut x = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    (0..len)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 24) as u8
        })
        .collect()
}

fn snapshot_refs(session_id: &str) -> Vec<String> {
    let out = std::process::Command::new("git")
        .args(["--git-dir", &snapshot::snapshot_dir(session_id).display().to_string(), "for-each-ref", "--format=%(refname:lstrip=3)", "refs/openagentd/snapshots"])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout).lines().map(String::from).collect()
}

async fn track(sid: &str, ws: &Path) -> String {
    snapshot::track(sid, ws).await.expect("snapshot taken")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_cap_bounds_history_not_the_workspace() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
    if !snapshot::is_available() {
        return;
    }
    let cap = 512 * 1024;

    // A workspace bigger than the cap: its undo points survive the sweep.
    let ws = root.join("big");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("asset.bin"), noise(1_500_000, 1)).unwrap();
    std::fs::write(ws.join("notes.txt"), "one").unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    let t1 = track(&sid, &ws).await;
    std::fs::write(ws.join("notes.txt"), "two").unwrap();
    let t2 = track(&sid, &ws).await;
    snapshot::prune(&sid, &[t1.clone(), t2.clone()], Some(cap), &[]).await;
    let mut kept = snapshot_refs(&sid);
    kept.sort();
    let mut both = vec![t1, t2];
    both.sort();
    assert_eq!(kept, both, "undo points dropped though only the workspace exceeds the cap");

    // History past the cap is still trimmed, oldest first; the newest stays.
    let ws = root.join("churn");
    std::fs::create_dir_all(&ws).unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    let mut trees = vec![];
    for seed in 10..13 {
        std::fs::write(ws.join("asset.bin"), noise(400_000, seed)).unwrap();
        trees.push(track(&sid, &ws).await);
    }
    snapshot::prune(&sid, &trees, Some(cap), &[]).await;
    let kept = snapshot_refs(&sid);
    assert!(!kept.contains(&trees[0]), "the oldest undo point outlived a history over the cap");
    assert!(kept.contains(&trees[2]), "the newest undo point was dropped");
}
