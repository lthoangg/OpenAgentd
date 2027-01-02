//! Schema management. `resources/migrations/000000NN.sql` hold one revision
//! each, statements separated by `-- ;;`, each file ending with its
//! `alembic_version` stamp (the table and its name date from the Alembic
//! chain the schema began as).
//!
//! 00000022 is the baseline: the schema every released build started from,
//! exactly as the old chain left it in `sqlite_master`, so a new database and
//! one upgraded years ago read alike. A database stamped before it was made
//! by OpenAgentd v2 and is refused. From 00000023 the revisions are
//! hand-written. `DROP INDEX` statements are skipped when the index is
//! already gone.
//!
//! Migrations run with `foreign_keys=OFF` (so a table rebuild's DELETEs do
//! not cascade) under a sibling `<db>.migrate.lock` file lock, and each
//! revision is applied atomically.
//!
//! Every process holds a shared lock on `<db>.users.lock` while it has the
//! database open, and one with revisions to apply first waits for that lock
//! alone. sqlx keeps each statement's column list, so a running older
//! server whose `SELECT *` gains a column panics on its next read: an app
//! update starts the new server while the old one is still saving its turns.
//!
//! An upgrade first keeps a copy of the database as it was (see [`backup`]).

use anyhow::{bail, Context, Result};
use sqlx::sqlite::SqliteConnectOptions;
use sqlx::{ConnectOptions, Connection, SqliteConnection, SqlitePool};

mod backup;
pub use backup::kept as copy_before_upgrade;
mod lock;
use lock::{hold_shared, migration_lock, wait_for_sole_use};

/// Alembic head revision this build is schema-compatible with.
pub const ALEMBIC_HEAD: &str = "00000047";

/// `(revision, statements)` in upgrade order.
///
/// v3 revisions:
/// - 00000023: the two `session_messages` indexes earlier v3 builds created
///   on every open (`IF NOT EXISTS`, so those databases keep theirs):
///   `ix_session_messages_usage` lets history loads sum usage without
///   parsing every row's `extra`; the partial `ix_session_messages_queued`
///   answers the per-model-call queued probe without walking the session.
///   Plus `side_questions` (`/btw`), clustered `WITHOUT ROWID` on
///   `(session_id, id)` with UUIDv7 ids: a session's side questions are one
///   time-ordered B-tree range, so list, count, recent-N and per-session
///   delete are range scans with no secondary index to maintain.
/// - 00000024: `chat_sessions.pinned_at` (sidebar pins; NULL = unpinned) and
///   the `(parent_session_id[, workspace], updated_at, id)` indexes that keep
///   the "recent activity" session list on an index.
/// - 00000025: `workspace_groups` (named tags with an optional brief and
///   colour, unique by case-insensitive name) and `workspace_group_members` (group ↔
///   repository path). Groups scope `send_to_workspace`: workspaces may
///   message each other only when their repositories share a group.
///   Plus `chat_sessions.last_message_at`, the time of the newest
///   non-summary message (backfilled; a new session starts at its creation).
///   "Recent activity" sorts on it instead of `updated_at`, which also moves
///   on renames and model or mode changes, so its two indexes move with it.
/// - 00000026: data only. Clears `chat_sessions.scheduled_task_name` from
///   sessions the scheduler does not own. Earlier builds marked every session
///   a task ran in, including the user's own (`session_id: "current"`), which
///   took `ask_user`, `delegate`, `plan`, `submit_plan` and `preview` from it.
///   A session a task owns (`session_id: "auto"`) has a UUIDv5 id, so the
///   mark stays only where the id's version digit (character 13) is `5`.
/// - 00000027: `chat_sessions.title_locked`, set when the user renames a
///   session, so retitling after compaction keeps the name they chose.
/// - 00000028: `session_goals` (session goals), clustered `WITHOUT ROWID` on
///   `(session_id, id)` with UUIDv7 ids like `side_questions`, so a
///   session's goals are one time-ordered range. The partial unique index
///   allows one live (active or paused) goal per session.
/// - 00000029: `inflight_turns`, one row per session whose turn is running,
///   written when the turn starts and deleted when it ends. A row left
///   behind by a stopped or crashed server is a turn to continue on the next
///   start; `restart_resumes` caps that at one continuation per turn.
/// - 00000030: `chat_sessions.credential_id`, the stored credential (key or
///   account) the session is pinned to. NULL is Auto: the provider's pool
///   picks and rotates as before.
/// - 00000031: `chat_sessions.sent_from_session_id`, the session in another
///   workspace whose `workspace` send started this one (NULL otherwise; set
///   NULL when that session is deleted). The sidebar lists such sessions
///   under the one that started them. Backfilled from each top-level
///   session's first user message: when it carries `extra.sent_from`, a
///   send started the session.
/// - 00000032: the partial `ix_session_messages_tool_call_id`, so opening a
///   tool call finds its result (and, next to it, its arguments) with a seek
///   instead of reading every row of the session tree.
/// - 00000033: the partial `ix_session_messages_reply_requests` (rows whose
///   `extra.sent_from.reply` is true), so a starting server reads who is
///   still owed a reply without walking every message.
/// - 00000034: status columns hold known values only. Unknown ones are
///   first mapped to a safe value (a question dismissed, a side question
///   stopped, a goal cleared, a task paused; logged by [`migrate_34`]), then
///   `BEFORE INSERT` / `BEFORE UPDATE OF status` triggers refuse anything
///   else. Triggers, not `CHECK`: SQLite adds a `CHECK` only by rebuilding
///   the table. The lists are [`STATUS_VALUES`], which each machine's tests
///   hold their states to.
/// - 00000035: `delegations`, one row per link from a session that handed
///   work out to the session doing it, with the link's state
///   (`agent::delegation::state`). It replaces the reply bookkeeping on
///   `extra.sent_from` (`replied_at`, `error_notified_at`), so
///   `ix_session_messages_reply_requests` goes. Both sessions' deletion
///   removes the row.
/// - 00000036: `inflight_turns.status` (`running` until the turn ends, then
///   how it ended), so a restart reads whether a turn was over instead of
///   inferring it from the transcript (`agent::restart_resume`). The same
///   revision gives a message held until the turn ends its own `kind`,
///   `queued_held`, in place of `queued` plus `extra.hold_until_turn_end`
///   (`queries::queued`), and strips that key and `extra.queue_status`.
/// - 00000037: `chat_sessions.announced_workspace`, the workspace the agent
///   was last told it works in by a `<workspace>` note
///   (`agent::workspace_note`). NULL until the first note, so an existing
///   session gets one on its next turn.
/// - 00000038: `chat_sessions.last_error`, the error the session's last turn
///   stopped on, so a client that opens the chat after the stream ended
///   still shows it. NULL when that turn ended well (`agent::session::turn`).
/// - 00000039: `ix_session_messages_pinned`, the pinned rows of each session
///   in `(seq, id)` order. The model window reads the pinned rows before the
///   active summary from it instead of walking every summarised row
///   (`queries::messages::LlmWindow`).
/// - 00000040: `ix_session_messages_queued` also covers `queued_passive`, a
///   queued row the running turn reads that starts no turn of its own
///   (`queries::queued`); the queue's queries name all three kinds.
/// - 00000041: `chat_sessions.frozen_prompt`, the prompt text a session froze
///   on its first call (`agent::session_frozen`), as a JSON object, so a
///   restart sends the same tools block. NULL until the first freeze.
/// - 00000042: the session list's four indexes (`created_at` and
///   `last_message_at`, each alone and under `workspace`) no longer lead with
///   `parent_session_id`. The list holds delegated sessions too, so it no
///   longer filters on `parent_session_id IS NULL`; the lookups that still do
///   (the newest session of a workspace) filter on the index's rows instead.
/// - 00000043: `chat_sessions.agent_profile`, the copy of the agent profile
///   the session started with, as JSON (`agent::profiles::ProfileCopy`). NULL
///   reads as the default profile and is filled on the session's next turn.
/// - 00000044: plan reviews older builds left open as held questions
///   (`payload.kind` `plan_review`) expire, their call told to submit again,
///   and the unread `chat_sessions.interaction_mode` column goes.
/// - 00000045: the sessions of scheduled runs older builds left unmarked
///   (titled `[Scheduled Task: <name>]` and the run's header) take the task's
///   name in `scheduled_task_name` and the title "Run N", so session lists
///   fold them under their task (`agent::scheduler`).
/// - 00000046: `pending_questions.tool_call_id` is no longer unique. Some
///   models number their calls per conversation, so the same id comes back
///   in another session, or later in the same one. SQLite drops a table
///   constraint only by rebuilding the table.
/// - 00000047: a `plan_approval` question an older build held the turn on
///   expires. Its call returns the submit sentence and the plan stays in
///   review; the review file is not in the database.
pub const MIGRATIONS: [(&str, &str); 26] = [
    ("00000022", include_str!("../resources/migrations/00000022.sql")),
    ("00000023", include_str!("../resources/migrations/00000023.sql")),
    ("00000024", include_str!("../resources/migrations/00000024.sql")),
    ("00000025", include_str!("../resources/migrations/00000025.sql")),
    ("00000026", include_str!("../resources/migrations/00000026.sql")),
    ("00000027", include_str!("../resources/migrations/00000027.sql")),
    ("00000028", include_str!("../resources/migrations/00000028.sql")),
    ("00000029", include_str!("../resources/migrations/00000029.sql")),
    ("00000030", include_str!("../resources/migrations/00000030.sql")),
    ("00000031", include_str!("../resources/migrations/00000031.sql")),
    ("00000032", include_str!("../resources/migrations/00000032.sql")),
    ("00000033", include_str!("../resources/migrations/00000033.sql")),
    ("00000034", include_str!("../resources/migrations/00000034.sql")),
    ("00000035", include_str!("../resources/migrations/00000035.sql")),
    ("00000036", include_str!("../resources/migrations/00000036.sql")),
    ("00000037", include_str!("../resources/migrations/00000037.sql")),
    ("00000038", include_str!("../resources/migrations/00000038.sql")),
    ("00000039", include_str!("../resources/migrations/00000039.sql")),
    ("00000040", include_str!("../resources/migrations/00000040.sql")),
    ("00000041", include_str!("../resources/migrations/00000041.sql")),
    ("00000042", include_str!("../resources/migrations/00000042.sql")),
    ("00000043", include_str!("../resources/migrations/00000043.sql")),
    ("00000044", include_str!("../resources/migrations/00000044.sql")),
    ("00000045", include_str!("../resources/migrations/00000045.sql")),
    ("00000046", include_str!("../resources/migrations/00000046.sql")),
    ("00000047", include_str!("../resources/migrations/00000047.sql")),
];

/// The values each status column may hold (00000034). The machines that
/// write them (`goal/state.rs`, `scheduler/state.rs`, the side-question and
/// question code) test their states against these lists.
pub const STATUS_VALUES: [(&str, &[&str]); 6] = [
    ("pending_questions", &["pending", "answered", "dismissed", "superseded", "expired"]),
    ("side_questions", &["streaming", "done", "error", "stopped"]),
    ("session_goals", &["active", "paused", "achieved", "cleared"]),
    ("scheduled_task", &["pending", "running", "paused", "completed", "failed"]),
    ("delegations", &["working", "stalled", "notified", "answered", "stopped", "handed_off"]),
    ("inflight_turns", &["running", "completed", "failed", "stopped"]),
];

/// The values `table`'s status column may hold.
pub fn status_values(table: &str) -> &'static [&'static str] {
    STATUS_VALUES.iter().find(|(t, _)| *t == table).map(|(_, v)| *v).unwrap_or_else(|| panic!("no status list for {table}"))
}

/// Split a captured revision file into statements.
pub fn statements(sql: &str) -> Vec<&str> {
    sql.split("\n-- ;;\n").map(str::trim).filter(|s| !s.is_empty()).collect()
}

/// Schema state detected on open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SchemaState {
    /// No application tables: the schema was created (baseline..head).
    Created,
    /// Already stamped at [`ALEMBIC_HEAD`].
    Current,
    /// Upgraded from the given older revision to head.
    Upgraded(String),
}

async fn table_exists(conn: &mut SqliteConnection, name: &str) -> Result<bool> {
    let found: Option<i64> = sqlx::query_scalar("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").bind(name).fetch_optional(&mut *conn).await?;
    Ok(found.is_some())
}

async fn index_exists(conn: &mut SqliteConnection, name: &str) -> Result<bool> {
    let found: Option<i64> = sqlx::query_scalar("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").bind(name).fetch_optional(&mut *conn).await?;
    Ok(found.is_some())
}

async fn column_names(conn: &mut SqliteConnection, table: &str) -> Result<Vec<String>> {
    let rows: Vec<(String,)> = sqlx::query_as("SELECT name FROM pragma_table_info(?)").bind(table).fetch_all(&mut *conn).await?;
    Ok(rows.into_iter().map(|r| r.0).collect())
}

async fn exec(conn: &mut SqliteConnection, stmt: &str) -> Result<()> {
    sqlx::raw_sql(sqlx::AssertSqlSafe(stmt)).execute(&mut *conn).await.with_context(|| format!("migration statement failed: {}", stmt.lines().next().unwrap_or("")))?;
    Ok(())
}

/// Run one statement, skipping `DROP INDEX` of an index that is gone.
async fn exec_guarded(conn: &mut SqliteConnection, stmt: &str) -> Result<()> {
    if let Some(name) = stmt.strip_prefix("DROP INDEX ") {
        if !index_exists(conn, name.trim()).await? {
            return Ok(());
        }
    }
    exec(conn, stmt).await
}

/// 00000034: log how many rows held a status nobody writes (they are
/// mapped to a safe value), then run the revision.
async fn migrate_34(conn: &mut SqliteConnection, stmts: &[&str]) -> Result<()> {
    for (table, values) in STATUS_VALUES {
        // A table a later revision creates, or gives a status column, has no
        // rows to map yet.
        if !table_exists(conn, table).await? || !column_names(conn, table).await?.iter().any(|c| c == "status") {
            continue;
        }
        let list = values.iter().map(|v| format!("'{v}'")).collect::<Vec<_>>().join(", ");
        // Both from STATUS_VALUES, constants of this file: no input reaches the SQL.
        let sql = format!("SELECT status, COUNT(*) FROM {table} WHERE status NOT IN ({list}) GROUP BY status");
        let unknown: Vec<(String, i64)> = sqlx::query_as(sqlx::AssertSqlSafe(&*sql)).fetch_all(&mut *conn).await?;
        for (status, rows) in unknown {
            tracing::warn!("status_normalized table={} status={:?} rows={}", table, status, rows);
        }
    }
    for s in stmts {
        exec_guarded(conn, s).await?;
    }
    Ok(())
}

async fn apply(conn: &mut SqliteConnection, rev: &str, sql: &str) -> Result<()> {
    // A Windows checkout with `core.autocrlf` embeds the file with CRLF; the
    // separator and the DDL text stored in `sqlite_master` must read as LF.
    let sql = sql.replace("\r\n", "\n");
    let stmts = statements(&sql);
    let mut tx = conn.begin().await?;
    match rev {
        "00000034" => migrate_34(&mut tx, &stmts).await?,
        _ => {
            for s in &stmts {
                exec_guarded(&mut tx, s).await?;
            }
        }
    }
    tx.commit().await?;
    tracing::info!("alembic_upgrade revision={}", rev);
    Ok(())
}

/// Bring `conn` to [`ALEMBIC_HEAD`] (the body of `alembic upgrade head`).
pub async fn upgrade(conn: &mut SqliteConnection) -> Result<SchemaState> {
    let current = if table_exists(conn, "alembic_version").await? {
        let v: Option<String> = sqlx::query_scalar("SELECT version_num FROM alembic_version LIMIT 1").fetch_optional(&mut *conn).await?;
        v
    } else {
        if table_exists(conn, "chat_sessions").await? {
            bail!(
                "database has OpenAgentd tables but no alembic_version stamp. It was \
                 probably created by a pre-release v3 build with an incompatible \
                 encoding; move it aside and start again."
            );
        }
        None
    };
    if let Some(v) = &current {
        if v == ALEMBIC_HEAD {
            return Ok(SchemaState::Current);
        }
        if v.as_bytes() < MIGRATIONS[0].0.as_bytes() {
            bail!("database schema is at revision {v:?}, written by OpenAgentd v2, which this build cannot upgrade. Move the database aside to start with a new one.");
        }
        if !MIGRATIONS.iter().any(|(r, _)| r == v) {
            bail!("database schema is at revision {v:?}, which this OpenAgentd build does not know (head {ALEMBIC_HEAD}). Update OpenAgentd.");
        }
    }
    let start = current.clone().unwrap_or_default();
    for (rev, sql) in MIGRATIONS.iter() {
        if rev.as_bytes() > start.as_bytes() {
            apply(conn, rev, sql).await?;
        }
    }
    Ok(match current {
        None => SchemaState::Created,
        Some(v) => SchemaState::Upgraded(v),
    })
}

/// A database file ready for [`run_migrations`]: this process holds the locks
/// an upgrade needs, and a database about to be upgraded has been copied.
pub(crate) struct Prepared {
    file: std::path::PathBuf,
    lock: std::fs::File,
    alone: Option<std::fs::File>,
    /// Open while there is nothing to upgrade: closing a database's only
    /// connection checkpoints its log, which the start does not wait for.
    conn: Option<SqliteConnection>,
}

/// Look at the database `opts` opens, before any pool does: the copy needs
/// every connection of this process closed (see [`backup`]), and a pool
/// reopens the ones it loses.
pub(crate) async fn prepare(opts: &SqliteConnectOptions) -> Result<Prepared> {
    let mut conn = opts.connect().await?;
    let file: String =
        sqlx::query_as("PRAGMA database_list").fetch_all(&mut conn).await?.into_iter().find(|r: &(i64, String, String)| r.1 == "main").map(|r| r.2).unwrap_or_default();
    let file = std::path::PathBuf::from(file);
    let lock = migration_lock(&file)?;
    if at_head(&mut conn).await? {
        return Ok(Prepared { file, lock, alone: None, conn: Some(conn) });
    }
    let alone = wait_for_sole_use(&file).await?;
    let from = upgradable_from(&mut conn).await?;
    conn.close().await?;
    if let Some(from) = from {
        backup::before_upgrade(&file, &from).await;
    }
    Ok(Prepared { file, lock, alone: Some(alone), conn: None })
}

/// `run_migrations()`: upgrade to head with `foreign_keys=OFF` on one pooled
/// connection, serialised by the sibling `.migrate.lock` file. `prepared` is
/// `None` for an in-memory database.
pub(crate) async fn run_migrations(pool: &SqlitePool, prepared: Option<Prepared>) -> Result<SchemaState> {
    let mut conn = pool.acquire().await?;
    let (db_file, _lock, alone) = match prepared {
        Some(p) => {
            if let Some(first) = p.conn {
                first.close().await?;
            }
            (Some(p.file), Some(p.lock), p.alone)
        }
        None => (None, None, None),
    };
    sqlx::raw_sql("PRAGMA foreign_keys=OFF").execute(&mut *conn).await?;
    let res = upgrade(&mut conn).await;
    let _ = sqlx::raw_sql("PRAGMA foreign_keys=ON").execute(&mut *conn).await;
    drop(alone);
    if let Some(f) = &db_file {
        hold_shared(f)?;
    }
    let state = res.inspect_err(|e| tracing::error!("auto_migrate_failed error={}", e))?;
    if state != SchemaState::Current {
        tracing::info!("auto_migrate_complete");
    }
    if let Some(f) = &db_file {
        backup::at_head(f);
    }
    if db_file.is_some() {
        // Optimise SQLite (best-effort).
        if state == SchemaState::Current {
            // Nothing changed the schema, so the statistics are only stale,
            // and a WAL left by a crash can take a while to checkpoint: keep
            // both off the path to the server's first request.
            drop(conn);
            let pool = pool.clone();
            tokio::spawn(async move {
                if let Ok(mut conn) = pool.acquire().await {
                    optimize(&mut conn).await;
                }
            });
        } else {
            optimize(&mut conn).await;
        }
    }
    Ok(state)
}

/// Refresh stale statistics and fold the log into the database, at a
/// process's start and end. One connection: `analysis_limit` applies to the
/// connection that sets it.
///
/// The checkpoint is `PASSIVE`, which copies what it can and waits for
/// nobody. `TRUNCATE` holds the write lock while it waits for readers, so
/// each process that started beside a busy one stopped every other write for
/// the whole busy timeout. The log still shrinks: `journal_size_limit` cuts
/// it when it starts over, and the last connection to close removes it.
pub(crate) async fn optimize(conn: &mut SqliteConnection) {
    let _ = sqlx::query("PRAGMA analysis_limit=1000").execute(&mut *conn).await;
    let _ = sqlx::query("PRAGMA optimize=0x10002").execute(&mut *conn).await;
    let _ = sqlx::query("PRAGMA wal_checkpoint(PASSIVE)").execute(&mut *conn).await;
}

/// Join the processes using `db` without changing its schema: an error when
/// it is at another revision than this build's.
pub(crate) async fn join_at_head(db: &std::path::Path, conn: &mut SqliteConnection) -> Result<()> {
    let _lock = migration_lock(db)?;
    if !at_head(conn).await? {
        bail!("the session database belongs to another version of OpenAgentd than this `agentd`; update both to the same version");
    }
    hold_shared(db)
}

/// Whether the database is stamped at [`ALEMBIC_HEAD`].
async fn at_head(conn: &mut SqliteConnection) -> Result<bool> {
    if !table_exists(conn, "alembic_version").await? {
        return Ok(false);
    }
    let v: Option<String> = sqlx::query_scalar("SELECT version_num FROM alembic_version LIMIT 1").fetch_optional(&mut *conn).await?;
    Ok(v.as_deref() == Some(ALEMBIC_HEAD))
}

/// The revision [`upgrade`] would bring the database up from, if it is one of ours.
async fn upgradable_from(conn: &mut SqliteConnection) -> Result<Option<String>> {
    if !table_exists(conn, "alembic_version").await? {
        return Ok(None);
    }
    let v: Option<String> = sqlx::query_scalar("SELECT version_num FROM alembic_version LIMIT 1").fetch_optional(&mut *conn).await?;
    Ok(v.filter(|v| v != ALEMBIC_HEAD && MIGRATIONS.iter().any(|(r, _)| r == v)))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `MIGRATIONS` is written by hand, one `include_str!` per file. A file
    /// that is not listed never runs, and the database stops one revision
    /// short without an error.
    #[test]
    fn every_migration_file_is_listed_once_in_order_up_to_the_head() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("resources/migrations");
        let mut files: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        files.sort();
        let listed: Vec<String> = MIGRATIONS.iter().map(|(rev, _)| format!("{rev}.sql")).collect();
        assert_eq!(files, listed, "add each file in resources/migrations/ to MIGRATIONS in db/src/migrations.rs, in order, and raise the array length");
        assert_eq!(MIGRATIONS.last().unwrap().0, ALEMBIC_HEAD, "ALEMBIC_HEAD in db/src/migrations.rs must name the last migration");
    }

    /// DDL of a database at head (`sqlite3 openagentd.db .schema`).
    const SCHEMA_SQL: &str = r#"
CREATE TABLE alembic_version (
	version_num VARCHAR(32) NOT NULL, 
	CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);
CREATE TABLE "chat_sessions" (
	id CHAR(32) NOT NULL, 
	parent_session_id CHAR(32), 
	agent_name VARCHAR(100), 
	title VARCHAR(255), 
	scheduled_task_name VARCHAR(100), 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, 
	workspace VARCHAR NOT NULL, 
	revert JSON, 
	model VARCHAR(255), 
	thinking_level VARCHAR(50), 
	history_revision INTEGER DEFAULT '0' NOT NULL, 
	history_structure_revision INTEGER DEFAULT '0' NOT NULL, pinned_at DATETIME, last_message_at DATETIME, title_locked BOOLEAN DEFAULT 0 NOT NULL, credential_id VARCHAR(64), sent_from_session_id CHAR(32) REFERENCES chat_sessions (id) ON DELETE SET NULL, announced_workspace VARCHAR, last_error TEXT, frozen_prompt TEXT, agent_profile TEXT, 
	PRIMARY KEY (id), 
	FOREIGN KEY(parent_session_id) REFERENCES chat_sessions (id) ON DELETE CASCADE
);
CREATE TABLE session_messages (
	id CHAR(32) NOT NULL, 
	session_id CHAR(32) NOT NULL, 
	role VARCHAR(50) NOT NULL, 
	content VARCHAR, 
	reasoning_content VARCHAR, 
	tool_calls JSON, 
	tool_call_id VARCHAR(100), 
	name VARCHAR(100), 
	extra JSON, 
	created_at DATETIME NOT NULL, seq INTEGER DEFAULT '0' NOT NULL, kind VARCHAR(16) DEFAULT 'chat' NOT NULL, pinned BOOLEAN DEFAULT 0 NOT NULL, 
	PRIMARY KEY (id), 
	FOREIGN KEY(session_id) REFERENCES chat_sessions (id) ON DELETE CASCADE
);
CREATE TABLE coding_workspaces (
	id CHAR(32) NOT NULL, 
	path VARCHAR NOT NULL, 
	kind VARCHAR(20) DEFAULT 'repo' NOT NULL, 
	source_path VARCHAR, 
	name VARCHAR(255), 
	managed BOOLEAN DEFAULT 0 NOT NULL, 
	hidden BOOLEAN DEFAULT 0 NOT NULL, 
	deleted_at DATETIME, 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, 
	PRIMARY KEY (id), 
	CONSTRAINT uq_coding_workspaces_path UNIQUE (path)
);
CREATE TABLE "pending_questions" (
	id CHAR(32) NOT NULL, 
	session_id CHAR(32) NOT NULL, 
	tool_call_id VARCHAR(100) NOT NULL, 
	payload JSON NOT NULL, 
	status VARCHAR(20) DEFAULT 'pending' NOT NULL, 
	answers JSON, 
	created_at DATETIME NOT NULL, 
	answered_at DATETIME, 
	PRIMARY KEY (id), 
	FOREIGN KEY(session_id) REFERENCES chat_sessions (id) ON DELETE CASCADE
);
CREATE TABLE "scheduled_task" (
	id CHAR(32) NOT NULL, 
	name VARCHAR(100) NOT NULL, 
	schedule_type VARCHAR(20) NOT NULL, 
	at_datetime DATETIME, 
	every_seconds INTEGER, 
	cron_expression VARCHAR(100), 
	timezone VARCHAR(50) DEFAULT 'UTC' NOT NULL, 
	prompt TEXT NOT NULL, 
	session_id VARCHAR(200), 
	enabled BOOLEAN DEFAULT 1 NOT NULL, 
	status VARCHAR(20) DEFAULT 'pending' NOT NULL, 
	run_count INTEGER DEFAULT '0' NOT NULL, 
	last_run_at DATETIME, 
	last_error TEXT, 
	next_fire_at DATETIME, 
	created_at DATETIME NOT NULL, 
	updated_at DATETIME NOT NULL, 
	workspace VARCHAR NOT NULL, 
	max_runs INTEGER, 
	slug VARCHAR(100) NOT NULL, 
	PRIMARY KEY (id)
);
CREATE INDEX ix_coding_workspaces_source_path ON coding_workspaces (source_path);
CREATE INDEX ix_pending_questions_session_id ON pending_questions (session_id);
CREATE INDEX ix_pending_questions_status ON pending_questions (status);
CREATE UNIQUE INDEX uq_pending_questions_open_per_session ON pending_questions (session_id) WHERE status = 'pending';
CREATE INDEX ix_session_messages_active_summary ON session_messages (session_id, id) WHERE kind = 'summary';
CREATE INDEX ix_session_messages_session_seq_id ON session_messages (session_id, seq, id);
CREATE INDEX ix_session_messages_session_id ON session_messages (session_id, id);
CREATE INDEX ix_chat_sessions_parent_agent_created ON chat_sessions (parent_session_id, agent_name, created_at);
CREATE INDEX ix_chat_sessions_parent_created ON chat_sessions (parent_session_id, created_at, id);
CREATE INDEX ix_chat_sessions_created ON chat_sessions (created_at, id);
CREATE INDEX ix_chat_sessions_workspace_created ON chat_sessions (workspace, created_at, id);
CREATE INDEX ix_chat_sessions_last_message ON chat_sessions (last_message_at, id);
CREATE INDEX ix_chat_sessions_workspace_last_message ON chat_sessions (workspace, last_message_at, id);
CREATE INDEX ix_chat_sessions_sent_from ON chat_sessions (sent_from_session_id) WHERE sent_from_session_id IS NOT NULL;
CREATE UNIQUE INDEX ix_scheduled_task_slug ON scheduled_task (slug);
CREATE UNIQUE INDEX ix_scheduled_task_name ON scheduled_task (name);
CREATE INDEX ix_session_messages_usage ON session_messages (session_id, kind, json_extract(extra, '$.usage.cost.estimated_usd'), json_extract(extra, '$.usage.output'));
CREATE INDEX ix_session_messages_queued ON session_messages (session_id, seq, id) WHERE kind IN ('queued', 'queued_held', 'queued_passive');
CREATE INDEX ix_session_messages_tool_call_id ON session_messages (tool_call_id) WHERE tool_call_id IS NOT NULL;
CREATE INDEX ix_session_messages_pinned ON session_messages (session_id, seq, id) WHERE pinned = 1;
CREATE TABLE side_questions (
	session_id CHAR(32) NOT NULL,
	id CHAR(32) NOT NULL,
	question TEXT NOT NULL,
	answer TEXT DEFAULT '' NOT NULL,
	status VARCHAR(16) NOT NULL,
	error TEXT,
	model VARCHAR(200),
	usage JSON,
	created_at DATETIME NOT NULL,
	updated_at DATETIME NOT NULL,
	PRIMARY KEY (session_id, id)
) WITHOUT ROWID;
CREATE TABLE workspace_groups (
	id CHAR(32) NOT NULL,
	name VARCHAR(80) NOT NULL,
	brief TEXT,
	color VARCHAR(16),
	created_at DATETIME NOT NULL,
	updated_at DATETIME NOT NULL,
	PRIMARY KEY (id)
);
CREATE UNIQUE INDEX uq_workspace_groups_name ON workspace_groups (name COLLATE NOCASE);
CREATE TABLE workspace_group_members (
	group_id CHAR(32) NOT NULL REFERENCES workspace_groups (id) ON DELETE CASCADE,
	path VARCHAR NOT NULL,
	created_at DATETIME NOT NULL,
	PRIMARY KEY (group_id, path)
);
CREATE INDEX ix_workspace_group_members_path ON workspace_group_members (path);
CREATE TABLE session_goals (
	session_id CHAR(32) NOT NULL,
	id CHAR(32) NOT NULL,
	objective TEXT NOT NULL,
	status VARCHAR(16) NOT NULL,
	pause_reason VARCHAR(32),
	detail TEXT,
	max_turns INTEGER NOT NULL,
	token_budget INTEGER,
	turns_used INTEGER DEFAULT 0 NOT NULL,
	tokens_used INTEGER DEFAULT 0 NOT NULL,
	active_seconds INTEGER DEFAULT 0 NOT NULL,
	rejected_claims INTEGER DEFAULT 0 NOT NULL,
	idle_turns INTEGER DEFAULT 0 NOT NULL,
	created_at DATETIME NOT NULL,
	updated_at DATETIME NOT NULL,
	ended_at DATETIME,
	PRIMARY KEY (session_id, id)
) WITHOUT ROWID;
CREATE UNIQUE INDEX uq_session_goals_live ON session_goals (session_id) WHERE status IN ('active', 'paused');
CREATE TABLE inflight_turns (
	session_id CHAR(32) NOT NULL,
	started_at DATETIME NOT NULL,
	restart_resumes INTEGER DEFAULT 0 NOT NULL, status VARCHAR(16) DEFAULT 'running' NOT NULL,
	PRIMARY KEY (session_id)
);
CREATE TRIGGER ck_pending_questions_status_insert BEFORE INSERT ON pending_questions WHEN NEW.status NOT IN ('pending', 'answered', 'dismissed', 'superseded', 'expired') BEGIN SELECT RAISE(ABORT, 'pending_questions.status must be pending, answered, dismissed, superseded or expired'); END;
CREATE TRIGGER ck_pending_questions_status_update BEFORE UPDATE OF status ON pending_questions WHEN NEW.status NOT IN ('pending', 'answered', 'dismissed', 'superseded', 'expired') BEGIN SELECT RAISE(ABORT, 'pending_questions.status must be pending, answered, dismissed, superseded or expired'); END;
CREATE TRIGGER ck_side_questions_status_insert BEFORE INSERT ON side_questions WHEN NEW.status NOT IN ('streaming', 'done', 'error', 'stopped') BEGIN SELECT RAISE(ABORT, 'side_questions.status must be streaming, done, error or stopped'); END;
CREATE TRIGGER ck_side_questions_status_update BEFORE UPDATE OF status ON side_questions WHEN NEW.status NOT IN ('streaming', 'done', 'error', 'stopped') BEGIN SELECT RAISE(ABORT, 'side_questions.status must be streaming, done, error or stopped'); END;
CREATE TRIGGER ck_session_goals_status_insert BEFORE INSERT ON session_goals WHEN NEW.status NOT IN ('active', 'paused', 'achieved', 'cleared') BEGIN SELECT RAISE(ABORT, 'session_goals.status must be active, paused, achieved or cleared'); END;
CREATE TRIGGER ck_session_goals_status_update BEFORE UPDATE OF status ON session_goals WHEN NEW.status NOT IN ('active', 'paused', 'achieved', 'cleared') BEGIN SELECT RAISE(ABORT, 'session_goals.status must be active, paused, achieved or cleared'); END;
CREATE TRIGGER ck_scheduled_task_status_insert BEFORE INSERT ON scheduled_task WHEN NEW.status NOT IN ('pending', 'running', 'paused', 'completed', 'failed') BEGIN SELECT RAISE(ABORT, 'scheduled_task.status must be pending, running, paused, completed or failed'); END;
CREATE TRIGGER ck_scheduled_task_status_update BEFORE UPDATE OF status ON scheduled_task WHEN NEW.status NOT IN ('pending', 'running', 'paused', 'completed', 'failed') BEGIN SELECT RAISE(ABORT, 'scheduled_task.status must be pending, running, paused, completed or failed'); END;
CREATE TABLE delegations (
	id CHAR(32) NOT NULL,
	sender_session_id CHAR(32) NOT NULL REFERENCES chat_sessions (id) ON DELETE CASCADE,
	session_id CHAR(32) NOT NULL REFERENCES chat_sessions (id) ON DELETE CASCADE,
	handle VARCHAR(100) NOT NULL,
	profile VARCHAR(100),
	status VARCHAR(16) NOT NULL,
	detail TEXT,
	created_at DATETIME NOT NULL,
	updated_at DATETIME NOT NULL,
	PRIMARY KEY (id)
);
CREATE UNIQUE INDEX uq_delegations_link ON delegations (sender_session_id, session_id);
CREATE UNIQUE INDEX uq_delegations_handle ON delegations (sender_session_id, handle COLLATE NOCASE);
CREATE INDEX ix_delegations_session ON delegations (session_id);
CREATE INDEX ix_delegations_waiting ON delegations (sender_session_id) WHERE status IN ('working', 'stalled');
CREATE TRIGGER ck_delegations_status_insert BEFORE INSERT ON delegations WHEN NEW.status NOT IN ('working', 'stalled', 'notified', 'answered', 'stopped', 'handed_off') BEGIN SELECT RAISE(ABORT, 'delegations.status must be working, stalled, notified, answered, stopped or handed_off'); END;
CREATE TRIGGER ck_delegations_status_update BEFORE UPDATE OF status ON delegations WHEN NEW.status NOT IN ('working', 'stalled', 'notified', 'answered', 'stopped', 'handed_off') BEGIN SELECT RAISE(ABORT, 'delegations.status must be working, stalled, notified, answered, stopped or handed_off'); END;
CREATE TRIGGER ck_inflight_turns_status_insert BEFORE INSERT ON inflight_turns WHEN NEW.status NOT IN ('running', 'completed', 'failed', 'stopped') BEGIN SELECT RAISE(ABORT, 'inflight_turns.status must be running, completed, failed or stopped'); END;
CREATE TRIGGER ck_inflight_turns_status_update BEFORE UPDATE OF status ON inflight_turns WHEN NEW.status NOT IN ('running', 'completed', 'failed', 'stopped') BEGIN SELECT RAISE(ABORT, 'inflight_turns.status must be running, completed, failed or stopped'); END;
"#;

    async fn master(conn: &mut SqliteConnection) -> Vec<(String, String, String, Option<String>)> {
        sqlx::query_as("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY rowid").fetch_all(&mut *conn).await.unwrap()
    }

    #[tokio::test]
    async fn replay_matches_head_schema() {
        let mut a = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        assert_eq!(upgrade(&mut a).await.unwrap(), SchemaState::Created);
        let v: String = sqlx::query_scalar("SELECT version_num FROM alembic_version").fetch_one(&mut a).await.unwrap();
        assert_eq!(v, ALEMBIC_HEAD);
        assert_eq!(upgrade(&mut a).await.unwrap(), SchemaState::Current);
        let mut b = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        sqlx::raw_sql(SCHEMA_SQL).execute(&mut b).await.unwrap();
        let (ma, mb) = (master(&mut a).await, master(&mut b).await);
        let norm = |m: Vec<(String, String, String, Option<String>)>| {
            let mut v: Vec<_> = m.into_iter().map(|(t, n, tb, s)| (t, n, tb, s.map(|s| s.trim().to_string()))).collect();
            v.sort();
            v
        };
        assert_eq!(norm(ma), norm(mb));
    }

    /// A database at the baseline upgrades to head, with or without the
    /// session-message indexes the first builds created on open.
    #[tokio::test]
    async fn baseline_upgrades_to_head() {
        for had_indexes in [false, true] {
            let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
            apply(&mut conn, MIGRATIONS[0].0, MIGRATIONS[0].1).await.unwrap();
            if had_indexes {
                exec(&mut conn, "CREATE INDEX ix_session_messages_queued ON session_messages (session_id, seq, id) WHERE kind = 'queued'").await.unwrap();
            }
            assert_eq!(upgrade(&mut conn).await.unwrap(), SchemaState::Upgraded("00000022".into()));
            for (kind, name) in
                [("index", "ix_session_messages_usage"), ("index", "ix_session_messages_queued"), ("index", "ix_session_messages_pinned"), ("table", "side_questions")]
            {
                let found: Option<i64> =
                    sqlx::query_scalar("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?").bind(kind).bind(name).fetch_optional(&mut conn).await.unwrap();
                assert!(found.is_some(), "{name} missing (had_indexes={had_indexes})");
            }
            let v: String = sqlx::query_scalar("SELECT version_num FROM alembic_version").fetch_one(&mut conn).await.unwrap();
            assert_eq!(v, ALEMBIC_HEAD);
        }
    }

    /// A database a v2 install left before the baseline is refused, with
    /// what to do, and left untouched.
    #[tokio::test]
    async fn a_v2_database_before_the_baseline_is_refused() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        exec(&mut conn, "CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL PRIMARY KEY)").await.unwrap();
        exec(&mut conn, "INSERT INTO alembic_version (version_num) VALUES ('00000019')").await.unwrap();
        let err = upgrade(&mut conn).await.unwrap_err().to_string();
        assert!(err.contains("OpenAgentd v2") && err.contains("Move the database aside"), "{err}");
        let v: String = sqlx::query_scalar("SELECT version_num FROM alembic_version").fetch_one(&mut conn).await.unwrap();
        assert_eq!(v, "00000019");
    }

    /// Windows checkouts with `core.autocrlf` embed the revision files with
    /// CRLF. They must replay to exactly the schema text an LF build writes.
    #[tokio::test]
    async fn crlf_revision_files_replay_like_lf() {
        let mut lf = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        upgrade(&mut lf).await.unwrap();
        let mut crlf = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter() {
            // From LF first: on a Windows CI checkout `sql` is already CRLF.
            apply(&mut crlf, rev, &sql.replace("\r\n", "\n").replace('\n', "\r\n")).await.unwrap();
        }
        assert_eq!(master(&mut crlf).await, master(&mut lf).await);
    }

    /// 00000025 backfills `last_message_at` from each session's newest
    /// non-summary message, and an empty session from its creation.
    #[tokio::test]
    async fn last_message_at_backfills_from_messages() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter().take_while(|(r, _)| *r <= "00000024") {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        let session = |id: &str| {
            format!("INSERT INTO chat_sessions (id, created_at, updated_at, workspace) VALUES ('{id}', '2026-01-01 00:00:00.000000', '2026-06-01 00:00:00.000000', '/w')")
        };
        exec(&mut conn, &session("used")).await.unwrap();
        exec(&mut conn, &session("empty")).await.unwrap();
        for (id, at, kind) in [("m1", "2026-02-01 00:00:00.000000", "chat"), ("m2", "2026-03-01 00:00:00.000000", "chat"), ("m3", "2026-04-01 00:00:00.000000", "summary")] {
            exec(&mut conn, &format!("INSERT INTO session_messages (id, session_id, role, created_at, kind) VALUES ('{id}', 'used', 'user', '{at}', '{kind}')")).await.unwrap();
        }
        assert_eq!(upgrade(&mut conn).await.unwrap(), SchemaState::Upgraded("00000024".into()));
        let rows: Vec<(String, String)> = sqlx::query_as("SELECT id, last_message_at FROM chat_sessions ORDER BY id").fetch_all(&mut conn).await.unwrap();
        assert_eq!(rows, vec![("empty".into(), "2026-01-01 00:00:00.000000".into()), ("used".into(), "2026-03-01 00:00:00.000000".into())]);
    }

    /// 00000026 keeps the scheduled-task mark only on sessions the scheduler
    /// owns (`session_id: "auto"`, a UUIDv5 id) and clears it from the user's
    /// own sessions (UUIDv7) that a task once ran in.
    #[tokio::test]
    async fn scheduled_task_mark_stays_only_on_scheduler_owned_sessions() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter().take_while(|(r, _)| *r <= "00000025") {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        let owned = uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_URL, b"scheduler:nightly").simple().to_string();
        let users = uuid::Uuid::now_v7().simple().to_string();
        for (id, mark) in [(owned.as_str(), "'nightly'"), (users.as_str(), "'recheck'"), ("unmarked", "NULL")] {
            exec(
                &mut conn,
                &format!("INSERT INTO chat_sessions (id, created_at, updated_at, workspace, scheduled_task_name) VALUES ('{id}', '2026-01-01 00:00:00.000000', '2026-01-01 00:00:00.000000', '/w', {mark})"),
            )
            .await
            .unwrap();
        }
        assert_eq!(upgrade(&mut conn).await.unwrap(), SchemaState::Upgraded("00000025".into()));
        let mark = |id: String| sqlx::query_scalar::<_, Option<String>>("SELECT scheduled_task_name FROM chat_sessions WHERE id = ?").bind(id);
        assert_eq!(mark(owned).fetch_one(&mut conn).await.unwrap().as_deref(), Some("nightly"));
        assert_eq!(mark(users).fetch_one(&mut conn).await.unwrap(), None);
        assert_eq!(mark("unmarked".into()).fetch_one(&mut conn).await.unwrap(), None);
    }

    /// 00000031 links a session to the one whose workspace send started it:
    /// its first user message carries `extra.sent_from`. A session the user
    /// started, which only later got a message from another workspace, and
    /// a sender that no longer exists stay unlinked.
    #[tokio::test]
    async fn sent_from_session_backfills_from_the_first_user_message() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter().take_while(|(r, _)| *r <= "00000030") {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        let origin = uuid::Uuid::now_v7();
        let id = |u: &uuid::Uuid| u.simple().to_string();
        let (started, own, orphan) = (uuid::Uuid::now_v7(), uuid::Uuid::now_v7(), uuid::Uuid::now_v7());
        for s in [&origin, &started, &own, &orphan] {
            exec(
                &mut conn,
                &format!(
                    "INSERT INTO chat_sessions (id, created_at, updated_at, workspace) VALUES ('{}', '2026-01-01 00:00:00.000000', '2026-01-01 00:00:00.000000', '/w')",
                    id(s)
                ),
            )
            .await
            .unwrap();
        }
        let from = |u: &uuid::Uuid| format!(r#"'{{"sent_from": {{"session_id": "{}", "workspace": "/app"}}}}'"#, u.hyphenated());
        let msg = |n: &str, sid: &uuid::Uuid, seq: i64, kind: &str, extra: String| {
            format!("INSERT INTO session_messages (id, session_id, role, created_at, seq, kind, extra) VALUES ('{n}', '{}', 'user', '2026-01-01 00:00:00.000000', {seq}, '{kind}', {extra})", id(sid))
        };
        // A hidden mode note may come first; it is not the request.
        exec(&mut conn, &msg("n1", &started, 1, "note", "NULL".into())).await.unwrap();
        exec(&mut conn, &msg("m1", &started, 2, "chat", from(&origin))).await.unwrap();
        exec(&mut conn, &msg("m2", &own, 1, "chat", "NULL".into())).await.unwrap();
        exec(&mut conn, &msg("m3", &own, 2, "chat", from(&origin))).await.unwrap();
        exec(&mut conn, &msg("m4", &orphan, 1, "chat", from(&uuid::Uuid::now_v7()))).await.unwrap();
        assert_eq!(upgrade(&mut conn).await.unwrap(), SchemaState::Upgraded("00000030".into()));
        let link = |s: &uuid::Uuid| sqlx::query_scalar::<_, Option<String>>("SELECT sent_from_session_id FROM chat_sessions WHERE id = ?").bind(id(s));
        assert_eq!(link(&started).fetch_one(&mut conn).await.unwrap(), Some(id(&origin)));
        assert_eq!(link(&own).fetch_one(&mut conn).await.unwrap(), None);
        assert_eq!(link(&orphan).fetch_one(&mut conn).await.unwrap(), None);
        assert_eq!(link(&origin).fetch_one(&mut conn).await.unwrap(), None);
    }

    /// 00000034 maps a status nobody writes to a safe one, and from then on
    /// the database refuses one.
    #[tokio::test]
    async fn status_columns_hold_known_values_only() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter().take_while(|(r, _)| *r <= "00000033") {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        let now = "2026-01-01 00:00:00.000000";
        exec(
            &mut conn,
            &format!("INSERT INTO side_questions (session_id, id, question, answer, status, created_at, updated_at) VALUES ('s', 'a', 'q', '', 'thinking', '{now}', '{now}')"),
        )
        .await
        .unwrap();
        exec(
            &mut conn,
            &format!("INSERT INTO session_goals (session_id, id, objective, status, max_turns, created_at, updated_at) VALUES ('s', 'g', 'o', 'won', 5, '{now}', '{now}')"),
        )
        .await
        .unwrap();
        assert_eq!(upgrade(&mut conn).await.unwrap(), SchemaState::Upgraded("00000033".into()));

        let side: String = sqlx::query_scalar("SELECT status FROM side_questions").fetch_one(&mut conn).await.unwrap();
        let goal: (String, Option<String>) = sqlx::query_as("SELECT status, ended_at FROM session_goals").fetch_one(&mut conn).await.unwrap();
        assert_eq!((side.as_str(), goal.0.as_str(), goal.1.is_some()), ("stopped", "cleared", true));

        let err = format!("{:#}", exec(&mut conn, "UPDATE side_questions SET status = 'thinking'").await.unwrap_err());
        assert!(err.contains("side_questions.status must be streaming, done, error or stopped"), "{err}");
        let insert = format!("INSERT INTO session_goals (session_id, id, objective, status, max_turns, created_at, updated_at) VALUES ('t', 'h', 'o', 'won', 5, '{now}', '{now}')");
        assert!(exec(&mut conn, &insert).await.is_err());
        for (table, values) in STATUS_VALUES {
            // 00000034 for the tables it found; a later table brings its own.
            let sql: String = MIGRATIONS.iter().filter(|(r, _)| *r >= "00000034").map(|(_, s)| *s).collect();
            let list = values.iter().map(|v| format!("'{v}'")).collect::<Vec<_>>().join(", ");
            assert!(sql.contains(&format!("ON {table} WHEN NEW.status NOT IN ({list})")), "{table}: the triggers and STATUS_VALUES disagree");
        }
    }

    /// 00000036 gives a held message its own kind and strips the two `extra`
    /// keys the queue used to carry: an old database loads, and its held
    /// rows stay held.
    #[tokio::test]
    async fn held_messages_get_their_own_kind() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter().take_while(|(r, _)| *r <= "00000035") {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        let now = "2026-01-01 00:00:00.000000";
        exec(&mut conn, &format!("INSERT INTO chat_sessions (id, created_at, updated_at, workspace) VALUES ('s', '{now}', '{now}', '/w')")).await.unwrap();
        for (id, kind, extra) in [
            ("steer", "queued", r#"{"queue_status": "queued", "queued_at": "t"}"#),
            ("held", "queued", r#"{"queue_status": "queued", "hold_until_turn_end": true, "queued_at": "t"}"#),
            ("held_text", "queued", r#"{"hold_until_turn_end": "true"}"#),
            ("not_held", "queued", r#"{"hold_until_turn_end": false}"#),
            ("chat", "chat", r#"{"keep": 1}"#),
        ] {
            exec(&mut conn, &format!("INSERT INTO session_messages (id, session_id, role, created_at, kind, extra) VALUES ('{id}', 's', 'user', '{now}', '{kind}', '{extra}')"))
                .await
                .unwrap();
        }
        assert_eq!(upgrade(&mut conn).await.unwrap(), SchemaState::Upgraded("00000035".into()));
        let rows: Vec<(String, String, Option<String>)> = sqlx::query_as("SELECT id, kind, extra FROM session_messages ORDER BY id").fetch_all(&mut conn).await.unwrap();
        let kinds: Vec<(&str, &str)> = rows.iter().map(|r| (r.0.as_str(), r.1.as_str())).collect();
        assert_eq!(kinds, [("chat", "chat"), ("held", "queued_held"), ("held_text", "queued_held"), ("not_held", "queued"), ("steer", "queued")]);
        for (id, _, extra) in &rows {
            let extra = extra.as_deref().unwrap_or("");
            assert!(!extra.contains("queue_status") && !extra.contains("hold_until_turn_end"), "{id}: {extra}");
        }
        let kept = rows.iter().find(|r| r.0 == "steer").and_then(|r| r.2.as_deref()).unwrap();
        assert!(kept.contains("queued_at"), "{kept}");
    }

    /// 00000044 expires an open plan review an older build held the turn
    /// on and tells its call to submit again; other open questions stay.
    /// The `interaction_mode` column goes.
    #[tokio::test]
    async fn open_plan_reviews_expire_and_interaction_mode_goes() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter().take_while(|(r, _)| *r <= "00000043") {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        let now = "2026-01-01 00:00:00.000000";
        for s in ["a", "b"] {
            exec(&mut conn, &format!("INSERT INTO chat_sessions (id, created_at, updated_at, workspace) VALUES ('{s}', '{now}', '{now}', '/w')")).await.unwrap();
        }
        for (id, sid, call, payload) in [("q1", "a", "c1", r#"{"kind": "plan_review", "plan_revision": 1}"#), ("q2", "b", "c2", r#"{"kind": "plan_approval", "plan_revision": 2}"#)]
        {
            exec(
                &mut conn,
                &format!(
                    "INSERT INTO pending_questions (id, session_id, tool_call_id, payload, status, created_at) VALUES ('{id}', '{sid}', '{call}', '{payload}', 'pending', '{now}')"
                ),
            )
            .await
            .unwrap();
            exec(
                &mut conn,
                &format!("INSERT INTO session_messages (id, session_id, role, content, tool_call_id, created_at, extra) VALUES ('m{id}', '{sid}', 'tool', 'waiting', '{call}', '{now}', '{{\"pending_question\": true, \"keep\": 1}}')"),
            )
            .await
            .unwrap();
        }
        assert_eq!(upgrade(&mut conn).await.unwrap(), SchemaState::Upgraded("00000043".into()));

        let q: Vec<(String, String, Option<String>)> = sqlx::query_as("SELECT id, status, answered_at FROM pending_questions ORDER BY id").fetch_all(&mut conn).await.unwrap();
        assert_eq!((q[0].1.as_str(), q[0].2.as_ref().map(String::len)), ("expired", Some(26)), "{q:?}");
        // 00000047 then releases the plan_approval row this revision left pending.
        assert_eq!((q[1].1.as_str(), q[1].2.as_ref().map(String::len)), ("expired", Some(26)), "{q:?}");
        let m: Vec<(String, String, String)> = sqlx::query_as("SELECT id, content, extra FROM session_messages ORDER BY id").fetch_all(&mut conn).await.unwrap();
        assert!(m[0].1.starts_with("This plan review was closed by an update.") && !m[0].2.contains("pending_question") && m[0].2.contains("keep"), "{m:?}");
        assert_eq!(m[1].1, "Submitted plan revision 2 for review. It stays ready to review while you reply. Do not implement it until the human approves; their decision arrives as a later message.");
        assert!(!m[1].2.contains("pending_question") && m[1].2.contains("keep"), "{m:?}");
        let revs: Vec<(String, i64)> = sqlx::query_as("SELECT id, history_revision FROM chat_sessions ORDER BY id").fetch_all(&mut conn).await.unwrap();
        assert_eq!(revs, [("a".to_string(), 1), ("b".to_string(), 1)]);
        assert!(!column_names(&mut conn, "chat_sessions").await.unwrap().iter().any(|c| c == "interaction_mode"));
    }

    /// 00000047 releases an open plan_approval question: the tool row becomes
    /// the submit sentence (a saved report leads), the question expires, and
    /// a plain question plus an already-answered plan question stay.
    #[tokio::test]
    async fn open_plan_approval_questions_release_the_turn() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter().take_while(|(r, _)| *r <= "00000046") {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        let now = "2026-01-01 00:00:00.000000";
        for s in ["a", "b", "c"] {
            exec(&mut conn, &format!("INSERT INTO chat_sessions (id, created_at, updated_at, workspace) VALUES ('{s}', '{now}', '{now}', '/w')")).await.unwrap();
        }
        let sentence = "Submitted plan revision 4 for review. It stays ready to review while you reply. Do not implement it until the human approves; their decision arrives as a later message.";
        let rows = [
            ("q1", "a", "c1", r#"{"kind": "plan_approval", "plan_revision": 4, "saved": "Plan saved as revision 4 (2 lines) at p.md."}"#, "pending"),
            ("q2", "b", "c2", r#"{"kind": "plan_approval", "plan_revision": 1}"#, "answered"),
            ("q3", "c", "c3", r#"{"questions": []}"#, "pending"),
        ];
        for (id, sid, call, payload, status) in rows {
            exec(
                &mut conn,
                &format!("INSERT INTO pending_questions (id, session_id, tool_call_id, payload, status, created_at) VALUES ('{id}', '{sid}', '{call}', '{payload}', '{status}', '{now}')"),
            )
            .await
            .unwrap();
            exec(
                &mut conn,
                &format!("INSERT INTO session_messages (id, session_id, role, content, tool_call_id, created_at, extra) VALUES ('m{id}', '{sid}', 'tool', 'waiting', '{call}', '{now}', '{{\"pending_question\": true, \"keep\": 1}}')"),
            )
            .await
            .unwrap();
        }
        // IDs can repeat. An interrupted answer may even leave an older placeholder flagged.
        exec(&mut conn, "UPDATE session_messages SET seq = 3 WHERE id = 'mq1'").await.unwrap();
        exec(
            &mut conn,
            &format!(
                "INSERT INTO session_messages (id, session_id, role, content, tool_call_id, created_at, seq, extra) VALUES
                ('older', 'a', 'tool', 'done', 'c1', '{now}', 1, '{{}}'),
                ('stale', 'a', 'tool', 'waiting', 'c1', '{now}', 2, '{{\"pending_question\": true}}')"
            ),
        )
        .await
        .unwrap();
        assert_eq!(upgrade(&mut conn).await.unwrap(), SchemaState::Upgraded("00000046".into()));
        let q: Vec<(String, String)> = sqlx::query_as("SELECT id, status FROM pending_questions ORDER BY id").fetch_all(&mut conn).await.unwrap();
        assert_eq!(q, [("q1".into(), "expired".into()), ("q2".into(), "answered".into()), ("q3".into(), "pending".into())]);
        let m: Vec<(String, String, String)> = sqlx::query_as("SELECT id, content, extra FROM session_messages ORDER BY id").fetch_all(&mut conn).await.unwrap();
        assert_eq!(m[3].1, "done");
        assert_eq!(m[4].1, "waiting");
        assert_eq!(m[0].1, format!("Plan saved as revision 4 (2 lines) at p.md.\n{sentence}"));
        assert!(!m[0].2.contains("pending_question") && m[0].2.contains("keep"), "{}", m[0].2);
        assert_eq!(m[1].1, "waiting");
        assert!(m[1].2.contains("pending_question"), "{}", m[1].2);
        assert_eq!(m[2].1, "waiting");
        assert!(m[2].2.contains("pending_question"), "{}", m[2].2);
        let revs: Vec<(String, i64)> = sqlx::query_as("SELECT id, history_revision FROM chat_sessions ORDER BY id").fetch_all(&mut conn).await.unwrap();
        assert_eq!(revs, [("a".into(), 1), ("b".into(), 0), ("c".into(), 0)]);
    }

    /// 00000046 rebuilds the questions table: every row stays, and an id used
    /// before can be used again.
    #[tokio::test]
    async fn questions_survive_dropping_the_unique_call_id() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter().take_while(|(r, _)| *r <= "00000045") {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        let now = "2026-01-01 00:00:00.000000";
        exec(&mut conn, &format!("INSERT INTO chat_sessions (id, created_at, updated_at, workspace) VALUES ('a', '{now}', '{now}', '/w'), ('b', '{now}', '{now}', '/w')"))
            .await
            .unwrap();
        let ask = |id: &str, sid: &str, call: &str, status: &str| {
            format!("INSERT INTO pending_questions (id, session_id, tool_call_id, payload, status, answers, created_at) VALUES ('{id}', '{sid}', '{call}', '{{}}', '{status}', '[1]', '{now}')")
        };
        exec(&mut conn, &ask("q1", "a", "c:0", "answered")).await.unwrap();
        exec(&mut conn, &ask("q2", "a", "c:1", "pending")).await.unwrap();
        upgrade(&mut conn).await.unwrap();
        let rows: Vec<(String, String, String, String, String)> =
            sqlx::query_as("SELECT id, session_id, tool_call_id, status, answers FROM pending_questions ORDER BY id").fetch_all(&mut conn).await.unwrap();
        let row = |id: &str, call: &str, status: &str| (id.into(), "a".into(), call.into(), status.into(), "[1]".into());
        assert_eq!(rows, [row("q1", "c:0", "answered"), row("q2", "c:1", "pending")]);
        exec(&mut conn, &ask("q3", "b", "c:0", "pending")).await.unwrap();
        assert!(exec(&mut conn, &ask("q4", "b", "c:2", "pending")).await.is_err(), "still one open question per session");
        assert!(exec(&mut conn, &ask("q5", "a", "c:3", "bogus")).await.is_err(), "still only known statuses");
    }

    /// 00000045 marks the runs an older build left unmarked with their
    /// task's name and titles them "Run N"; a task's own "auto" session (already
    /// marked) and other sessions keep their titles.
    #[tokio::test]
    async fn old_scheduled_runs_are_marked_and_titled() {
        let mut conn = SqliteConnection::connect("sqlite::memory:").await.unwrap();
        for (rev, sql) in MIGRATIONS.iter().take_while(|(r, _)| *r <= "00000044") {
            apply(&mut conn, rev, sql).await.unwrap();
        }
        let now = "2026-01-01 00:00:00.000000";
        for (id, title, mark) in [
            ("a", "[Scheduled Task: Nightly tests]\nRun 6 of task slug 'nightly-tests', due 2026-12-20 02:00 UTC.", "NULL"),
            ("b", "[Scheduled Task: PR triage]\nRun 12 of 30 of task slug 'pr-triage', started", "NULL"),
            ("c", "[Scheduled Task: Cut off]", "NULL"),
            ("d", "[Scheduled Task: Auto one]\nRun 3 of task slug 'auto-one'.", "'Auto one'"),
            ("e", "Fix the [Scheduled Task: x] parser", "NULL"),
        ] {
            exec(
                &mut conn,
                &format!(
                    "INSERT INTO chat_sessions (id, created_at, updated_at, workspace, title, scheduled_task_name) VALUES ('{id}', '{now}', '{now}', '/w', '{}', {mark})",
                    title.replace('\'', "''")
                ),
            )
            .await
            .unwrap();
        }
        assert_eq!(upgrade(&mut conn).await.unwrap(), SchemaState::Upgraded("00000044".into()));
        let rows: Vec<(String, Option<String>, Option<String>)> =
            sqlx::query_as("SELECT id, title, scheduled_task_name FROM chat_sessions ORDER BY id").fetch_all(&mut conn).await.unwrap();
        let rows: Vec<(&str, Option<&str>, Option<&str>)> = rows.iter().map(|r| (r.0.as_str(), r.1.as_deref(), r.2.as_deref())).collect();
        assert_eq!(rows[0], ("a", Some("Run 6"), Some("Nightly tests")));
        assert_eq!(rows[1], ("b", Some("Run 12"), Some("PR triage")));
        assert_eq!(rows[2], ("c", Some("Run"), Some("Cut off")));
        assert_eq!(rows[3], ("d", Some("[Scheduled Task: Auto one]\nRun 3 of task slug 'auto-one'."), Some("Auto one")));
        assert_eq!(rows[4], ("e", Some("Fix the [Scheduled Task: x] parser"), None));
    }
}
