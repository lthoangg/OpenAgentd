//! The copy kept before an upgrade, `<db>.before-upgrade`: the way back to the
//! chats when a revision is faulty or the user returns to an older build,
//! which refuses the newer schema. To use it, close the app and put it in the
//! database's place. One copy is kept, for [`KEEP_FOR`]; a copy that fails is
//! logged and the upgrade goes ahead, so a full disk never stops a start.
//!
//! The copy is of the file, not `VACUUM INTO`, because a database of many
//! gigabytes must not hold up the start: on APFS it is a clone, made at once.
//! That is only right while this process has the database closed: SQLite's own
//! locks on the file are POSIX ones, which a process loses when it closes any
//! handle on it, so copying beside an open connection would silently unlock
//! the database.
//!
//! While the upgrade runs the copy is `<db>.upgrading-from-<revision>`. An
//! upgrade that failed half way leaves it, and the next try keeps it instead
//! of copying the half-upgraded database over it. The first start that finds
//! the database at head gives it its final name.

use super::lock::sibling;
use std::io::{Error, Result};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

const KEEP_FOR: Duration = Duration::from_secs(14 * 24 * 60 * 60);
/// Above this size a full copy would hold up the start for too long; macOS
/// clones instead.
const MAX_FULL_COPY: u64 = 2 * 1024 * 1024 * 1024;
const UPGRADING: &str = "upgrading-from-";

/// Where the copy made before the last upgrade of `db` is.
pub fn kept(db: &Path) -> PathBuf {
    sibling(db, "before-upgrade")
}

/// The copies of upgrades that did not finish, with their revisions.
fn unfinished(db: &Path) -> Vec<(PathBuf, String)> {
    let prefix = sibling(db, UPGRADING);
    let (Some(dir), Some(prefix)) = (prefix.parent(), prefix.file_name().and_then(|n| n.to_str())) else { return vec![] };
    let Ok(entries) = std::fs::read_dir(dir) else { return vec![] };
    entries
        .flatten()
        .filter_map(|e| {
            let rev = e.file_name().to_str()?.strip_prefix(prefix)?.to_string();
            (!rev.is_empty() && rev.bytes().all(|b| b.is_ascii_digit())).then(|| (e.path(), rev))
        })
        .collect()
}

/// Copy `db`, which is at revision `from`. No connection may be open in this
/// process, and the caller holds the locks that keep other processes out.
pub(super) async fn before_upgrade(db: &Path, from: &str) {
    if unfinished(db).iter().any(|(_, rev)| rev.as_str() < from) {
        tracing::info!("db_backup_kept_from_unfinished_upgrade");
        return;
    }
    let (src, dst) = (db.to_path_buf(), sibling(db, &format!("{UPGRADING}{from}")));
    let copied = tokio::task::spawn_blocking(move || copy(&src, &dst)).await.unwrap_or_else(|e| Err(Error::other(e)));
    match copied {
        Ok(()) => tracing::info!("db_backup_made revision={}", from),
        Err(e) => tracing::warn!("db_backup_skipped error={}", e),
    }
}

fn copy(db: &Path, dst: &Path) -> Result<()> {
    // Closing the last connection empties the write-ahead log into the
    // database. One still there means another process has it open.
    if std::fs::metadata(sibling_wal(db)).is_ok_and(|m| m.len() > 0) {
        return Err(Error::other("another process has the database open"));
    }
    let size = std::fs::metadata(db)?.len();
    if size > MAX_FULL_COPY && !cfg!(target_os = "macos") {
        return Err(Error::other(format!("the database is too large to copy ({size} bytes)")));
    }
    let partial = sibling(db, "backup-partial");
    // Left by a process killed while copying: macOS only clones to a new file.
    let _ = std::fs::remove_file(&partial);
    let made = std::fs::copy(db, &partial).and_then(|_| {
        // A clone keeps the database's own time, which `KEEP_FOR` must not count from.
        std::fs::OpenOptions::new().write(true).open(&partial)?.set_modified(SystemTime::now())?;
        std::fs::rename(&partial, dst)
    });
    if made.is_err() {
        let _ = std::fs::remove_file(&partial);
    }
    made
}

/// SQLite names it `<db>-wal`.
fn sibling_wal(db: &Path) -> PathBuf {
    let mut name = db.as_os_str().to_owned();
    name.push("-wal");
    name.into()
}

/// The database is at head: keep the copy its upgrade made in place of the
/// last one, and delete one that is old enough. The upgrade may have been an
/// earlier start's, killed before it got here.
pub(super) fn at_head(db: &Path) {
    let kept = kept(db);
    let mut copies = unfinished(db);
    copies.sort_by(|a, b| a.1.cmp(&b.1));
    let mut copies = copies.into_iter();
    if let Some((oldest, _)) = copies.next() {
        if let Err(e) = std::fs::rename(&oldest, &kept) {
            tracing::warn!("db_backup_not_kept error={}", e);
        }
    }
    for (path, _) in copies {
        let _ = std::fs::remove_file(path);
    }
    let old = std::fs::metadata(&kept).and_then(|m| m.modified()).is_ok_and(|t| t.elapsed().is_ok_and(|age| age > KEEP_FOR));
    if old && std::fs::remove_file(&kept).is_ok() {
        tracing::info!("db_backup_expired");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::migrations::{apply, ALEMBIC_HEAD, MIGRATIONS};
    use crate::pool::create_pool;
    use sqlx::sqlite::{SqliteConnectOptions, SqliteConnection, SqliteJournalMode};
    use sqlx::{ConnectOptions, Connection};

    async fn open(db: &Path) -> SqliteConnection {
        SqliteConnectOptions::new().filename(db).create_if_missing(true).journal_mode(SqliteJournalMode::Wal).connect().await.unwrap()
    }

    async fn revision(db: &Path) -> String {
        let mut conn = open(db).await;
        let v = sqlx::query_scalar("SELECT version_num FROM alembic_version").fetch_one(&mut conn).await.unwrap();
        conn.close().await.unwrap();
        v
    }

    async fn notes(db: &Path) -> i64 {
        let mut conn = open(db).await;
        let n = sqlx::query_scalar("SELECT COUNT(*) FROM note").fetch_one(&mut conn).await.unwrap();
        conn.close().await.unwrap();
        n
    }

    /// A database at the baseline with `rows` rows, the last of them only in
    /// the write-ahead log, as a killed server leaves it.
    async fn old_database(dir: &Path, rows: i64) -> PathBuf {
        let made = dir.join("made.db");
        let mut conn = open(&made).await;
        apply(&mut conn, MIGRATIONS[0].0, MIGRATIONS[0].1).await.unwrap();
        sqlx::raw_sql("CREATE TABLE note (v INTEGER); PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint=0").execute(&mut conn).await.unwrap();
        for i in 0..rows {
            sqlx::query("INSERT INTO note VALUES (?)").bind(i).execute(&mut conn).await.unwrap();
        }
        let db = dir.join("t.db");
        std::fs::copy(&made, &db).unwrap();
        std::fs::copy(sibling_wal(&made), sibling_wal(&db)).unwrap();
        assert!(std::fs::metadata(sibling_wal(&db)).unwrap().len() > 0);
        conn.close().await.unwrap();
        db
    }

    fn files(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> =
            std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).filter(|n| n.starts_with("t.db.") && !n.ends_with(".lock")).collect();
        names.sort();
        names
    }

    #[tokio::test]
    async fn backup_before_upgrade_holds_every_row_at_the_old_revision() {
        let dir = tempfile::tempdir().unwrap();
        let db = old_database(dir.path(), 25).await;

        let pool = create_pool(&db).await.unwrap();
        pool.close().await;

        assert_eq!(files(dir.path()), ["t.db.before-upgrade"]);
        assert_eq!(revision(&db).await, ALEMBIC_HEAD);
        assert_eq!(revision(&kept(&db)).await, MIGRATIONS[0].0);
        assert_eq!((notes(&db).await, notes(&kept(&db)).await), (25, 25));
    }

    #[tokio::test]
    async fn no_backup_before_upgrade_when_there_is_nothing_to_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("t.db");
        for _ in 0..2 {
            create_pool(&db).await.unwrap().close().await;
        }
        assert!(files(dir.path()).is_empty(), "{:?}", files(dir.path()));
    }

    #[tokio::test]
    async fn a_failed_backup_before_upgrade_does_not_stop_the_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let db = old_database(dir.path(), 3).await;
        // A folder in the copy's way.
        std::fs::create_dir(sibling(&db, "backup-partial")).unwrap();

        create_pool(&db).await.unwrap().close().await;

        assert_eq!(revision(&db).await, ALEMBIC_HEAD);
        assert_eq!(notes(&db).await, 3);
        assert!(!kept(&db).exists());
    }

    /// The first revision applied, the next failed: the copy to keep is the
    /// one from before the first.
    #[tokio::test]
    async fn backup_before_upgrade_survives_an_upgrade_that_failed_half_way() {
        let dir = tempfile::tempdir().unwrap();
        let db = old_database(dir.path(), 2).await;
        create_pool(&db).await.unwrap().close().await;
        let first = sibling(&db, &format!("{UPGRADING}{}", MIGRATIONS[0].0));
        std::fs::rename(kept(&db), &first).unwrap();
        for path in [db.clone(), sibling_wal(&db)] {
            let _ = std::fs::remove_file(path);
        }
        let mut conn = open(&db).await;
        for (rev, sql) in &MIGRATIONS[..2] {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        conn.close().await.unwrap();

        create_pool(&db).await.unwrap().close().await;

        assert_eq!(files(dir.path()), ["t.db.before-upgrade"]);
        assert_eq!(revision(&kept(&db)).await, MIGRATIONS[0].0);
    }

    #[tokio::test]
    async fn backup_before_upgrade_is_kept_when_the_app_was_killed_after_the_upgrade() {
        let dir = tempfile::tempdir().unwrap();
        let db = old_database(dir.path(), 2).await;
        create_pool(&db).await.unwrap().close().await;
        std::fs::rename(kept(&db), sibling(&db, &format!("{UPGRADING}{}", MIGRATIONS[0].0))).unwrap();

        create_pool(&db).await.unwrap().close().await;

        assert_eq!(files(dir.path()), ["t.db.before-upgrade"]);
        assert_eq!(notes(&kept(&db)).await, 2);
    }

    /// Its last writes may not be in the file yet, so a copy would miss them.
    #[tokio::test]
    async fn no_backup_before_upgrade_while_another_process_has_the_database_open() {
        let dir = tempfile::tempdir().unwrap();
        let db = old_database(dir.path(), 2).await;
        assert!(copy(&db, &kept(&db)).is_err());
        assert!(files(dir.path()).is_empty(), "{:?}", files(dir.path()));
    }

    #[tokio::test]
    async fn the_backup_before_upgrade_goes_after_two_weeks() {
        let dir = tempfile::tempdir().unwrap();
        let db = old_database(dir.path(), 1).await;
        create_pool(&db).await.unwrap().close().await;
        let age = |days: u64| {
            let f = std::fs::OpenOptions::new().write(true).open(kept(&db)).unwrap();
            f.set_modified(SystemTime::now() - Duration::from_secs(days * 24 * 60 * 60)).unwrap();
        };

        age(13);
        create_pool(&db).await.unwrap().close().await;
        assert!(kept(&db).exists());

        age(15);
        create_pool(&db).await.unwrap().close().await;
        assert!(!kept(&db).exists());
    }
}
