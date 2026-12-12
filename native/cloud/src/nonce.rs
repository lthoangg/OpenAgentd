//! The server nonce a device holds for its next signed request.
//!
//! Every answer to a signed request except a 401 carries the next nonce
//! (`X-Agentd-Next-Nonce`). A nonce is good for one request and for 120
//! seconds from issue, so a held one is used only while it is young: past
//! [`MAX_AGE`] it is dropped and the request fetches a fresh one first. That
//! costs one round trip, where sending the stale one costs a 401, a fetch
//! and a retry.
//!
//! Age is read from the monotonic clock and from the wall clock, and either
//! one saying "old" is enough: the monotonic clock stands still while a
//! phone sleeps, the wall clock can be set back. The margin under 120 s
//! covers a slow uplink and a clock that runs a little off the cloud's.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use crate::api::Secret;

/// A held nonce is not sent past this age.
pub const MAX_AGE: Duration = Duration::from_secs(100);

struct Held {
    nonce: Secret,
    at: Instant,
    at_wall: SystemTime,
}

impl Held {
    fn stale_at(&self, now: Instant, now_wall: SystemTime) -> bool {
        // A wall clock set back has no age: treat that as old.
        now.saturating_duration_since(self.at) >= MAX_AGE || now_wall.duration_since(self.at_wall).map_or(true, |age| age >= MAX_AGE)
    }
}

/// The nonce one client holds. Clones share it, so every [`crate::api::Cloud`]
/// made with `sharing_nonce` draws from one sequence. Memory only.
#[derive(Clone, Default)]
pub struct NonceSlot(Arc<Mutex<Option<Held>>>);

impl NonceSlot {
    /// Holds `nonce`, received now.
    pub fn put(&self, nonce: Secret) {
        *self.0.lock().expect("nonce lock") = Some(Held { nonce, at: Instant::now(), at_wall: SystemTime::now() });
    }

    /// Takes the held nonce, so no other request sends it, unless it is
    /// too old to send: then it is dropped and `None` is answered.
    pub fn take_fresh(&self) -> Option<Secret> {
        let held = self.0.lock().expect("nonce lock").take()?;
        (!held.stale_at(Instant::now(), SystemTime::now())).then_some(held.nonce)
    }

    /// Drops the held nonce (the cloud refused it).
    pub fn clear(&self) {
        self.0.lock().expect("nonce lock").take();
    }

    /// Holds `nonce` as if it was received `age` ago.
    #[cfg(test)]
    pub(crate) fn put_aged(&self, nonce: Secret, age: Duration) {
        let at = Instant::now().checked_sub(age).expect("monotonic clock far enough from its start");
        *self.0.lock().expect("nonce lock") = Some(Held { nonce, at, at_wall: SystemTime::now() - age });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::Cloud;
    use crate::endpoints::Endpoints;
    use crate::keys::DeviceKeys;
    use reqwest::{Method, StatusCode};
    use serde_json::{json, Value};

    fn held(at: Instant, at_wall: SystemTime) -> Held {
        Held { nonce: Secret::new("n1.abc"), at, at_wall }
    }

    #[test]
    fn a_young_nonce_is_used_once_and_an_old_one_is_dropped() {
        let slot = NonceSlot::default();
        slot.put(Secret::new("young"));
        assert_eq!(slot.take_fresh().map(|n| n.expose().to_string()).as_deref(), Some("young"));
        assert!(slot.take_fresh().is_none(), "single use");
        slot.put_aged(Secret::new("old"), MAX_AGE + Duration::from_secs(1));
        assert!(slot.take_fresh().is_none());
        assert!(slot.take_fresh().is_none(), "dropped, not kept");
    }

    #[test]
    fn either_clock_saying_old_is_enough() {
        let (now, wall) = (Instant::now(), SystemTime::now());
        let h = held(now, wall);
        let later = Duration::from_secs(101);
        assert!(!h.stale_at(now + Duration::from_secs(99), wall + Duration::from_secs(99)));
        assert!(h.stale_at(now + later, wall + Duration::from_secs(1)), "monotonic alone");
        assert!(h.stale_at(now + Duration::from_secs(1), wall + later), "wall clock alone: the monotonic one paused in sleep");
        assert!(h.stale_at(now, wall - Duration::from_secs(5)), "a wall clock set back is not trusted");
    }

    #[test]
    fn clones_share_one_nonce() {
        let a = NonceSlot::default();
        let b = a.clone();
        a.put(Secret::new("shared"));
        assert!(b.take_fresh().is_some());
        assert!(a.take_fresh().is_none());
    }

    /// A cloud that checks only the nonce: counts what it was asked.
    #[derive(Default)]
    struct Counts {
        issued: std::collections::HashSet<String>,
        serial: usize,
        nonce_fetches: usize,
        requests: usize,
        refused: usize,
    }

    async fn nonce_cloud() -> (Cloud, Arc<Mutex<Counts>>) {
        use axum::extract::State;
        use axum::http::{HeaderMap, HeaderValue};
        use axum::response::IntoResponse;
        use axum::routing::{get, post};

        type Shared = Arc<Mutex<Counts>>;
        fn issue(c: &mut Counts) -> String {
            c.serial += 1;
            let n = format!("n1.{}", c.serial);
            c.issued.insert(n.clone());
            n
        }
        async fn fetch(State(c): State<Shared>) -> axum::Json<Value> {
            let mut c = c.lock().unwrap();
            c.nonce_fetches += 1;
            axum::Json(json!({ "nonce": issue(&mut c), "expires_in": 120, "expires_at": 0 }))
        }
        async fn read(State(c): State<Shared>, headers: HeaderMap) -> axum::response::Response {
            let mut c = c.lock().unwrap();
            c.requests += 1;
            let sent = headers.get("x-agentd-nonce").and_then(|v| v.to_str().ok()).unwrap_or_default();
            if !c.issued.remove(sent) {
                c.refused += 1;
                return StatusCode::UNAUTHORIZED.into_response();
            }
            let next = HeaderValue::from_str(&issue(&mut c)).unwrap();
            ([("x-agentd-next-nonce", next)], axum::Json(json!({}))).into_response()
        }
        let counts: Shared = Arc::default();
        let app = axum::Router::new().route("/v1/auth/nonce", post(fetch)).route("/v1/x", get(read)).with_state(counts.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let cloud = Cloud::new(reqwest::Client::new(), Endpoints::custom(&base, "https://account.example"), DeviceKeys::generate(), Some("acct".into()));
        (cloud, counts)
    }

    #[tokio::test]
    async fn a_young_held_nonce_makes_the_next_request_one_round_trip() {
        let (cloud, counts) = nonce_cloud().await;
        let _: Value = cloud.signed(Method::GET, "/v1/x", None).await.unwrap();
        let _: Value = cloud.signed(Method::GET, "/v1/x", None).await.unwrap();
        let _: Value = cloud.sharing_nonce().signed(Method::GET, "/v1/x", None).await.unwrap();
        let c = counts.lock().unwrap();
        assert_eq!((c.nonce_fetches, c.requests, c.refused), (1, 3, 0), "one fetch for the first request only");
    }

    #[tokio::test]
    async fn an_aged_held_nonce_is_replaced_before_signing_not_after_a_401() {
        let (cloud, counts) = nonce_cloud().await;
        let _: Value = cloud.signed(Method::GET, "/v1/x", None).await.unwrap();
        // The nonce the last answer brought has been held for too long.
        let held = cloud.nonce.take_fresh().expect("the answer brought a nonce");
        cloud.nonce.put_aged(held, crate::nonce::MAX_AGE + Duration::from_secs(1));
        let _: Value = cloud.signed(Method::GET, "/v1/x", None).await.unwrap();
        let c = counts.lock().unwrap();
        assert_eq!((c.nonce_fetches, c.requests, c.refused), (2, 2, 0), "a fetch, then one signed request: no 401 and no retry");
    }

    #[tokio::test]
    async fn a_refused_nonce_is_still_retried_once_with_a_fresh_one() {
        let (cloud, counts) = nonce_cloud().await;
        cloud.nonce.put(Secret::new("n1.never-issued"));
        let _: Value = cloud.signed(Method::GET, "/v1/x", None).await.unwrap();
        let c = counts.lock().unwrap();
        assert_eq!((c.nonce_fetches, c.requests, c.refused), (1, 2, 1));
    }
}
