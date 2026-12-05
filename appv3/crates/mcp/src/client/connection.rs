//! The state of one Streamable HTTP connection (`appv3/AGENTS.md` → State
//! machines): what the session id, the protocol version, the legacy
//! fallback and the standalone GET stream were five fields for. A half-done
//! `initialize` is `Initializing`, which sends the headers it has so far but
//! is not `Ready`, so nothing treats it as a session another client may go
//! on with.

use appv3_core::machine::Machine;
use std::sync::Mutex;
use tokio::task::AbortHandle;

#[derive(Debug, Clone)]
pub(super) enum HttpConnection {
    /// No session. `fallback`: a refused `initialize` may be retried over the
    /// legacy HTTP+SSE transport (`HttpKind::Auto`).
    Unconnected {
        fallback: bool,
    },
    /// `initialize` has begun. The server's session id and the negotiated
    /// protocol are kept as they arrive, so the `initialized` notification
    /// carries both and a close can still end a session the handshake opened.
    Initializing {
        fallback: bool,
        session_id: Option<String>,
        protocol: Option<String>,
        /// The status `initialize` was refused with, when it is one the MCP
        /// spec falls back to HTTP+SSE on (400, 404, 405).
        refused: Option<u16>,
    },
    /// Handshake done (or an earlier client's session resumed). `stream` is
    /// the standalone GET stream, once it is open.
    Ready {
        fallback: bool,
        session_id: Option<String>,
        protocol: String,
        stream: Option<AbortHandle>,
    },
    /// The server refused Streamable HTTP and the client runs on the legacy
    /// transport; this connection takes no part any more.
    LegacySse,
    Closed,
}

#[derive(Debug, Clone)]
pub(super) enum HttpEvent {
    /// `initialize` is about to be sent.
    Begin,
    /// The `initialize` reply carried a session id.
    SessionOpened(String),
    /// The server refused `initialize` with this status.
    Refused(u16),
    /// The server's protocol version is one the client speaks.
    Negotiated(String),
    /// The `initialized` notification went out.
    Initialized,
    /// Retry the handshake over HTTP+SSE.
    FallBack,
    /// HTTP+SSE did not work either.
    LegacyFailed,
    /// Go on with a session an earlier client opened.
    Resume {
        session_id: String,
        protocol: String,
    },
    /// Leave the session without telling the server.
    Leave,
    /// The standalone GET stream is running.
    Stream(AbortHandle),
    Close,
}

pub(super) struct HttpConnectionMachine;

impl Machine for HttpConnectionMachine {
    const NAME: &'static str = "mcp http connection";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("unconnected", "begin", "initializing"),
        // An `initialize` that was dropped half-way starts over.
        ("initializing", "begin", "initializing"),
        ("initializing", "session_opened", "initializing"),
        ("initializing", "refused", "initializing"),
        ("initializing", "negotiated", "initializing"),
        ("initializing", "initialized", "ready"),
        ("initializing", "fall_back", "legacy_sse"),
        ("legacy_sse", "legacy_failed", "unconnected"),
        ("unconnected", "resume", "ready"),
        ("ready", "leave", "unconnected"),
        ("ready", "stream", "ready"),
        ("unconnected", "close", "closed"),
        ("initializing", "close", "closed"),
        ("ready", "close", "closed"),
        ("legacy_sse", "close", "closed"),
        ("closed", "close", "closed"),
    ];
    type State = HttpConnection;
    type Event = HttpEvent;

    fn state_kind(s: &HttpConnection) -> &'static str {
        match s {
            HttpConnection::Unconnected { .. } => "unconnected",
            HttpConnection::Initializing { .. } => "initializing",
            HttpConnection::Ready { .. } => "ready",
            HttpConnection::LegacySse => "legacy_sse",
            HttpConnection::Closed => "closed",
        }
    }

    fn event_kind(e: &HttpEvent) -> &'static str {
        match e {
            HttpEvent::Begin => "begin",
            HttpEvent::SessionOpened(_) => "session_opened",
            HttpEvent::Refused(_) => "refused",
            HttpEvent::Negotiated(_) => "negotiated",
            HttpEvent::Initialized => "initialized",
            HttpEvent::FallBack => "fall_back",
            HttpEvent::LegacyFailed => "legacy_failed",
            HttpEvent::Resume { .. } => "resume",
            HttpEvent::Leave => "leave",
            HttpEvent::Stream(_) => "stream",
            HttpEvent::Close => "close",
        }
    }

    fn step(s: &HttpConnection, e: &HttpEvent) -> Option<HttpConnection> {
        use HttpConnection::*;
        let fresh = |fallback| Initializing { fallback, session_id: None, protocol: None, refused: None };
        match (s, e) {
            (Unconnected { fallback } | Initializing { fallback, .. }, HttpEvent::Begin) => Some(fresh(*fallback)),
            (Initializing { fallback, protocol, refused, .. }, HttpEvent::SessionOpened(sid)) => {
                Some(Initializing { fallback: *fallback, session_id: Some(sid.clone()), protocol: protocol.clone(), refused: *refused })
            }
            (Initializing { fallback, session_id, protocol, .. }, HttpEvent::Refused(status)) => {
                Some(Initializing { fallback: *fallback, session_id: session_id.clone(), protocol: protocol.clone(), refused: Some(*status) })
            }
            (Initializing { fallback, session_id, refused, .. }, HttpEvent::Negotiated(p)) => {
                Some(Initializing { fallback: *fallback, session_id: session_id.clone(), protocol: Some(p.clone()), refused: *refused })
            }
            // Ready only with a protocol: the handshake ends in it.
            (Initializing { fallback, session_id, protocol: Some(p), .. }, HttpEvent::Initialized) => {
                Some(Ready { fallback: *fallback, session_id: session_id.clone(), protocol: p.clone(), stream: None })
            }
            // Only a server that refused with a status the spec names, and
            // only where the server's kind allows the fallback.
            (Initializing { fallback: true, refused: Some(_), .. }, HttpEvent::FallBack) => Some(LegacySse),
            // The fallback is only ever tried with `fallback` set.
            (LegacySse, HttpEvent::LegacyFailed) => Some(Unconnected { fallback: true }),
            (Unconnected { fallback }, HttpEvent::Resume { session_id, protocol }) => {
                Some(Ready { fallback: *fallback, session_id: Some(session_id.clone()), protocol: protocol.clone(), stream: None })
            }
            (Ready { fallback, .. }, HttpEvent::Leave) => Some(Unconnected { fallback: *fallback }),
            (Ready { fallback, session_id, protocol, .. }, HttpEvent::Stream(h)) => {
                Some(Ready { fallback: *fallback, session_id: session_id.clone(), protocol: protocol.clone(), stream: Some(h.clone()) })
            }
            (_, HttpEvent::Close) => Some(Closed),
            _ => None,
        }
    }
}

impl HttpConnection {
    fn session_id(&self) -> Option<&String> {
        match self {
            HttpConnection::Initializing { session_id, .. } | HttpConnection::Ready { session_id, .. } => session_id.as_ref(),
            _ => None,
        }
    }
    fn protocol(&self) -> Option<&String> {
        match self {
            HttpConnection::Initializing { protocol, .. } => protocol.as_ref(),
            HttpConnection::Ready { protocol, .. } => Some(protocol),
            _ => None,
        }
    }
    fn stream(&self) -> Option<&AbortHandle> {
        match self {
            HttpConnection::Ready { stream, .. } => stream.as_ref(),
            _ => None,
        }
    }
}

/// What a closed connection had: a `DELETE` needs the session it ends.
pub(super) struct Closing {
    pub session_id: Option<String>,
    pub protocol: Option<String>,
}

/// The one holder of an [`HttpConnection`]: every change goes through
/// [`HttpConnectionMachine`], under one lock, so a check and its move cannot
/// be split by another caller.
pub(super) struct Connection {
    state: Mutex<HttpConnection>,
}

impl Connection {
    pub(super) fn new(fallback: bool) -> Self {
        Connection { state: Mutex::new(HttpConnection::Unconnected { fallback }) }
    }

    /// Makes the move when the table allows it; `None` (state kept) when it
    /// does not: with callers racing, a refusal is an ordinary answer. The
    /// state it left is returned for what the caller must release.
    fn go(&self, event: HttpEvent) -> Option<HttpConnection> {
        let mut state = self.state.lock().unwrap();
        match HttpConnectionMachine::step(&state, &event) {
            Some(next) => Some(std::mem::replace(&mut *state, next)),
            None => {
                tracing::debug!("mcp_http_connection_move_refused from={} event={}", HttpConnectionMachine::state_kind(&state), HttpConnectionMachine::event_kind(&event));
                None
            }
        }
    }

    pub(super) fn session_id(&self) -> Option<String> {
        self.state.lock().unwrap().session_id().cloned()
    }

    /// The `mcp-session-id` and `mcp-protocol-version` a request carries.
    pub(super) fn headers(&self) -> (Option<String>, Option<String>) {
        let s = self.state.lock().unwrap();
        (s.session_id().cloned(), s.protocol().cloned())
    }

    pub(super) fn is_closed(&self) -> bool {
        matches!(*self.state.lock().unwrap(), HttpConnection::Closed)
    }

    /// The session and protocol another client needs to go on with this one:
    /// only a connection past its handshake has them.
    pub(super) fn resumable(&self) -> Option<(String, String)> {
        match &*self.state.lock().unwrap() {
            HttpConnection::Ready { session_id: Some(s), protocol, .. } => Some((s.clone(), protocol.clone())),
            _ => None,
        }
    }

    /// Whether the standalone GET stream has a session to carry.
    pub(super) fn may_stream(&self) -> bool {
        matches!(&*self.state.lock().unwrap(), HttpConnection::Ready { session_id: Some(_), .. })
    }

    pub(super) fn begin(&self) -> bool {
        self.go(HttpEvent::Begin).is_some()
    }

    pub(super) fn session_opened(&self, session_id: String) {
        self.go(HttpEvent::SessionOpened(session_id));
    }

    pub(super) fn refused(&self, status: u16) {
        self.go(HttpEvent::Refused(status));
    }

    pub(super) fn negotiated(&self, protocol: String) -> bool {
        self.go(HttpEvent::Negotiated(protocol)).is_some()
    }

    pub(super) fn initialized(&self) -> bool {
        self.go(HttpEvent::Initialized).is_some()
    }

    /// The status that allows the legacy fallback, and the move into it; `None`
    /// when the server's kind or its answer does not allow one.
    pub(super) fn fall_back(&self) -> Option<u16> {
        match self.go(HttpEvent::FallBack)? {
            HttpConnection::Initializing { refused, .. } => refused,
            _ => None,
        }
    }

    pub(super) fn legacy_failed(&self) {
        self.go(HttpEvent::LegacyFailed);
    }

    pub(super) fn resume(&self, session_id: &str, protocol: &str) -> bool {
        self.go(HttpEvent::Resume { session_id: session_id.into(), protocol: protocol.into() }).is_some()
    }

    /// Leaves the session; the stream it had is stopped.
    pub(super) fn leave(&self) {
        if let Some(old) = self.go(HttpEvent::Leave) {
            if let Some(h) = old.stream() {
                h.abort();
            }
        }
    }

    /// Keeps `stream` as the standalone GET stream, stopping the one it
    /// replaces. When the connection is no longer ready (closed while the
    /// stream was starting) the new one is stopped instead of leaking.
    pub(super) fn open_stream(&self, stream: AbortHandle) {
        match self.go(HttpEvent::Stream(stream.clone())) {
            Some(old) => {
                if let Some(h) = old.stream() {
                    h.abort();
                }
            }
            None => stream.abort(),
        }
    }

    /// Closes the connection, stopping its stream; what it had, for a `DELETE`.
    pub(super) fn close(&self) -> Closing {
        let old = self.go(HttpEvent::Close);
        let Some(old) = old else { return Closing { session_id: None, protocol: None } };
        if let Some(h) = old.stream() {
            h.abort();
        }
        Closing { session_id: old.session_id().cloned(), protocol: old.protocol().cloned() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_core::machine::check_table;
    use std::sync::Arc;

    /// A task to take an abort handle of, which never finishes by itself.
    fn parked() -> (tokio::task::JoinHandle<()>, AbortHandle) {
        let task = tokio::spawn(std::future::pending::<()>());
        let handle = task.abort_handle();
        (task, handle)
    }

    fn states(stream: AbortHandle) -> Vec<HttpConnection> {
        vec![
            HttpConnection::Unconnected { fallback: true },
            // Every guard met: a protocol to finish with and a refusal to fall back on.
            HttpConnection::Initializing { fallback: true, session_id: Some("s".into()), protocol: Some("2025-06-18".into()), refused: Some(405) },
            HttpConnection::Ready { fallback: true, session_id: Some("s".into()), protocol: "2025-06-18".into(), stream: Some(stream) },
            HttpConnection::LegacySse,
            HttpConnection::Closed,
        ]
    }

    fn events(stream: AbortHandle) -> Vec<HttpEvent> {
        vec![
            HttpEvent::Begin,
            HttpEvent::SessionOpened("s".into()),
            HttpEvent::Refused(405),
            HttpEvent::Negotiated("2025-06-18".into()),
            HttpEvent::Initialized,
            HttpEvent::FallBack,
            HttpEvent::LegacyFailed,
            HttpEvent::Resume { session_id: "s".into(), protocol: "2025-06-18".into() },
            HttpEvent::Leave,
            HttpEvent::Stream(stream),
            HttpEvent::Close,
        ]
    }

    #[tokio::test]
    async fn transitions_follow_the_table() {
        let (_task, h) = parked();
        check_table::<HttpConnectionMachine>(&states(h.clone()), &events(h));
    }

    fn initializing(fallback: bool, protocol: Option<&str>, refused: Option<u16>) -> HttpConnection {
        HttpConnection::Initializing { fallback, session_id: None, protocol: protocol.map(String::from), refused }
    }

    #[test]
    fn the_handshake_is_not_ready_until_a_protocol_is_negotiated() {
        assert!(HttpConnectionMachine::step(&initializing(true, None, None), &HttpEvent::Initialized).is_none());
        assert!(HttpConnectionMachine::step(&initializing(true, Some("2025-06-18"), None), &HttpEvent::Initialized).is_some());
    }

    #[test]
    fn the_legacy_fallback_needs_a_refusal_and_a_server_kind_that_allows_it() {
        assert!(HttpConnectionMachine::step(&initializing(true, None, None), &HttpEvent::FallBack).is_none(), "nothing refused");
        assert!(HttpConnectionMachine::step(&initializing(false, None, Some(405)), &HttpEvent::FallBack).is_none(), "a declared Streamable server");
        assert!(matches!(HttpConnectionMachine::step(&initializing(true, None, Some(405)), &HttpEvent::FallBack), Some(HttpConnection::LegacySse)));
    }

    #[test]
    fn a_closed_connection_takes_no_session_and_cannot_resume() {
        let conn = Connection::new(false);
        conn.close();
        assert!(conn.is_closed());
        assert!(!conn.begin());
        assert!(!conn.resume("s", "2025-06-18"));
        conn.session_opened("s".into());
        assert_eq!(conn.headers(), (None, None));
    }

    #[test]
    fn a_half_done_handshake_is_not_a_session_to_resume() {
        let conn = Connection::new(false);
        assert!(conn.begin());
        conn.session_opened("s".into());
        assert_eq!(conn.headers(), (Some("s".into()), None), "the session id rides along");
        assert_eq!(conn.resumable(), None);
        assert!(!conn.may_stream());
        assert!(conn.negotiated("2025-06-18".into()));
        assert_eq!(conn.resumable(), None, "still not past the handshake");
        assert!(conn.initialized());
        assert_eq!(conn.resumable(), Some(("s".into(), "2025-06-18".into())));
    }

    #[test]
    fn a_ready_connection_cannot_begin_again_or_resume_another_session() {
        let conn = Connection::new(false);
        assert!(conn.resume("s", "2025-06-18"));
        assert!(!conn.begin());
        assert!(!conn.resume("t", "2025-06-18"));
        assert_eq!(conn.resumable(), Some(("s".into(), "2025-06-18".into())));
        conn.leave();
        assert_eq!(conn.headers(), (None, None));
        assert!(conn.begin(), "after leaving, `initialize` opens a new session");
    }

    #[test]
    fn the_legacy_fallback_that_fails_returns_the_connection_to_unconnected() {
        let conn = Connection::new(true);
        assert!(conn.begin());
        assert_eq!(conn.fall_back(), None, "nothing was refused");
        conn.refused(405);
        assert_eq!(conn.fall_back(), Some(405));
        assert_eq!(conn.fall_back(), None, "once");
        conn.legacy_failed();
        assert!(conn.begin());
    }

    /// A stream that starts while the connection closes is stopped, not leaked:
    /// whichever of the two comes first, no stream is left running.
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn a_stream_opened_while_the_connection_closes_never_outlives_it() {
        for _ in 0..200 {
            let conn = Arc::new(Connection::new(false));
            assert!(conn.resume("s", "2025-06-18"));
            let (task, handle) = parked();
            let barrier = Arc::new(tokio::sync::Barrier::new(2));
            let opener = {
                let (conn, barrier) = (conn.clone(), barrier.clone());
                tokio::spawn(async move {
                    barrier.wait().await;
                    conn.open_stream(handle);
                })
            };
            barrier.wait().await;
            conn.close();
            opener.await.unwrap();
            let ended = tokio::time::timeout(std::time::Duration::from_secs(2), task).await.expect("the stream was stopped");
            assert!(ended.unwrap_err().is_cancelled());
        }
    }
}
