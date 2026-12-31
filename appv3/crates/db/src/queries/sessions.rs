use super::messages::PROMPT;
use crate::codec::{api_dt_from, db_id, dt_db, new_id, now_db, parse_dt, parse_uuid, uuid_db};
use crate::models::ChatSession;
use crate::pool::DbPool;
use anyhow::{anyhow, Result};
use uuid::Uuid;

/// Fields for a new `chat_sessions` row. Unset fields take their defaults.
#[derive(Debug, Default, Clone)]
pub struct NewSession {
    pub id: Option<Uuid>,
    pub parent_session_id: Option<String>,
    pub agent_name: Option<String>,
    pub title: Option<String>,
    pub scheduled_task_name: Option<String>,
    pub workspace: String,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    pub credential_id: Option<String>,
    /// The profile copy, as JSON (`ChatSession::agent_profile`).
    pub agent_profile: Option<String>,
}

pub async fn create_session(pool: &DbPool, new: NewSession) -> Result<ChatSession> {
    let id = new.id.map(|u| uuid_db(&u)).unwrap_or_else(new_id);
    let now = now_db();
    sqlx::query(
        r#"INSERT INTO chat_sessions
           (id, parent_session_id, agent_name, title, scheduled_task_name,
            created_at, updated_at, workspace, revert, model, thinking_level,
            history_revision, history_structure_revision,
            last_message_at, credential_id, agent_profile)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'null', ?, ?, 0, 0, ?, ?, ?)"#,
    )
    .bind(&id)
    .bind(new.parent_session_id.as_deref().map(db_id))
    .bind(new.agent_name)
    .bind(new.title)
    .bind(new.scheduled_task_name)
    .bind(&now)
    .bind(&now)
    .bind(new.workspace)
    .bind(new.model)
    .bind(new.thinking_level)
    .bind(&now)
    .bind(new.credential_id)
    .bind(new.agent_profile)
    .execute(pool)
    .await?;
    get_session(pool, &id).await?.ok_or_else(|| anyhow!("session vanished after insert"))
}

pub async fn get_session<'e, E: sqlx::SqliteExecutor<'e>>(ex: E, id: &str) -> Result<Option<ChatSession>> {
    Ok(sqlx::query_as::<_, ChatSession>("SELECT * FROM chat_sessions WHERE id = ?").bind(db_id(id)).fetch_optional(ex).await?)
}

/// Order of [`list_sessions_page`].
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum SessionSort {
    /// Newest created first.
    #[default]
    Created,
    /// Most recent message first (`last_message_at`). Not `updated_at`: that
    /// also moves on a rename or a model or mode change, which is not use.
    Activity,
}

impl SessionSort {
    fn column(self) -> &'static str {
        match self {
            SessionSort::Created => "created_at",
            SessionSort::Activity => "last_message_at",
        }
    }
}

/// Filters for [`list_sessions_page`]. The default lists every session
/// (delegated ones too), newest created first.
#[derive(Debug, Default, Clone)]
pub struct SessionListFilter<'a> {
    /// Keep sessions in any of these paths; empty lists every workspace.
    pub workspaces: &'a [String],
    /// Keep titles containing this, matched case- and accent-insensitively
    /// (the fold in [`crate::fold`]), with `%` and `_` matched literally.
    pub title_query: Option<&'a str>,
    pub sort: SessionSort,
    /// `Some(true)` keeps only pinned sessions, `Some(false)` only unpinned.
    pub pinned: Option<bool>,
    /// Leave out the sessions an agent started with `team`, as the agents' own
    /// session lists do; the sidebar lists them like any other.
    pub top_level_only: bool,
    /// An automation's runs (sessions with `scheduled_task_name`) show as
    /// their newest run alone, per workspace and task: the sidebar folds the
    /// rest under it.
    pub fold_runs: bool,
    /// Only the runs of the automation of this name (with `workspaces`).
    pub scheduled_task: Option<&'a str>,
}

/// The clauses of `filter` past [`push_session_filters`], for a list in
/// `col` order: agents left out, runs folded or one task's runs.
fn push_list_filters(sql: &mut String, binds: &mut Vec<String>, filter: &SessionListFilter<'_>) {
    if filter.top_level_only {
        sql.push_str(" AND parent_session_id IS NULL");
    }
    if let Some(name) = filter.scheduled_task {
        sql.push_str(" AND scheduled_task_name = ?");
        binds.push(name.to_string());
    }
    if filter.fold_runs {
        let col = filter.sort.column();
        // The newest run among those the list keeps: a pinned run leaves the
        // unpinned list, so it must not hide the runs that stay in it.
        let pinned = match filter.pinned {
            Some(true) => " AND n.pinned_at IS NOT NULL",
            Some(false) => " AND n.pinned_at IS NULL",
            None => "",
        };
        sql.push_str(&format!(
            " AND (scheduled_task_name IS NULL OR NOT EXISTS (SELECT 1 FROM chat_sessions n WHERE n.scheduled_task_name = chat_sessions.scheduled_task_name \
             AND n.workspace = chat_sessions.workspace{pinned} AND (n.{col}, n.id) > (chat_sessions.{col}, chat_sessions.id)))"
        ));
    }
}

fn push_session_filters(sql: &mut String, binds: &mut Vec<String>, workspaces: &[String], title_query: Option<&str>, pinned: Option<bool>) {
    if !workspaces.is_empty() {
        sql.push_str(&format!(" AND workspace IN ({})", vec!["?"; workspaces.len()].join(",")));
        binds.extend(workspaces.iter().cloned());
    }
    if let Some(q) = title_query.filter(|q| !q.is_empty()) {
        sql.push_str(" AND fold_contains(?, title)");
        binds.push(q.to_string());
    }
    match pinned {
        Some(true) => sql.push_str(" AND pinned_at IS NOT NULL"),
        Some(false) => sql.push_str(" AND pinned_at IS NULL"),
        None => {}
    }
}

/// Appends the `before` cursor clause: rows strictly older than the
/// `"<iso sort key>|<uuid>"` cursor in `col` order. Errors on a malformed one.
fn push_before_cursor(sql: &mut String, binds: &mut Vec<String>, col: &str, cursor: &str) -> Result<()> {
    let (raw_dt, raw_id) = cursor.split_once('|').ok_or_else(|| anyhow!("invalid before cursor"))?;
    let dt = parse_dt(raw_dt).ok_or_else(|| anyhow!("invalid before cursor"))?;
    let id = parse_uuid(raw_id).ok_or_else(|| anyhow!("invalid before cursor"))?;
    sql.push_str(&format!(" AND ({col}, id) < (?, ?)"));
    binds.push(dt_db(&dt));
    binds.push(uuid_db(&id));
    Ok(())
}

/// The SELECT of one page (before its limit bind) and its binds.
fn page_sql(before: Option<&str>, filter: &SessionListFilter<'_>) -> Result<(String, Vec<String>)> {
    let col = filter.sort.column();
    let mut sql = String::from("SELECT * FROM chat_sessions WHERE 1 = 1");
    let mut binds: Vec<String> = Vec::new();
    push_session_filters(&mut sql, &mut binds, filter.workspaces, filter.title_query, filter.pinned);
    push_list_filters(&mut sql, &mut binds, filter);
    if let Some(cursor) = before.filter(|c| !c.is_empty()) {
        push_before_cursor(&mut sql, &mut binds, col, cursor)?;
    }
    sql.push_str(&format!(" ORDER BY {col} DESC, id DESC LIMIT ?"));
    Ok((sql, binds))
}

/// Cursor page of sessions, newest first.
///
/// `before` is the `"<iso sort key>|<uuid>"` cursor this returns; the key is
/// `created_at` or `last_message_at` per `filter.sort`.
/// Returns `(rows, next_cursor, has_more)`; errors on a malformed cursor.
pub async fn list_sessions_page(pool: &DbPool, before: Option<&str>, limit: i64, filter: &SessionListFilter<'_>) -> Result<(Vec<ChatSession>, Option<String>, bool)> {
    let (sql, binds) = page_sql(before, filter)?;
    let mut q = sqlx::query_as::<_, ChatSession>(sqlx::AssertSqlSafe(&*sql));
    for b in &binds {
        q = q.bind(b);
    }
    let mut rows = q.bind(limit + 1).fetch_all(pool).await?;
    let has_more = rows.len() as i64 > limit;
    rows.truncate(limit.max(0) as usize);
    let next_cursor = if has_more {
        rows.last().and_then(|last| {
            let key = match filter.sort {
                SessionSort::Created => last.created_at.as_str(),
                SessionSort::Activity => last.last_message_at.as_deref().unwrap_or(&last.created_at),
            };
            parse_dt(key).map(|dt| format!("{}|{}", api_dt_from(&dt), crate::codec::api_uuid(&last.id)))
        })
    } else {
        None
    };
    Ok((rows, next_cursor, has_more))
}

/// A session [`search_sessions`] found.
#[derive(Debug, sqlx::FromRow)]
pub struct SessionMatch {
    #[sqlx(flatten)]
    pub session: ChatSession,
    /// The newest message with the text; `None` when only the title has it.
    pub message: Option<String>,
}

/// Sessions whose title or conversation (what the user and the agent wrote)
/// contains `text`, matched case- and accent-insensitively (the fold in
/// [`crate::fold`]), most recently active first.
/// `workspace` keeps one folder's; `except` leaves one session out. Reads
/// messages without an index, so it is for a command, not for each keystroke.
pub async fn search_sessions(pool: &DbPool, text: &str, workspace: Option<&str>, except: Option<&str>, limit: i64) -> Result<Vec<SessionMatch>> {
    Ok(sqlx::query_as(
        "SELECT * FROM (SELECT s.*, (SELECT m.content FROM session_messages m WHERE m.session_id = s.id AND m.kind = 'chat' \
         AND m.role IN ('user', 'assistant') AND fold_contains(?1, m.content) ORDER BY m.seq DESC, m.id DESC LIMIT 1) AS message \
         FROM chat_sessions s WHERE (?2 IS NULL OR s.workspace = ?2) AND (?3 IS NULL OR s.id <> ?3)) \
         WHERE message IS NOT NULL OR fold_contains(?1, title) ORDER BY last_message_at DESC, id DESC LIMIT ?4",
    )
    .bind(text)
    .bind(workspace)
    .bind(except.and_then(parse_uuid).map(|id| uuid_db(&id)))
    .bind(limit)
    .fetch_all(pool)
    .await?)
}

/// How many sessions [`list_sessions_page`] would still return past
/// `cursor` (a `next_cursor` it handed out) under the same `filter`.
pub async fn count_sessions_before(pool: &DbPool, cursor: &str, filter: &SessionListFilter<'_>) -> Result<i64> {
    let mut sql = String::from("SELECT COUNT(*) FROM chat_sessions WHERE 1 = 1");
    let mut binds: Vec<String> = Vec::new();
    push_session_filters(&mut sql, &mut binds, filter.workspaces, filter.title_query, filter.pinned);
    push_list_filters(&mut sql, &mut binds, filter);
    push_before_cursor(&mut sql, &mut binds, filter.sort.column(), cursor)?;
    let mut q = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(&*sql));
    for b in &binds {
        q = q.bind(b);
    }
    Ok(q.fetch_one(pool).await?)
}

/// Every pinned session, most recently pinned first. `workspaces`
/// filters like [`SessionListFilter::workspaces`]. Pins are few, so no paging.
pub async fn list_pinned_sessions(pool: &DbPool, workspaces: &[String]) -> Result<Vec<ChatSession>> {
    let mut sql = String::from("SELECT * FROM chat_sessions WHERE 1 = 1");
    let mut binds: Vec<String> = Vec::new();
    push_session_filters(&mut sql, &mut binds, workspaces, None, Some(true));
    sql.push_str(" ORDER BY pinned_at DESC, id DESC");
    let mut q = sqlx::query_as::<_, ChatSession>(sqlx::AssertSqlSafe(&*sql));
    for b in &binds {
        q = q.bind(b);
    }
    Ok(q.fetch_all(pool).await?)
}

/// Pin (`pinned_at = now`) or unpin (`NULL`) a session. Leaves `updated_at`
/// alone (a pin is not an edit to the session); pinning an already
/// pinned session keeps its original time. `None` when the session is gone.
pub async fn set_session_pinned(pool: &DbPool, id: &str, pinned: bool) -> Result<Option<ChatSession>> {
    let sid = db_id(id);
    if pinned {
        sqlx::query("UPDATE chat_sessions SET pinned_at = ? WHERE id = ? AND pinned_at IS NULL").bind(now_db()).bind(&sid).execute(pool).await?;
    } else {
        sqlx::query("UPDATE chat_sessions SET pinned_at = NULL WHERE id = ?").bind(&sid).execute(pool).await?;
    }
    get_session(pool, &sid).await
}

/// Ids of the runs of automation `name` in `workspace`: what its folded row
/// counts, and whose states it shows.
pub async fn task_run_ids(pool: &DbPool, workspace: &str, name: &str) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar("SELECT id FROM chat_sessions WHERE workspace = ? AND scheduled_task_name = ?").bind(workspace).bind(name).fetch_all(pool).await?)
}

/// Each folder's last session activity (its newest message, or its newest
/// session's creation), in the stored form, which sorts as time: the sidebar folds workspaces idle
/// for a while.
pub async fn last_activity_by_workspace(pool: &DbPool) -> Result<std::collections::HashMap<String, String>> {
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT workspace, MAX(COALESCE(last_message_at, created_at)) FROM chat_sessions WHERE workspace IS NOT NULL AND workspace != '' GROUP BY workspace")
            .fetch_all(pool)
            .await?;
    Ok(rows.into_iter().collect())
}

/// Direct children of the given sessions, oldest first.
pub async fn list_child_sessions(pool: &DbPool, parent_ids: &[String]) -> Result<Vec<ChatSession>> {
    if parent_ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; parent_ids.len()].join(",");
    let sql = format!("SELECT * FROM chat_sessions WHERE parent_session_id IN ({placeholders}) ORDER BY created_at ASC");
    let mut q = sqlx::query_as::<_, ChatSession>(sqlx::AssertSqlSafe(&*sql));
    for id in parent_ids {
        q = q.bind(db_id(id));
    }
    Ok(q.fetch_all(pool).await?)
}

/// The sessions among `ids` (hex or hyphenated) that still exist, in no
/// particular order. Missing ids are simply absent.
pub async fn get_sessions_by_ids(pool: &DbPool, ids: &[String]) -> Result<Vec<ChatSession>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let placeholders = vec!["?"; ids.len()].join(",");
    let sql = format!("SELECT * FROM chat_sessions WHERE id IN ({placeholders})");
    let mut q = sqlx::query_as::<_, ChatSession>(sqlx::AssertSqlSafe(&*sql));
    for id in ids {
        q = q.bind(db_id(id));
    }
    Ok(q.fetch_all(pool).await?)
}

/// Record that a `workspace` send from `source` started session `id`. An
/// existing link is kept: the first sender is the one the session works for.
pub async fn set_sent_from_session(pool: &DbPool, id: &str, source: &str) -> Result<()> {
    let (sid, src) = (db_id(id), db_id(source));
    if sid == src {
        return Ok(());
    }
    sqlx::query("UPDATE chat_sessions SET sent_from_session_id = ? WHERE id = ? AND sent_from_session_id IS NULL AND EXISTS (SELECT 1 FROM chat_sessions p WHERE p.id = ?)")
        .bind(&src)
        .bind(&sid)
        .bind(&src)
        .execute(pool)
        .await?;
    Ok(())
}

/// `(id, workspace)` of every session, ids in their stored (hex) form.
/// The telemetry page uses it to attribute spans that name a session but
/// not its workspace.
pub async fn session_workspaces(pool: &DbPool) -> Result<Vec<(String, String)>> {
    Ok(sqlx::query_as::<_, (String, String)>("SELECT id, workspace FROM chat_sessions").fetch_all(pool).await?)
}

/// Newest top-level session for a workspace (what opening the workspace resumes).
pub async fn get_latest_top_level_session(pool: &DbPool, workspace: &str) -> Result<Option<ChatSession>> {
    Ok(sqlx::query_as::<_, ChatSession>(
        "SELECT * FROM chat_sessions WHERE parent_session_id IS NULL AND workspace = ? \
         ORDER BY created_at DESC LIMIT 1",
    )
    .bind(workspace)
    .fetch_optional(pool)
    .await?)
}

/// Partial update; `None` leaves a column untouched. Like SQLAlchemy's
/// dirty tracking, only columns whose value actually changes are written,
/// and `updated_at` moves only when something changed.
#[derive(Debug, Default, Clone)]
pub struct SessionUpdate {
    pub title: Option<Option<String>>,
    pub model: Option<Option<String>>,
    pub thinking_level: Option<Option<String>>,
    pub agent_name: Option<Option<String>>,
    pub workspace: Option<String>,
    pub scheduled_task_name: Option<Option<String>>,
    /// `Some(None)` clears the boundary (stores JSON `null`).
    pub revert: Option<Option<serde_json::Value>>,
    /// Set with a title the user typed; automatic retitling skips the session.
    pub title_locked: Option<bool>,
    /// `Some(None)` returns the session to Auto.
    pub credential_id: Option<Option<String>>,
}

impl SessionUpdate {
    pub fn title(t: impl Into<String>) -> Self {
        Self { title: Some(Some(t.into())), ..Default::default() }
    }
    /// A title the user typed: also locks it against automatic retitling.
    pub fn user_title(t: impl Into<String>) -> Self {
        Self { title_locked: Some(true), ..Self::title(t) }
    }
}

pub async fn update_session(pool: &DbPool, id: &str, upd: SessionUpdate) -> Result<Option<ChatSession>> {
    let sid = db_id(id);
    let Some(cur) = get_session(pool, &sid).await? else { return Ok(None) };
    let mut sets: Vec<(&str, Option<String>)> = Vec::new();
    let mut push = |col: &'static str, new: Option<String>, old: Option<String>| {
        if new != old {
            sets.push((col, new));
        }
    };
    if let Some(t) = upd.title {
        push("title", t, cur.title.clone());
    }
    if let Some(m) = upd.model {
        push("model", m, cur.model.clone());
    }
    if let Some(t) = upd.thinking_level {
        push("thinking_level", t, cur.thinking_level.clone());
    }
    if let Some(a) = upd.agent_name {
        push("agent_name", a, cur.agent_name.clone());
    }
    if let Some(w) = upd.workspace {
        push("workspace", Some(w), Some(cur.workspace.clone()));
    }
    if let Some(n) = upd.scheduled_task_name {
        push("scheduled_task_name", n, cur.scheduled_task_name.clone());
    }
    if let Some(c) = upd.credential_id {
        push("credential_id", c, cur.credential_id.clone());
    }
    if let Some(l) = upd.title_locked {
        push("title_locked", Some(i64::from(l).to_string()), Some(i64::from(cur.title_locked).to_string()));
    }
    if let Some(r) = upd.revert {
        let new = crate::codec::json_db(r.as_ref());
        let old_v = cur.revert.as_deref().and_then(|s| serde_json::from_str::<serde_json::Value>(s).ok());
        if old_v.as_ref() != Some(&r.clone().unwrap_or(serde_json::Value::Null)) {
            sets.push(("revert", Some(new)));
        }
    }
    if sets.is_empty() {
        return Ok(Some(cur));
    }
    let cols: Vec<String> = sets.iter().map(|(c, _)| format!("{c} = ?")).collect();
    let sql = format!("UPDATE chat_sessions SET {}, updated_at = ? WHERE id = ?", cols.join(", "));
    let mut q = sqlx::query(sqlx::AssertSqlSafe(&*sql));
    for (_, v) in sets {
        q = q.bind(v);
    }
    q.bind(now_db()).bind(&sid).execute(pool).await?;
    get_session(pool, &sid).await
}

/// Bump the history revision; `updated_at` moves too.
pub async fn bump_history_revision<'e, E: sqlx::SqliteExecutor<'e>>(ex: E, id: &str, structural: bool) -> Result<()> {
    let sql = if structural {
        "UPDATE chat_sessions SET history_revision = history_revision + 1, \
         history_structure_revision = history_structure_revision + 1, updated_at = ? WHERE id = ?"
    } else {
        "UPDATE chat_sessions SET history_revision = history_revision + 1, updated_at = ? WHERE id = ?"
    };
    sqlx::query(sql).bind(now_db()).bind(db_id(id)).execute(ex).await?;
    Ok(())
}

/// Record how the session's last turn ended: the error it stopped on, or
/// `None` when it ended well. The stream forgets a turn once it closes, so a
/// client that opens the chat later reads the error from here. Leaves
/// `updated_at` alone: the error is not an edit to the chat.
pub async fn set_session_last_error(pool: &DbPool, session_id: &str, error: Option<&str>) -> Result<()> {
    sqlx::query("UPDATE chat_sessions SET last_error = ? WHERE id = ? AND last_error IS NOT ?").bind(error).bind(db_id(session_id)).bind(error).execute(pool).await?;
    Ok(())
}

/// `chat_sessions.frozen_prompt`: the prompt text the session froze, a JSON
/// object of key to text (`agent::session_frozen`); `None` before any.
pub async fn session_frozen_prompt(pool: &DbPool, session_id: &str) -> Result<Option<String>> {
    let row: Option<(Option<String>,)> = sqlx::query_as("SELECT frozen_prompt FROM chat_sessions WHERE id = ?").bind(db_id(session_id)).fetch_optional(pool).await?;
    Ok(row.and_then(|r| r.0))
}

/// Store the session's frozen prompt text. Leaves `updated_at` alone: it is
/// not an edit to the chat.
pub async fn set_session_frozen_prompt(pool: &DbPool, session_id: &str, json: &str) -> Result<()> {
    sqlx::query("UPDATE chat_sessions SET frozen_prompt = ? WHERE id = ? AND frozen_prompt IS NOT ?").bind(json).bind(db_id(session_id)).bind(json).execute(pool).await?;
    Ok(())
}

/// Store the session's profile copy when it has none. `true` when this call
/// stored it; `false` when one was there already, which stays. Leaves
/// `updated_at` alone: it is not an edit to the chat.
pub async fn set_session_agent_profile_if_unset(pool: &DbPool, session_id: &str, json: &str) -> Result<bool> {
    let done = sqlx::query("UPDATE chat_sessions SET agent_profile = ? WHERE id = ? AND agent_profile IS NULL").bind(json).bind(db_id(session_id)).execute(pool).await?;
    Ok(done.rows_affected() > 0)
}

/// Move `chat_sessions.announced_workspace` from `from` to `to` and save
/// `notes` with it, in one transaction: the column never says the agent was
/// told something its history does not hold. `false`, with nothing
/// written, when the column no longer holds `from` (another caller moved
/// it first). Only `agent::workspace_note::transition` calls this.
pub async fn move_announced_workspace(pool: &DbPool, session_id: &str, from: Option<&str>, to: &str, notes: Vec<crate::NewMessage>) -> Result<bool> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let moved = sqlx::query("UPDATE chat_sessions SET announced_workspace = ? WHERE id = ? AND announced_workspace IS ?")
        .bind(to)
        .bind(db_id(session_id))
        .bind(from)
        .execute(&mut *tx)
        .await?
        .rows_affected()
        == 1;
    if moved {
        for note in notes {
            crate::save_message_id(&mut tx, session_id, note).await?;
        }
    }
    tx.commit().await?;
    Ok(moved)
}

/// Session plus all descendants (recursive), in the on-disk id form.
pub async fn session_descendants(pool: &DbPool, id: &str) -> Result<Vec<(String, String)>> {
    Ok(sqlx::query_as::<_, (String, String)>(
        r#"WITH RECURSIVE descendants(id) AS (
               SELECT id FROM chat_sessions WHERE id = ?
               UNION
               SELECT c.id FROM chat_sessions c JOIN descendants d ON c.parent_session_id = d.id
           )
           SELECT s.id, s.workspace FROM chat_sessions s WHERE s.id IN (SELECT id FROM descendants)"#,
    )
    .bind(db_id(id))
    .fetch_all(pool)
    .await?)
}

/// The session, then each session above it: deleting any of them deletes it.
/// In the on-disk id form; empty when the session does not exist.
pub async fn session_ancestors(pool: &DbPool, id: &str) -> Result<Vec<String>> {
    Ok(sqlx::query_scalar(
        r#"WITH RECURSIVE ancestors(id, parent) AS (
               SELECT id, parent_session_id FROM chat_sessions WHERE id = ?
               UNION
               SELECT p.id, p.parent_session_id FROM chat_sessions p JOIN ancestors a ON p.id = a.parent
           )
           SELECT id FROM ancestors"#,
    )
    .bind(db_id(id))
    .fetch_all(pool)
    .await?)
}

/// Delete a session tree's rows. Returns the deleted `(id, workspace)` pairs
/// (empty when the session did not exist) so callers can clean up disk state.
pub async fn delete_session_rows(pool: &DbPool, id: &str) -> Result<Vec<(String, String)>> {
    let tree = session_descendants(pool, id).await?;
    if tree.is_empty() {
        return Ok(tree);
    }
    let placeholders = vec!["?"; tree.len()].join(",");
    let mut tx = pool.begin().await?;
    for table_sql in [
        format!("DELETE FROM session_messages WHERE session_id IN ({placeholders})"),
        format!("DELETE FROM pending_questions WHERE session_id IN ({placeholders})"),
        format!("DELETE FROM side_questions WHERE session_id IN ({placeholders})"),
        format!("DELETE FROM session_goals WHERE session_id IN ({placeholders})"),
        format!("DELETE FROM chat_sessions WHERE id IN ({placeholders})"),
    ] {
        let mut q = sqlx::query(sqlx::AssertSqlSafe(&*table_sql));
        for (sid, _) in &tree {
            q = q.bind(sid);
        }
        q.execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(tree)
}

/// When the person wrote what `session_id` works on: its newest prompt, or,
/// where another agent sent that one (`extra.sent_from`), the person's
/// prompt the sender held when it sent it (`sent_at`; a row from before that
/// was recorded has only `created_at`). The Dashboard's clock counts from
/// it: `last_message_at` moves with every step.
pub async fn prompted_at(pool: &DbPool, session_id: &str) -> Result<Option<String>> {
    let sql = format!(
        "SELECT COALESCE(json_extract(extra, '$.sent_from.sent_at'), created_at), json_extract(extra, '$.sent_from.session_id') FROM session_messages \
         WHERE session_id = ? AND (?2 IS NULL OR created_at <= ?2) AND {PROMPT} ORDER BY seq DESC, id DESC LIMIT 1"
    );
    let mut sid = db_id(session_id);
    let mut sent_at: Option<String> = None;
    // Bounded: two agents can write to each other.
    for _ in 0..16 {
        let row: Option<(String, Option<String>)> = sqlx::query_as(sqlx::AssertSqlSafe(&*sql)).bind(&sid).bind(&sent_at).fetch_optional(pool).await?;
        match row {
            Some((at, None)) => return Ok(Some(at)),
            Some((at, Some(sender))) => {
                sid = db_id(&sender);
                sent_at = Some(at);
            }
            // Nothing but runtime rows: look at the session that started it.
            None => {
                let parent: Option<Option<String>> = sqlx::query_scalar("SELECT parent_session_id FROM chat_sessions WHERE id = ?").bind(&sid).fetch_optional(pool).await?;
                match parent.flatten() {
                    Some(parent) => sid = parent,
                    None => break,
                }
            }
        }
    }
    Ok(sent_at)
}

#[cfg(test)]
mod tests {
    use super::*;
    use unicode_normalization::UnicodeNormalization;

    /// A request sent to a busy agent is queued, and gets a new `created_at`
    /// when the agent takes it up: the person's later message to the sender
    /// is still not what the agent works on.
    #[tokio::test]
    async fn a_queued_request_counts_from_the_prompt_behind_it() {
        let dir = tempfile::tempdir().unwrap();
        let pool = crate::create_pool(dir.path().join("t.db")).await.unwrap();
        let lead = create_session(&pool, NewSession::default()).await.unwrap().id;
        let agent = create_session(&pool, NewSession { parent_session_id: Some(lead.clone()), ..Default::default() }).await.unwrap().id;
        let first = crate::save_message(&pool, &lead, crate::NewMessage::user("Fix the bug")).await.unwrap();
        let from = serde_json::json!({"session_id": crate::codec::api_uuid(&lead), "sent_at": crate::codec::now_db()});
        crate::save_queued_user_message(&pool, &agent, "Map the flow", Some(serde_json::Map::from_iter([("sent_from".into(), from)]))).await.unwrap();
        let later = crate::save_message(&pool, &lead, crate::NewMessage::user("Also the docs")).await.unwrap();
        crate::release_queued_user_messages(&pool, &agent, None).await.unwrap();
        assert_eq!(prompted_at(&pool, &agent).await.unwrap(), Some(first.created_at));
        assert_eq!(prompted_at(&pool, &lead).await.unwrap(), Some(later.created_at));
    }

    /// The list holds every session, so no `parent_session_id` index serves
    /// it: each order, alone and under a workspace, reads its own index in
    /// order, with no scan of the table and no sort.
    #[tokio::test]
    async fn a_page_reads_its_index_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let pool = crate::create_pool(dir.path().join("t.db")).await.unwrap();
        let cursor = "2026-01-01T00:00:00.000000Z|01a00000-0000-7000-8000-000000000001";
        let one = ["/w/app".to_string()];
        for sort in [SessionSort::Created, SessionSort::Activity] {
            for workspaces in [&[][..], &one[..]] {
                let filter = SessionListFilter { workspaces, sort, ..Default::default() };
                let (sql, binds) = page_sql(Some(cursor), &filter).unwrap();
                let explain = format!("EXPLAIN QUERY PLAN {sql}");
                let mut q = sqlx::query_as::<_, (i64, i64, i64, String)>(sqlx::AssertSqlSafe(&*explain));
                for b in &binds {
                    q = q.bind(b);
                }
                let plan = q.bind(21).fetch_all(&pool).await.unwrap().into_iter().map(|r| r.3).collect::<Vec<_>>().join("\n");
                assert!(plan.contains("USING INDEX ix_chat_sessions_") && !plan.contains("TEMP B-TREE"), "{sort:?} in {workspaces:?}: {plan}");
            }
        }
    }

    /// Title search matches case and accents: "tieng viet", "TIẾNG" and the
    /// NFD form of "tiếng Việt" all find the NFC-stored title and each other,
    /// and a `%` or `_` in the query stays literal instead of a wildcard.
    #[tokio::test]
    async fn the_title_query_matches_accents_case_and_literal_wildcards() {
        let dir = tempfile::tempdir().unwrap();
        let pool = crate::create_pool(dir.path().join("t.db")).await.unwrap();
        let nfc = create_session(&pool, NewSession { title: Some("Tiếng Việt".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let nfc_id = nfc.id.clone();
        let nfd_title = "phiên làm việc".nfd().collect::<String>();
        let nfd = create_session(&pool, NewSession { title: Some(nfd_title), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let nfd_id = nfd.id.clone();
        let percent = create_session(&pool, NewSession { title: Some("100% đúng".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let percent_id = percent.id.clone();
        // A `%` or `_` in the query is literal: these two would match a LIKE
        // wildcard, so each exact-match assertion below must leave them out.
        let _wildcard = create_session(&pool, NewSession { title: Some("100abc đúng".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let under = create_session(&pool, NewSession { title: Some("a_b".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let under_id = under.id.clone();
        let _under_x = create_session(&pool, NewSession { title: Some("axb".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let one = ["/w".to_string()];
        let nfc_query_nfd = "Tiếng Việt".nfd().collect::<String>();
        let nfd_query_nfc = "phiên làm việc".nfd().collect::<String>();
        let cases = [
            ("tieng viet", vec![nfc_id.clone()]),
            ("TIẾNG VIỆT", vec![nfc_id.clone()]),
            (nfc_query_nfd.as_str(), vec![nfc_id]),
            ("phien lam viec", vec![nfd_id.clone()]),
            (nfd_query_nfc.as_str(), vec![nfd_id]),
            ("100% đúng", vec![percent_id.clone()]),
            ("100% dung", vec![percent_id]),
            ("a_b", vec![under_id]),
        ];
        for (q, want) in cases {
            let filter = SessionListFilter { workspaces: &one, title_query: Some(q), ..Default::default() };
            let (rows, _, _) = list_sessions_page(&pool, None, 10, &filter).await.unwrap();
            let ids: Vec<_> = rows.iter().map(|r| r.id.clone()).collect();
            assert_eq!(ids, want, "title query {q:?}");
        }
    }

    /// Conversation search matches the fold in message content and titles
    /// alike: an accented query finds "TIẾNG VIỆT" in a message, "đồng"
    /// matches "ĐỒNG", and `%` and `_` stay literal.
    #[tokio::test]
    async fn the_conversation_search_matches_accents_case_and_literal_wildcards() {
        let dir = tempfile::tempdir().unwrap();
        let pool = crate::create_pool(dir.path().join("t.db")).await.unwrap();
        let accented = create_session(&pool, NewSession { title: Some("Chat one".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        crate::save_message(&pool, &accented.id, crate::NewMessage::user("Nội dung TIẾNG VIỆT ở đây")).await.unwrap();
        let stroked = create_session(&pool, NewSession { title: Some("Chat two".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        crate::save_message(&pool, &stroked.id, crate::NewMessage::assistant(Some("ĐỒNG tiền".into()))).await.unwrap();
        let percent = create_session(&pool, NewSession { title: Some("Chat three".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        crate::save_message(&pool, &percent.id, crate::NewMessage::user("100% đúng")).await.unwrap();
        let wildcard = create_session(&pool, NewSession { title: Some("Chat four".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        crate::save_message(&pool, &wildcard.id, crate::NewMessage::user("100abc đúng")).await.unwrap();
        let under = create_session(&pool, NewSession { title: Some("Chat five".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        crate::save_message(&pool, &under.id, crate::NewMessage::user("a_b")).await.unwrap();
        let under_x = create_session(&pool, NewSession { title: Some("Chat six".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        crate::save_message(&pool, &under_x.id, crate::NewMessage::user("axb")).await.unwrap();
        let found = search_sessions(&pool, "tieng viet", None, None, 10).await.unwrap();
        assert!(found.iter().any(|f| f.session.id == accented.id), "an accented query missed the message");
        assert_eq!(found.iter().find(|f| f.session.id == accented.id).unwrap().message.as_deref(), Some("Nội dung TIẾNG VIỆT ở đây"));
        let found = search_sessions(&pool, "dong tien".nfd().collect::<String>().as_str(), None, None, 10).await.unwrap();
        assert!(found.iter().any(|f| f.session.id == stroked.id), "the stroked d missed");
        let found = search_sessions(&pool, "100% đúng", None, None, 10).await.unwrap();
        assert!(found.iter().any(|f| f.session.id == percent.id), "the literal % missed");
        assert!(!found.iter().any(|f| f.session.id == wildcard.id), "the % stood in for other text");
        let found = search_sessions(&pool, "a_b", None, None, 10).await.unwrap();
        assert!(found.iter().any(|f| f.session.id == under.id), "the literal _ missed");
        assert!(!found.iter().any(|f| f.session.id == under_x.id), "the _ stood in for other text");
        // A title alone matches too.
        let only_title = create_session(&pool, NewSession { title: Some("Tiếng Việt".into()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let found = search_sessions(&pool, "TIENG VIET", None, None, 10).await.unwrap();
        assert!(found.iter().any(|f| f.session.id == only_title.id), "the title missed");
    }
}
