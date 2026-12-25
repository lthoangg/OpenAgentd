//! Deleting a session with everything it left: rows, uploads, snapshots,
//! subagents and background commands.

use appv3_db::{self as db, DbPool};
use std::collections::HashSet;

/// Deletes a session with everything it left (rows, uploads, snapshots,
/// subagents, background commands), as `DELETE /sessions/{id}` does;
/// `false` when there is no such session. `agentd run --ephemeral` uses it
/// when it runs the agent in its own process.
pub async fn delete_session(pool: &DbPool, session_id: &str) -> anyhow::Result<bool> {
    if db::get_session(pool, session_id).await?.is_none() {
        return Ok(false);
    }
    let tree = db::session_descendants(pool, session_id).await?;
    let ids: HashSet<String> = tree.iter().map(|(id, _)| db::codec::api_uuid(id)).collect();
    // Its scheduled tasks go first, so none starts it again.
    crate::scheduler::remove_for_deleted_sessions(pool, &ids).await?;
    for sid in &ids {
        // Its delegates stop with it, before it does, so none reports to it
        // and starts it again; their links go with its row.
        crate::delegation::stop_all(pool, sid).await;
    }
    crate::manager::stop_for_deleted_sessions(&ids).await;
    for sid in &ids {
        crate::side_question::stop_session(sid);
        // Its background commands end with it, before their logs go.
        crate::background_commands::stop_for_deleted_session(sid).await;
        // Its browser pages stop running out of sight, unless another session uses them.
        crate::tools::preview::release_session(sid);
    }
    let pages = crate::mcp_apps::pages_of(pool, &ids.iter().cloned().collect::<Vec<_>>()).await;
    db::delete_session_rows(pool, session_id).await?;
    if !pages.is_empty() {
        crate::mcp_apps::remove_unused_pages(pool, Some(pages)).await;
    }
    let s = appv3_core::settings::settings();
    for sid in &ids {
        crate::store().clear(sid);
        crate::mcp_apps::forget_session(sid);
        crate::snapshot::remove(sid).await;
        let uploads = s.uploads_dir(sid);
        let artifacts = s.data_dir.join("sessions").join(sid);
        let sid2 = sid.clone();
        tokio::task::spawn_blocking(move || {
            for (p, label) in [(uploads, "uploads_dir"), (artifacts, "session_metadata")] {
                if p.exists() {
                    match std::fs::remove_dir_all(&p) {
                        Ok(()) => tracing::info!("{}_deleted session_id={}", label, sid2),
                        Err(e) => tracing::error!("session_path_cleanup_failed path={} label={} error={}", p.display(), label, e),
                    }
                }
            }
        })
        .await
        .expect("blocking task panicked");
    }
    tracing::info!("session_deleted session_id={}", session_id);
    Ok(true)
}
