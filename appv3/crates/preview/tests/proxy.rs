//! End-to-end: a real upstream server behind a preview listener.

use appv3_preview::{parse_url_target, static_backend, Audience, Backend, Manager, AGENT_PATH, INSPECTOR_PATH};
use axum::extract::ws::{Message, WebSocketUpgrade};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::Redirect;
use axum::routing::get;
use axum::Router;
use futures::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

fn manager() -> &'static Manager {
    Box::leak(Box::default())
}

async fn upstream() -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let app = Router::new()
        .route("/", get(|| async { ([(header::CONTENT_TYPE, "text/html"), (header::X_FRAME_OPTIONS, "DENY")], "<html><head><title>t</title></head><body>hi</body></html>") }))
        .route("/data.json", get(|| async { ([(header::CONTENT_TYPE, "application/json")], "{\"ok\":true}") }))
        .route("/redirect", get(move || async move { Redirect::to(&format!("http://localhost:{port}/login")) }))
        .route(
            "/echo",
            get(|headers: HeaderMap| async move {
                let h = |n: header::HeaderName| headers.get(n).and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                format!("{}|{}|{}", h(header::HOST), h(header::ORIGIN), h(header::ACCEPT_ENCODING))
            }),
        )
        .route(
            "/ws",
            get(|ws: WebSocketUpgrade| async move {
                ws.protocols(["vite-hmr"]).on_upgrade(|mut socket| async move {
                    while let Some(Ok(Message::Text(t))) = socket.recv().await {
                        if socket.send(Message::Text(format!("echo:{}", t.as_str()).into())).await.is_err() {
                            break;
                        }
                    }
                })
            }),
        );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    port
}

fn http() -> reqwest::Client {
    // Plain HTTP only: skip reading the system's root certificates, which
    // takes seconds on macOS.
    reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).no_proxy().tls_built_in_native_certs(false).build().unwrap()
}

#[tokio::test]
async fn proxies_pages_with_the_inspector_and_rewrites_headers() {
    let up = upstream().await;
    let m = manager();
    let (t, _) = parse_url_target(&format!("http://localhost:{up}")).unwrap();
    let p = m.ensure("/w", Audience::Agent, Backend::Upstream(t), None).await.unwrap();
    let base = format!("http://127.0.0.1:{}", p.port);

    let page = http().get(format!("{base}/")).send().await.unwrap();
    assert_eq!(page.status(), StatusCode::OK);
    assert!(page.headers().get(header::X_FRAME_OPTIONS).is_none());
    let body = page.text().await.unwrap();
    assert!(body.contains(&format!("<head><script src=\"{INSPECTOR_PATH}\"></script><title>")), "{body}");

    let json = http().get(format!("{base}/data.json")).send().await.unwrap().text().await.unwrap();
    assert_eq!(json, "{\"ok\":true}");

    let echo = http().get(format!("{base}/echo")).header(header::ORIGIN, base.clone()).send().await.unwrap().text().await.unwrap();
    assert_eq!(echo, format!("localhost:{up}|http://localhost:{up}|identity"));

    let redirect = http().get(format!("{base}/redirect")).send().await.unwrap();
    assert_eq!(redirect.headers()[header::LOCATION], format!("{base}/login"));

    let script = http().get(format!("{base}{INSPECTOR_PATH}")).send().await.unwrap();
    assert!(script.headers()[header::CONTENT_TYPE].to_str().unwrap().starts_with("text/javascript"));

    let foreign = http().get(format!("{base}/")).header(header::HOST, "evil.example").send().await.unwrap();
    assert_eq!(foreign.status(), StatusCode::FORBIDDEN);
    m.shutdown();
}

#[tokio::test]
async fn relays_websockets_with_the_subprotocol() {
    let up = upstream().await;
    let m = manager();
    let (t, _) = parse_url_target(&format!("http://127.0.0.1:{up}")).unwrap();
    let p = m.ensure("/w", Audience::Agent, Backend::Upstream(t), None).await.unwrap();
    let mut req = format!("ws://127.0.0.1:{}/ws", p.port).into_client_request().unwrap();
    req.headers_mut().insert(header::SEC_WEBSOCKET_PROTOCOL, "vite-hmr".parse().unwrap());
    let (mut ws, resp) = tokio_tungstenite::connect_async(req).await.unwrap();
    assert_eq!(resp.headers()[header::SEC_WEBSOCKET_PROTOCOL], "vite-hmr");
    ws.send(tokio_tungstenite::tungstenite::Message::text("ping")).await.unwrap();
    let reply = ws.next().await.unwrap().unwrap();
    assert_eq!(reply.into_text().unwrap().as_str(), "echo:ping");
    m.shutdown();
}

/// A dev server on `https://localhost` with a self-signed certificate, as
/// Vite's basic-ssl plugin and `next dev --experimental-https` make them:
/// one WebSocket route that echoes text. The certificate and key under
/// `tests/fixtures/` were made for this test only and protect nothing.
async fn https_upstream() -> u16 {
    use tokio_rustls::rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
    let cert = CertificateDer::from(include_bytes!("fixtures/self-signed-cert.der").to_vec());
    let key = PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(include_bytes!("fixtures/self-signed-key.der").to_vec()));
    #[allow(deprecated)] // the provider src/ws.rs uses; see the note there
    let provider = tokio_rustls::rustls::crypto::ring::default_provider();
    let config = tokio_rustls::rustls::ServerConfig::builder_with_provider(std::sync::Arc::new(provider))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)
        .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(std::sync::Arc::new(config));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let Ok(tls) = acceptor.accept(tcp).await else { return };
                let Ok(mut ws) = tokio_tungstenite::accept_async(tls).await else { return };
                while let Some(Ok(m)) = ws.next().await {
                    if let tokio_tungstenite::tungstenite::Message::Text(t) = m {
                        if ws.send(tokio_tungstenite::tungstenite::Message::text(format!("secure:{}", t.as_str()))).await.is_err() {
                            break;
                        }
                    }
                }
            });
        }
    });
    port
}

/// Hot reload of an `https` dev server: its WebSocket is `wss`, behind a
/// certificate no authority signed.
#[tokio::test]
async fn relays_secure_websockets_of_an_https_dev_server() {
    let up = https_upstream().await;
    let m = manager();
    for host in ["localhost", "127.0.0.1"] {
        let (t, _) = parse_url_target(&format!("https://{host}:{up}")).unwrap();
        let p = m.ensure("/w", Audience::Agent, Backend::Upstream(t), None).await.unwrap();
        let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{}/hmr", p.port)).await.unwrap_or_else(|e| panic!("{host}: the page's WebSocket opens: {e}"));
        ws.send(tokio_tungstenite::tungstenite::Message::text("ping")).await.unwrap();
        let reply = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next()).await.expect("an answer").unwrap().unwrap();
        assert_eq!(reply.into_text().unwrap().as_str(), "secure:ping", "{host}");
    }
    m.shutdown();
}

#[tokio::test]
async fn shows_a_retry_page_while_the_server_is_down_and_takes_console_batches() {
    let closed = std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let m = manager();
    let (t, _) = parse_url_target(&format!("http://localhost:{closed}")).unwrap();
    let p = m.ensure("/w", Audience::Agent, Backend::Upstream(t), None).await.unwrap();
    let base = format!("http://127.0.0.1:{}", p.port);
    let page = http().get(format!("{base}/")).header(header::ACCEPT, "text/html").send().await.unwrap();
    assert_eq!(page.status(), StatusCode::BAD_GATEWAY);
    let body = page.text().await.unwrap();
    assert!(body.contains("Nothing is running") && body.contains("upstream-down") && body.contains(INSPECTOR_PATH));
    assert!(body.contains("Or type a workspace file path, like <code>docs/index.html</code>, in the address bar."), "{body}");
    // Opened in a dark browser too, it follows the browser's scheme.
    assert!(body.contains("color-scheme:light dark") && body.contains("@media (prefers-color-scheme:dark)"), "{body}");

    let posted = http().post(format!("{base}/__openagentd/console")).body(r#"{"entries":[{"level":"error","message":"boom","url":"/"}]}"#).send().await.unwrap();
    assert_eq!(posted.status(), StatusCode::NO_CONTENT);
    let entry = m.get(&p.id).unwrap();
    assert_eq!(entry.console()[0].message, "boom");
    assert_eq!(entry.console_error_count(), 1);
    m.shutdown();
}

#[tokio::test]
async fn serves_workspace_files() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("designs")).unwrap();
    std::fs::write(dir.path().join("designs/landing.html"), "<html><head></head><body>x</body></html>").unwrap();
    std::fs::write(dir.path().join(".env"), "SECRET=1").unwrap();
    let m = manager();
    let p = m.ensure("/w", Audience::Agent, static_backend(dir.path()), None).await.unwrap();
    let base = format!("http://127.0.0.1:{}", p.port);
    let page = http().get(format!("{base}/designs/landing.html")).send().await.unwrap();
    assert_eq!(page.status(), StatusCode::OK);
    assert_eq!(page.headers()[header::CACHE_CONTROL], "no-store");
    assert!(page.text().await.unwrap().contains(INSPECTOR_PATH));
    let env = http().get(format!("{base}/.env")).send().await.unwrap();
    assert_eq!(env.status(), StatusCode::OK, "a dot-file in the workspace is served like any other file");
    let dir_redirect = http().get(format!("{base}/designs")).send().await.unwrap();
    assert_eq!(dir_redirect.status(), StatusCode::FOUND);
    let post = http().post(format!("{base}/designs/landing.html")).send().await.unwrap();
    assert_eq!(post.status(), StatusCode::METHOD_NOT_ALLOWED);
    m.shutdown();
}

#[tokio::test]
async fn relays_agent_commands_through_the_page_long_poll() {
    let dir = tempfile::tempdir().unwrap();
    let m = manager();
    let p = m.ensure("/w", Audience::Agent, static_backend(dir.path()), None).await.unwrap();
    let base = format!("http://127.0.0.1:{}", p.port);
    let entry = m.get(&p.id).unwrap();

    // The page polls; the agent's command arrives on that poll.
    let poll = tokio::spawn({
        let base = base.clone();
        async move { http().get(format!("{base}{AGENT_PATH}")).send().await.unwrap() }
    });
    while !entry.agent.connected() {
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    let run = tokio::spawn({
        let entry = entry.clone();
        async move { entry.agent.run(serde_json::json!({"action": "snapshot"}), std::time::Duration::from_secs(5)).await }
    });
    let cmd: serde_json::Value = poll.await.unwrap().json().await.unwrap();
    assert_eq!(cmd["command"]["action"], "snapshot");
    let id = cmd["id"].as_str().unwrap();

    let posted = http().post(format!("{base}{AGENT_PATH}")).body(format!(r#"{{"id":"{id}","ok":true,"result":{{"text":"page"}}}}"#)).send().await.unwrap();
    assert_eq!(posted.status(), StatusCode::NO_CONTENT);
    assert_eq!(run.await.unwrap().unwrap(), serde_json::json!({"text": "page"}));

    let bad = http().post(format!("{base}{AGENT_PATH}")).body("nope").send().await.unwrap();
    assert_eq!(bad.status(), StatusCode::BAD_REQUEST);
    let big = http().post(format!("{base}{AGENT_PATH}")).body(vec![b' '; 256 * 1024 + 1]).send().await.unwrap();
    assert_eq!(big.status(), StatusCode::PAYLOAD_TOO_LARGE);
    let put = http().put(format!("{base}{AGENT_PATH}")).send().await.unwrap();
    assert_eq!(put.status(), StatusCode::METHOD_NOT_ALLOWED);

    // A pending poll ends promptly when the preview closes.
    let pending = tokio::spawn({
        let base = base.clone();
        async move { http().get(format!("{base}{AGENT_PATH}")).send().await.map(|r| r.status()) }
    });
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    m.shutdown();
    let status = tokio::time::timeout(std::time::Duration::from_secs(5), pending).await.expect("poll ended").unwrap();
    assert!(status.map(|s| s == StatusCode::NO_CONTENT).unwrap_or(true));
}

/// Every file of a workspace is one listener, and a browser opens at most six
/// connections to it: a human's page must not hold one waiting for commands.
#[tokio::test]
async fn a_humans_page_does_not_wait_for_commands() {
    let dir = tempfile::tempdir().unwrap();
    let m = manager();
    let p = m.ensure("/w", Audience::Human, static_backend(dir.path()), None).await.unwrap();
    let poll = http().get(format!("http://127.0.0.1:{}{AGENT_PATH}", p.port)).send();
    let answer = tokio::time::timeout(std::time::Duration::from_secs(2), poll).await.expect("answers at once").unwrap();
    assert_eq!(answer.status(), StatusCode::NOT_FOUND);
    assert!(!m.get(&p.id).unwrap().agent.connected());
    m.shutdown();
}

/// A WebSocket endpoint that hands every socket to `tunnel::pipe`, as the
/// API route does after authenticating it.
async fn tunnel_server(entry: std::sync::Arc<appv3_preview::Entry>) -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let app = Router::new().route(
        "/t",
        get(move |ws: WebSocketUpgrade| {
            let entry = entry.clone();
            async move { ws.on_upgrade(move |socket| appv3_preview::tunnel::pipe(entry, socket)) }
        }),
    );
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    port
}

/// Everything the tunnel sends until it closes, as text.
async fn drain<S>(ws: &mut S) -> (String, Option<u16>)
where
    S: futures::Stream<Item = Result<tokio_tungstenite::tungstenite::Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    use tokio_tungstenite::tungstenite::Message as M;
    let mut out = Vec::new();
    let mut code = None;
    while let Ok(Some(Ok(m))) = tokio::time::timeout(std::time::Duration::from_secs(5), ws.next()).await {
        match m {
            M::Binary(b) => out.extend_from_slice(&b),
            M::Close(f) => {
                code = f.map(|f| u16::from(f.code));
                break;
            }
            _ => {}
        }
    }
    (String::from_utf8_lossy(&out).into_owned(), code)
}

#[tokio::test]
async fn tunnels_raw_http_for_a_relay_port() {
    use tokio_tungstenite::tungstenite::Message as M;
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("index.html"), "<html><head></head><body>tunnelled</body></html>").unwrap();
    let m = manager();
    let p = m.ensure("/w", Audience::Agent, static_backend(dir.path()), None).await.unwrap();
    let entry = m.get(&p.id).unwrap();
    let server = tunnel_server(entry.clone()).await;
    let request = |host: &str| format!("GET /index.html HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\n\r\n");

    // The relay's port is only accepted once registered.
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{server}/t")).await.unwrap();
    ws.send(M::binary(request("127.0.0.1:50999").into_bytes())).await.unwrap();
    let (resp, _) = drain(&mut ws).await;
    assert!(resp.starts_with("HTTP/1.1 403"), "{resp}");

    assert!(entry.add_alias_port(50999));
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{server}/t")).await.unwrap();
    ws.send(M::binary(request("127.0.0.1:50999").into_bytes())).await.unwrap();
    let (resp, _) = drain(&mut ws).await;
    assert!(resp.starts_with("HTTP/1.1 200"), "{resp}");
    assert!(resp.contains(INSPECTOR_PATH) && resp.contains("tunnelled"), "{resp}");

    // A foreign name on the relay's port is still refused (DNS rebinding).
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{server}/t")).await.unwrap();
    ws.send(M::binary(request("evil.example:50999").into_bytes())).await.unwrap();
    let (resp, _) = drain(&mut ws).await;
    assert!(resp.starts_with("HTTP/1.1 403"), "{resp}");

    // Text frames are refused.
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{server}/t")).await.unwrap();
    ws.send(M::text("GET / HTTP/1.1")).await.unwrap();
    assert_eq!(drain(&mut ws).await.1, Some(1003));

    // Closing the preview ends open tunnels.
    let (mut ws, _) = tokio_tungstenite::connect_async(format!("ws://127.0.0.1:{server}/t")).await.unwrap();
    ws.send(M::binary(b"GET /index.html HTTP/1.1\r\n".to_vec())).await.unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    assert!(m.close(&p.id));
    let ended = tokio::time::timeout(std::time::Duration::from_secs(5), drain(&mut ws)).await;
    assert!(ended.is_ok(), "the tunnel closes with the preview");
}

/// Another site (or another port on this machine) must not be able to post
/// console lines or command results the agent reads as the page's own.
#[tokio::test]
async fn inspector_endpoints_refuse_other_origins() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("page.html"), "<html><head></head><body></body></html>").unwrap();
    let m = manager();
    let p = m.ensure("/w", Audience::Agent, static_backend(dir.path()), None).await.unwrap();
    let base = format!("http://127.0.0.1:{}", p.port);
    let batch = r#"{"entries":[{"level":"error","message":"INJECTED","url":"/"}]}"#;
    let post = |path: &'static str, origin: Option<String>, site: Option<&'static str>| {
        let mut r = http().post(format!("{base}{path}")).header(header::CONTENT_TYPE, "text/plain").body(batch);
        if let Some(o) = origin {
            r = r.header(header::ORIGIN, o);
        }
        if let Some(s) = site {
            r = r.header("sec-fetch-site", s);
        }
        r.send()
    };
    for (origin, site) in [
        (Some("https://attacker.example".to_string()), Some("cross-site")),
        (Some("http://127.0.0.1:5999".to_string()), Some("same-site")),
        (Some("https://attacker.example".to_string()), None),
        (None, Some("cross-site")),
    ] {
        let st = post("/__openagentd/console", origin.clone(), site).await.unwrap().status();
        assert_eq!(st, 403, "console {origin:?} {site:?}");
        let st = post("/__openagentd/agent", origin.clone(), site).await.unwrap().status();
        assert_eq!(st, 403, "agent {origin:?} {site:?}");
    }
    let entry = m.get(&p.id).unwrap();
    assert!(entry.console().is_empty(), "nothing foreign was stored");

    // The page's own inspector still reports.
    let st = post("/__openagentd/console", Some(base.clone()), Some("same-origin")).await.unwrap().status();
    assert_eq!(st, 204);
    assert_eq!(entry.console()[0].message, "INJECTED");
    m.shutdown();
}

/// The dev server must not be reachable from another site through the
/// preview port: the proxy rewrites `Origin` to the dev server's own, which
/// would defeat the dev server's own cross-origin checks.
#[tokio::test]
async fn proxied_requests_refuse_other_sites_but_not_the_page_or_its_frame() {
    let up = upstream().await;
    let dir = tempfile::tempdir().unwrap();
    std::fs::write(dir.path().join("page.html"), "<html><head></head><body>hi</body></html>").unwrap();
    let m = manager();
    let (t, _) = parse_url_target(&format!("http://127.0.0.1:{up}")).unwrap();
    let proxied = m.ensure("/w", Audience::Agent, Backend::Upstream(t), None).await.unwrap();
    let files = m.ensure("/w2", Audience::Agent, static_backend(dir.path()), None).await.unwrap();

    for (port, path) in [(proxied.port, "/data.json"), (files.port, "/page.html")] {
        let base = format!("http://127.0.0.1:{port}");
        let get = |origin: Option<&str>, site: Option<&str>, mode: Option<&str>| {
            let mut r = http().get(format!("{base}{path}"));
            for (name, value) in [("origin", origin), ("sec-fetch-site", site), ("sec-fetch-mode", mode)] {
                if let Some(v) = value {
                    r = r.header(name, v);
                }
            }
            r.send()
        };
        // Refused: another site's fetch or module import, another local port's, an opaque origin.
        for (origin, site, mode) in [
            (Some("https://attacker.example"), Some("cross-site"), Some("cors")),
            (Some("http://127.0.0.1:5999"), Some("same-site"), Some("cors")),
            (Some("null"), None, None),
            (None, Some("cross-site"), Some("no-cors")),
            (None, Some("same-site"), Some("no-cors")),
        ] {
            let st = get(origin, site, mode).await.unwrap().status();
            assert_eq!(st, 403, "{path} {origin:?} {site:?} {mode:?}");
        }
        // Allowed: a typed URL, the page's own requests, and the app framing the preview.
        for (origin, site, mode) in [
            (None, None, None),
            (None, Some("none"), Some("navigate")),
            (Some(base.as_str()), Some("same-origin"), Some("cors")),
            (None, Some("same-origin"), Some("no-cors")),
            (None, Some("same-site"), Some("navigate")),
            (None, Some("cross-site"), Some("navigate")),
        ] {
            let st = get(origin, site, mode).await.unwrap().status();
            assert_eq!(st, 200, "{path} {origin:?} {site:?} {mode:?}");
        }
    }

    let mut req = format!("ws://127.0.0.1:{}/ws", proxied.port).into_client_request().unwrap();
    req.headers_mut().insert(header::ORIGIN, "https://attacker.example".parse().unwrap());
    assert!(tokio_tungstenite::connect_async(req).await.is_err(), "another site's WebSocket is refused");
    let mut own = format!("ws://127.0.0.1:{}/ws", proxied.port).into_client_request().unwrap();
    own.headers_mut().insert(header::ORIGIN, format!("http://127.0.0.1:{}", proxied.port).parse().unwrap());
    assert!(tokio_tungstenite::connect_async(own).await.is_ok(), "the page's own WebSocket still connects");
    m.shutdown();
}
