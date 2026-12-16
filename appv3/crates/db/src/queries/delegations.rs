//! `delegations` — one row per link from a session that handed work out
//! (`sender_session_id`) to the session doing it (`session_id`) (v3 only,
//! revision 00000035).
//!
//! `status` is the link's state in `agent::delegation::state`, the only
//! writer of it: what the delegated session still owes its sender. Both
//! sessions' deletion removes the row (`ON DELETE CASCADE`), so nobody waits
//! on a session that is gone and nothing answers a sender that is gone.

use crate::codec::{api_dt, api_uuid, db_id, new_id, now_db};
use crate::pool::DbPool;
use anyhow::Result;
use serde_json::{json, Value};

/// The states in which the delegated session still works for its sender:
/// a report will come back and start the sender's next turn.
pub const DELEGATION_WAITING: [&str; 2] = ["working", "stalled"];

/// [`DELEGATION_WAITING`] as the SQL condition, written exactly as the
/// partial index `ix_delegations_waiting` says it, so SQLite uses the index.
const WAITING_SQL: &str = "status IN ('working', 'stalled')";

#[derive(Debug, Clone, PartialEq, sqlx::FromRow)]
pub struct Delegation {
    pub id: String,
    pub sender_session_id: String,
    pub session_id: String,
    pub handle: String,
    /// The agent profile old links ran (agent profiles are gone; new links
    /// leave it empty).
    pub profile: Option<String>,
    pub status: String,
    /// The state's data: why it stalled, or the error the sender was told.
    pub detail: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

impl Delegation {
    /// API form: hyphenated ids and ISO datetimes.
    pub fn to_api(&self) -> Value {
        json!({
            "id": api_uuid(&self.id),
            "sender_session_id": api_uuid(&self.sender_session_id),
            "session_id": api_uuid(&self.session_id),
            "handle": self.handle,
            "status": self.status,
            "detail": self.detail,
            "created_at": api_dt(&self.created_at),
            "updated_at": api_dt(&self.updated_at),
        })
    }
}

/// Insert a new link. `handle` must be free for the sender (unique index).
/// Only `agent::delegation::state::open` calls this.
pub async fn insert_delegation(pool: &DbPool, sender: &str, session: &str, handle: &str, status: &str) -> Result<Delegation> {
    let now = now_db();
    Ok(sqlx::query_as::<_, Delegation>(
        "INSERT INTO delegations (id, sender_session_id, session_id, handle, profile, status, detail, created_at, updated_at) \
         VALUES (?, ?, ?, ?, NULL, ?, NULL, ?, ?) RETURNING *",
    )
    .bind(new_id())
    .bind(db_id(sender))
    .bind(db_id(session))
    .bind(handle)
    .bind(status)
    .bind(&now)
    .bind(&now)
    .fetch_one(pool)
    .await?)
}

/// Move a link to `status` (with its `detail`) only while it is still in
/// `expected`: `None` when someone moved it meanwhile. Only
/// `agent::delegation::state::transition` calls this.
pub async fn update_delegation_if(pool: &DbPool, id: &str, expected: &str, status: &str, detail: Option<&str>) -> Result<Option<Delegation>> {
    Ok(sqlx::query_as::<_, Delegation>("UPDATE delegations SET status = ?, detail = ?, updated_at = ? WHERE id = ? AND status = ? RETURNING *")
        .bind(status)
        .bind(detail)
        .bind(now_db())
        .bind(db_id(id))
        .bind(expected)
        .fetch_optional(pool)
        .await?)
}

/// The link from `sender` to `session`, if there is one.
pub async fn get_delegation(pool: &DbPool, sender: &str, session: &str) -> Result<Option<Delegation>> {
    Ok(sqlx::query_as::<_, Delegation>("SELECT * FROM delegations WHERE sender_session_id = ? AND session_id = ?")
        .bind(db_id(sender))
        .bind(db_id(session))
        .fetch_optional(pool)
        .await?)
}

/// The link `sender` calls `handle` (case-insensitive), if there is one.
pub async fn get_delegation_by_handle(pool: &DbPool, sender: &str, handle: &str) -> Result<Option<Delegation>> {
    Ok(sqlx::query_as::<_, Delegation>("SELECT * FROM delegations WHERE sender_session_id = ? AND handle = ? COLLATE NOCASE")
        .bind(db_id(sender))
        .bind(handle.trim())
        .fetch_optional(pool)
        .await?)
}

/// Every link `sender` opened, oldest first.
pub async fn delegations_from(pool: &DbPool, sender: &str) -> Result<Vec<Delegation>> {
    Ok(sqlx::query_as::<_, Delegation>("SELECT * FROM delegations WHERE sender_session_id = ? ORDER BY created_at ASC, id ASC").bind(db_id(sender)).fetch_all(pool).await?)
}

/// Every link that hands work to `session`, oldest first.
pub async fn delegations_to(pool: &DbPool, session: &str) -> Result<Vec<Delegation>> {
    Ok(sqlx::query_as::<_, Delegation>("SELECT * FROM delegations WHERE session_id = ? ORDER BY created_at ASC, id ASC").bind(db_id(session)).fetch_all(pool).await?)
}

/// How many links `sender` has opened with a handle starting `prefix#`.
pub async fn count_delegation_handles(pool: &DbPool, sender: &str, prefix: &str) -> Result<i64> {
    Ok(sqlx::query_scalar("SELECT COUNT(*) FROM delegations WHERE sender_session_id = ? AND handle LIKE ? ESCAPE '\\'")
        .bind(db_id(sender))
        .bind(format!("{}#%", prefix.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_")))
        .fetch_one(pool)
        .await?)
}

/// Whether `sender` waits on a link ([`DELEGATION_WAITING`]).
pub async fn has_waiting_delegations(pool: &DbPool, sender: &str) -> Result<bool> {
    let found: Option<i64> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT 1 FROM delegations WHERE sender_session_id = ? AND {WAITING_SQL} LIMIT 1")))
        .bind(db_id(sender))
        .fetch_optional(pool)
        .await?;
    Ok(found.is_some())
}

/// Links still working ([`DELEGATION_WAITING`]) anywhere in the conversation
/// `session` belongs to: the tree under its topmost `parent_session_id`.
pub async fn count_waiting_delegations_in_tree(pool: &DbPool, session: &str) -> Result<i64> {
    Ok(sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "WITH RECURSIVE up(id, parent) AS ( \
           SELECT id, parent_session_id FROM chat_sessions WHERE id = ? \
           UNION SELECT c.id, c.parent_session_id FROM chat_sessions c JOIN up u ON c.id = u.parent), \
         tree(id) AS ( \
           SELECT id FROM up WHERE parent IS NULL \
           UNION SELECT c.id FROM chat_sessions c JOIN tree t ON c.parent_session_id = t.id) \
         SELECT COUNT(*) FROM delegations WHERE sender_session_id IN (SELECT id FROM tree) AND {WAITING_SQL}"
    )))
    .bind(db_id(session))
    .fetch_one(pool)
    .await?)
}

/// Every link still working ([`DELEGATION_WAITING`]), oldest first.
pub async fn waiting_delegations(pool: &DbPool) -> Result<Vec<Delegation>> {
    Ok(sqlx::query_as::<_, Delegation>(sqlx::AssertSqlSafe(format!("SELECT * FROM delegations WHERE {WAITING_SQL} ORDER BY created_at ASC, id ASC"))).fetch_all(pool).await?)
}

/// Every sender that waits on a link, as API ids.
pub async fn senders_with_waiting_delegations(pool: &DbPool) -> Result<Vec<String>> {
    let rows: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT DISTINCT sender_session_id FROM delegations WHERE {WAITING_SQL}"))).fetch_all(pool).await?;
    Ok(rows.iter().map(|s| api_uuid(s)).collect())
}

/// What `session` owes `sender` in a final reply, oldest first: every
/// answer it wrote for `sender`'s requests since it last replied to
/// `sender` (a completed `reply_from` row in `sender`). So an answer held
/// while the session's own work ran, then overtaken by the sender's next
/// request, still goes out. An answer belongs to the newest request any
/// session sent before it; a prompt the user typed in between steers that
/// request's work and keeps it.
///
/// A reply names the newest answer it covered (`reply_from.through`, a
/// `seq` in `session`). Its row's `created_at` is no bound: a reply queued
/// while the sender was busy takes the time it left the queue, after
/// answers it never carried. Replies written before `through` existed fall
/// back to that time.
pub async fn owed_answers(pool: &DbPool, sender: &str, session: &str) -> Result<Vec<String>> {
    let (through, since): (Option<i64>, Option<String>) = sqlx::query_as(
        "SELECT MAX(json_extract(extra, '$.reply_from.through')), MAX(created_at) FROM session_messages WHERE session_id = ? AND extra LIKE '%\"reply_from\"%' \
         AND json_extract(extra, '$.reply_from.session_id') = ? AND json_extract(extra, '$.reply_from.status') = 'completed'",
    )
    .bind(db_id(sender))
    .bind(api_uuid(session))
    .fetch_one(pool)
    .await?;
    let after = if through.is_some() { "seq > ?" } else { "created_at > ?" };
    let sql = format!(
        "SELECT seq, content FROM session_messages WHERE session_id = ? AND role = 'assistant' AND kind = 'chat' AND {after} \
         AND (tool_calls IS NULL OR tool_calls IN ('', '[]', 'null')) AND TRIM(COALESCE(content, '')) <> '' ORDER BY seq, id"
    );
    let query = sqlx::query_as::<_, (i64, String)>(sqlx::AssertSqlSafe(&*sql)).bind(db_id(session));
    let answers = match through {
        Some(seq) => query.bind(seq).fetch_all(pool).await?,
        None => query.bind(since.unwrap_or_default()).fetch_all(pool).await?,
    };
    let sender = api_uuid(sender);
    let mut owed = Vec::new();
    for (seq, content) in answers {
        let from: Option<Option<String>> = sqlx::query_scalar(
            "SELECT json_extract(extra, '$.sent_from.session_id') FROM session_messages WHERE session_id = ? AND role = 'user' \
             AND kind = 'chat' AND seq < ? AND extra LIKE '%\"sent_from\"%' AND json_extract(extra, '$.sent_from') IS NOT NULL \
             ORDER BY seq DESC, id DESC LIMIT 1",
        )
        .bind(db_id(session))
        .bind(seq)
        .fetch_optional(pool)
        .await?;
        if from.flatten().is_some_and(|f| api_uuid(&f) == sender) {
            owed.push(content);
        }
    }
    Ok(owed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{create_pool, create_session, NewSession};

    /// The SQL says the same set as the constant, and as the index does.
    #[test]
    fn the_waiting_condition_is_the_waiting_set() {
        let listed = DELEGATION_WAITING.map(|s| format!("'{s}'")).join(", ");
        assert_eq!(WAITING_SQL, format!("status IN ({listed})"));
        let migration = include_str!("../../resources/migrations/00000035.sql");
        assert!(migration.contains(&format!("ix_delegations_waiting ON delegations (sender_session_id) WHERE {WAITING_SQL}")), "{migration}");
    }

    async fn session(pool: &DbPool) -> String {
        let id = uuid::Uuid::now_v7();
        create_session(pool, NewSession { id: Some(id), workspace: "/nonexistent".into(), ..Default::default() }).await.unwrap();
        id.to_string()
    }

    #[tokio::test]
    async fn a_link_moves_only_from_the_status_it_was_read_in_and_goes_with_either_session() {
        let dir = tempfile::tempdir().unwrap();
        let pool = create_pool(dir.path().join("d.db")).await.unwrap();
        let (lead, child, other) = (session(&pool).await, session(&pool).await, session(&pool).await);
        let d = insert_delegation(&pool, &lead, &child, "explorer#1", "working").await.unwrap();
        assert!(insert_delegation(&pool, &lead, &other, "EXPLORER#1", "working").await.is_err(), "a handle is the sender's, in any case");
        insert_delegation(&pool, &lead, &other, "code#1", "handed_off").await.unwrap();
        assert!(insert_delegation(&pool, &lead, &child, "explorer#2", "working").await.is_err(), "one link per pair");
        assert_eq!(count_delegation_handles(&pool, &lead, "explorer").await.unwrap(), 1);
        assert_eq!(get_delegation_by_handle(&pool, &lead, "Explorer#1").await.unwrap().unwrap().id, d.id);
        assert!(has_waiting_delegations(&pool, &lead).await.unwrap());
        assert!(senders_with_waiting_delegations(&pool).await.unwrap().contains(&lead));

        assert!(update_delegation_if(&pool, &d.id, "answered", "working", None).await.unwrap().is_none(), "not in the expected status");
        let moved = update_delegation_if(&pool, &d.id, "working", "notified", Some("rate limited")).await.unwrap().unwrap();
        assert_eq!((moved.status.as_str(), moved.detail.as_deref()), ("notified", Some("rate limited")));
        assert!(update_delegation_if(&pool, &d.id, "notified", "bogus", None).await.is_err(), "the status trigger refuses unknown values");

        crate::delete_session_rows(&pool, &child).await.unwrap();
        assert!(get_delegation(&pool, &lead, &child).await.unwrap().is_none(), "a deleted session answers nobody");
        assert_eq!(delegations_from(&pool, &lead).await.unwrap().len(), 1);
        crate::delete_session_rows(&pool, &lead).await.unwrap();
        assert!(delegations_to(&pool, &other).await.unwrap().is_empty(), "a deleted sender is owed nothing");
    }

    #[tokio::test]
    async fn a_reply_owes_every_answer_to_the_senders_requests_since_its_last_reply() {
        use crate::{save_message, NewMessage};
        use serde_json::Map;
        let dir = tempfile::tempdir().unwrap();
        let pool = create_pool(dir.path().join("d.db")).await.unwrap();
        let (lead, child, other) = (session(&pool).await, session(&pool).await, session(&pool).await);
        let at = |n: u32| Some(format!("2026-01-01 00:00:{n:02}.000000"));
        let extra = |key: &str, v: Value| Some(Map::from_iter([(key.to_string(), v)]));
        let request =
            |from: &str, n: u32| NewMessage { extra: extra("sent_from", json!({"session_id": api_uuid(from), "hops": 1})), created_at: at(n), ..NewMessage::user("do it") };
        let answer = |text: &str, n: u32| NewMessage { created_at: at(n), ..NewMessage::assistant(Some(text.into())) };
        let reply = |status: &str, n: u32| NewMessage {
            extra: extra("reply_from", json!({"session_id": api_uuid(&child), "status": status})),
            created_at: at(n),
            ..NewMessage::user("reply")
        };
        let rows = [
            request(&lead, 1),
            answer("Started, waiting for it.", 2),
            NewMessage { extra: extra("from_agent", json!("shell")), created_at: at(3), ..NewMessage::user("[Background command 1 succeeded]") },
            answer("First is done.", 4),
            request(&other, 5),
            answer("For the other session.", 6),
            request(&lead, 7),
            NewMessage { tool_calls: Some(json!([{"id": "c1"}])), created_at: at(8), ..NewMessage::assistant(Some("Looking.".into())) },
            answer("Second is done.", 9),
        ];
        for row in rows {
            save_message(&pool, &child, row).await.unwrap();
        }
        assert_eq!(owed_answers(&pool, &lead, &child).await.unwrap(), ["Started, waiting for it.", "First is done.", "Second is done."]);
        save_message(&pool, &lead, reply("stopped", 10)).await.unwrap();
        assert_eq!(owed_answers(&pool, &lead, &child).await.unwrap().len(), 3, "a notice of a stopped turn answered nothing");
        save_message(&pool, &lead, reply("completed", 11)).await.unwrap();
        assert!(owed_answers(&pool, &lead, &child).await.unwrap().is_empty(), "the reply carried them");
        save_message(&pool, &child, request(&lead, 12)).await.unwrap();
        let third = save_message(&pool, &child, answer("Third is done.", 13)).await.unwrap();
        assert_eq!(owed_answers(&pool, &lead, &child).await.unwrap(), ["Third is done."]);

        // The reply carrying "Third" waited in the sender's queue; it left it
        // (and took that time) after the next answer was written.
        save_message(&pool, &child, answer("Fourth is done.", 15)).await.unwrap();
        let carried = NewMessage {
            extra: extra("reply_from", json!({"session_id": api_uuid(&child), "status": "completed", "through": third.seq})),
            created_at: at(16),
            ..NewMessage::user("reply")
        };
        save_message(&pool, &lead, carried).await.unwrap();
        assert_eq!(owed_answers(&pool, &lead, &child).await.unwrap(), ["Fourth is done."], "the reply's own time is not where it ended");
    }
}
