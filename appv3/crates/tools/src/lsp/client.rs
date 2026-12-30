//! A stdio JSON-RPC LSP client.

use appv3_core::proctree::ProcessTree;
use serde_json::{json, Map, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::sync::{oneshot, Notify};
use tokio::task::JoinHandle;

pub type LspResult<T> = Result<T, String>;

/// `asyncio.Event` equivalent (set / clear / wait).
#[derive(Default)]
pub struct Event {
    flag: AtomicBool,
    notify: Notify,
}

impl Event {
    pub fn set(&self) {
        self.flag.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }
    pub fn clear(&self) {
        self.flag.store(false, Ordering::SeqCst);
    }
    pub fn is_set(&self) -> bool {
        self.flag.load(Ordering::SeqCst)
    }
    pub async fn wait(&self) {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if self.is_set() {
                return;
            }
            notified.await;
        }
    }
}

/// The `file://` address of a path, percent-quoted.
pub fn path_as_uri(p: &Path) -> String {
    file_uri(&p.to_string_lossy(), cfg!(windows))
}

/// `windows`: `C:\a` is `file:///C:/a` and `\\server\share\a` is
/// `file://server/share/a`, with or without the `\\?\` prefix.
fn file_uri(path: &str, windows: bool) -> String {
    if !windows {
        return format!("file://{}", quote_path(path));
    }
    let path = path.replace('\\', "/");
    let path = match path.strip_prefix("//?/") {
        Some(p) => p.strip_prefix("UNC/").map(|share| format!("//{share}")).unwrap_or_else(|| p.to_string()),
        None => path,
    };
    if let Some(share) = path.strip_prefix("//") {
        let (server, rest) = share.split_once('/').unwrap_or((share, ""));
        return format!("file://{}/{}", server.to_ascii_lowercase(), quote_path(rest));
    }
    match path.split_once(':') {
        Some((drive, rest)) if drive.len() == 1 => format!("file:///{}:{}", drive.to_ascii_uppercase(), quote_path(rest)),
        _ => format!("file:///{}", quote_path(&path)),
    }
}

fn quote_path(path: &str) -> String {
    let mut out = String::new();
    for b in path.as_bytes() {
        let c = *b as char;
        if c.is_ascii_alphanumeric() || "_.-~/".contains(c) {
            out.push(c);
        } else {
            out.push_str(&format!("%{:02X}", b));
        }
    }
    out
}

/// A server's address for a file, spelled as [`path_as_uri`] does: servers
/// answer with their own quoting (`file:///c%3A/a` for `file:///C:/a`), and
/// diagnostics are looked up by the address the document was opened with.
fn own_spelling(uri: &str, windows: bool) -> String {
    let decoded = uri.strip_prefix("file://").and_then(|rest| percent_encoding::percent_decode_str(rest).decode_utf8().ok());
    match decoded {
        // `/C:/a` is a drive; `server/share/a` a network path.
        Some(p) if windows => match p.strip_prefix('/') {
            Some(local) => file_uri(local, true),
            None => file_uri(&format!("//{p}"), true),
        },
        Some(p) if p.starts_with('/') => file_uri(&p, false),
        _ => uri.to_string(),
    }
}

#[derive(Default)]
struct Inner {
    id: i64,
    pending: HashMap<i64, oneshot::Sender<LspResult<Value>>>,
    latest: HashMap<String, Vec<Value>>,
    events: HashMap<String, Arc<Event>>,
    locks: HashMap<String, Arc<tokio::sync::Mutex<()>>>,
    open_docs: HashMap<String, i64>,
}

/// Where a language server's process is: not started (or stopped and
/// released), running, or exited on its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServerProcess {
    None,
    Running,
    Exited,
}

/// What moves a server process: [`LspClient::start`] and [`LspClient::stop`]
/// fill and empty the child slot, and the OS reports the exit.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcessEvent {
    Start,
    Exit,
    Stop,
}

/// The table for [`ServerProcess`] (`appv3/AGENTS.md` → State machines).
/// The state is never stored: [`LspClient::process`] reads it from the
/// child slot and the OS, and `start` asks this table before it spawns, so
/// a client never runs two servers.
pub struct ServerProcessMachine;

impl appv3_core::machine::Machine for ServerProcessMachine {
    const NAME: &'static str = "lsp server process";
    const TRANSITIONS: &'static [(&'static str, &'static str, &'static str)] = &[
        ("none", "start", "running"),
        ("running", "exit", "exited"),
        ("running", "stop", "none"),
        ("exited", "stop", "none"),
        // A start that failed is stopped too, to release what it opened.
        ("none", "stop", "none"),
    ];
    type State = ServerProcess;
    type Event = ProcessEvent;

    fn state_kind(s: &ServerProcess) -> &'static str {
        match s {
            ServerProcess::None => "none",
            ServerProcess::Running => "running",
            ServerProcess::Exited => "exited",
        }
    }

    fn event_kind(e: &ProcessEvent) -> &'static str {
        match e {
            ProcessEvent::Start => "start",
            ProcessEvent::Exit => "exit",
            ProcessEvent::Stop => "stop",
        }
    }

    fn step(s: &ServerProcess, e: &ProcessEvent) -> Option<ServerProcess> {
        Some(match (s, e) {
            (ServerProcess::None, ProcessEvent::Start) => ServerProcess::Running,
            (ServerProcess::Running, ProcessEvent::Exit) => ServerProcess::Exited,
            (_, ProcessEvent::Stop) => ServerProcess::None,
            _ => return None,
        })
    }
}

/// How long a server has to exit after the stop signal before it is killed.
const TERMINATE_GRACE: Duration = if cfg!(test) { Duration::from_millis(200) } else { Duration::from_secs(3) };

pub struct LspClient {
    pub command: Vec<String>,
    pub workspace_root: PathBuf,
    init_options: Option<Value>,
    env: Option<Vec<(String, String)>>,
    inner: Arc<Mutex<Inner>>,
    stdin: tokio::sync::Mutex<Option<ChildStdin>>,
    child: Mutex<Option<Child>>,
    /// The server's process group: stopping it also ends the helpers it started.
    tree: Mutex<Option<ProcessTree>>,
    read_task: Mutex<Option<JoinHandle<()>>>,
    last_used: Mutex<Instant>,
}

impl LspClient {
    pub fn new(command: Vec<String>, workspace_root: PathBuf, init_options: Option<Value>, env: Option<Vec<(String, String)>>) -> Self {
        Self {
            command,
            workspace_root,
            init_options,
            env,
            inner: Arc::new(Mutex::new(Inner::default())),
            stdin: tokio::sync::Mutex::new(None),
            child: Mutex::new(None),
            tree: Mutex::new(None),
            read_task: Mutex::new(None),
            last_used: Mutex::new(Instant::now()),
        }
    }

    pub fn last_used_at(&self) -> Instant {
        *self.last_used.lock().unwrap()
    }

    fn touch(&self) {
        *self.last_used.lock().unwrap() = Instant::now();
    }

    /// The server process, read from the one place that knows: the child
    /// slot and the OS. Every "is it alive?" question is a match on this.
    pub fn process(&self) -> ServerProcess {
        match self.child.lock().unwrap().as_mut().map(|c| c.try_wait()) {
            None => ServerProcess::None,
            Some(Ok(None)) => ServerProcess::Running,
            Some(_) => ServerProcess::Exited,
        }
    }

    /// `self.process is not None`.
    pub fn has_process(&self) -> bool {
        self.process() != ServerProcess::None
    }

    /// `self.process and self.process.returncode is None`.
    pub fn is_running(&self) -> bool {
        self.process() == ServerProcess::Running
    }

    /// `self.process and self.process.returncode is not None`.
    pub fn process_died(&self) -> bool {
        self.process() == ServerProcess::Exited
    }

    pub async fn start(&self) -> LspResult<()> {
        use appv3_core::machine::Machine;
        let now = self.process();
        if ServerProcessMachine::step(&now, &ProcessEvent::Start).is_none() {
            tracing::warn!(machine = ServerProcessMachine::NAME, from = ServerProcessMachine::state_kind(&now), event = "start", "illegal_transition");
            return Err("the language server was already started".into());
        }
        tracing::info!("Starting LSP server: {} in {}", py_list_repr(&self.command), self.workspace_root.display());
        let mut cmd = tokio::process::Command::new(&self.command[0]);
        appv3_core::proctree::configure(&mut cmd);
        cmd.args(&self.command[1..]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).current_dir(&self.workspace_root).kill_on_drop(true);
        if let Some(env) = &self.env {
            cmd.env_clear();
            cmd.envs(env.iter().cloned());
            cmd.env(appv3_core::auth::AGENT_MARKER_ENV, "1");
        }
        let mut child = cmd.spawn().map_err(|e| crate::lsp::py_os_error(&e, &self.command[0]))?;
        *self.tree.lock().unwrap() = Some(ProcessTree::attach(&child));
        let stdout = child.stdout.take();
        *self.stdin.lock().await = child.stdin.take();
        *self.child.lock().unwrap() = Some(child);
        if let Some(stdout) = stdout {
            let inner = self.inner.clone();
            *self.read_task.lock().unwrap() = Some(tokio::spawn(read_loop(stdout, inner)));
        }
        self.touch();
        if let Err(e) = self.initialize().await {
            tracing::warn!("Failed to initialize LSP server {}: {}", py_list_repr(&self.command), e);
            return Err(e);
        }
        Ok(())
    }

    async fn initialize(&self) -> LspResult<()> {
        let root_uri = path_as_uri(&self.workspace_root);
        let name = self.workspace_root.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let mut params = json!({
            "processId": std::process::id(),
            "rootPath": self.workspace_root.to_string_lossy(),
            "rootUri": root_uri,
            "workspaceFolders": [{"uri": root_uri, "name": name}],
            "capabilities": {
                "workspace": {"workspaceFolders": true},
                "textDocument": {
                    "publishDiagnostics": {
                        "relatedInformation": true,
                        "versionSupport": false,
                        "tagSupport": {"valueSet": [1, 2]},
                        "codeDescriptionSupport": true,
                        "dataSupport": true,
                    },
                    "documentSymbol": {"hierarchicalDocumentSymbolSupport": true},
                },
            },
        });
        if let Some(opts) = &self.init_options {
            if appv3_core::pyjson::truthy(opts) {
                params["initializationOptions"] = opts.clone();
            }
        }
        self.send_request("initialize", Some(params)).await?;
        self.send_message(&json!({"jsonrpc": "2.0", "method": "initialized", "params": {}})).await
    }

    /// Clear stale diagnostics for *uri* and return a fresh event.
    pub fn reset_diagnostics(&self, uri: &str) -> Arc<Event> {
        let mut g = self.inner.lock().unwrap();
        g.latest.remove(uri);
        let ev = Arc::new(Event::default());
        g.events.insert(uri.to_string(), ev.clone());
        ev
    }

    pub fn get_diagnostics(&self, uri: &str) -> Vec<Value> {
        self.inner.lock().unwrap().latest.get(uri).cloned().unwrap_or_default()
    }

    pub fn diagnostics_lock(&self, uri: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.inner.lock().unwrap().locks.entry(uri.to_string()).or_default().clone()
    }

    pub async fn open_or_update_document(&self, uri: &str, language_id: &str, text: &str) -> LspResult<()> {
        let existing = {
            let mut g = self.inner.lock().unwrap();
            match g.open_docs.get(uri).copied() {
                Some(v) => {
                    g.open_docs.insert(uri.to_string(), v + 1);
                    Some(v + 1)
                }
                None => {
                    g.open_docs.insert(uri.to_string(), 1);
                    None
                }
            }
        };
        let msg = match existing {
            Some(version) => json!({
                "jsonrpc": "2.0",
                "method": "textDocument/didChange",
                "params": {"textDocument": {"uri": uri, "version": version}, "contentChanges": [{"text": text}]},
            }),
            None => json!({
                "jsonrpc": "2.0",
                "method": "textDocument/didOpen",
                "params": {"textDocument": {"uri": uri, "languageId": language_id, "version": 1, "text": text}},
            }),
        };
        self.send_message(&msg).await
    }

    pub async fn close_document(&self, uri: &str) -> LspResult<()> {
        if self.inner.lock().unwrap().open_docs.remove(uri).is_none() {
            return Ok(());
        }
        self.send_message(&json!({"jsonrpc": "2.0", "method": "textDocument/didClose", "params": {"textDocument": {"uri": uri}}})).await
    }

    pub async fn send_message(&self, msg: &Value) -> LspResult<()> {
        let mut guard = self.stdin.lock().await;
        let Some(stdin) = guard.as_mut().filter(|_| self.has_process()) else {
            return Err("LSP server not running".into());
        };
        let body = serde_json::to_vec(msg).map_err(|e| e.to_string())?;
        let mut frame = format!("Content-Length: {}\r\n\r\n", body.len()).into_bytes();
        frame.extend_from_slice(&body);
        stdin.write_all(&frame).await.map_err(|e| py_io_error(&e))?;
        stdin.flush().await.map_err(|e| py_io_error(&e))?;
        drop(guard);
        self.touch();
        Ok(())
    }

    pub async fn send_request(&self, method: &str, params: Option<Value>) -> LspResult<Value> {
        let (tx, rx) = oneshot::channel();
        let req_id = {
            let mut g = self.inner.lock().unwrap();
            g.id += 1;
            let id = g.id;
            g.pending.insert(id, tx);
            id
        };
        struct Pending(Arc<Mutex<Inner>>, i64);
        impl Drop for Pending {
            fn drop(&mut self) {
                self.0.lock().unwrap().pending.remove(&self.1);
            }
        }
        let _guard = Pending(self.inner.clone(), req_id);
        let mut msg = Map::new();
        msg.insert("jsonrpc".into(), json!("2.0"));
        msg.insert("id".into(), json!(req_id));
        msg.insert("method".into(), json!(method));
        if let Some(p) = params {
            msg.insert("params".into(), p);
        }
        self.send_message(&Value::Object(msg)).await?;
        match rx.await {
            Ok(r) => r,
            Err(_) => Err("LSP server stopped".into()),
        }
    }

    pub async fn stop(&self) {
        let read_task = self.read_task.lock().unwrap().take();
        if self.has_process() {
            if self.is_running() {
                let graceful = async {
                    match tokio::time::timeout(Duration::from_secs(1), self.send_request("shutdown", None)).await {
                        Ok(Ok(_)) => {}
                        Ok(Err(e)) => return Err(e),
                        Err(_) => return Err("TimeoutError()".into()),
                    }
                    self.send_message(&json!({"jsonrpc": "2.0", "method": "exit", "params": {}})).await
                };
                if let Err(e) = graceful.await {
                    tracing::debug!("lsp_graceful_shutdown_failed error={}", e);
                }
            }
            let child = self.child.lock().unwrap().take();
            let tree = self.tree.lock().unwrap().take();
            if let Some(mut child) = child {
                // The whole group, even when the server itself already exited:
                // its helpers may not have. A server that ignores the signal
                // is killed after the grace period, not waited on.
                match tree {
                    Some(tree) => tree.terminate(&mut child, TERMINATE_GRACE).await,
                    None => {
                        let _ = child.kill().await;
                    }
                }
            }
            *self.stdin.lock().await = None;
        }
        if let Some(t) = read_task {
            t.abort();
            let _ = t.await;
        }
        let mut g = self.inner.lock().unwrap();
        for (_, tx) in g.pending.drain() {
            let _ = tx.send(Err("LSP server stopped".into()));
        }
        for ev in g.events.values() {
            ev.set();
        }
        g.locks.clear();
    }
}

impl Drop for LspClient {
    /// `kill_on_drop` ends only the server; a client dropped without
    /// [`LspClient::stop`] ends its helpers too.
    fn drop(&mut self) {
        if let Some(tree) = self.tree.get_mut().ok().and_then(|t| t.take()) {
            tree.kill();
        }
    }
}

fn py_io_error(e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::BrokenPipe => "[Errno 32] Broken pipe".into(),
        std::io::ErrorKind::ConnectionReset => "Connection lost".into(),
        _ => e.to_string(),
    }
}

/// Python `repr(list[str])`.
pub fn py_list_repr(items: &[String]) -> String {
    format!("[{}]", items.iter().map(|s| crate::py_repr_str(s)).collect::<Vec<_>>().join(", "))
}

/// The most one message may carry. A header claiming more is a broken or
/// hostile server, not a document: it is refused before any buffer is made.
const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;

/// The next message body, or `None` at the end of the stream.
async fn read_frame<R: tokio::io::AsyncBufRead + Unpin>(reader: &mut R) -> Result<Option<Vec<u8>>, String> {
    loop {
        let mut content_length: Option<usize> = None;
        loop {
            let mut line = Vec::new();
            let n = reader.read_until(b'\n', &mut line).await.map_err(|e| e.to_string())?;
            if n == 0 {
                return Ok(None);
            }
            let s = String::from_utf8_lossy(&line);
            let s = s.trim();
            if s.is_empty() {
                break;
            }
            if let Some((k, v)) = s.split_once(':') {
                if k.trim().to_lowercase() == "content-length" {
                    content_length = Some(v.trim().parse::<usize>().map_err(|_| format!("invalid literal for int() with base 10: {}", crate::py_repr_str(v.trim())))?);
                }
            }
        }
        let Some(len) = content_length else { continue };
        if len > MAX_FRAME_BYTES {
            return Err(format!("message too long ({len} bytes)"));
        }
        let mut body = vec![0u8; len];
        if reader.read_exact(&mut body).await.is_err() {
            tracing::debug!("LspClient stdout EOF or incomplete read");
            return Ok(None);
        }
        if body.is_empty() {
            return Ok(None);
        }
        return Ok(Some(body));
    }
}

async fn read_loop(stdout: ChildStdout, inner: Arc<Mutex<Inner>>) {
    let mut reader = BufReader::new(stdout);
    let res: Result<(), String> = async {
        while let Some(body) = read_frame(&mut reader).await? {
            let message: Value = serde_json::from_slice(&body).map_err(|e| e.to_string())?;
            handle_message(&inner, message)?;
        }
        Ok(())
    }
    .await;
    if let Err(e) = res {
        tracing::error!("Error in LspClient read loop: {}", e);
    }
    let mut g = inner.lock().unwrap();
    for (_, tx) in g.pending.drain() {
        let _ = tx.send(Err("LSP server stopped".into()));
    }
    for ev in g.events.values() {
        ev.set();
    }
}

fn as_req_id(v: &Value) -> Option<i64> {
    match v {
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64)),
        Value::Bool(b) => Some(*b as i64),
        _ => None,
    }
}

fn handle_message(inner: &Arc<Mutex<Inner>>, message: Value) -> Result<(), String> {
    let Value::Object(m) = message else {
        return Err("argument of type is not iterable".into());
    };
    if m.contains_key("id") && !m.contains_key("method") {
        let Some(id) = as_req_id(&m["id"]) else {
            return Ok(());
        };
        let tx = inner.lock().unwrap().pending.remove(&id);
        if let Some(tx) = tx {
            if let Some(err) = m.get("error") {
                let Value::Object(e) = err else {
                    return Err("'error' object has no attribute 'get'".into());
                };
                let msg = match e.get("message") {
                    Some(Value::String(s)) => s.clone(),
                    Some(other) => crate::lsp::py_str(other),
                    None => "LSP error".into(),
                };
                let _ = tx.send(Err(msg));
            } else {
                let _ = tx.send(Ok(m.get("result").cloned().unwrap_or(Value::Null)));
            }
        }
    } else if let Some(method) = m.get("method") {
        if method.as_str() == Some("textDocument/publishDiagnostics") {
            let empty = Value::Object(Map::new());
            let params = m.get("params").unwrap_or(&empty);
            let Value::Object(p) = params else {
                return Err("'params' object has no attribute 'get'".into());
            };
            if let Some(Value::String(uri)) = p.get("uri").filter(|u| appv3_core::pyjson::truthy(u)) {
                let diags = match p.get("diagnostics") {
                    Some(Value::Array(a)) => a.clone(),
                    _ => vec![],
                };
                let uri = own_spelling(uri, cfg!(windows));
                let mut g = inner.lock().unwrap();
                g.latest.insert(uri.clone(), diags);
                if let Some(ev) = g.events.get(&uri) {
                    ev.set();
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod uri_tests {
    use super::*;

    #[test]
    fn a_posix_path_is_quoted_after_the_scheme() {
        assert_eq!(file_uri("/home/me/a b/é:x.ts", false), "file:///home/me/a%20b/%C3%A9%3Ax.ts");
        assert_eq!(file_uri("/a\\b", false), "file:///a%5Cb");
    }

    #[test]
    fn windows_drive_and_network_paths_are_valid_addresses() {
        for (path, uri) in [
            (r"C:\project\a.ts", "file:///C:/project/a.ts"),
            (r"c:\my project\é#.ts", "file:///C:/my%20project/%C3%A9%23.ts"),
            (r"\\?\C:\project\a.ts", "file:///C:/project/a.ts"),
            (r"\\Server\share\a b.ts", "file://server/share/a%20b.ts"),
            (r"\\?\UNC\server\share\a.ts", "file://server/share/a.ts"),
        ] {
            assert_eq!(file_uri(path, true), uri, "{path}");
            assert_eq!(own_spelling(uri, true), uri, "{path}");
        }
    }

    #[test]
    fn an_address_a_server_spells_its_own_way_is_the_same_file() {
        for theirs in ["file:///c%3A/project/a%20b.ts", "file:///c:/project/a%20b.ts", "file:///C:/project/a b.ts"] {
            assert_eq!(own_spelling(theirs, true), "file:///C:/project/a%20b.ts", "{theirs}");
        }
        assert_eq!(own_spelling("file:///home/me/%28x%29@1.ts", false), file_uri("/home/me/(x)@1.ts", false));
        assert_eq!(own_spelling("untitled:one", false), "untitled:one");
    }

    #[test]
    fn diagnostics_are_found_by_the_address_the_document_was_opened_with() {
        let path = if cfg!(windows) { r"C:\project\(a).ts" } else { "/project/(a).ts" };
        let theirs = if cfg!(windows) { "file:///c%3A/project/(a).ts" } else { "file:///project/(a).ts" };
        let inner = Arc::new(Mutex::new(Inner::default()));
        handle_message(&inner, json!({"method": "textDocument/publishDiagnostics", "params": {"uri": theirs, "diagnostics": [{"message": "m"}]}})).unwrap();
        assert_eq!(inner.lock().unwrap().latest[&path_as_uri(Path::new(path))].len(), 1);
    }
}

#[cfg(test)]
mod process_tests {
    use super::*;
    use appv3_core::machine::{check_table, Machine};

    #[test]
    fn step_allows_exactly_the_table() {
        check_table::<ServerProcessMachine>(&[ServerProcess::None, ServerProcess::Running, ServerProcess::Exited], &[ProcessEvent::Start, ProcessEvent::Exit, ProcessEvent::Stop]);
    }

    #[test]
    fn a_client_never_starts_a_second_server() {
        assert_eq!(ServerProcessMachine::step(&ServerProcess::Running, &ProcessEvent::Start), None);
        assert_eq!(ServerProcessMachine::step(&ServerProcess::Exited, &ProcessEvent::Start), None);
    }

    /// A server that ignores the polite stop must not hold `stop` for ever.
    #[cfg(unix)]
    #[tokio::test]
    async fn stop_kills_a_server_that_ignores_the_stop_signal() {
        let client = LspClient::new(vec!["sh".into()], std::env::temp_dir(), None, None);
        let mut cmd = tokio::process::Command::new("sh");
        cmd.args(["-c", "trap '' TERM; exec sleep 30"]);
        appv3_core::proctree::configure(&mut cmd);
        let child = cmd.spawn().unwrap();
        *client.tree.lock().unwrap() = Some(ProcessTree::attach(&child));
        *client.child.lock().unwrap() = Some(child);
        // Let the shell install its trap before the signal comes.
        tokio::time::sleep(Duration::from_millis(300)).await;
        tokio::time::timeout(Duration::from_secs(5), client.stop()).await.expect("stop returned");
        assert!(client.child.lock().unwrap().is_none());
    }

    /// A server that starts helpers (a node wrapper, a worker pool) must not
    /// leave them running once it is stopped.
    #[cfg(unix)]
    #[tokio::test]
    async fn stop_kills_the_processes_the_server_started() {
        let dir = tempfile::tempdir().unwrap();
        let pidfile = dir.path().join("helper.pid");
        let script = format!("sleep 60 >/dev/null 2>&1 </dev/null & echo $! > '{}'; exec cat >/dev/null", pidfile.display());
        let client = LspClient::new(vec!["sh".into(), "-c".into(), script], dir.path().to_path_buf(), None, None);
        // The fake server never answers `initialize`; only its process matters.
        let _ = tokio::time::timeout(Duration::from_millis(500), client.start()).await;
        let mut helper = None;
        for _ in 0..100 {
            if let Some(p) = std::fs::read_to_string(&pidfile).ok().and_then(|s| s.trim().parse::<i32>().ok()) {
                helper = Some(p);
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let helper = nix::unistd::Pid::from_raw(helper.expect("helper started"));
        tokio::time::timeout(Duration::from_secs(10), client.stop()).await.expect("stop returned");
        let mut alive = true;
        for _ in 0..50 {
            // An orphan that PID 1 has not reaped yet is a zombie: dead.
            let zombie = std::fs::read_to_string(format!("/proc/{helper}/stat")).ok().and_then(|s| s.rsplit_once(") ").map(|(_, rest)| rest.starts_with('Z'))).unwrap_or(false);
            alive = nix::sys::signal::kill(helper, None).is_ok() && !zombie;
            if !alive {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let _ = nix::sys::signal::kill(helper, nix::sys::signal::Signal::SIGKILL);
        assert!(!alive, "helper {helper} outlived its stopped server");
    }

    #[tokio::test]
    async fn a_frame_longer_than_the_cap_is_refused_before_it_is_read() {
        let wire = format!("Content-Length: {}\r\n\r\n", MAX_FRAME_BYTES + 1);
        let mut reader = BufReader::new(wire.as_bytes());
        let err = read_frame(&mut reader).await.unwrap_err();
        assert!(err.contains("too long"), "{err}");
    }

    #[tokio::test]
    async fn a_frame_is_read_whole_and_the_end_of_input_is_not_an_error() {
        let wire = b"Content-Type: x\r\nContent-Length: 2\r\n\r\n{}";
        let mut reader = BufReader::new(&wire[..]);
        assert_eq!(read_frame(&mut reader).await.unwrap(), Some(b"{}".to_vec()));
        assert_eq!(read_frame(&mut reader).await.unwrap(), None);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn start_refuses_a_client_whose_server_already_ran() {
        // A child that has exited: the slot is filled, so start must refuse.
        let client = LspClient::new(vec!["true".into()], std::env::temp_dir(), None, None);
        let mut child = tokio::process::Command::new("true").spawn().unwrap();
        let _ = child.wait().await;
        *client.child.lock().unwrap() = Some(child);
        assert_eq!(client.process(), ServerProcess::Exited);
        assert!(client.start().await.unwrap_err().contains("already started"));
    }
}
