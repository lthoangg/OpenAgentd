//! The retention sweep: every few hours, prune each session's snapshot repo
//! to the snapshots its messages still name, within the size cap.

use std::sync::{LazyLock, Mutex};

use super::{local_size_bytes, prune};

fn int_env(name: &str, default: i64, min: i64) -> i64 {
    match appv3_core::settings::env_var(name) {
        None => default,
        Some(v) => v.trim().parse::<i64>().map(|x| x.max(min)).unwrap_or(default),
    }
}

fn maintenance_enabled() -> bool {
    match appv3_core::settings::env_var("OPENAGENTD_SNAPSHOT_MAINTENANCE_ENABLED") {
        None => true,
        Some(v) => matches!(v.trim().to_lowercase().as_str(), "1" | "true" | "yes" | "on"),
    }
}

/// `(ordered_keep, protected)` snapshot hashes for a session (db-form id).
pub async fn collect_keep_snapshots(pool: &appv3_db::DbPool, db_sid: &str) -> anyhow::Result<(Vec<String>, Vec<String>)> {
    let mut ordered: Vec<String> = Vec::new();
    for s in appv3_db::snapshot_marks(pool, db_sid).await? {
        if !ordered.contains(&s) {
            ordered.push(s);
        }
    }
    let anchor = appv3_db::get_session(pool, db_sid).await?.and_then(|s| s.redo_anchor());
    Ok((ordered, anchor.into_iter().collect()))
}

/// One sweep over every session → `(sessions, freed_bytes)`.
pub async fn sweep_snapshots(pool: &appv3_db::DbPool, max_bytes: Option<u64>) -> anyhow::Result<(u64, u64)> {
    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM chat_sessions").fetch_all(pool).await?;
    let (mut sessions, mut freed) = (0u64, 0u64);
    for id in ids {
        let sid = appv3_db::codec::api_uuid(&id);
        let before = local_size_bytes(&sid).await;
        if before == 0 {
            continue;
        }
        let (ordered, protected) = match collect_keep_snapshots(pool, &id).await {
            Ok(x) => x,
            Err(e) => {
                tracing::warn!("snapshot_maintenance_session_failed session_id={} error={}", sid, e);
                continue;
            }
        };
        prune(&sid, &ordered, max_bytes, &protected).await;
        sessions += 1;
        let after = local_size_bytes(&sid).await;
        if after < before {
            freed += before - after;
        }
    }
    tracing::info!("snapshot_maintenance_swept sessions={} freed_bytes={}", sessions, freed);
    Ok((sessions, freed))
}

static MAINTENANCE: LazyLock<Mutex<Option<tokio::task::JoinHandle<()>>>> = LazyLock::new(Default::default);

/// `start_snapshot_maintenance` — idempotent background sweeper.
pub fn start_maintenance(pool: appv3_db::DbPool) {
    if !maintenance_enabled() {
        tracing::info!("snapshot_maintenance_disabled");
        return;
    }
    let mut slot = MAINTENANCE.lock().unwrap();
    if slot.as_ref().is_some_and(|h| !h.is_finished()) {
        return;
    }
    let hours = int_env("OPENAGENTD_SNAPSHOT_MAINTENANCE_INTERVAL_HOURS", 6, 1) as u64;
    let delay = int_env("OPENAGENTD_SNAPSHOT_MAINTENANCE_START_DELAY_SECONDS", 60, 0) as u64;
    let max_bytes = int_env("OPENAGENTD_SNAPSHOT_MAX_BYTES", 256 * 1024 * 1024, 0) as u64;
    *slot = Some(tokio::spawn(async move {
        if delay > 0 {
            tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
        }
        loop {
            if let Err(e) = sweep_snapshots(&pool, (max_bytes > 0).then_some(max_bytes)).await {
                tracing::warn!("snapshot_maintenance_failed error={}", e);
            }
            tokio::time::sleep(std::time::Duration::from_secs(hours * 3600)).await;
        }
    }));
    tracing::info!("snapshot_maintenance_started interval_h={} max_bytes={}", hours, max_bytes);
}

/// `stop_snapshot_maintenance`.
pub fn stop_maintenance() {
    if let Some(h) = MAINTENANCE.lock().unwrap().take() {
        h.abort();
    }
}
