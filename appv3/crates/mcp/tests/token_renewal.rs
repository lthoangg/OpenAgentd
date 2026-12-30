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
    /// The access tokens `/mcp` accepts.
    accepted: Arc<Mutex<Vec<String>>>,
    /// `refresh_token → (the access token its renewal hands out, the next
    /// refresh token)`; each entry is spent by the renewal that reads it.
    grants: Arc<Mutex<HashMap<String, Grant>>>,
    /// The refresh token of every renewal `/token` saw, in order.
    renewals: Arc<Mutex<Vec<String>>>,
    /// What `/token` answers instead of a renewal: `Some((status, body))`.
    token_answer: Arc<Mutex<Option<(u16, String)>>>,
    /// Set while `/token` waits on this barrier before answering, so a test
    /// can change the stored file between the request and the answer.
    gate: Arc<Mutex<Option<Arc<tokio::sync::Barrier>>>>,
    /// While set, `/mcp` answers a request only once as many as the barrier
    /// counts are waiting: a client that sends them one by one gets none.
    together: Arc<Mutex<Option<Arc<tokio::sync::Barrier>>>>,
}

/// What a renewal hands out: the new access token and, when it rotates, the
/// next refresh token.
type Grant = (String, Option<String>);

async fn handle(State(f): State<Fake>, method: Method, uri: Uri, headers: HeaderMap, body: String) -> Response {
    // Built apart so the token value never sits beside its field name.
    fn token_response(access: &str, refresh: Option<&str>) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("access_token".into(), json!(access));
        m.insert("token_type".into(), json!("Bearer"));
        m.insert("expires_in".into(), json!(3600));
        if let Some(r) = refresh {
            m.insert("refresh_token".into(), json!(r));
        }
        Value::Object(m)
    }
    match (method.as_str(), uri.path()) {
        ("POST", "/token") => {
            let form: HashMap<String, String> = url::form_urlencoded::parse(body.as_bytes()).into_owned().collect();
            let rt = form["refresh_token"].clone();
            f.renewals.lock().unwrap().push(rt.clone());
            // Bound first: an `if let` scrutinee temporary would hold the lock across the await.
            let pending = f.gate.lock().unwrap().clone();
            if let Some(gate) = pending {
                gate.wait().await;
            }
            if let Some((status, text)) = f.token_answer.lock().unwrap().clone() {
                return Response::builder().status(status).body(axum::body::Body::from(text)).unwrap().into_response();
            }
            let granted = f.grants.lock().unwrap().remove(&rt);
            match granted {
                Some((at, next)) => Json(token_response(&at, next.as_deref())).into_response(),
                None => (StatusCode::BAD_REQUEST, Json(json!({"error": "invalid_grant"}))).into_response(),
            }
        }
        ("POST", "/mcp") => {
            let pending = f.together.lock().unwrap().clone();
            if let Some(together) = pending {
                together.wait().await;
            }
            let token = headers.get("authorization").and_then(|v| v.to_str().ok()).unwrap_or_default().to_string();
            if !f.accepted.lock().unwrap().iter().any(|a| format!("Bearer {a}") == token) {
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
    let fake = Fake { accepted: Arc::new(Mutex::new(vec!["at-new".into()])), ..Default::default() };
    fake.grants.lock().unwrap().insert("rt-1".into(), ("at-new".into(), None));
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
    *fake.accepted.lock().unwrap() = vec!["at-old".into()];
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

/// Read a cache file back, for what a renewal left stored.
fn read_cache(name: &str) -> Value {
    let path = std::path::Path::new(&std::env::var("OPENAGENTD_CACHE_DIR").unwrap()).join("mcp-oauth").join(format!("{name}.json"));
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// A sign-in whose stored expiry still says valid, but which the server
/// answers 401 to, is renewed once and the request goes again: no new
/// sign-in is asked for.
#[tokio::test]
async fn refresh_on_401_renews_without_a_new_sign_in() {
    let (url, fake) = serve().await;
    write_cache(
        "t-401",
        stored_tokens("at-old"),
        Some(json!({"expires_at": unix_now() + 3600.0, "token_endpoint": format!("{}/token", fake.base.lock().unwrap()), "resource": null})),
    );
    let c = provider("t-401", &url);
    c.initialize().await.expect("the 401 was answered by one renewal");
    assert_eq!(*fake.renewals.lock().unwrap(), vec!["rt-1".to_string()]);
    c.close().await;
}

/// An outage at the token endpoint keeps the sign-in: the error does not ask
/// for a new one, and the stored tokens are untouched.
#[tokio::test]
async fn refresh_on_401_keeps_the_sign_in_when_renewal_is_an_outage() {
    let (url, fake) = serve().await;
    *fake.token_answer.lock().unwrap() = Some((503, "outage".into()));
    write_cache(
        "t-outage",
        stored_tokens("at-old"),
        Some(json!({"expires_at": unix_now() + 3600.0, "token_endpoint": format!("{}/token", fake.base.lock().unwrap()), "resource": null})),
    );
    let c = provider("t-outage", &url);
    let e = c.initialize().await.unwrap_err();
    assert_ne!(e.type_name(), "OAuthRequiredError", "{e}");
    assert!(!e.to_string().contains("Sign in"), "{e}");
    assert!(read_cache("t-outage")["tokens"]["refresh_token"].is_string(), "the sign-in is kept through an outage");
    c.close().await;
}

/// A proxy or firewall answering 403 (or another 4xx that is not an OAuth
/// rejection) at the token endpoint is not a verdict on the sign-in: the
/// tokens are kept and the failure is retryable, without a sign-in.
#[tokio::test]
async fn a_stray_4xx_at_the_token_endpoint_keeps_the_sign_in() {
    let (url, fake) = serve().await;
    *fake.token_answer.lock().unwrap() = Some((403, "blocked by an intermediary".into()));
    write_cache(
        "t-proxy",
        stored_tokens("at-old"),
        Some(json!({"expires_at": unix_now() + 3600.0, "token_endpoint": format!("{}/token", fake.base.lock().unwrap()), "resource": null})),
    );
    let c = provider("t-proxy", &url);
    let e = c.initialize().await.unwrap_err();
    assert_ne!(e.type_name(), "OAuthRequiredError", "{e}");
    assert!(!e.to_string().contains("Sign in"), "{e}");
    assert!(read_cache("t-proxy")["tokens"]["refresh_token"].is_string(), "a stray 4xx keeps the sign-in");
    c.close().await;
}

/// A 4xx whose body is an OAuth rejection with `invalid_grant` is the
/// server turning the sign-in down, whatever its status: it is cleared.
#[tokio::test]
async fn an_oauth_rejection_body_clears_the_sign_in_on_any_4xx() {
    let (url, fake) = serve().await;
    *fake.token_answer.lock().unwrap() = Some((403, r#"{"error":"invalid_grant"}"#.into()));
    write_cache(
        "t-grant-gone",
        stored_tokens("at-old"),
        Some(json!({"expires_at": unix_now() + 3600.0, "token_endpoint": format!("{}/token", fake.base.lock().unwrap()), "resource": null})),
    );
    let c = provider("t-grant-gone", &url);
    let e = c.initialize().await.unwrap_err();
    assert_eq!(e.type_name(), "OAuthRequiredError", "{e}");
    assert!(read_cache("t-grant-gone")["tokens"].is_null(), "the rejected sign-in is cleared");
    c.close().await;
}

/// A renewal the server rejects ends the sign-in: the tokens are cleared and
/// the next attempt asks the user to sign in.
#[tokio::test]
async fn refresh_on_401_asks_for_sign_in_when_renewal_is_rejected() {
    let (url, fake) = serve().await;
    fake.grants.lock().unwrap().clear();
    write_cache(
        "t-rejected",
        stored_tokens("at-old"),
        Some(json!({"expires_at": unix_now() + 3600.0, "token_endpoint": format!("{}/token", fake.base.lock().unwrap()), "resource": null})),
    );
    let c = provider("t-rejected", &url);
    let e = c.initialize().await.unwrap_err();
    assert_eq!(e.type_name(), "OAuthRequiredError", "{e}");
    assert!(read_cache("t-rejected")["tokens"].is_null(), "the rejected sign-in is cleared");
    c.close().await;
}

/// Two windows renewing the same sign-in: refresh tokens rotate, and a
/// renewal re-reads what the other window stored instead of spending the
/// spent refresh token a second time.
#[tokio::test]
async fn two_windows_renewing_spend_each_refresh_token_once() {
    let (url, fake) = serve().await;
    *fake.accepted.lock().unwrap() = vec!["at-1".into()];
    write_cache(
        "t-rotate",
        stored_tokens("at-1"),
        Some(json!({"expires_at": unix_now() + 3600.0, "token_endpoint": format!("{}/token", fake.base.lock().unwrap()), "resource": null})),
    );
    let a = provider("t-rotate", &url);
    let b = provider("t-rotate", &url);
    a.initialize().await.expect("a connects");
    b.initialize().await.expect("b connects on the same sign-in");
    // The server drops the access token and rotates refresh tokens: rt-1
    // hands out at-2 and rt-2, rt-2 hands out at-3, each usable once.
    *fake.accepted.lock().unwrap() = vec!["at-2".into(), "at-3".into()];
    fake.grants.lock().unwrap().insert("rt-1".into(), ("at-2".into(), Some("rt-2".into())));
    fake.grants.lock().unwrap().insert("rt-2".into(), ("at-3".into(), None));
    a.list_tools().await.expect("a renews and the call goes again");
    b.list_tools().await.expect("b renews with what the other window stored");
    assert_eq!(*fake.renewals.lock().unwrap(), vec!["rt-1".to_string(), "rt-2".to_string()]);
    a.close().await;
    b.close().await;
}

/// A rejected renewal clears only what it spent: another writer that stored
/// rotated tokens while the renewal was in flight keeps its sign-in, and
/// the client takes what is stored instead of asking for a new one.
#[tokio::test]
async fn a_rejected_renewal_leaves_what_another_writer_stored() {
    let (url, fake) = serve().await;
    let endpoint = format!("{}/token", fake.base.lock().unwrap());
    let gate = Arc::new(tokio::sync::Barrier::new(2));
    *fake.gate.lock().unwrap() = Some(gate.clone());
    *fake.token_answer.lock().unwrap() = Some((400, r#"{"error":"invalid_grant"}"#.into()));
    write_cache("t-race", stored_tokens("at-old"), Some(json!({"expires_at": unix_now() - 100.0, "token_endpoint": endpoint, "resource": null})));
    // The renewal is in flight, holding the refresh token the file had.
    let url2 = url.clone();
    let in_flight = tokio::spawn(async move { provider("t-race", &url2).initialize().await });
    let seen = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while fake.renewals.lock().unwrap().is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await;
    assert!(seen.is_ok(), "waited 10 s for the renewal to reach the server");
    // Another window renews successfully in the meantime and stores rotated tokens.
    let mut rotated = stored_tokens("at-2");
    rotated.as_object_mut().unwrap().insert("refresh_token".into(), json!("rt-2"));
    write_cache("t-race", rotated, Some(json!({"expires_at": unix_now() + 3600.0, "token_endpoint": endpoint, "resource": null})));
    *fake.accepted.lock().unwrap() = vec!["at-2".into()];
    gate.wait().await;
    let done = tokio::time::timeout(std::time::Duration::from_secs(10), in_flight).await.expect("the renewal did not finish within 10 s");
    done.expect("the client task panicked").expect("the client took what the other writer stored");
    assert_eq!(read_cache("t-race")["tokens"]["refresh_token"].as_str(), Some("rt-2"), "the rotated sign-in is kept");
}

/// Another window signed out while the renewal was in flight: the rejected
/// token is nowhere any more, so the server must ask for a sign-in instead
/// of trying that token again until a restart.
#[tokio::test]
async fn a_rejected_renewal_of_a_removed_sign_in_asks_to_sign_in() {
    let (url, fake) = serve().await;
    let endpoint = format!("{}/token", fake.base.lock().unwrap());
    let gate = Arc::new(tokio::sync::Barrier::new(2));
    *fake.gate.lock().unwrap() = Some(gate.clone());
    *fake.token_answer.lock().unwrap() = Some((400, r#"{"error":"invalid_grant"}"#.into()));
    write_cache("t-gone", stored_tokens("at-old"), Some(json!({"expires_at": unix_now() - 100.0, "token_endpoint": endpoint, "resource": null})));
    let in_flight = tokio::spawn(async move { provider("t-gone", &url).initialize().await });
    let seen = tokio::time::timeout(std::time::Duration::from_secs(10), async {
        while fake.renewals.lock().unwrap().is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await;
    assert!(seen.is_ok(), "waited 10 s for the renewal to reach the server");
    write_cache("t-gone", Value::Null, None);
    gate.wait().await;
    let done = tokio::time::timeout(std::time::Duration::from_secs(10), in_flight).await.expect("the renewal did not finish within 10 s");
    let err = done.expect("the client task panicked").expect_err("no sign-in is left to connect with");
    assert_eq!(err.type_name(), "OAuthRequiredError", "{}", err.formatted());
}

/// A client signed in with `at-1`, whose server from now on answers `/mcp`
/// only when two requests are waiting.
async fn connected_and_answered_in_pairs(name: &str) -> (McpClient, Fake) {
    let (url, fake) = serve().await;
    *fake.accepted.lock().unwrap() = vec!["at-1".into()];
    let endpoint = format!("{}/token", fake.base.lock().unwrap());
    write_cache(name, stored_tokens("at-1"), Some(json!({"expires_at": unix_now() + 3600.0, "token_endpoint": endpoint, "resource": null})));
    let c = provider(name, &url);
    c.initialize().await.expect("connects");
    *fake.together.lock().unwrap() = Some(Arc::new(tokio::sync::Barrier::new(2)));
    (c, fake)
}

/// A slow call holds up no other call to the same server.
#[tokio::test]
async fn two_calls_are_with_the_server_at_the_same_time() {
    let (c, _fake) = connected_and_answered_in_pairs("t-parallel").await;
    let both = tokio::time::timeout(std::time::Duration::from_secs(10), async { tokio::join!(c.list_tools(), c.list_tools()) }).await;
    let (a, b) = both.expect("the second call waited for the first one's answer");
    a.expect("first call");
    b.expect("second call");
}

/// Two calls turned away with the same token renew it once: the second
/// goes again with what the first one got.
#[tokio::test]
async fn two_calls_refused_together_renew_the_sign_in_once() {
    let (c, fake) = connected_and_answered_in_pairs("t-one-renewal").await;
    *fake.accepted.lock().unwrap() = vec!["at-2".into()];
    fake.grants.lock().unwrap().insert("rt-1".into(), ("at-2".into(), Some("rt-2".into())));
    let both = tokio::time::timeout(std::time::Duration::from_secs(10), async { tokio::join!(c.list_tools(), c.list_tools()) }).await;
    let (a, b) = both.expect("the second call waited for the first one's answer");
    a.expect("first call");
    b.expect("second call");
    assert_eq!(*fake.renewals.lock().unwrap(), vec!["rt-1".to_string()]);
}
