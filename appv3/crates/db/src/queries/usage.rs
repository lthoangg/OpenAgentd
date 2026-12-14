//! Lookups the Usage page joins with span data: who started each session,
//! and which repository each checkout belongs to.

use crate::pool::DbPool;
use anyhow::Result;

/// `(id, parent_session_id)` of every session an agent started.
pub async fn session_parents(pool: &DbPool) -> Result<Vec<(String, String)>> {
    Ok(sqlx::query_as::<_, (String, String)>("SELECT id, parent_session_id FROM chat_sessions WHERE parent_session_id IS NOT NULL").fetch_all(pool).await?)
}

/// `(path, source_path, removed)` of every worktree and subfolder filed
/// under a repository, removed ones included: their past spend still
/// belongs to the repository.
pub async fn checkout_repositories(pool: &DbPool) -> Result<Vec<(String, String, bool)>> {
    Ok(sqlx::query_as::<_, (String, String, bool)>(
        "SELECT path, source_path, deleted_at IS NOT NULL FROM coding_workspaces WHERE source_path IS NOT NULL AND kind IN ('worktree', 'folder')",
    )
    .fetch_all(pool)
    .await?)
}
