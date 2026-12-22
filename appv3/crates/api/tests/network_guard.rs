//! The network screens in LAN mode without an access key: the same `Host`
//! and `Origin` checks local mode has, widened to the machine's LAN
//! addresses, `.local` names and listed origins — so a page on another
//! origin cannot reach the API through DNS rebinding or a cross-site
//! request. A foreign `Host` and a foreign `Origin` get 403, including on
//! a WebSocket upgrade; the server's own pages on a LAN IP and on a
//! `.local` name work.

use appv3_api::middleware::{cors, network_bind_guard, Cors, Policy, DEFAULT_MAX_BYTES};
use axum::body::Body;
use axum::http::{header, HeaderValue, Request, StatusCode};
use std::sync::Arc;
use tower::ServiceExt;

fn lan_policy(origins: Vec<String>) -> Policy {
    Policy { token: Arc::new(String::new()), allow_insecure_lan: true, max_bytes: DEFAULT_MAX_BYTES, network_key: Arc::default(), cors_origins: Arc::new(origins) }
}

/// LAN mode without a key keeps the `Host` screen local mode has: a
/// foreign `Host` is refused, names that only look like a LAN address or
/// a `.local` name are refused, and a WebSocket upgrade is refused the
/// same way.
#[tokio::test]
async fn insecure_lan_refuses_a_foreign_host() {
    let app = |origins: Vec<String>| {
        axum::Router::new().route("/api/x", axum::routing::get(|| async { "ok" })).layer(axum::middleware::from_fn_with_state(lan_policy(origins), network_bind_guard))
    };
    let get = |host: &str| Request::get("/api/x").header("host", host).body(Body::empty()).unwrap();
    let lan = app(vec![]);
    for host in ["192.168.1.10:8000", "mybox.local", "localhost:8000", "127.0.0.1:8000", "[::1]:8000"] {
        let resp = lan.clone().oneshot(get(host)).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "{host}");
    }
    for host in ["attacker.example", "evil.local.example.com", "192.168.1.10.nip.io", "mybox.local.", "localhost.", "localhost@evil.example", "localhost:abc", "0.0.0.0"] {
        let resp = lan.clone().oneshot(get(host)).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN, "{host}");
    }
    // The host of a listed origin is acceptable: its page is allowed.
    let listed = app(vec!["http://ui.example:5173".to_string()]);
    let resp = listed.oneshot(get("ui.example:5173")).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    // An explicit `*` lists no host: it stays the `Origin` opt-out.
    let star = app(vec!["*".to_string()]);
    let resp = star.oneshot(get("attacker.example")).await.unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    // A WebSocket upgrade is refused the same way.
    let mut ws = get("attacker.example");
    ws.headers_mut().insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    let resp = lan.oneshot(ws).await.unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
}

/// LAN mode without a key keeps the `Origin` screen local mode has: a
/// foreign `Origin` and an origin-less cross-site request are refused,
/// the server's own pages and listed origins are not.
#[tokio::test]
async fn insecure_lan_refuses_a_foreign_origin() {
    let router = axum::Router::new().route("/api/x", axum::routing::get(|| async { "ok" })).layer(axum::middleware::from_fn_with_state(Cors::new(None, &lan_policy(vec![])), cors));
    let send = |origin: Option<&str>, fetch_site: Option<&str>| {
        let mut b = Request::builder().method("GET").uri("/api/x").header("host", "192.168.1.10:8000");
        if let Some(o) = origin {
            b = b.header("origin", o);
        }
        if let Some(s) = fetch_site {
            b = b.header("sec-fetch-site", s);
        }
        router.clone().oneshot(b.body(Body::empty()).unwrap())
    };
    let refused = send(Some("http://evil.example"), None).await.unwrap();
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    let own = send(Some("http://192.168.1.10:8000"), None).await.unwrap();
    assert_eq!(own.status(), StatusCode::OK);
    // No `Origin`, but a browser says the request comes from another site.
    let cross = send(None, Some("cross-site")).await.unwrap();
    assert_eq!(cross.status(), StatusCode::FORBIDDEN);
    let same = send(None, Some("same-site")).await.unwrap();
    assert_eq!(same.status(), StatusCode::FORBIDDEN);
    // A non-browser client sends neither: it passes, as in local mode.
    let plain = send(None, None).await.unwrap();
    assert_eq!(plain.status(), StatusCode::OK);
    // A WebSocket upgrade with a foreign origin is refused.
    let resp = router
        .oneshot(
            Request::builder()
                .method("GET")
                .uri("/api/x")
                .header("host", "192.168.1.10:8000")
                .header("origin", "http://evil.example")
                .header("upgrade", "websocket")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::FORBIDDEN);
}
