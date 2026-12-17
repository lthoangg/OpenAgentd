use super::*;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};

const ID: &str = "0f8fad5b-d9cb-469f-a165-70867728950e";

#[test]
fn an_account_bridge_uses_its_own_key_and_a_server_its_saved_one() {
    assert_eq!(
        relay_upstream(Some("bridge".into()), || panic!(
            "a bridge has no saved key"
        ))
        .unwrap(),
        Some((Via::Account, "bridge".to_string()))
    );
    assert_eq!(
        relay_upstream(None, || Ok(Some("saved".to_string()))).unwrap(),
        Some((Via::Server, "saved".to_string()))
    );
    assert_eq!(relay_upstream(None, || Ok(None)).unwrap(), None);
    assert!(relay_upstream(None, || Err("locked".into())).is_err());
}

fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .http1_only()
        .no_proxy()
        .build()
        .unwrap()
}

/// Each tunnel request's URI and `Authorization` header.
type Requests = Vec<(String, Option<String>)>;

#[derive(Clone, Default)]
struct Seen(Arc<Mutex<Requests>>);

/// A fake tunnel route: checks the Bearer key, records the request,
/// then answers every binary message with `echo:<message>`.
// tungstenite's callback signature returns its large `ErrorResponse`.
#[allow(clippy::result_large_err)]
async fn fake_server(refuse: Option<u16>) -> (u16, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Seen::default();
    let log = seen.clone();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let log = log.clone();
            tokio::spawn(async move {
                let callback =
                    move |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
                        let auth = req
                            .headers()
                            .get("authorization")
                            .and_then(|v| v.to_str().ok())
                            .map(String::from);
                        log.0.lock().unwrap().push((req.uri().to_string(), auth));
                        match refuse {
                            Some(code) => {
                                let mut r = ErrorResponse::new(None);
                                *r.status_mut() = reqwest::StatusCode::from_u16(code).unwrap();
                                Err(r)
                            }
                            None => Ok(resp),
                        }
                    };
                let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(tcp, callback).await else {
                    return;
                };
                while let Some(Ok(m)) = ws.next().await {
                    if let Message::Binary(b) = m {
                        let mut out = b"echo:".to_vec();
                        out.extend_from_slice(&b);
                        if ws.send(Message::binary(out)).await.is_err() {
                            break;
                        }
                    }
                }
            });
        }
    });
    (port, seen)
}

async fn roundtrip(port: u16, msg: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut tcp = TcpStream::connect(("127.0.0.1", port)).await?;
    tcp.write_all(msg).await?;
    let mut buf = vec![0u8; 256];
    let n = tokio::time::timeout(Duration::from_secs(5), tcp.read(&mut buf))
        .await
        .map_err(|_| std::io::ErrorKind::TimedOut)??;
    Ok(buf[..n].to_vec())
}

#[test]
fn builds_tunnel_urls_and_checks_ids() {
    assert_eq!(
        tunnel_url("http://192.168.1.5:4082", ID, 50000).unwrap(),
        format!("http://192.168.1.5:4082/api/preview/{ID}/tunnel?port=50000")
    );
    assert_eq!(
        tunnel_url("https://box.example/oad/", ID, 50000).unwrap(),
        format!("https://box.example/oad/api/preview/{ID}/tunnel?port=50000")
    );
    assert!(tunnel_url("ftp://x", ID, 1).is_err());
    assert!(is_preview_id(ID));
    assert!(!is_preview_id("../../api/agents"));
    assert!(!is_preview_id(&ID.replace('-', "x")));
}

#[test]
fn only_connection_errors_skip_straight_to_the_next_accept() {
    use std::io::{Error, ErrorKind};
    for kind in [
        ErrorKind::ConnectionAborted,
        ErrorKind::ConnectionReset,
        ErrorKind::ConnectionRefused,
    ] {
        assert!(connection_error(&Error::from(kind)), "{kind:?}");
    }
    // Out of descriptors, a reclaimed socket: retried, then fatal.
    assert!(!connection_error(&Error::from_raw_os_error(24)));
    assert!(!connection_error(&Error::from(ErrorKind::InvalidInput)));
}

#[tokio::test]
async fn relays_bytes_with_the_key_and_reuses_the_relay() {
    let (server, seen) = fake_server(None).await;
    let reg = RelayRegistry::default();
    let base = format!("http://127.0.0.1:{server}/prefix");
    let info = reg
        .open("w", &client(), &base, " secret ", ID, 0)
        .await
        .unwrap();
    assert_eq!(info.origin, format!("http://127.0.0.1:{}", info.port));
    assert_eq!(
        roundtrip(info.port, b"GET / HTTP/1.1\r\n\r\n")
            .await
            .unwrap(),
        b"echo:GET / HTTP/1.1\r\n\r\n"
    );
    let seen = seen.0.lock().unwrap().clone();
    // The probe, then the browser connection.
    assert_eq!(seen.len(), 2);
    for (uri, auth) in seen {
        assert_eq!(
            uri,
            format!("/prefix/api/preview/{ID}/tunnel?port={}", info.port)
        );
        assert_eq!(auth.as_deref(), Some("Bearer secret"));
    }
    assert_eq!(
        reg.open("w", &client(), &base, "secret", ID, 0)
            .await
            .unwrap(),
        info,
        "same server and key reuse the relay"
    );
    let other = reg
        .open("w", &client(), &base, "rotated", ID, 0)
        .await
        .unwrap();
    assert_ne!(other.port, info.port, "a new key starts a new relay");
    reg.close_all();
}

#[tokio::test]
async fn prefers_the_given_port_and_falls_back_when_busy() {
    let (server, _) = fake_server(None).await;
    let busy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let busy_port = busy.local_addr().unwrap().port();
    let reg = RelayRegistry::default();
    let base = format!("http://127.0.0.1:{server}");
    let fallback = reg
        .open("w", &client(), &base, "k", ID, busy_port)
        .await
        .unwrap();
    assert_ne!(fallback.port, busy_port);
    drop(busy);
    reg.close("w", ID);
    let preferred = reg
        .open("w", &client(), &base, "k", ID, busy_port)
        .await
        .unwrap();
    assert_eq!(preferred.port, busy_port);
    reg.close_all();
}

/// StrictMode runs the tab's load effect twice, and Retry can overlap a
/// load: both opens must agree on one live relay on the preferred port.
#[tokio::test]
async fn concurrent_opens_share_one_relay() {
    let (server, _) = fake_server(None).await;
    let free = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let preferred = free.local_addr().unwrap().port();
    drop(free);
    let reg = RelayRegistry::default();
    let base = format!("http://127.0.0.1:{server}");
    let c = client();
    let (a, b) = tokio::join!(
        reg.open("w", &c, &base, "k", ID, preferred),
        reg.open("w", &c, &base, "k", ID, preferred),
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(a, b, "both callers frame the same relay");
    assert_eq!(a.port, preferred);
    assert_eq!(roundtrip(a.port, b"z").await.unwrap(), b"echo:z");
    assert!(
        reg.opening.lock().unwrap().is_empty(),
        "gates are forgotten"
    );
    reg.close_all();
}

/// A browser that sends a whole request body before reading, to a
/// server that streams its answer while still reading: the relay must
/// move both directions at once, or each side waits on the other.
#[tokio::test]
async fn moves_both_directions_at_once() {
    const SIZE: usize = 16 * 1024 * 1024;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let server = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            tokio::spawn(async move {
                let Ok(ws) = tokio_tungstenite::accept_async(tcp).await else {
                    return;
                };
                let (mut tx, mut rx) = ws.split();
                let send = async move {
                    let chunk = vec![7u8; READ_CHUNK];
                    for _ in 0..SIZE / READ_CHUNK {
                        if tx.send(Message::binary(chunk.clone())).await.is_err() {
                            return;
                        }
                    }
                };
                let drain = async move { while let Some(Ok(_)) = rx.next().await {} };
                tokio::join!(send, drain);
            });
        }
    });
    let reg = RelayRegistry::default();
    let info = reg
        .open(
            "w",
            &client(),
            &format!("http://127.0.0.1:{server}"),
            "k",
            ID,
            0,
        )
        .await
        .unwrap();
    let mut tcp = TcpStream::connect(("127.0.0.1", info.port)).await.unwrap();
    let exchange = async {
        tcp.write_all(&vec![1u8; SIZE]).await?;
        let mut got = vec![0u8; SIZE];
        tcp.read_exact(&mut got).await?;
        std::io::Result::Ok(())
    };
    tokio::time::timeout(Duration::from_secs(20), exchange)
        .await
        .expect("the relay stalled with both directions full")
        .unwrap();
    reg.close_all();
}

#[tokio::test]
async fn reports_refusals_and_bad_input() {
    for (code, needle) in [(403, "access key"), (404, "too old")] {
        let (server, _) = fake_server(Some(code)).await;
        let err = RelayRegistry::default()
            .open(
                "w",
                &client(),
                &format!("http://127.0.0.1:{server}"),
                "k",
                ID,
                0,
            )
            .await
            .unwrap_err();
        assert!(
            err.contains(&code.to_string()) && err.contains(needle),
            "{err}"
        );
    }
    let reg = RelayRegistry::default();
    assert!(reg
        .open("w", &client(), "http://127.0.0.1:1", "k", "nope", 0)
        .await
        .unwrap_err()
        .contains("preview id"));
    assert!(reg
        .open("w", &client(), "http://127.0.0.1:1", "  ", ID, 0)
        .await
        .unwrap_err()
        .contains("access key"));
}

/// A tunnel route that accepts until `refuse` holds a status code.
#[allow(clippy::result_large_err)]
async fn switchable_server() -> (u16, Arc<std::sync::atomic::AtomicU16>) {
    use std::sync::atomic::AtomicU16;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let refuse = Arc::new(AtomicU16::new(0));
    let flag = refuse.clone();
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let flag = flag.clone();
            tokio::spawn(async move {
                let callback =
                    move |_: &Request, resp: Response| -> Result<Response, ErrorResponse> {
                        match flag.load(Ordering::SeqCst) {
                            0 => Ok(resp),
                            code => {
                                let mut r = ErrorResponse::new(None);
                                *r.status_mut() = reqwest::StatusCode::from_u16(code).unwrap();
                                Err(r)
                            }
                        }
                    };
                let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(tcp, callback).await else {
                    return;
                };
                while let Some(Ok(m)) = ws.next().await {
                    if let Message::Binary(b) = m {
                        let mut out = b"echo:".to_vec();
                        out.extend_from_slice(&b);
                        if ws.send(Message::binary(out)).await.is_err() {
                            break;
                        }
                    }
                }
            });
        }
    });
    (port, refuse)
}

/// What a browser gets for one request on the relay, read to the end.
async fn page(port: u16) -> String {
    let mut tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    tcp.write_all(b"GET /pricing HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
        .await
        .unwrap();
    let mut out = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), tcp.read_to_end(&mut out))
        .await
        .expect("the relay answers and closes")
        .unwrap();
    String::from_utf8_lossy(&out).into_owned()
}

/// The server restarted or closed the preview while the tab was open:
/// the frame gets a page that says so, not a dropped connection.
#[tokio::test]
async fn a_tunnel_that_cannot_open_answers_with_a_reason() {
    let (server, refuse) = switchable_server().await;
    let reg = RelayRegistry::default();
    let base = format!("http://127.0.0.1:{server}");
    let info = reg.open("w", &client(), &base, "k", ID, 0).await.unwrap();
    assert_eq!(roundtrip(info.port, b"z").await.unwrap(), b"echo:z");

    refuse.store(404, Ordering::SeqCst);
    let got = page(info.port).await;
    assert!(got.starts_with("HTTP/1.1 502 "), "{got}");
    assert!(got.contains("Connection: close"), "{got}");
    assert!(got.contains(RELAY_ERROR_MARKER), "{got}");
    assert!(got.contains("no such preview"), "{got}");
    // The tab reads the reason from a message, the page being another origin.
    assert!(got.contains("\"type\":\"relay-error\""), "{got}");
    let body = got.split("\r\n\r\n").nth(1).unwrap();
    let length: usize = got
        .lines()
        .find_map(|l| l.strip_prefix("Content-Length: "))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert_eq!(body.len(), length);

    refuse.store(0, Ordering::SeqCst);
    assert_eq!(
        roundtrip(info.port, b"y").await.unwrap(),
        b"echo:y",
        "the relay keeps serving once the server answers again"
    );
    reg.close_all();
}

#[tokio::test]
async fn a_connection_over_the_limit_answers_with_a_reason() {
    let (server, _) = switchable_server().await;
    let reg = RelayRegistry::default();
    let base = format!("http://127.0.0.1:{server}");
    let info = reg.open("w", &client(), &base, "k", ID, 0).await.unwrap();
    let mut held = Vec::new();
    for _ in 0..MAX_CONNECTIONS {
        let mut tcp = TcpStream::connect(("127.0.0.1", info.port)).await.unwrap();
        tcp.write_all(b"x").await.unwrap();
        let mut buf = [0u8; 16];
        let n = tcp.read(&mut buf).await.unwrap();
        assert_eq!(&buf[..n], b"echo:x");
        held.push(tcp);
    }
    let got = page(info.port).await;
    assert!(got.starts_with("HTTP/1.1 502 "), "{got}");
    assert!(got.contains("too many connections"), "{got}");
    drop(held);
    reg.close_all();
}

#[test]
fn the_reason_page_cannot_break_out_of_its_markup() {
    let html = error_page("</script><script>alert(1)</script> & \"x\"");
    assert!(!html.contains("</script><script>alert(1)"), "{html}");
    assert!(html.contains("&lt;/script&gt;"), "{html}");
    assert!(html.contains("\\u003c/script"), "{html}");
}

/// A computer of the account is reached through its link, not with an
/// access key: the messages say what the person can do about it.
#[tokio::test]
async fn account_computers_get_their_own_messages() {
    for (code, needle) in [
        (503, "through your account"),
        (502, "through your account"),
        (401, "Open the computer again"),
        (404, "Update OpenAgentd on that computer"),
    ] {
        let (server, _) = fake_server(Some(code)).await;
        let err = RelayRegistry::default()
            .open_via(
                Via::Account,
                "w",
                &client(),
                &format!("http://127.0.0.1:{server}"),
                "k",
                ID,
                0,
            )
            .await
            .unwrap_err();
        assert!(err.contains(needle), "{code}: {err}");
        assert!(!err.contains("access key"), "{code}: {err}");
    }
    let err = RelayRegistry::default()
        .open_via(
            Via::Account,
            "w",
            &client(),
            "http://127.0.0.1:1",
            " ",
            ID,
            0,
        )
        .await
        .unwrap_err();
    assert!(
        err.contains("Open the computer again") && !err.contains("access key"),
        "{err}"
    );
}

#[tokio::test]
async fn rejects_a_bad_handshake() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let (mut tcp, _) = listener.accept().await.unwrap();
        let mut buf = vec![0u8; 4096];
        let _ = tcp.read(&mut buf).await;
        let _ = tcp.write_all(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: bogus\r\n\r\n").await;
        tokio::time::sleep(Duration::from_secs(1)).await;
    });
    let err = RelayRegistry::default()
        .open(
            "w",
            &client(),
            &format!("http://127.0.0.1:{port}"),
            "k",
            ID,
            0,
        )
        .await
        .unwrap_err();
    assert!(err.contains("invalid WebSocket handshake"), "{err}");
}

#[tokio::test]
async fn close_drops_connections_and_idle_relays_close() {
    let (server, _) = fake_server(None).await;
    let base = format!("http://127.0.0.1:{server}");
    let reg = RelayRegistry::default();
    let info = reg.open("w", &client(), &base, "k", ID, 0).await.unwrap();
    let mut tcp = TcpStream::connect(("127.0.0.1", info.port)).await.unwrap();
    tcp.write_all(b"x").await.unwrap();
    let mut buf = [0u8; 16];
    let n = tcp.read(&mut buf).await.unwrap();
    assert_eq!(&buf[..n], b"echo:x");
    reg.close_scope("w");
    let n = tokio::time::timeout(Duration::from_secs(5), tcp.read(&mut buf))
        .await
        .expect("closed")
        .unwrap_or(0);
    assert_eq!(n, 0, "the open connection ends");
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(
        TcpStream::connect(("127.0.0.1", info.port)).await.is_err(),
        "the port is free"
    );

    let quick = RelayRegistry::with_idle_close(Duration::from_millis(100));
    let info = quick.open("w", &client(), &base, "k", ID, 0).await.unwrap();
    tokio::time::sleep(Duration::from_millis(400)).await;
    assert!(
        TcpStream::connect(("127.0.0.1", info.port)).await.is_err(),
        "an idle relay closes"
    );
    let again = quick.open("w", &client(), &base, "k", ID, 0).await.unwrap();
    assert_eq!(
        roundtrip(again.port, b"y").await.unwrap(),
        b"echo:y",
        "reopening rebinds a closed relay"
    );
}
