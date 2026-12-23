//! MCP client integration (config, manager, tools).
//! HTTP servers with an `oauth` block run the MCP SDK OAuth flow
//! (`oauth.rs`), cached in `{CACHE_DIR}/mcp-oauth/<name>.json`.
//! Plugins can provide servers too (`plugin.rs`): they run next to the
//! user's from the kernel's [`PluginServers`] contributions, as
//! `<plugin>/<server>`, and are never written to `mcp.json`.
//! A project can ship servers in `<workspace>/.agents/mcp.json`
//! (`project.rs`): they run for that workspace alone, once the user approves
//! them.
#![forbid(unsafe_code)]

pub mod admin;
pub mod client;
pub mod config;
pub mod hub;
pub mod oauth;
pub mod plugin;
pub mod project;
pub mod sessions;
mod state;
pub mod tool;

pub use plugin::{plugin_config_body, PluginServers};

use appv3_core::machine::Machine;
use appv3_tools::ToolRef;
use client::{McpClient, McpError};
use config::{OAuthConfig, ServerConfig};
use indexmap::IndexMap;
use serde_json::{json, Value};
pub(crate) use state::RunnerState;
pub use state::ServerState;
use state::{ManagerEvent, ManagerMachine, ManagerState, RunnerEvent, RunnerMachine};
use std::path::Path;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};
use tokio::sync::watch;
use tool::{McpTool, SessionProvider};

/// The providers' client builder; this crate's unit tests, like theirs,
/// skip the system's root certificates (see `appv3_providers::http`).
pub(crate) fn client_builder() -> reqwest::ClientBuilder {
    let b = appv3_providers::http::client_builder();
    if cfg!(test) {
        b.tls_built_in_native_certs(false)
    } else {
        b
    }
}

/// `mcp_status_changed` global event: lets the UI follow a server settling
/// into `ready`/`error`/`stopped` instead of polling while it starts. A
/// plugin's server also raises it when it is added (`starting`) or removed
/// (`stopped`), so the list refetches.
pub const STATUS_EVENT: &str = "mcp_status_changed";

type Publisher = Box<dyn Fn(&str, Value) + Send + Sync>;
static PUBLISHER: OnceLock<Publisher> = OnceLock::new();

/// Install the global event sink (the API's broadcaster); no-op when unset.
pub fn set_event_publisher(f: impl Fn(&str, Value) + Send + Sync + 'static) {
    let _ = PUBLISHER.set(Box::new(f));
}

fn publish_status(name: &str, state: ServerState) {
    if let Some(p) = PUBLISHER.get() {
        p(STATUS_EVENT, json!({"name": name, "state": state.as_str()}));
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ServerStatus {
    pub name: String,
    pub transport: String,
    pub enabled: bool,
    pub state: ServerState,
    pub error: Option<String>,
    pub tool_names: Vec<String>,
    pub started_at: Option<String>,
    /// The plugin that provides this server; `None` for the user's own
    /// servers (the ones in `mcp.json`).
    pub plugin: Option<String>,
    /// The project that ships this server (`<workspace>/.agents/mcp.json`);
    /// `name` is then its key, `<name>@<workspace hash>`.
    pub project: Option<project::ProjectRef>,
}

/// What a runner reports besides its state.
#[derive(Default)]
struct Details {
    error: Option<String>,
    tool_names: Vec<String>,
    started_at: Option<String>,
}

struct Runner {
    name: String,
    /// The authority on the runner's lifecycle; waiters watch it settle, and
    /// the runner's task watches it for a stop. Moved only through
    /// [`RunnerMachine`], with `details` locked, so a status reads both
    /// together.
    state: watch::Sender<RunnerState>,
    details: Mutex<Details>,
    /// What this runner was started with: a plugin sync compares it with the
    /// plugin's current config to see whether the server changed.
    config: ServerConfig,
    /// The plugin that owns this server (`None`: the user's own).
    plugin: Option<String>,
    /// The project that ships this server (`None`: the user's or a plugin's).
    project: Option<project::ProjectRef>,
    tools: Mutex<Vec<Arc<McpTool>>>,
    client: Mutex<Option<Arc<McpClient>>>,
    task: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl SessionProvider for Runner {
    fn client(&self) -> Option<Arc<McpClient>> {
        self.client.lock().unwrap().clone()
    }
}

/// Names of the tools the agent may use: a tool for the app's panel alone is
/// not one of the server's tools as far as the agent and Settings go.
fn model_tool_names(tools: &[Arc<McpTool>]) -> Vec<String> {
    tools.iter().filter(|t| t.for_model()).map(|t| t.name.clone()).collect()
}

impl Runner {
    #[cfg(test)]
    fn new(name: &str, cfg: &ServerConfig, state: RunnerState, plugin: Option<&str>) -> Arc<Self> {
        Self::build(name, cfg, state, plugin, None)
    }

    fn build(name: &str, cfg: &ServerConfig, state: RunnerState, plugin: Option<&str>, project: Option<project::ProjectRef>) -> Arc<Self> {
        Arc::new(Runner {
            name: name.into(),
            state: watch::channel(state).0,
            details: Mutex::default(),
            config: cfg.clone(),
            plugin: plugin.map(String::from),
            project,
            tools: Mutex::new(vec![]),
            client: Mutex::new(None),
            task: Mutex::new(None),
        })
    }
    /// The name the agent knows the server by: a project's server's own
    /// name, else the runner's.
    fn display_name(&self) -> &str {
        self.project.as_ref().map(|p| p.name.as_str()).unwrap_or(&self.name)
    }
    fn state(&self) -> RunnerState {
        *self.state.borrow()
    }
    /// The tools the agent may use (`tools` also holds the app-only ones).
    fn model_tools(&self) -> Vec<Arc<McpTool>> {
        self.tools.lock().unwrap().iter().filter(|t| t.for_model()).cloned().collect()
    }
    /// An MCP app's panel may call `tool` (its name on the server).
    fn app_may_call(&self, tool: &str) -> bool {
        self.tools.lock().unwrap().iter().any(|t| t.remote_name == tool && t.for_app())
    }
    fn status(&self) -> ServerStatus {
        let d = self.details.lock().unwrap();
        ServerStatus {
            name: self.name.clone(),
            transport: self.config.transport().into(),
            enabled: self.config.enabled(),
            state: self.state().server_state(),
            error: d.error.clone(),
            tool_names: d.tool_names.clone(),
            started_at: d.started_at.clone(),
            plugin: self.plugin.clone(),
            project: self.project.clone(),
        }
    }
    /// Moves the runner by `event` when the table allows it, under `details`
    /// (so check and move cannot be split by another caller); the state it
    /// moved to, or `None` for a refusal, which is an ordinary answer here
    /// (a stale completion, a second stop).
    fn step_locked(&self, event: RunnerEvent) -> Option<RunnerState> {
        let mut moved = None;
        self.state.send_if_modified(|s| {
            moved = RunnerMachine::step(s, &event);
            if let Some(next) = moved {
                *s = next;
            }
            moved.is_some()
        });
        moved
    }
    /// `Starting` → `Ready` with the server's client and tools; `false` (and
    /// nothing kept) when the runner is no longer starting.
    fn become_ready(&self, client: Arc<McpClient>, tools: Vec<Arc<McpTool>>) -> bool {
        let mut d = self.details.lock().unwrap();
        if RunnerMachine::step(&self.state(), &RunnerEvent::Ready).is_none() {
            return false;
        }
        d.tool_names = model_tool_names(&tools);
        d.started_at = Some(utc_isoformat());
        d.error = None;
        *self.client.lock().unwrap() = Some(client);
        *self.tools.lock().unwrap() = tools;
        self.step_locked(RunnerEvent::Ready);
        drop(d);
        publish_status(&self.name, ServerState::Ready);
        true
    }
    /// Asks the runner's task to stop; `false` when it is not running (it
    /// settled already, or a stop is under way: a `keep_session` is then
    /// added to it).
    fn request_stop(&self, keep_session: bool) -> bool {
        let _d = self.details.lock().unwrap();
        self.step_locked(RunnerEvent::Stop { keep_session }).is_some()
    }
    /// Ends the runner with `event` (`Failed`, `NeedsAuth` or `Finished`),
    /// dropping its client and tools. `false` when the runner already
    /// settled for good: a stale completion changes nothing.
    fn settle(&self, event: RunnerEvent, error: Option<String>) -> bool {
        debug_assert!(matches!(event, RunnerEvent::Failed | RunnerEvent::NeedsAuth | RunnerEvent::Finished), "{event:?} is not a way to settle");
        let mut d = self.details.lock().unwrap();
        let from = self.state();
        if RunnerMachine::step(&from, &event).is_none() {
            tracing::debug!("mcp_runner_settle_ignored name={} state={} event={:?}", self.name, from.server_state(), event);
            return false;
        }
        *self.client.lock().unwrap() = None;
        self.tools.lock().unwrap().clear();
        d.error = error;
        d.tool_names.clear();
        let Some(state) = self.step_locked(event) else { return false };
        drop(d);
        publish_status(&self.name, state.server_state());
        true
    }
    /// `Ready` → `Starting`: the server's connection ended and the runner
    /// connects again, so its client and tools are dropped. `false` when a
    /// stop got there first.
    fn lose(&self, error: String) -> bool {
        let mut d = self.details.lock().unwrap();
        if RunnerMachine::step(&self.state(), &RunnerEvent::Lost).is_none() {
            return false;
        }
        *self.client.lock().unwrap() = None;
        self.tools.lock().unwrap().clear();
        d.error = Some(error);
        d.tool_names.clear();
        let Some(state) = self.step_locked(RunnerEvent::Lost) else { return false };
        drop(d);
        publish_status(&self.name, state.server_state());
        true
    }
    /// Waits for the start attempt to end (ready or not); `false` on timeout.
    async fn wait_settled(&self, timeout: Duration) -> bool {
        let mut rx = self.state.subscribe();
        // Bound first so the borrowed `Ref` drops before `rx`.
        let waited = tokio::time::timeout(timeout, rx.wait_for(|s| s.settled())).await;
        waited.is_ok()
    }
}

/// Returns once a stop has been asked of the runner.
async fn wait_stopping(mut rx: watch::Receiver<RunnerState>) {
    let _ = rx.wait_for(|s| matches!(s, RunnerState::Stopping { .. })).await;
}

/// How long an app's tool call waits for a server that is still connecting.
const APP_CALL_WAITS_FOR_SERVER: Duration = Duration::from_secs(20);

#[derive(Default)]
pub struct McpManager {
    runners: RwLock<IndexMap<String, Arc<Runner>>>,
    lock: tokio::sync::Mutex<ManagerState>,
    /// The HTTP servers' sessions, kept across restarts.
    sessions: Arc<sessions::SessionStore>,
    /// Where approvals of projects' servers are kept (tests set their own;
    /// `None`: the user's config dir).
    approvals: RwLock<Option<project::Approvals>>,
    /// Why a workspace's `.agents/mcp.json` could not be read, by workspace.
    project_errors: RwLock<std::collections::HashMap<String, String>>,
}

/// Python `datetime.now(UTC).isoformat()`.
fn utc_isoformat() -> String {
    let now = chrono::Utc::now();
    if now.timestamp_subsec_micros() == 0 {
        now.format("%Y-%m-%dT%H:%M:%S+00:00").to_string()
    } else {
        now.format("%Y-%m-%dT%H:%M:%S%.6f+00:00").to_string()
    }
}

fn oauth_required_config_message(name: &str) -> String {
    format!("MCP server '{name}' requires OAuth. Enable OAuth, add the OAuth app client ID and secret in Settings, then Sign in.")
}

fn oauth_credentials_required_message(name: &str) -> String {
    format!("MCP server '{name}' requires OAuth app credentials. Add the OAuth app client ID/secret in Settings, then Sign in.")
}

/// Whether the error is an OAuth client-registration failure.
fn is_oauth_registration_failure(e: &McpError) -> bool {
    let msg = e.to_string();
    e.type_name() == "OAuthRegistrationError" || msg.contains("Registration failed") || msg.contains("OAuthRegistrationError")
}

/// OAuth block with a configured but unresolvable client id.
fn unresolved_client_id(cfg: &ServerConfig) -> bool {
    match cfg {
        ServerConfig::Http { oauth: Some(o), .. } => o.client_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false) && !oauth::has_resolved_client_id(Some(o)),
        _ => false,
    }
}

fn is_http_auth_failure(msg: &str) -> bool {
    let m = msg.to_lowercase();
    m.contains("missing_token") || m.contains("unauthorized") || m.contains("401") || m.contains("authentication")
}

enum RunError {
    AuthRequired(String),
    Failed(McpError),
}

impl From<McpError> for RunError {
    fn from(e: McpError) -> Self {
        RunError::Failed(e)
    }
}

/// Login-shell PATH, cached.
async fn user_path(force: bool) -> String {
    static CACHE: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    let cache = CACHE.get_or_init(Default::default);
    if !force {
        if let Some(p) = cache.lock().unwrap().clone() {
            return p;
        }
    }
    // Windows has no login-shell PATH; probing via PowerShell only costs a launch.
    if cfg!(windows) {
        let p = std::env::var("PATH").unwrap_or_default();
        *cache.lock().unwrap() = Some(p.clone());
        return p;
    }
    const PREFIX: &str = "__OPENAGENTD_PATH__";
    let shell = appv3_tools::shell::acceptable();
    let argv = appv3_tools::shell::build_argv(&shell, &format!("printf \"{PREFIX}%s\\n\" \"$PATH\""));
    let probe = appv3_core::proctree::hide_window(&mut tokio::process::Command::new(&shell))
        .args(argv)
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let mut found = None;
    if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(3), probe).await {
        if out.status.success() {
            let text = String::from_utf8_lossy(&out.stdout).to_string();
            found = text.lines().rev().find_map(|l| l.strip_prefix(PREFIX).map(|p| p.trim().to_string()).filter(|p| !p.is_empty()));
        }
    }
    let p = found.unwrap_or_else(|| std::env::var("PATH").unwrap_or_default());
    *cache.lock().unwrap() = Some(p.clone());
    p
}

fn which_in(cmd: &str, path: &str) -> Option<String> {
    appv3_core::which::which_in(cmd, path).map(|p| p.display().to_string())
}

/// `command` as the child is started: a relative path (`./server`) belongs
/// to the server, so when it has a working directory the path is that
/// directory's, not this process's.
fn program_in<'a>(command: &'a str, cwd: Option<&Path>) -> std::borrow::Cow<'a, str> {
    let has_dir = command.contains('/') || (cfg!(windows) && command.contains('\\'));
    match cwd {
        Some(dir) if has_dir && Path::new(command).is_relative() => dir.join(command).display().to_string().into(),
        _ => command.into(),
    }
}

/// The env or headers of a server as it is launched, with `${NAME}`
/// references filled in. A plugin's server is third-party code: it gets its
/// values as written, never the environment or the stored keys.
fn launch_values(name: &str, plugin: Option<&str>, values: &IndexMap<String, String>) -> IndexMap<String, String> {
    if plugin.is_some() {
        return values.clone();
    }
    config::resolve_env_dict_with(values, !project::is_project_key(name))
}

async fn connect(name: &str, plugin: Option<&str>, cfg: &ServerConfig) -> Result<McpClient, RunError> {
    match cfg {
        ServerConfig::Stdio { command, args, env, cwd, .. } => {
            let command = program_in(command, cwd.as_deref());
            let command = command.as_ref();
            // References filled in first: a `PATH` stored as a secret is a `${NAME}` here.
            let env = launch_values(name, plugin, env);
            let configured = env.get("PATH").cloned();
            let mut path = match &configured {
                Some(p) => p.clone(),
                None => {
                    let u = user_path(false).await;
                    if u.is_empty() {
                        std::env::var("PATH").unwrap_or_default()
                    } else {
                        u
                    }
                }
            };
            let mut resolved = which_in(command, &path);
            if resolved.is_none() && configured.is_none() {
                let u = user_path(true).await;
                path = if u.is_empty() { std::env::var("PATH").unwrap_or_default() } else { u };
                resolved = which_in(command, &path);
            }
            let mut launch_env: Vec<(String, String)> = vec![];
            if !path.is_empty() {
                launch_env.push(("PATH".into(), path));
            }
            for (k, v) in env {
                launch_env.retain(|(n, _)| *n != k);
                launch_env.push((k, v));
            }
            Ok(McpClient::stdio_in(resolved.as_deref().unwrap_or(command), args, &launch_env, cwd.as_deref())?.with_timeout(cfg.timeout()))
        }
        ServerConfig::Http { url, headers, oauth, kind, .. } => {
            let host = url::Url::parse(url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default();
            if oauth.is_none() && host == "mcp.slack.com" {
                return Err(RunError::AuthRequired(oauth_required_config_message(name)));
            }
            if oauth.is_some() && !oauth::has_cached_oauth_tokens(name) && !oauth::interactive_oauth_allowed(name) {
                return Err(RunError::AuthRequired(oauth::needs_oauth_message(name)));
            }
            if oauth.is_some() && oauth::interactive_oauth_allowed(name) && unresolved_client_id(cfg) {
                return Err(RunError::AuthRequired(oauth_credentials_required_message(name)));
            }
            let hdrs: Vec<(String, String)> = launch_values(name, plugin, headers).into_iter().collect();
            // MCP authorization is discovered on a 401, so a server with no
            // `oauth` block still signs in (dynamic client registration).
            let discovered = OAuthConfig { client_id: None, client_secret: None };
            let oauth = oauth.as_ref().or(cfg.signs_in_with_oauth().then_some(&discovered));
            let auth = oauth::build_oauth_provider(name, url, oauth)?;
            // A sign-in finishes inside `initialize`, after the user approves in a browser.
            let sign_in_wait = oauth::interactive_oauth_allowed(name).then_some(oauth::CLIENT_SIGN_IN_TIMEOUT);
            Ok(McpClient::http(url, &hdrs, auth, *kind)?.with_timeout(cfg.timeout()).with_sign_in_wait(sign_in_wait))
        }
    }
}

/// Bring `client` into a session and list the server's tools. An HTTP
/// server's session outlives this process (see [`sessions`]): the one kept
/// from before is used while the server still knows it.
async fn open_session(client: &McpClient, name: &str, cfg: &ServerConfig, kept: &sessions::SessionStore) -> Result<Vec<Value>, McpError> {
    let url = match cfg {
        ServerConfig::Http { url, .. } => Some(url.as_str()),
        ServerConfig::Stdio { .. } => None,
    };
    if let Some(saved) = url.and_then(|u| kept.get(name, u)) {
        if client.resume_http_session(&saved.session_id, &saved.protocol).await {
            match client.list_tools().await {
                Ok(defs) => {
                    tracing::info!("mcp_session_resumed name={}", name);
                    return Ok(defs);
                }
                // The server was not reached: its session may still be there next time.
                Err(e @ McpError::Transport(..)) => return Err(e),
                Err(e) => {
                    tracing::info!("mcp_session_gone name={} err={}", name, e);
                    kept.forget(name);
                    client.leave_http_session().await;
                }
            }
        }
    }
    client.initialize().await?;
    let defs = client.list_tools().await?;
    if let (Some(url), Some((session_id, protocol))) = (url, client.http_session()) {
        kept.put(name, &sessions::Saved { url: url.to_string(), session_id, protocol });
    }
    Ok(defs)
}

/// Close `client` as its runner stops. With `keep`, an HTTP session is left
/// open on the server for the next process; otherwise it ends here.
async fn close_session(client: &McpClient, name: &str, keep: bool, kept: &sessions::SessionStore) {
    if keep && client.http_session().is_some() {
        client.abort().await;
        return;
    }
    if client.http_session().is_some() {
        kept.forget(name);
    }
    client.close().await;
}

/// A server that loses its connection after it was ready is started again, up
/// to this many times in a row, then the runner fails.
const MAX_RECONNECTS: u32 = 5;
/// A connection that held this long was a good one: the count of tries starts over.
const STABLE_FOR: Duration = Duration::from_secs(60);
/// The wait before the first new try; each next one doubles it, up to 30 times it.
const RECONNECT_UNIT: Duration = if cfg!(test) { Duration::from_millis(10) } else { Duration::from_secs(1) };

/// The wait before reconnect try `tries` (1 is the first).
fn reconnect_delay(tries: u32) -> Duration {
    (RECONNECT_UNIT * 2u32.saturating_pow(tries - 1)).min(RECONNECT_UNIT * 30)
}

/// How one stretch of a runner's life ended.
enum Served {
    /// A stop was asked for, and the client is closed.
    Stopped,
    /// The server was ready for `held`, then its connection ended.
    Lost { held: Duration },
}

/// What a failed connection means for the runner.
enum Verdict {
    NeedsAuth(String),
    /// `retry`: trying again can help (the server was not reached or did not answer).
    /// `transient`: the first start's failure is a network one (a valid remote
    /// server not reached or not answering in time), so a first start is worth
    /// another try; a missing command, a bad config or a sign-in need is not.
    Failed {
        message: String,
        retry: bool,
        transient: bool,
    },
}

/// Whether a first start's failure is one a later try can recover from: a
/// valid http(s) remote that was not reached or did not answer in time.
fn worth_retrying_first_start(cfg: &ServerConfig, e: &McpError) -> bool {
    let ServerConfig::Http { url, .. } = cfg else { return false };
    let remote = url::Url::parse(url).map(|u| matches!(u.scheme(), "http" | "https")).unwrap_or(false);
    remote && (matches!(e, McpError::Transport("ConnectError" | "ReadTimeout", _)) || matches!(e, McpError::Deadline(..)))
}

fn judge(name: &str, cfg: &ServerConfig, err: RunError) -> Verdict {
    let e = match err {
        RunError::AuthRequired(m) => {
            tracing::warn!("mcp_server_auth_required name={} transport={} err={}", name, cfg.transport(), m);
            return Verdict::NeedsAuth(m);
        }
        RunError::Failed(e) => e,
    };
    if e.type_name() == "OAuthRequiredError" {
        tracing::warn!("mcp_server_auth_required name={} transport={} err={}", name, cfg.transport(), e);
        return Verdict::NeedsAuth(e.to_string());
    }
    // Only a server with its own Authorization header gets here on a 401: the others sign in.
    // Signing in would not help it, so it is an error, not `auth_required`.
    if matches!(cfg, ServerConfig::Http { .. }) && !cfg.signs_in_with_oauth() && is_http_auth_failure(&e.to_string()) {
        let message = format!("MCP server '{name}' did not accept its Authorization header ({e}). Update the header in Settings -> MCP.");
        return Verdict::Failed { message, retry: false, transient: false };
    }
    if is_oauth_registration_failure(&e) || unresolved_client_id(cfg) {
        let m = oauth_credentials_required_message(name);
        tracing::warn!("mcp_server_auth_required name={} transport={} err={}", name, cfg.transport(), m);
        return Verdict::NeedsAuth(m);
    }
    Verdict::Failed { message: e.formatted(), retry: true, transient: worth_retrying_first_start(cfg, &e) }
}

/// Runs a server for as long as the runner lives: the first start ends in
/// ready, auth required or error; a ready server that loses its connection is
/// started again with a growing wait, up to [`MAX_RECONNECTS`] tries in a row.
async fn run_server(name: String, cfg: ServerConfig, runner: Arc<Runner>, kept: Arc<sessions::SessionStore>) {
    // Reconnect tries since the last stable connection; `lost_once`: a
    // connection was lost, so a failed start is a failed try, not a first start.
    let mut tries = 0u32;
    let mut lost_once = false;
    loop {
        let (error, retry) = match serve(&name, &cfg, &runner, &kept).await {
            Ok(Served::Stopped) => {
                runner.settle(RunnerEvent::Finished, None);
                return;
            }
            Ok(Served::Lost { held }) => {
                if held >= STABLE_FOR {
                    tries = 0;
                }
                lost_once = true;
                ("The connection to the server closed.".to_string(), true)
            }
            Err(e) => match judge(&name, &cfg, e) {
                Verdict::NeedsAuth(m) => {
                    runner.settle(RunnerEvent::NeedsAuth, Some(m));
                    return;
                }
                Verdict::Failed { message, retry, transient } => (message, retry && (lost_once || transient)),
            },
        };
        tries += 1;
        if !retry || tries > MAX_RECONNECTS {
            let message = if lost_once && retry { format!("{error} It did not come back after {MAX_RECONNECTS} tries.") } else { error };
            // The failure is final here: a retry that follows is logged as `mcp_server_reconnecting`.
            tracing::error!("mcp_server_failed name={} transport={} err={}", name, cfg.transport(), message);
            // After a stop got there first this is refused, and the stop ends the runner.
            if !runner.settle(RunnerEvent::Failed, Some(message)) {
                wait_stopping(runner.state.subscribe()).await;
                runner.settle(RunnerEvent::Finished, None);
            }
            return;
        }
        tracing::warn!("mcp_server_reconnecting name={} transport={} try={} err={}", name, cfg.transport(), tries, error);
        // A ready server goes back to `starting`; a start already being
        // retried (a lost connection, or a first start worth trying again)
        // is there already. A stop that got there first ends the runner.
        let reconnecting = match runner.state() {
            RunnerState::Ready => runner.lose(format!("{error} Reconnecting.")),
            RunnerState::Starting => true,
            _ => false,
        };
        if !reconnecting {
            wait_stopping(runner.state.subscribe()).await;
            runner.settle(RunnerEvent::Finished, None);
            return;
        }
        let stopping = runner.state.subscribe();
        tokio::select! {
            _ = tokio::time::sleep(reconnect_delay(tries)) => {}
            _ = wait_stopping(stopping) => {
                runner.settle(RunnerEvent::Finished, None);
                return;
            }
        }
    }
}

/// One connection of a runner: connect, list the tools, become ready, then
/// wait for a stop or for the connection to end.
async fn serve(name: &str, cfg: &ServerConfig, runner: &Arc<Runner>, kept: &Arc<sessions::SessionStore>) -> Result<Served, RunError> {
    let keep = || runner.state().keeps_session();
    let client = Arc::new(connect(name, runner.plugin.as_deref(), cfg).await?);
    let setup = open_session(&client, name, cfg, kept);
    let stopping = runner.state.subscribe();
    let defs = tokio::select! {
        r = setup => match r {
            Ok(d) => d,
            Err(e) => {
                match e {
                    McpError::Rpc(_) | McpError::Session(..) | McpError::Deadline(..) => client.close().await,
                    McpError::Transport(..) => client.abort().await,
                }
                return Err(e.into());
            }
        },
        _ = wait_stopping(stopping.clone()) => {
            close_session(&client, name, keep(), kept).await;
            return Ok(Served::Stopped);
        }
    };
    let weak: std::sync::Weak<dyn SessionProvider> = Arc::downgrade(&(runner.clone() as Arc<dyn SessionProvider>));
    let display = runner.display_name().to_string();
    let tools: Vec<Arc<McpTool>> = defs.into_iter().map(|d| Arc::new(McpTool::new(&display, d, weak.clone()).on_runner(name))).collect();
    let count = tools.len();
    if !runner.become_ready(client.clone(), tools) {
        close_session(&client, name, keep(), kept).await;
        return Ok(Served::Stopped);
    }
    let ready_at = Instant::now();
    tracing::info!("mcp_server_ready name={} transport={} tools={}", name, cfg.transport(), count);
    tokio::select! {
        _ = wait_stopping(stopping) => {}
        _ = client.lost() => {
            tracing::warn!("mcp_server_lost name={} transport={}", name, cfg.transport());
            client.abort().await;
            return Ok(Served::Lost { held: ready_at.elapsed() });
        }
    }
    *runner.client.lock().unwrap() = None;
    tracing::info!("mcp_server_stopping name={}", name);
    close_session(&client, name, keep(), kept).await;
    Ok(Served::Stopped)
}

impl McpManager {
    fn spawn_runner(&self, name: &str, cfg: &ServerConfig) {
        self.spawn(name, cfg, None);
    }

    /// Starts a runner for `name` (replacing any in the map); `plugin` is the
    /// plugin that provides the server, if one does.
    fn spawn(&self, name: &str, cfg: &ServerConfig, plugin: Option<&str>) {
        self.spawn_owned(name, cfg, plugin, None);
    }

    /// [`McpManager::spawn`] for any owner: a plugin, a project, or neither.
    fn spawn_owned(&self, name: &str, cfg: &ServerConfig, plugin: Option<&str>, project: Option<project::ProjectRef>) {
        let runner = Runner::build(name, cfg, if cfg.enabled() { RunnerState::Starting } else { RunnerState::Stopped }, plugin, project);
        self.runners.write().unwrap().insert(name.to_string(), runner.clone());
        if cfg.enabled() {
            let h = tokio::spawn(run_server(name.to_string(), cfg.clone(), runner.clone(), self.sessions.clone()));
            *runner.task.lock().unwrap() = Some(h);
        }
    }

    /// Runs the user's servers from `mcp.json`, then the plugins' (a bad or
    /// empty `mcp.json` does not keep the plugins' servers from running).
    async fn start_locked(&self) {
        match config::migrate_literal_secrets() {
            Ok(moved) if !moved.is_empty() => tracing::info!("mcp_secrets_migrated entries={:?}", moved),
            Ok(_) => {}
            Err(e) => tracing::warn!("mcp_secrets_migration_failed err={}", e),
        }
        match config::load_config() {
            Err(e) => tracing::error!("mcp_config_invalid err={}", e),
            Ok(cfg) if cfg.servers.is_empty() => tracing::info!("mcp_no_servers_configured"),
            Ok(cfg) => {
                for (name, sc) in &cfg.servers {
                    self.spawn_runner(name, sc);
                }
            }
        }
        self.apply_plugin_servers(plugin::wanted_now()).await;
        let running: Vec<(String, &str)> = self.runners.read().unwrap().iter().map(|(n, r)| (n.clone(), r.state().server_state().as_str())).collect();
        if !running.is_empty() {
            tracing::info!("mcp_manager_started servers={:?}", running);
        }
    }

    /// `start()` — idempotent.
    pub async fn start(&self) {
        let mut life = self.lock.lock().await;
        let Some(next) = ManagerMachine::step(&life, &ManagerEvent::Start) else { return };
        *life = next;
        self.start_locked().await;
    }

    /// Stops `runner`, ending an HTTP server's session unless `keep_session`
    /// (the whole process is stopping: the next one goes on with it).
    async fn stop_runner_keeping(runner: &Arc<Runner>, keep_session: bool) {
        runner.request_stop(keep_session);
        let task = runner.task.lock().unwrap().take();
        if let Some(mut h) = task {
            if tokio::time::timeout(Duration::from_secs(10), &mut h).await.is_err() {
                h.abort();
                let _ = h.await;
                runner.settle(RunnerEvent::Finished, None);
            }
        }
    }

    async fn stop_runner(runner: &Arc<Runner>) {
        Self::stop_runner_keeping(runner, false).await;
    }

    #[cfg(test)]
    async fn stop_all(&self) {
        self.stop_all_keeping(false).await;
    }

    async fn stop_all_keeping(&self, keep_session: bool) {
        let all: Vec<Arc<Runner>> = self.runners.read().unwrap().values().cloned().collect();
        futures::future::join_all(all.iter().map(|r| Self::stop_runner_keeping(r, keep_session))).await;
        self.runners.write().unwrap().clear();
    }

    pub async fn stop(&self) {
        let mut life = self.lock.lock().await;
        // Nothing to stop when it never started and no plugin server runs.
        if *life == ManagerState::Idle && self.runners.read().unwrap().is_empty() {
            return;
        }
        // The process is going down: the next one goes on with the HTTP
        // servers' sessions, and the state the servers keep for them.
        self.stop_all_keeping(true).await;
        appv3_core::machine::apply::<ManagerMachine>(&mut life, &ManagerEvent::Stop).ok();
        tracing::info!("mcp_manager_stopped");
    }

    /// Stops the user's servers and forgets them; the plugins' and projects'
    /// servers keep running.
    async fn stop_user_runners(&self) {
        let user: Vec<(String, Arc<Runner>)> =
            self.runners.read().unwrap().iter().filter(|(_, r)| r.plugin.is_none() && r.project.is_none()).map(|(n, r)| (n.clone(), r.clone())).collect();
        futures::future::join_all(user.iter().map(|(_, r)| Self::stop_runner(r))).await;
        let mut runners = self.runners.write().unwrap();
        for (name, _) in &user {
            runners.shift_remove(name);
        }
    }

    /// Re-reads `mcp.json` and restarts the user's servers from it. The
    /// plugins' servers are not dropped: they keep running, as long as their
    /// plugins still provide them.
    pub async fn reload_from_config(&self) {
        let mut life = self.lock.lock().await;
        self.stop_user_runners().await;
        appv3_core::machine::apply::<ManagerMachine>(&mut life, &ManagerEvent::Reload).ok();
        self.start_locked().await;
    }

    /// `restart_server` — `Err` when *name* is neither in `mcp.json` nor a
    /// server a running plugin provides, nor an approved project's server.
    pub async fn restart_server(&self, name: &str, ready_timeout: Duration) -> Result<ServerStatus, String> {
        let runner = {
            let _g = self.lock.lock().await;
            let project_runner = self.runners.read().unwrap().get(name).filter(|r| r.project.is_some()).cloned();
            if let Some(old) = project_runner {
                if old.state() == RunnerState::NeedsApproval {
                    return Err(format!("'{name}' needs the user's approval before it runs"));
                }
                Self::stop_runner(&old).await;
                self.spawn_owned(name, &old.config, None, old.project.clone());
                let runner = self.runners.read().unwrap().get(name).cloned().expect("spawned above");
                drop(_g);
                if !runner.wait_settled(ready_timeout).await {
                    tracing::warn!("mcp_restart_timeout server={} timeout_s={}", name, ready_timeout.as_secs_f64());
                }
                return Ok(runner.status());
            }
            // Resolved with the lock held: a plugin that just stopped has had
            // its server removed by its sync, and it must not come back.
            let (sc, plugin) = match plugin::wanted_server(name) {
                Some(w) => (w.config, Some(w.plugin)),
                None => {
                    let cfg = config::load_config()?;
                    let Some(sc) = cfg.servers.get(name).cloned() else { return Err(format!("'{name}'")) };
                    (sc, None)
                }
            };
            let old = self.runners.read().unwrap().get(name).cloned();
            if let Some(r) = old {
                Self::stop_runner(&r).await;
            }
            self.spawn(name, &sc, plugin.as_deref());
            // Taken before the lock is released: a plugin that stops next
            // removes the entry, and this call still reports on the restart.
            self.runners.read().unwrap().get(name).cloned().expect("spawned above")
        };
        if !runner.wait_settled(ready_timeout).await {
            tracing::warn!("mcp_restart_timeout server={} timeout_s={}", name, ready_timeout.as_secs_f64());
        }
        Ok(runner.status())
    }

    /// Stops and forgets the user's server `name`. A plugin's server is not
    /// the user's to remove: it goes when its plugin stops (see
    /// [`McpManager::sync_plugin_servers`]); a project's goes with its entry.
    pub async fn remove_runner(&self, name: &str) {
        let _g = self.lock.lock().await;
        let old = self.runners.read().unwrap().get(name).cloned();
        if old.as_ref().is_some_and(|r| r.plugin.is_some() || r.project.is_some()) {
            return;
        }
        if let Some(r) = old {
            Self::stop_runner(&r).await;
        }
        self.runners.write().unwrap().shift_remove(name);
    }

    /// Waits until every runner's start attempt has settled, ready or not.
    pub async fn wait_until_ready(&self, timeout: Duration) {
        let all: Vec<Arc<Runner>> = self.runners.read().unwrap().values().cloned().collect();
        let _ = tokio::time::timeout(timeout, futures::future::join_all(all.iter().map(|r| r.wait_settled(timeout)))).await;
    }

    /// Every runner by name: the user's servers in config order, then the
    /// plugins' in the order they started, whichever was added last. How
    /// every listing reads. Projects' servers are not among them: each
    /// belongs to its workspace (see [`McpManager::statuses_in`]).
    fn ordered_runners(&self) -> Vec<(String, Arc<Runner>)> {
        let all: Vec<(String, Arc<Runner>)> = self.runners.read().unwrap().iter().filter(|(_, r)| r.project.is_none()).map(|(n, r)| (n.clone(), r.clone())).collect();
        let (plugin, user): (Vec<_>, Vec<_>) = all.into_iter().partition(|(_, r)| r.plugin.is_some());
        user.into_iter().chain(plugin).collect()
    }

    pub fn list_status(&self) -> Vec<ServerStatus> {
        self.ordered_runners().iter().map(|(_, r)| r.status()).collect()
    }

    pub fn get_status(&self, name: &str) -> Option<ServerStatus> {
        self.runners.read().unwrap().get(name).map(|r| r.status())
    }

    pub fn server_names(&self) -> Vec<String> {
        self.ordered_runners().into_iter().map(|(n, _)| n).collect()
    }

    pub fn tools_for_server(&self, name: &str) -> Option<Vec<ToolRef>> {
        let r = self.runners.read().unwrap().get(name).cloned()?;
        if r.state() != RunnerState::Ready {
            return Some(vec![]);
        }
        let t = r.model_tools().into_iter().map(|t| t as ToolRef).collect();
        Some(t)
    }

    /// Tools of the ready servers (just `server`'s when given), in config
    /// order and the plugins' servers last: what the `mcp` tool searches and
    /// calls.
    pub fn ready_tools(&self, server: Option<&str>) -> Vec<Arc<McpTool>> {
        let runners: Vec<Arc<Runner>> = self.ordered_runners().into_iter().filter(|(n, _)| server.is_none_or(|s| s == n.as_str())).map(|(_, r)| r).collect();
        runners.iter().filter(|r| r.state() == RunnerState::Ready).flat_map(|r| r.model_tools()).collect()
    }

    /// `call_app_tool` errors: `KeyError` → NotFound, `RuntimeError` → NotConnected,
    /// `ValueError` → Forbidden, anything else → Failed.
    pub async fn call_app_tool(&self, server: &str, tool: &str, arguments: Value) -> Result<Value, AppToolError> {
        let Some(r) = self.runners.read().unwrap().get(server).cloned() else { return Err(AppToolError::NotFound) };
        // An app's panel is back on screen before its server has connected
        // again after a restart. Told "not connected", an app takes its saved
        // state for lost; the call waits for the server instead.
        if r.state() == RunnerState::Starting {
            r.wait_settled(APP_CALL_WAITS_FOR_SERVER).await;
        }
        let client = r.client.lock().unwrap().clone();
        let Some(client) = client.filter(|_| r.state() == RunnerState::Ready) else {
            return Err(AppToolError::NotConnected(format!("MCP server '{server}' is not connected.")));
        };
        if !r.app_may_call(tool) {
            return Err(AppToolError::Forbidden(format!("MCP tool '{tool}' is not available.")));
        }
        client.call_tool(tool, arguments).await.map(|v| tool::dump_call_result(&v)).map_err(|e| AppToolError::Failed(e.to_string()))
    }
}

#[derive(Debug)]
pub enum AppToolError {
    NotFound,
    NotConnected(String),
    Forbidden(String),
    Failed(String),
}

impl appv3_agent::loader::McpSource for McpManager {
    fn server_names(&self) -> Vec<String> {
        McpManager::server_names(self)
    }
    fn tools_for_server(&self, name: &str) -> Vec<ToolRef> {
        McpManager::tools_for_server(self, name).unwrap_or_default()
    }
    fn hub_tool(&self) -> ToolRef {
        Arc::new(hub::McpHubTool::new(mcp_manager()))
    }
}

/// Global `mcp_manager`, registered as the agent loader's MCP source.
pub fn mcp_manager() -> Arc<McpManager> {
    static M: OnceLock<Arc<McpManager>> = OnceLock::new();
    M.get_or_init(|| {
        let m = Arc::new(McpManager::default());
        appv3_agent::loader::set_mcp_source(m.clone());
        // Changes confirmed on a card apply to the global manager.
        for ty in [admin::SAVE_CHANGE, admin::REMOVE_CHANGE] {
            appv3_agent::confirm::register_applier(ty, Arc::new(|_pool, change| Box::pin(async move { admin::apply(&mcp_manager(), &change).await })));
        }
        appv3_agent::confirm::register_applier(project::APPROVE_CHANGE, Arc::new(|_pool, change| Box::pin(async move { project::apply_approval(&mcp_manager(), &change).await })));
        m
    })
    .clone()
}

/// `ServerStatusResponse.config` body with masked secrets (`_config_to_body`).
pub fn masked_config_body(cfg: Option<&ServerConfig>) -> Value {
    const MASK: &str = "********";
    match cfg {
        None => Value::Null,
        Some(c @ ServerConfig::Stdio { command, args, env, enabled, .. }) => {
            with_timeout(json!({"transport": "stdio", "command": command, "args": args, "env": admin::mask_map(env), "enabled": enabled}), c)
        }
        Some(c @ ServerConfig::Http { url, headers, oauth, enabled, .. }) => {
            let oauth = oauth.as_ref().map(|o| {
                json!({"client_id": o.client_id.as_ref().filter(|s| !s.is_empty()).map(|_| MASK), "client_secret": o.client_secret.as_ref().filter(|s| !s.is_empty()).map(|_| MASK)})
            });
            let hdrs: serde_json::Map<String, Value> = headers.keys().map(|k| (k.clone(), json!(MASK))).collect();
            with_timeout(json!({"transport": "http", "url": url, "headers": hdrs, "oauth": oauth, "enabled": enabled}), c)
        }
    }
}

fn with_timeout(mut v: Value, cfg: &ServerConfig) -> Value {
    if let Some(t) = cfg.timeout() {
        v["timeout"] = json!(t);
    }
    v
}

#[cfg(test)]
mod tests;
