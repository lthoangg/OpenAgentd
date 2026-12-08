//! What the cloud end-to-end tests share: a server under a temporary home
//! that talks to the in-process fake cloud of `native/cloud/tests/fake_cloud`
//! (the same fake the protocol crate's flow tests use), the calls a test
//! makes to it, and the phone and log stand-ins.

// Each test binary uses only part of this module.
#![allow(dead_code)]

#[path = "../../../../../native/cloud/tests/fake_cloud/mod.rs"]
pub mod fake_cloud;

use std::future::Future;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use appv3_api::cloud::engine;
use appv3_api::{create_app, AppState, ConnInfo, Policy};
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{Request, StatusCode};
use fake_cloud::Fake;
use http_body_util::BodyExt;
use openagentd_cloud::api::Cloud;
use openagentd_cloud::approval::{self, Action};
use openagentd_cloud::endpoints::Endpoints;
use openagentd_cloud::flows::{self, GenesisDraft, Member, Pace};
use openagentd_cloud::keys::{DeviceKeys, Roles};
use openagentd_cloud::relay;
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tower::ServiceExt;

pub const FAST: Pace = Pace { every: Duration::from_millis(50), timeout: Duration::from_secs(20) };
pub const ACCOUNT_PAGES: &str = "https://account.openagentd.dev";
/// A caller on this computer.
pub const LOCAL: &str = "127.0.0.1:50000";
/// A caller on the LAN.
pub const LAN: &str = "192.168.1.20:5000";

/// A server on port 8000 with its fake cloud. Keep `temp` alive: it holds
/// every directory the server writes.
pub struct Server {
    pub temp: tempfile::TempDir,
    pub fake: Fake,
    pub base: String,
    pub app: axum::Router,
}

/// A fresh keyless production server, pointed at a new fake cloud, with its
/// account connector installed. A keyless server trusts loopback callers,
/// so relayed requests must never look like one.
pub async fn start() -> Server {
    let temp = tempfile::tempdir().unwrap();
    for (key, name) in [("CONFIG", "config"), ("DATA", "data"), ("CACHE", "cache"), ("STATE", "state"), ("WORKSPACE", "workspace")] {
        std::fs::create_dir_all(temp.path().join(name)).unwrap();
        std::env::set_var(format!("OPENAGENTD_{key}_DIR"), temp.path().join(name));
    }
    std::env::set_var("HOME", temp.path().join("home"));
    std::env::set_var("OPENAGENTD_ENV", "production");
    std::env::set_var("OPENAGENTD_MODEL_REGISTRY_REFRESH", "false");
    for key in ["OPENAGENTD_ACCESS_KEY", "OPENAGENTD_DESKTOP_TOKEN", "DATABASE_URL", "OPENAGENTD_DATABASE_URL", "OPENAGENTD_ALLOW_INSECURE_LAN"] {
        std::env::remove_var(key);
    }
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let fake = Fake::new();
    // The cloud's waits cost time, not coverage: a sign-in poll is answered
    // as soon as the code is approved, joins poll every 50 ms, the clients
    // skip the system's root certificates, and a dropped presence
    // reconnects within a second.
    fake.0.lock().unwrap().pending_hold = Some(Duration::from_secs(5));
    std::env::set_var("OPENAGENTD_CLOUD_POLL_MS", "50");
    appv3_api::cloud::set_clients_for_tests(client(), http1());
    appv3_api::cloud::set_backoff_unit(Duration::from_millis(100));
    let base = fake.serve().await;
    // Debug builds only: point this server at the fake cloud.
    std::env::set_var("OPENAGENTD_CLOUD_API", &base);
    std::env::set_var("OPENAGENTD_CLOUD_ACCOUNT", ACCOUNT_PAGES);
    let pool = appv3_db::create_pool(&appv3_core::settings().database_path).await.unwrap();
    appv3_db::migrations::run_migrations(&pool).await.unwrap();
    let app = create_app(AppState { pool }, Policy::from_env());
    appv3_api::cloud::install(app.clone(), 8000);
    Server { temp, fake, base, app }
}

/// A request to the server's port, with `body` as JSON and `proof` as the
/// desktop app's approval header.
pub fn request(method: &str, uri: &str, body: Option<Value>, proof: Option<String>) -> Request<Body> {
    let mut builder = Request::builder().method(method).uri(uri).header("host", "localhost:8000");
    if let Some(p) = proof {
        builder = builder.header(approval::HEADER, p);
    }
    match body {
        Some(b) => builder.header("content-type", "application/json").body(Body::from(b.to_string())).unwrap(),
        None => builder.body(Body::empty()).unwrap(),
    }
}

/// Marks `req` as arriving on 127.0.0.1:8000 from `remote`.
pub fn from_addr(req: &mut Request<Body>, remote: &str) {
    let addr: SocketAddr = "127.0.0.1:8000".parse().unwrap();
    req.extensions_mut().insert(ConnectInfo(ConnInfo { local: Some(addr), remote: Some(remote.parse().unwrap()) }));
}

/// Sends `req` through the router; its status and JSON body (null when none).
pub async fn send(app: &axum::Router, req: Request<Body>) -> (StatusCode, Value) {
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

pub async fn call_with(app: &axum::Router, method: &str, uri: &str, body: Option<Value>, remote: &str, proof: Option<String>) -> (StatusCode, Value) {
    let mut req = request(method, uri, body, proof);
    from_addr(&mut req, remote);
    send(app, req).await
}

pub async fn call(app: &axum::Router, method: &str, uri: &str, body: Option<Value>, remote: &str) -> (StatusCode, Value) {
    call_with(app, method, uri, body, remote, None).await
}

pub async fn local(app: &axum::Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    call(app, method, uri, body, LOCAL).await
}

/// Polls `/api/cloud/status` until `ok` holds; answers that status.
pub async fn wait_for(app: &axum::Router, what: &str, ok: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..400 {
        let (_, v) = local(app, "GET", "/api/cloud/status", None).await;
        if ok(&v) {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timed out waiting for {what}");
}

/// Polls `f` until it answers `Some`.
pub async fn eventually<T, F: Future<Output = Option<T>>>(what: &str, mut f: impl FnMut() -> F) -> T {
    for _ in 0..300 {
        if let Some(v) = f().await {
            return v;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("timed out waiting for {what}");
}

/// An HTTP client for the fake cloud. It skips the system's root
/// certificates, which take up to seconds to read on macOS: the fake
/// serves plain HTTP.
pub fn client() -> reqwest::Client {
    reqwest::Client::builder().tls_built_in_native_certs(false).build().unwrap()
}

/// [`client`] for relay sockets, HTTP/1.1 only like `relay::http1_client`.
pub fn http1() -> reqwest::Client {
    reqwest::Client::builder().tls_built_in_native_certs(false).http1_only().build().unwrap()
}

/// A device's client of the fake cloud with new keys and `roles`.
pub fn cloud(base: &str, roles: Roles) -> Cloud {
    let mut c = Cloud::new(client(), Endpoints::custom(base, ACCOUNT_PAGES), DeviceKeys::generate(), None);
    c.roles = roles;
    c
}

/// A phone that created an account: its only signer.
pub async fn phone_with_account(fake: &Fake, base: &str) -> (Member, String) {
    let account = fake.new_account();
    let c = cloud(base, Roles::CLIENT);
    let code = c.device_code().await.unwrap();
    fake.approve(&code.user_code, &account);
    let session = flows::wait_for_session(&c, &code).await.unwrap();
    let mut m = Member::new(c, None);
    flows::genesis(&mut m, &session, GenesisDraft::new()).await.unwrap();
    (m, account)
}

/// The app's proof for a confirm body (`{enrollment_id, signer, server, client}`).
pub fn approve_proof(key: &[u8; approval::KEY_LEN], body: &Value) -> String {
    let flag = |k: &str| body[k].as_bool().unwrap();
    approval::proof(key, Action::Approve { signer: flag("signer"), server: flag("server"), client: flag("client") }, body["enrollment_id"].as_str().unwrap())
}

/// Tells the host's presence socket the roster is current: a reason for
/// it to check in with the cloud (the test shortens the wait between two).
pub fn nudge(fake: &Fake, account: &str) {
    fake.notify_roster(fake.account(account).version, vec![]);
}

/// Adds a device to the phone's account by invitation (the way `agentd
/// cloud join` does); answers its identity.
pub async fn add_by_invite(phone: &mut Member, base: &str) -> openagentd_cloud::store::Identity {
    let invite = flows::start_invite(phone).await.unwrap();
    let link = invite.link().to_string();
    let joiner = tokio::spawn({
        let base = base.to_string();
        async move { engine::join_invite(Endpoints::custom(&base, ACCOUNT_PAGES), client(), &link, Roles::BOTH, |_| {}).await }
    });
    let candidate = eventually("the claim", || async {
        match flows::check_candidates(phone, &invite).await.unwrap() {
            flows::Candidates::One(c) => Some(c),
            _ => None,
        }
    })
    .await;
    flows::add_invited(phone, invite, &candidate.enrollment_id, flows::Grant { signer: false, roles: Roles::BOTH }).await.unwrap();
    match joiner.await.unwrap().unwrap() {
        engine::Outcome::Joined(id) => id,
        _ => panic!("expected a join"),
    }
}

/// One HTTP exchange through the relay, as the phone's bridge sends it.
pub async fn relayed(tunnel: &relay::Tunnel, raw: &str) -> String {
    let mut s = tunnel.session.open().unwrap();
    s.write_all(raw.as_bytes()).await.unwrap();
    let mut out = Vec::new();
    tokio::time::timeout(Duration::from_secs(10), s.read_to_end(&mut out)).await.expect("an answer").unwrap();
    String::from_utf8_lossy(&out).into_owned()
}

/// Every log line this test process writes.
#[derive(Clone, Default)]
pub struct Logs(pub Arc<Mutex<Vec<u8>>>);

impl Logs {
    /// Installs the process's subscriber at TRACE, writing here.
    pub fn capture() -> Self {
        let logs = Logs::default();
        let writer = logs.clone();
        tracing_subscriber::fmt().with_max_level(tracing::Level::TRACE).with_writer(move || writer.clone()).init();
        logs
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.0.lock().unwrap()).to_string()
    }
}

impl std::io::Write for Logs {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}
