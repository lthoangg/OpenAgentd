//! `coding_workspaces` queries.

use super::workspace_state::{enter, transition, NewRow, WorkspaceEvent, WorkspaceState};
use crate::codec::now_db;
use crate::models::CodingWorkspace;
use crate::pool::DbPool;
use anyhow::Result;
use sqlx::SqliteConnection;
use std::path::Path;

/// `Path(p).expanduser().resolve()` — resolves symlinks when the path exists,
/// otherwise normalises lexically (Python's non-strict resolve).
pub fn resolve_path(p: &str) -> String {
    let expanded = if let Some(rest) = p.strip_prefix("~") {
        let home = appv3_core::home::home_dir_opt().map(|h| h.to_string_lossy().into_owned()).unwrap_or_default();
        format!("{home}{rest}")
    } else {
        p.to_string()
    };
    let path = Path::new(&expanded);
    let abs = if path.is_absolute() { path.to_path_buf() } else { std::env::current_dir().unwrap_or_default().join(path) };
    if let Ok(c) = dunce::canonicalize(&abs) {
        return c.to_string_lossy().to_string();
    }
    let mut out = std::path::PathBuf::new();
    for comp in abs.components() {
        match comp {
            std::path::Component::ParentDir => {
                out.pop();
            }
            std::path::Component::CurDir => {}
            c => out.push(c.as_os_str()),
        }
    }
    out.to_string_lossy().to_string()
}

fn basename(p: &str) -> String {
    Path::new(p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

pub async fn get_workspace_by_path(pool: &DbPool, path: &str) -> Result<Option<CodingWorkspace>> {
    Ok(sqlx::query_as::<_, CodingWorkspace>("SELECT * FROM coding_workspaces WHERE path = ?").bind(path).fetch_optional(pool).await?)
}

async fn get_in(conn: &mut SqliteConnection, path: &str) -> Result<Option<CodingWorkspace>> {
    Ok(sqlx::query_as::<_, CodingWorkspace>("SELECT * FROM coding_workspaces WHERE path = ?").bind(path).fetch_optional(conn).await?)
}

/// Run `body` in a transaction that takes the write lock first (`BEGIN
/// IMMEDIATE`). Filing a row reads the path, then inserts or moves what it
/// found: under a plain transaction two callers could both read "no row" (the
/// second insert then fails on the unique path), or the second's write fail
/// as a stale snapshot, which the busy timeout does not retry.
async fn exclusive<T>(pool: &DbPool, body: impl for<'c> AsyncFnOnce(&'c mut SqliteConnection) -> Result<T>) -> Result<T> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let out = body(&mut tx).await?;
    tx.commit().await?;
    Ok(out)
}

/// File `new` in the state `event` leads to, or move the row already at its
/// path by the same event. Registering the same path twice, at once or not,
/// is one row.
async fn file_or_move(conn: &mut SqliteConnection, new: &NewRow<'_>, event: WorkspaceEvent, now: &str) -> Result<()> {
    match get_in(conn, new.path).await? {
        Some(row) => transition(conn, &row, event, now).await.map(drop),
        None => enter(conn, new, event, now).await.map(drop),
    }
}

/// Upsert a coding workspace (preserves an existing worktree row when a
/// plain repo upsert without source arrives). Idempotent: the row a first
/// registration made is the one a concurrent second finds.
pub async fn upsert_coding_workspace(pool: &DbPool, path: &str, kind: &str, source_path: Option<&str>, name: Option<&str>, managed: bool, hidden: bool) -> Result<CodingWorkspace> {
    let resolved = resolve_path(path);
    let source = source_path.map(resolve_path);
    let now = now_db();
    let event = WorkspaceEvent::Register { hidden };
    exclusive(pool, async |conn| {
        match get_in(conn, &resolved).await? {
            None => {
                let new = NewRow { path: &resolved, kind, source_path: source.as_deref(), name: name.map(str::to_string).unwrap_or_else(|| basename(&resolved)), managed };
                enter(conn, &new, event, &now).await?;
            }
            Some(row) => {
                let preserve = row.kind == "worktree" && kind == "repo" && source.is_none();
                if !preserve {
                    sqlx::query("UPDATE coding_workspaces SET kind = ?, source_path = ?, name = ?, managed = ? WHERE id = ?")
                        .bind(kind)
                        .bind(&source)
                        .bind(name.map(str::to_string).unwrap_or_else(|| basename(&resolved)))
                        .bind(managed)
                        .bind(&row.id)
                        .execute(&mut *conn)
                        .await?;
                } else {
                    let new_name = name.map(str::to_string).or(row.name.clone());
                    sqlx::query("UPDATE coding_workspaces SET name = ? WHERE id = ?").bind(new_name).bind(&row.id).execute(&mut *conn).await?;
                }
                transition(conn, &row, event, &now).await?;
            }
        }
        Ok(())
    })
    .await?;
    Ok(get_workspace_by_path(pool, &resolved).await?.expect("upserted"))
}

pub async fn hide_coding_workspace(pool: &DbPool, path: &str) -> Result<u64> {
    let resolved = resolve_path(path);
    let now = now_db();
    let new = NewRow { path: &resolved, kind: "repo", source_path: None, name: basename(&resolved), managed: false };
    exclusive(pool, async |conn| file_or_move(conn, &new, WorkspaceEvent::Hide, &now).await).await?;
    Ok(1)
}

pub async fn mark_coding_workspace_deleted(pool: &DbPool, path: &str) -> Result<u64> {
    let resolved = resolve_path(path);
    let now = now_db();
    let new = NewRow { path: &resolved, kind: "worktree", source_path: None, name: basename(&resolved), managed: false };
    exclusive(pool, async |conn| file_or_move(conn, &new, WorkspaceEvent::Delete, &now).await).await?;
    Ok(1)
}

pub async fn rename_coding_workspace(pool: &DbPool, path: &str, name: &str) -> Result<CodingWorkspace> {
    let resolved = resolve_path(path);
    let now = now_db();
    exclusive(pool, async |conn| {
        if get_in(conn, &resolved).await?.is_some() {
            sqlx::query("UPDATE coding_workspaces SET name = ?, updated_at = ? WHERE path = ?").bind(name).bind(&now).bind(&resolved).execute(conn).await?;
        } else {
            // A name for a folder with no row lists it: the user is using it.
            let new = NewRow { path: &resolved, kind: "worktree", source_path: None, name: name.to_string(), managed: false };
            enter(conn, &new, WorkspaceEvent::Register { hidden: false }, &now).await?;
        }
        Ok(())
    })
    .await?;
    Ok(get_workspace_by_path(pool, &resolved).await?.expect("row exists"))
}

pub async fn list_visible_coding_workspaces(pool: &DbPool) -> Result<Vec<CodingWorkspace>> {
    Ok(sqlx::query_as::<_, CodingWorkspace>("SELECT * FROM coding_workspaces WHERE hidden = 0 AND deleted_at IS NULL ORDER BY created_at ASC").fetch_all(pool).await?)
}

/// Every row filed under the repository `source` (worktrees and subfolders),
/// whatever its state: listed, hidden or deleted.
pub async fn list_coding_workspaces_under(pool: &DbPool, source: &str) -> Result<Vec<CodingWorkspace>> {
    Ok(sqlx::query_as::<_, CodingWorkspace>("SELECT * FROM coding_workspaces WHERE source_path = ? ORDER BY created_at ASC").bind(source).fetch_all(pool).await?)
}

/// Worktrees and subfolders that are gone from the sidebar (removed, or
/// found missing) but still hold sessions: the sidebar keeps those
/// sessions under their repository.
pub async fn list_former_checkouts(pool: &DbPool) -> Result<Vec<CodingWorkspace>> {
    Ok(sqlx::query_as::<_, CodingWorkspace>(
        "SELECT * FROM coding_workspaces cw WHERE cw.deleted_at IS NOT NULL AND cw.kind IN ('worktree', 'folder') AND cw.source_path IS NOT NULL \
         AND EXISTS (SELECT 1 FROM chat_sessions s WHERE s.workspace = cw.path) ORDER BY cw.created_at ASC",
    )
    .fetch_all(pool)
    .await?)
}

/// What still uses the folder `path`: sessions (delegated ones too) and
/// scheduled tasks that run there.
pub async fn workspace_users(pool: &DbPool, path: &str) -> Result<(i64, i64)> {
    let sessions = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM chat_sessions WHERE workspace = ?").bind(path).fetch_one(pool).await?;
    let tasks = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM scheduled_task WHERE workspace = ?").bind(path).fetch_one(pool).await?;
    Ok((sessions, tasks))
}

// ── relocate ────────────────────────────────────────────────────────────────

/// `path` moved from under `from` to under `to`: `from` itself, or a path
/// inside it (`from/web`), rebased; anything else is `None`. A sibling that
/// merely shares the prefix (`from-fix`) is not inside it.
pub fn rebase_path(path: &str, from: &str, to: &str) -> Option<String> {
    if path == from {
        return Some(to.to_string());
    }
    let rest = path.strip_prefix(from)?;
    (rest.starts_with('/') || rest.starts_with('\\')).then(|| format!("{to}{rest}"))
}

/// A relocate's `from` or `to` in the form the stored rows use: through
/// [`resolve_path`], as every writer stores it (absolute, no trailing
/// separator, no `.`/`..`), with a Windows drive letter in upper case, as
/// canonicalising stores it. Without this, the plain string comparisons in
/// [`rebase_path`] miss rows whenever the caller's spelling differs.
pub fn relocate_path(p: &str) -> String {
    let mut s = resolve_path(p);
    if cfg!(windows) && s.as_bytes().get(1) == Some(&b':') {
        if let Some(drive) = s.get_mut(..1) {
            drive.make_ascii_uppercase();
        }
    }
    s
}

/// What a relocate from `from` to `to` would carry over (the confirmation's
/// counts).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RelocateSummary {
    /// Sessions, delegated ones too.
    pub sessions: i64,
    pub scheduled_tasks: i64,
    /// Worktree rows filed under the repository: `(path, managed)`.
    pub worktrees: Vec<(String, bool)>,
    /// Names of the groups the repository is in.
    pub groups: Vec<String>,
    /// `to` is already a listed workspace: the two are merged.
    pub merge: bool,
    /// Sessions already at `to` (shown when merging).
    pub target_sessions: i64,
}

async fn distinct_paths(pool: &DbPool, sql: &'static str) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar::<_, String>(sql).fetch_all(pool).await?)
}

pub async fn relocate_summary(pool: &DbPool, from: &str, to: &str) -> Result<RelocateSummary> {
    let (from, to) = (relocate_path(from), relocate_path(to));
    let (from, to) = (from.as_str(), to.as_str());
    let mut s = RelocateSummary::default();
    let rows =
        sqlx::query_as::<_, CodingWorkspace>("SELECT * FROM coding_workspaces WHERE kind = 'worktree' AND deleted_at IS NULL AND source_path IS NOT NULL ORDER BY created_at ASC")
            .fetch_all(pool)
            .await?;
    s.worktrees = rows.into_iter().filter(|r| r.source_path.as_deref().is_some_and(|p| rebase_path(p, from, to).is_some())).map(|r| (r.path, r.managed)).collect();
    // The repository's folder and everything filed under it: its worktrees too.
    let under = |p: &String| rebase_path(p, from, from).is_some() || s.worktrees.iter().any(|(w, _)| rebase_path(p, w, w).is_some());
    let mut sessions = 0;
    for ws in distinct_paths(pool, "SELECT DISTINCT workspace FROM chat_sessions").await?.iter().filter(|p| under(p)) {
        sessions += sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM chat_sessions WHERE workspace = ?").bind(ws).fetch_one(pool).await?;
    }
    let mut tasks = 0;
    for ws in distinct_paths(pool, "SELECT DISTINCT workspace FROM scheduled_task").await?.iter().filter(|p| under(p)) {
        tasks += sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM scheduled_task WHERE workspace = ?").bind(ws).fetch_one(pool).await?;
    }
    s.sessions = sessions;
    s.scheduled_tasks = tasks;
    s.groups = sqlx::query_scalar::<_, String>(
        "SELECT g.name FROM workspace_groups g JOIN workspace_group_members m ON m.group_id = g.id WHERE m.path = ? ORDER BY g.name COLLATE NOCASE",
    )
    .bind(from)
    .fetch_all(pool)
    .await?;
    s.target_sessions = sqlx::query_scalar::<_, i64>("SELECT COUNT(*) FROM chat_sessions WHERE workspace = ?").bind(to).fetch_one(pool).await?;
    let target_row = get_workspace_by_path(pool, to).await?;
    s.merge = target_row.is_some_and(|r| r.state() == WorkspaceState::Live) || s.target_sessions > 0;
    Ok(s)
}

/// Move everything recorded under `from` (the folder and paths inside it) to
/// `to`, in one transaction: sessions, scheduled tasks, sidebar rows (their
/// own paths and the repository they are filed under), and group
/// memberships. When `to` already has a row, the two merge: `to`'s row stays
/// (shown again; a hidden or removed row inside the folder stays so), `from`'s goes, and group memberships are unioned. A row
/// still named after `from`'s folder takes `to`'s folder name.
///
/// Paths in old messages and tool calls are history and stay as they were.
pub async fn relocate_workspace(pool: &DbPool, from: &str, to: &str) -> Result<()> {
    let (from, to) = (relocate_path(from), relocate_path(to));
    let (from, to) = (from.as_str(), to.as_str());
    let now = now_db();
    let mut tx = pool.begin().await?;
    // Sessions and scheduled tasks: one UPDATE per distinct path.
    const TABLES: [(&str, &str); 2] = [
        ("SELECT DISTINCT workspace FROM chat_sessions", "UPDATE chat_sessions SET workspace = ? WHERE workspace = ?"),
        ("SELECT DISTINCT workspace FROM scheduled_task", "UPDATE scheduled_task SET workspace = ? WHERE workspace = ?"),
    ];
    for (select, update) in TABLES {
        let paths: Vec<String> = sqlx::query_scalar(select).fetch_all(&mut *tx).await?;
        for old in paths {
            if let Some(new) = rebase_path(&old, from, to) {
                sqlx::query(update).bind(&new).bind(&old).execute(&mut *tx).await?;
            }
        }
    }
    // Group memberships: union into the new path, then drop the old one.
    let member_paths: Vec<String> = sqlx::query_scalar("SELECT DISTINCT path FROM workspace_group_members").fetch_all(&mut *tx).await?;
    for old in member_paths {
        if let Some(new) = rebase_path(&old, from, to) {
            sqlx::query("INSERT OR IGNORE INTO workspace_group_members (group_id, path, created_at) SELECT group_id, ?, created_at FROM workspace_group_members WHERE path = ?")
                .bind(&new)
                .bind(&old)
                .execute(&mut *tx)
                .await?;
            sqlx::query("DELETE FROM workspace_group_members WHERE path = ?").bind(&old).execute(&mut *tx).await?;
        }
    }
    // Sidebar rows. Rows filed under the repository first (their
    // `source_path`), then each row's own path, merging into a row already
    // at the new path.
    let rows: Vec<CodingWorkspace> = sqlx::query_as("SELECT * FROM coding_workspaces").fetch_all(&mut *tx).await?;
    for row in &rows {
        if let Some(new_source) = row.source_path.as_deref().and_then(|s| rebase_path(s, from, to)) {
            sqlx::query("UPDATE coding_workspaces SET source_path = ?, updated_at = ? WHERE id = ?").bind(&new_source).bind(&now).bind(&row.id).execute(&mut *tx).await?;
        }
    }
    for row in &rows {
        let Some(new_path) = rebase_path(&row.path, from, to) else { continue };
        // The relocated workspace itself is shown; one inside it that the
        // user hid or removed stays that way.
        let shown = row.path == from || row.state() == WorkspaceState::Live;
        let existing = get_in(&mut tx, &new_path).await?;
        match existing {
            Some(target) => {
                if shown {
                    transition(&mut tx, &target, WorkspaceEvent::Register { hidden: false }, &now).await?;
                }
                sqlx::query("DELETE FROM coding_workspaces WHERE id = ?").bind(&row.id).execute(&mut *tx).await?;
            }
            None => {
                let renamed = match row.name.as_deref() {
                    None | Some("") => basename(&new_path),
                    Some(n) if n == basename(&row.path) => basename(&new_path),
                    Some(n) => n.to_string(),
                };
                sqlx::query("UPDATE coding_workspaces SET path = ?, name = ? WHERE id = ?").bind(&new_path).bind(renamed).bind(&row.id).execute(&mut *tx).await?;
                if shown {
                    transition(&mut tx, row, WorkspaceEvent::Register { hidden: false }, &now).await?;
                }
            }
        }
    }
    tx.commit().await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::codec::new_id;

    async fn fresh() -> (tempfile::TempDir, DbPool) {
        let dir = tempfile::tempdir().unwrap();
        let pool = crate::create_pool(dir.path().join("oad.db")).await.unwrap();
        (dir, pool)
    }

    async fn add_session(pool: &DbPool, workspace: &str) {
        sqlx::query("INSERT INTO chat_sessions (id, created_at, updated_at, workspace) VALUES (?, '2026-01-01 00:00:00.000000', '2026-01-01 00:00:00.000000', ?)")
            .bind(new_id())
            .bind(workspace)
            .execute(pool)
            .await
            .unwrap();
    }

    async fn add_task(pool: &DbPool, name: &str, workspace: &str) {
        sqlx::query(
            "INSERT INTO scheduled_task (id, name, schedule_type, prompt, created_at, updated_at, workspace, slug) \
             VALUES (?, ?, 'every', 'p', '2026-01-01 00:00:00.000000', '2026-01-01 00:00:00.000000', ?, ?)",
        )
        .bind(new_id())
        .bind(name)
        .bind(workspace)
        .bind(name)
        .execute(pool)
        .await
        .unwrap();
    }

    async fn workspaces_of(pool: &DbPool, table: &str) -> Vec<String> {
        let sql = match table {
            "chat_sessions" => "SELECT workspace FROM chat_sessions ORDER BY workspace",
            _ => "SELECT workspace FROM scheduled_task ORDER BY workspace",
        };
        sqlx::query_scalar(sql).fetch_all(pool).await.unwrap()
    }

    /// `rel` under the temp dir, in the stored form, so the paths are real
    /// absolute paths on every platform (`/c/agentd` is not one on Windows).
    fn at(dir: &tempfile::TempDir, rel: &str) -> String {
        resolve_path(&dir.path().join(rel).to_string_lossy())
    }

    fn sorted(mut v: Vec<String>) -> Vec<String> {
        v.sort();
        v
    }

    async fn count_rows(pool: &DbPool, path: &str) -> i64 {
        sqlx::query_scalar("SELECT COUNT(*) FROM coding_workspaces WHERE path = ?").bind(path).fetch_one(pool).await.unwrap()
    }

    /// Two first sends in one new workspace register it at once: both succeed
    /// and share the one row (the second used to fail on the unique path).
    #[tokio::test]
    async fn concurrent_first_registrations_of_one_path_make_one_row() {
        let (d, pool) = fresh().await;
        let ws = at(&d, "newproj");
        let tasks: Vec<_> = (0..8)
            .map(|_| {
                let (pool, ws) = (pool.clone(), ws.clone());
                tokio::spawn(async move { upsert_coding_workspace(&pool, &ws, "repo", None, None, false, false).await })
            })
            .collect();
        for t in tasks {
            let row = t.await.unwrap().expect("a concurrent registration must not fail");
            assert_eq!(row.state(), WorkspaceState::Live);
        }
        assert_eq!(count_rows(&pool, &ws).await, 1);
    }

    /// Hide and remove racing end the same way whoever lands first: removed.
    #[tokio::test]
    async fn hide_and_delete_racing_end_deleted() {
        for _ in 0..10 {
            let (d, pool) = fresh().await;
            let ws = at(&d, "gone");
            upsert_coding_workspace(&pool, &ws, "worktree", Some(&at(&d, "src")), None, false, false).await.unwrap();
            let (p1, p2, w1, w2) = (pool.clone(), pool.clone(), ws.clone(), ws.clone());
            let (a, b) =
                tokio::join!(tokio::spawn(async move { hide_coding_workspace(&p1, &w1).await }), tokio::spawn(async move { mark_coding_workspace_deleted(&p2, &w2).await }));
            a.unwrap().unwrap();
            b.unwrap().unwrap();
            assert_eq!(get_workspace_by_path(&pool, &ws).await.unwrap().unwrap().state(), WorkspaceState::Deleted);
            assert_eq!(count_rows(&pool, &ws).await, 1);
        }
    }

    #[tokio::test]
    async fn the_moves_leave_the_row_in_the_state_the_table_says() {
        let (d, pool) = fresh().await;
        let ws = at(&d, "life");
        let state = |pool: &DbPool, ws: &str| {
            let (pool, ws) = (pool.clone(), ws.to_string());
            async move { WorkspaceState::of(get_workspace_by_path(&pool, &ws).await.unwrap().as_ref()) }
        };
        assert_eq!(state(&pool, &ws).await, WorkspaceState::Absent);
        hide_coding_workspace(&pool, &ws).await.unwrap();
        assert_eq!(state(&pool, &ws).await, WorkspaceState::Hidden, "hiding an unknown folder files it hidden");
        upsert_coding_workspace(&pool, &ws, "repo", None, None, false, false).await.unwrap();
        assert_eq!(state(&pool, &ws).await, WorkspaceState::Live);
        mark_coding_workspace_deleted(&pool, &ws).await.unwrap();
        assert_eq!(state(&pool, &ws).await, WorkspaceState::Deleted);
        hide_coding_workspace(&pool, &ws).await.unwrap();
        assert_eq!(state(&pool, &ws).await, WorkspaceState::Deleted, "hiding a removed row does not bring it back");
        let row = rename_coding_workspace(&pool, &ws, "Renamed").await.unwrap();
        assert_eq!((row.state(), row.name.as_deref()), (WorkspaceState::Deleted, Some("Renamed")), "a rename changes no state");
        upsert_coding_workspace(&pool, &ws, "repo", None, None, false, false).await.unwrap();
        assert_eq!(state(&pool, &ws).await, WorkspaceState::Live, "opening a removed folder again lists it");
    }

    /// `hidden` and `deleted_at` encode one `WorkspaceState`, written only by
    /// `workspace_state` (`appv3/AGENTS.md` → State machines).
    #[test]
    fn only_the_workspace_machine_writes_hidden_or_deleted_at() {
        let src = include_str!("workspaces.rs");
        let code = src.split("#[cfg(test)]").next().unwrap();
        let writes: Vec<&str> = code
            .lines()
            .filter(|l| {
                let l = l.trim_start();
                !l.starts_with("//")
                    && (l.contains("INSERT INTO coding_workspaces")
                        || (l.contains("SET ") && (l.contains("hidden") || l.contains("deleted_at")))
                        || l.contains("hidden = ?")
                        || l.contains("deleted_at = ?"))
            })
            .collect();
        assert!(writes.is_empty(), "write through workspace_state instead: {writes:#?}");
    }

    #[test]
    fn rebase_takes_the_folder_and_paths_inside_it_only() {
        assert_eq!(rebase_path("/c/agentd", "/c/agentd", "/c/oad").as_deref(), Some("/c/oad"));
        assert_eq!(rebase_path("/c/agentd/web", "/c/agentd", "/c/oad").as_deref(), Some("/c/oad/web"));
        assert_eq!(rebase_path("C:\\c\\agentd\\web", "C:\\c\\agentd", "C:\\c\\oad").as_deref(), Some("C:\\c\\oad\\web"));
        assert_eq!(rebase_path("/c/agentd-fix", "/c/agentd", "/c/oad"), None);
        assert_eq!(rebase_path("/c/other", "/c/agentd", "/c/oad"), None);
    }

    #[test]
    fn relocate_path_takes_the_stored_form() {
        let dir = tempfile::tempdir().unwrap();
        let from = at(&dir, "agentd");
        let sep = std::path::MAIN_SEPARATOR;
        assert_eq!(relocate_path(&format!("{from}{sep}")), from, "a trailing separator");
        assert_eq!(relocate_path(&format!("{from}{sep}web{sep}..")), from);
        #[cfg(windows)]
        {
            assert_eq!(relocate_path(r"c:\gone\agentd\"), r"C:\gone\agentd");
            let lower_drive = format!("{}{}", from[..1].to_ascii_lowercase(), &from[1..]);
            assert_eq!(relocate_path(&lower_drive), from, "a lower-case drive letter");
        }
    }

    #[tokio::test]
    async fn moves_sessions_tasks_rows_and_groups_and_takes_the_new_name() {
        let (d, pool) = fresh().await;
        let (from, to) = (at(&d, "agentd"), at(&d, "openagentd"));
        let (from, to) = (from.as_str(), to.as_str());
        let (web, wt, other, new_web) = (at(&d, "agentd/web"), at(&d, "wt/agentd-1/fix"), at(&d, "agentd-other"), at(&d, "openagentd/web"));
        upsert_coding_workspace(&pool, from, "repo", None, None, false, false).await.unwrap();
        upsert_coding_workspace(&pool, &web, "folder", Some(from), None, false, false).await.unwrap();
        upsert_coding_workspace(&pool, &wt, "worktree", Some(from), Some("fix"), true, false).await.unwrap();
        upsert_coding_workspace(&pool, &other, "repo", None, None, false, false).await.unwrap();
        for ws in [from, from, &web, &wt, &other] {
            add_session(&pool, ws).await;
        }
        add_task(&pool, "nightly", from).await;
        let g = crate::create_workspace_group(&pool, "backend", None, None).await.unwrap();
        crate::set_workspace_groups(&pool, from, std::slice::from_ref(&g.id)).await.unwrap();

        let summary = relocate_summary(&pool, from, to).await.unwrap();
        assert_eq!((summary.sessions, summary.scheduled_tasks, summary.merge), (4, 1, false), "the worktree's session counts too");
        assert_eq!(summary.worktrees, vec![(wt.clone(), true)]);
        assert_eq!(summary.groups, vec!["backend".to_string()]);

        relocate_workspace(&pool, from, to).await.unwrap();
        assert_eq!(workspaces_of(&pool, "chat_sessions").await, sorted(vec![other.clone(), to.into(), to.into(), new_web.clone(), wt.clone()]));
        assert_eq!(workspaces_of(&pool, "scheduled_task").await, vec![to]);
        let repo = get_workspace_by_path(&pool, to).await.unwrap().unwrap();
        assert_eq!(repo.name.as_deref(), Some("openagentd"));
        assert!(get_workspace_by_path(&pool, from).await.unwrap().is_none());
        let folder = get_workspace_by_path(&pool, &new_web).await.unwrap().unwrap();
        assert_eq!(folder.source_path.as_deref(), Some(to));
        let wt_row = get_workspace_by_path(&pool, &wt).await.unwrap().unwrap();
        assert_eq!((wt_row.source_path.as_deref(), wt_row.name.as_deref()), (Some(to), Some("fix")));
        let members = crate::list_group_memberships(&pool).await.unwrap();
        assert_eq!(members.iter().map(|(_, p)| p.as_str()).collect::<Vec<_>>(), vec![to]);
        // A sibling sharing the prefix is untouched.
        assert!(get_workspace_by_path(&pool, &other).await.unwrap().is_some());
    }

    /// Only the relocated workspace is brought back to the sidebar. What the
    /// user hid or removed inside it stays that way.
    #[tokio::test]
    async fn relocating_keeps_hidden_and_removed_workspaces_inside_out_of_the_sidebar() {
        let (d, pool) = fresh().await;
        let (from, to) = (at(&d, "agentd"), at(&d, "openagentd"));
        let sub = |root: &str, name: &str| resolve_path(&Path::new(root).join(name).to_string_lossy());
        upsert_coding_workspace(&pool, &from, "repo", None, None, false, true).await.unwrap();
        for name in ["shown", "hidden", "removed", "merged-hidden", "merged-shown"] {
            upsert_coding_workspace(&pool, &sub(&from, name), "folder", Some(&from), None, false, false).await.unwrap();
        }
        hide_coding_workspace(&pool, &sub(&from, "hidden")).await.unwrap();
        mark_coding_workspace_deleted(&pool, &sub(&from, "removed")).await.unwrap();
        hide_coding_workspace(&pool, &sub(&from, "merged-hidden")).await.unwrap();
        // Two of them have a hidden row at the new folder already.
        for name in ["merged-hidden", "merged-shown"] {
            upsert_coding_workspace(&pool, &sub(&to, name), "folder", Some(&to), None, false, true).await.unwrap();
        }

        relocate_workspace(&pool, &from, &to).await.unwrap();
        let listed: Vec<String> = list_visible_coding_workspaces(&pool).await.unwrap().into_iter().map(|w| w.path).collect();
        assert_eq!(sorted(listed), sorted(vec![to.clone(), sub(&to, "shown"), sub(&to, "merged-shown")]));
        let removed = get_workspace_by_path(&pool, &sub(&to, "removed")).await.unwrap().unwrap();
        assert_eq!(removed.state(), WorkspaceState::Deleted);
    }

    #[tokio::test]
    async fn merges_into_a_workspace_already_at_the_new_folder() {
        let (d, pool) = fresh().await;
        let (from, to) = (at(&d, "agentd"), at(&d, "openagentd"));
        let (from, to) = (from.as_str(), to.as_str());
        upsert_coding_workspace(&pool, from, "repo", None, None, false, false).await.unwrap();
        upsert_coding_workspace(&pool, to, "repo", None, Some("My app"), false, false).await.unwrap();
        add_session(&pool, from).await;
        add_session(&pool, to).await;
        let a = crate::create_workspace_group(&pool, "a", None, None).await.unwrap();
        let b = crate::create_workspace_group(&pool, "b", None, None).await.unwrap();
        crate::set_workspace_groups(&pool, from, &[a.id.clone(), b.id.clone()]).await.unwrap();
        crate::set_workspace_groups(&pool, to, std::slice::from_ref(&a.id)).await.unwrap();

        let summary = relocate_summary(&pool, from, to).await.unwrap();
        assert!(summary.merge);
        assert_eq!(summary.target_sessions, 1);

        relocate_workspace(&pool, from, to).await.unwrap();
        assert_eq!(workspaces_of(&pool, "chat_sessions").await, vec![to, to]);
        assert!(get_workspace_by_path(&pool, from).await.unwrap().is_none());
        assert_eq!(get_workspace_by_path(&pool, to).await.unwrap().unwrap().name.as_deref(), Some("My app"));
        let mut groups: Vec<String> = crate::list_group_memberships(&pool).await.unwrap().into_iter().filter(|(_, p)| p == to).map(|(g, _)| g).collect();
        groups.sort();
        let mut want = vec![a.id, b.id];
        want.sort();
        assert_eq!(groups, want);
    }
}
