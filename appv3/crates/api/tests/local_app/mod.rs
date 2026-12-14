//! What the api integration tests share: a home under a temp folder, a
//! migrated database, and requests to the router from a loopback client.

use appv3_api::ConnInfo;
use axum::body::Body;
use axum::extract::ConnectInfo;
use axum::http::{HeaderMap, Request, StatusCode};
use axum::Router;
use http_body_util::BodyExt;
use serde_json::Value;
use std::path::Path;
use std::time::Duration;
use tower::ServiceExt;

/// Points the OpenAgentd folders and `HOME` under `root`, in production mode
/// with the model registry refresh off, and unsets the desktop token, the
/// access key, the database URLs and each of `unset`.
pub fn isolated_home(root: &Path, unset: &[&str]) {
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(k, root.join(d));
    }
    std::env::set_var("HOME", root.join("home"));
    quick_tls_roots();
    std::env::set_var("OPENAGENTD_ENV", "production");
    std::env::set_var("OPENAGENTD_MODEL_REGISTRY_REFRESH", "false");
    for k in ["OPENAGENTD_DESKTOP_TOKEN", "OPENAGENTD_ACCESS_KEY", "DATABASE_URL", "OPENAGENTD_DATABASE_URL"].iter().chain(unset) {
        std::env::remove_var(k);
    }
}

/// On macOS, TLS roots from the system's PEM bundle instead of the keychain,
/// which costs the first HTTP client of a process from 0.1 s to a few
/// seconds on a loaded machine; these tests reach only local plain-HTTP
/// servers. The roots stay real (`rustls-native-certs` honours
/// `SSL_CERT_FILE`), so HTTPS would still work.
pub fn quick_tls_roots() {
    const BUNDLE: &str = "/etc/ssl/cert.pem";
    if cfg!(target_os = "macos") && Path::new(BUNDLE).is_file() {
        std::env::set_var("SSL_CERT_FILE", BUNDLE);
    }
}

/// Installs settings from the environment and opens their database, migrated.
pub async fn migrated_pool() -> appv3_db::DbPool {
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let s = appv3_core::settings();
    std::fs::create_dir_all(s.database_path.parent().unwrap()).unwrap();
    let pool = appv3_db::create_pool(&s.database_path).await.unwrap();
    appv3_db::migrations::run_migrations(&pool).await.unwrap();
    pool
}

/// Sends `method uri` from a loopback client, with `body` as JSON when there
/// is one and `headers` added; the status, headers and body text.
pub async fn send(app: &Router, method: &str, uri: &str, body: Option<Value>, headers: &[(&str, &str)]) -> (StatusCode, HeaderMap, String) {
    let mut req = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        req = req.header(*name, *value);
    }
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let mut req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    req.extensions_mut().insert(ConnectInfo(ConnInfo { local: Some("127.0.0.1:8000".parse().unwrap()), remote: Some("127.0.0.1:50000".parse().unwrap()) }));
    let resp = app.clone().oneshot(req).await.unwrap();
    let (parts, body) = resp.into_parts();
    let bytes = tokio::time::timeout(Duration::from_secs(20), body.collect()).await.expect("response body ended").unwrap().to_bytes();
    (parts.status, parts.headers, String::from_utf8_lossy(&bytes).into_owned())
}

/// [`send`] with no extra headers; the body read as JSON (`Null` when it is not).
pub async fn call(app: &Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let (status, _, text) = send(app, method, uri, body, &[]).await;
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

/// A `POST` of `fields` as an urlencoded form, the way the chat route takes
/// them; the body read as JSON (`Null` when it is not).
pub async fn post_form(app: &Router, uri: &str, fields: &[(&str, &str)]) -> (StatusCode, Value) {
    let body = form_urlencoded::Serializer::new(String::new()).extend_pairs(fields).finish();
    let mut req = Request::post(uri).header("content-type", "application/x-www-form-urlencoded").body(Body::from(body)).unwrap();
    req.extensions_mut().insert(ConnectInfo(ConnInfo { local: Some("127.0.0.1:8000".parse().unwrap()), remote: Some("127.0.0.1:50000".parse().unwrap()) }));
    let resp = app.clone().oneshot(req).await.unwrap();
    let (parts, body) = resp.into_parts();
    let bytes = tokio::time::timeout(Duration::from_secs(20), body.collect()).await.expect("response body ended").unwrap().to_bytes();
    (parts.status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}
