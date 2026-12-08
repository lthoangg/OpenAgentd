//! What a plugin bundle's code may do, and the checks the host natives make.
//!
//! A bundle is loaded with a [`Sandbox`]. The natives in `host.rs` ask the
//! [`Policy`] built from it before they touch the network, the file system,
//! a process or the environment, and a refusal reaches the plugin as a
//! `PermissionError` that names the plugin and what was denied. A
//! single-file (v1) plugin has no policy and keeps full access.
//!
//! Credentials are the one thing a bundle gets only with the host's say-so:
//! see [`set_credentials_gate`].
//!
//! Paths are checked after resolving symbolic links (for a path that does
//! not exist yet, through its nearest existing ancestor), and the resolved
//! path is what the native then uses, so a link inside an allowed folder
//! cannot lead out of it.

use appv3_plugins::{Net, Permissions, WorkspaceAccess};
use serde_json::{json, Value};
use std::cell::OnceCell;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};
use std::time::Duration;

/// Decides whether the plugin bundle named by the first argument may use the
/// credentials of the provider named by the second.
pub type CredentialsGate = Arc<dyn Fn(&str, &str) -> bool + Send + Sync>;

fn credentials_gate() -> &'static RwLock<Option<CredentialsGate>> {
    static G: OnceLock<RwLock<Option<CredentialsGate>>> = OnceLock::new();
    G.get_or_init(Default::default)
}

/// Sets (or replaces) the process-wide gate behind a bundle's credentials. A
/// bundle's code uses the credentials, token folder and OAuth documents of one
/// provider id only when all of these hold:
///
/// * its default export declares a provider (once the module has evaluated),
///   and the id asked for is that one;
/// * the id is a plain name ([`is_plain_provider_id`]); and
/// * a gate is set and answers `true` for `(plugin name, provider id)`.
///
/// The gate is asked at every use, not once at load, so a plugin that stops
/// (the host turns it off, or another plugin takes the id) loses its access at
/// once. With no gate set, no bundle gets credentials at all: that is what a
/// program that runs no plugin providers wants. A gate that panics refuses.
/// A single-file plugin has no policy and no gate to ask.
pub fn set_credentials_gate(gate: CredentialsGate) {
    *credentials_gate().write().unwrap_or_else(|p| p.into_inner()) = Some(gate);
}

/// What the gate says about `plugin` and `id`; `None` when no gate is set.
fn gate_says(plugin: &str, id: &str) -> Option<bool> {
    // Cloned out of the lock, so the gate runs without it.
    let gate = credentials_gate().read().unwrap_or_else(|p| p.into_inner()).as_ref().cloned()?;
    Some(std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| gate(plugin, id))).unwrap_or(false))
}

/// A provider id a bundle's credentials may be asked for: 1 to 64 ASCII
/// letters, digits, `-`, `_` and `.`, not starting or ending with `.`. That is
/// one safe folder name on every file system: no `..`, no path separator, no
/// stream or device suffix, and no trailing dot (Windows drops it, so `mine.`
/// would be the folder `mine`). The empty id is not one either: a lookup with
/// it would search every provider.
pub fn is_plain_provider_id(id: &str) -> bool {
    id.len() <= 64 && !id.starts_with('.') && !id.ends_with('.') && plain_component(id)
}

/// Gives a plugin bundle's saved settings, by plugin name: what its code's
/// `settings()` returns.
pub type SettingsSource = Arc<dyn Fn(&str) -> Value + Send + Sync>;

fn settings_source() -> &'static RwLock<Option<SettingsSource>> {
    static S: OnceLock<RwLock<Option<SettingsSource>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

/// Sets (or replaces) where bundles' `settings()` come from. It is asked at
/// every call, so a saved change reaches the code without a reload. Without
/// a source, and for a single-file plugin, `settings()` is `{}`.
pub fn set_settings_source(source: SettingsSource) {
    *settings_source().write().unwrap_or_else(|p| p.into_inner()) = Some(source);
}

/// The settings of bundle `plugin`; `Null` when no source is set.
pub fn settings_of(plugin: &str) -> Value {
    let Some(source) = settings_source().read().unwrap_or_else(|p| p.into_inner()).as_ref().cloned() else { return Value::Null };
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| source(plugin))).unwrap_or(Value::Null)
}

/// Live UI updates pushed by a plugin bundle (`ui.emit`, `ui.setStatus`).
#[derive(Debug, Clone)]
pub enum UiAction {
    Emit { panel: String, event: String, payload: Value },
    SetStatus { id: String, label: Option<String>, tone: Option<String>, tooltip: Option<String> },
}

/// Receives live UI updates from running plugin bundles.
pub type UiSink = Arc<dyn Fn(&str, UiAction) + Send + Sync>;

fn ui_sink() -> &'static RwLock<Option<UiSink>> {
    static U: OnceLock<RwLock<Option<UiSink>>> = OnceLock::new();
    U.get_or_init(Default::default)
}

/// Sets (or replaces) the process-wide sink for plugin UI events and status updates.
pub fn set_ui_sink(sink: UiSink) {
    *ui_sink().write().unwrap_or_else(|p| p.into_inner()) = Some(sink);
}

/// Forward a live UI action from bundle `plugin` to the registered sink.
pub fn dispatch_ui(plugin: &str, action: UiAction) {
    let Some(sink) = ui_sink().read().unwrap_or_else(|p| p.into_inner()).as_ref().cloned() else { return };
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| sink(plugin, action)));
}

/// The key a registered native finds in an object argument when a plugin
/// bundle called it: the host writes it (replacing whatever the code put
/// there), and its value is `{"env": [names]}`, the variables
/// `permissions.env` lists. A native that reads the environment on a bundle's
/// behalf honours that list.
pub const SANDBOX_KEY: &str = "$sandbox";

/// How a plugin runtime loads a plugin file.
#[derive(Debug, Clone, Default)]
pub struct LoadOptions {
    /// `None`: a v1 single-file plugin, unrestricted as today.
    pub sandbox: Option<Sandbox>,
    pub limits: Limits,
}

/// How long plugin code may run before the runtime gives up on it. The
/// host always loads with the defaults; tests shorten them.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// Longest code may run on its worker thread without yielding.
    pub busy: Duration,
    /// Longest a synchronous `call_blocking` waits for a reply.
    pub blocking_call: Duration,
}

impl Default for Limits {
    fn default() -> Self {
        Self { busy: crate::BUSY_LIMIT, blocking_call: crate::BLOCKING_CALL_TIMEOUT }
    }
}

/// The limits a plugin bundle's code runs under.
///
/// Without any permission the code can read the bundle's own files, read and
/// write its data folder, and use only pure computation (hashing, regular
/// expressions, timers, logging). Everything else is granted by
/// [`Permissions`]:
///
/// * `net`: which hosts `fetch` may reach; a redirect to another host is refused too.
/// * `listen`: `listen()` may open a port, on a loopback address only.
/// * `fs`: more folders (absolute paths) it may read and write.
/// * `subprocess`: the programs `subprocess.run` / `which` accept, by file name.
/// * `env`: the variables `env.get` / `env.all` return.
/// * `workspace`: a tool's `ctx.files` reads (`"read"`) or also writes
///   (`"write"`) in the workspace of the session calling it.
/// * `credentials`: the providers whose saved key or sign-in
///   `credentials.get(provider)` returns.
///
/// Credentials are available for the provider the module's default export
/// declares, and no other, and only while the host's gate accepts that
/// provider for this plugin ([`set_credentials_gate`]).
#[derive(Debug, Clone)]
pub struct Sandbox {
    /// Plugin name, used in error messages and to ask the credentials gate.
    pub plugin: String,
    /// Bundle root: readable. Module imports are limited to it (and to the
    /// folder of the entry file, which normally lies inside it).
    pub root: PathBuf,
    /// Readable and writable; created on load if missing.
    pub data_dir: PathBuf,
    pub permissions: Permissions,
}

/// A refused access. Reaches the plugin as a `PermissionError`.
#[derive(Debug, Clone)]
pub struct Denied {
    /// The permission that would allow it: `net`, `listen`, `fs`,
    /// `subprocess`, `env`, `credentials` or `native`.
    pub permission: &'static str,
    /// What was refused: a host, a path, a program, a variable name.
    pub target: String,
    /// `plugin NAME may not …`, with the permission to add where there is one.
    pub message: String,
}

impl Denied {
    fn new(plugin: &str, permission: &'static str, target: &str, what: String) -> Self {
        tracing::warn!(target: "plugin", "[{plugin}] permission denied: {what}");
        Self { permission, target: target.to_string(), message: format!("plugin {plugin} {what}") }
    }
}

impl std::fmt::Display for Denied {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Denied {}

/// How a file-system native uses a path.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Access {
    Read,
    Write,
    Remove,
    Create,
}

impl Access {
    fn verb(self) -> &'static str {
        match self {
            Access::Read => "read",
            Access::Write => "write",
            Access::Remove => "remove",
            Access::Create => "create",
        }
    }
    pub(crate) fn writes(self) -> bool {
        self != Access::Read
    }
}

/// Natives other crates register that only compute (no I/O, no secrets).
const PURE_NATIVES: &[&str] = &["gemini.convertMessages", "gemini.normalizeTurns", "gemini.convertTools", "http.statusMessage"];

/// Redirects `fetch` follows, like reqwest's default.
const REDIRECT_LIMIT: usize = 10;

/// A path component made of ASCII letters, digits, `_`, `-` and `.` only
/// (and not `.` / `..`): safe to join under a directory.
pub fn plain_component(v: &str) -> bool {
    !v.is_empty() && v != "." && v != ".." && v.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
}

/// `host` (as `Url::host_str` gives it) matches a `net` permission entry:
/// exactly, or for `*.example.com` any subdomain of `example.com` (not
/// `example.com` itself). Case-insensitive; a trailing dot and the brackets
/// around an IPv6 address do not matter.
fn host_allowed(net: &Net, host: &str) -> bool {
    let plain = |s: &str| s.trim().trim_end_matches('.').trim_matches(['[', ']']).to_ascii_lowercase();
    let host = plain(host);
    match net {
        Net::Any => true,
        Net::None => false,
        Net::Hosts(list) => list.iter().any(|entry| {
            let entry = plain(entry);
            match entry.strip_prefix("*.") {
                Some(suffix) => !suffix.is_empty() && host.len() > suffix.len() + 1 && host.ends_with(suffix) && host.as_bytes()[host.len() - suffix.len() - 1] == b'.',
                None => !entry.is_empty() && host == entry,
            }
        }),
    }
}

/// The network rule, shared with reqwest's redirect policy (which outlives
/// any one request).
struct NetRule {
    plugin: String,
    net: Net,
}

impl NetRule {
    /// `url` may be fetched (`redirect` false) or followed from a redirect.
    fn check(&self, url: &reqwest::Url, redirect: bool) -> Result<(), Denied> {
        if matches!(self.net, Net::Any) {
            return Ok(());
        }
        let host = url.host_str().unwrap_or("");
        if !host.is_empty() && host_allowed(&self.net, host) {
            return Ok(());
        }
        let shown = if host.is_empty() { url.as_str() } else { host };
        let what =
            if redirect { format!("may not follow a redirect to {shown} (add it to permissions.net)") } else { format!("may not fetch {shown} (add it to permissions.net)") };
        Err(Denied::new(&self.plugin, "net", shown, what))
    }
}

/// A redirect the policy refused; found again in the error reqwest returns.
#[derive(Debug)]
struct BlockedRedirect(Denied);

impl std::fmt::Display for BlockedRedirect {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0.message)
    }
}

impl std::error::Error for BlockedRedirect {}

/// The refusal behind a failed request, when the error is a blocked redirect.
pub fn blocked_redirect(err: &(dyn std::error::Error + 'static)) -> Option<Denied> {
    let mut cur = Some(err);
    while let Some(e) = cur {
        if let Some(b) = e.downcast_ref::<BlockedRedirect>() {
            return Some(b.0.clone());
        }
        cur = e.source();
    }
    None
}

/// `path` made absolute with every symbolic link resolved: the canonical
/// path when it exists, otherwise the canonical path of its nearest existing
/// ancestor followed by the names that do not exist yet. `None` when that
/// cannot be done safely: a `..` among the missing names, or something that
/// exists but cannot be resolved (a dangling or looping link).
fn resolve(path: &Path) -> Option<PathBuf> {
    let abs = if path.is_absolute() { path.to_path_buf() } else { std::env::current_dir().ok()?.join(path) };
    let mut missing: Vec<OsString> = vec![];
    let mut cur: &Path = &abs;
    loop {
        match dunce::canonicalize(cur) {
            Ok(mut real) => {
                real.extend(missing.iter().rev());
                return Some(real);
            }
            Err(_) => {
                if cur.symlink_metadata().is_ok() {
                    return None;
                }
                missing.push(cur.file_name()?.to_os_string());
                cur = cur.parent()?;
            }
        }
    }
}

/// Like [`resolve`] but leaves the last name alone, so removing a link
/// removes the link and not what it points to.
fn resolve_entry(path: &Path) -> Option<PathBuf> {
    let abs = if path.is_absolute() { path.to_path_buf() } else { std::env::current_dir().ok()?.join(path) };
    let name = abs.file_name()?;
    Some(resolve(abs.parent()?)?.join(name))
}

/// Whether the program named `cmd` is the permitted `allowed` entry. Windows
/// ignores case and the executable extension.
fn same_program(allowed: &str, cmd_name: &str) -> bool {
    if cfg!(windows) {
        let bare = |s: &str| {
            let l = s.to_ascii_lowercase();
            for ext in [".exe", ".cmd", ".bat", ".com"] {
                if let Some(stem) = l.strip_suffix(ext) {
                    return stem.to_string();
                }
            }
            l
        };
        bare(allowed) == bare(cmd_name)
    } else {
        allowed == cmd_name
    }
}

/// Module imports of a bundle stay inside its folder.
#[derive(Debug, Clone)]
pub struct ImportJail {
    plugin: String,
    roots: Vec<PathBuf>,
}

impl ImportJail {
    /// A jail for `plugin`'s imports that admits files under `roots` only
    /// (none: every import is refused). Roots must already be resolved.
    pub fn new(plugin: &str, roots: Vec<PathBuf>) -> Self {
        Self { plugin: plugin.to_string(), roots }
    }

    /// The resolved path of `file` (an existing module file, imported as
    /// `shown`), if it may be loaded. QuickJS cuts an import error short at
    /// 255 bytes, after a prefix that holds the importing file's path, so the
    /// message stays brief and names the import as written.
    pub fn check(&self, file: &Path, shown: &str) -> Result<PathBuf, Denied> {
        let real = dunce::canonicalize(file).map_err(|_| Denied::new(&self.plugin, "fs", shown, format!("may not import {shown} (it cannot be resolved)")))?;
        if self.roots.iter().any(|r| real.starts_with(r)) {
            Ok(real)
        } else {
            Err(Denied::new(&self.plugin, "fs", shown, format!("may not import {shown} (outside its folder)")))
        }
    }
}

/// A [`Sandbox`] prepared for checking: folders resolved, lists normalised.
pub struct Policy {
    plugin: String,
    root: PathBuf,
    data_dir: PathBuf,
    fs: Vec<PathBuf>,
    net: Arc<NetRule>,
    listen: bool,
    subprocess: Vec<String>,
    env: Vec<String>,
    workspace: WorkspaceAccess,
    credentials: Vec<String>,
    import_roots: Vec<PathBuf>,
    /// `default.provider.id`, known once the module has been evaluated.
    provider: OnceCell<String>,
    /// The declared provider's token folder, resolved on first use.
    token_root: OnceCell<Option<PathBuf>>,
}

impl Policy {
    /// Prepare `sb` for the plugin whose entry module is `entry`; creates the data folder.
    pub fn new(sb: Sandbox, entry: &Path) -> Result<Self, String> {
        let Sandbox { plugin, root, data_dir, permissions } = sb;
        std::fs::create_dir_all(&data_dir).map_err(|e| format!("plugin {plugin}: cannot create its data folder {}: {e}", data_dir.display()))?;
        let resolved = |what: &str, p: &Path| resolve(p).ok_or_else(|| format!("plugin {plugin}: cannot resolve {what} {}", p.display()));
        let root = resolved("its folder", &root)?;
        let data_dir = resolved("its data folder", &data_dir)?;
        let mut fs = vec![];
        for p in &permissions.fs {
            if !p.is_absolute() {
                return Err(format!("plugin {plugin}: permissions.fs entry {} must be an absolute path", p.display()));
            }
            fs.push(resolved("permissions.fs entry", p)?);
        }
        // The entry module normally sits inside the root; if it does not,
        // its own folder is still importable from.
        let mut import_roots = vec![root.clone()];
        if let Some(dir) = entry.parent().and_then(resolve) {
            if !import_roots.contains(&dir) {
                import_roots.push(dir);
            }
        }
        Ok(Self {
            net: Arc::new(NetRule { plugin: plugin.clone(), net: permissions.net }),
            plugin,
            root,
            data_dir,
            fs,
            listen: permissions.listen,
            subprocess: permissions.subprocess,
            env: permissions.env,
            workspace: permissions.workspace,
            credentials: permissions.credentials,
            import_roots,
            provider: OnceCell::new(),
            token_root: OnceCell::new(),
        })
    }

    fn deny(&self, permission: &'static str, target: &str, what: String) -> Denied {
        Denied::new(&self.plugin, permission, target, what)
    }

    pub fn import_jail(&self) -> ImportJail {
        ImportJail { plugin: self.plugin.clone(), roots: self.import_roots.clone() }
    }

    /// What the module's `bundle` export reports.
    pub fn bundle_info(&self) -> Value {
        json!({"name": self.plugin, "root": self.root.to_string_lossy(), "dataDir": self.data_dir.to_string_lossy()})
    }

    /// Record the provider id the module's default export declares; only its credentials become usable.
    pub fn declare_provider(&self, id: &str) {
        let _ = self.provider.set(id.to_string());
    }

    // ── net ─────────────────────────────────────────────────────────────────

    pub fn check_fetch(&self, url: &reqwest::Url) -> Result<(), Denied> {
        self.net.check(url, false)
    }

    /// reqwest's default redirect policy, except that a redirect to a host
    /// `net` does not allow fails the request before any connection.
    pub fn redirect_policy(&self) -> reqwest::redirect::Policy {
        let net = self.net.clone();
        reqwest::redirect::Policy::custom(move |attempt| match net.check(attempt.url(), true) {
            Ok(()) if attempt.previous().len() > REDIRECT_LIMIT => attempt.error("too many redirects"),
            Ok(()) => attempt.follow(),
            Err(d) => attempt.error(BlockedRedirect(d)),
        })
    }

    // ── listen ──────────────────────────────────────────────────────────────

    pub fn check_listen(&self, host: &str) -> Result<(), Denied> {
        if !self.listen {
            return Err(self.deny("listen", host, "may not listen on a local port (set permissions.listen to true)".into()));
        }
        let loopback = host.eq_ignore_ascii_case("localhost") || host.trim_matches(['[', ']']).parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback());
        if loopback {
            Ok(())
        } else {
            Err(self.deny("listen", host, format!("may not listen on {host} (only loopback addresses such as 127.0.0.1 are allowed)")))
        }
    }

    // ── subprocess ──────────────────────────────────────────────────────────

    fn program_allowed(&self, cmd: &str) -> bool {
        let Some(name) = Path::new(cmd).file_name().and_then(|n| n.to_str()) else { return false };
        self.subprocess.iter().any(|a| same_program(a, name))
    }

    /// `cmd` may be started: its file name is in `subprocess`. A bare name is
    /// looked up on `PATH`; a path must be absolute and outside every folder
    /// the plugin can write to (it could not have put a program there).
    pub fn check_run(&self, cmd: &str) -> Result<(), Denied> {
        if !self.program_allowed(cmd) {
            return Err(self.deny("subprocess", cmd, format!("may not run {cmd} (add it to permissions.subprocess)")));
        }
        if cmd.chars().any(std::path::is_separator) {
            if !Path::new(cmd).is_absolute() {
                return Err(self.deny("subprocess", cmd, format!("may not run {cmd} (use the program's name or an absolute path)")));
            }
            let writable = self.fs_roots(true);
            match resolve(Path::new(cmd)) {
                Some(real) if !writable.iter().any(|r| real.starts_with(r)) => {}
                Some(_) => return Err(self.deny("subprocess", cmd, format!("may not run {cmd} (it is in a folder the plugin can write to)"))),
                None => return Err(self.deny("subprocess", cmd, format!("may not run {cmd} (its path cannot be resolved)"))),
            }
        }
        Ok(())
    }

    /// `which(name)` answers only for programs the plugin may run.
    pub fn check_which(&self, name: &str) -> Result<(), Denied> {
        if self.program_allowed(name) {
            Ok(())
        } else {
            Err(self.deny("subprocess", name, format!("may not look up {name} (add it to permissions.subprocess)")))
        }
    }

    // ── env ─────────────────────────────────────────────────────────────────

    pub fn env_allowed(&self, name: &str) -> bool {
        self.env.iter().any(|e| if cfg!(windows) { e.eq_ignore_ascii_case(name) } else { e == name })
    }

    pub fn check_env(&self, name: &str) -> Result<(), Denied> {
        if self.env_allowed(name) {
            Ok(())
        } else {
            Err(self.deny("env", name, format!("may not read the environment variable {name} (add it to permissions.env)")))
        }
    }

    // ── credentials and other natives ───────────────────────────────────────

    /// `ctx.files` may `access` the calling session's workspace.
    pub fn check_workspace(&self, access: Access, path: &str) -> Result<(), Denied> {
        let ok = match self.workspace {
            WorkspaceAccess::Write => true,
            WorkspaceAccess::Read => !access.writes(),
            WorkspaceAccess::None => false,
        };
        if ok {
            return Ok(());
        }
        let want = if access.writes() { "\"write\"" } else { "\"read\"" };
        Err(self.deny("workspace", path, format!("may not {} {path} in the session's workspace (set permissions.workspace to {want})", access.verb())))
    }

    /// `credentials.get(id)`: the provider is listed in `permissions.credentials`.
    pub fn check_credential(&self, id: &str) -> Result<(), Denied> {
        if is_plain_provider_id(id) && self.credentials.iter().any(|c| c == id) {
            Ok(())
        } else {
            Err(self.deny("credentials", id, format!("may not use the saved credentials of provider {id} (add it to permissions.credentials)")))
        }
    }

    /// Why this plugin may not use the credentials of `id`, the provider it
    /// declared; `None` when it may. Asked at every use (see
    /// [`set_credentials_gate`]).
    fn provider_refusal(&self, id: &str) -> Option<String> {
        if !is_plain_provider_id(id) {
            return Some("its id is not a plain name: use 1 to 64 letters, digits, '-', '_' or '.', not starting or ending with '.'".into());
        }
        match gate_says(&self.plugin, id) {
            Some(true) => None,
            Some(false) => Some("it is not accepted as this plugin's provider: a built-in provider or another plugin has that id, or the plugin is not running".into()),
            None => Some("no provider accepted: this program does not run plugin providers".into()),
        }
    }

    /// Credentials, token files and the like of provider `id`: only for the
    /// provider this plugin's default export declares, under a plain id, and
    /// while the host's gate accepts it for this plugin.
    pub fn check_provider(&self, id: &str) -> Result<(), Denied> {
        let refuse = |why: String| self.deny("credentials", id, format!("may not use the credentials of provider {id} ({why})"));
        let Some(own) = self.provider.get() else { return Err(refuse("its default export declares no provider".into())) };
        if own != id {
            return Err(refuse(format!("only those of its own provider, {own}")));
        }
        match self.provider_refusal(id) {
            None => Ok(()),
            Some(why) => Err(refuse(why)),
        }
    }

    /// A registered native (`native(name, arg)` in JS): pure computation is
    /// open, credentials follow [`Policy::check_provider`], the rest is denied.
    pub fn check_native(&self, name: &str, arg: &Value) -> Result<(), Denied> {
        match name {
            "creds.get" | "creds.oauth" => self.check_provider(arg.get("provider").and_then(Value::as_str).unwrap_or("")),
            n if PURE_NATIVES.contains(&n) => Ok(()),
            _ => Err(self.deny("native", name, format!("may not call the native function '{name}' (not available to plugin bundles)"))),
        }
    }

    /// Marks `arg`, the argument of a native this plugin's code is calling,
    /// with [`SANDBOX_KEY`]. An argument that is not an object is left alone.
    pub fn tag_native_arg(&self, arg: &mut Value) {
        if let Some(o) = arg.as_object_mut() {
            o.insert(SANDBOX_KEY.to_string(), json!({"env": self.env}));
        }
    }

    // ── file system ─────────────────────────────────────────────────────────

    /// The declared provider's token folder (`credentialStore(...).tokenPath`
    /// and the JSON helpers built on it live there), while the provider is
    /// usable: it follows the checks its credentials do, at every use.
    fn token_root(&self) -> Option<&Path> {
        let id = self.provider.get()?;
        if self.provider_refusal(id).is_some() {
            return None;
        }
        self.token_root.get_or_init(|| resolve(&appv3_core::settings().cache_dir.join("provider-plugins").join(id))).as_deref()
    }

    /// Folders `Access` may reach: reads also cover the bundle folder.
    fn fs_roots(&self, write: bool) -> Vec<&Path> {
        let mut v: Vec<&Path> = vec![];
        if !write {
            v.push(&self.root);
        }
        v.push(&self.data_dir);
        v.extend(self.fs.iter().map(PathBuf::as_path));
        v.extend(self.token_root());
        v
    }

    /// The path a file-system native may use for `raw`. Anything below an
    /// allowed folder passes, except names the server never serves from a
    /// folder (`.git`, `.env*`, `.ssh`, `credentials.yaml` …).
    pub fn fs_path(&self, raw: &str, access: Access) -> Result<PathBuf, Denied> {
        let deny = |why: &str| self.deny("fs", raw, format!("may not {} {raw} ({why})", access.verb()));
        let path = Path::new(raw);
        let Some(real) = (if access == Access::Remove { resolve_entry(path) } else { resolve(path) }) else {
            return Err(deny("the path cannot be resolved"));
        };
        let mut protected = false;
        for root in self.fs_roots(access.writes()) {
            let Ok(rel) = real.strip_prefix(root) else { continue };
            if appv3_core::security::is_denied_path(rel) {
                protected = true;
                continue;
            }
            return Ok(real);
        }
        Err(deny(if protected {
            "that name is protected"
        } else if access.writes() {
            "writes are limited to its data folder and permissions.fs"
        } else {
            "reads are limited to its own folder, its data folder and permissions.fs"
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hosts(list: &[&str]) -> Net {
        Net::Hosts(list.iter().map(|s| s.to_string()).collect())
    }

    #[test]
    fn host_patterns() {
        let n = hosts(&["api.example.com", "*.example.org", "LocalHost"]);
        for ok in ["api.example.com", "API.Example.COM", "api.example.com.", "a.example.org", "a.b.example.org", "localhost"] {
            assert!(host_allowed(&n, ok), "{ok}");
        }
        for no in ["example.com", "x.api.example.com", "example.org", "evilexample.org", ".example.org", "example.org.evil.com", "127.0.0.1", ""] {
            assert!(!host_allowed(&n, no), "{no}");
        }
        assert!(!host_allowed(&Net::None, "localhost"));
        assert!(host_allowed(&Net::Any, "anything.test"));
        assert!(!host_allowed(&hosts(&[]), "localhost"));
        assert!(!host_allowed(&hosts(&["*", "*.", ""]), "a.com"));
        assert!(host_allowed(&hosts(&["[::1]", "127.0.0.1"]), "[::1]"));
        assert!(host_allowed(&hosts(&["::1"]), "[::1]"));
        assert!(host_allowed(&hosts(&["[::1]"]), "::1"));
        assert!(!host_allowed(&hosts(&["::1"]), "[::2]"));
    }

    #[test]
    fn url_checks_name_the_plugin_and_the_permission() {
        let rule = NetRule { plugin: "changelog-tools".into(), net: hosts(&["*.example.org"]) };
        let url = |s: &str| reqwest::Url::parse(s).unwrap();
        assert!(rule.check(&url("https://api.example.org/x"), false).is_ok());
        let e = rule.check(&url("https://example.com/x"), false).unwrap_err();
        assert_eq!(e.message, "plugin changelog-tools may not fetch example.com (add it to permissions.net)");
        assert_eq!((e.permission, e.target.as_str()), ("net", "example.com"));
        let e = rule.check(&url("https://example.com/x"), true).unwrap_err();
        assert_eq!(e.message, "plugin changelog-tools may not follow a redirect to example.com (add it to permissions.net)");
        // A URL without a host never passes a host list, but `net: true` takes anything.
        assert!(rule.check(&url("file:///etc/passwd"), false).is_err());
        let any = NetRule { plugin: "p".into(), net: Net::Any };
        assert!(any.check(&url("file:///etc/passwd"), false).is_ok());
    }

    #[test]
    fn program_names() {
        assert!(same_program("git", "git"));
        assert!(!same_program("git", "gitk"));
        assert!(!same_program("git", "Git") || cfg!(windows));
        assert_eq!(same_program("git", "git.exe"), cfg!(windows));
    }

    #[test]
    fn plain_components() {
        for ok in ["a", "a-b_c.d", "123"] {
            assert!(plain_component(ok), "{ok}");
        }
        for no in ["", ".", "..", "a/b", "a\\b", "a b", "é", "../x"] {
            assert!(!plain_component(no), "{no:?}");
        }
    }

    #[test]
    fn provider_ids_are_plain_names() {
        let longest = "a".repeat(64);
        for ok in ["a", "acme-llm", "Acme_LLM.v2", "a..b", "1", longest.as_str()] {
            assert!(is_plain_provider_id(ok), "{ok}");
        }
        let too_long = "a".repeat(65);
        // Empty (searches every provider), path-like, hidden, ending in a dot (Windows drops it), not ASCII, too long.
        for no in ["", ".", "..", ".hidden", "mine.", "../x", "a/b", "a\\b", "a b", "a:b", "a\0b", "é", too_long.as_str()] {
            assert!(!is_plain_provider_id(no), "{no:?}");
        }
    }

    /// The gate is process-wide: the tests in this module that need one share this, which accepts provider
    /// `mine` for the plugin `demo` and nothing else.
    fn demo_gate() {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| set_credentials_gate(Arc::new(|plugin: &str, id: &str| plugin == "demo" && id == "mine")));
    }

    #[test]
    fn resolve_follows_existing_parts_and_appends_missing_ones() {
        let d = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(d.path()).unwrap();
        std::fs::create_dir(base.join("a")).unwrap();
        assert_eq!(resolve(&base.join("a")), Some(base.join("a")));
        assert_eq!(resolve(&base.join("a/b/c.txt")), Some(base.join("a").join("b").join("c.txt")));
        assert_eq!(resolve(&base.join("a/../a/x")), Some(base.join("a").join("x")));
        if cfg!(windows) {
            // Windows drops `name\..` from the text before it looks at the disk, and opens the
            // path the same way, so the result is what a file call would reach.
            assert_eq!(resolve(&base.join("a/nope/../x")), Some(base.join("a").join("x")));
            assert_eq!(resolve(&base.join("a/nope/..")), Some(base.join("a")));
        } else {
            // `..` after a name that does not exist cannot be resolved without the file system.
            assert_eq!(resolve(&base.join("a/nope/../x")), None);
            assert_eq!(resolve(&base.join("a/nope/..")), None);
        }
        // Removing keeps the last name.
        assert_eq!(resolve_entry(&base.join("a/b")), Some(base.join("a").join("b")));
        assert_eq!(resolve_entry(&base.join("a/..")), None);
    }

    #[cfg(unix)]
    #[test]
    fn resolve_sees_through_links_and_refuses_dangling_ones() {
        let d = tempfile::tempdir().unwrap();
        let base = dunce::canonicalize(d.path()).unwrap();
        std::fs::create_dir(base.join("real")).unwrap();
        std::os::unix::fs::symlink(base.join("real"), base.join("link")).unwrap();
        std::os::unix::fs::symlink(base.join("gone"), base.join("dangling")).unwrap();
        assert_eq!(resolve(&base.join("link/f")), Some(base.join("real").join("f")));
        assert_eq!(resolve(&base.join("dangling")), None);
        assert_eq!(resolve(&base.join("dangling/f")), None);
        // A link is removed, not followed.
        assert_eq!(resolve_entry(&base.join("link")), Some(base.join("link")));
    }

    fn policy(dir: &Path, perms: Permissions) -> Policy {
        let root = dir.join("bundle");
        std::fs::create_dir_all(&root).unwrap();
        Policy::new(Sandbox { plugin: "demo".into(), root: root.clone(), data_dir: dir.join("data"), permissions: perms }, &root.join("index.ts")).unwrap()
    }

    #[test]
    fn files_follow_the_folders_a_plugin_may_use() {
        let d = tempfile::tempdir().unwrap();
        let extra = d.path().join("extra");
        std::fs::create_dir_all(&extra).unwrap();
        let p = policy(d.path(), Permissions { fs: vec![extra.clone()], ..Default::default() });
        assert!(d.path().join("data").is_dir(), "the data folder is created");
        let s = |p: &Path| p.to_string_lossy().into_owned();
        let (root, data) = (d.path().join("bundle"), d.path().join("data"));

        assert!(p.fs_path(&s(&root.join("notes.txt")), Access::Read).is_ok());
        assert!(p.fs_path(&s(&data.join("state.json")), Access::Read).is_ok());
        assert!(p.fs_path(&s(&data.join("state.json")), Access::Write).is_ok());
        assert!(p.fs_path(&s(&data.join("a/b/c")), Access::Create).is_ok());
        assert!(p.fs_path(&s(&extra.join("x.txt")), Access::Write).is_ok());
        assert!(p.fs_path(&s(&extra.join("x.txt")), Access::Remove).is_ok());

        let e = p.fs_path(&s(&root.join("notes.txt")), Access::Write).unwrap_err();
        assert!(e.message.starts_with("plugin demo may not write "), "{}", e.message);
        assert!(e.message.contains("permissions.fs"), "{}", e.message);
        assert_eq!((e.permission, e.target.as_str()), ("fs", root.join("notes.txt").to_str().unwrap()));
        assert!(p.fs_path(&s(&root.join("n")), Access::Remove).is_err());
        assert!(p.fs_path(&s(&root.join("n")), Access::Create).is_err());
        assert!(p.fs_path(&s(d.path()), Access::Read).is_err());
        assert!(p.fs_path(&s(&d.path().join("other.txt")), Access::Read).is_err());
        // `..` out of an allowed folder, with and without the middle part existing.
        assert!(p.fs_path(&s(&data.join("../other.txt")), Access::Read).is_err());
        assert!(p.fs_path(&s(&data.join("nope/../../other.txt")), Access::Read).is_err());
        // Names that are never served from a folder stay protected inside it.
        assert!(p.fs_path(&s(&data.join(".env")), Access::Write).unwrap_err().message.contains("protected"));
        assert!(p.fs_path(&s(&extra.join(".git/config")), Access::Read).is_err());
        assert!(p.fs_path(&s(&data.join(".envrc")), Access::Write).is_ok());
    }

    #[cfg(unix)]
    #[test]
    fn a_link_cannot_lead_out_of_an_allowed_folder() {
        let d = tempfile::tempdir().unwrap();
        let p = policy(d.path(), Permissions::default());
        let outside = d.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.txt"), "s").unwrap();
        let data = d.path().join("data");
        std::os::unix::fs::symlink(&outside, data.join("out")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret.txt"), data.join("file")).unwrap();
        let s = |p: &Path| p.to_string_lossy().into_owned();
        assert!(p.fs_path(&s(&data.join("out/secret.txt")), Access::Read).is_err());
        assert!(p.fs_path(&s(&data.join("out/new.txt")), Access::Write).is_err());
        assert!(p.fs_path(&s(&data.join("file")), Access::Read).is_err());
        // Removing the link itself is fine; what it points to is not touched.
        let real = p.fs_path(&s(&data.join("file")), Access::Remove).unwrap();
        assert_eq!(real, dunce::canonicalize(&data).unwrap().join("file"));
    }

    #[test]
    fn listen_needs_the_permission_and_a_loopback_address() {
        let d = tempfile::tempdir().unwrap();
        let off = policy(d.path(), Permissions::default());
        assert!(off.check_listen("127.0.0.1").unwrap_err().message.contains("permissions.listen"));
        let on = policy(d.path(), Permissions { listen: true, ..Default::default() });
        for ok in ["127.0.0.1", "::1", "[::1]", "localhost", "LOCALHOST", "127.1.2.3"] {
            assert!(on.check_listen(ok).is_ok(), "{ok}");
        }
        for no in ["0.0.0.0", "::", "192.168.1.5", "example.com", ""] {
            assert!(on.check_listen(no).is_err(), "{no:?}");
        }
    }

    #[test]
    fn programs_env_and_natives() {
        let d = tempfile::tempdir().unwrap();
        let p = policy(d.path(), Permissions { subprocess: vec!["git".into()], env: vec!["HOME".into()], ..Default::default() });
        assert!(p.check_run("git").is_ok());
        assert!(p.check_which("git").is_ok());
        let e = p.check_run("rm").unwrap_err();
        assert_eq!(e.message, "plugin demo may not run rm (add it to permissions.subprocess)");
        assert!(p.check_which("rm").is_err());
        // A program path is accepted when the name matches and it is not in a writable folder.
        if cfg!(unix) {
            assert!(p.check_run("/usr/bin/git").is_ok());
            assert!(p.check_run("bin/git").is_err());
            let data_git = d.path().join("data").join("git");
            std::fs::write(&data_git, "#!/bin/sh\n").unwrap();
            assert!(p.check_run(data_git.to_str().unwrap()).unwrap_err().message.contains("can write to"));
        }
        assert!(p.check_env("HOME").is_ok());
        let e = p.check_env("SECRET_TOKEN").unwrap_err();
        assert_eq!(e.message, "plugin demo may not read the environment variable SECRET_TOKEN (add it to permissions.env)");
        assert!(!p.env_allowed("PATH"));

        // Credentials: nothing before a provider is declared, then only that one, while the gate accepts it.
        demo_gate();
        let arg = |id: &str| json!({"provider": id});
        assert!(p.check_native("creds.get", &arg("mine")).is_err());
        p.declare_provider("mine");
        assert!(p.check_native("creds.get", &arg("mine")).is_ok());
        assert!(p.check_native("creds.oauth", &arg("mine")).is_ok());
        assert!(p.check_native("creds.get", &arg("other")).unwrap_err().message.contains("only those of its own provider, mine"));
        assert!(p.check_provider("mine").is_ok());
        // Pure natives pass; anything else registered by the host does not.
        assert!(p.check_native("http.statusMessage", &Value::Null).is_ok());
        assert!(p.check_native("gemini.convertTools", &Value::Null).is_ok());
        assert!(p.check_native("db.query", &Value::Null).unwrap_err().message.contains("'db.query'"));
    }

    #[test]
    fn a_declared_provider_the_gate_does_not_accept_gets_nothing() {
        demo_gate();
        let d = tempfile::tempdir().unwrap();
        let declared = |id: &str| {
            let p = policy(d.path(), Permissions::default());
            p.declare_provider(id);
            p
        };
        // The gate knows `mine` only: another id of the same plugin, and a path-like one, are refused.
        let e = declared("taken").check_provider("taken").unwrap_err();
        assert_eq!(e.message, "plugin demo may not use the credentials of provider taken (it is not accepted as this plugin's provider: a built-in provider or another plugin has that id, or the plugin is not running)");
        assert_eq!((e.permission, e.target.as_str()), ("credentials", "taken"));
        let e = declared("../mine").check_provider("../mine").unwrap_err();
        assert!(e.message.contains("its id is not a plain name"), "{}", e.message);
        assert!(declared("").check_provider("").is_err());
        assert!(declared("mine").check_provider("mine").is_ok());
    }

    #[test]
    fn natives_are_tagged_with_the_environment_permission() {
        let d = tempfile::tempdir().unwrap();
        let p = policy(d.path(), Permissions { env: vec!["A".into(), "B".into()], ..Default::default() });
        let mut arg = json!({"name": "x", SANDBOX_KEY: {"env": ["PATH"]}});
        p.tag_native_arg(&mut arg);
        assert_eq!(arg, json!({"name": "x", SANDBOX_KEY: {"env": ["A", "B"]}}), "the host's list replaces the code's");
        // Only an object can carry the key.
        for mut other in [json!([1, 2]), json!("text"), json!(null), json!(7)] {
            let before = other.clone();
            p.tag_native_arg(&mut other);
            assert_eq!(other, before);
        }
        let none = policy(d.path(), Permissions::default());
        let mut arg = json!({});
        none.tag_native_arg(&mut arg);
        assert_eq!(arg, json!({SANDBOX_KEY: {"env": []}}));
    }

    #[test]
    fn relative_permission_folders_are_rejected() {
        let d = tempfile::tempdir().unwrap();
        let sb = Sandbox {
            plugin: "demo".into(),
            root: d.path().into(),
            data_dir: d.path().join("data"),
            permissions: Permissions { fs: vec!["relative/dir".into()], ..Default::default() },
        };
        let e = Policy::new(sb, &d.path().join("index.ts")).err().unwrap();
        assert!(e.contains("must be an absolute path"), "{e}");
    }

    #[test]
    fn imports_stay_in_the_bundle_folder() {
        let d = tempfile::tempdir().unwrap();
        let p = policy(d.path(), Permissions::default());
        std::fs::write(d.path().join("bundle/lib.ts"), "").unwrap();
        std::fs::write(d.path().join("outside.ts"), "").unwrap();
        let jail = p.import_jail();
        assert!(jail.check(&d.path().join("bundle/lib.ts"), "./lib.ts").is_ok());
        let e = jail.check(&d.path().join("bundle/../outside.ts"), "../outside.ts").unwrap_err();
        assert!(e.message.starts_with("plugin demo may not import "), "{}", e.message);
        assert_eq!(e.message, "plugin demo may not import ../outside.ts (outside its folder)");
    }
}
