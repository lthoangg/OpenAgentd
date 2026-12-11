//! Prompt text frozen for a session's lifetime.
//!
//! The tools block and the system prompt open the cached prompt prefix: one
//! changed byte there re-sends the whole context at full price. Text read
//! from disk (`AGENTS.md`, the skills list) is therefore read on a session's
//! first call and reused for the rest of it; edits apply to the next session.
//!
//! Keyed by session id rather than stored on `AgentSession` because the
//! readers (per-turn hooks, tool definitions, `/btw` frame rebuilds) only
//! see the id.
//!
//! The values are also stored with the session (`chat_sessions.frozen_prompt`):
//! a turn [`load`]s them before it builds its request and [`persist`]s new
//! ones before its first model call, so a restart or an eviction from this
//! store does not change a running session's prefix. A fork starts with its
//! sender's.

use appv3_db::{self as db, DbPool};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Mutex, OnceLock};

/// Sessions live in memory far fewer at a time than this; the oldest entry
/// goes first when it is exceeded.
const MAX_ENTRIES: usize = 2048;

#[derive(Default)]
struct Store {
    values: HashMap<String, String>,
    order: VecDeque<String>,
}

fn store() -> &'static Mutex<Store> {
    static S: OnceLock<Mutex<Store>> = OnceLock::new();
    S.get_or_init(Default::default)
}

impl Store {
    /// Keep `value` under `k` unless a value is there; the first stored wins.
    fn insert(&mut self, k: String, value: String) -> String {
        if let Some(v) = self.values.get(&k) {
            return v.clone();
        }
        if self.order.len() >= MAX_ENTRIES {
            if let Some(old) = self.order.pop_front() {
                self.values.remove(&old);
            }
        }
        self.order.push_back(k.clone());
        self.values.insert(k, value.clone());
        value
    }
}

/// `key`'s value for `session_id`, computed by `compute` on first use and
/// reused afterwards. Without a session there is nothing to freeze, so
/// `compute` runs every time.
pub fn get_or_freeze(session_id: Option<&str>, key: &str, compute: impl FnOnce() -> String) -> String {
    let Some(sid) = session_id.filter(|s| !s.is_empty()) else { return compute() };
    let k = format!("{sid}\u{0}{key}");
    if let Some(v) = store().lock().unwrap().values.get(&k) {
        return v.clone();
    }
    // Computed unlocked: it reads files. Two racing first calls both
    // compute; the first stored value wins so they agree afterwards.
    let value = compute();
    store().lock().unwrap().insert(k, value)
}

/// The values stored with session `sid`, by key.
async fn stored(pool: &DbPool, sid: &str) -> anyhow::Result<BTreeMap<String, String>> {
    Ok(db::session_frozen_prompt(pool, sid).await?.and_then(|j| serde_json::from_str(&j).ok()).unwrap_or_default())
}

/// Bring the values stored with session `sid` into this store, where it
/// holds none for their keys yet.
pub async fn load(pool: &DbPool, sid: &str) -> anyhow::Result<()> {
    let values = stored(pool, sid).await?;
    let mut s = store().lock().unwrap();
    for (key, value) in values {
        s.insert(format!("{sid}\u{0}{key}"), value);
    }
    Ok(())
}

/// Store session `sid`'s values with it. A key already stored keeps its
/// value: that text went out first.
pub async fn persist(pool: &DbPool, sid: &str) -> anyhow::Result<()> {
    let prefix = format!("{sid}\u{0}");
    let held: Vec<(String, String)> = store().lock().unwrap().values.iter().filter_map(|(k, v)| k.strip_prefix(&prefix).map(|k| (k.to_string(), v.clone()))).collect();
    if held.is_empty() {
        return Ok(());
    }
    let mut values = stored(pool, sid).await?;
    let before = values.len();
    for (key, value) in held {
        values.entry(key).or_insert(value);
    }
    if values.len() != before {
        db::set_session_frozen_prompt(pool, sid, &serde_json::to_string(&values)?).await?;
    }
    Ok(())
}

/// Start session `to` with session `from`'s stored values (a fork).
pub async fn copy(pool: &DbPool, from: &str, to: &str) -> anyhow::Result<()> {
    if let Some(json) = db::session_frozen_prompt(pool, from).await? {
        db::set_session_frozen_prompt(pool, to, &json).await?;
    }
    Ok(())
}

/// Drop what this store holds for session `sid`, as a restart or an
/// eviction does. For tests.
#[doc(hidden)]
pub fn forget(sid: &str) {
    let prefix = format!("{sid}\u{0}");
    let mut s = store().lock().unwrap();
    s.values.retain(|k, _| !k.starts_with(&prefix));
    s.order.retain(|k| !k.starts_with(&prefix));
}

/// [`persist`]s a turn's session values before its first model call, when
/// the tools block and the system prompt have been built.
pub struct PersistHook {
    pub pool: DbPool,
    pub done: std::sync::atomic::AtomicBool,
}

#[async_trait::async_trait]
impl crate::hooks::Hook for PersistHook {
    async fn before_model_call(&self, ctx: &crate::hooks::RunContext, _state: &mut crate::hooks::AgentState, _system_prompt: &str) -> bool {
        let Some(sid) = ctx.session_id.as_deref().filter(|s| !s.is_empty()) else { return false };
        if !self.done.swap(true, std::sync::atomic::Ordering::Relaxed) {
            if let Err(e) = persist(&self.pool, sid).await {
                tracing::warn!("session_frozen_persist_failed session_id={} error={}", sid, e);
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_keeps_its_first_value() {
        let sid = format!("frozen-{}", uuid::Uuid::new_v4());
        assert_eq!(get_or_freeze(Some(&sid), "k", || "one".into()), "one");
        assert_eq!(get_or_freeze(Some(&sid), "k", || "two".into()), "one");
        assert_eq!(get_or_freeze(Some(&format!("{sid}-other")), "k", || "two".into()), "two");
        assert_eq!(get_or_freeze(Some(&sid), "other key", || "three".into()), "three");
    }

    #[test]
    fn without_a_session_nothing_is_frozen() {
        assert_eq!(get_or_freeze(None, "k", || "one".into()), "one");
        assert_eq!(get_or_freeze(None, "k", || "two".into()), "two");
    }

    async fn session(pool: &DbPool) -> String {
        let id = uuid::Uuid::now_v7();
        db::create_session(pool, db::NewSession { id: Some(id), ..Default::default() }).await.unwrap();
        id.to_string()
    }

    /// What a session froze outlives this store (a restart, an eviction);
    /// a fork starts with its sender's values.
    #[tokio::test]
    async fn stored_values_come_back_after_a_restart_and_go_to_a_fork() {
        let dir = tempfile::tempdir().unwrap();
        let pool = db::create_pool(dir.path().join("t.db")).await.unwrap();
        let sid = session(&pool).await;
        assert_eq!(get_or_freeze(Some(&sid), "servers", || "github".into()), "github");
        persist(&pool, &sid).await.unwrap();

        forget(&sid);
        load(&pool, &sid).await.unwrap();
        assert_eq!(get_or_freeze(Some(&sid), "servers", || "github, linear".into()), "github", "the restart sends what the session sent");
        assert_eq!(get_or_freeze(Some(&sid), "new key", || "late".into()), "late");
        persist(&pool, &sid).await.unwrap();
        let stored = stored(&pool, &sid).await.unwrap();
        assert_eq!(stored.into_iter().collect::<Vec<_>>(), [("new key".to_string(), "late".to_string()), ("servers".into(), "github".into())]);

        let fork = session(&pool).await;
        copy(&pool, &sid, &fork).await.unwrap();
        load(&pool, &fork).await.unwrap();
        assert_eq!(get_or_freeze(Some(&fork), "servers", || "other".into()), "github");
    }
}
