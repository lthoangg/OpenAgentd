//! The HTTP clients the cloud code uses, and the plain-HTTP ones tests
//! swap in.

use std::sync::OnceLock;
use std::time::Duration;

use openagentd_cloud::relay;

/// One HTTP client for the API; relay sockets use an HTTP/1.1-only one.
pub(crate) fn http() -> reqwest::Client {
    match TEST_CLIENTS.get() {
        Some((api, _)) => api.clone(),
        None => reqwest::Client::builder().connect_timeout(Duration::from_secs(15)).timeout(Duration::from_secs(30)).build().unwrap_or_default(),
    }
}

/// The HTTP/1.1-only client for relay sockets.
pub(crate) fn http1() -> reqwest::Client {
    match TEST_CLIENTS.get() {
        Some((_, relay)) => relay.clone(),
        None => relay::http1_client(),
    }
}

static TEST_CLIENTS: OnceLock<(reqwest::Client, reqwest::Client)> = OnceLock::new();

/// Uses these clients for the API and the relay instead of new ones
/// (tests only: building a client reads the system's root certificates,
/// which takes from 0.1 to several seconds on macOS, and a fake cloud on
/// plain HTTP needs none). The first call wins.
#[doc(hidden)]
pub fn set_clients_for_tests(api: reqwest::Client, relay: reqwest::Client) {
    let _ = TEST_CLIENTS.set((api, relay));
}
