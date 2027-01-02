//! `session_messages` queries. Ordering is always `(seq, id)`.

use crate::api::{render_row, RenderedRow};
use crate::codec::{db_id, json_col, json_db, new_id, now_db, py_isoformat};
use crate::models::{kind, ChatSession, SessionMessage, SnapshotMark, ToolPairRow, SEQ_STEP};
use crate::pool::DbPool;
use crate::queries::queued::{enqueue, may_cancel, promote, queued_kinds, QueuedEvent, QueuedState, QUEUED_KINDS_SQL};
use crate::queries::sessions::{bump_history_revision, get_session};
use anyhow::Result;
use serde_json::{Map, Value};

/// History page size.
pub const HISTORY_PAGE_SIZE: i64 = 100;

/// Most rows the lead's first history page holds when it reaches back to the
/// latest prompt (see [`first_history_page`]).
pub const FIRST_PAGE_MAX: i64 = 500;

/// Most bytes of row bodies the lead's first history page holds: a long run of
/// large tool results stops short of its prompt (which is pinned instead) and
/// the rest pages in. Kept to at least [`FIRST_PAGE_MIN_ROWS`] rows.
pub const FIRST_PAGE_MAX_BYTES: usize = 2 * 1024 * 1024;

/// Rows the byte budget always leaves on the first page.
pub const FIRST_PAGE_MIN_ROWS: usize = 20;

/// The newest of `rows` (chronological) rendered for the wire, as many as fit
/// in `max_bytes` and at least `min_rows`; chronological. A row counts its
/// history JSON, which leaves out what display strips (a tool result's image
/// parts can be megabytes of `extra`). Rendering here is the only time a
/// page row's JSON columns are parsed: the response and its logged
/// breakdown reuse it.
fn render_within_budget(rows: &[SessionMessage], max_bytes: usize, min_rows: usize) -> Vec<RenderedRow> {
    let mut total = 0usize;
    let mut rendered = Vec::with_capacity(rows.len());
    for (kept, row) in rows.iter().rev().enumerate() {
        let r = render_row(row);
        total += r.json.get().len();
        if total > max_bytes && kept >= min_rows.max(1) {
            break;
        }
        rendered.push(r);
    }
    rendered.reverse();
    rendered
}

/// A message to persist.
#[derive(Debug, Default, Clone)]
pub struct NewMessage {
    pub role: String,
    pub content: Option<String>,
    pub reasoning_content: Option<String>,
    pub tool_calls: Option<Value>,
    pub tool_call_id: Option<String>,
    pub name: Option<String>,
    pub extra: Option<Map<String, Value>>,
    /// Explicit kind; derived from the message when `None`.
    pub kind: Option<String>,
    pub is_summary: bool,
    pub pinned: Option<bool>,
    pub seq: Option<i64>,
    pub created_at: Option<String>,
}

impl NewMessage {
    pub fn user(content: impl Into<String>) -> Self {
        Self { role: "user".into(), content: Some(content.into()), ..Default::default() }
    }
    pub fn assistant(content: Option<String>) -> Self {
        Self { role: "assistant".into(), content, ..Default::default() }
    }
    pub fn tool(call_id: impl Into<String>, name: impl Into<String>, content: impl Into<String>) -> Self {
        Self { role: "tool".into(), content: Some(content.into()), tool_call_id: Some(call_id.into()), name: Some(name.into()), ..Default::default() }
    }
}

pub async fn next_seq<'e, E: sqlx::SqliteExecutor<'e>>(ex: E, session_id: &str) -> Result<i64> {
    let max: Option<i64> = sqlx::query_scalar("SELECT MAX(seq) FROM session_messages WHERE session_id = ?").bind(db_id(session_id)).fetch_one(ex).await?;
    Ok(max.unwrap_or(0) + SEQ_STEP)
}

/// Midpoint strictly between two positions; ties when the gap is exhausted.
pub fn seq_between(prev: i64, next: i64) -> i64 {
    let gap = next - prev;
    if gap >= 2 {
        prev + gap / 2
    } else {
        prev
    }
}

pub async fn get_message<'e, E: sqlx::SqliteExecutor<'e>>(ex: E, id: &str) -> Result<Option<SessionMessage>> {
    Ok(sqlx::query_as::<_, SessionMessage>("SELECT * FROM session_messages WHERE id = ?").bind(db_id(id)).fetch_optional(ex).await?)
}

/// The values `save_message` inserts.
struct InsertRow {
    id: String,
    sid: String,
    msg: NewMessage,
    tool_calls: String,
    extra: String,
    created: String,
    kind: String,
    pinned: bool,
}

fn insert_row(session_id: &str, mut msg: NewMessage) -> InsertRow {
    let extra_hidden = msg.extra.as_ref().and_then(|e| e.get("hidden_from_user")).map(|v| !v.is_null() && v != &Value::Bool(false)).unwrap_or(false);
    let row_kind = msg.kind.clone().unwrap_or_else(|| {
        if msg.is_summary {
            kind::SUMMARY.into()
        } else if extra_hidden {
            kind::NOTE.into()
        } else {
            kind::CHAT.into()
        }
    });
    let pinned = msg
        .pinned
        .unwrap_or_else(|| row_kind == kind::NOTE && msg.extra.as_ref().and_then(|e| e.get("hidden_from_summary")).map(|v| v.as_bool().unwrap_or(!v.is_null())).unwrap_or(false));
    let extra = msg.extra.take().filter(|e| !e.is_empty()).map(Value::Object);
    let tool_calls = msg.tool_calls.take().filter(|t| !t.is_null());
    let created = msg.created_at.as_deref().and_then(crate::codec::db_dt).unwrap_or_else(now_db);
    InsertRow { id: new_id(), sid: db_id(session_id), tool_calls: json_db(tool_calls.as_ref()), extra: json_db(extra.as_ref()), created, kind: row_kind, pinned, msg }
}

// `seq` is allocated inside the INSERT: SQLite takes the write lock for the
// whole statement, so concurrent saves (a queued message while the agent
// writes its reply) cannot read the same MAX(seq).
const INSERT_MESSAGE: &str = r#"INSERT INTO session_messages
           (id, session_id, role, content, reasoning_content, tool_calls,
            tool_call_id, name, extra, created_at, seq, kind, pinned)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                   COALESCE(?, (SELECT COALESCE(MAX(seq), 0) + ? FROM session_messages WHERE session_id = ?)),
                   ?, ?)"#;

fn bind_insert<'q, O>(
    q: sqlx::query::QueryAs<'q, sqlx::Sqlite, O, sqlx::sqlite::SqliteArguments>,
    r: &'q InsertRow,
) -> sqlx::query::QueryAs<'q, sqlx::Sqlite, O, sqlx::sqlite::SqliteArguments> {
    q.bind(&r.id)
        .bind(&r.sid)
        .bind(&r.msg.role)
        .bind(&r.msg.content)
        .bind(&r.msg.reasoning_content)
        .bind(&r.tool_calls)
        .bind(&r.msg.tool_call_id)
        .bind(&r.msg.name)
        .bind(&r.extra)
        .bind(&r.created)
        .bind(r.msg.seq)
        .bind(SEQ_STEP)
        .bind(&r.sid)
        .bind(&r.kind)
        .bind(r.pinned)
}

/// A saved message is session activity: move `last_message_at` (what
/// `sort=activity` orders by and the sidebar's age shows) up to the
/// message's time. Summaries do not count: compaction is not use. `MAX`
/// keeps a back-dated row (an import) from moving it backwards; both sides
/// are the fixed-width `dt_db` form, so text order is time order.
async fn touch_session_activity<'e, E: sqlx::SqliteExecutor<'e>>(ex: E, sid: &str, at: &str) -> Result<()> {
    sqlx::query("UPDATE chat_sessions SET last_message_at = MAX(COALESCE(last_message_at, ''), ?) WHERE id = ?").bind(at).bind(sid).execute(ex).await?;
    Ok(())
}

/// Saves a message: derives `kind`/`pinned`, allocates `seq`, bumps the
/// structural revision for summaries. All of it or, on an error, nothing.
pub async fn save_message(pool: &DbPool, session_id: &str, msg: NewMessage) -> Result<SessionMessage> {
    let r = insert_row(session_id, msg);
    let sql = format!("{INSERT_MESSAGE} RETURNING *");
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let row = bind_insert(sqlx::query_as::<_, SessionMessage>(sqlx::AssertSqlSafe(&*sql)), &r).fetch_one(&mut *tx).await?;
    if r.kind == kind::SUMMARY {
        bump_history_revision(&mut *tx, &r.sid, true).await?;
    } else {
        touch_session_activity(&mut *tx, &r.sid, &r.created).await?;
    }
    tx.commit().await?;
    Ok(row)
}

/// [`save_message`] returning only the new row's id, on one connection (so a
/// batch can share a transaction). The stored row, whole tool results and
/// image parts included, is not read back.
pub async fn save_message_id(conn: &mut sqlx::SqliteConnection, session_id: &str, msg: NewMessage) -> Result<String> {
    let r = insert_row(session_id, msg);
    let sql = format!("{INSERT_MESSAGE} RETURNING id");
    let (id,): (String,) = bind_insert(sqlx::query_as(sqlx::AssertSqlSafe(&*sql)), &r).fetch_one(&mut *conn).await?;
    if r.kind == kind::SUMMARY {
        bump_history_revision(&mut *conn, &r.sid, true).await?;
    } else {
        touch_session_activity(&mut *conn, &r.sid, &r.created).await?;
    }
    Ok(id)
}

/// Update a row's content/extra in place (placeholder rewrites, usage).
pub async fn update_message_content(pool: &DbPool, id: &str, content: Option<&str>, extra: Option<&Map<String, Value>>) -> Result<()> {
    let extra_val = extra.filter(|e| !e.is_empty()).map(|e| Value::Object(e.clone()));
    sqlx::query("UPDATE session_messages SET content = ?, extra = ? WHERE id = ?").bind(content).bind(json_db(extra_val.as_ref())).bind(db_id(id)).execute(pool).await?;
    Ok(())
}

// ── Revert boundary / active summary ─────────────────────────────────────────

/// The staged undo boundary row, if any. Read it inside the transaction
/// that acts on it, as [`crate::queries::revert::cleanup_reverted_tail`]
/// does: an undo or redo can move it in between.
pub async fn revert_boundary<'e, E: sqlx::SqliteExecutor<'e>>(ex: E, session: &ChatSession) -> Result<Option<SessionMessage>> {
    let Some(mid) = session.revert_message_id() else { return Ok(None) };
    let row = get_message(ex, &mid.to_string()).await?;
    Ok(row.filter(|r| r.session_id == session.id))
}

/// Newest-created summary, optionally only those positioned before `boundary`.
pub async fn get_active_summary(pool: &DbPool, session_id: &str, boundary: Option<&SessionMessage>) -> Result<Option<SessionMessage>> {
    let sid = db_id(session_id);
    let row = match boundary {
        Some(b) => {
            sqlx::query_as::<_, SessionMessage>(
                "SELECT * FROM session_messages WHERE session_id = ? AND kind = 'summary' \
             AND (seq, id) < (?, ?) ORDER BY id DESC LIMIT 1",
            )
            .bind(&sid)
            .bind(b.seq)
            .bind(&b.id)
            .fetch_optional(pool)
            .await?
        }
        None => {
            sqlx::query_as::<_, SessionMessage>(
                "SELECT * FROM session_messages WHERE session_id = ? AND kind = 'summary' \
             ORDER BY id DESC LIMIT 1",
            )
            .bind(&sid)
            .fetch_optional(pool)
            .await?
        }
    };
    Ok(row)
}

/// Derived LLM window: pinned rows + active summary +
/// chat/note rows at/after it, before the undo boundary, `(seq, id)` order.
pub async fn llm_window_rows(pool: &DbPool, session_id: &str, exclude_queued: bool) -> Result<Vec<SessionMessage>> {
    let w = LlmWindow::load(pool, session_id, exclude_queued).await?;
    let sql = w.sql("*", "");
    Ok(w.bind(sqlx::query_as::<_, SessionMessage>(sqlx::AssertSqlSafe(&*sql))).fetch_all(pool).await?)
}

/// Assistant and tool rows of the LLM window, tool-pairing columns only.
pub async fn llm_window_tool_pairs(pool: &DbPool, session_id: &str) -> Result<Vec<ToolPairRow>> {
    let w = LlmWindow::load(pool, session_id, false).await?;
    let sql = w.sql("session_id, id, role, tool_calls, tool_call_id, created_at, seq", " AND (role = 'tool' OR (role = 'assistant' AND tool_calls IS NOT NULL))");
    Ok(w.bind(sqlx::query_as::<_, ToolPairRow>(sqlx::AssertSqlSafe(&*sql))).fetch_all(pool).await?)
}

/// Which rows the model sees: after the active summary, before the revert
/// boundary. Shared so every reader agrees on the window.
struct LlmWindow {
    sid: String,
    exclude_queued: bool,
    summary: Option<SessionMessage>,
    boundary: Option<SessionMessage>,
}

impl LlmWindow {
    async fn load(pool: &DbPool, session_id: &str, exclude_queued: bool) -> Result<Self> {
        let sid = db_id(session_id);
        // A missing session row is tolerated (no revert boundary then).
        let boundary = match get_session(pool, &sid).await? {
            Some(session) => revert_boundary(pool, &session).await?,
            None => None,
        };
        let summary = get_active_summary(pool, &sid, boundary.as_ref()).await?;
        Ok(Self { sid, exclude_queued, summary, boundary })
    }

    /// With a summary, the window is two index ranges: the pinned rows
    /// before it (`ix_session_messages_pinned`) and every row from it on
    /// (`ix_session_messages_session_seq_id`). One `pinned = 1 OR …` filter
    /// instead reads every row of the session, summarised ones included.
    /// The pinned branch names its index: without statistics for it (a
    /// database the migration just gave it) the planner walks the whole
    /// session on `ix_session_messages_session_seq_id` instead.
    /// `columns` must include `seq` and `id`: the compound orders by them.
    fn sql(&self, columns: &str, extra_filter: &str) -> String {
        let mut common = String::from(" AND kind != 'reverted'");
        if self.exclude_queued {
            common.push_str(&format!(" AND kind NOT IN {QUEUED_KINDS_SQL}"));
        }
        common.push_str(if self.summary.is_some() { " AND (kind != 'summary' OR id = ?)" } else { " AND kind != 'summary'" });
        if self.boundary.is_some() {
            common.push_str(" AND (seq, id) < (?, ?)");
        }
        common.push_str(extra_filter);
        let mut sql = if self.summary.is_some() {
            format!(
                "SELECT {columns} FROM session_messages INDEXED BY ix_session_messages_pinned WHERE session_id = ? AND pinned = 1 AND (seq, id) < (?, ?){common} \
                 UNION ALL SELECT {columns} FROM session_messages WHERE session_id = ? AND (seq, id) >= (?, ?){common}"
            )
        } else {
            format!("SELECT {columns} FROM session_messages WHERE session_id = ?{common}")
        };
        sql.push_str(" ORDER BY seq ASC, id ASC");
        sql
    }

    /// Binds in [`Self::sql`]'s order, once per branch.
    fn bind<'q, O>(
        &'q self,
        mut q: sqlx::query::QueryAs<'q, sqlx::Sqlite, O, sqlx::sqlite::SqliteArguments>,
    ) -> sqlx::query::QueryAs<'q, sqlx::Sqlite, O, sqlx::sqlite::SqliteArguments> {
        let branches = if self.summary.is_some() { 2 } else { 1 };
        for _ in 0..branches {
            q = q.bind(&self.sid);
            if let Some(s) = &self.summary {
                q = q.bind(s.seq).bind(&s.id).bind(&s.id);
            }
            if let Some(b) = &self.boundary {
                q = q.bind(b.seq).bind(&b.id);
            }
        }
        q
    }
}

// ── History (user-visible transcript) ────────────────────────────────────────

const USER_VISIBLE: &str = "kind NOT IN ('note', 'reverted')";

/// Usage totals over `session_id IN (<marks>)`, read from the indexed
/// `json_extract` values of `ix_session_messages_usage`.
fn usage_totals_sql(marks: &str) -> String {
    format!(
        "SELECT session_id, \
                CAST(COALESCE(SUM(json_extract(extra, '$.usage.cost.estimated_usd')), 0) AS REAL), \
                CAST(COALESCE(SUM(json_extract(extra, '$.usage.output')), 0) AS REAL) \
         FROM session_messages WHERE session_id IN ({marks}) AND {USER_VISIBLE} GROUP BY session_id"
    )
}

/// Probed before every model call; answered from an index, not by scanning
/// the session. A passive row starts no turn, so it does not count.
const HAS_QUEUED_SQL: &str =
    concat!("SELECT EXISTS (SELECT 1 FROM session_messages WHERE session_id = ? AND role = 'user' AND kind IN ", queued_kinds!(), " AND kind != 'queued_passive')");

/// Queued rows in transcript order (listing and promotion).
const QUEUED_ROWS_SQL: &str = concat!("SELECT * FROM session_messages WHERE session_id = ? AND kind IN ", queued_kinds!(), " ORDER BY seq ASC, id ASC");

/// Newest-first page, returned chronological. `(rows, has_more, boundary)`.
pub async fn history_page(pool: &DbPool, session_id: &str, before: Option<(i64, Option<String>)>) -> Result<(Vec<SessionMessage>, bool, Option<SessionMessage>)> {
    history_page_of(pool, session_id, before, HISTORY_PAGE_SIZE).await
}

async fn history_page_of(pool: &DbPool, session_id: &str, before: Option<(i64, Option<String>)>, limit: i64) -> Result<(Vec<SessionMessage>, bool, Option<SessionMessage>)> {
    let sid = db_id(session_id);
    let mut sql = format!("SELECT * FROM session_messages WHERE session_id = ? AND {USER_VISIBLE}");
    match &before {
        Some((_, Some(_))) => sql.push_str(" AND (seq, id) < (?, ?)"),
        Some((_, None)) => sql.push_str(" AND seq < ?"),
        None => {}
    }
    sql.push_str(" ORDER BY seq DESC, id DESC LIMIT ?");
    let mut q = sqlx::query_as::<_, SessionMessage>(sqlx::AssertSqlSafe(&*sql)).bind(&sid);
    if let Some((seq, id)) = &before {
        q = q.bind(*seq);
        if let Some(id) = id {
            q = q.bind(db_id(id));
        }
    }
    let mut rows = q.bind(limit + 1).fetch_all(pool).await?;
    let has_more = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    rows.reverse();
    let boundary = if has_more { rows.first().cloned() } else { None };
    Ok((rows, has_more, boundary))
}

/// A prompt the user wrote: a user chat row that no agent or workspace sent.
/// A goal turn's hidden reminder (`goal_turn`) and the note a restart
/// leaves (`restart_resume`) are the runtime's, not the user's. Matches the
/// web's `isPromptMessage`; queued rows and summaries have their own kinds.
pub(super) const PROMPT: &str = "role = 'user' AND kind = 'chat' \
                      AND json_extract(extra, '$.from_agent') IS NULL \
                      AND json_extract(extra, '$.routing.from_agent') IS NULL \
                      AND json_extract(extra, '$.from_agents[0]') IS NULL \
                      AND json_extract(extra, '$.routing.from_agents[0]') IS NULL \
                      AND json_extract(extra, '$.goal_turn') IS NULL \
                      AND json_extract(extra, '$.restart_resume') IS NULL";

/// The lead's newest history page. See [`first_history_page`].
pub struct FirstHistoryPage {
    /// Chronological, like [`history_page`].
    pub rows: Vec<SessionMessage>,
    /// `rows` rendered for the wire, one for one: send these rather than
    /// rendering `rows` again.
    pub rendered: Vec<RenderedRow>,
    pub has_more: bool,
    /// Oldest row of the page when older rows exist (the next cursor).
    pub boundary: Option<SessionMessage>,
    /// The latest prompt, set only when it is older than `rows`: the run
    /// since it is longer than [`FIRST_PAGE_MAX`], so the client pins it.
    pub latest_prompt: Option<SessionMessage>,
}

/// Newest page of `session`, reaching back to the latest prompt the user
/// wrote, so a reopened run shows what it answers: at least
/// [`HISTORY_PAGE_SIZE`] rows, at most [`FIRST_PAGE_MAX`]. A staged undo
/// hides its boundary prompt, so the prompt before it counts instead.
pub async fn first_history_page(pool: &DbPool, session: &ChatSession) -> Result<FirstHistoryPage> {
    let prompt = latest_prompt_row(pool, session).await?;
    let limit = match &prompt {
        Some(p) => {
            let sql = format!("SELECT COUNT(*) FROM session_messages WHERE session_id = ? AND {USER_VISIBLE} AND (seq, id) >= (?, ?)");
            let since: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(&*sql)).bind(&session.id).bind(p.seq).bind(&p.id).fetch_one(pool).await?;
            since.clamp(HISTORY_PAGE_SIZE, FIRST_PAGE_MAX)
        }
        None => HISTORY_PAGE_SIZE,
    };
    let (rows, has_more, boundary) = history_page_of(pool, &session.id, None, limit).await?;
    let (rows, rendered, has_more, boundary) = trim_to_budget(rows, has_more, boundary, FIRST_PAGE_MAX_BYTES, FIRST_PAGE_MIN_ROWS);
    // Over the cap, or a row landed between the count and the page.
    let latest_prompt = prompt.filter(|p| !rows.iter().any(|r| r.id == p.id));
    Ok(FirstHistoryPage { rows, rendered, has_more, boundary, latest_prompt })
}

/// Drop the oldest rows of a newest-first page past `max_bytes`; the page
/// then has more, and its oldest kept row is the next cursor.
fn trim_to_budget(
    mut rows: Vec<SessionMessage>,
    has_more: bool,
    boundary: Option<SessionMessage>,
    max_bytes: usize,
    min_rows: usize,
) -> (Vec<SessionMessage>, Vec<RenderedRow>, bool, Option<SessionMessage>) {
    let rendered = render_within_budget(&rows, max_bytes, min_rows);
    let drop = rows.len() - rendered.len();
    if drop == 0 {
        return (rows, rendered, has_more, boundary);
    }
    rows.drain(..drop);
    let boundary = rows.first().cloned();
    (rows, rendered, true, boundary)
}

async fn latest_prompt_row(pool: &DbPool, session: &ChatSession) -> Result<Option<SessionMessage>> {
    let boundary = revert_boundary(pool, session).await?;
    let mut sql = format!("SELECT * FROM session_messages WHERE session_id = ? AND {PROMPT}");
    if boundary.is_some() {
        sql.push_str(" AND (seq, id) < (?, ?)");
    }
    sql.push_str(" ORDER BY seq DESC, id DESC LIMIT 1");
    let mut q = sqlx::query_as::<_, SessionMessage>(sqlx::AssertSqlSafe(&*sql)).bind(&session.id);
    if let Some(b) = &boundary {
        q = q.bind(b.seq).bind(&b.id);
    }
    Ok(q.fetch_optional(pool).await?)
}

/// Rows created after the uuid7 `since` cursor, `(seq, id)` ordered.
/// Returns `(rows, truncated)`.
pub async fn history_since(pool: &DbPool, session_id: &str, since_id: &str, limit: i64) -> Result<(Vec<SessionMessage>, bool)> {
    let sql = format!(
        "SELECT * FROM session_messages WHERE session_id = ? AND id > ? AND {USER_VISIBLE} \
         ORDER BY id ASC LIMIT ?"
    );
    let mut rows = sqlx::query_as::<_, SessionMessage>(sqlx::AssertSqlSafe(&*sql)).bind(db_id(session_id)).bind(db_id(since_id)).bind(limit + 1).fetch_all(pool).await?;
    let truncated = rows.len() as i64 > limit;
    rows.truncate(limit as usize);
    rows.sort_by(|a, b| (a.seq, &a.id).cmp(&(b.seq, &b.id)));
    Ok((rows, truncated))
}

/// `(estimated_cost_usd, completion_tokens)` over user-visible rows.
pub async fn session_usage_totals(pool: &DbPool, session_id: &str) -> Result<(f64, i64)> {
    Ok(session_usage_totals_many(pool, &[session_id]).await?.remove(session_id).unwrap_or((0.0, 0)))
}

/// [`session_usage_totals`] for several sessions in one scan, keyed by the
/// caller's id. A session with no rows maps to `(0.0, 0)`.
pub async fn session_usage_totals_many(pool: &DbPool, session_ids: &[&str]) -> Result<std::collections::HashMap<String, (f64, i64)>> {
    let mut out: std::collections::HashMap<String, (f64, i64)> = session_ids.iter().map(|id| (id.to_string(), (0.0, 0))).collect();
    if session_ids.is_empty() {
        return Ok(out);
    }
    let by_db: std::collections::HashMap<String, &str> = session_ids.iter().map(|id| (db_id(id), *id)).collect();
    let marks = vec!["?"; by_db.len()].join(", ");
    let sql = usage_totals_sql(&marks);
    let mut q = sqlx::query_as::<_, (String, f64, f64)>(sqlx::AssertSqlSafe(&*sql));
    for id in by_db.keys() {
        q = q.bind(id);
    }
    for (sid, cost, completion) in q.fetch_all(pool).await? {
        if let Some(caller) = by_db.get(&sid) {
            out.insert(caller.to_string(), (appv3_core::pymath::py_round(cost, 8), completion as i64));
        }
    }
    Ok(out)
}

// ── Queue ────────────────────────────────────────────────────────────────────

/// Save a user message in the queue.
pub async fn save_queued_user_message(pool: &DbPool, session_id: &str, content: &str, extra: Option<Map<String, Value>>) -> Result<SessionMessage> {
    enqueue_user_message(pool, session_id, content, extra, QueuedEvent::Enqueue).await
}

/// [`save_queued_user_message`] for a message that waits for the running
/// turn to end: the mid-turn read skips it; turn-end activation and Stop
/// release it.
pub async fn save_held_user_message(pool: &DbPool, session_id: &str, content: &str, extra: Option<Map<String, Value>>) -> Result<SessionMessage> {
    enqueue_user_message(pool, session_id, content, extra, QueuedEvent::EnqueueHeld).await
}

/// [`save_queued_user_message`] for a message the running turn reads before
/// its next step that starts no turn: one still queued when the turn ends
/// becomes chat for the next turn ([`release_queued_for_turn`]).
pub async fn save_passive_user_message(pool: &DbPool, session_id: &str, content: &str, extra: Option<Map<String, Value>>) -> Result<SessionMessage> {
    enqueue_user_message(pool, session_id, content, extra, QueuedEvent::EnqueuePassive).await
}

async fn enqueue_user_message(pool: &DbPool, session_id: &str, content: &str, extra: Option<Map<String, Value>>, event: QueuedEvent) -> Result<SessionMessage> {
    let mut e = extra.unwrap_or_default();
    e.insert("queued_at".into(), Value::String(py_isoformat(&chrono::Utc::now())));
    save_message(pool, session_id, NewMessage { kind: Some(enqueue(event).into()), extra: Some(e), ..NewMessage::user(content) }).await
}

/// True when the session has a queued user row whose release starts a turn
/// (any but a passive one, [`QueuedState::starts_turn`]).
pub async fn has_queued_user_messages(pool: &DbPool, session_id: &str) -> Result<bool> {
    Ok(sqlx::query_scalar(HAS_QUEUED_SQL).bind(db_id(session_id)).fetch_one(pool).await?)
}

const HAS_QUEUED_REPORT_SQL: &str = concat!(
    "SELECT EXISTS (SELECT 1 FROM session_messages WHERE session_id = ? AND role = 'user' AND kind IN ",
    queued_kinds!(),
    " AND kind != 'queued_passive' AND json_extract(extra, '$.from_agent') IS NOT NULL)"
);

/// [`has_queued_user_messages`], counting only what an agent or a background
/// command sent (`extra.from_agent`), not what the user wrote.
pub async fn has_queued_agent_report(pool: &DbPool, session_id: &str) -> Result<bool> {
    Ok(sqlx::query_scalar(HAS_QUEUED_REPORT_SQL).bind(db_id(session_id)).fetch_one(pool).await?)
}

const HAS_QUEUED_STEERS_SQL: &str =
    concat!("SELECT EXISTS (SELECT 1 FROM session_messages WHERE session_id = ? AND role = 'user' AND kind IN ", queued_kinds!(), " AND kind != 'queued_held')");
const QUEUED_STEER_ROWS_SQL: &str =
    concat!("SELECT * FROM session_messages WHERE session_id = ? AND role = 'user' AND kind IN ", queued_kinds!(), " AND kind != 'queued_held' ORDER BY seq ASC, id ASC");
const QUEUED_ALL_ROWS_SQL: &str = concat!("SELECT * FROM session_messages WHERE session_id = ? AND role = 'user' AND kind IN ", queued_kinds!(), " ORDER BY seq ASC, id ASC");

/// Whether the session has a queued row a running turn may read before its
/// next step (every queued row except those held until the turn ends).
pub async fn has_queued_steers(pool: &DbPool, session_id: &str) -> Result<bool> {
    Ok(sqlx::query_scalar(HAS_QUEUED_STEERS_SQL).bind(db_id(session_id)).fetch_one(pool).await?)
}

/// Whether `row` belongs to another message (its @-mention context or an
/// attachment's text, `extra.attachment_for_message_id`) rather than being
/// one the user wrote.
pub fn is_attached_row(row: &SessionMessage) -> bool {
    row.extra_json().is_some_and(|e| e.get("attachment_for_message_id").is_some_and(|v| !v.is_null()))
}

/// Promote all queued rows to `chat` at the tail.
/// `snapshot` is stored on each promoted row's `extra`.
///
/// The rows attached to each one (its @-mention context, saved separately at
/// queue time) move right after it and are pinned, as an immediate send's
/// mention note is. Left where they were saved, the context sat before its
/// steer, and an injection mid-turn delivered the steer without it. Returns
/// every moved row in transcript order; [`is_attached_row`] tells them apart.
pub async fn release_queued_user_messages(pool: &DbPool, session_id: &str, snapshot: Option<&SnapshotMark>) -> Result<Vec<SessionMessage>> {
    release_queued_user_messages_with(pool, session_id, snapshot, true).await
}

/// [`release_queued_user_messages`], optionally leaving the rows held until
/// the turn ends (`include_held = false`) where they are.
pub async fn release_queued_user_messages_with(pool: &DbPool, session_id: &str, snapshot: Option<&SnapshotMark>, include_held: bool) -> Result<Vec<SessionMessage>> {
    Ok(release_queued(pool, session_id, snapshot, include_held).await?.rows)
}

/// What a release moved to the transcript.
#[derive(Debug, Default)]
pub struct Released {
    /// Every moved row in transcript order, attached rows included.
    pub rows: Vec<SessionMessage>,
    /// A moved row was one whose release starts a turn
    /// ([`QueuedState::starts_turn`]); only passive rows moved otherwise.
    pub starts_turn: bool,
}

/// [`release_queued_user_messages`] at a turn's end or start: everything
/// queued moves, and [`Released::starts_turn`] says whether a turn should
/// run on it, read from the rows that actually moved (a row queued after
/// the read stays queued for the next look).
pub async fn release_queued_for_turn(pool: &DbPool, session_id: &str, snapshot: Option<&SnapshotMark>) -> Result<Released> {
    release_queued(pool, session_id, snapshot, true).await
}

async fn release_queued(pool: &DbPool, session_id: &str, snapshot: Option<&SnapshotMark>, include_held: bool) -> Result<Released> {
    let sid = db_id(session_id);
    let sql = if include_held { QUEUED_ALL_ROWS_SQL } else { QUEUED_STEER_ROWS_SQL };
    let queued = sqlx::query_as::<_, SessionMessage>(sql).bind(&sid).fetch_all(pool).await?;
    if queued.is_empty() {
        return Ok(Released::default());
    }
    let released = chrono::Utc::now();
    // IMMEDIATE takes the write lock up front, so the tail read below and
    // the updates cannot interleave with a concurrent `save_message`.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let max: Option<i64> = sqlx::query_scalar("SELECT MAX(seq) FROM session_messages WHERE session_id = ?").bind(&sid).fetch_one(&mut *tx).await?;
    let attachments = attachment_owners(&mut tx, &sid).await?;
    let mut next_seq = max.unwrap_or(0) + SEQ_STEP;
    let mut moved: i64 = 0;
    let mut out = Vec::with_capacity(queued.len());
    let mut starts_turn = false;
    for row in &queued {
        let mut extra = match row.extra_json() {
            Some(Value::Object(m)) => m,
            _ => Map::new(),
        };
        extra.remove("queued_at");
        if let Some(s) = snapshot {
            s.stamp(&mut extra);
        }
        let extra_v = if extra.is_empty() { None } else { Some(Value::Object(extra)) };
        // A row cancelled since the read above updates nothing and is skipped.
        let event = if include_held { QueuedEvent::Release } else { QueuedEvent::Steer };
        let created = crate::codec::dt_db(&(released + chrono::Duration::microseconds(moved)));
        let Some(promoted) = promote(&mut tx, row, event, next_seq, &created, extra_v.as_ref()).await? else {
            continue;
        };
        next_seq += SEQ_STEP;
        moved += 1;
        starts_turn |= QueuedState::of_kind(&row.kind).starts_turn();
        out.push(promoted);
        let (by_uuid, by_id) = (crate::codec::api_uuid(&row.id), &row.id);
        let attached: Vec<String> = attachments.iter().filter(|(owner, _)| *owner == by_uuid || owner == by_id).map(|(_, id)| id.clone()).collect();
        for id in attached {
            let row = sqlx::query_as::<_, SessionMessage>("UPDATE session_messages SET seq = ?, created_at = ?, pinned = 1 WHERE id = ? RETURNING *")
                .bind(next_seq)
                .bind(crate::codec::dt_db(&(released + chrono::Duration::microseconds(moved))))
                .bind(&id)
                .fetch_one(&mut *tx)
                .await?;
            next_seq += SEQ_STEP;
            moved += 1;
            out.push(row);
        }
    }
    // Same transaction: readers never see promoted rows under the old revision.
    bump_history_revision(&mut *tx, &sid, true).await?;
    tx.commit().await?;
    Ok(Released { rows: out, starts_turn })
}

/// `(owner message id, attachment row id)` for every attachment row of the
/// session, in transcript order. Both mention context and skill notes are
/// user messages. Exclude tool results before SQLite parses their large JSON.
async fn attachment_owners(conn: &mut sqlx::SqliteConnection, sid: &str) -> Result<Vec<(String, String)>> {
    let rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT json_extract(extra, '$.attachment_for_message_id') AS owner, id FROM session_messages \
         WHERE session_id = ? AND role = 'user' AND typeof(owner) = 'text' ORDER BY seq ASC, id ASC",
    )
    .bind(sid)
    .fetch_all(&mut *conn)
    .await?;
    Ok(rows)
}

/// Cancel a queued user message. Returns false when not a queued row of
/// this session. Attachment files listed in `extra.attachments[].path` are
/// deleted best-effort, as are mention rows tied to it.
pub async fn cancel_queued_user_message(pool: &DbPool, session_id: &str, message_id: &str) -> Result<bool> {
    let sid = db_id(session_id);
    // The row is read and removed under one write lock: a release that
    // promotes it to `chat` cannot slip in between and lose the message.
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let Some(row) = get_message(&mut *tx, message_id).await? else { return Ok(false) };
    if row.session_id != sid || !may_cancel(&row) || !take_back(&mut tx, &sid, &row).await? {
        return Ok(false);
    }
    bump_history_revision(&mut *tx, &sid, true).await?;
    tx.commit().await?;
    if let Some(Value::Array(atts)) = row.extra_json().and_then(|e| e.get("attachments").cloned()) {
        for att in atts {
            if let Some(p) = att.get("path").and_then(|p| p.as_str()) {
                let _ = std::fs::remove_file(p);
            }
        }
    }
    Ok(true)
}

/// Delete `row` and the rows attached to it, only if it is still of the kind
/// it was judged cancellable as. False when it moved on (a stale read).
async fn take_back(conn: &mut sqlx::SqliteConnection, sid: &str, row: &SessionMessage) -> Result<bool> {
    let gone = sqlx::query("DELETE FROM session_messages WHERE id = ? AND session_id = ? AND kind = ?").bind(&row.id).bind(sid).bind(&row.kind).execute(&mut *conn).await?;
    if gone.rows_affected() != 1 {
        return Ok(false);
    }
    sqlx::query(
        "DELETE FROM session_messages WHERE session_id = ? \
         AND json_extract(extra, '$.attachment_for_message_id') IN (?, ?)",
    )
    .bind(sid)
    .bind(crate::codec::api_uuid(&row.id))
    .bind(&row.id)
    .execute(&mut *conn)
    .await?;
    Ok(true)
}

/// Queued rows of a session (for the UI queue display / activation).
pub async fn list_queued_messages(pool: &DbPool, session_id: &str) -> Result<Vec<SessionMessage>> {
    Ok(sqlx::query_as::<_, SessionMessage>(QUEUED_ROWS_SQL).bind(db_id(session_id)).fetch_all(pool).await?)
}

/// The newest assistant row by `(seq, id)` gets `extra.interrupted = true`.
/// `seq` is transcript order and walks the `(session_id, seq, id)` index;
/// `created_at` sorted the whole session and can step back with the clock.
pub async fn mark_last_assistant_interrupted(pool: &DbPool, session_id: &str) -> Result<()> {
    let row: Option<(String, Option<String>)> =
        sqlx::query_as("SELECT id, extra FROM session_messages WHERE session_id = ? AND role = 'assistant' ORDER BY seq DESC, id DESC LIMIT 1")
            .bind(db_id(session_id))
            .fetch_optional(pool)
            .await?;
    if let Some((id, extra)) = row {
        let mut extra = match json_col(extra.as_deref()) {
            Some(Value::Object(m)) => m,
            _ => Map::new(),
        };
        extra.insert("interrupted".into(), Value::Bool(true));
        sqlx::query("UPDATE session_messages SET extra = ? WHERE id = ?").bind(json_db(Some(&Value::Object(extra)))).bind(&id).execute(pool).await?;
    }
    Ok(())
}

/// [`mark_last_assistant_interrupted`], but only when the transcript does
/// not end on a user row: a turn dropped before saving any reply must not
/// mark the previous turn's answer.
pub async fn mark_turn_assistant_interrupted(pool: &DbPool, session_id: &str) -> Result<()> {
    let last: Option<(String,)> =
        sqlx::query_as("SELECT role FROM session_messages WHERE session_id = ? ORDER BY seq DESC, id DESC LIMIT 1").bind(db_id(session_id)).fetch_optional(pool).await?;
    match last {
        Some((role,)) if role != "user" => mark_last_assistant_interrupted(pool, session_id).await,
        _ => Ok(()),
    }
}

/// Content of the newest assistant row by `(seq, id)` (subagent deliverables).
pub async fn last_assistant_content(pool: &DbPool, session_id: &str) -> Result<Option<String>> {
    let row: Option<(Option<String>,)> = sqlx::query_as("SELECT content FROM session_messages WHERE session_id = ? AND role = 'assistant' ORDER BY seq DESC, id DESC LIMIT 1")
        .bind(db_id(session_id))
        .fetch_optional(pool)
        .await?;
    Ok(row.and_then(|r| r.0))
}

/// Content of the newest assistant row after `after_seq`: the final answer
/// of a turn that started with [`last_assistant_seq`] at `after_seq`.
pub async fn turn_answer(pool: &DbPool, session_id: &str, after_seq: i64) -> Result<Option<String>> {
    let row: Option<(Option<String>,)> =
        sqlx::query_as("SELECT content FROM session_messages WHERE session_id = ? AND role = 'assistant' AND seq > ? ORDER BY seq DESC, id DESC LIMIT 1")
            .bind(db_id(session_id))
            .bind(after_seq)
            .fetch_optional(pool)
            .await?;
    Ok(row.and_then(|r| r.0))
}

/// `seq` of the newest assistant row, `0` when there is none: what a turn
/// about to run comes after, for [`turn_prompt_authors`].
pub async fn last_assistant_seq(pool: &DbPool, session_id: &str) -> Result<i64> {
    let row: (Option<i64>,) = sqlx::query_as("SELECT MAX(seq) FROM session_messages WHERE session_id = ? AND role = 'assistant'").bind(db_id(session_id)).fetch_one(pool).await?;
    Ok(row.0.unwrap_or(0))
}

/// Who wrote the prompts after `after_seq` (what started or steered a turn).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct TurnPromptAuthors {
    /// The user typed one. A subagent's report and a runtime note are not theirs.
    pub user: bool,
    /// Another workspace's agent sent one (`extra.sent_from`).
    pub workspace_agent: bool,
}

pub async fn turn_prompt_authors(pool: &DbPool, session_id: &str, after_seq: i64) -> Result<TurnPromptAuthors> {
    let rows = sqlx::query_as::<_, SessionMessage>("SELECT * FROM session_messages WHERE session_id = ? AND role = 'user' AND kind = 'chat' AND seq > ?")
        .bind(db_id(session_id))
        .bind(after_seq)
        .fetch_all(pool)
        .await?;
    let sent = |r: &SessionMessage| r.extra_json().is_some_and(|e| e.get("sent_from").is_some_and(|v| !v.is_null()));
    Ok(TurnPromptAuthors { user: rows.iter().any(SessionMessage::is_from_user), workspace_agent: rows.iter().any(sent) })
}

// ── Workspace messages (`extra.sent_from`) ───────────────────────────────────

/// Only `extra` and the time of rows that may carry a snapshot, in transcript order.
pub(crate) const SNAPSHOT_MARKS_SQL: &str = "SELECT extra, created_at FROM session_messages WHERE session_id = ? AND extra LIKE '%\"snapshot\"%' ORDER BY seq ASC, id ASC";

/// Every row's `extra.snapshot` and `created_at` in transcript order (repeats
/// kept), for a session id in db form: what [`SessionMessage::snapshot`] gives
/// over the whole session, without reading content or tool output.
pub async fn snapshot_marks(pool: &DbPool, db_session_id: &str) -> Result<Vec<(String, String)>> {
    let rows: Vec<(Option<String>, String)> = sqlx::query_as(SNAPSHOT_MARKS_SQL).bind(db_session_id).fetch_all(pool).await?;
    let hash = |extra: Option<String>| crate::codec::json_col(extra.as_deref())?.get("snapshot")?.as_str().filter(|s| !s.is_empty()).map(str::to_string);
    Ok(rows.into_iter().filter_map(|(extra, at)| Some((hash(extra)?, at))).collect())
}

/// `extra.sent_from` of the newest user row that came from another
/// workspace (for hop counting), queued rows included. `None` when a prompt
/// the user wrote is newer: the user picked the work back up, so a chain
/// of agents messaging each other starts again from them.
pub async fn latest_sent_from(pool: &DbPool, session_id: &str) -> Result<Option<Value>> {
    let sql = format!(
        "SELECT json_extract(extra, '$.sent_from') FROM session_messages WHERE session_id = ? AND (({PROMPT}) OR (role = 'user' \
         AND (kind = 'chat' OR kind IN {}) AND extra LIKE '%\"sent_from\"%' \
         AND json_extract(extra, '$.sent_from') IS NOT NULL)) ORDER BY seq DESC, id DESC LIMIT 1",
        queued_kinds!(),
    );
    let row: Option<(Option<String>,)> = sqlx::query_as(sqlx::AssertSqlSafe(&*sql)).bind(db_id(session_id)).fetch_optional(pool).await?;
    Ok(row.and_then(|r| r.0).and_then(|s| serde_json::from_str(&s).ok()))
}

/// The text of the session's first hidden message that loaded skill `name`
/// for a `/name` the user typed (`extra.skill_load`). Only pinned ones: one
/// attached to a message still queued may yet be cancelled with it.
pub async fn first_skill_load(pool: &DbPool, session_id: &str, name: &str) -> Result<Option<String>> {
    let row: Option<(Option<String>,)> = sqlx::query_as(
        "SELECT content FROM session_messages WHERE session_id = ? AND role = 'user' AND pinned = 1 \
         AND extra LIKE '%\"skill_load\"%' AND json_extract(extra, '$.skill_load') = ? ORDER BY seq ASC, id ASC LIMIT 1",
    )
    .bind(db_id(session_id))
    .bind(name)
    .fetch_optional(pool)
    .await?;
    Ok(row.and_then(|r| r.0))
}

/// `extra.memory_note` of the session's newest `<openagentd_memory>` note
/// ([`crate::MEMORY_NOTE_KEY`]), in any kind but `reverted`; `None` when it
/// has none.
pub async fn newest_memory_note(pool: &DbPool, session_id: &str) -> Result<Option<Value>> {
    newest_note_extra(pool, session_id, crate::MEMORY_NOTE_KEY).await
}

/// Whether commit trailers were enabled in the latest attribution note.
pub async fn newest_attribution_note(pool: &DbPool, session_id: &str) -> Result<Option<bool>> {
    Ok(newest_note_extra(pool, session_id, crate::ATTRIBUTION_NOTE_KEY).await?.and_then(|v| v.as_bool()))
}

/// `extra.current_date` of the session's newest `<current_date>` note
/// ([`crate::DATE_NOTE_KEY`]), in any kind but `reverted`; `None` when it
/// has none.
pub async fn newest_date_note(pool: &DbPool, session_id: &str) -> Result<Option<Value>> {
    newest_note_extra(pool, session_id, crate::DATE_NOTE_KEY).await
}

/// `extra.global_instructions` of the session's `<global_instructions>`
/// note ([`crate::GLOBAL_INSTRUCTIONS_KEY`]), in any kind but `reverted`;
/// `None` when it has none.
pub async fn newest_global_instructions_note(pool: &DbPool, session_id: &str) -> Result<Option<Value>> {
    newest_note_extra(pool, session_id, crate::GLOBAL_INSTRUCTIONS_KEY).await
}

/// `extra.skills_note` of the session's newest `<available_skills>` note
/// ([`crate::SKILLS_NOTE_KEY`]), in any kind but `reverted`; `None` when it
/// has none.
pub async fn newest_skills_note(pool: &DbPool, session_id: &str) -> Result<Option<Value>> {
    newest_note_extra(pool, session_id, crate::SKILLS_NOTE_KEY).await
}

/// `extra.agents_note` of the session's newest `<agents>` note
/// ([`crate::AGENTS_NOTE_KEY`]), in any kind but `reverted`; `None` when it
/// has none.
pub async fn newest_agents_note(pool: &DbPool, session_id: &str) -> Result<Option<Value>> {
    newest_note_extra(pool, session_id, crate::AGENTS_NOTE_KEY).await
}

async fn newest_note_extra(pool: &DbPool, session_id: &str, key: &'static str) -> Result<Option<Value>> {
    // `->` gives the value as JSON text whatever its type.
    let sql = format!(
        "SELECT extra -> '$.{key}' FROM session_messages WHERE session_id = ? AND kind != 'reverted' AND extra LIKE '%\"{key}\"%' \
         AND json_extract(extra, '$.{key}') IS NOT NULL ORDER BY seq DESC, id DESC LIMIT 1"
    );
    let row: Option<(Option<String>,)> = sqlx::query_as(sqlx::AssertSqlSafe(&*sql)).bind(db_id(session_id)).fetch_optional(pool).await?;
    Ok(row.map(|r| r.0.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Value::Null)))
}

/// The text of the newest message `sender` (an API id) sent `session_id`,
/// queued ones included: what it asked the session last.
pub async fn latest_request_from(pool: &DbPool, session_id: &str, sender: &str) -> Result<Option<String>> {
    let row: Option<(Option<String>,)> = sqlx::query_as(concat!(
        "SELECT content FROM session_messages WHERE session_id = ? AND role = 'user' AND (kind = 'chat' OR kind IN ",
        queued_kinds!(),
        ") AND json_extract(extra, '$.sent_from.session_id') = ? ORDER BY seq DESC, id DESC LIMIT 1",
    ))
    .bind(db_id(session_id))
    .bind(sender)
    .fetch_optional(pool)
    .await?;
    Ok(row.and_then(|r| r.0))
}

/// Whether `session_id` holds a queued message that `sender` (an API id)
/// sent it: work for that sender a later turn of the session runs.
pub async fn has_queued_from(pool: &DbPool, session_id: &str, sender: &str) -> Result<bool> {
    let found: Option<i64> = sqlx::query_scalar(concat!(
        "SELECT 1 FROM session_messages WHERE session_id = ? AND kind IN ",
        queued_kinds!(),
        " AND role = 'user' AND json_extract(extra, '$.sent_from.session_id') = ? LIMIT 1",
    ))
    .bind(db_id(session_id))
    .bind(sender)
    .fetch_optional(pool)
    .await?;
    Ok(found.is_some())
}

/// First `role='tool'` row for *tool_call_id* in a session (bound MCP app lookup).
pub async fn find_tool_message(pool: &DbPool, session_id: &str, tool_call_id: &str) -> Result<Option<SessionMessage>> {
    Ok(sqlx::query_as::<_, SessionMessage>("SELECT * FROM session_messages WHERE session_id = ? AND role = 'tool' AND tool_call_id = ? LIMIT 1")
        .bind(db_id(session_id))
        .bind(tool_call_id)
        .fetch_optional(pool)
        .await?)
}

/// The MCP app pages (`extra.mcp_app.html_sha256`) that tool results name:
/// those of `session_ids` (in any spelling), or of every session. Without
/// ids this reads every tool result, so ask only when pages may be unused.
pub async fn mcp_app_page_hashes(pool: &DbPool, session_ids: Option<&[String]>) -> Result<Vec<String>> {
    let mut sql = "SELECT DISTINCT json_extract(extra, '$.mcp_app.html_sha256') FROM session_messages \
                   WHERE role = 'tool' AND extra LIKE '%\"html_sha256\"%'"
        .to_string();
    if let Some(ids) = session_ids {
        if ids.is_empty() {
            return Ok(vec![]);
        }
        sql.push_str(&format!(" AND session_id IN ({})", vec!["?"; ids.len()].join(",")));
    }
    let mut q = sqlx::query_scalar::<_, Option<String>>(sqlx::AssertSqlSafe(&*sql));
    for id in session_ids.into_iter().flatten() {
        q = q.bind(db_id(id));
    }
    Ok(q.fetch_all(pool).await?.into_iter().flatten().collect())
}

/// Seeks `ix_session_messages_tool_call_id`, then keeps the rows in the tree.
const TOOL_MESSAGE_IN_TREE_SQL: &str = "WITH RECURSIVE tree(id) AS (SELECT ? UNION ALL SELECT c.id FROM chat_sessions c JOIN tree t ON c.parent_session_id = t.id) \
     SELECT * FROM session_messages WHERE tool_call_id = ? AND role = 'tool' AND session_id IN (SELECT id FROM tree) LIMIT 1";

/// The newest assistant row naming a call at or before its result: walks
/// `(seq, id)` back from the result, which sits right after its call.
const CALL_BEFORE_RESULT_SQL: &str = "SELECT tool_calls FROM session_messages WHERE session_id = ? AND (seq, id) <= (?, ?) \
     AND role = 'assistant' AND tool_calls IS NOT NULL AND instr(tool_calls, ?) > 0 ORDER BY seq DESC, id DESC LIMIT 1";

/// The `role='tool'` row for *tool_call_id* in a session or any session
/// under it (its members, theirs): a team view shows members' calls too.
pub async fn find_tool_message_in_tree(pool: &DbPool, session_id: &str, tool_call_id: &str) -> Result<Option<SessionMessage>> {
    Ok(sqlx::query_as::<_, SessionMessage>(TOOL_MESSAGE_IN_TREE_SQL).bind(db_id(session_id)).bind(tool_call_id).fetch_optional(pool).await?)
}

/// The name and stored arguments (a JSON string) of the call *tool_call_id*
/// made in a session or any session under it.
pub async fn find_tool_call_in_tree(pool: &DbPool, session_id: &str, tool_call_id: &str) -> Result<Option<(String, String)>> {
    // Next to its result when there is one; a call still running has none,
    // so then every assistant row of the tree that names the id is read.
    if let Some(result) = find_tool_message_in_tree(pool, session_id, tool_call_id).await? {
        let row: Option<String> =
            sqlx::query_scalar(CALL_BEFORE_RESULT_SQL).bind(&result.session_id).bind(result.seq).bind(&result.id).bind(tool_call_id).fetch_optional(pool).await?;
        if let Some(found) = row.as_deref().and_then(|text| call_in(text, tool_call_id)) {
            return Ok(Some(found));
        }
    }
    // `instr` narrows to rows naming the id; the JSON decides.
    let rows: Vec<String> = sqlx::query_scalar(
        "WITH RECURSIVE tree(id) AS (SELECT ? UNION ALL SELECT c.id FROM chat_sessions c JOIN tree t ON c.parent_session_id = t.id) \
         SELECT tool_calls FROM session_messages WHERE session_id IN (SELECT id FROM tree) AND role = 'assistant' \
         AND tool_calls IS NOT NULL AND instr(tool_calls, ?) > 0",
    )
    .bind(db_id(session_id))
    .bind(tool_call_id)
    .fetch_all(pool)
    .await?;
    Ok(rows.iter().find_map(|text| call_in(text, tool_call_id)))
}

/// The name and arguments of call *tool_call_id* in a stored `tool_calls` array.
fn call_in(tool_calls: &str, tool_call_id: &str) -> Option<(String, String)> {
    let Ok(Value::Array(calls)) = serde_json::from_str::<Value>(tool_calls) else { return None };
    let call = calls.iter().find(|c| c.get("id").and_then(Value::as_str) == Some(tool_call_id))?;
    let function = call.get("function");
    let field = |k: &str| function.and_then(|f| f.get(k)).and_then(Value::as_str).unwrap_or_default().to_string();
    Some((field("name"), field("arguments")))
}

#[cfg(test)]
mod tests;
