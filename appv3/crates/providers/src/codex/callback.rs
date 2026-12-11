//! The loopback page the browser returns to after a ChatGPT sign-in.

use crate::plugin::{parse_qs, qs_first, write_response};
use std::time::Duration;
use tokio::io::AsyncReadExt;

pub(super) enum Callback {
    Code(String),
    Error(String),
}

/// How long a sign-in callback connection may take to send its request line
/// and headers. The listener serves one connection at a time, so a silent one
/// must not hold up the real callback.
const CALLBACK_READ_TIMEOUT: Duration = Duration::from_secs(5);

/// The request target of the HTTP request on `sock` (`/` when it sends none
/// in time).
pub async fn read_request_target(sock: &mut tokio::net::TcpStream) -> String {
    read_request_target_within(sock, CALLBACK_READ_TIMEOUT).await
}

async fn read_request_target_within(sock: &mut tokio::net::TcpStream, limit: Duration) -> String {
    let mut buf = vec![0u8; 16384];
    let mut n = 0;
    let read = async {
        loop {
            match sock.read(&mut buf[n..]).await {
                Ok(0) | Err(_) => break,
                Ok(k) => {
                    n += k;
                    if buf[..n].windows(4).any(|w| w == b"\r\n\r\n") || n == buf.len() {
                        break;
                    }
                }
            }
        }
    };
    let _ = tokio::time::timeout(limit, read).await;
    let req = String::from_utf8_lossy(&buf[..n]).to_string();
    req.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("/").to_string()
}

pub(super) async fn serve_callback(listener: tokio::net::TcpListener, state: String) -> Callback {
    serve(listener, state, CALLBACK_READ_TIMEOUT).await
}

async fn serve(listener: tokio::net::TcpListener, state: String, read_limit: Duration) -> Callback {
    loop {
        let Ok((mut sock, _)) = listener.accept().await else { continue };
        let target = read_request_target_within(&mut sock, read_limit).await;
        let no_frag = target.split_once('#').map(|(a, _)| a).unwrap_or(&target).to_string();
        let (path, query) = no_frag.split_once('?').map(|(p, q)| (p.to_string(), q.to_string())).unwrap_or((no_frag.clone(), String::new()));
        if path != "/auth/callback" {
            write_response(&mut sock, 404, "Not Found", None).await;
            continue;
        }
        let qs = parse_qs(&query);
        // The provider echoes `state` on a denial too. Anything else is not
        // this sign-in's answer: refuse it and keep waiting.
        if !appv3_core::auth::constant_time_eq(&qs_first(&qs, "state"), &state) {
            write_response(&mut sock, 400, "Bad Request", Some("<h1>Not the sign-in in progress</h1><p>Return to OpenAgentd and try again.</p>".into())).await;
            continue;
        }
        let error = qs_first(&qs, "error");
        if !error.is_empty() {
            write_response(&mut sock, 200, "OK", Some("<h1>Authorization failed</h1><p>You can close this window.</p>".into())).await;
            return Callback::Error(error);
        }
        let code = qs_first(&qs, "code");
        if code.is_empty() {
            write_response(&mut sock, 400, "Bad Request", None).await;
            return Callback::Error("missing_code".into());
        }
        write_response(
            &mut sock,
            200,
            "OK",
            Some("<h1>Authorization successful</h1><p>You can close this window and return to the terminal.</p><script>setTimeout(()=>window.close(),2000)</script>".into()),
        )
        .await;
        return Callback::Code(code);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a browser sends to the sign-in callback; the whole response.
    async fn browser_gets(addr: std::net::SocketAddr, query: &str) -> String {
        use tokio::io::AsyncWriteExt;
        let mut sock = tokio::net::TcpStream::connect(addr).await.unwrap();
        sock.write_all(format!("GET /auth/callback?{query} HTTP/1.1\r\nHost: localhost\r\n\r\n").as_bytes()).await.unwrap();
        let mut answer = Vec::new();
        let _ = sock.read_to_end(&mut answer).await;
        String::from_utf8_lossy(&answer).into_owned()
    }

    async fn listening() -> (tokio::task::JoinHandle<Callback>, std::net::SocketAddr) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        (tokio::spawn(serve(listener, "s1".into(), Duration::from_millis(200))), addr)
    }

    #[tokio::test]
    async fn a_connection_that_says_nothing_does_not_hold_up_the_sign_in() {
        let (served, addr) = listening().await;
        let _silent = tokio::net::TcpStream::connect(addr).await.unwrap();
        browser_gets(addr, "code=c1&state=s1").await;
        assert!(matches!(served.await.unwrap(), Callback::Code(c) if c == "c1"));
    }

    #[tokio::test]
    async fn a_request_with_the_wrong_state_is_refused_and_the_sign_in_goes_on() {
        let (served, addr) = listening().await;
        assert!(browser_gets(addr, "code=forged&state=other").await.starts_with("HTTP/1.0 400"));
        assert!(browser_gets(addr, "error=access_denied").await.starts_with("HTTP/1.0 400"), "a denial without the state is not the provider's");
        browser_gets(addr, "code=c1&state=s1").await;
        assert!(matches!(served.await.unwrap(), Callback::Code(c) if c == "c1"));
    }

    #[tokio::test]
    async fn a_denial_from_the_provider_ends_the_sign_in() {
        let (served, addr) = listening().await;
        browser_gets(addr, "error=access_denied&state=s1").await;
        assert!(matches!(served.await.unwrap(), Callback::Error(e) if e == "access_denied"));
    }
}
