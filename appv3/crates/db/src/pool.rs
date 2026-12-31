use anyhow::Result;
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteSynchronous};
use sqlx::{Connection, SqlitePool};
use std::future::Future;
use std::path::Path;
use std::str::FromStr;

pub type DbPool = SqlitePool;

/// Open (creating if needed) the OpenAgentd SQLite database.
///
/// Connection pragmas: WAL, NORMAL sync, FK enforcement, 5 s busy handler,
/// bounded WAL, in-memory temp store, 256 MiB mmap.
///
/// `":memory:"` yields a single-connection pool: every SQLite in-memory
/// connection is a separate database, so a multi-connection pool would
/// scatter reads and writes across unrelated empty databases.
pub async fn create_pool(db_path: impl AsRef<Path>) -> Result<DbPool> {
    disable_sqlite_memstatus();
    let path_str = db_path.as_ref().to_string_lossy().to_string();
    let in_memory = path_str.starts_with(":memory:");

    if !in_memory {
        if let Some(parent) = db_path.as_ref().parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)?;
            }
        }
    }

    let connection_string = if in_memory { "sqlite::memory:".to_string() } else { format!("sqlite://{}", path_str) };

    let mut opts = SqliteConnectOptions::from_str(&connection_string)?
        .create_if_missing(true)
        .synchronous(SqliteSynchronous::Normal)
        .foreign_keys(true)
        .busy_timeout(std::time::Duration::from_secs(5))
        .pragma("journal_size_limit", "67108864")
        .pragma("temp_store", "MEMORY")
        .pragma("mmap_size", "268435456");
    if !in_memory {
        opts = opts.journal_mode(SqliteJournalMode::Wal);
    }

    let prepared = if in_memory { None } else { Some(crate::migrations::prepare(&opts).await?) };
    let pool = pool_options(in_memory).connect_with(opts).await?;

    crate::migrations::run_migrations(&pool, prepared).await?;

    Ok(pool)
}

/// The database at `db_path` for a short command beside a running server:
/// never created and never migrated (another version may be using it).
/// `None` when there is no database yet.
pub async fn open_existing(db_path: &Path) -> Result<Option<DbPool>> {
    if !db_path.is_file() {
        return Ok(None);
    }
    disable_sqlite_memstatus();
    let opts = SqliteConnectOptions::new().filename(db_path).foreign_keys(true).busy_timeout(std::time::Duration::from_secs(5));
    let pool = pool_options(false).max_connections(1).connect_with(opts).await?;
    crate::migrations::join_at_head(db_path, &mut *pool.acquire().await?).await?;
    Ok(Some(pool))
}

/// The pool settings [`create_pool`] uses.
fn pool_options(in_memory: bool) -> SqlitePoolOptions {
    let (max, min) = if in_memory { (1, 1) } else { (16, 1) };
    // sqlx's network-database defaults cost SQLite for nothing: a ping round
    // trip to the connection's worker thread on every acquire, and recycling
    // connections every 30 minutes, which throws away their page cache. The
    // single in-memory connection *is* the database, so it is never reaped.
    let idle_timeout = if in_memory { None } else { Some(std::time::Duration::from_secs(600)) };
    let opts = SqlitePoolOptions::new()
        .max_connections(max)
        .min_connections(min)
        .acquire_timeout(std::time::Duration::from_secs(10))
        .test_before_acquire(false)
        .max_lifetime(None)
        .idle_timeout(idle_timeout);
    // Session search matches case and accents through `fold_contains`; every
    // connection, in-memory included, gets it as it opens.
    let opts = opts.after_connect(|conn, _meta| Box::pin(async move { crate::fold::register(conn).await }));
    // Closing the single in-memory connection would drop the database itself.
    if in_memory {
        return opts;
    }
    opts.after_release(|conn, _meta| {
        Box::pin(async move {
            if !conn.is_in_transaction() {
                return Ok(true);
            }
            // A dropped transaction queues its ROLLBACK; the ping runs after it.
            conn.ping().await?;
            if conn.is_in_transaction() {
                // The ROLLBACK failed (SQLite had already rolled back, as on a
                // full disk) and sqlx still counts a transaction: every later
                // `BEGIN IMMEDIATE` on this connection would fail. Close it;
                // the pool opens a fresh one.
                tracing::warn!("db_connection_discarded_stuck_transaction");
                return Ok(false);
            }
            Ok(true)
        })
    })
}

/// Turn off SQLite's global allocation statistics before the library
/// initialises. With `SQLITE_DEFAULT_MEMSTATUS=1` (the bundled default) every
/// `sqlite3_malloc`/`free` takes one process-wide mutex; sqlx frees row values
/// from whichever tokio worker drops the row, so concurrent large reads
/// (session history) serialise on that mutex. Behaviour is otherwise unchanged
/// (`sqlite3_memory_used` just reports 0). Must run before the first
/// connection; later calls are no-ops (`SQLITE_MISUSE`, ignored).
#[allow(unsafe_code)]
fn disable_sqlite_memstatus() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    // SAFETY: `sqlite3_config` before any connection opens is the documented
    // use; called after, it returns SQLITE_MISUSE and changes nothing.
    ONCE.call_once(|| unsafe {
        let rc = libsqlite3_sys::sqlite3_config(libsqlite3_sys::SQLITE_CONFIG_MEMSTATUS, 0 as std::os::raw::c_int);
        if rc != libsqlite3_sys::SQLITE_OK {
            tracing::debug!("sqlite_memstatus_config_skipped rc={}", rc);
        }
    });
}

/// Optimize and close the database; called on graceful shutdown.
pub async fn close_pool(pool: &DbPool) {
    if let Ok(mut conn) = pool.acquire().await {
        crate::migrations::optimize(&mut conn).await;
    }
    pool.close().await;
}

/// How often [`retry_while_locked`] tries again. Each try has already waited
/// for the busy timeout, so this is about a minute.
const LOCKED_RETRIES: usize = 10;

/// Run `write` again while another process holds the database, for a write
/// nobody would repeat. `write` must leave nothing behind when it fails.
pub async fn retry_while_locked<T, F: Future<Output = Result<T>>>(mut write: impl FnMut() -> F) -> Result<T> {
    for attempt in 1..=LOCKED_RETRIES {
        match write().await {
            Err(e) if is_locked(&e) => tracing::warn!("db_write_locked_retrying attempt={} error={}", attempt, e),
            done => return done,
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    write().await
}

/// `SQLITE_BUSY` or one of its extended codes, which carry it in the low byte.
fn is_locked(e: &anyhow::Error) -> bool {
    let code = e.downcast_ref::<sqlx::Error>().and_then(|e| e.as_database_error()).and_then(|e| e.code());
    code.and_then(|c| c.parse::<i32>().ok()).is_some_and(|c| c & 0xff == libsqlite3_sys::SQLITE_BUSY)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn connections_are_kept_and_not_pinged() {
        let dir = tempfile::tempdir().unwrap();
        let file = create_pool(dir.path().join("t.db")).await.unwrap();
        let opts = file.options();
        assert!(!opts.get_test_before_acquire(), "a ping per acquire buys nothing on SQLite");
        assert_eq!(opts.get_max_lifetime(), None, "recycling drops each connection's page cache");

        // The single in-memory connection *is* the database: never reap it.
        let mem = create_pool(":memory:").await.unwrap();
        assert_eq!(mem.options().get_idle_timeout(), None);
        assert_eq!(mem.options().get_max_lifetime(), None);
    }

    /// A command beside a running server of another version must not migrate
    /// the database under it.
    #[tokio::test]
    async fn an_existing_database_is_opened_only_at_this_builds_schema() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.db");
        assert!(open_existing(&path).await.unwrap().is_none());
        assert!(!path.exists(), "a missing database is not created");

        let server = create_pool(&path).await.unwrap();
        assert!(open_existing(&path).await.unwrap().is_some(), "beside the server that has it open");
        sqlx::query("UPDATE alembic_version SET version_num = '00000044'").execute(&server).await.unwrap();
        assert!(open_existing(&path).await.unwrap_err().to_string().contains("another version"));
        let v: String = sqlx::query_scalar("SELECT version_num FROM alembic_version").fetch_one(&server).await.unwrap();
        assert_eq!(v, "00000044");
    }

    /// Several `agentd run` started beside a server while something read the
    /// database: each start held the write lock until its checkpoint gave up
    /// on the reader, and the server's saves failed with "database is locked".
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_process_that_starts_or_stops_does_not_hold_up_another_ones_writes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.db");
        let server = create_pool(&path).await.unwrap();
        sqlx::query("CREATE TABLE t (v INTEGER)").execute(&server).await.unwrap();
        let mut reader = server.begin().await.unwrap();
        let _: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM t").fetch_one(&mut *reader).await.unwrap();
        // Newer than what the reader sees, so the log cannot be emptied.
        sqlx::query("INSERT INTO t VALUES (0)").execute(&server).await.unwrap();

        let other = tokio::spawn(async move {
            let run = create_pool(&path).await.unwrap();
            close_pool(&run).await;
        });
        let mut slowest = std::time::Duration::ZERO;
        while !other.is_finished() {
            let start = std::time::Instant::now();
            sqlx::query("INSERT INTO t VALUES (1)").execute(&server).await.unwrap();
            slowest = slowest.max(start.elapsed());
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        other.await.unwrap();
        assert!(slowest < std::time::Duration::from_secs(2), "a write waited {slowest:?}");
    }

    #[tokio::test]
    async fn the_last_process_to_close_leaves_no_log_behind() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("t.db");
        let pool = create_pool(&path).await.unwrap();
        sqlx::query("CREATE TABLE t (v INTEGER)").execute(&pool).await.unwrap();
        assert!(dir.path().join("t.db-wal").exists());
        close_pool(&pool).await;
        assert!(!dir.path().join("t.db-wal").exists(), "the log was not folded into the database");
    }

    /// The disk filled mid-write, SQLite rolled the transaction back on its
    /// own, sqlx's ROLLBACK then failed and left the
    /// connection's transaction depth at 1. Back in the pool, every later
    /// `BEGIN IMMEDIATE` on it failed with "non-zero transaction depth" until
    /// the app restarted, long after the disk had room again.
    #[tokio::test]
    async fn a_write_that_fills_the_disk_does_not_break_later_transactions() {
        let dir = tempfile::tempdir().unwrap();
        let opts = SqliteConnectOptions::from_str(&format!("sqlite://{}", dir.path().join("t.db").display())).unwrap().create_if_missing(true).journal_mode(SqliteJournalMode::Wal);
        // One connection, so the next transaction reuses the one that failed.
        let pool = pool_options(false).max_connections(1).connect_with(opts).await.unwrap();
        sqlx::query("CREATE TABLE t (v BLOB)").execute(&pool).await.unwrap();
        let pages: i64 = sqlx::query_scalar("PRAGMA page_count").fetch_one(&pool).await.unwrap();
        // The "disk" holds only a few more pages.
        sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA max_page_count = {}", pages + 4))).execute(&pool).await.unwrap();

        {
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
            let full = sqlx::query("INSERT INTO t VALUES (zeroblob(1000000))").execute(&mut *tx).await;
            assert!(full.is_err(), "the write should have hit the page limit");
            // Dropped like `?` drops it in the checkpointer.
        }

        // Room again.
        sqlx::query("PRAGMA max_page_count = 1073741823").execute(&pool).await.unwrap();
        let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.expect("a transaction after the disk had room again");
        sqlx::query("INSERT INTO t VALUES (x'01')").execute(&mut *tx).await.unwrap();
        tx.commit().await.unwrap();
    }
}
