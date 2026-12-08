//! How the providers, and the MCP client, build their HTTP clients.

use std::sync::atomic::{AtomicBool, Ordering};

/// `reqwest::Client::builder()`, trusting the system's root certificates
/// as every client does, except in this crate's unit tests and after
/// [`skip_system_roots_for_tests`].
pub fn client_builder() -> reqwest::ClientBuilder {
    reqwest::Client::builder().tls_built_in_native_certs(!cfg!(test) && !SKIP_SYSTEM_ROOTS.load(Ordering::Relaxed))
}

static SKIP_SYSTEM_ROOTS: AtomicBool = AtomicBool::new(false);

/// Clients built after this skip the system's root certificates (tests
/// only: reading them takes 1 to 4 s per process on macOS, and every test
/// talks plain HTTP to a local fake; HTTPS then fails for want of a root).
#[doc(hidden)]
pub fn skip_system_roots_for_tests() {
    SKIP_SYSTEM_ROOTS.store(true, Ordering::Relaxed);
}
