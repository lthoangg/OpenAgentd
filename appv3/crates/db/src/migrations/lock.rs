//! The file locks around a migration: `<db>.migrate.lock` lets one process
//! migrate at a time, and `<db>.users.lock` lets it wait for the processes
//! still using the database (see the parent module).

use anyhow::Result;
use std::collections::HashMap;
use std::fs::{File, TryLockError};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Exclusive lock on `<db>.migrate.lock`.
pub(super) fn migration_lock(db: &Path) -> Result<File> {
    let path = sibling(db, "migrate.lock");
    if let Some(p) = path.parent() {
        std::fs::create_dir_all(p)?;
    }
    let f = File::create(&path)?;
    f.lock()?;
    Ok(f)
}

/// `<db>.<suffix>`.
pub(super) fn sibling(db: &Path, suffix: &str) -> PathBuf {
    let name = db.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    db.with_file_name(format!("{name}.{suffix}"))
}

/// How long a migration waits for other processes to close the database.
/// It covers an older server's shutdown, which ends within 15 s of its
/// parent's exit (`agentd serve`'s parent watch).
const SOLE_USE_WAIT: Duration = Duration::from_secs(20);

/// This process's shared locks on `<db>.users.lock`, by path.
fn held() -> &'static Mutex<HashMap<PathBuf, File>> {
    static HELD: OnceLock<Mutex<HashMap<PathBuf, File>>> = OnceLock::new();
    HELD.get_or_init(Default::default)
}

fn open_users_lock(path: &Path) -> std::io::Result<File> {
    std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path)
}

/// Exclusive lock on `<db>.users.lock`, once every other process has closed
/// the database or [`SOLE_USE_WAIT`] has passed; then the migration goes
/// ahead as before, and a process still running an older build may fail.
pub(super) async fn wait_for_sole_use(db: &Path) -> Result<File> {
    let path = sibling(db, "users.lock");
    // This process's own shared lock would block it too.
    held().lock().unwrap().remove(&path);
    let f = open_users_lock(&path)?;
    let start = Instant::now();
    loop {
        match f.try_lock() {
            Ok(()) => break,
            Err(TryLockError::WouldBlock) if start.elapsed() < SOLE_USE_WAIT => tokio::time::sleep(Duration::from_millis(100)).await,
            Err(TryLockError::WouldBlock) => {
                tracing::warn!("migrate_while_in_use waited_s={}", SOLE_USE_WAIT.as_secs());
                return Ok(f);
            }
            Err(TryLockError::Error(e)) => return Err(e.into()),
        }
    }
    if start.elapsed() >= Duration::from_millis(100) {
        tracing::info!("migrate_waited_for_other_users ms={}", start.elapsed().as_millis());
    }
    Ok(f)
}

/// Hold a shared lock on `<db>.users.lock` until the process exits. Called
/// under `.migrate.lock`, so no migration holds it exclusively.
pub(super) fn hold_shared(db: &Path) -> Result<()> {
    let path = sibling(db, "users.lock");
    let mut held = held().lock().unwrap();
    if held.contains_key(&path) {
        return Ok(());
    }
    let f = open_users_lock(&path)?;
    match f.try_lock_shared() {
        Ok(()) => {
            held.insert(path, f);
        }
        Err(e) => tracing::warn!("db_users_lock_failed error={}", e),
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A database with revisions to apply is not changed while another
    /// process (here a second handle on its lock) has it open, and is
    /// upgraded once that process closes it.
    #[tokio::test]
    async fn migration_waits_for_other_users_to_close_the_database() {
        let dir = tempfile::tempdir().unwrap();
        let db = dir.path().join("t.db");
        let other = open_users_lock(&sibling(&db, "users.lock")).unwrap();
        other.lock_shared().unwrap();
        let open = tokio::spawn({
            let db = db.clone();
            async move { crate::pool::create_pool(&db).await }
        });
        tokio::time::sleep(Duration::from_millis(500)).await;
        assert!(!open.is_finished(), "migrated while another process had the database open");
        drop(other);
        // Long enough for every revision on a busy CI disk, and shorter than
        // SOLE_USE_WAIT, so giving up on the lock does not pass as noticing it.
        let pool = tokio::time::timeout(Duration::from_secs(15), open).await.unwrap().unwrap().unwrap();
        assert!(super::super::at_head(&mut pool.acquire().await.unwrap()).await.unwrap());
    }
}
