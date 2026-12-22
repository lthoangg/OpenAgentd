//! The wrong-key wait: a server protected by an access key answers a key
//! that is not it only after a second, so the key cannot be guessed by
//! request rate. A correct key and a missing key are not delayed, and a
//! relayed device's request never reaches here (it is authenticated by
//! its session). The wait holds no lock and is capped: above
//! [`MAX_WAITING_REFUSALS`] waiting refusals the refusal is immediate, so
//! a flood of wrong keys never holds requests open.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

/// How long a wrong key waits before its refusal.
pub const WRONG_KEY_DELAY: Duration = Duration::from_secs(1);

/// Above this many waiting refusals the refusal is immediate. The cap is
/// small on purpose: a real user types one wrong key at a time.
pub const MAX_WAITING_REFUSALS: usize = 32;

static WAITERS: AtomicUsize = AtomicUsize::new(0);

/// How many wrong-key refusals are waiting right now (for tests).
pub fn waiting_refusals() -> usize {
    WAITERS.load(Ordering::Relaxed)
}

/// Holds one waiting slot; releasing it when the wait ends — or the
/// request is dropped — keeps a flood of abandoned wrong keys from
/// pinning the counter.
struct Slot;

impl Drop for Slot {
    fn drop(&mut self) {
        WAITERS.fetch_sub(1, Ordering::Relaxed);
    }
}

/// Waits out [`WRONG_KEY_DELAY`] unless the cap is full, and then returns
/// at once. Called only when a key was presented and refused.
pub async fn wait() {
    let n = WAITERS.fetch_add(1, Ordering::Relaxed);
    if n >= MAX_WAITING_REFUSALS {
        WAITERS.fetch_sub(1, Ordering::Relaxed);
        return;
    }
    let _slot = Slot;
    tokio::time::sleep(WRONG_KEY_DELAY).await;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The wait counter is process-wide and the tests run as threads of one
    /// process: each test that drives it takes this lock, so their counts
    /// do not overlap.
    static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    /// A wrong key waits the full second: the clock is paused, so the wait
    /// only ends when time moves, and the slot is released after.
    #[tokio::test(start_paused = true)]
    async fn a_wrong_key_waits_one_second() {
        let _serial = SERIAL.lock().await;
        let waiter = tokio::spawn(wait());
        tokio::task::yield_now().await;
        assert_eq!(waiting_refusals(), 1);
        tokio::time::advance(WRONG_KEY_DELAY - Duration::from_millis(1)).await;
        assert!(!waiter.is_finished(), "the refusal waits the full second");
        tokio::time::advance(Duration::from_millis(1)).await;
        // The woken task runs when this one yields.
        tokio::task::yield_now().await;
        assert!(waiter.is_finished());
        assert_eq!(waiting_refusals(), 0, "the slot is released");
    }

    /// Above the cap the refusal is immediate: a flood of wrong keys never
    /// holds requests open, and the waiting ones still end on time.
    #[tokio::test(start_paused = true)]
    async fn above_the_cap_the_refusal_is_immediate() {
        let _serial = SERIAL.lock().await;
        let held: Vec<_> = (0..MAX_WAITING_REFUSALS).map(|_| tokio::spawn(wait())).collect();
        for _ in 0..4 {
            tokio::task::yield_now().await;
        }
        assert_eq!(waiting_refusals(), MAX_WAITING_REFUSALS);
        let extra = tokio::spawn(wait());
        tokio::task::yield_now().await;
        assert!(extra.is_finished(), "above the cap the refusal is immediate");
        assert!(!held[0].is_finished(), "the waiting ones still wait");
        tokio::time::advance(WRONG_KEY_DELAY).await;
        tokio::task::yield_now().await;
        for waiter in held {
            assert!(waiter.is_finished());
        }
        assert_eq!(waiting_refusals(), 0);
    }

    /// An abandoned wait releases its slot: a dropped request cannot pin
    /// the counter.
    #[tokio::test(start_paused = true)]
    async fn an_abandoned_wait_releases_its_slot() {
        let _serial = SERIAL.lock().await;
        let waiter = tokio::spawn(wait());
        tokio::task::yield_now().await;
        assert_eq!(waiting_refusals(), 1);
        waiter.abort();
        for _ in 0..4 {
            tokio::task::yield_now().await;
        }
        assert_eq!(waiting_refusals(), 0, "the cancelled wait gave its slot back");
    }

    /// The middleware answers a wrong key only after the wait, and a
    /// correct key at once. The clock is paused: the wait cannot finish
    /// until time moves.
    #[tokio::test(start_paused = true)]
    async fn the_middleware_delays_only_a_wrong_key() {
        let _serial = SERIAL.lock().await;
        use crate::middleware::{desktop_token, Policy, DEFAULT_MAX_BYTES};
        use axum::body::Body;
        use axum::http::{Request, StatusCode};
        use axum::Router;
        use tower::ServiceExt;
        let policy = Policy {
            token: std::sync::Arc::new("correct-key-123456".to_string()),
            allow_insecure_lan: false,
            max_bytes: DEFAULT_MAX_BYTES,
            network_key: std::sync::Arc::default(),
            cors_origins: std::sync::Arc::default(),
        };
        let app = Router::new().route("/api/x", axum::routing::get(|| async { "ok" })).layer(axum::middleware::from_fn_with_state(policy, desktop_token));
        let send = |key: &str| {
            let app = app.clone();
            // The header is owned before the spawn: the task outlives the call.
            let auth = format!("Bearer {key}");
            tokio::spawn(async move { app.oneshot(Request::get("/api/x").header("authorization", auth).body(Body::empty()).unwrap()).await.unwrap() })
        };
        let wrong = send("wrong-key-123456");
        for _ in 0..4 {
            tokio::task::yield_now().await;
        }
        assert!(!wrong.is_finished(), "a wrong key is not answered at once");
        assert_eq!(waiting_refusals(), 1);
        tokio::time::advance(WRONG_KEY_DELAY).await;
        let resp = wrong.await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
        let right = send("correct-key-123456");
        for _ in 0..4 {
            tokio::task::yield_now().await;
        }
        assert!(right.is_finished(), "a correct key is not delayed");
        assert_eq!(right.await.unwrap().status(), StatusCode::OK);
    }
}
