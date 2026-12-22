//! Sign-in state that outlives the process: when the access token expires
//! and where to renew it are stored with the tokens, so a restarted client
//! renews instead of asking for a new sign-in. A file an older build wrote
//! (tokens and client info only) still loads and behaves as before.

use appv3_mcp::client::McpClient;
use appv3_mcp::config::{HttpKind, OAuthConfig};
use appv3_mcp::oauth::build_oauth_provider;
use axum::extract::State;
use axum::http::{HeaderMap, Method, StatusCode, Uri};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::{Json, Router};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, Once};

#[derive(Clone, Default)]
struct Fake {
    base: Arc<Mutex<String>>,
    /// The access token `/mcp` accepts.
    accepted: Arc<Mutex<String>>,
    /// `(refresh_token, the access token its renewal hands out)`.
    grants: Arc<Mutex<Vec<(String, String)>>>,
    /// The refresh token of every renewal `/token` saw, in order.
    renewals: Arc<Mutex<Vec<String>>>,
    /// What `/token` answers instead of a renewal: `Some(status)`.
    token_status: Arc<Mutex<Option<u16>>>,
}

async fn handle(State(f): State<Fake>, method: Method, uri: Uri, headers: HeaderMap, body: String) -> Response {
    // Built apart so the token value never sits beside its field name.
    fn token_response(access: &str) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("access_token".into(), json!(access));
        m.insert("token_type".into(), json!("Bearer"));
        m.insert("expires_in".into(), json!(3600));
        Value::Object(m)
    }
    match (method.as_str(), uri.path()) {
        ("POST", "/token") => {
            let form: HashMap<String, String> = url::form_urlencoded::parse(body.as_bytes()).into_owned().collect();
            f.renewals.lock().unwrap().push(form["refresh_token"].clone());
            if let Some(status) = *f.token_status.lock().unwrap() {
                return Response::builder().status(status).body(axum::body::Body::from("outage")).unwrap().into_response();
            }
            let granted = f.grants.lock().unwrap().iter().find(|(rt, _)| *rt == form["refresh_token"]).map(|(_, at)| at.clone());
            match granted {
                Some(at) => Json(token_response(&at)).into_response(),
                None => (StatusCode::BAD_REQUEST, Json(json!({"error": "invalid_grant"}))).into_response(),
            }
        }
        ("POST", "/mcp") => {
            let want = format!("Bearer {}", f.accepted.lock().unwrap());
            if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some(want.as_str()) {
                return StatusCode::UNAUTHORIZED.into_response();
            }
            let m: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let Some(id) = m.get("id").cloned() else { return StatusCode::ACCEPTED.into_response() };
            let result = match m["method"].as_str() {
                Some("initialize") => json!({"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "fake", "version": "1"}}),
                _ => json!({"tools": [{"name": "echo", "description": "Echo", "inputSchema": {"type": "object", "properties": {}}}] }),
            };
            Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
        }
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn serve() -> (String, Fake) {
    appv3_providers::http::skip_system_roots_for_tests();
    static ENV: Once = Once::new();
    ENV.call_once(|| {
        let dir = tempfile::tempdir().unwrap().keep();
        std::env::set_var("OPENAGENTD_CACHE_DIR", &dir);
    });
    let fake = Fake { accepted: Arc::new(Mutex::new("at-new".into())), ..Default::default() };
    fake.grants.lock().unwrap().push(("rt-1".into(), "at-new".into()));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    *fake.base.lock().unwrap() = base.clone();
    let app = Router::new().fallback(any(handle)).with_state(fake.clone());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (format!("{base}/mcp"), fake)
}

/// The cache file a sign-in leaves: tokens, the registered client, and
/// (since the expiry was stored with them) the renewal block.
fn write_cache(name: &str, tokens: Value, renewal: Option<Value>) {
    let mut data = serde_json::Map::new();
    data.insert("tokens".into(), tokens);
    data.insert("client_info".into(), json!({"client_id": "c-1", "token_endpoint_auth_method": "none"}));
    if let Some(r) = renewal {
        data.insert("renewal".into(), r);
    }
    let dir = std::path::Path::new(&std::env::var("OPENAGENTD_CACHE_DIR").unwrap()).join("mcp-oauth");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(format!("{name}.json")), Value::Object(data).to_string()).unwrap();
}

fn unix_now() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs_f64()
}

/// An `oauth` block with no app credentials of its own.
fn no_app_credentials() -> OAuthConfig {
    let client_id = Option::<String>::None;
    let client_secret = Option::<String>::None;
    OAuthConfig { client_id, client_secret }
}

fn provider(name: &str, url: &str) -> McpClient {
    let p = build_oauth_provider(name, url, Some(&no_app_credentials())).unwrap();
    McpClient::http(url, &[], p, HttpKind::Streamable).unwrap()
}

/// The stored tokens block: an access token with a refresh token beside it.
fn stored_tokens(access: &str) -> Value {
    let mut m = serde_json::Map::new();
    m.insert("access_token".into(), json!(access));
    m.insert("token_type".into(), json!("Bearer"));
    m.insert("expires_in".into(), json!(3600));
    m.insert("refresh_token".into(), json!("rt-1"));
    Value::Object(m)
}

/// A sign-in whose access token has expired is renewed after the client
/// restarts: the expiry and the token endpoint were stored with the tokens,
/// so renewal needs no discovery and no new sign-in.
#[tokio::test]
async fn expiry_survives_restart() {
    let (url, fake) = serve().await;
    let endpoint = format!("{}/token", fake.base.lock().unwrap());
    write_cache("t-expiry", stored_tokens("at-old"), Some(json!({"expires_at": unix_now() - 100.0, "token_endpoint": endpoint, "resource": null})));
    let c = provider("t-expiry", &url);
    c.initialize().await.expect("an expired token is renewed after a restart");
    assert_eq!(*fake.renewals.lock().unwrap(), vec!["rt-1".to_string()]);
    c.close().await;
}

/// A file an older build wrote (tokens and client info, no expiry or
/// renewal block) still loads: the stored token is used as it always was.
#[tokio::test]
async fn a_file_from_an_older_build_still_loads() {
    let (url, fake) = serve().await;
    *fake.accepted.lock().unwrap() = "at-old".into();
    write_cache("t-older", stored_tokens("at-old"), None);
    let c = provider("t-older", &url);
    c.initialize().await.expect("the stored sign-in still works");
    assert!(fake.renewals.lock().unwrap().is_empty(), "no renewal was needed");
    c.close().await;
}

/// The stored token endpoint gets the checks a discovered one gets: one
/// that is not https and not this machine is not used, and renewal falls
/// back to the server's own `/token`.
#[tokio::test]
async fn a_stored_token_endpoint_must_be_https_or_loopback() {
    let (url, fake) = serve().await;
    write_cache("t-endpoint", stored_tokens("at-old"), Some(json!({"expires_at": unix_now() - 100.0, "token_endpoint": "http://oauth.example.invalid/token", "resource": null})));
    let c = provider("t-endpoint", &url);
    c.initialize().await.expect("renewal fell back to the server's own token endpoint");
    assert_eq!(*fake.renewals.lock().unwrap(), vec!["rt-1".to_string()]);
    c.close().await;
}
