//! The retention sweep: every few hours, prune each session's snapshot repo
//! to the snapshots its messages still name, within the age and size limits,
//! and remove the repos no session owns any more.

use std::collections::HashSet;
use std::sync::{LazyLock, Mutex};
use std::time::Duration;

use super::{local_size_bytes, prune, remove, snapshot_dir};

/// How long a repo no session owns stays untouched before it is removed.
const ORPHAN_IDLE: Duration = Duration::from_secs(7 * 24 * 3600);

/// `OPENAGENTD_SNAPSHOT_MAX_AGE_DAYS`; 0 keeps every age. Undo puts the
/// workspace back as it was before a prompt, so undoing one from a month ago
/// would also take back everything changed since.
const DEFAULT_MAX_AGE_DAYS: i64 = 30;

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

/// `(ordered_keep, protected)` snapshot hashes for a session (db-form id),
/// the messages' oldest first. The redo point, which no message names, is in
/// both: `protected` is what keeps it from the size cap, and it goes in front
/// because the cap takes the last entry for the newest message's snapshot.
///
/// With `max_age`, a snapshot no message of that age or younger names is left
/// out, except the newest one and the last prompt's (another agent's message
/// may come after it), so that prompt can always be undone. A session with an
/// undo staged keeps them all: its next undo or redo may need any.
pub async fn collect_keep_snapshots(pool: &appv3_db::DbPool, db_sid: &str, max_age: Option<Duration>) -> anyhow::Result<(Vec<String>, Vec<String>)> {
    // A snapshot several messages name is as new as the last of them.
    let mut marks: Vec<(String, String)> = Vec::new();
    for (hash, at) in appv3_db::snapshot_marks(pool, db_sid).await? {
        marks.retain(|(h, _)| *h != hash);
        marks.push((hash, at));
    }
    let session = appv3_db::get_session(pool, db_sid).await?;
    let anchor = session.as_ref().and_then(|s| s.redo_anchor());
    if let (Some(age), Some(session)) = (max_age, session.filter(|s| s.revert_message_id().is_none())) {
        let last_prompt = appv3_db::find_undo_target(pool, &session).await?.and_then(|m| m.snapshot());
        let newest = marks.last().map(|(hash, _)| hash.clone());
        let now = chrono::Utc::now();
        // A time that cannot be read is no reason to delete anything.
        let recent = |at: &str| appv3_db::codec::parse_dt(at).is_none_or(|at| (now - at).to_std().unwrap_or_default() <= age);
        marks.retain(|(hash, at)| Some(hash) == newest.as_ref() || Some(hash) == last_prompt.as_ref() || recent(at));
    }
    let mut ordered: Vec<String> = marks.into_iter().map(|(hash, _)| hash).collect();
    if let Some(a) = anchor.as_ref().filter(|a| !ordered.contains(a)) {
        ordered.insert(0, a.clone());
    }
    Ok((ordered, anchor.into_iter().collect()))
}

/// One sweep over every session → `(sessions, freed_bytes)`: drops what no
/// message names, what is older than `max_age`, and history past `max_bytes`.
pub async fn sweep_snapshots(pool: &appv3_db::DbPool, max_bytes: Option<u64>, max_age: Option<Duration>) -> anyhow::Result<(u64, u64)> {
    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM chat_sessions").fetch_all(pool).await?;
    let (mut sessions, mut freed) = (0u64, 0u64);
    for id in ids {
        let sid = appv3_db::codec::api_uuid(&id);
        let before = local_size_bytes(&sid).await;
        if before == 0 {
            continue;
        }
        let (ordered, protected) = match collect_keep_snapshots(pool, &id, max_age).await {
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

/// The session ids with a repo on disk, each with whether nothing touched it
/// for `idle`.
fn repos_on_disk(idle: Duration) -> Vec<(String, bool)> {
    let Some(Ok(entries)) = snapshot_dir("_").parent().map(std::fs::read_dir) else {
        return vec![];
    };
    entries
        .flatten()
        .filter_map(|e| {
            let sid = e.file_name().into_string().ok()?;
            let is_session = appv3_db::codec::parse_uuid(&sid).is_some_and(|u| u.hyphenated().to_string() == sid);
            let untouched = e.metadata().ok()?.modified().ok()?.elapsed().unwrap_or_default();
            is_session.then_some((sid, untouched >= idle))
        })
        .collect()
}

/// Remove the repos of sessions the database does not have, once untouched
/// for `idle` → `(removed, freed_bytes)`. The sweep over sessions never
/// sees these, so one left behind stayed for good.
///
/// A server started on another database but this state folder (a throw-away
/// run) knows few of the sessions here. When the database does not know most
/// of the repos it removes none, or it would delete another server's undo
/// history.
pub async fn remove_orphans(pool: &appv3_db::DbPool, idle: Duration) -> anyhow::Result<(u64, u64)> {
    // The folder is read before the database, so a session created in
    // between is not taken for an orphan.
    let repos = tokio::task::spawn_blocking(move || repos_on_disk(idle)).await?;
    let known: HashSet<String> = sqlx::query_scalar::<_, String>("SELECT id FROM chat_sessions").fetch_all(pool).await?.iter().map(|id| appv3_db::codec::api_uuid(id)).collect();
    let total = repos.len();
    let orphans: Vec<(String, bool)> = repos.into_iter().filter(|(sid, _)| !known.contains(sid)).collect();
    if orphans.len() * 2 > total {
        tracing::warn!("snapshot_orphans_kept unknown={} repos={}", orphans.len(), total);
        return Ok((0, 0));
    }
    let (mut removed, mut freed) = (0u64, 0u64);
    for (sid, _) in orphans.into_iter().filter(|(_, untouched)| *untouched) {
        let size = local_size_bytes(&sid).await;
        remove(&sid).await;
        if !snapshot_dir(&sid).exists() {
            removed += 1;
            freed += size;
        }
    }
    if removed > 0 {
        tracing::info!("snapshot_orphans_removed repos={} freed_bytes={}", removed, freed);
    }
    Ok((removed, freed))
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
    let max_age_days = int_env("OPENAGENTD_SNAPSHOT_MAX_AGE_DAYS", DEFAULT_MAX_AGE_DAYS, 0) as u64;
    let max_age = (max_age_days > 0).then(|| Duration::from_secs(max_age_days.saturating_mul(24 * 3600)));
    *slot = Some(tokio::spawn(async move {
        if delay > 0 {
            tokio::time::sleep(std::time::Duration::from_secs(delay)).await;
        }
        loop {
            if let Err(e) = sweep_snapshots(&pool, (max_bytes > 0).then_some(max_bytes), max_age).await {
                tracing::warn!("snapshot_maintenance_failed error={}", e);
            }
            if let Err(e) = remove_orphans(&pool, ORPHAN_IDLE).await {
                tracing::warn!("snapshot_orphans_failed error={}", e);
            }
            tokio::time::sleep(std::time::Duration::from_secs(hours * 3600)).await;
        }
    }));
    tracing::info!("snapshot_maintenance_started interval_h={} max_bytes={} max_age_days={}", hours, max_bytes, max_age_days);
}

/// `stop_snapshot_maintenance`.
pub fn stop_maintenance() {
    if let Some(h) = MAINTENANCE.lock().unwrap().take() {
        h.abort();
    }
}
