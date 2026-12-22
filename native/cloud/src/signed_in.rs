//! The browser's way back to the app that opened the sign-in page (spec
//! section 4, "Back to the app"), for as long as one sign-in waits.
//!
//! - On a computer, a listener that takes one request,
//!   `GET /signed-in?pass=<pass>` ([`Passes::listen`]).
//! - On a phone, the system's sign-in window, which gives the app the
//!   [`SCHEME`] link the page went to ([`Passes::handed`]).
//!
//! The pass is worthless without the device code this process holds, and the
//! cloud checks it, so neither way trusts who brings it: on a computer any
//! page or program may. Only well-formed passes are handed on, at most
//! [`TRIES`]; the listener reads a bounded request and answers fixed text.

use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio::task::JoinSet;

use crate::api::Secret;

/// Passes handed on in one sign-in; after that only the sign-in code works.
const TRIES: usize = 5;
/// 32 random bytes in base64url.
const PASS_LEN: usize = 43;
/// Browsers open spare connections that send nothing, so several are read
/// at once, each for this long.
const MAX_CONNECTIONS: usize = 32;
const READ_TIMEOUT: Duration = Duration::from_secs(10);
/// Enough for a request line and the headers a browser sends to 127.0.0.1.
const MAX_REQUEST: usize = 16 * 1024;

const DONE: &str = "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><meta name=\"color-scheme\" content=\"light dark\"><title>Go back to OpenAgentd</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:20vh auto 0;padding:0 1.5rem}h1{font-size:1.375rem}</style><h1>Go back to OpenAgentd</h1><p>It is finishing your sign-in. You can close this tab.</p></html>";

/// The scheme a phone's sign-in window watches for. No app registers it: the
/// window alone hands it over, so a link opened anywhere else reaches no app.
pub const SCHEME: &str = "openagentd-signin";

/// The passes browsers bring while one sign-in waits. Dropping it closes the
/// port, if there is one.
#[derive(Debug)]
pub struct Passes(mpsc::Receiver<Secret>);

impl Passes {
    /// Listens on a free port of this computer's loopback address only, and
    /// says which: the sign-in page sends the browser back to it.
    pub async fn listen() -> std::io::Result<(u16, Self)> {
        let socket = TcpListener::bind(("127.0.0.1", 0)).await?;
        let port = socket.local_addr()?.port();
        let (send, brought) = mpsc::channel(TRIES);
        tokio::spawn(serve(socket, send));
        Ok((port, Passes(brought)))
    }

    /// For a phone: its sign-in window's links go through the [`Handover`].
    pub fn handed() -> (Handover, Self) {
        let (send, brought) = mpsc::channel(TRIES);
        (Handover(send), Passes(brought))
    }

    /// The next pass a browser brought. Never answers once no more can come.
    pub async fn next(&mut self) -> Secret {
        match self.0.recv().await {
            Some(pass) => pass,
            None => std::future::pending().await,
        }
    }
}

/// Gives the waiting sign-in the link a phone's sign-in window returned.
#[derive(Debug)]
pub struct Handover(mpsc::Sender<Secret>);

impl Handover {
    /// Hands on the pass of exactly `openagentd-signin://signed-in?pass=<pass>`.
    /// False when the link holds none, or no sign-in waits any more.
    pub fn bring(&self, link: &str) -> bool {
        link.strip_prefix(SCHEME)
            .and_then(|rest| rest.strip_prefix("://signed-in?pass="))
            .and_then(|pass| well_formed(pass.as_bytes()))
            .is_some_and(|pass| self.0.try_send(pass).is_ok())
    }
}

async fn serve(socket: TcpListener, send: mpsc::Sender<Secret>) {
    let mut open = JoinSet::new();
    let mut taken = 0;
    while taken < TRIES {
        tokio::select! {
            // No sign-in waits any more.
            () = send.closed() => return,
            Some(done) = open.join_next() => {
                if let Ok(Some(pass)) = done {
                    taken += 1;
                    let _ = send.send(pass).await;
                }
            }
            accepted = socket.accept(), if open.len() < MAX_CONNECTIONS => match accepted {
                Ok((stream, _)) => {
                    open.spawn(async move { tokio::time::timeout(READ_TIMEOUT, answer(stream)).await.ok().flatten() });
                }
                // Out of file handles, usually: do not spin.
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            },
        }
    }
}

/// Reads one request and answers it; the pass it carried, if any. The page
/// is sent first, so the browser has it before the sign-in closes the port.
async fn answer(mut stream: TcpStream) -> Option<Secret> {
    let mut request = zeroize::Zeroizing::new(Vec::with_capacity(MAX_REQUEST));
    while !request.windows(4).any(|w| w == b"\r\n\r\n") {
        if request.len() >= MAX_REQUEST {
            return None;
        }
        let room = (MAX_REQUEST - request.len()) as u64;
        if (&mut stream).take(room).read_buf(&mut *request).await.ok()? == 0 {
            return None;
        }
    }
    let pass = pass_in(&request);
    let (status, body) = if pass.is_some() { ("200 OK", DONE) } else { ("404 Not Found", "Not found") };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes()).await;
    let _ = stream.shutdown().await;
    pass
}

/// The pass of exactly `GET /signed-in?pass=<43 base64url characters>`.
fn pass_in(request: &[u8]) -> Option<Secret> {
    let line = request.split(|b| *b == b'\r').next()?;
    let pass = line.strip_prefix(b"GET /signed-in?pass=")?.strip_suffix(b" HTTP/1.1")?;
    well_formed(pass)
}

fn well_formed(pass: &[u8]) -> Option<Secret> {
    let ok = pass.len() == PASS_LEN && pass.iter().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'));
    ok.then(|| Secret::new(String::from_utf8_lossy(pass)))
}

#[cfg(test)]
mod tests {
    use super::*;

    const PASS: &str = "abcdefghijklmnopqrstuvwxyz0123456789ABCDE-_";

    async fn get(port: u16, target: &str) -> String {
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        s.write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes()).await.unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        out
    }

    #[tokio::test]
    async fn a_browser_brings_the_pass_while_spare_connections_sit_open() {
        let (port, mut l) = Passes::listen().await.unwrap();
        let _spare = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let page = get(port, &format!("/signed-in?pass={PASS}")).await;
        assert!(page.starts_with("HTTP/1.1 200 OK") && page.contains("Go back to OpenAgentd"), "{page}");
        assert!(!page.contains(PASS), "the page never repeats the pass");
        assert_eq!(l.next().await.expose(), PASS);
    }

    #[tokio::test]
    async fn anything_else_is_not_found() {
        let (port, l) = Passes::listen().await.unwrap();
        for target in ["/", "/favicon.ico", "/signed-in", "/signed-in?pass=short", &format!("/signed-in?pass={PASS}&x=1"), &format!("/signed-in?pass={}%", &PASS[1..])] {
            let page = get(port, target).await;
            assert!(page.starts_with("HTTP/1.1 404"), "{target}: {page}");
        }
        assert!(l.0.is_empty());
    }

    #[tokio::test]
    async fn it_stops_after_a_few_passes_and_when_dropped() {
        let (port, mut l) = Passes::listen().await.unwrap();
        for _ in 0..TRIES {
            get(port, &format!("/signed-in?pass={PASS}")).await;
            l.next().await;
        }
        assert!(tokio::time::timeout(Duration::from_millis(50), l.next()).await.is_err(), "no more passes, no busy loop");
        assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err(), "the port is closed");
        let (port, l) = Passes::listen().await.unwrap();
        drop(l);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(TcpStream::connect(("127.0.0.1", port)).await.is_err());
    }

    #[tokio::test]
    async fn a_phone_window_hands_over_only_its_own_link() {
        let (window, mut passes) = Passes::handed();
        for link in [
            format!("openagentd://signed-in?pass={PASS}"),
            format!("{SCHEME}://other?pass={PASS}"),
            format!("{SCHEME}://signed-in?pass={PASS}&x=1"),
            format!("{SCHEME}://signed-in?pass=short"),
            String::new(),
        ] {
            assert!(!window.bring(&link), "{link}");
        }
        assert!(window.bring(&format!("{SCHEME}://signed-in?pass={PASS}")));
        assert_eq!(passes.next().await.expose(), PASS);
        drop(passes);
        assert!(!window.bring(&format!("{SCHEME}://signed-in?pass={PASS}")), "no sign-in waits");
    }

    #[tokio::test]
    async fn an_endless_request_is_dropped() {
        let (port, _l) = Passes::listen().await.unwrap();
        let mut s = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let _ = s.write_all(&vec![b'a'; MAX_REQUEST + 1]).await;
        let mut out = Vec::new();
        let _ = tokio::time::timeout(Duration::from_secs(2), s.read_to_end(&mut out)).await.expect("closed");
        assert!(out.is_empty());
    }
}
