//! `SQLiteCheckpointer` — persists a turn's messages to SQLite.
//!
//! A message is persisted exactly when it carries a `db_id`.

use crate::history::to_new_message;
use crate::hooks::{AgentState, RunContext};
use crate::stream_store::store;
use crate::util::Event;
use anyhow::Result;
use appv3_db::{self as db, DbPool, SEQ_STEP};
use appv3_providers::ChatMessage;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;

pub struct Checkpointer {
    pool: DbPool,
    stream_session_id: Option<String>,
    agent_name: Option<String>,
    flushed_pinned: Mutex<HashMap<String, bool>>,
    seeded_tokens: Mutex<i64>,
    /// Set when a save finds the session row gone (see [`Self::stop_when_session_gone`]).
    stop_on_missing_session: Vec<Event>,
}

/// Prompt-token count of the last model call in `history`.
/// A note the runtime writes for the model alone (kind `note`, hidden from
/// the user), such as the ones compaction places after its summary.
fn is_runtime_note(m: &ChatMessage) -> bool {
    matches!(m, ChatMessage::User { meta, .. } if meta.kind == db::kind::NOTE && meta.extra.as_ref().and_then(|e| e.get("hidden_from_user")).is_some_and(crate::util::truthy))
}

fn last_prompt_tokens(history: &[ChatMessage]) -> i64 {
    for m in history.iter().rev() {
        if m.meta().is_summary() {
            continue;
        }
        if let Some(Value::Object(u)) = m.meta().extra.as_ref().and_then(|e| e.get("usage")) {
            if let Some(n) = u.get("input").and_then(|v| v.as_i64()) {
                return n;
            }
        }
    }
    0
}

impl Checkpointer {
    pub fn new(pool: DbPool, stream_session_id: Option<String>, agent_name: Option<String>) -> Self {
        Self { pool, stream_session_id, agent_name, flushed_pinned: Mutex::new(HashMap::new()), seeded_tokens: Mutex::new(0), stop_on_missing_session: vec![] }
    }

    /// Set `stop` when a save finds the session deleted, so the run ends
    /// instead of working on with nowhere to save.
    pub fn stop_when_session_gone(mut self, stop: Event) -> Self {
        self.stop_on_missing_session.push(stop);
        self
    }

    pub fn mark_loaded(&self, messages: &[ChatMessage]) {
        let mut p = self.flushed_pinned.lock().unwrap();
        for m in messages {
            if let Some(id) = &m.meta().db_id {
                p.entry(id.clone()).or_insert(m.meta().pinned);
            }
        }
        let t = last_prompt_tokens(messages);
        if t > 0 {
            *self.seeded_tokens.lock().unwrap() = t;
        }
    }

    pub fn seed_state(&self, state: &mut AgentState) {
        let t = *self.seeded_tokens.lock().unwrap();
        if t > 0 {
            state.last_prompt_tokens = t;
        }
    }

    /// The gap just before row `anchor_id`: `(position before it, its position)`.
    async fn gap_before(conn: &mut sqlx::SqliteConnection, anchor_id: &str) -> Result<Option<(i64, i64)>> {
        let Some(row) = db::get_message(&mut *conn, anchor_id).await? else {
            return Ok(None);
        };
        let prev: Option<i64> =
            sqlx::query_scalar("SELECT MAX(seq) FROM session_messages WHERE session_id = ? AND seq < ?").bind(&row.session_id).bind(row.seq).fetch_one(&mut *conn).await?;
        Ok(Some((prev.unwrap_or(0), row.seq)))
    }

    /// Persist new messages and flush `pinned` flips. Never fails the turn.
    pub async fn sync(&self, ctx: &RunContext, state: &mut AgentState) {
        if ctx.session_id.is_none() {
            return;
        }
        if let Err(e) = self.sync_inner(ctx, state).await {
            if !self.stop_on_missing_session.is_empty() && self.session_deleted(ctx).await {
                tracing::warn!("checkpointer_session_gone_stopping_run session_id={:?} error={}", ctx.session_id, e);
                for ev in &self.stop_on_missing_session {
                    ev.set();
                }
                return;
            }
            tracing::error!("checkpointer_sync_failed session_id={:?} error={}", ctx.session_id, e);
        }
    }

    /// Whether the run's session row is gone (deleted while the run went on).
    async fn session_deleted(&self, ctx: &RunContext) -> bool {
        let Some(sid) = &ctx.session_id else { return false };
        matches!(db::get_session(&self.pool, sid).await, Ok(None))
    }

    async fn sync_inner(&self, ctx: &RunContext, state: &mut AgentState) -> Result<()> {
        let sid = ctx.session_id.clone().unwrap_or_default();
        let pin_updates: Vec<(String, bool)> = {
            let flushed = self.flushed_pinned.lock().unwrap();
            state
                .messages
                .iter()
                .filter(|m| !matches!(m, ChatMessage::System { .. }))
                .filter_map(|m| {
                    let id = m.meta().db_id.as_ref()?;
                    (flushed.get(id).copied().unwrap_or(false) != m.meta().pinned).then(|| (id.clone(), m.meta().pinned))
                })
                .collect()
        };
        // Handoffs are reconstructed from delivered prompts on every load.
        let new_idx: Vec<usize> = (0..state.messages.len())
            .filter(|&i| {
                let meta = state.messages[i].meta();
                meta.db_id.is_none() && !meta.extra.as_ref().is_some_and(|e| e.contains_key("client_handoff"))
            })
            .collect();
        if !new_idx.is_empty() || !pin_updates.is_empty() {
            // One write transaction per sync: the batch lands whole or not at
            // all (unsaved messages keep no `db_id` and go again next sync).
            // IMMEDIATE takes the write lock up front, so the reads below
            // cannot go stale under a concurrent `save_message`.
            let mut tx = self.pool.begin_with("BEGIN IMMEDIATE").await?;
            // Summary anchors. A summary goes before a saved message that
            // joined after it (a steer sent while the call after the summary
            // is retried), and so do the runtime notes compaction placed
            // right before it (the session plan, the full skill list) and
            // right after it (background commands, delegated work), in the
            // order they were sent: saved at the end instead, a reload sends
            // them after that message, so the next turn's request no longer
            // starts with the requests the current turn sent and the prompt
            // cache misses.
            let mut anchored: HashMap<usize, i64> = HashMap::new();
            for &i in &new_idx {
                if !state.messages[i].meta().is_summary() {
                    continue;
                }
                let anchor =
                    state.messages[i + 1..].iter().find(|m| m.meta().db_id.is_some() && !m.meta().exclude_from_context && !m.meta().pinned).and_then(|m| m.meta().db_id.clone());
                if let Some(a) = anchor {
                    if let Some((prev, upper)) = Self::gap_before(&mut tx, &a).await? {
                        let new_note = |m: &&ChatMessage| m.meta().db_id.is_none() && is_runtime_note(m);
                        let before = state.messages[..i].iter().rev().take_while(new_note).count();
                        let after = state.messages[i + 1..].iter().take_while(new_note).count();
                        let mut at = prev;
                        for j in i - before..=i + after {
                            at = db::seq_between(at, upper);
                            anchored.insert(j, at);
                        }
                    }
                }
            }
            for (flag, ids) in [
                (true, pin_updates.iter().filter(|(_, v)| *v).map(|(k, _)| k.clone()).collect::<Vec<_>>()),
                (false, pin_updates.iter().filter(|(_, v)| !*v).map(|(k, _)| k.clone()).collect()),
            ] {
                for id in ids {
                    sqlx::query("UPDATE session_messages SET pinned = ? WHERE id = ?").bind(flag).bind(db::codec::db_id(&id)).execute(&mut *tx).await?;
                }
            }
            let mut tail: Option<i64> = None;
            let mut saved: Vec<(usize, String)> = Vec::with_capacity(new_idx.len());
            for &i in &new_idx {
                let m = &state.messages[i];
                let save = match m {
                    ChatMessage::Assistant(a) => {
                        let has = a.content.as_deref().map(|c| !c.trim().is_empty()).unwrap_or(false)
                            || a.reasoning_content.as_deref().map(|c| !c.trim().is_empty()).unwrap_or(false)
                            || a.tool_calls.as_ref().map(|t| !t.is_empty()).unwrap_or(false)
                            || a.reasoning_items.as_ref().map(|t| !t.is_empty()).unwrap_or(false)
                            || a.meta.is_summary();
                        if !has {
                            tracing::debug!("checkpointer_skip_empty_assistant session_id={}", sid);
                        }
                        has
                    }
                    ChatMessage::Tool { .. } => true,
                    ChatMessage::User { meta, .. } => meta.is_summary() || meta.extra.as_ref().and_then(|e| e.get("hidden_from_user")).map(crate::util::truthy).unwrap_or(false),
                    ChatMessage::System { .. } => false,
                };
                if !save {
                    continue;
                }
                let seq = match (m, anchored.get(&i)) {
                    (ChatMessage::Tool { .. }, _) | (_, None) => {
                        let next = match tail {
                            None => db::next_seq(&mut *tx, &sid).await?,
                            Some(t) => t + SEQ_STEP,
                        };
                        tail = Some(next);
                        next
                    }
                    (_, Some(s)) => *s,
                };
                let mut nm = to_new_message(m);
                nm.is_summary = m.meta().is_summary();
                nm.pinned = Some(m.meta().pinned);
                nm.seq = Some(seq);
                let id = db::save_message_id(&mut tx, &sid, nm).await?;
                saved.push((i, db::codec::api_uuid(&id)));
            }
            if !pin_updates.is_empty() {
                db::bump_history_revision(&mut *tx, &sid, true).await?;
            }
            tx.commit().await?;
            let mut flushed = self.flushed_pinned.lock().unwrap();
            for (i, id) in saved {
                let pinned = state.messages[i].meta().pinned;
                state.messages[i].meta_mut().db_id = Some(id.clone());
                flushed.insert(id, pinned);
            }
            for (k, v) in pin_updates {
                flushed.insert(k, v);
            }
        }
        if let (Some(ss), Some(agent)) = (&self.stream_session_id, &self.agent_name) {
            store().commit_agent_content(ss, agent);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::util::Event;

    fn ctx(sid: &str) -> RunContext {
        RunContext { session_id: Some(sid.to_string()), run_id: "run".into(), agent_name: "worker#1".into(), workspace: None }
    }

    /// A run whose session was deleted can never save again: in production
    /// one woke from a long provider wait, ran shell commands for the
    /// deleted session, and failed every save. The first failed save ends it.
    #[tokio::test]
    async fn a_save_into_a_deleted_session_stops_the_run() {
        let root = tempfile::tempdir().unwrap();
        let pool = db::create_pool(root.path().join("oad.db")).await.unwrap();
        let gone = uuid::Uuid::now_v7().to_string();
        let stop = Event::new();
        let cp = Checkpointer::new(pool, None, None).stop_when_session_gone(stop.clone());
        let mut state = AgentState::new(vec![ChatMessage::assistant("still working")], String::new());

        cp.sync(&ctx(&gone), &mut state).await;

        assert!(stop.is_set(), "the run was left running against a deleted session");
    }

    #[tokio::test]
    async fn a_save_into_a_live_session_leaves_the_run_alone() {
        let root = tempfile::tempdir().unwrap();
        let pool = db::create_pool(root.path().join("oad.db")).await.unwrap();
        let row = db::create_session(&pool, db::NewSession { workspace: "/tmp".into(), ..Default::default() }).await.unwrap();
        let sid = db::codec::api_uuid(&row.id);
        let stop = Event::new();
        let cp = Checkpointer::new(pool, None, None).stop_when_session_gone(stop.clone());
        let mut state = AgentState::new(vec![ChatMessage::assistant("working")], String::new());

        cp.sync(&ctx(&sid), &mut state).await;

        assert!(!stop.is_set());
        assert!(state.messages[0].meta().db_id.is_some(), "the message was not saved");
    }

    /// A write hit a full disk, SQLite rolled its transaction back on its
    /// own, and the connection went back to the pool
    /// still counted as in a transaction. Every save that drew it failed
    /// ("non-zero transaction depth") until a restart, so tool calls and
    /// results stopped reaching the database.
    #[tokio::test]
    async fn saves_keep_working_after_a_write_hit_a_full_disk() {
        let root = tempfile::tempdir().unwrap();
        let pool = db::create_pool(root.path().join("oad.db")).await.unwrap();
        let row = db::create_session(&pool, db::NewSession { workspace: "/tmp".into(), ..Default::default() }).await.unwrap();
        let sid = db::codec::api_uuid(&row.id);
        sqlx::query("CREATE TABLE filler (v BLOB)").execute(&pool).await.unwrap();

        {
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await.unwrap();
            let pages: i64 = sqlx::query_scalar("PRAGMA page_count").fetch_one(&mut *tx).await.unwrap();
            sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA max_page_count = {pages}"))).execute(&mut *tx).await.unwrap();
            let full = sqlx::query("INSERT INTO filler VALUES (zeroblob(1000000))").execute(&mut *tx).await;
            assert!(full.is_err(), "the write should have hit the page limit");
            sqlx::query("PRAGMA max_page_count = 1073741823").execute(&mut *tx).await.unwrap();
        }

        let cp = Checkpointer::new(pool.clone(), None, None);
        let mut state = AgentState::new(vec![], String::new());
        // Enough saves to draw every pooled connection, the failed one included.
        let rounds = pool.options().get_max_connections() as usize * 2;
        for i in 0..rounds {
            state.messages.push(ChatMessage::assistant(format!("step {i}")));
            cp.sync(&ctx(&sid), &mut state).await;
            assert!(state.messages.iter().all(|m| m.meta().db_id.is_some()), "save {i} failed");
        }

        let saved: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_messages WHERE session_id = ?").bind(&row.id).fetch_one(&pool).await.unwrap();
        assert_eq!(saved, rounds as i64);
    }
}
