//! Loopback relay for the built-in web preview of a remote server.
//!
//! A preview listener binds the *server's* `127.0.0.1`, which a phone or
//! another computer cannot reach. The relay listens on this device's own
//! `127.0.0.1:<port>`; the Preview tab frames that origin, and every TCP
//! connection the webview opens becomes one WebSocket to
//! `<server>/api/preview/{id}/tunnel`, which carries the raw bytes to the
//! listener. HTTP keep-alive, the inspector's long poll and dev-server
//! WebSockets therefore pass through unchanged.
//!
//! The access key goes only into the tunnel's handshake; the page never
//! sees it and can reach only that one preview, never `/api`. Any process
//! on this device can connect to the relay while it is open (the same
//! trust as the server-side listener), so a relay closes with its Preview
//! tab, on a server change, and after [`IDLE_CLOSE`] without connections.
//!
//! Everything here spawns on the ambient Tokio runtime: call it from the
//! shells' async commands.

use futures_util::{SinkExt, StreamExt};
use reqwest::header::{
    CONNECTION, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_KEY, SEC_WEBSOCKET_VERSION, UPGRADE,
};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::handshake::client::generate_key;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

/// Most browser connections one relay carries at once.
pub const MAX_CONNECTIONS: usize = 32;
/// A relay with no open connection for this long closes.
pub const IDLE_CLOSE: Duration = Duration::from_secs(10 * 60);
/// Keeps tunnels alive through reverse proxies that drop idle sockets.
pub const PING_EVERY: Duration = Duration::from_secs(30);
const READ_CHUNK: usize = 64 * 1024;
/// The server accepts messages up to 1 MiB; chunks stay far below that.
const MAX_MESSAGE: usize = 1024 * 1024;

/// Where the Preview tab frames a relayed preview.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct RelayInfo {
    pub port: u16,
    pub origin: String,
}

type Tunnel = WebSocketStream<reqwest::Upgraded>;

struct Relay {
    base_url: String,
    key: String,
    info: RelayInfo,
    alive: Arc<AtomicBool>,
    stop: watch::Sender<bool>,
}

impl Relay {
    fn stop(&self) {
        // `send_replace` also lands before `serve` has subscribed.
        self.stop.send_replace(true);
    }
}

/// Open relays, keyed by a caller scope (a desktop window label; mobile
/// uses one scope) and preview id.
pub struct RelayRegistry {
    relays: Mutex<HashMap<Slot, Relay>>,
    /// One `open` per slot at a time, so overlapping opens (React StrictMode,
    /// a Retry during a load) reuse one relay instead of each binding a port
    /// and stopping the other's.
    opening: Mutex<HashMap<Slot, Arc<tokio::sync::Mutex<()>>>>,
    idle_close: Duration,
}

type Slot = (String, String);

/// A caller's turn to open a slot; forgets the slot's gate when no other
/// caller waits on it.
struct OpenTurn<'a> {
    opening: &'a Mutex<HashMap<Slot, Arc<tokio::sync::Mutex<()>>>>,
    slot: Slot,
    turn: tokio::sync::OwnedMutexGuard<()>,
}

impl Drop for OpenTurn<'_> {
    fn drop(&mut self) {
        let mut opening = self.opening.lock().unwrap_or_else(|e| e.into_inner());
        // The map and this turn hold the only references: nobody waits.
        if Arc::strong_count(tokio::sync::OwnedMutexGuard::mutex(&self.turn)) == 2 {
            opening.remove(&self.slot);
        }
    }
}

impl Default for RelayRegistry {
    fn default() -> Self {
        Self::with_idle_close(IDLE_CLOSE)
    }
}

/// Whether `id` is a UUID, the only form a preview id takes.
pub fn is_preview_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// `<base>/api/preview/{id}/tunnel?port=<port>`, keeping a base path prefix
/// (a server behind a reverse proxy at `https://host/oad`).
pub fn tunnel_url(base_url: &str, preview_id: &str, port: u16) -> Result<String, String> {
    let mut url = url::Url::parse(base_url.trim()).map_err(|_| "invalid server URL".to_string())?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("invalid server URL".to_string());
    }
    let path = format!(
        "{}/api/preview/{preview_id}/tunnel",
        url.path().trim_end_matches('/')
    );
    url.set_path(&path);
    url.set_query(Some(&format!("port={port}")));
    url.set_fragment(None);
    Ok(url.to_string())
}

/// What a relay tunnels to. It only chooses the words of an error: a
/// computer of the account is reached through the app's link to it, so
/// "check the access key" would send the person the wrong way.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Via {
    /// A server by address, with its access key.
    #[default]
    Server,
    /// A computer of the account, through its loopback bridge and the
    /// bridge's key.
    Account,
}

/// What a relay tunnels to, and the key for it: an account bridge's key (in
/// memory, this app run only), else the server's saved access key.
/// `Ok(None)` when the server has no saved key.
pub fn relay_upstream(
    bridge_key: Option<String>,
    saved_key: impl FnOnce() -> Result<Option<String>, String>,
) -> Result<Option<(Via, String)>, String> {
    match bridge_key {
        Some(key) => Ok(Some((Via::Account, key))),
        None => Ok(saved_key()?.map(|key| (Via::Server, key))),
    }
}

static RELAY_CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();

/// The client the shells open tunnels with. HTTP/1.1 only (a WebSocket
/// upgrade cannot happen on HTTP/2) and no total timeout: tunnels stay open
/// for as long as the page uses them.
pub fn relay_client() -> &'static reqwest::Client {
    RELAY_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .http1_only()
            .connect_timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_default()
    })
}

const ACCOUNT_NO_LINK: &str =
    "This app has no open link to that computer. Open the computer again from Servers, then retry.";

fn status_error(status: u16, via: Via) -> String {
    if via == Via::Account {
        return match status {
            401 => "This app's link to the computer started again (401). Open the computer again from Servers, then retry.".to_string(),
            404 => "The computer has no such preview, or is too old to share previews with this device (404). Update OpenAgentd on that computer, then retry.".to_string(),
            502 | 503 => format!(
                "That computer cannot be reached through your account right now ({status}). Check that it is on and signed in, then retry."
            ),
            _ => format!("The computer could not open the preview ({status})."),
        };
    }
    match status {
        401 | 403 => format!(
            "The server refused the preview ({status}). Previews on this device need the server to have an access key, and this app to have the same key."
        ),
        404 => "The server has no such preview, or is too old to share previews with this device (404). Update the server, then retry.".to_string(),
        _ => format!("The server could not open the preview ({status})."),
    }
}

/// One WebSocket to the tunnel route, over the shell's own HTTP client (and
/// so its TLS roots). The client must speak HTTP/1.1 only: an upgrade
/// cannot happen on HTTP/2.
async fn open_tunnel(
    client: &reqwest::Client,
    url: &str,
    key: &str,
    via: Via,
) -> Result<Tunnel, String> {
    let ws_key = generate_key();
    let resp = client
        .get(url)
        .header(CONNECTION, "Upgrade")
        .header(UPGRADE, "websocket")
        .header(SEC_WEBSOCKET_VERSION, "13")
        .header(SEC_WEBSOCKET_KEY, &ws_key)
        .bearer_auth(key)
        .send()
        .await
        .map_err(|e| match via {
            Via::Server => format!(
                "Could not reach the server for the preview: {}",
                e.without_url()
            ),
            Via::Account => {
                "This app's link to the computer is closed. Open the computer again from Servers, then retry.".to_string()
            }
        })?;
    let status = resp.status().as_u16();
    if status != 101 {
        return Err(status_error(status, via));
    }
    let expected = derive_accept_key(ws_key.as_bytes());
    if resp
        .headers()
        .get(SEC_WEBSOCKET_ACCEPT)
        .and_then(|v| v.to_str().ok())
        != Some(expected.as_str())
    {
        return Err(
            "The server answered the preview with an invalid WebSocket handshake.".to_string(),
        );
    }
    let upgraded = resp
        .upgrade()
        .await
        .map_err(|e| format!("The preview connection failed: {}", e.without_url()))?;
    let config = WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE));
    Ok(WebSocketStream::from_raw_socket(upgraded, Role::Client, Some(config)).await)
}

async fn bind(preferred: u16) -> Result<TcpListener, String> {
    if preferred > 1024 {
        if let Ok(l) = TcpListener::bind(("127.0.0.1", preferred)).await {
            return Ok(l);
        }
    }
    TcpListener::bind(("127.0.0.1", 0))
        .await
        .map_err(|e| format!("Could not start the preview relay: {e}"))
}

/// In the page a relay serves when it cannot tunnel a connection; the
/// Preview tab knows the page by the message it posts.
pub const RELAY_ERROR_MARKER: &str = r#"<meta name="openagentd-preview" content="relay-error">"#;
/// How long a refused connection may take to send its request.
const REFUSE_READ: Duration = Duration::from_secs(2);
const REFUSE_REQUEST_MAX: usize = 64 * 1024;

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// The 502 page a connection that cannot be tunnelled gets instead of being
/// dropped: it posts `reason` to the Preview tab (the message shape the
/// preview's own script uses), which shows it with Retry.
fn error_page(reason: &str) -> String {
    let message = serde_json::json!({
        "ns": "openagentd-preview",
        "v": 1,
        "type": "relay-error",
        "message": reason,
    })
    .to_string()
    // Inside <script>: no tag can end the block, no comment can open.
    .replace('<', "\\u003c")
    .replace('>', "\\u003e")
    .replace('&', "\\u0026");
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\">{RELAY_ERROR_MARKER}<title>Preview unavailable</title>\
<style>:root{{color-scheme:light dark}}body{{font:14px/1.5 system-ui,sans-serif;color:#6b5f51;display:grid;place-items:center;height:100vh;margin:0;padding:0 24px;background:#fbf9f5}}\
@media (prefers-color-scheme:dark){{body{{color:#af9f85;background:#15110d}}}}</style></head>\
<body><p>{}</p><script>try{{parent.postMessage({message},'*')}}catch(e){{}}</script></body></html>",
        escape_html(reason)
    )
}

/// Answer a browser connection the relay cannot tunnel with a page that
/// says why. A dropped connection would leave the frame blank.
async fn refuse(mut tcp: TcpStream, reason: &str) {
    // Read the request first: closing with it unread resets the connection,
    // and the browser may then never see the answer.
    let mut seen = Vec::new();
    let mut buf = [0u8; 4096];
    let _ = tokio::time::timeout(REFUSE_READ, async {
        while seen.len() < REFUSE_REQUEST_MAX && !seen.windows(4).any(|w| w == b"\r\n\r\n") {
            match tcp.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => seen.extend_from_slice(&buf[..n]),
            }
        }
    })
    .await;
    let body = error_page(reason);
    let head = format!(
        "HTTP/1.1 502 Bad Gateway\r\nContent-Type: text/html; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
        body.len()
    );
    let _ = tcp.write_all(head.as_bytes()).await;
    let _ = tcp.write_all(body.as_bytes()).await;
    let _ = tcp.shutdown().await;
}

/// Copy one browser connection to and from its tunnel.
///
/// Each direction is copied on its own: a browser that sends a whole
/// request body before reading, to a server that streams its answer
/// meanwhile, would stall a loop that waits on one write at a time.
async fn pipe(tcp: TcpStream, tunnel: Tunnel, mut stop: watch::Receiver<bool>) {
    let _ = tcp.set_nodelay(true);
    let (mut rd, mut wr) = tcp.into_split();
    let (mut tx, mut rx) = tunnel.split();
    let up = async {
        let mut ping =
            tokio::time::interval_at(tokio::time::Instant::now() + PING_EVERY, PING_EVERY);
        let mut buf = vec![0u8; READ_CHUNK];
        loop {
            let msg = tokio::select! {
                n = rd.read(&mut buf) => match n {
                    Ok(0) | Err(_) => return,
                    Ok(n) => Message::binary(buf[..n].to_vec()),
                },
                _ = ping.tick() => Message::Ping(Vec::new().into()),
            };
            if tx.send(msg).await.is_err() {
                return;
            }
        }
    };
    let down = async {
        while let Some(Ok(m)) = rx.next().await {
            match m {
                Message::Binary(b) => {
                    if wr.write_all(&b).await.is_err() {
                        return;
                    }
                }
                Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => {}
                _ => return,
            }
        }
    };
    tokio::select! {
        _ = up => {}
        _ = down => {}
        _ = stop.wait_for(|v| *v) => {}
    }
    let _ = wr.shutdown().await;
    let _ = tx.close().await;
}

/// Errors that end one pending connection, not the listener.
fn connection_error(e: &std::io::Error) -> bool {
    matches!(
        e.kind(),
        std::io::ErrorKind::ConnectionAborted
            | std::io::ErrorKind::ConnectionRefused
            | std::io::ErrorKind::ConnectionReset
    )
}

/// Other `accept` errors in a row before the listener counts as dead (iOS
/// reclaims it in the background). Short runs, such as running out of
/// file descriptors, are waited out.
const MAX_ACCEPT_FAILURES: u32 = 10;
const ACCEPT_RETRY: Duration = Duration::from_millis(100);

struct Activity {
    open: AtomicUsize,
    last: Mutex<Instant>,
}

impl Activity {
    fn touch(&self) {
        *self.last.lock().unwrap_or_else(|e| e.into_inner()) = Instant::now();
    }
    fn idle_for(&self) -> Duration {
        self.last
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .elapsed()
    }
}

struct OpenGuard(Arc<Activity>);

impl Drop for OpenGuard {
    fn drop(&mut self) {
        self.0.open.fetch_sub(1, Ordering::SeqCst);
        self.0.touch();
    }
}

/// Where a relay's connections go.
struct Upstream {
    client: reqwest::Client,
    url: String,
    key: String,
    via: Via,
}

/// Accept browser connections until stopped or idle.
async fn serve(
    listener: TcpListener,
    upstream: Arc<Upstream>,
    idle_close: Duration,
    alive: Arc<AtomicBool>,
    stop_tx: watch::Sender<bool>,
) {
    let mut stop = stop_tx.subscribe();
    let activity = Arc::new(Activity {
        open: AtomicUsize::new(0),
        last: Mutex::new(Instant::now()),
    });
    let mut check = tokio::time::interval((idle_close / 4).max(Duration::from_millis(10)));
    let mut failures = 0;
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let tcp = match accepted {
                    Ok((tcp, _)) => {
                        failures = 0;
                        tcp
                    }
                    Err(e) if connection_error(&e) => continue,
                    Err(_) => {
                        failures += 1;
                        if failures >= MAX_ACCEPT_FAILURES {
                            break;
                        }
                        tokio::time::sleep(ACCEPT_RETRY).await;
                        continue;
                    }
                };
                if activity.open.fetch_add(1, Ordering::SeqCst) >= MAX_CONNECTIONS {
                    activity.open.fetch_sub(1, Ordering::SeqCst);
                    tokio::spawn(refuse(
                        tcp,
                        "The preview has too many connections open from this device. Close other tabs showing it, then retry.",
                    ));
                    continue;
                }
                let guard = OpenGuard(activity.clone());
                activity.touch();
                let (upstream, stop) = (upstream.clone(), stop.clone());
                tokio::spawn(async move {
                    let _guard = guard;
                    match open_tunnel(&upstream.client, &upstream.url, &upstream.key, upstream.via).await {
                        Ok(tunnel) => pipe(tcp, tunnel, stop).await,
                        Err(reason) => refuse(tcp, &reason).await,
                    }
                });
            }
            _ = check.tick() => {
                if activity.open.load(Ordering::SeqCst) == 0 && activity.idle_for() >= idle_close {
                    break;
                }
            }
            _ = async { stop.wait_for(|v| *v).await.map(|_| ()) } => break,
        }
    }
    alive.store(false, Ordering::SeqCst);
    // Ends the connections still open (idle close or a dead listener).
    stop_tx.send_replace(true);
}

impl RelayRegistry {
    pub fn with_idle_close(idle_close: Duration) -> Self {
        Self {
            relays: Mutex::new(HashMap::new()),
            opening: Mutex::new(HashMap::new()),
            idle_close,
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<Slot, Relay>> {
        self.relays.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn turn(&self, slot: &Slot) -> OpenTurn<'_> {
        let gate = self
            .opening
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(slot.clone())
            .or_default()
            .clone();
        OpenTurn {
            opening: &self.opening,
            slot: slot.clone(),
            turn: gate.lock_owned().await,
        }
    }

    /// Start (or reuse) the relay for `preview_id` on `base_url`. It tries
    /// `preferred_port` (the server's preview port) first, so the page
    /// keeps its origin, cookies and storage across launches. One tunnel is
    /// opened before returning, so a wrong key or an old server is reported
    /// here rather than as a blank frame.
    pub async fn open(
        &self,
        scope: &str,
        client: &reqwest::Client,
        base_url: &str,
        key: &str,
        preview_id: &str,
        preferred_port: u16,
    ) -> Result<RelayInfo, String> {
        self.open_via(
            Via::Server,
            scope,
            client,
            base_url,
            key,
            preview_id,
            preferred_port,
        )
        .await
    }

    /// [`RelayRegistry::open`] for a server (`base_url` and its access key)
    /// or a computer of the account (its bridge's origin and key).
    #[allow(clippy::too_many_arguments)]
    pub async fn open_via(
        &self,
        via: Via,
        scope: &str,
        client: &reqwest::Client,
        base_url: &str,
        key: &str,
        preview_id: &str,
        preferred_port: u16,
    ) -> Result<RelayInfo, String> {
        if !is_preview_id(preview_id) {
            return Err("invalid preview id".to_string());
        }
        let key = key.trim();
        if key.is_empty() {
            return Err(match via {
                Via::Server => "Previews on this device need this server's access key.",
                Via::Account => ACCOUNT_NO_LINK,
            }
            .to_string());
        }
        let slot = (scope.to_string(), preview_id.to_string());
        let _turn = self.turn(&slot).await;
        {
            let mut relays = self.lock();
            if let Some(r) = relays.get(&slot) {
                if r.alive.load(Ordering::SeqCst) && r.base_url == base_url && r.key == key {
                    return Ok(r.info.clone());
                }
                if let Some(old) = relays.remove(&slot) {
                    old.stop();
                }
            }
        }
        let listener = bind(preferred_port).await?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Could not start the preview relay: {e}"))?
            .port();
        let url = tunnel_url(base_url, preview_id, port)?;
        let mut probe = open_tunnel(client, &url, key, via).await?;
        let _ = probe.close(None).await;

        let info = RelayInfo {
            port,
            origin: format!("http://127.0.0.1:{port}"),
        };
        let alive = Arc::new(AtomicBool::new(true));
        let (stop, _) = watch::channel(false);
        let upstream = Arc::new(Upstream {
            client: client.clone(),
            url,
            key: key.to_string(),
            via,
        });
        tokio::spawn(serve(
            listener,
            upstream,
            self.idle_close,
            alive.clone(),
            stop.clone(),
        ));
        let relay = Relay {
            base_url: base_url.to_string(),
            key: key.to_string(),
            info: info.clone(),
            alive,
            stop,
        };
        if let Some(old) = self.lock().insert(slot, relay) {
            old.stop();
        }
        Ok(info)
    }

    /// Stop one relay and its connections.
    pub fn close(&self, scope: &str, preview_id: &str) -> bool {
        let removed = self
            .lock()
            .remove(&(scope.to_string(), preview_id.to_string()));
        removed.map(|r| r.stop()).is_some()
    }

    /// Stop every relay of `scope` (a server change, a closed window).
    pub fn close_scope(&self, scope: &str) {
        self.lock().retain(|(s, _), r| {
            let keep = s != scope;
            if !keep {
                r.stop();
            }
            keep
        });
    }

    /// Stop every relay.
    pub fn close_all(&self) {
        for (_, r) in self.lock().drain() {
            r.stop();
        }
    }
}

#[cfg(test)]
mod tests;
