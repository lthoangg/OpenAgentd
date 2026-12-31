//! `credentials.yaml` — the one on-disk store for provider API keys, OAuth
//! accounts, and named secrets (MCP client secrets and `$VAR` values).
//!
//! Lookups give a variable exported in the server's real environment
//! precedence (a deployment pin), then the stored credential in use for the
//! provider. Nothing here writes to the process environment, so stored
//! secrets never reach shells, terminals, or plugins started by the server.
//!
//! Each provider holds a list of credentials. New sessions take turns across
//! them and stay on the one they got until it fails (see [`claim`]), since a
//! provider's prompt cache belongs to one account. A credential marked
//! `backup` serves only while no other one is ready.

use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

pub const FILE_NAME: &str = "credentials.yaml";
pub const SCHEMA_VERSION: u32 = 1;

const HEADER: &str = "# OpenAgentd credentials: provider keys, OAuth accounts and named secrets.\n\
# Keep this file private. Manage it in Settings -> Providers, or edit it while\n\
# the server is stopped. New sessions take turns across a provider's\n\
# credentials; one with `backup: true` is used only when the others are limited.\n";

/// The whole file.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct CredentialsFile {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default, deserialize_with = "null_default")]
    pub providers: IndexMap<String, Vec<Credential>>,
    #[serde(default, deserialize_with = "scalar_map")]
    pub secrets: IndexMap<String, String>,
    /// Keys the user gave the agent's removed `secret` tool (v3.59.0 to
    /// v3.67.0), kept as written so a rewrite or a downgrade loses none.
    /// Nothing reads them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_secrets: Option<Value>,
}

fn default_version() -> u32 {
    SCHEMA_VERSION
}

/// One API key set or OAuth account of a provider.
#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Credential {
    pub id: String,
    #[serde(default, deserialize_with = "null_default")]
    pub label: String,
    #[serde(default, skip_serializing_if = "is_false")]
    pub disabled: bool,
    /// Kept out of the rotation: used only while no other credential of the
    /// provider is ready.
    #[serde(default, skip_serializing_if = "is_false")]
    pub backup: bool,
    /// The provider refused this key ([`set_rejected`]). A new key starts
    /// without the mark.
    #[serde(default, skip_serializing_if = "is_false")]
    pub rejected: bool,
    /// Values named like the environment variables they stand in for
    /// (`OPENAI_API_KEY`, `ROUTER9_BASE_URL`, …).
    #[serde(default, skip_serializing_if = "IndexMap::is_empty", deserialize_with = "scalar_map")]
    pub values: IndexMap<String, String>,
    /// Provider-specific OAuth token document (same JSON shape the legacy
    /// `<provider>_oauth.json` files used).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth: Option<Value>,
}

fn is_false(b: &bool) -> bool {
    !*b
}

fn null_default<'de, D: Deserializer<'de>, T: Default + Deserialize<'de>>(d: D) -> Result<T, D::Error> {
    Ok(Option::<T>::deserialize(d)?.unwrap_or_default())
}

/// YAML turns `KEY: 0123` or `KEY: yes` into numbers and booleans; secrets
/// are always text, so accept any scalar and keep it as a string.
fn scalar_map<'de, D: Deserializer<'de>>(d: D) -> Result<IndexMap<String, String>, D::Error> {
    let raw = Option::<IndexMap<String, Value>>::deserialize(d)?.unwrap_or_default();
    let mut out = IndexMap::new();
    for (k, v) in raw {
        let s = match v {
            Value::Null => String::new(),
            Value::String(s) => s,
            Value::Bool(b) => b.to_string(),
            Value::Number(n) => n.to_string(),
            _ => return Err(serde::de::Error::custom(format!("'{k}' must be a single value"))),
        };
        out.insert(k, s);
    }
    Ok(out)
}

impl std::fmt::Debug for Credential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Credential")
            .field("id", &self.id)
            .field("label", &self.label)
            .field("disabled", &self.disabled)
            .field("backup", &self.backup)
            .field("values", &self.values.keys().collect::<Vec<_>>())
            .field("oauth", &self.oauth.as_ref().map(|_| "<redacted>"))
            .finish()
    }
}

impl std::fmt::Debug for CredentialsFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CredentialsFile").field("version", &self.version).field("providers", &self.providers).field("secrets", &self.secrets.keys().collect::<Vec<_>>()).finish()
    }
}

impl Credential {
    pub fn new(label: impl Into<String>) -> Self {
        Credential { id: new_id(), label: label.into(), ..Default::default() }
    }
    /// A stored, non-empty value.
    pub fn value(&self, name: &str) -> Option<&str> {
        self.values.get(name).map(String::as_str).filter(|v| !v.is_empty())
    }
    /// Whether it holds anything usable (a value or an OAuth document).
    pub fn has_secret(&self) -> bool {
        self.oauth.is_some() || self.values.values().any(|v| !v.is_empty())
    }
}

impl CredentialsFile {
    pub fn provider(&self, provider_id: &str) -> &[Credential] {
        self.providers.get(provider_id).map(Vec::as_slice).unwrap_or(&[])
    }
    pub fn provider_mut(&mut self, provider_id: &str) -> &mut Vec<Credential> {
        self.providers.entry(provider_id.to_string()).or_default()
    }
    pub fn find(&self, provider_id: &str, id: &str) -> Option<&Credential> {
        self.provider(provider_id).iter().find(|c| c.id == id)
    }
    pub fn find_mut(&mut self, provider_id: &str, id: &str) -> Option<&mut Credential> {
        self.providers.get_mut(provider_id)?.iter_mut().find(|c| c.id == id)
    }
    /// Remove one credential; drops the provider key when it was the last.
    pub fn remove(&mut self, provider_id: &str, id: &str) -> Option<Credential> {
        let list = self.providers.get_mut(provider_id)?;
        let i = list.iter().position(|c| c.id == id)?;
        let c = list.remove(i);
        if list.is_empty() {
            self.providers.shift_remove(provider_id);
        }
        Some(c)
    }
    /// Credentials that may serve requests, in stored order.
    pub fn enabled(&self, provider_id: &str) -> Vec<&Credential> {
        self.provider(provider_id).iter().filter(|c| !c.disabled).collect()
    }
    /// Sign out of every OAuth account of a provider (signed in, or revoked
    /// and awaiting a reconnect), keeping its pasted keys and tokens.
    /// Returns how many were removed.
    pub fn remove_oauth_accounts(&mut self, provider_id: &str) -> usize {
        let ids: Vec<String> = self.provider(provider_id).iter().filter(|c| c.oauth.is_some() || c.values.is_empty()).map(|c| c.id.clone()).collect();
        ids.iter().filter(|id| self.remove(provider_id, id).is_some()).count()
    }

    pub fn parse(text: &str) -> Result<Self, CredentialsError> {
        let v = crate::pyyaml::safe_load(text).map_err(|e| CredentialsError::Malformed(yaml_problem(&e.message)))?;
        if v.is_null() {
            return Ok(Self { version: SCHEMA_VERSION, ..Default::default() });
        }
        if !v.is_object() {
            return Err(CredentialsError::Malformed("the top level must be a mapping".into()));
        }
        let f: Self = serde_path_to_error::deserialize(v).map_err(|e| {
            let (place, problem) = (e.path().to_string(), shape_problem(&e.inner().to_string()));
            CredentialsError::Malformed(if place == "." { problem } else { format!("{place}: {problem}") })
        })?;
        if f.version > SCHEMA_VERSION {
            return Err(CredentialsError::Malformed(format!("version {} is newer than this OpenAgentd supports ({SCHEMA_VERSION}); upgrade OpenAgentd", f.version)));
        }
        let mut seen = std::collections::HashSet::new();
        for (p, list) in &f.providers {
            for c in list {
                if c.id.trim().is_empty() {
                    return Err(CredentialsError::Malformed(format!("a credential of '{p}' has no id")));
                }
                if !seen.insert((p.as_str(), c.id.as_str())) {
                    return Err(CredentialsError::Malformed(format!("'{p}' lists credential id '{}' twice", c.id)));
                }
            }
        }
        Ok(f)
    }

    pub fn to_yaml(&self) -> String {
        let mut v = serde_json::to_value(self).unwrap_or(Value::Null);
        if let Some(o) = v.as_object_mut() {
            if o.get("secrets").and_then(|s| s.as_object()).is_some_and(|s| s.is_empty()) {
                o.remove("secrets");
            }
        }
        format!("{HEADER}{}", crate::pyyaml::safe_dump(&v))
    }
}

/// A YAML error as its position only. The parser's own text quotes the line
/// it stopped on, which in this file can be a key or token; a
/// [`CredentialsError`] goes to the log and to HTTP answers, so it says where
/// the file is wrong and repeats nothing from it but key names.
fn yaml_problem(message: &str) -> String {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"line (\d+), column (\d+)").unwrap());
    match re.captures(message) {
        Some(c) => format!("YAML syntax error at line {}, column {}", &c[1], &c[2]),
        None => "YAML syntax error".into(),
    }
}

/// A serde error without the value it quotes (`invalid type: string "sk-…",
/// expected a sequence`). Only texts known to hold no value pass through.
fn shape_problem(inner: &str) -> String {
    if inner.starts_with("invalid type: ") || inner.starts_with("invalid value: ") {
        return match inner.rsplit_once(", expected ") {
            Some((_, expected)) => format!("expected {expected}"),
            None => "has the wrong type".into(),
        };
    }
    if inner.starts_with("missing field ") || inner.ends_with("must be a single value") || inner.ends_with("must be a list of projects") {
        return inner.to_string();
    }
    "has the wrong shape".into()
}

#[derive(Debug, Clone, thiserror::Error)]
pub enum CredentialsError {
    #[error("credentials.yaml is not valid: {0}")]
    Malformed(String),
    #[error("credentials.yaml: {0}")]
    Io(String),
}

impl From<CredentialsError> for std::io::Error {
    fn from(e: CredentialsError) -> Self {
        std::io::Error::other(e.to_string())
    }
}

/// `cred_` + 8 hex characters.
pub fn new_id() -> String {
    format!("cred_{}", &uuid::Uuid::new_v4().simple().to_string()[..8])
}

// ── File access ─────────────────────────────────────────────────────────────

/// `{config_dir}/credentials.yaml`.
pub fn path() -> PathBuf {
    crate::settings().config_dir.join(FILE_NAME)
}

type CacheEntry = (Option<SystemTime>, u64, Arc<CredentialsFile>);

fn cache() -> &'static Mutex<HashMap<PathBuf, CacheEntry>> {
    static C: OnceLock<Mutex<HashMap<PathBuf, CacheEntry>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// Read the file at `path` (cached until its size or mtime changes). A
/// missing file is an empty store; an unreadable or invalid one is an error.
pub fn load_from(path: &Path) -> Result<Arc<CredentialsFile>, CredentialsError> {
    let meta = match std::fs::metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            cache().lock().unwrap().remove(path);
            return Ok(Arc::new(CredentialsFile { version: SCHEMA_VERSION, ..Default::default() }));
        }
        Err(e) => return Err(CredentialsError::Io(e.to_string())),
    };
    let (mtime, len) = (meta.modified().ok(), meta.len());
    if let Some((m, l, f)) = cache().lock().unwrap().get(path) {
        if *m == mtime && *l == len && mtime.is_some() {
            return Ok(f.clone());
        }
    }
    let text = std::fs::read_to_string(path).map_err(|e| CredentialsError::Io(e.to_string()))?;
    let f = Arc::new(CredentialsFile::parse(&text)?);
    cache().lock().unwrap().insert(path.to_path_buf(), (mtime, len, f.clone()));
    Ok(f)
}

/// The active store; see [`load_from`].
pub fn load() -> Result<Arc<CredentialsFile>, CredentialsError> {
    load_from(&path())
}

/// The active store for reads that must not fail. An invalid file reads as
/// empty here (logged once per change); writes refuse to touch it.
pub fn snapshot() -> Arc<CredentialsFile> {
    snapshot_from(&path())
}

pub fn snapshot_from(path: &Path) -> Arc<CredentialsFile> {
    match load_from(path) {
        Ok(f) => f,
        Err(e) => {
            static LAST: Mutex<String> = Mutex::new(String::new());
            let msg = e.to_string();
            let mut last = LAST.lock().unwrap();
            if *last != msg {
                tracing::error!("credentials_unreadable path={} error={}", path.display(), msg);
                *last = msg;
            }
            Arc::new(CredentialsFile::default())
        }
    }
}

fn write_lock() -> &'static Mutex<()> {
    static L: Mutex<()> = Mutex::new(());
    &L
}

/// Read-modify-write under a process lock and an advisory file lock (the
/// CLI and the server may both write). The closure sees the latest file;
/// nothing is written when it leaves the store unchanged.
pub fn update_at<R>(path: &Path, f: impl FnOnce(&mut CredentialsFile) -> R) -> Result<R, CredentialsError> {
    let _g = write_lock().lock().unwrap_or_else(|p| p.into_inner());
    let io = |e: std::io::Error| CredentialsError::Io(e.to_string());
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(parent).map_err(io)?;
    let lock_path = parent.join(format!(".{FILE_NAME}.lock"));
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).truncate(false).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let lock = opts.open(&lock_path).map_err(io)?;
    lock.lock().map_err(io)?;
    let current = match std::fs::read_to_string(path) {
        Ok(t) => CredentialsFile::parse(&t)?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => CredentialsFile { version: SCHEMA_VERSION, ..Default::default() },
        Err(e) => return Err(io(e)),
    };
    let mut next = current.clone();
    let r = f(&mut next);
    // What the provider said was about the values it was sent.
    for (provider_id, credentials) in &mut next.providers {
        for c in credentials.iter_mut().filter(|c| c.rejected) {
            c.rejected = current.find(provider_id, &c.id).is_some_and(|before| before.values == c.values);
        }
    }
    if next != current {
        next.version = SCHEMA_VERSION;
        crate::secret_files::write_secret_file(path, &next.to_yaml()).map_err(io)?;
        cache().lock().unwrap().remove(path);
    }
    let _ = lock.unlock();
    Ok(r)
}

/// [`update_at`] on the active store.
pub fn update<R>(f: impl FnOnce(&mut CredentialsFile) -> R) -> Result<R, CredentialsError> {
    update_at(&path(), f)
}

// Assignments stay process-local. Only timed quota waits cross processes.
mod cooldowns;
pub use cooldowns::enable_shared_cooldowns;

/// Why a credential is being skipped for now.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Cooldown {
    /// Unix seconds when it becomes eligible again.
    pub until: f64,
    /// `rate_limit`, `quota`, `spend_limit`, `usage_limit`, or `auth`.
    pub reason: String,
}

/// Why a credential is cooling because a usage reading said its account is
/// at a limit, not because a request was refused. Its own reason, so a
/// reading's cooldown lifts when a later reading says the account has room,
/// while one a refused request set stays until it expires.
const USAGE_LIMIT: &str = "usage_limit";

/// How long a session keeps its credential after its last request. Any
/// prompt cache is gone by then, so it may as well take a new turn.
const SESSION_IDLE_S: f64 = 24.0 * 3600.0;

/// The credential one session's requests go to.
struct Assigned {
    id: String,
    /// Unix seconds of the session's latest request.
    used_at: f64,
}

#[derive(Default)]
struct PoolState {
    /// provider → the rotation credential given out last.
    last: HashMap<String, String>,
    /// (provider, session) → the credential it is on.
    sessions: HashMap<(String, String), Assigned>,
    cooldowns: HashMap<(String, String), Cooldown>,
    shared: HashMap<String, Cooldown>,
    /// (provider, credential) → until when (unix seconds) its last usage
    /// reading says it is nearly full.
    nearly_full: HashMap<(String, String), f64>,
}

impl PoolState {
    fn cooldown(&self, provider_id: &str, id: &str) -> Option<&Cooldown> {
        let local = self.cooldowns.get(&(provider_id.to_string(), id.to_string()));
        let shared = (!self.shared.is_empty()).then(|| self.shared.get(&cooldowns::key(provider_id, id))).flatten();
        local.into_iter().chain(shared).max_by(|a, b| a.until.total_cmp(&b.until)).filter(|c| c.until > now_s())
    }

    fn ready(&self, provider_id: &str, c: &Credential) -> bool {
        self.cooldown(provider_id, &c.id).is_none()
    }

    fn has_room(&self, provider_id: &str, c: &Credential) -> bool {
        self.nearly_full.get(&(provider_id.to_string(), c.id.clone())).is_none_or(|until| *until <= now_s())
    }

    /// The credential whose turn it is: the next ready one in the rotation
    /// with room, else the next ready one, else the first ready backup, else
    /// the one that recovers first.
    fn next<'a>(&self, provider_id: &str, enabled: &[&'a Credential]) -> Option<&'a Credential> {
        let last = self.last.get(provider_id).and_then(|id| enabled.iter().position(|c| c.id == *id));
        let (head, tail) = enabled.split_at(last.map_or(0, |i| i + 1));
        let turns = || tail.iter().chain(head).copied().filter(|c| !c.backup && self.ready(provider_id, c));
        let turn = turns().find(|c| self.has_room(provider_id, c)).or_else(|| turns().next());
        let until = |c: &Credential| self.cooldown(provider_id, &c.id).map_or(0.0, |c| c.until);
        turn.or_else(|| enabled.iter().copied().find(|c| self.ready(provider_id, c))).or_else(|| enabled.iter().copied().min_by(|a, b| until(a).total_cmp(&until(b))))
    }

    /// The credential `session` is on, while it may stay there: ready, and
    /// not a backup once a rotation credential is ready again.
    fn held<'a>(&self, provider_id: &str, session: &str, enabled: &[&'a Credential]) -> Option<&'a Credential> {
        let on = self.sessions.get(&(provider_id.to_string(), session.to_string()))?;
        let c = enabled.iter().copied().find(|c| c.id == on.id && self.ready(provider_id, c))?;
        let relieved = c.backup && enabled.iter().any(|o| !o.backup && self.ready(provider_id, o));
        (!relieved).then_some(c)
    }

    fn assign(&mut self, provider_id: &str, session: &str, c: &Credential) {
        let now = now_s();
        let key = (provider_id.to_string(), session.to_string());
        let moved = self.sessions.get(&key).is_none_or(|on| on.id != c.id);
        if moved {
            self.sessions.retain(|_, on| now - on.used_at < SESSION_IDLE_S);
            if !c.backup {
                self.last.insert(provider_id.to_string(), c.id.clone());
            }
        }
        self.sessions.insert(key, Assigned { id: c.id.clone(), used_at: now });
    }
}

fn state() -> &'static Mutex<PoolState> {
    static S: OnceLock<Mutex<PoolState>> = OnceLock::new();
    S.get_or_init(Default::default)
}

pub fn now_s() -> f64 {
    SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

/// Skip `id` until `until` (unix seconds). A later deadline wins.
pub fn set_cooldown(provider_id: &str, id: &str, until: f64, reason: &str) {
    let value = Cooldown { until, reason: reason.to_string() };
    if matches!(reason, "rate_limit" | "quota" | "spend_limit" | "usage_limit") && cooldowns::save(provider_id, id, Some(&value)) {
        return;
    }
    let mut s = state().lock().unwrap();
    let key = (provider_id.to_string(), id.to_string());
    let keep = s.cooldowns.get(&key).is_some_and(|c| c.until >= until);
    if !keep {
        s.cooldowns.insert(key, value);
    }
}

/// The active cooldown of a credential.
pub fn cooldown(provider_id: &str, id: &str) -> Option<Cooldown> {
    cooldowns::refresh();
    state().lock().unwrap().cooldown(provider_id, id).cloned()
}

pub fn clear_cooldown(provider_id: &str, id: &str) {
    cooldowns::save(provider_id, id, None);
    state().lock().unwrap().cooldowns.remove(&(provider_id.to_string(), id.to_string()));
}

/// Record what the provider answered to the key `values` of credential `id`:
/// refused, or accepted. Kept in the file, so Settings still says so after a
/// restart. Nothing is written when that is what it says already, or when the
/// key was replaced since the request went out.
pub fn set_rejected(provider_id: &str, id: &str, values: &IndexMap<String, String>, rejected: bool) {
    let changes = |c: &Credential| c.rejected != rejected && c.values == *values;
    if !snapshot().find(provider_id, id).is_some_and(changes) {
        return;
    }
    let saved = update(|f| {
        if let Some(c) = f.find_mut(provider_id, id).filter(|c| changes(c)) {
            c.rejected = rejected;
        }
    });
    if !rejected {
        // The wait its refusal started is over too.
        clear_cooldown(provider_id, id);
    }
    match saved {
        Ok(()) => tracing::info!("provider_credential_rejected provider={} credential={} rejected={}", provider_id, id, rejected),
        Err(e) => tracing::warn!("provider_credential_rejected_not_saved provider={} credential={} error={}", provider_id, id, e),
    }
}

/// What a usage reading says of a credential: nearly full until `until` (unix
/// seconds), or `None` with room. New sessions pass a nearly full one over, so
/// they do not start there only to move, and lose their cache, soon after. The
/// sessions already on it stay until it is really out.
pub fn note_nearly_full(provider_id: &str, id: &str, until: Option<f64>) {
    let mut s = state().lock().unwrap();
    let key = (provider_id.to_string(), id.to_string());
    match until {
        Some(at) => s.nearly_full.insert(key, at),
        None => s.nearly_full.remove(&key),
    };
}

/// What a usage reading says of a credential: an account-wide limit is
/// reached until `until` (unix seconds), or the account has room again
/// (`None`). The pool skips it like any cooldown — a new session starts
/// elsewhere, and a session on it moves on. Only a reading's own cooldown
/// lifts with a later reading; one a refused request set stays.
pub fn note_usage_limit(provider_id: &str, id: &str, until: Option<f64>) {
    match until {
        Some(at) => set_cooldown(provider_id, id, at, USAGE_LIMIT),
        // A refusal's cooldown, or one that replaced the reading's with a
        // longer deadline, stays: only the reading's own lifts.
        None if cooldown(provider_id, id).is_some_and(|c| c.reason == USAGE_LIMIT) => clear_cooldown(provider_id, id),
        None => {}
    }
}

/// The credential the next new session starts on (see [`claim`]). Read-only:
/// it takes no turn, so requests outside a session (a connection test, a web
/// search) use it too. `None` only when nothing is enabled.
pub fn select<'a>(provider_id: &str, enabled: &[&'a Credential]) -> Option<&'a Credential> {
    cooldowns::refresh();
    state().lock().unwrap().next(provider_id, enabled)
}

/// The credential `session`'s next request goes to. It stays on the one it
/// has while that is ready; a new session, or one whose credential is
/// cooling, takes the next turn in the rotation. A backup is given out only
/// while no rotation credential is ready, and left as soon as one is.
///
/// Choosing and recording happen under one lock, so two sessions starting at
/// once get different credentials. With everything cooling, the one that
/// recovers first is returned and nothing is recorded.
pub fn claim<'a>(provider_id: &str, session: &str, enabled: &[&'a Credential]) -> Option<&'a Credential> {
    cooldowns::refresh();
    let mut s = state().lock().unwrap();
    let c = s.held(provider_id, session, enabled).or_else(|| s.next(provider_id, enabled))?;
    if s.ready(provider_id, c) {
        s.assign(provider_id, session, c);
    }
    Some(c)
}

/// Put `session` on `c`: the credential its request went to after the
/// claimed one could not be used.
pub fn assign(provider_id: &str, session: &str, c: &Credential) {
    state().lock().unwrap().assign(provider_id, session, c);
}

/// Seconds until the earliest cooling credential (other than `except`)
/// recovers; `None` when one is ready now or none is cooling. A spend cap
/// does not lift with time, so credentials cooling for one are left out:
/// with only those left, there is nothing to wait for.
pub fn earliest_recovery(provider_id: &str, enabled: &[&Credential], except: Option<&str>) -> Option<f64> {
    let now = now_s();
    let mut best: Option<f64> = None;
    for c in enabled.iter().filter(|c| Some(c.id.as_str()) != except) {
        let cd = cooldown(provider_id, &c.id)?;
        if cd.reason == "spend_limit" {
            continue;
        }
        let wait = cd.until - now;
        best = Some(best.map_or(wait, |b: f64| b.min(wait)));
    }
    best
}

// ── Lookups ─────────────────────────────────────────────────────────────────

/// A non-empty value the user exported before starting the server (values
/// a `.env` file put into the environment are not counted).
pub fn env_override(name: &str) -> Option<String> {
    crate::env::os_environ(name).filter(|v| !v.is_empty())
}

/// The credential the next new session of `provider_id` uses (see [`select`]).
pub fn active(provider_id: &str) -> Option<Credential> {
    let f = snapshot();
    let enabled = f.enabled(provider_id);
    select(provider_id, &enabled).cloned()
}

/// Resolve `name`: exported environment, then the active credential of
/// `provider_id` (or, without one, of whichever provider stores `name`),
/// then the named secrets. Empty when unset.
pub fn lookup(provider_id: Option<&str>, name: &str) -> String {
    if let Some(v) = env_override(name) {
        return v;
    }
    stored(provider_id, name).unwrap_or_default()
}

/// What the credential next in turn for `provider_id` (see [`select`]) stores under `name`.
fn active_value(f: &CredentialsFile, provider_id: &str, name: &str) -> Option<String> {
    let enabled = f.enabled(provider_id);
    select(provider_id, &enabled).and_then(|c| c.value(name)).map(String::from)
}

/// [`lookup`] without the environment.
pub fn stored(provider_id: Option<&str>, name: &str) -> Option<String> {
    let f = snapshot();
    let hit = match provider_id.filter(|p| !p.is_empty()) {
        Some(pid) => active_value(&f, pid, name),
        None => f.providers.keys().find_map(|pid| active_value(&f, pid, name)),
    };
    hit.or_else(|| f.secrets.get(name).filter(|v| !v.is_empty()).cloned())
}

/// The named secret `name` only, never a provider's key.
pub fn stored_secret(name: &str) -> Option<String> {
    snapshot().secrets.get(name).filter(|v| !v.is_empty()).cloned()
}

/// [`stored`] for exactly `provider_id`, for callers that must not read beyond one provider's own
/// credential (a plugin bundle's code): an empty id finds nothing instead of searching every provider, and
/// the named secrets (MCP client secrets and the like) are never consulted.
pub fn stored_exact(provider_id: &str, name: &str) -> Option<String> {
    stored_exact_in(&snapshot(), provider_id, name)
}

fn stored_exact_in(f: &CredentialsFile, provider_id: &str, name: &str) -> Option<String> {
    if provider_id.is_empty() {
        return None;
    }
    active_value(f, provider_id, name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cred(id: &str, key: &str) -> Credential {
        let mut c = Credential { id: id.into(), label: id.into(), ..Default::default() };
        c.values.insert("OPENAI_API_KEY".into(), key.into());
        c
    }

    #[test]
    fn round_trips_through_yaml_and_keeps_order() {
        let mut f = CredentialsFile { version: 1, ..Default::default() };
        f.provider_mut("openai").push(cred("b", "sk-2"));
        f.provider_mut("openai").push(cred("a", "sk-1"));
        let mut oauth = Credential { id: "c".into(), label: "me@example.com".into(), ..Default::default() };
        oauth.oauth = Some(serde_json::json!({"access_token": "t", "refresh_token": "r", "expires_at": 1730000000.5, "account_id": null}));
        f.provider_mut("codex").push(oauth);
        f.secrets.insert("X_MCP_CLIENT_SECRET".into(), "s".into());
        let text = f.to_yaml();
        assert!(text.starts_with("# OpenAgentd credentials"));
        let back = CredentialsFile::parse(&text).unwrap();
        assert_eq!(back, f);
        assert_eq!(back.provider("openai").iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["b", "a"]);
    }

    #[test]
    fn a_new_key_starts_without_the_rejected_mark() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("credentials.yaml");
        update_at(&p, |f| f.provider_mut("openai").push(cred("a", "sk-1"))).unwrap();
        update_at(&p, |f| f.find_mut("openai", "a").unwrap().rejected = true).unwrap();
        update_at(&p, |f| f.find_mut("openai", "a").unwrap().label = "Work".into()).unwrap();
        assert!(load_from(&p).unwrap().provider("openai")[0].rejected, "a rename keeps it");
        update_at(&p, |f| f.find_mut("openai", "a").unwrap().values.insert("OPENAI_API_KEY".into(), "sk-2".into())).unwrap();
        assert!(!load_from(&p).unwrap().provider("openai")[0].rejected);
        assert!(!std::fs::read_to_string(&p).unwrap().contains("rejected"), "nothing is written for a good key");
    }

    #[test]
    fn yaml_scalars_that_look_like_numbers_stay_text() {
        let f = CredentialsFile::parse("providers:\n  openai:\n  - id: a\n    values:\n      OPENAI_API_KEY: 0123\n      FLAG: yes\n").unwrap();
        let c = &f.provider("openai")[0];
        assert_eq!(c.value("FLAG"), Some("true"));
        assert_eq!(c.value("OPENAI_API_KEY"), Some("83"), "YAML 1.1 octal; still a string, never a parse error");
    }

    #[test]
    fn malformed_files_are_errors_not_empty_stores() {
        assert!(matches!(CredentialsFile::parse("providers: [1, 2"), Err(CredentialsError::Malformed(_))));
        assert!(matches!(CredentialsFile::parse("- a\n- b\n"), Err(CredentialsError::Malformed(_))));
        assert!(matches!(CredentialsFile::parse("providers:\n  openai:\n  - label: x\n"), Err(CredentialsError::Malformed(_))));
        assert!(matches!(CredentialsFile::parse("providers:\n  openai:\n  - id: a\n  - id: a\n"), Err(CredentialsError::Malformed(_))));
        assert!(matches!(CredentialsFile::parse("version: 99\n"), Err(CredentialsError::Malformed(_))));
        assert_eq!(CredentialsFile::parse("").unwrap().providers.len(), 0);
    }

    /// `agent_secrets` (written by v3.59.0 to v3.67.0) is not read any more,
    /// but a rewrite for another change keeps it as it was.
    #[test]
    fn a_rewrite_keeps_the_agent_secrets_section() {
        let text = "agent_secrets:\n  GH_TOKEN:\n  - id: s1\n    value: ghp_kept_value_0001\n    projects:\n    - '*'\n    source: chat\n";
        let mut f = CredentialsFile::parse(text).unwrap();
        let before = f.agent_secrets.clone().expect("kept");
        f.secrets.insert("OTHER".into(), "x".into());
        let again = CredentialsFile::parse(&f.to_yaml()).unwrap();
        assert_eq!(again.agent_secrets, Some(before));
        assert_eq!(CredentialsFile::parse("version: 1\n").unwrap().agent_secrets, None);
        assert!(!CredentialsFile::default().to_yaml().contains("agent_secrets"));
    }

    /// The message goes to the log, which the agent may read, and to HTTP
    /// answers. It says where the file is wrong and repeats none of it.
    #[test]
    fn a_malformed_file_error_names_the_place_and_never_a_value() {
        const SECRET: &str = "sk-live-9f3aXQ";
        let cases = [
            // An unclosed quote: the YAML error's own text quotes the line.
            ("providers:\n  openai:\n  - id: a\n    values:\n      OPENAI_API_KEY: \"SECRET\n", "line 5"),
            ("secrets:\n  TOKEN: [SECRET\n", "line 2"),
            ("secrets:\n  TOKEN: *SECRET\n", "line 2"),
            // Valid YAML of the wrong shape: serde's text quotes the value.
            ("providers:\n  openai: SECRET\n", "providers.openai"),
            ("providers:\n  openai:\n  - id: a\n    disabled: SECRET\n", "providers.openai[0].disabled"),
            ("providers:\n  openai:\n  - id: a\n    values: SECRET\n", "providers.openai[0].values"),
            ("version: SECRET\n", "version"),
            ("secrets: SECRET\n", "secrets"),
        ];
        for (text, place) in cases {
            let e = CredentialsFile::parse(&text.replace("SECRET", SECRET)).unwrap_err().to_string();
            assert!(!e.contains(SECRET), "{e}");
            assert!(e.contains(place), "{e:?} should name {place}");
        }
        // A nested value under a key that takes one value is named by its key.
        let e = CredentialsFile::parse("secrets:\n  TOKEN:\n    nested: x\n").unwrap_err().to_string();
        assert_eq!(e, "credentials.yaml is not valid: secrets: 'TOKEN' must be a single value");
    }

    #[test]
    fn debug_output_never_contains_secret_values() {
        let mut c = cred("a", "sk-very-secret");
        c.oauth = Some(serde_json::json!({"access_token": "oauth-secret"}));
        let mut f = CredentialsFile::default();
        f.provider_mut("openai").push(c);
        f.secrets.insert("S".into(), "named-secret".into());
        let dbg = format!("{f:?}");
        assert!(!dbg.contains("sk-very-secret") && !dbg.contains("oauth-secret") && !dbg.contains("named-secret"), "{dbg}");
    }

    #[test]
    fn update_writes_owner_only_and_skips_no_op_writes() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join(FILE_NAME);
        update_at(&p, |_| ()).unwrap();
        assert!(!p.exists(), "an unchanged store is not written");
        update_at(&p, |f| f.provider_mut("openai").push(cred("a", "sk-1"))).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&p).unwrap().permissions().mode() & 0o777, 0o600);
        }
        assert_eq!(load_from(&p).unwrap().provider("openai")[0].value("OPENAI_API_KEY"), Some("sk-1"));
        update_at(&p, |f| f.find_mut("openai", "a").unwrap().values.insert("OPENAI_API_KEY".into(), "sk-2".into())).unwrap();
        assert_eq!(load_from(&p).unwrap().provider("openai")[0].value("OPENAI_API_KEY"), Some("sk-2"), "the read cache sees the new write");
    }

    #[test]
    fn update_refuses_to_overwrite_a_malformed_file() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join(FILE_NAME);
        std::fs::write(&p, "providers: [").unwrap();
        assert!(update_at(&p, |f| f.secrets.insert("A".into(), "b".into())).is_err());
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "providers: [");
        assert!(load_from(&p).is_err());
        assert!(snapshot_from(&p).providers.is_empty());
    }

    fn backup(id: &str) -> Credential {
        Credential { backup: true, ..cred(id, id) }
    }

    fn cool(pid: &str, id: &str, secs: f64) {
        set_cooldown(pid, id, now_s() + secs, "quota");
    }

    #[test]
    fn new_sessions_take_turns_and_each_stays_on_its_credential() {
        let pid = "test-turns";
        let (a, b, c, spare) = (cred("a", "1"), cred("b", "2"), cred("c", "3"), backup("spare"));
        let enabled = vec![&a, &spare, &b, &c];
        let on = |s: &str| claim(pid, s, &enabled).unwrap().id.clone();
        assert_eq!(["s1", "s2", "s3", "s4"].map(on), ["a", "b", "c", "a"], "in turn, never the backup");
        assert_eq!(["s2", "s2", "s1", "s3"].map(on), ["b", "b", "a", "c"], "an open session keeps its credential");
        assert_eq!(on("s5"), "b", "their requests took no turn");
    }

    #[test]
    fn a_limit_spreads_its_sessions_over_the_others_and_they_stay_there() {
        let pid = "test-spread";
        let (a, b, c) = (cred("a", "1"), cred("b", "2"), cred("c", "3"));
        let enabled = vec![&a, &b, &c];
        let on = |s: &str| claim(pid, s, &enabled).unwrap().id.clone();
        for s in ["s1", "s2", "s3", "s4"] {
            on(s);
        }
        cool(pid, "a", 60.0);
        assert_eq!(["s1", "s4"].map(on), ["b", "c"], "the two sessions on a part ways");
        clear_cooldown(pid, "a");
        assert_eq!(["s1", "s4"].map(on), ["b", "c"], "a recovered, but moving back would lose their cache");
    }

    /// Four keys in rotation and one backup: the backup serves only while all
    /// four are limited, and is left as soon as one of them recovers.
    #[test]
    fn the_backup_serves_only_while_every_rotation_credential_is_limited() {
        let pid = "test-backup";
        let keys = ["k1", "k2", "k3", "k4"].map(|k| cred(k, k));
        let spare = backup("spare");
        let mut enabled: Vec<&Credential> = keys.iter().collect();
        enabled.insert(0, &spare);
        let on = |s: &str| claim(pid, s, &enabled).unwrap().id.clone();
        assert_eq!(on("s1"), "k1");
        for k in ["k1", "k2", "k3"] {
            cool(pid, k, 60.0);
        }
        assert_eq!(["s1", "s2"].map(on), ["k4", "k4"], "one key is left: the backup waits");
        cool(pid, "k4", 60.0);
        assert_eq!(["s1", "s2", "s3"].map(on), ["spare", "spare", "spare"]);
        assert_eq!(select(pid, &enabled).unwrap().id, "spare");
        clear_cooldown(pid, "k3");
        assert_eq!(["s1", "s2", "s4"].map(on), ["k3", "k3", "k3"], "one key reset: everyone leaves the backup");
    }

    #[test]
    fn a_nearly_full_credential_is_passed_over_for_new_sessions_only() {
        let pid = "test-nearly-full";
        let (a, b, spare) = (cred("a", "1"), cred("b", "2"), backup("spare"));
        let enabled = vec![&a, &b, &spare];
        let on = |s: &str| claim(pid, s, &enabled).unwrap().id.clone();
        assert_eq!(on("s1"), "a");
        note_nearly_full(pid, "a", Some(now_s() + 60.0));
        assert_eq!(["s2", "s3", "s1"].map(on), ["b", "b", "a"], "s1 stays: a still works");
        note_nearly_full(pid, "b", Some(now_s() + 60.0));
        assert_eq!(on("s4"), "a", "all nearly full: still before the backup");
        note_nearly_full(pid, "a", Some(now_s() - 1.0));
        assert_eq!(["s5", "s6"].map(on), ["a", "a"], "an old reading no longer counts");
        note_nearly_full(pid, "b", None);
        assert_eq!(on("s7"), "b");
    }

    /// A usage reading that says an account-wide limit is reached cools the
    /// account until its reset, like a refusal would: a new session starts
    /// elsewhere instead of there only to be refused and move on.
    #[test]
    fn a_usage_reading_cools_the_account_until_its_limit_resets() {
        let pid = "test-usage-limit";
        let (a, b) = (cred("a", "1"), cred("b", "2"));
        let enabled = vec![&a, &b];
        note_usage_limit(pid, "a", Some(now_s() + 600.0));
        assert_eq!(cooldown(pid, "a").unwrap().reason, "usage_limit");
        assert_eq!(select(pid, &enabled).unwrap().id, "b", "a new session starts elsewhere");
        assert_eq!(claim(pid, "s1", &enabled).unwrap().id, "b");
    }

    /// A longer cooldown stays: a reading never shortens one a refusal set,
    /// and a refusal never shortens one a reading set.
    #[test]
    fn a_longer_cooldown_stays_when_another_arrives() {
        let pid = "test-usage-limit-longer";
        set_cooldown(pid, "a", now_s() + 3600.0, "quota");
        note_usage_limit(pid, "a", Some(now_s() + 600.0));
        let cd = cooldown(pid, "a").unwrap();
        assert_eq!(cd.reason, "quota", "a refusal's longer wait stays");
        assert!(cd.until > now_s() + 3000.0);
        note_usage_limit(pid, "b", Some(now_s() + 3600.0));
        set_cooldown(pid, "b", now_s() + 60.0, "rate_limit");
        assert_eq!(cooldown(pid, "b").unwrap().reason, "usage_limit", "the reading's longer wait stays");
    }

    /// A later reading that says the account has room lifts only the
    /// cooldown a reading set; one a refused request set stays.
    #[test]
    fn a_room_reading_lifts_only_the_cooldown_a_reading_set() {
        let pid = "test-usage-limit-room";
        note_usage_limit(pid, "a", Some(now_s() + 600.0));
        note_usage_limit(pid, "a", None);
        assert!(cooldown(pid, "a").is_none(), "the reading's own cooldown lifts");
        set_cooldown(pid, "b", now_s() + 600.0, "quota");
        note_usage_limit(pid, "b", None);
        assert_eq!(cooldown(pid, "b").unwrap().reason, "quota", "a refusal's stays");
        note_usage_limit(pid, "c", Some(now_s() + 60.0));
        set_cooldown(pid, "c", now_s() + 3600.0, "quota");
        note_usage_limit(pid, "c", None);
        assert_eq!(cooldown(pid, "c").unwrap().reason, "quota", "a refusal that replaced it stays");
    }

    /// With every account at its limit the fallback stays: the one that
    /// recovers first serves, as when every cooldown came from a refusal.
    #[test]
    fn when_every_account_is_at_its_limit_the_first_to_recover_is_chosen() {
        let pid = "test-usage-limit-all";
        let (a, b) = (cred("a", "1"), cred("b", "2"));
        let enabled = vec![&a, &b];
        note_usage_limit(pid, "a", Some(now_s() + 600.0));
        note_usage_limit(pid, "b", Some(now_s() + 60.0));
        assert_eq!(select(pid, &enabled).unwrap().id, "b");
        assert_eq!(claim(pid, "s1", &enabled).unwrap().id, "b");
        let wait = earliest_recovery(pid, &enabled, None).unwrap();
        assert!((50.0..=60.0).contains(&wait), "{wait}");
    }

    #[test]
    fn several_backups_are_used_in_list_order() {
        let pid = "test-backups-only";
        let (a, b) = (backup("a"), backup("b"));
        let enabled = vec![&a, &b];
        let on = |s: &str| claim(pid, s, &enabled).unwrap().id.clone();
        assert_eq!(["s1", "s2"].map(on), ["a", "a"], "backups do not take turns");
        cool(pid, "a", 60.0);
        assert_eq!(on("s1"), "b");
        clear_cooldown(pid, "a");
        assert_eq!(["s1", "s3"].map(on), ["b", "a"], "s1 keeps its cache on b");
    }

    #[test]
    fn when_everything_cools_down_the_first_to_recover_is_chosen() {
        let pid = "test-select-all-cooling";
        let (a, b) = (cred("a", "1"), backup("b"));
        let enabled = vec![&a, &b];
        assert_eq!(claim(pid, "s1", &enabled).unwrap().id, "a");
        cool(pid, "a", 600.0);
        cool(pid, "b", 30.0);
        assert_eq!(select(pid, &enabled).unwrap().id, "b");
        assert_eq!(claim(pid, "s1", &enabled).unwrap().id, "b");
        let wait = earliest_recovery(pid, &enabled, None).unwrap();
        assert!((25.0..=30.0).contains(&wait), "{wait}");
        assert!(earliest_recovery(pid, &enabled, Some("b")).unwrap() > 500.0);
        clear_cooldown(pid, "a");
        clear_cooldown(pid, "b");
        assert_eq!(claim(pid, "s1", &enabled).unwrap().id, "a", "a wait moved the session nowhere");
    }

    #[test]
    fn credentials_added_removed_or_turned_off_join_and_leave_the_rotation() {
        let pid = "test-membership";
        let (a, b, c) = (cred("a", "1"), cred("b", "2"), cred("c", "3"));
        let on = |s: &str, enabled: &[&Credential]| claim(pid, s, enabled).map(|c| c.id.clone());
        assert_eq!(on("s1", &[&a, &b]).as_deref(), Some("a"));
        assert_eq!(on("s2", &[&a, &b]).as_deref(), Some("b"));
        assert_eq!(on("s3", &[&a, &b, &c]).as_deref(), Some("c"), "an added one gets its turn");
        assert_eq!(on("s1", &[&b, &c]).as_deref(), Some("b"), "its credential is gone: the session moves on");
        assert_eq!(on("s4", &[]), None);
    }

    #[test]
    fn select_takes_no_turn() {
        let pid = "test-select-read-only";
        let (a, b) = (cred("a", "1"), cred("b", "2"));
        assert_eq!(select(pid, &[&a, &b]).unwrap().id, "a");
        assert_eq!(select(pid, &[&a, &b]).unwrap().id, "a");
        assert_eq!(claim(pid, "s1", &[&a, &b]).unwrap().id, "a");
        assert_eq!(select(pid, &[&a, &b]).unwrap().id, "b");
    }

    #[test]
    fn sessions_starting_at_once_get_different_credentials() {
        let pid = "test-race";
        let creds: Vec<Credential> = (0..8).map(|i| cred(&format!("c{i}"), "k")).collect();
        let enabled: Vec<&Credential> = creds.iter().collect();
        let gate = std::sync::Barrier::new(8);
        let mut got: Vec<String> = std::thread::scope(|sc| {
            let runs: Vec<_> = (0..8)
                .map(|i| {
                    let (gate, enabled) = (&gate, &enabled);
                    sc.spawn(move || {
                        gate.wait();
                        claim(pid, &format!("s{i}"), enabled).unwrap().id.clone()
                    })
                })
                .collect();
            runs.into_iter().map(|r| r.join().unwrap()).collect()
        });
        got.sort();
        assert_eq!(got, (0..8).map(|i| format!("c{i}")).collect::<Vec<_>>());
    }

    /// Files from before the mark load with every credential in the rotation,
    /// and an unmarked one is written as it was.
    #[test]
    fn the_backup_mark_is_optional_in_the_file() {
        let mut f = CredentialsFile::parse("providers:\n  openai:\n  - id: a\n  - id: b\n").unwrap();
        assert!(f.provider("openai").iter().all(|c| !c.backup));
        f.find_mut("openai", "b").unwrap().backup = true;
        let text = f.to_yaml();
        assert_eq!(text.matches("backup: true\n").count(), 1, "{text}");
        assert!(CredentialsFile::parse(&text).unwrap().find("openai", "b").unwrap().backup);
    }

    /// A spend cap does not lift with time, so it never sets the wait: the
    /// pool waits for the first account that will reset, and with only
    /// capped accounts left there is nothing to wait for.
    #[test]
    fn a_spend_capped_credential_is_not_waited_for() {
        let pid = "test-recovery-spend-cap";
        let (a, b, c) = (cred("a", "1"), cred("b", "2"), cred("c", "3"));
        set_cooldown(pid, "a", now_s() + 2958.0, "quota");
        set_cooldown(pid, "b", now_s() + 600.0, "spend_limit");
        set_cooldown(pid, "c", now_s() + 12000.0, "quota");
        let wait = earliest_recovery(pid, &[&a, &b, &c], None).unwrap();
        assert!((2950.0..=2958.0).contains(&wait), "{wait}");
        assert_eq!(earliest_recovery(pid, &[&b], None), None, "only a capped account");
        let d = cred("d", "4");
        assert_eq!(earliest_recovery(pid, &[&b, &d], None), None, "a ready account");
    }

    /// Signing out of a provider's accounts keeps a token pasted beside them.
    #[test]
    fn removing_oauth_accounts_keeps_pasted_tokens() {
        let mut f = CredentialsFile::default();
        let mut signed_in = Credential::new("me");
        signed_in.oauth = Some(serde_json::json!({"access_token": "t"}));
        let revoked = Credential::new("old login");
        let mut pasted = Credential::new("token");
        pasted.values.insert("COPILOT_GITHUB_TOKEN".into(), "ghp_x".into());
        let keep = pasted.id.clone();
        f.provider_mut("copilot").extend([signed_in, revoked, pasted]);

        assert_eq!(f.remove_oauth_accounts("copilot"), 2);
        assert_eq!(f.provider("copilot").iter().map(|c| c.id.clone()).collect::<Vec<_>>(), [keep]);
    }

    /// What a plugin bundle's lookup may reach: one provider's active credential, nothing around it.
    #[test]
    fn an_exact_lookup_reads_one_providers_active_credential_and_nothing_more() {
        let mut f = CredentialsFile { version: 1, ..Default::default() };
        f.provider_mut("test-exact-a").push(cred("a", "sk-a"));
        let mut b = Credential { id: "b".into(), label: "b".into(), ..Default::default() };
        b.values.insert("OTHER_KEY".into(), "other-secret".into());
        f.provider_mut("test-exact-b").push(b);
        let mut off = cred("off", "sk-off");
        off.disabled = true;
        f.provider_mut("test-exact-off").push(off);
        f.secrets.insert("NAMED_SECRET".into(), "named-secret".into());

        let exact = |provider: &str, name: &str| stored_exact_in(&f, provider, name);
        assert_eq!(exact("test-exact-a", "OPENAI_API_KEY").as_deref(), Some("sk-a"));
        assert_eq!(exact("test-exact-b", "OTHER_KEY").as_deref(), Some("other-secret"));
        // Not another provider's value, not a named secret, and nothing for an empty or unknown id.
        assert_eq!(exact("test-exact-a", "OTHER_KEY"), None);
        assert_eq!(exact("test-exact-b", "OPENAI_API_KEY"), None);
        assert_eq!(exact("test-exact-a", "NAMED_SECRET"), None);
        assert_eq!(exact("", "OPENAI_API_KEY"), None, "the empty id does not search every provider");
        assert_eq!(exact("", "NAMED_SECRET"), None);
        assert_eq!(exact("test-exact-unknown", "OPENAI_API_KEY"), None);
        // A credential that is turned off serves nothing, as for `stored`.
        assert_eq!(exact("test-exact-off", "OPENAI_API_KEY"), None);
        // An empty name is no value either.
        assert_eq!(exact("test-exact-a", ""), None);
    }
}
