//! Runtime-agnostic native functions behind the `openagentd` plugin API.
//!
//! Both QuickJS (`appv3-jsplugin`) and Luau (`appv3-luauplugin`) call into
//! [`sync_call`] and [`async_call`] through a [`HostState`] on the plugin's
//! worker thread.

use crate::sandbox::{self, Access, Denied, Policy};
use serde_json::{json, Map, Value};
use std::cell::{Cell, OnceCell, RefCell};
use std::collections::HashMap;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// A plugin's `fetch` reads at most this much of a response; more is an error.
const MAX_FETCH_BODY: usize = 64 * 1024 * 1024;
/// A `fetch` without its own `timeoutMs` gives up after this long.
const DEFAULT_FETCH_TIMEOUT: Duration = Duration::from_secs(120);
/// A `run` keeps this much of each of stdout and stderr; the rest is dropped.
const MAX_RUN_OUTPUT: usize = 16 * 1024 * 1024;
/// A `run` without its own `timeoutMs` is stopped after this long.
const DEFAULT_RUN_TIMEOUT: Duration = Duration::from_secs(600);

/// A synchronous JSON → JSON function other crates expose to plugins
/// (`native(name, arg)`).
pub type NativeFn = Arc<dyn Fn(Value) -> Result<Value, String> + Send + Sync>;
/// A Rust closure handed to one plugin call (`{"$oadCallback": id}` in the args).
pub type CallbackFn = Arc<dyn Fn(Vec<Value>) -> Value + Send + Sync>;

/// How many times this process read the system's root certificates.
static NATIVE_ROOT_LOADS: AtomicUsize = AtomicUsize::new(0);

/// The system's root certificates, read once per process: on macOS that
/// reads the keychain and takes seconds, and every plugin's client needs
/// them. A client given these trusts exactly what reqwest's own native
/// roots would: the same certificates, without those rustls cannot parse,
/// which reqwest skips too.
fn native_roots() -> &'static [reqwest::Certificate] {
    static ROOTS: OnceLock<Vec<reqwest::Certificate>> = OnceLock::new();
    ROOTS.get_or_init(|| {
        NATIVE_ROOT_LOADS.fetch_add(1, Ordering::Relaxed);
        let mut probe = rustls::RootCertStore::empty();
        rustls_native_certs::load_native_certs()
            .certs
            .into_iter()
            .filter(|cert| probe.add(cert.clone()).is_ok())
            .filter_map(|cert| reqwest::Certificate::from_der(&cert).ok())
            .collect()
    })
}

fn natives() -> &'static Mutex<HashMap<String, NativeFn>> {
    static N: OnceLock<Mutex<HashMap<String, NativeFn>>> = OnceLock::new();
    N.get_or_init(Default::default)
}

/// Register (or replace) a native function callable from plugins.
pub fn register_native(name: &str, f: NativeFn) {
    natives().lock().unwrap().insert(name.to_string(), f);
}

fn callbacks() -> &'static Mutex<HashMap<u64, CallbackFn>> {
    static C: OnceLock<Mutex<HashMap<u64, CallbackFn>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// A registered callback; unregistered on drop. `marker()` is the JSON value
/// to place in a call's arguments — the runtime receives a callable function.
pub struct Callback(u64);

impl Callback {
    pub fn new(f: CallbackFn) -> Self {
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
        let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        callbacks().lock().unwrap().insert(id, f);
        Callback(id)
    }
    pub fn marker(&self) -> Value {
        json!({"$oadCallback": self.0})
    }
}

impl Drop for Callback {
    fn drop(&mut self) {
        callbacks().lock().unwrap().remove(&self.0);
    }
}

#[derive(Debug, Clone)]
pub struct NativeError {
    pub name: &'static str,
    pub message: String,
    pub props: Value,
}

impl NativeError {
    pub fn new(name: &'static str, message: impl Into<String>) -> Self {
        Self { name, message: message.into(), props: json!({}) }
    }
    pub fn error(message: impl Into<String>) -> Self {
        Self::new("Error", message)
    }
    pub fn type_error(message: impl Into<String>) -> Self {
        Self::new("TypeError", message)
    }
}

impl From<Denied> for NativeError {
    fn from(d: Denied) -> Self {
        Self { name: "PermissionError", message: d.message, props: json!({"permission": d.permission, "target": d.target}) }
    }
}

pub type NResult = Result<Value, NativeError>;

pub fn envelope(r: NResult) -> String {
    match r {
        Ok(v) => format!("{{\"ok\":{}}}", serde_json::to_string(&v).unwrap_or_else(|_| "null".into())),
        Err(e) => json!({"err": {"name": e.name, "message": e.message, "props": e.props}}).to_string(),
    }
}

/// Per-runtime state (lives on the plugin's thread).
pub struct HostState {
    pub plugin: String,
    /// What a plugin bundle's code may do; `None` = unrestricted (v1 plugins).
    policy: Option<Policy>,
    /// Built on first `fetch`: most plugins (tool hooks) never make a request.
    client: OnceCell<reqwest::Client>,
    next_id: Cell<u64>,
    servers: RefCell<HashMap<u64, Rc<tokio::net::TcpListener>>>,
    conns: RefCell<HashMap<u64, tokio::net::TcpStream>>,
    /// Calls the plugin's code can cancel (`signal` in `fetch`, `sleep` and
    /// `subprocess.run`), by the id it gave the call.
    ops: RefCell<HashMap<u64, Rc<tokio::sync::Notify>>>,
    pub regexes: RefCell<crate::re::Regexes>,
}

impl HostState {
    pub fn new(plugin: &str, policy: Option<Policy>) -> Rc<Self> {
        Rc::new(Self {
            plugin: plugin.to_string(),
            policy,
            client: OnceCell::new(),
            next_id: Cell::new(1),
            servers: RefCell::default(),
            conns: RefCell::default(),
            ops: RefCell::default(),
            regexes: RefCell::default(),
        })
    }
    fn id(&self) -> u64 {
        let id = self.next_id.get();
        self.next_id.set(id + 1);
        id
    }
    /// Wakes when the plugin cancels the call `arg` names (`opId`); `None` for
    /// a call that cannot be cancelled. A cancel that came first is kept.
    fn stop_of(&self, arg: &Value) -> Option<Rc<tokio::sync::Notify>> {
        let id = arg.get("opId")?.as_u64()?;
        Some(self.ops.borrow_mut().entry(id).or_default().clone())
    }
    fn client(&self) -> &reqwest::Client {
        self.client.get_or_init(|| {
            let mut b = reqwest::Client::builder().pool_idle_timeout(Duration::from_secs(90));
            // With none readable, reqwest reads them itself and says why it failed.
            let roots = native_roots();
            if !roots.is_empty() {
                b = b.tls_built_in_native_certs(false);
                for cert in roots {
                    b = b.add_root_certificate(cert.clone());
                }
            }
            if let Some(p) = &self.policy {
                b = b.redirect(p.redirect_policy());
            }
            b.build().expect("reqwest client")
        })
    }
    /// The module has been evaluated: its default export declares provider `id`.
    pub fn declare_provider(&self, id: &str) {
        if let Some(p) = &self.policy {
            p.declare_provider(id);
        }
    }
    /// The path a file-system native works on: `raw` itself, or for a
    /// bundle the checked path with symbolic links resolved.
    fn fs_path(&self, raw: &str, access: Access) -> Result<PathBuf, NativeError> {
        match &self.policy {
            Some(p) => Ok(p.fs_path(raw, access)?),
            None => Ok(PathBuf::from(raw)),
        }
    }
}

fn s<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(|x| x.as_str()).unwrap_or("")
}

fn bytes_arg(v: &Value) -> Result<Vec<u8>, NativeError> {
    if let Some(h) = v.get("hex").and_then(|x| x.as_str()) {
        return hex::decode(h).map_err(|e| NativeError::type_error(e.to_string()));
    }
    Ok(s(v, "text").as_bytes().to_vec())
}

pub fn sync_call(st: &HostState, name: &str, arg: Value) -> NResult {
    use base64::Engine;
    match name {
        "platform" => Ok(json!(match std::env::consts::OS {
            "macos" => "macos",
            "windows" => "windows",
            "linux" => "linux",
            other => other,
        })),
        "version" => Ok(json!(appv3_core::VERSION)),
        "cancelOp" => {
            if let Some(stop) = st.stop_of(&json!({ "opId": arg.get("id") })) {
                stop.notify_one();
            }
            Ok(Value::Null)
        }
        "randomHex" => {
            let n = arg.get("n").and_then(|x| x.as_u64()).unwrap_or(0) as usize;
            if n > 1 << 20 {
                return Err(NativeError::new("RangeError", "randomBytes: too many bytes requested"));
            }
            let mut b = vec![0u8; n];
            rand::fill(&mut b[..]);
            Ok(json!(hex::encode(b)))
        }
        "uuid" => Ok(json!(if arg.get("version").and_then(|x| x.as_i64()) == Some(7) { uuid::Uuid::now_v7() } else { uuid::Uuid::new_v4() }.to_string())),
        "sha256" => {
            use sha2::Digest;
            Ok(json!(hex::encode(sha2::Sha256::digest(bytes_arg(&arg)?))))
        }
        "base64Encode" => {
            let b = bytes_arg(&arg)?;
            let url = arg.get("url").and_then(|x| x.as_bool()).unwrap_or(false);
            let pad = arg.get("pad").and_then(|x| x.as_bool()).unwrap_or(!url);
            use base64::engine::general_purpose as gp;
            let out = match (url, pad) {
                (true, true) => gp::URL_SAFE.encode(b),
                (true, false) => gp::URL_SAFE_NO_PAD.encode(b),
                (false, true) => gp::STANDARD.encode(b),
                (false, false) => gp::STANDARD_NO_PAD.encode(b),
            };
            Ok(json!(out))
        }
        "base64Decode" => {
            let text = s(&arg, "text").trim_end_matches('=');
            let url = arg.get("url").and_then(|x| x.as_bool()).unwrap_or(false);
            use base64::engine::general_purpose as gp;
            let r = if url { gp::URL_SAFE_NO_PAD.decode(text) } else { gp::STANDARD_NO_PAD.decode(text) };
            r.map(|b| json!(hex::encode(b))).map_err(|e| NativeError::type_error(e.to_string()))
        }
        "utf8Encode" => Ok(json!(hex::encode(s(&arg, "text").as_bytes()))),
        "utf8Decode" => Ok(json!(String::from_utf8_lossy(&bytes_arg(&arg)?).into_owned())),
        "envGet" => {
            let name = s(&arg, "name");
            if let Some(p) = &st.policy {
                p.check_env(name)?;
            }
            Ok(appv3_core::env::os_environ(name).map(Value::String).unwrap_or(Value::Null))
        }
        "envAll" => {
            let mut m = Map::new();
            let mut names: Vec<String> = std::env::vars_os().filter_map(|(k, _)| k.into_string().ok()).collect();
            names.sort();
            for k in names {
                if st.policy.as_ref().is_some_and(|p| !p.env_allowed(&k)) {
                    continue;
                }
                if let Some(v) = appv3_core::env::os_environ(&k) {
                    m.insert(k, json!(v));
                }
            }
            Ok(Value::Object(m))
        }
        "which" => {
            let name = s(&arg, "name");
            if let Some(p) = &st.policy {
                p.check_which(name)?;
            }
            Ok(which(name).map(|p| json!(p.to_string_lossy())).unwrap_or(Value::Null))
        }
        "tokenPath" => {
            let component = sandbox::plain_component;
            let provider = s(&arg, "provider");
            if let Some(p) = &st.policy {
                p.check_provider(provider)?;
            }
            if !component(provider) {
                return Err(NativeError::error("Invalid provider token directory"));
            }
            let mut dir = appv3_core::settings().cache_dir.join("provider-plugins").join(provider);
            let file = s(&arg, "file");
            if let Some(id) = arg.get("credentialId").and_then(|c| c.as_str()) {
                if !component(id) || !component(file) {
                    return Err(NativeError::error("Account token paths require plain directory and file names"));
                }
                dir = dir.join(id);
            }
            std::fs::create_dir_all(&dir).map_err(|e| NativeError::error(e.to_string()))?;
            Ok(json!(dir.join(file.replace('/', "_")).to_string_lossy()))
        }
        "readText" => {
            let path = st.fs_path(s(&arg, "path"), Access::Read)?;
            Ok(std::fs::read_to_string(path).map(Value::String).unwrap_or(Value::Null))
        }
        "writeText" => {
            let path = st.fs_path(s(&arg, "path"), Access::Write)?;
            std::fs::write(path, s(&arg, "text")).map(|_| Value::Null).map_err(|e| NativeError::error(e.to_string()))
        }
        "exists" => Ok(json!(st.fs_path(s(&arg, "path"), Access::Read)?.exists())),
        "remove" => match std::fs::remove_file(st.fs_path(s(&arg, "path"), Access::Remove)?) {
            Ok(()) => Ok(json!(true)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!(false)),
            Err(e) => Err(NativeError::error(e.to_string())),
        },
        "mkdir" => {
            let path = st.fs_path(s(&arg, "path"), Access::Create)?;
            std::fs::create_dir_all(path).map(|_| Value::Null).map_err(|e| NativeError::error(e.to_string()))
        }
        "bundle" => Ok(st.policy.as_ref().map(Policy::bundle_info).unwrap_or(Value::Null)),
        "wsRead" | "wsWrite" | "wsExists" => workspace_file(st, name, &arg),
        // Only a bundle has settings; its own, by the name the host loaded it under.
        "settings" => Ok(if st.policy.is_some() { sandbox::settings_of(&st.plugin) } else { Value::Null }),
        "uiEmit" => {
            if st.policy.is_some() {
                let panel = s(&arg, "panel").to_string();
                let event = s(&arg, "event").to_string();
                let payload = arg.get("payload").cloned().unwrap_or(Value::Null);
                if !panel.is_empty() && !event.is_empty() {
                    sandbox::dispatch_ui(&st.plugin, sandbox::UiAction::Emit { panel, event, payload });
                }
            }
            Ok(Value::Null)
        }
        "uiSetStatus" => {
            if st.policy.is_some() {
                let id = s(&arg, "id").to_string();
                if !id.is_empty() {
                    let label = arg.get("label").and_then(Value::as_str).map(String::from);
                    let tone = arg.get("tone").and_then(Value::as_str).map(String::from);
                    let tooltip = arg.get("tooltip").and_then(Value::as_str).map(String::from);
                    sandbox::dispatch_ui(&st.plugin, sandbox::UiAction::SetStatus { id, label, tone, tooltip });
                }
            }
            Ok(Value::Null)
        }
        "uiSetTheme" => {
            if st.policy.is_some() {
                let theme = match arg.get("theme") {
                    Some(Value::Object(_)) => arg.get("theme").cloned(),
                    _ => None,
                };
                sandbox::dispatch_ui(&st.plugin, sandbox::UiAction::SetTheme { theme });
            }
            Ok(Value::Null)
        }
        "pyJsonDumps" => Ok(json!(appv3_core::pyjson::dumps(arg.get("value").unwrap_or(&Value::Null)))),
        "reCompile" => st.regexes.borrow_mut().compile(s(&arg, "pattern"), s(&arg, "flags")).map_err(|e| NativeError::new("SyntaxError", e)),
        "parseIso" => Ok(parse_iso_ts(arg.get("text").and_then(|x| x.as_str())).map(|t| json!(t)).unwrap_or(Value::Null)),
        "parseQuery" => {
            let mut m = Map::new();
            for (k, v) in parse_qs(s(&arg, "text")) {
                m.entry(k).or_insert_with(|| json!([])).as_array_mut().unwrap().push(json!(v));
            }
            Ok(Value::Object(m))
        }
        "urlQuery" => Ok(json!(url_query(s(&arg, "text")))),
        "close" => {
            let id = arg.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
            Ok(json!(st.servers.borrow_mut().remove(&id).is_some()))
        }
        "callback" => {
            let id = arg.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
            let f = callbacks().lock().unwrap().get(&id).cloned();
            match f {
                Some(f) => Ok(f(arg.get("args").and_then(|a| a.as_array()).cloned().unwrap_or_default())),
                None => Err(NativeError::error("callback is no longer valid")),
            }
        }
        "native" => {
            let n = s(&arg, "name").to_string();
            let mut a = arg.get("arg").cloned().unwrap_or(Value::Null);
            if let Some(p) = &st.policy {
                p.check_native(&n, &a)?;
                p.tag_native_arg(&mut a);
            }
            let f = natives().lock().unwrap().get(&n).cloned();
            match f {
                Some(f) => f(a).map_err(NativeError::error),
                None => Err(NativeError::type_error(format!("native function '{n}' is not available"))),
            }
        }
        other => Err(NativeError::type_error(format!("unknown native '{other}'"))),
    }
}

pub async fn async_call(st: Rc<HostState>, name: &str, arg: Value) -> NResult {
    let result = async_native(&st, name, &arg).await;
    if let Some(id) = arg.get("opId").and_then(Value::as_u64) {
        st.ops.borrow_mut().remove(&id);
    }
    result
}

/// Runs `work` until the plugin cancels the call `arg` names.
async fn until_cancelled(st: &HostState, arg: &Value, work: impl std::future::Future<Output = NResult>) -> NResult {
    let Some(stop) = st.stop_of(arg) else { return work.await };
    tokio::select! {
        r = work => r,
        _ = stop.notified() => Err(NativeError::error("cancelled")),
    }
}

async fn async_native(st: &Rc<HostState>, name: &str, arg: &Value) -> NResult {
    match name {
        "sleep" => {
            let ms = arg.get("ms").and_then(|x| x.as_f64()).unwrap_or(0.0).max(0.0);
            until_cancelled(st, arg, async {
                tokio::time::sleep(Duration::from_secs_f64(ms / 1000.0)).await;
                Ok(Value::Null)
            })
            .await
        }
        "fetch" => until_cancelled(st, arg, fetch(st, arg)).await,
        "credentialsGet" => credentials_get(st, arg).await,
        "run" => run(st, arg).await,
        "listen" => {
            let host = s(arg, "host").to_string();
            if let Some(p) = &st.policy {
                p.check_listen(&host)?;
            }
            let port = arg.get("port").and_then(|x| x.as_u64()).unwrap_or(0) as u16;
            let l = tokio::net::TcpListener::bind((host.as_str(), port)).await.map_err(|e| NativeError::error(e.to_string()))?;
            let port = l.local_addr().map(|a| a.port()).unwrap_or(port);
            let id = st.id();
            st.servers.borrow_mut().insert(id, Rc::new(l));
            Ok(json!({"id": id, "port": port}))
        }
        "accept" => accept(st, arg).await,
        "respond" => {
            let conn = arg.get("conn").and_then(|x| x.as_u64()).unwrap_or(0);
            let Some(mut sock) = st.conns.borrow_mut().remove(&conn) else {
                return Err(NativeError::error("connection already answered"));
            };
            let status = arg.get("status").and_then(|x| x.as_u64()).unwrap_or(200);
            let mut head = format!("HTTP/1.0 {status} {}\r\nServer: openagentd\r\nDate: {}\r\n", s(arg, "reason"), chrono::Utc::now().format("%a, %d %b %Y %H:%M:%S GMT"));
            for h in arg.get("headers").and_then(|x| x.as_array()).into_iter().flatten() {
                if let (Some(k), Some(v)) = (h.get(0).and_then(|x| x.as_str()), h.get(1).and_then(|x| x.as_str())) {
                    head.push_str(&format!("{k}: {v}\r\n"));
                }
            }
            head.push_str("\r\n");
            let _ = sock.write_all(head.as_bytes()).await;
            if let Some(b) = arg.get("body").and_then(|x| x.as_str()) {
                let _ = sock.write_all(b.as_bytes()).await;
            }
            let _ = sock.shutdown().await;
            Ok(Value::Null)
        }
        other => Err(NativeError::type_error(format!("unknown native '{other}'"))),
    }
}

async fn fetch(st: &HostState, arg: &Value) -> NResult {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD;
    let method = reqwest::Method::from_bytes(s(arg, "method").as_bytes()).map_err(|e| NativeError::type_error(e.to_string()))?;
    let raw_url = s(arg, "url");
    let mut req = match &st.policy {
        // The URL that was checked is the URL that is requested. One that
        // does not parse goes to reqwest as before, which fails it the same way.
        Some(p) => match reqwest::Url::parse(raw_url) {
            Ok(url) => {
                p.check_fetch(&url)?;
                st.client().request(method, url)
            }
            Err(_) => st.client().request(method, raw_url),
        },
        None => st.client().request(method, raw_url),
    };
    for h in arg.get("headers").and_then(|x| x.as_array()).into_iter().flatten() {
        if let (Some(k), Some(v)) = (h.get(0).and_then(|x| x.as_str()), h.get(1).and_then(|x| x.as_str())) {
            req = req.header(k, v);
        }
    }
    if let Some(parts) = arg.get("multipart").and_then(|x| x.as_array()) {
        let (ctype, body) = multipart_body(parts)?;
        req = req.header("content-type", ctype).body(body);
    } else if let Some(b) = arg.get("bodyBase64").and_then(|x| x.as_str()) {
        req = req.body(b64.decode(b).map_err(|e| NativeError::type_error(format!("fetch: body is not valid base64: {e}")))?);
    } else if let Some(b) = arg.get("body").and_then(|x| x.as_str()) {
        req = req.body(b.to_string());
    }
    let timeout = arg.get("timeoutMs").and_then(|x| x.as_f64()).map(|ms| Duration::from_secs_f64(ms.max(0.0) / 1000.0)).unwrap_or(DEFAULT_FETCH_TIMEOUT);
    req = req.timeout(timeout);
    let net = |e: reqwest::Error| {
        if let Some(denied) = sandbox::blocked_redirect(&e) {
            return NativeError::from(denied);
        }
        let mut msg = e.to_string();
        let mut src = std::error::Error::source(&e);
        while let Some(s) = src {
            msg.push_str(&format!(": {s}"));
            src = s.source();
        }
        NativeError { name: "NetworkError", message: msg, props: json!({"timeout": e.is_timeout(), "connect": e.is_connect()}) }
    };
    let resp = req.send().await.map_err(net)?;
    let status = resp.status();
    let url = resp.url().to_string();
    let headers: Vec<Value> = resp.headers().iter().map(|(k, v)| json!([k.as_str(), String::from_utf8_lossy(v.as_bytes())])).collect();
    let bytes = read_capped(resp, MAX_FETCH_BODY).await.map_err(|e| match e {
        Capped::TooLarge => NativeError::error(format!("fetch: the response is larger than {} MB", MAX_FETCH_BODY / (1024 * 1024))),
        Capped::Net(e) => net(e),
    })?;
    let binary = arg.get("binary").and_then(Value::as_bool).unwrap_or(false);
    let (key, body) = if binary { ("bodyBase64", b64.encode(&bytes)) } else { ("body", String::from_utf8_lossy(&bytes).into_owned()) };
    let mut out = json!({
        "status": status.as_u16(),
        "statusText": status.canonical_reason().unwrap_or(""),
        "url": url,
        "headers": headers,
    });
    out[key] = json!(body);
    Ok(out)
}

enum Capped {
    TooLarge,
    Net(reqwest::Error),
}

/// The body of `resp`, refused as soon as it passes `limit` bytes.
async fn read_capped(mut resp: reqwest::Response, limit: usize) -> Result<Vec<u8>, Capped> {
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(Capped::Net)? {
        if body.len() + chunk.len() > limit {
            return Err(Capped::TooLarge);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// A `multipart/form-data` body from `[{name, value}]` text fields and
/// `[{name, filename, contentType?, base64}]` files.
fn multipart_body(parts: &[Value]) -> Result<(String, Vec<u8>), NativeError> {
    use base64::Engine;
    let quote = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"").replace(['\r', '\n'], " ");
    let boundary = format!("oad{}", uuid::Uuid::new_v4().simple());
    let mut body: Vec<u8> = vec![];
    for (i, p) in parts.iter().enumerate() {
        let name = p.get("name").and_then(Value::as_str).ok_or_else(|| NativeError::type_error(format!("fetch: multipart[{i}].name must be a string")))?;
        body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{}\"", quote(name)).as_bytes());
        if let Some(data) = p.get("base64").and_then(Value::as_str) {
            let blob =
                base64::engine::general_purpose::STANDARD.decode(data).map_err(|e| NativeError::type_error(format!("fetch: multipart[{i}].base64 is not valid base64: {e}")))?;
            let filename = p.get("filename").and_then(Value::as_str).unwrap_or("file");
            let ctype = p.get("contentType").and_then(Value::as_str).unwrap_or("application/octet-stream");
            body.extend_from_slice(format!("; filename=\"{}\"\r\nContent-Type: {}\r\n\r\n", quote(filename), quote(ctype)).as_bytes());
            body.extend_from_slice(&blob);
        } else {
            let value = p.get("value").map(|v| v.as_str().map(String::from).unwrap_or_else(|| v.to_string())).unwrap_or_default();
            body.extend_from_slice(b"\r\n\r\n");
            body.extend_from_slice(value.as_bytes());
        }
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    Ok((format!("multipart/form-data; boundary={boundary}"), body))
}

/// Largest file `ctx.files.read` returns.
const WORKSPACE_READ_LIMIT: u64 = 25 * 1024 * 1024;

/// `ctx.files.read / write / exists`: a file in the workspace of the tool
/// call `callId`, which must be a running call to this plugin.
fn workspace_file(st: &HostState, name: &str, arg: &Value) -> NResult {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::STANDARD;
    let raw = s(arg, "path");
    let access = if name == "wsWrite" { Access::Write } else { Access::Read };
    if let Some(p) = &st.policy {
        p.check_workspace(access, raw)?;
    }
    let Some(ws) = crate::calls::call_workspace(s(arg, "callId"), &st.plugin) else {
        return Err(NativeError::error("ctx.files works only while the tool call that received this ctx is running"));
    };
    let path = ws.resolve(raw).map_err(|e| NativeError::new("PermissionError", e))?;
    let shown = ws.display(&path);
    let base64 = s(arg, "encoding") == "base64";
    match name {
        "wsExists" => Ok(json!(path.exists())),
        "wsRead" => {
            let meta = std::fs::metadata(&path).map_err(|_| NativeError::error(format!("{shown} does not exist in the workspace")))?;
            if !meta.is_file() {
                return Err(NativeError::error(format!("{shown} is not a regular file")));
            }
            if meta.len() > WORKSPACE_READ_LIMIT {
                return Err(NativeError::error(format!("{shown} is {} bytes (ctx.files.read returns at most {WORKSPACE_READ_LIMIT})", meta.len())));
            }
            let bytes = std::fs::read(&path).map_err(|e| NativeError::error(format!("{shown}: {e}")))?;
            Ok(json!(if base64 { b64.encode(&bytes) } else { String::from_utf8_lossy(&bytes).into_owned() }))
        }
        _ => {
            let data = s(arg, "data");
            let bytes =
                if base64 { b64.decode(data).map_err(|e| NativeError::type_error(format!("ctx.files.write: data is not valid base64: {e}")))? } else { data.as_bytes().to_vec() };
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir).map_err(|e| NativeError::error(format!("{shown}: {e}")))?;
            }
            std::fs::write(&path, &bytes).map_err(|e| NativeError::error(format!("{shown}: {e}")))?;
            Ok(json!({"path": shown, "bytes": bytes.len()}))
        }
    }
}

/// `credentials.get(provider)`: the saved key or sign-in of a provider the
/// plugin lists in `permissions.credentials`.
async fn credentials_get(st: &HostState, arg: &Value) -> NResult {
    let provider = s(arg, "provider").to_string();
    if let Some(p) = &st.policy {
        p.check_credential(&provider)?;
    }
    let Some(source) = crate::calls::credentials_source_get() else {
        return Err(NativeError::error("saved credentials are not available in this program"));
    };
    source(provider).await.map_err(NativeError::error)
}

async fn run(st: &HostState, arg: &Value) -> NResult {
    let program = s(arg, "cmd");
    if let Some(p) = &st.policy {
        p.check_run(program)?;
    }
    let mut cmd = tokio::process::Command::new(program);
    appv3_core::proctree::configure(&mut cmd);
    if st.policy.is_some() {
        // A bundle's children get what the shell tool's children get: no
        // server secrets in their environment.
        for k in appv3_core::env::child_env_blocklist() {
            cmd.env_remove(k);
        }
    }
    for a in arg.get("args").and_then(|x| x.as_array()).into_iter().flatten() {
        cmd.arg(a.as_str().unwrap_or(""));
    }
    if let Some(cwd) = arg.get("cwd").and_then(|x| x.as_str()) {
        cmd.current_dir(cwd);
    }
    let input = arg.get("input").and_then(|x| x.as_str()).map(String::from);
    cmd.stdin(if input.is_some() { std::process::Stdio::piped() } else { std::process::Stdio::null() })
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| NativeError::error(e.to_string()))?;
    let tree = appv3_core::proctree::ProcessTree::attach(&child);
    if let (Some(text), Some(mut stdin)) = (input, child.stdin.take()) {
        tokio::spawn(async move {
            let _ = stdin.write_all(text.as_bytes()).await;
        });
    }
    let (stdout, stderr) = (child.stdout.take().expect("piped"), child.stderr.take().expect("piped"));
    let readers = tokio::spawn(async move { tokio::join!(read_kept(stdout, MAX_RUN_OUTPUT), read_kept(stderr, MAX_RUN_OUTPUT)) });
    let timeout = arg.get("timeoutMs").and_then(|x| x.as_f64()).map(|ms| Duration::from_secs_f64(ms.max(0.0) / 1000.0)).unwrap_or(DEFAULT_RUN_TIMEOUT);
    let cancelled = async {
        match st.stop_of(arg) {
            Some(stop) => stop.notified().await,
            None => std::future::pending().await,
        }
    };
    let waited = tokio::select! {
        r = tokio::time::timeout(timeout, child.wait()) => r.ok(),
        _ = cancelled => {
            tree.terminate(&mut child, Duration::from_secs(2)).await;
            readers.abort();
            return Err(NativeError::error("cancelled"));
        }
    };
    let status = match waited {
        Some(r) => r.map_err(|e| NativeError::error(e.to_string()))?,
        None => {
            // The whole tree, not just the program: its children hold the pipes.
            tree.terminate(&mut child, Duration::from_secs(2)).await;
            readers.abort();
            return Ok(json!({"code": null, "stdout": "", "stderr": "", "timedOut": true}));
        }
    };
    let (stdout, stderr) = readers.await.map_err(|e| NativeError::error(e.to_string()))?;
    Ok(json!({
        "code": status.code(),
        "stdout": String::from_utf8_lossy(&stdout),
        "stderr": String::from_utf8_lossy(&stderr),
        "timedOut": false,
    }))
}

/// Reads `pipe` to its end, keeping the first `keep` bytes: the rest is read
/// and dropped so the program never blocks on a full pipe.
async fn read_kept(mut pipe: impl tokio::io::AsyncRead + Unpin, keep: usize) -> Vec<u8> {
    let mut kept = Vec::new();
    let _ = (&mut pipe).take(keep as u64).read_to_end(&mut kept).await;
    let _ = tokio::io::copy(&mut pipe, &mut tokio::io::sink()).await;
    kept
}

async fn accept(st: &HostState, arg: &Value) -> NResult {
    let id = arg.get("id").and_then(|x| x.as_u64()).unwrap_or(0);
    let Some(listener) = st.servers.borrow().get(&id).cloned() else {
        return Err(NativeError::error("server is closed"));
    };
    let fut = async {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                // Out of file descriptors fails every accept at once: wait
                // instead of spinning a core until the plugin gives up.
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            };
            let mut buf = vec![0u8; 16384];
            let mut n = 0;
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
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let mut lines = req.split("\r\n");
            let first = lines.next().unwrap_or("");
            let mut parts = first.split_whitespace();
            let method = parts.next().unwrap_or("").to_string();
            let target = parts.next().unwrap_or("/").to_string();
            let headers: Vec<Value> = lines.take_while(|l| !l.is_empty()).filter_map(|l| l.split_once(':').map(|(k, v)| json!([k.trim(), v.trim()]))).collect();
            let no_frag = target.split_once('#').map(|(a, _)| a).unwrap_or(&target).to_string();
            let (path, query) = match no_frag.split_once('?') {
                Some((p, q)) => (p.to_string(), q.to_string()),
                None => (no_frag.clone(), String::new()),
            };
            let conn = st.id();
            st.conns.borrow_mut().insert(conn, sock);
            return json!({"conn": conn, "method": method, "target": target, "path": path, "query": query, "headers": headers});
        }
    };
    match arg.get("timeoutMs").and_then(|x| x.as_f64()) {
        Some(ms) => Ok(tokio::time::timeout(Duration::from_secs_f64(ms.max(0.0) / 1000.0), fut).await.unwrap_or(Value::Null)),
        None => Ok(fut.await),
    }
}

pub use appv3_core::which::which;

use appv3_core::pystr::unquote_plus;

/// Python `parse_qs(qs)` (blank values dropped), in first-seen key order.
pub fn parse_qs(qs: &str) -> Vec<(String, String)> {
    let mut out = vec![];
    for pair in qs.split('&') {
        let Some((k, v)) = pair.split_once('=') else { continue };
        if v.is_empty() {
            continue;
        }
        out.push((unquote_plus(k), unquote_plus(v)));
    }
    out
}

/// `urlparse(text).query`.
pub fn url_query(text: &str) -> &str {
    let no_frag = text.split_once('#').map(|(a, _)| a).unwrap_or(text);
    no_frag.split_once('?').map(|(_, q)| q).unwrap_or("")
}

/// `int(datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp())`.
pub fn parse_iso_ts(value: Option<&str>) -> Option<i64> {
    let s = value.filter(|s| !s.is_empty())?.replace('Z', "+00:00");
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&s) {
        return Some(dt.timestamp());
    }
    for fmt in ["%Y-%m-%dT%H:%M:%S%.f%:z", "%Y-%m-%d %H:%M:%S%.f%:z"] {
        if let Ok(dt) = chrono::DateTime::parse_from_str(&s, fmt) {
            return Some(dt.timestamp());
        }
    }
    use chrono::TimeZone;
    for fmt in ["%Y-%m-%dT%H:%M:%S%.f", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S%.f"] {
        if let Ok(ndt) = chrono::NaiveDateTime::parse_from_str(&s, fmt) {
            return chrono::Local.from_local_datetime(&ndt).single().map(|d| d.timestamp());
        }
    }
    if let Ok(d) = chrono::NaiveDate::parse_from_str(&s, "%Y-%m-%d") {
        return chrono::Local.from_local_datetime(&d.and_hms_opt(0, 0, 0)?).single().map(|d| d.timestamp());
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn st() -> Rc<HostState> {
        HostState::new("t", None)
    }

    #[test]
    fn plugins_read_the_system_root_certificates_once() {
        HostState::new("first", None).client();
        HostState::new("second", None).client();
        assert_eq!(NATIVE_ROOT_LOADS.load(Ordering::Relaxed), 1);
    }

    #[tokio::test]
    async fn a_run_that_times_out_ends_the_programs_children_too() {
        let dir = tempfile::tempdir().unwrap();
        let marker = dir.path().join("alive");
        // The shell starts a background child that would touch `marker` after 2 s.
        let script = format!("(sleep 2; touch {}) & wait", marker.display());
        let out = run(&st(), &json!({"cmd": "sh", "args": ["-c", script], "timeoutMs": 300})).await.unwrap();
        assert_eq!(out["timedOut"], true);
        tokio::time::sleep(Duration::from_millis(2600)).await;
        assert!(!marker.exists(), "a child outlived the timeout");
    }

    #[tokio::test]
    async fn a_kept_output_has_a_limit_and_the_program_still_finishes() {
        let data = vec![b'x'; 1 << 20];
        let kept = read_kept(std::io::Cursor::new(data), 1000).await;
        assert_eq!(kept.len(), 1000);
    }

    #[tokio::test]
    async fn a_response_past_the_limit_is_refused() {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 1024];
            let _ = sock.read(&mut buf).await;
            let _ = sock.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 5000\r\n\r\n").await;
            let _ = sock.write_all(&[b'x'; 5000]).await;
        });
        let resp = reqwest::get(format!("http://127.0.0.1:{port}/")).await.unwrap();
        assert!(matches!(read_capped(resp, 1000).await, Err(Capped::TooLarge)));
    }
}
