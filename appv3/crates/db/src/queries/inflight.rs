//! `inflight_turns` — sessions whose turn is running (v3 only, revision
//! 00000029).
//!
//! A turn writes its row when it starts and deletes it when it ends. The
//! server stopping (SIGTERM, a crash, the desktop killing its sidecar)
//! leaves the row behind, so the next start knows which turns to continue.
//! `status` says whether the turn was still running when that happened or
//! had already ended (00000036); `agent::restart_resume` is the only writer
//! and decides every move, these queries only read and write the columns.

use crate::codec::{db_id, now_db};
use crate::pool::DbPool;
use anyhow::Result;

#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct InflightTurn {
    pub session_id: String,
    pub started_at: String,
    /// How many times a restart has already continued this turn.
    pub restart_resumes: i64,
    /// `running`, or how the turn ended (`completed`, `failed`, `stopped`).
    pub status: String,
}

const COLUMNS: &str = "session_id, started_at, restart_resumes, status";

/// The row of `session_id`, if its turn is marked.
pub async fn get_inflight_turn(pool: &DbPool, session_id: &str) -> Result<Option<InflightTurn>> {
    let sql = format!("SELECT {COLUMNS} FROM inflight_turns WHERE session_id = ?");
    Ok(sqlx::query_as::<_, InflightTurn>(sqlx::AssertSqlSafe(&*sql)).bind(db_id(session_id)).fetch_optional(pool).await?)
}

/// Mark `session_id` when it has no row: `false` when one exists (someone
/// else marked it first).
pub async fn insert_inflight_turn(pool: &DbPool, session_id: &str, status: &str, restart_resumes: i64) -> Result<bool> {
    let done = sqlx::query("INSERT INTO inflight_turns (session_id, started_at, restart_resumes, status) VALUES (?, ?, ?, ?) ON CONFLICT(session_id) DO NOTHING")
        .bind(db_id(session_id))
        .bind(now_db())
        .bind(restart_resumes)
        .bind(status)
        .execute(pool)
        .await?;
    Ok(done.rows_affected() == 1)
}

/// Rewrite the row of `session_id` only while it still reads `from_status`
/// and `from_resumes`: `false` when another writer moved it first.
/// `restarted_clock`: a new turn, so `started_at` is now.
pub async fn update_inflight_turn_if(pool: &DbPool, session_id: &str, from: (&str, i64), to: (&str, i64), restarted_clock: bool) -> Result<bool> {
    let started = restarted_clock.then(now_db);
    let done =
        sqlx::query("UPDATE inflight_turns SET status = ?, restart_resumes = ?, started_at = COALESCE(?, started_at) WHERE session_id = ? AND status = ? AND restart_resumes = ?")
            .bind(to.0)
            .bind(to.1)
            .bind(started)
            .bind(db_id(session_id))
            .bind(from.0)
            .bind(from.1)
            .execute(pool)
            .await?;
    Ok(done.rows_affected() == 1)
}

/// The turn of `session_id` ended (completed, failed, stopped, or parked
/// on a question).
pub async fn clear_turn_in_flight(pool: &DbPool, session_id: &str) -> Result<()> {
    sqlx::query("DELETE FROM inflight_turns WHERE session_id = ?").bind(db_id(session_id)).execute(pool).await?;
    Ok(())
}

/// Every turn a previous server process left running, oldest first.
pub async fn list_inflight_turns(pool: &DbPool) -> Result<Vec<InflightTurn>> {
    let sql = format!("SELECT {COLUMNS} FROM inflight_turns ORDER BY started_at");
    Ok(sqlx::query_as::<_, InflightTurn>(sqlx::AssertSqlSafe(&*sql)).fetch_all(pool).await?)
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn pool() -> (tempfile::TempDir, DbPool) {
        let dir = tempfile::tempdir().unwrap();
        let pool = crate::create_pool(dir.path().join("t.db")).await.unwrap();
        (dir, pool)
    }

    const SID: &str = "0190f2a8-7c1e-7d3a-9b2c-111111111111";

    #[tokio::test]
    async fn a_marked_turn_is_listed_until_it_is_cleared() {
        let (_d, pool) = pool().await;
        assert!(insert_inflight_turn(&pool, SID, "running", 0).await.unwrap());
        assert!(!insert_inflight_turn(&pool, SID, "running", 0).await.unwrap(), "a second mark finds the row");
        let rows = list_inflight_turns(&pool).await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].session_id.as_str(), rows[0].restart_resumes, rows[0].status.as_str()), (db_id(SID).as_str(), 0, "running"));
        clear_turn_in_flight(&pool, SID).await.unwrap();
        assert!(list_inflight_turns(&pool).await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_update_applies_only_to_the_row_it_read() {
        let (_d, pool) = pool().await;
        insert_inflight_turn(&pool, SID, "running", 0).await.unwrap();
        assert!(update_inflight_turn_if(&pool, SID, ("running", 0), ("running", 1), false).await.unwrap());
        assert!(!update_inflight_turn_if(&pool, SID, ("running", 0), ("completed", 0), false).await.unwrap(), "the count moved meanwhile");
        assert!(update_inflight_turn_if(&pool, SID, ("running", 1), ("completed", 1), false).await.unwrap());
        assert_eq!(get_inflight_turn(&pool, SID).await.unwrap().unwrap().status, "completed");
    }

    #[tokio::test]
    async fn the_database_refuses_a_status_nobody_writes() {
        let (_d, pool) = pool().await;
        assert!(insert_inflight_turn(&pool, SID, "parked", 0).await.is_err());
    }

    #[test]
    fn the_statuses_are_the_ones_the_migration_lists() {
        assert_eq!(crate::migrations::status_values("inflight_turns"), ["running", "completed", "failed", "stopped"]);
    }
}
