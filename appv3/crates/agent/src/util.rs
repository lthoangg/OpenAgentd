//! Small helpers shared across the agent crate.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::Notify;

pub use appv3_core::pyjson::truthy;

/// `asyncio.Event` equivalent.
#[derive(Clone, Default)]
pub struct Event {
    inner: Arc<EventInner>,
}

#[derive(Default)]
struct EventInner {
    flag: AtomicBool,
    notify: Notify,
}

impl Event {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn set(&self) {
        self.inner.flag.store(true, Ordering::SeqCst);
        self.inner.notify.notify_waiters();
    }
    pub fn clear(&self) {
        self.inner.flag.store(false, Ordering::SeqCst);
    }
    pub fn is_set(&self) -> bool {
        self.inner.flag.load(Ordering::SeqCst)
    }
    pub async fn wait(&self) {
        loop {
            let n = self.inner.notify.notified();
            if self.is_set() {
                return;
            }
            n.await;
        }
    }
    /// `True` when the event fired before `d` elapsed.
    pub async fn wait_timeout(&self, d: std::time::Duration) -> bool {
        tokio::time::timeout(d, self.wait()).await.is_ok()
    }
}

/// Python `str[:n]` by characters.
pub fn head_chars(s: &str, n: usize) -> &str {
    match s.char_indices().nth(n) {
        Some((i, _)) => &s[..i],
        None => s,
    }
}

/// Python `str[-n:]` by characters.
pub fn tail_chars(s: &str, n: usize) -> &str {
    let count = s.chars().count();
    if count <= n {
        return s;
    }
    let skip = count - n;
    match s.char_indices().nth(skip) {
        Some((i, _)) => &s[i..],
        None => "",
    }
}

/// Remove `key` from a map of per-key async locks, but only while nobody
/// holds or waits on its lock. A caller that cloned the lock out of the map
/// is still queued on it: dropping the entry would let the next caller make
/// a second lock and run beside it. Returns whether the entry was removed.
pub fn forget_unused_lock<K, V>(locks: &mut std::collections::HashMap<K, Arc<V>>, key: &K) -> bool
where
    K: std::hash::Hash + Eq,
{
    match locks.get(key) {
        Some(lock) if Arc::strong_count(lock) == 1 => locks.remove(key).is_some(),
        _ => false,
    }
}

#[cfg(test)]
mod lock_tests {
    use super::*;

    #[test]
    fn a_lock_someone_holds_stays_in_the_map_and_an_unused_one_goes() {
        let mut locks = std::collections::HashMap::new();
        locks.insert("k", Arc::new(tokio::sync::Mutex::new(())));
        let held = locks["k"].clone();
        assert!(!forget_unused_lock(&mut locks, &"k"), "removed a lock a caller still holds");
        assert!(Arc::ptr_eq(&held, &locks["k"]));
        drop(held);
        assert!(forget_unused_lock(&mut locks, &"k"));
        assert!(locks.is_empty());
        assert!(!forget_unused_lock(&mut locks, &"k"));
    }
}
