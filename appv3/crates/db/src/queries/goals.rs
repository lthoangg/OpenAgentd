//! `session_goals` — goals a session keeps working toward across turns (an
//! approved plan run to its Done when) (revision 00000028).
//!
//! Clustered on `(session_id, id)` with UUIDv7 ids, so a session's goals
//! are one time-ordered range. At most one goal per session is live
//! (`active` or `paused`); ended ones stay as the session's goal history.
//! The `token_budget` column is no longer used: goals have no token budget.

use crate::codec::{api_dt, api_uuid, db_id, json_db, new_id, now_db};
use crate::pool::DbPool;
use crate::{NewMessage, SessionMessage};
use anyhow::Result;
use serde_json::{json, Value};
use std::collections::HashMap;

pub const GOAL_ACTIVE: &str = "active";
pub const GOAL_PAUSED: &str = "paused";
pub const GOAL_ACHIEVED: &str = "achieved";
pub const GOAL_CLEARED: &str = "cleared";

const LIVE: &str = "status IN ('active', 'paused')";

#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
pub struct SessionGoal {
    pub session_id: String,
    pub id: String,
    pub objective: String,
    pub status: String,
    pub pause_reason: Option<String>,
    pub detail: Option<String>,
    pub max_turns: i64,
    pub turns_used: i64,
    pub tokens_used: i64,
    pub active_seconds: i64,
    pub rejected_claims: i64,
    pub idle_turns: i64,
    pub created_at: String,
    pub updated_at: String,
    pub ended_at: Option<String>,
}

impl SessionGoal {
    pub fn is_live(&self) -> bool {
        self.status == GOAL_ACTIVE || self.status == GOAL_PAUSED
    }

    pub fn is_active(&self) -> bool {
        self.status == GOAL_ACTIVE
    }

    /// API form: hyphenated ids and ISO datetimes.
    pub fn to_api(&self) -> Value {
        json!({
            "id": api_uuid(&self.id),
            "session_id": api_uuid(&self.session_id),
            "objective": self.objective,
            "status": self.status,
            "pause_reason": self.pause_reason,
            "detail": self.detail,
            "max_turns": self.max_turns,
            "turns_used": self.turns_used,
            "tokens_used": self.tokens_used,
            "active_seconds": self.active_seconds,
            "rejected_claims": self.rejected_claims,
            "created_at": api_dt(&self.created_at),
            "updated_at": api_dt(&self.updated_at),
            "ended_at": self.ended_at.as_deref().map(api_dt),
        })
    }
}

/// Start a new active goal on a session with no live one (a live goal makes
/// the insert fail: at most one is live). To start one over a live goal use
/// [`insert_session_goal_replacing`].
pub async fn insert_session_goal(pool: &DbPool, session_id: &str, objective: &str, max_turns: i64) -> Result<SessionGoal> {
    insert_session_goal_replacing(pool, session_id, objective, max_turns, |g| g).await
}

/// Start a new active goal, first moving the session's live one (if any) to
/// the row `retire` returns, in the same transaction. `retire` is the goal
/// machine's move (`GoalEvent::Clear`, in `agent::goal::state`): this query
/// only stores the columns it chose, so the table, not this SQL, says what a
/// replaced goal becomes. Returns the new goal.
pub async fn insert_session_goal_replacing(
    pool: &DbPool,
    session_id: &str,
    objective: &str,
    max_turns: i64,
    retire: impl FnOnce(SessionGoal) -> SessionGoal,
) -> Result<SessionGoal> {
    let sid = db_id(session_id);
    let now = now_db();
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let live_sql = format!("SELECT * FROM session_goals WHERE session_id = ? AND {LIVE} ORDER BY id DESC LIMIT 1");
    if let Some(old) = sqlx::query_as::<_, SessionGoal>(sqlx::AssertSqlSafe(&*live_sql)).bind(&sid).fetch_optional(&mut *tx).await? {
        let ended = retire(old.clone());
        // A `retire` that kept it live leaves the unique index to refuse the insert below.
        if ended.status != old.status || ended.pause_reason != old.pause_reason || ended.ended_at != old.ended_at {
            sqlx::query("UPDATE session_goals SET status = ?, pause_reason = ?, ended_at = ?, updated_at = ? WHERE session_id = ? AND id = ?")
                .bind(&ended.status)
                .bind(&ended.pause_reason)
                .bind(&ended.ended_at)
                .bind(&now)
                .bind(&sid)
                .bind(&old.id)
                .execute(&mut *tx)
                .await?;
        }
    }
    let row = sqlx::query_as::<_, SessionGoal>(
        "INSERT INTO session_goals (session_id, id, objective, status, max_turns, created_at, updated_at) \
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *",
    )
    .bind(&sid)
    .bind(new_id())
    .bind(objective)
    .bind(GOAL_ACTIVE)
    .bind(max_turns)
    .bind(&now)
    .bind(&now)
    .fetch_one(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(row)
}

/// The session's live (active or paused) goal.
pub async fn live_session_goal(pool: &DbPool, session_id: &str) -> Result<Option<SessionGoal>> {
    let sql = format!("SELECT * FROM session_goals WHERE session_id = ? AND {LIVE} ORDER BY id DESC LIMIT 1");
    Ok(sqlx::query_as::<_, SessionGoal>(sqlx::AssertSqlSafe(&*sql)).bind(db_id(session_id)).fetch_optional(pool).await?)
}

/// The session's newest goal, live or ended.
pub async fn latest_session_goal(pool: &DbPool, session_id: &str) -> Result<Option<SessionGoal>> {
    Ok(sqlx::query_as::<_, SessionGoal>("SELECT * FROM session_goals WHERE session_id = ? ORDER BY id DESC LIMIT 1").bind(db_id(session_id)).fetch_optional(pool).await?)
}

pub async fn get_session_goal(pool: &DbPool, session_id: &str, id: &str) -> Result<Option<SessionGoal>> {
    Ok(sqlx::query_as::<_, SessionGoal>("SELECT * FROM session_goals WHERE session_id = ? AND id = ?").bind(db_id(session_id)).bind(db_id(id)).fetch_optional(pool).await?)
}

/// Write every mutable field of `goal` (and move `updated_at`), only while
/// the stored row is still the one `goal` was read as (its `updated_at`):
/// a write made meanwhile (a Clear, a pause) is never overwritten by a
/// stale copy. Returns the stored row, or `None` when it no longer exists
/// or changed since it was read.
pub async fn save_session_goal(pool: &DbPool, goal: &SessionGoal) -> Result<Option<SessionGoal>> {
    save_goal_where(pool, goal, None).await
}

/// [`save_session_goal`] only while the stored row's status is still
/// `expected`: `None` when someone moved it meanwhile (a pause, a clear).
pub async fn save_session_goal_if(pool: &DbPool, goal: &SessionGoal, expected: &str) -> Result<Option<SessionGoal>> {
    save_goal_where(pool, goal, Some(expected)).await
}

async fn save_goal_where(pool: &DbPool, goal: &SessionGoal, expected: Option<&str>) -> Result<Option<SessionGoal>> {
    Ok(sqlx::query_as::<_, SessionGoal>(
        "UPDATE session_goals SET status = ?, pause_reason = ?, detail = ?, max_turns = ?, turns_used = ?, \
         tokens_used = ?, active_seconds = ?, rejected_claims = ?, idle_turns = ?, updated_at = ?, ended_at = ? \
         WHERE session_id = ? AND id = ? AND updated_at = ? AND (? IS NULL OR status = ?) RETURNING *",
    )
    .bind(&goal.status)
    .bind(&goal.pause_reason)
    .bind(&goal.detail)
    .bind(goal.max_turns)
    .bind(goal.turns_used)
    .bind(goal.tokens_used)
    .bind(goal.active_seconds)
    .bind(goal.rejected_claims)
    .bind(goal.idle_turns)
    .bind(now_db())
    .bind(&goal.ended_at)
    .bind(db_id(&goal.session_id))
    .bind(db_id(&goal.id))
    .bind(&goal.updated_at)
    .bind(expected)
    .bind(expected)
    .fetch_optional(pool)
    .await?)
}

/// Every active goal, across sessions.
pub async fn active_session_goals(pool: &DbPool) -> Result<Vec<SessionGoal>> {
    Ok(sqlx::query_as::<_, SessionGoal>("SELECT * FROM session_goals WHERE status = ?").bind(GOAL_ACTIVE).fetch_all(pool).await?)
}

/// A live goal as session lists show it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LiveGoalSummary {
    pub status: String,
    pub turns_used: i64,
    pub max_turns: i64,
}

/// Live goals by on-disk session id, for the given session ids.
pub async fn live_goal_summaries(pool: &DbPool, session_ids: &[String]) -> Result<HashMap<String, LiveGoalSummary>> {
    let mut out = HashMap::new();
    for chunk in session_ids.chunks(500) {
        let marks = vec!["?"; chunk.len()].join(",");
        let sql = format!("SELECT session_id, status, turns_used, max_turns FROM session_goals WHERE {LIVE} AND session_id IN ({marks})");
        let mut q = sqlx::query_as::<_, (String, String, i64, i64)>(sqlx::AssertSqlSafe(&*sql));
        for sid in chunk {
            q = q.bind(db_id(sid));
        }
        out.extend(q.fetch_all(pool).await?.into_iter().map(|(sid, status, turns_used, max_turns)| (sid, LiveGoalSummary { status, turns_used, max_turns })));
    }
    Ok(out)
}

/// Drop the session's queued goal continuations (`extra.goal_turn`), so a
/// paused, cleared or restarted goal does not run the turn it had queued.
/// Queued user messages stay. Returns how many were dropped.
pub async fn delete_queued_goal_reminders(pool: &DbPool, session_id: &str) -> Result<u64> {
    let done = sqlx::query(concat!(
        "DELETE FROM session_messages WHERE session_id = ? AND kind IN ",
        crate::queries::queued::queued_kinds!(),
        " AND json_extract(extra, '$.goal_turn') IS NOT NULL"
    ))
    .bind(db_id(session_id))
    .execute(pool)
    .await?;
    Ok(done.rows_affected())
}

/// The session's goal rules notes still pinned and kept out of summaries:
/// `(row id, extra)`.
pub async fn unreleased_goal_notes(pool: &DbPool, session_id: &str) -> Result<Vec<(String, Option<String>)>> {
    Ok(sqlx::query_as(
        "SELECT id, extra FROM session_messages WHERE session_id = ? AND kind = 'note' \
         AND json_extract(extra, '$.goal_note') = 1 AND json_extract(extra, '$.hidden_from_summary') IS NOT NULL",
    )
    .bind(db_id(session_id))
    .fetch_all(pool)
    .await?)
}

/// Where `goal_id`'s rules note sits in the session (its `seq`): the goal's
/// work follows it.
pub async fn goal_note_seq(pool: &DbPool, session_id: &str, goal_id: &str) -> Result<Option<i64>> {
    Ok(sqlx::query_scalar(
        "SELECT MIN(seq) FROM session_messages WHERE session_id = ? AND kind = 'note' \
         AND json_extract(extra, '$.goal_note') = 1 AND json_extract(extra, '$.goal_id') = ?",
    )
    .bind(db_id(session_id))
    .bind(api_uuid(goal_id))
    .fetch_one(pool)
    .await?)
}

/// Most characters of a row's text [`goal_work_rows`] reads: a tool result
/// opens with how the call ended, and the rest can be megabytes.
const WORK_TEXT_CHARS: usize = 400;

/// Binds the session, the note's `seq` twice, then the undo boundary's
/// `(seq, id)` when there is one.
fn goal_work_sql(undo: bool) -> String {
    let before = if undo { " AND (seq, id) < (?, ?)" } else { "" };
    format!(
        "SELECT id, session_id, role, substr(content, 1, {WORK_TEXT_CHARS}) AS content, NULL AS reasoning_content, tool_calls, tool_call_id, name, extra, created_at, seq, kind, pinned \
         FROM session_messages WHERE session_id = ? AND seq >= ? \
         AND (seq = ? OR role = 'tool' OR (role = 'assistant' AND tool_calls IS NOT NULL) OR extra LIKE '%\"command_exit\"%') \
         AND kind != 'reverted' AND kind NOT IN {}{before} ORDER BY seq ASC, id ASC",
        crate::queries::queued::QUEUED_KINDS_SQL
    )
}

/// What ran for `goal_id`, oldest first: its rules note, then every tool
/// call, tool result and background command's end since, whether or not a
/// summary has covered it. Texts are cut to their start. Empty when the goal
/// has no note.
pub async fn goal_work_rows(pool: &DbPool, session_id: &str, goal_id: &str) -> Result<Vec<SessionMessage>> {
    let Some(from) = goal_note_seq(pool, session_id, goal_id).await? else { return Ok(vec![]) };
    let boundary = match crate::get_session(pool, session_id).await? {
        Some(session) => crate::revert_boundary(pool, &session).await?,
        None => None,
    };
    let sql = goal_work_sql(boundary.is_some());
    let mut q = sqlx::query_as::<_, SessionMessage>(sqlx::AssertSqlSafe(&*sql)).bind(db_id(session_id)).bind(from).bind(from);
    if let Some(b) = &boundary {
        q = q.bind(b.seq).bind(&b.id);
    }
    Ok(q.fetch_all(pool).await?)
}

/// Release one rules note: unpin it with `note_extra` (no longer hidden from
/// summaries) and append `ended`, in one transaction, so a crash cannot
/// release the note without its end note.
pub async fn release_goal_note(pool: &DbPool, session_id: &str, note_id: &str, note_extra: &Value, ended: NewMessage) -> Result<()> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    sqlx::query("UPDATE session_messages SET pinned = 0, extra = ? WHERE id = ?").bind(json_db(Some(note_extra))).bind(note_id).execute(&mut *tx).await?;
    crate::save_message_id(&mut tx, session_id, ended).await?;
    tx.commit().await?;
    Ok(())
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
    const OTHER: &str = "0190f2a8-7c1e-7d3a-9b2c-222222222222";

    #[tokio::test]
    async fn a_new_goal_clears_the_live_one() {
        let (_d, pool) = pool().await;
        let first = insert_session_goal(&pool, SID, "tests pass", 50).await.unwrap();
        assert_eq!((first.status.as_str(), first.turns_used, first.max_turns), (GOAL_ACTIVE, 0, 50));
        // A live goal is replaced only through `retire`, which stores the row it returns.
        assert!(insert_session_goal(&pool, SID, "refused", 10).await.is_err(), "a plain insert does not clear a live goal");
        let retire = |mut g: SessionGoal| {
            (g.status, g.pause_reason, g.ended_at) = (GOAL_CLEARED.into(), None, Some(now_db()));
            g
        };
        let second = insert_session_goal_replacing(&pool, SID, "lint clean", 10, retire).await.unwrap();
        insert_session_goal(&pool, OTHER, "elsewhere", 5).await.unwrap();

        let live = live_session_goal(&pool, SID).await.unwrap().unwrap();
        assert_eq!((live.id.as_str(), live.max_turns), (second.id.as_str(), 10));
        let old = get_session_goal(&pool, SID, &api_uuid(&first.id)).await.unwrap().unwrap();
        assert_eq!(old.status, GOAL_CLEARED);
        assert!(old.ended_at.is_some());
        assert_eq!(latest_session_goal(&pool, SID).await.unwrap().unwrap().id, second.id);
    }

    #[tokio::test]
    async fn save_writes_progress_and_ending_leaves_no_live_goal() {
        let (_d, pool) = pool().await;
        let mut g = insert_session_goal(&pool, SID, "ship it", 50).await.unwrap();
        g.turns_used = 3;
        g.tokens_used = 12_345;
        g.detail = Some("evidence".into());
        g.status = GOAL_ACHIEVED.into();
        g.ended_at = Some(now_db());
        let saved = save_session_goal(&pool, &g).await.unwrap().unwrap();
        assert_eq!((saved.turns_used, saved.tokens_used, saved.status.as_str()), (3, 12_345, GOAL_ACHIEVED));
        assert!(live_session_goal(&pool, SID).await.unwrap().is_none());
        assert_eq!(saved.to_api()["detail"], "evidence");
        assert_eq!(saved.to_api()["session_id"], SID);
    }

    #[tokio::test]
    async fn a_conditional_save_refuses_a_goal_moved_meanwhile() {
        let (_d, pool) = pool().await;
        let mut g = insert_session_goal(&pool, SID, "ship it", 50).await.unwrap();
        g.status = GOAL_PAUSED.into();
        save_session_goal(&pool, &g).await.unwrap();
        g.status = GOAL_ACHIEVED.into();
        assert_eq!(save_session_goal_if(&pool, &g, GOAL_ACTIVE).await.unwrap(), None);
        assert_eq!(live_session_goal(&pool, SID).await.unwrap().unwrap().status, GOAL_PAUSED);
    }

    /// A copy read before another write cannot overwrite it.
    #[tokio::test]
    async fn a_stale_copy_does_not_overwrite_a_newer_write() {
        let (_d, pool) = pool().await;
        let read = insert_session_goal(&pool, SID, "a", 50).await.unwrap();
        let mut cleared = read.clone();
        cleared.status = GOAL_CLEARED.into();
        cleared.ended_at = Some(now_db());
        let cleared = save_session_goal(&pool, &cleared).await.unwrap().expect("first write lands");
        let mut stale = read;
        stale.status = GOAL_PAUSED.into();
        stale.pause_reason = Some("restart".into());
        assert_eq!(save_session_goal(&pool, &stale).await.unwrap(), None, "the restart's pause is refused");
        assert_eq!(get_session_goal(&pool, SID, &cleared.id).await.unwrap().unwrap().status, GOAL_CLEARED);
    }

    #[tokio::test]
    async fn live_goal_summaries_cover_active_and_paused_goals() {
        let (_d, pool) = pool().await;
        insert_session_goal(&pool, SID, "a", 50).await.unwrap();
        let mut b = insert_session_goal(&pool, OTHER, "b", 50).await.unwrap();
        b.status = GOAL_PAUSED.into();
        b.pause_reason = Some("user".into());
        save_session_goal(&pool, &b).await.unwrap();

        let goals = live_goal_summaries(&pool, &[SID.to_string(), OTHER.to_string()]).await.unwrap();
        assert_eq!(goals.get(&db_id(SID)), Some(&LiveGoalSummary { status: GOAL_ACTIVE.into(), turns_used: 0, max_turns: 50 }));
        assert_eq!(goals.get(&db_id(OTHER)), Some(&LiveGoalSummary { status: GOAL_PAUSED.into(), turns_used: 0, max_turns: 50 }));
        assert_eq!(goals.len(), 2);
    }

    #[tokio::test]
    async fn only_one_live_goal_per_session() {
        let (_d, pool) = pool().await;
        insert_session_goal(&pool, SID, "a", 50).await.unwrap();
        let dup = sqlx::query("INSERT INTO session_goals (session_id, id, objective, status, max_turns, created_at, updated_at) VALUES (?, ?, 'b', 'paused', 5, ?, ?)")
            .bind(db_id(SID))
            .bind(new_id())
            .bind(now_db())
            .bind(now_db())
            .execute(&pool)
            .await;
        assert!(dup.is_err(), "a second live goal was stored");
    }

    #[tokio::test]
    async fn dropping_queued_reminders_keeps_queued_user_messages() {
        let (_d, pool) = pool().await;
        for sid in [SID, OTHER] {
            crate::create_session(&pool, crate::NewSession { id: Some(uuid::Uuid::parse_str(sid).unwrap()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        }
        let Value::Object(reminder) = json!({"goal_turn": {"turn": 2}}) else { unreachable!() };
        crate::save_queued_user_message(&pool, SID, "<goal_reminder>", Some(reminder.clone())).await.unwrap();
        crate::save_queued_user_message(&pool, SID, "also fix the README", None).await.unwrap();
        crate::save_queued_user_message(&pool, OTHER, "<goal_reminder>", Some(reminder)).await.unwrap();

        assert_eq!(delete_queued_goal_reminders(&pool, SID).await.unwrap(), 1);
        assert!(crate::has_queued_user_messages(&pool, SID).await.unwrap(), "the user's message stays");
        assert!(crate::has_queued_user_messages(&pool, OTHER).await.unwrap(), "other sessions keep theirs");
    }

    /// The goal's work is every row from its rules note on, summarized ones
    /// included; an undone row did not happen.
    #[tokio::test]
    async fn goal_work_is_read_from_its_note_without_what_was_undone() {
        let (_d, pool) = pool().await;
        crate::create_session(&pool, crate::NewSession { id: Some(uuid::Uuid::parse_str(SID).unwrap()), workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let goal = insert_session_goal(&pool, SID, "ship it", 50).await.unwrap();
        let call =
            |id: &str| NewMessage { tool_calls: Some(json!([{"id": id, "type": "function", "function": {"name": "shell", "arguments": "{}"}}])), ..NewMessage::assistant(None) };
        let save = |m: NewMessage| crate::save_message(&pool, SID, m);
        save(call("before")).await.unwrap();
        let Value::Object(note) = json!({"goal_note": true, "goal_id": api_uuid(&goal.id)}) else { unreachable!() };
        save(NewMessage { kind: Some("note".into()), extra: Some(note), ..NewMessage::user("<session_goal>") }).await.unwrap();
        save(call("ran")).await.unwrap();
        save(NewMessage::tool("ran", "shell", "x".repeat(5_000))).await.unwrap();
        save(NewMessage { is_summary: true, ..NewMessage::user("Summary.") }).await.unwrap();
        let undone = save(call("undone")).await.unwrap();
        sqlx::query("UPDATE session_messages SET kind = 'reverted' WHERE id = ?").bind(&undone.id).execute(&pool).await.unwrap();

        let rows = goal_work_rows(&pool, SID, &goal.id).await.unwrap();

        let roles: Vec<&str> = rows.iter().map(|r| r.role.as_str()).collect();
        assert_eq!(roles, ["user", "assistant", "tool"], "the note, the call and its result");
        assert!(rows[2].content.as_ref().unwrap().len() < 1_000, "only the start of a result is read");
        assert!(goal_work_rows(&pool, SID, &new_id()).await.unwrap().is_empty(), "no note, no work");
        let plan: Vec<(i64, i64, i64, String)> =
            sqlx::query_as(sqlx::AssertSqlSafe(format!("EXPLAIN QUERY PLAN {}", goal_work_sql(false)))).bind(SID).bind(0).bind(0).fetch_all(&pool).await.unwrap();
        assert!(plan.iter().any(|p| p.3.contains("ix_session_messages_session_seq_id (session_id=? AND seq>?)")), "{plan:?}");
    }
}
