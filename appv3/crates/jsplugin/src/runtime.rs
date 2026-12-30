//! One QuickJS runtime per plugin file, owned by a dedicated OS thread with
//! its own single-threaded tokio runtime. Callers talk to it via a channel;
//! every call runs as its own local task, so a call that is awaiting I/O
//! (an OAuth callback, a token refresh) never blocks the plugin's other calls.
//!
//! A watchdog keeps a plugin from hanging the server: a ticker task on the
//! plugin's own thread refreshes a timestamp every [`TICK`], so it only
//! falls behind while JavaScript runs without yielding. QuickJS's interrupt
//! handler aborts the running code once that lasts [`BUSY_LIMIT`]. Waits on
//! host natives (an unbounded `fetch`) are not JavaScript; blocking callers
//! are bounded by [`BLOCKING_CALL_TIMEOUT`](appv3_plugin_host::BLOCKING_CALL_TIMEOUT) instead, async ones by dropping.

use crate::host;
use crate::transpile;
use appv3_plugin_host::sandbox::normalize;
use appv3_plugin_host::{
    CallResult, CommandCtx, HostState, ImportJail, LoadOptions, LoadedPlugin, Mode, PluginError as JsError, Policy, RuntimeKind, Target, ToolCtx, ToolSpec, BUSY_LIMIT,
    LOAD_TIMEOUT,
};
use async_trait::async_trait;
use rquickjs::loader::{ImportAttributes, Loader, Resolver};
use rquickjs::{AsyncContext, AsyncRuntime, Ctx, Function, JobError, Module, Object, Promise};
use serde_json::{Map, Value};
use std::cell::Cell;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, watch};

const PRELUDE: &str = include_str!("prelude.js");
const MODULE: &str = include_str!("module.js");
/// Per-plugin heap cap (QuickJS allocations only).
const MEMORY_LIMIT: usize = 512 << 20;
const THREAD_STACK: usize = 16 << 20;
const JS_STACK: usize = 8 << 20;
const TICK: Duration = Duration::from_millis(250);
const DISPOSE_TIMEOUT: Duration = Duration::from_secs(5);

/// Names a tool call to the plugin's code, so a cancel finds its `ctx.signal`.
static NEXT_TOOL_KEY: AtomicU64 = AtomicU64::new(1);

/// Dropped before the tool call's answer arrived (the caller stopped), it
/// tells the plugin's code to fire that call's `ctx.signal`.
struct StopSignal {
    tx: mpsc::UnboundedSender<Msg>,
    key: u64,
    answered: bool,
}

impl Drop for StopSignal {
    fn drop(&mut self) {
        if !self.answered {
            let _ = self.tx.send(Msg::Cancel(self.key));
        }
    }
}

thread_local! {
    /// Set by the interrupt handler when it aborts running code, so the
    /// resulting exception is reported as a timeout (the handler and the
    /// code it interrupts run on the same plugin thread).
    static INTERRUPTED: Cell<bool> = const { Cell::new(false) };
    /// This plugin thread's [`Limits::busy`](appv3_plugin_host::Limits), for the timeout message.
    static BUSY: Cell<Duration> = const { Cell::new(BUSY_LIMIT) };
    /// Counts the jobs the interrupt handler killed (see [`job_error`]); a call
    /// in flight watches it to stop waiting for an answer that cannot come.
    static JOB_INTERRUPTS: watch::Sender<u64> = watch::channel(0).0;
}

fn interrupted_error() -> JsError {
    let busy = BUSY.with(Cell::get).as_secs_f64();
    JsError { name: "TimeoutError".into(), message: format!("plugin ran JavaScript for more than {busy} s without yielding; interrupted"), ..Default::default() }
}

type Reply = Box<dyn FnOnce(Result<CallResult, JsError>) + Send>;

enum Msg {
    Call {
        target: String,
        method: String,
        args: String,
        mode: Mode,
        reply: Reply,
    },
    Tool {
        name: String,
        args: String,
        ctx: String,
        key: u64,
        reply: Reply,
    },
    /// The caller of tool call `key` is gone (a stop): fire the call's `ctx.signal`.
    Cancel(u64),
    Command {
        name: String,
        ctx: String,
        reply: Reply,
    },
    Drop(u64),
    Dispose(tokio::sync::oneshot::Sender<()>),
}

/// A loaded plugin file.
///
/// # Plugin API v1 and v2
///
/// What a file provides is decided by its exports. A v1 plugin exports
/// `provider` and/or a `plugin()` factory; [`JsPlugin::describe`] reports
/// `exports`, `provider`, `providerMethods`, `providerInvalid` and
/// `pluginFactory`, and consumers call `Target::export("provider")` (a
/// provider) or the object `plugin()` returns (tool hooks, kept with
/// `Mode::Keep`).
///
/// A v2 plugin (a bundle's code) has an object as its default export:
/// `export default { tools, hooks, provider }`. `describe["default"]` then
/// holds
///
/// ```text
/// tools:            [{name, description, input, readOnly}], validated at load
/// warnings:         ["tool x: input property 'y' has no description", …]
/// hooks:            names of the function members of `default.hooks`
///                   (`"tool.before"`, `"tool.after"`, `"applies_to"`)
/// provider:         the JSON fields of `default.provider`   ┐ exactly like v1's
/// providerMethods:  its function members                    │ top-level
/// providerInvalid:  typeof `default.provider`, when invalid ┘ describe fields
/// ```
///
/// `tools` and `warnings` are always there. `hooks` and the provider keys are
/// present only when the default export has `hooks` / `provider`; hooks that
/// are not an object of functions fail the load, a provider is validated by
/// the consumer like v1's. A v1 file has no `default` key (a function default
/// export is the v1 factory).
///
/// How a consumer reaches each part, mirroring v1's conventions:
///
/// * **Tools**: [`JsPlugin::tools`] and [`JsPlugin::run_tool`].
/// * **Hooks**: there is no factory to call and no handle to keep; the hooks
///   object is `Target::export("default.hooks")`. Call method `"tool.before"`
///   or `"tool.after"` with `Mode::Args` and `[input, output]` (v1's
///   arguments, read the mutated `args[1]` back), and `"applies_to"` with
///   `Mode::Value` and `[agent_name, role]`. A hook exists when its name is
///   in `describe["default"]["hooks"]`.
/// * **Provider**: the provider object is `Target::export("default.provider")`,
///   where v1 uses `Target::export("provider")`. Call `"build"` with
///   `Mode::Keep` (it returns the instance, kept under a handle), and
///   `"login"`, `"oauthCallback"`, `"isConfigured"`, `"discoverModels"` and
///   `"getUsage"` with `Mode::Value`, with the same arguments as v1. Validate
///   it from `describe["default"]` the way v1 does from `describe`.
///
/// With a [`Sandbox`](crate::Sandbox) the natives the code uses refuse what
/// its permissions do not grant (a `PermissionError`), and credentials are
/// available only for the provider declared in `default.provider.id`, and
/// only while the host's gate accepts it for the plugin
/// ([`set_credentials_gate`](crate::set_credentials_gate)).
/// Without one the plugin has full access, as every v1 plugin always had.
pub struct JsPlugin {
    pub path: PathBuf,
    /// File name (`my_plugin.ts`).
    pub file_name: String,
    /// File stem (`my_plugin`).
    pub stem: String,
    /// `__oad_describe()`: export names, `provider` fields, plugin factory,
    /// and for a v2 module the `default` entry described above.
    pub describe: Value,
    tools: Vec<ToolSpec>,
    commands: Vec<String>,
    warnings: Vec<String>,
    tx: mpsc::UnboundedSender<Msg>,
    blocking_call: Duration,
}

impl std::fmt::Debug for JsPlugin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("JsPlugin").field("path", &self.path).finish()
    }
}

impl JsPlugin {
    /// Spawn the plugin's runtime thread and evaluate the module, with full
    /// access (no sandbox). Same as [`JsPlugin::load_with`]
    /// with `LoadOptions { sandbox: None }`.
    pub fn load(path: &Path) -> Result<Arc<JsPlugin>, String> {
        Self::load_with(path, LoadOptions::default())
    }

    /// Spawn the plugin's runtime thread and evaluate the module. With a
    /// sandbox the data folder is created first, and the code runs under the
    /// sandbox's permissions. A tool definition that breaks the rules fails
    /// the load with an error naming the tool.
    pub fn load_with(path: &Path, opts: LoadOptions) -> Result<Arc<JsPlugin>, String> {
        let path = path.to_path_buf();
        let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        let stem = path.file_stem().and_then(|n| n.to_str()).unwrap_or("").to_string();
        // A bundle's entry file is usually `index.ts`: log under the plugin's name instead.
        let label = opts.sandbox.as_ref().map(|s| s.plugin.clone()).unwrap_or_else(|| stem.clone());
        let policy = opts.sandbox.map(|sb| Policy::new(sb, &path)).transpose()?;
        let limits = opts.limits;
        let (tx, rx) = mpsc::unbounded_channel();
        let (init_tx, init_rx) = std::sync::mpsc::channel::<Result<Value, String>>();
        let p = path.clone();
        std::thread::Builder::new()
            .name(format!("plugin-{label}"))
            .stack_size(THREAD_STACK)
            .spawn(move || thread_main(p, label, policy, limits.busy, rx, init_tx))
            .map_err(|e| e.to_string())?;
        let describe = match init_rx.recv_timeout(LOAD_TIMEOUT) {
            Ok(r) => r?,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => return Err(format!("plugin took longer than {} s to load", LOAD_TIMEOUT.as_secs())),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => return Err("plugin runtime thread exited during load".to_string()),
        };
        let tools = parse_tools(&describe);
        let commands = describe.pointer("/default/commands").and_then(Value::as_array).map(|a| a.iter().filter_map(|c| c.as_str().map(String::from)).collect()).unwrap_or_default();
        let warnings = describe.pointer("/default/warnings").and_then(Value::as_array).map(|a| a.iter().filter_map(|w| w.as_str().map(String::from)).collect()).unwrap_or_default();
        Ok(Arc::new(JsPlugin { path, file_name, stem, describe, tools, commands, warnings, tx, blocking_call: limits.blocking_call }))
    }

    /// The tools of `export default { tools: [...] }`, in declaration order
    /// (empty for a module without them).
    pub fn tools(&self) -> &[ToolSpec] {
        &self.tools
    }

    /// The handler names of `export default { commands: {...} }`, in
    /// declaration order.
    pub fn commands(&self) -> &[String] {
        &self.commands
    }

    /// Run palette command `name`: `commands[name](ctx)`, awaiting a promise.
    /// Returns `{"result": <its JSON return value>, "actions": [...]}`, where
    /// each action is what the handler asked the app to do, in order:
    /// `{"type": "toast", "message", "kind"}`, `{"type": "open_panel", "panel"}`
    /// or `{"type": "compose_message", "text"}`. Like [`JsPlugin::run_tool`],
    /// the wait is not bounded here.
    #[allow(clippy::result_large_err)] // see `call`
    pub async fn run_command(&self, name: &str, ctx: CommandCtx) -> Result<Value, JsError> {
        if !self.commands.iter().any(|c| c == name) {
            return Err(JsError::new(format!("{} has no command named '{name}'", self.file_name)));
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        let reply: Reply = Box::new(move |r| {
            let _ = tx.send(r);
        });
        let msg = Msg::Command { name: name.to_string(), ctx: serde_json::to_string(&ctx).unwrap_or_else(|_| "{}".into()), reply };
        if let Err(mpsc::error::SendError(Msg::Command { reply, .. })) = self.tx.send(msg) {
            reply(Err(JsError::new("plugin runtime has stopped")));
        }
        rx.await.unwrap_or_else(|_| Err(JsError::new("plugin runtime has stopped"))).map(|r| r.value)
    }

    /// Problems found at load that do not stop the plugin, such as
    /// `tool draft_release_notes: input property 'since' has no description`.
    pub fn warnings(&self) -> &[String] {
        &self.warnings
    }

    /// Run tool `name`: `run(args, ctx)`, awaiting a promise. Returns the JSON
    /// of what it returned: a string, or an array of content blocks
    /// (`{"type": "text", "text"}` / `{"type": "image", "data", "mimeType"}`);
    /// anything else fails. A tool that throws (or rejects) yields its
    /// `JsError`, and so does an unknown `name`. `args` is passed as is, with
    /// `null` standing for `{}`; no marker in it is turned into a callback
    /// or handle, since a model wrote it.
    ///
    /// Nothing here bounds the wait: busy JavaScript is interrupted after
    /// [`BUSY_LIMIT`], but a tool awaiting a `fetch` that never answers is
    /// not, so callers wrap this in their own timeout. Dropping the future
    /// fires the call's `ctx.signal`; the tool ends only what it passed that
    /// signal to (`fetch`, `sleep`, `subprocess.run`).
    #[allow(clippy::result_large_err)] // see `call`
    pub async fn run_tool(&self, name: &str, args: Value, ctx: ToolCtx) -> Result<Value, JsError> {
        if !self.tools.iter().any(|t| t.name == name) {
            return Err(JsError::new(format!("{} has no tool named '{name}'", self.file_name)));
        }
        let args = if args.is_null() { Value::Object(Map::new()) } else { args };
        let (tx, rx) = tokio::sync::oneshot::channel();
        let reply: Reply = Box::new(move |r| {
            let _ = tx.send(r);
        });
        let key = NEXT_TOOL_KEY.fetch_add(1, Ordering::Relaxed);
        let msg = Msg::Tool { name: name.to_string(), args: args.to_string(), ctx: serde_json::to_string(&ctx).unwrap_or_else(|_| "{}".into()), key, reply };
        if let Err(mpsc::error::SendError(Msg::Tool { reply, .. })) = self.tx.send(msg) {
            reply(Err(JsError::new("plugin runtime has stopped")));
        }
        let mut stop = StopSignal { tx: self.tx.clone(), key, answered: false };
        let answer = rx.await;
        stop.answered = true;
        answer.unwrap_or_else(|_| Err(JsError::new("plugin runtime has stopped"))).map(|r| r.value)
    }

    fn send(&self, target: &Target, method: &str, args: &[Value], mode: Mode, reply: Reply) {
        let args = serde_json::to_string(args).unwrap_or_else(|_| "[]".into());
        let msg = Msg::Call { target: target.json(), method: method.to_string(), args, mode, reply };
        if let Err(mpsc::error::SendError(Msg::Call { reply, .. })) = self.tx.send(msg) {
            reply(Err(JsError::new("plugin runtime has stopped")));
        }
    }

    /// Call `target[method](...args)`, awaiting a returned promise.
    #[allow(clippy::result_large_err)] // JsError carries name, message, stack and props
    pub async fn call(&self, target: &Target, method: &str, args: &[Value], mode: Mode) -> Result<CallResult, JsError> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        self.send(
            target,
            method,
            args,
            mode,
            Box::new(move |r| {
                let _ = tx.send(r);
            }),
        );
        rx.await.unwrap_or_else(|_| Err(JsError::new("plugin runtime has stopped")))
    }

    /// Blocking variant of [`call`] for synchronous callers, bounded by
    /// [`Limits::blocking_call`](appv3_plugin_host::Limits), by default
    /// [`BLOCKING_CALL_TIMEOUT`](appv3_plugin_host::BLOCKING_CALL_TIMEOUT) (it can run on an async worker thread).
    #[allow(clippy::result_large_err)] // see `call`
    pub fn call_blocking(&self, target: &Target, method: &str, args: &[Value], mode: Mode) -> Result<CallResult, JsError> {
        let (tx, rx) = std::sync::mpsc::channel();
        self.send(
            target,
            method,
            args,
            mode,
            Box::new(move |r| {
                let _ = tx.send(r);
            }),
        );
        match rx.recv_timeout(self.blocking_call) {
            Ok(r) => r,
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err(JsError {
                name: "TimeoutError".into(),
                message: format!("plugin call '{method}' timed out after {} s", self.blocking_call.as_secs_f64()),
                ..Default::default()
            }),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(JsError::new("plugin runtime has stopped")),
        }
    }

    /// Release an object kept by a `Mode::Keep` call.
    pub fn release(&self, handle: u64) {
        let _ = self.tx.send(Msg::Drop(handle));
    }
}

#[async_trait]
impl LoadedPlugin for JsPlugin {
    fn runtime_kind(&self) -> RuntimeKind {
        RuntimeKind::Js
    }
    fn path(&self) -> &Path {
        &self.path
    }
    fn file_name(&self) -> &str {
        &self.file_name
    }
    fn stem(&self) -> &str {
        &self.stem
    }
    fn describe(&self) -> &Value {
        &self.describe
    }
    fn tools(&self) -> &[ToolSpec] {
        &self.tools
    }
    fn commands(&self) -> &[String] {
        &self.commands
    }
    fn warnings(&self) -> &[String] {
        &self.warnings
    }
    async fn run_tool(&self, name: &str, args: Value, ctx: ToolCtx) -> Result<Value, JsError> {
        JsPlugin::run_tool(self, name, args, ctx).await
    }
    async fn run_command(&self, name: &str, ctx: CommandCtx) -> Result<Value, JsError> {
        JsPlugin::run_command(self, name, ctx).await
    }
    async fn call(&self, target: &Target, method: &str, args: &[Value], mode: Mode) -> Result<CallResult, JsError> {
        JsPlugin::call(self, target, method, args, mode).await
    }
    fn call_blocking(&self, target: &Target, method: &str, args: &[Value], mode: Mode) -> Result<CallResult, JsError> {
        JsPlugin::call_blocking(self, target, method, args, mode)
    }
    fn release(&self, handle: u64) {
        JsPlugin::release(self, handle);
    }
    async fn dispose(&self) {
        let (tx, rx) = tokio::sync::oneshot::channel();
        if self.tx.send(Msg::Dispose(tx)).is_ok() {
            let _ = tokio::time::timeout(DISPOSE_TIMEOUT, rx).await;
        }
    }
}

/// The tools `describe["default"]["tools"]` lists (already validated by the prelude).
fn parse_tools(describe: &Value) -> Vec<ToolSpec> {
    let Some(list) = describe.pointer("/default/tools").and_then(Value::as_array) else { return vec![] };
    list.iter()
        .filter_map(|t| {
            Some(ToolSpec {
                name: t.get("name")?.as_str()?.to_string(),
                description: t.get("description").and_then(Value::as_str).unwrap_or("").to_string(),
                input_schema: t.get("input").cloned().unwrap_or(Value::Null),
                read_only: t.get("readOnly").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect()
}

fn thread_main(path: PathBuf, label: String, policy: Option<Policy>, busy: Duration, rx: mpsc::UnboundedReceiver<Msg>, init_tx: std::sync::mpsc::Sender<Result<Value, String>>) {
    BUSY.with(|b| b.set(busy));
    let rt = match tokio::runtime::Builder::new_current_thread().enable_all().build() {
        Ok(rt) => rt,
        Err(e) => {
            let _ = init_tx.send(Err(e.to_string()));
            return;
        }
    };
    let local = tokio::task::LocalSet::new();
    local.block_on(&rt, async move {
        // The watchdog's heartbeat (see the module docs). Started before the
        // module evaluates so a busy top level is interrupted too.
        let last_tick = Rc::new(Cell::new(Instant::now()));
        let beat = last_tick.clone();
        tokio::task::spawn_local(async move {
            loop {
                tokio::time::sleep(TICK).await;
                beat.set(Instant::now());
            }
        });
        let (qrt, ctx, describe) = match init(&path, &label, policy, busy, last_tick).await {
            Ok(v) => v,
            Err(e) => {
                let _ = init_tx.send(Err(e));
                return;
            }
        };
        let _ = init_tx.send(Ok(describe));
        // Drives promises/timers that outlive the call that created them. A
        // job that throws ends a drive; log it and drive the rest.
        let (drt, dctx, who) = (qrt.clone(), ctx.clone(), label.clone());
        tokio::task::spawn_local(async move {
            while let Err(e) = drt.drive().await {
                let je = dctx.with(|ctx| job_error(&ctx, &e)).await;
                tracing::warn!("plugin_job_failed plugin={} error={}: {}", who, je.name, je.message);
            }
        });
        let mut rx = rx;
        while let Some(msg) = rx.recv().await {
            let ctx = ctx.clone();
            match msg {
                Msg::Call { target, method, args, mode, reply } => {
                    tokio::task::spawn_local(async move { reply(invoke(&ctx, target, method, args, mode).await) });
                }
                Msg::Tool { name, args, ctx: call_ctx, key, reply } => {
                    tokio::task::spawn_local(async move { reply(invoke_tool(&ctx, name, args, call_ctx, key).await) });
                }
                Msg::Cancel(key) => {
                    tokio::task::spawn_local(async move {
                        ctx.with(|ctx| {
                            if let Ok(f) = ctx.globals().get::<_, Function>("__oad_cancel_tool") {
                                let _ = f.call::<_, ()>((key as f64,));
                            }
                        })
                        .await
                    });
                }
                Msg::Command { name, ctx: call_ctx, reply } => {
                    tokio::task::spawn_local(async move { reply(invoke_command(&ctx, name, call_ctx).await) });
                }
                Msg::Drop(id) => {
                    tokio::task::spawn_local(async move {
                        ctx.with(|ctx| {
                            if let Ok(f) = ctx.globals().get::<_, Function>("__oad_drop") {
                                let _ = f.call::<_, ()>((id as f64,));
                            }
                        })
                        .await
                    });
                }
                Msg::Dispose(done) => {
                    let _ = ctx
                        .async_with(async |ctx| {
                            if let Ok(f) = ctx.globals().get::<_, Function>("__oad_dispose") {
                                if let Ok(p) = f.call::<_, Promise>(()) {
                                    let _ = p.into_future::<()>().await;
                                }
                            }
                        })
                        .await;
                    let _ = done.send(());
                    break;
                }
            }
        }
        drop(qrt);
    });
}

/// Turn a caught QuickJS error into a [`JsError`].
fn js_error(ctx: &Ctx<'_>, e: rquickjs::Error) -> JsError {
    if INTERRUPTED.with(|f| f.replace(false)) {
        // Clear the pending exception, or the next call on this context fails with it.
        let _ = ctx.catch();
        return interrupted_error();
    }
    if !matches!(e, rquickjs::Error::Exception) {
        return JsError::new(e.to_string());
    }
    let caught = ctx.catch();
    let json: Option<String> = ctx.globals().get::<_, Function>("__oad_error").ok().and_then(|f| f.call::<_, String>((caught.clone(),)).ok());
    let Some(v) = json.and_then(|s| serde_json::from_str::<Value>(&s).ok()) else {
        return JsError::new(format!("{caught:?}"));
    };
    JsError {
        name: v.get("name").and_then(|x| x.as_str()).unwrap_or("Error").to_string(),
        message: v.get("message").and_then(|x| x.as_str()).unwrap_or("").to_string(),
        stack: v.get("stack").and_then(|x| x.as_str()).map(String::from),
        props: v.get("props").and_then(|x| x.as_object()).cloned().unwrap_or_default(),
    }
}

#[allow(clippy::result_large_err)] // see `JsPlugin::call`
async fn invoke(ctx: &AsyncContext, target: String, method: String, args: String, mode: Mode) -> Result<CallResult, JsError> {
    let out = until_interrupted(ctx.async_with(async |ctx| {
        let args = ctx.json_parse(args).map_err(|e| {
            let error = js_error(&ctx, e);
            if error.message == "out of memory" {
                JsError::new("plugin argument parsing: out of memory")
            } else {
                JsError::new("plugin argument parsing failed")
            }
        })?;
        let r: rquickjs::Result<String> = async {
            let f: Function = ctx.globals().get("__oad_invoke")?;
            let p: Promise = f.call((target, method, args, mode.as_str()))?;
            p.into_future::<String>().await
        }
        .await;
        r.map_err(|e| js_error(&ctx, e))
    }))
    .await;
    call_result(&settle(ctx, out?).await?)
}

/// `__oad_run_tool(name, args, ctx, key)`: the tool's result, validated by the prelude.
#[allow(clippy::result_large_err)] // see `JsPlugin::call`
async fn invoke_tool(ctx: &AsyncContext, name: String, args: String, call_ctx: String, key: u64) -> Result<CallResult, JsError> {
    let out = until_interrupted(ctx.async_with(async |ctx| {
        let r: rquickjs::Result<String> = async {
            let f: Function = ctx.globals().get("__oad_run_tool")?;
            let p: Promise = f.call((name, args, call_ctx, key as f64))?;
            p.into_future::<String>().await
        }
        .await;
        r.map_err(|e| js_error(&ctx, e))
    }))
    .await;
    call_result(&settle(ctx, out?).await?)
}

/// `__oad_run_command(name, ctx)`: the command's result and the actions it asked for.
#[allow(clippy::result_large_err)] // see `JsPlugin::call`
async fn invoke_command(ctx: &AsyncContext, name: String, call_ctx: String) -> Result<CallResult, JsError> {
    let out = until_interrupted(ctx.async_with(async |ctx| {
        let r: rquickjs::Result<String> = async {
            let f: Function = ctx.globals().get("__oad_run_command")?;
            let p: Promise = f.call((name, call_ctx))?;
            p.into_future::<String>().await
        }
        .await;
        r.map_err(|e| js_error(&ctx, e))
    }))
    .await;
    call_result(&settle(ctx, out?).await?)
}

/// The result of an `async_with` call. In it a queued job that throws cancels
/// the call; its exception is reported like one the call threw.
#[allow(clippy::result_large_err)] // see `JsPlugin::call`
async fn settle<T>(ctx: &AsyncContext, r: Result<Result<T, JsError>, JobError>) -> Result<T, JsError> {
    match r {
        Ok(r) => r,
        Err(e) => Err(ctx.with(|ctx| job_error(&ctx, &e)).await),
    }
}

/// The error of a queued job that threw. QuickJS cannot catch an interrupt: it
/// ends the async function the job resumed without settling that function's
/// promise, so whichever call awaited it would wait forever. A job killed that
/// way tells every call in flight to stop waiting ([`until_interrupted`]); the
/// dead chain is not known, only that one of them is.
fn job_error(ctx: &Ctx<'_>, e: &JobError) -> JsError {
    let interrupted = INTERRUPTED.with(Cell::get);
    let err = js_error(ctx, rethrow(ctx, e));
    if interrupted {
        JOB_INTERRUPTS.with(|s| s.send_modify(|n| *n += 1));
    }
    err
}

/// `call`, or the interrupt error once a job is killed by the interrupt handler while it waits.
#[allow(clippy::result_large_err)] // see `JsPlugin::call`
async fn until_interrupted<T>(call: impl Future<Output = T>) -> Result<T, JsError> {
    let mut killed = JOB_INTERRUPTS.with(|s| s.subscribe());
    tokio::select! {
        out = call => Ok(out),
        _ = killed.changed() => Err(interrupted_error()),
    }
}

/// A failed job's exception, pending again on `ctx` so the error reporting reads it.
pub(crate) fn rethrow(ctx: &Ctx<'_>, e: &JobError) -> rquickjs::Error {
    match e.into_value(ctx) {
        Ok(v) => ctx.throw(v),
        Err(err) => err,
    }
}

/// The bridge's JSON reply as a [`CallResult`].
#[allow(clippy::result_large_err)] // see `JsPlugin::call`
fn call_result(json: &str) -> Result<CallResult, JsError> {
    let v: Value = serde_json::from_str(json).map_err(|e| JsError::new(format!("plugin returned a value that is not JSON-serialisable: {e}")))?;
    Ok(CallResult {
        handle: v.get("handle").and_then(|x| x.as_u64()),
        methods: v.get("methods").and_then(|m| m.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        args: v.get("args").and_then(|a| a.as_array()).cloned(),
        value: v.get("value").cloned().unwrap_or(Value::Null),
    })
}

async fn init(path: &Path, label: &str, policy: Option<Policy>, busy: Duration, last_tick: Rc<Cell<Instant>>) -> Result<(AsyncRuntime, AsyncContext, Value), String> {
    let rt = AsyncRuntime::new().map_err(|e| e.to_string())?;
    rt.set_memory_limit(MEMORY_LIMIT).await;
    rt.set_max_stack_size(JS_STACK).await;
    let tick = last_tick.clone();
    rt.set_interrupt_handler(Some(Box::new(move || {
        if last_tick.get().elapsed() <= busy {
            return false;
        }
        // A fresh budget for whatever runs next on this thread (the error
        // formatting below, the plugin's other calls).
        last_tick.set(Instant::now());
        INTERRUPTED.with(|f| f.set(true));
        true
    })))
    .await;
    rt.set_loader(PluginResolver { jail: policy.as_ref().map(Policy::import_jail) }, PluginLoader).await;
    let who = label.to_string();
    rt.set_host_promise_rejection_tracker(Some(Box::new(move |ctx, _promise, reason, is_handled| {
        if !is_handled {
            let msg = ctx.globals().get::<_, Function>("__oad_error").ok().and_then(|f| f.call::<_, String>((reason,)).ok()).unwrap_or_default();
            tracing::warn!("plugin_unhandled_rejection plugin={} error={}", who, msg);
        }
    })))
    .await;
    let ctx = AsyncContext::full(&rt).await.map_err(|e| e.to_string())?;
    let state = HostState::new(label, policy);
    let st = state.clone();
    let spec = path.to_string_lossy().into_owned();
    let describe = ctx
        .async_with(async |ctx| {
            let r: rquickjs::Result<String> = async {
                host::install(&ctx, st, tick)?;
                ctx.eval::<(), _>(PRELUDE)?;
                let ns: Object = Module::import(&ctx, spec)?.into_future::<Object>().await?;
                ctx.globals().set("__oad_ns", ns)?;
                ctx.eval::<String, _>("__oad_describe()")
            }
            .await;
            r.map_err(|e| js_error(&ctx, e))
        })
        .await;
    let describe = settle(&ctx, describe).await.map_err(|je| match je.name.as_str() {
        "Error" | "" => je.message,
        n => format!("{n}: {}", je.message),
    })?;
    let describe: Value = serde_json::from_str(&describe).map_err(|e| e.to_string())?;
    // Credentials can open up for the provider the default export declares, and no other (the
    // host's gate still decides, at every use).
    if let Some(id) = describe.pointer("/default/provider/id").and_then(Value::as_str) {
        state.declare_provider(id);
    }
    Ok((rt, ctx, describe))
}

struct PluginResolver {
    /// A bundle's imports stay inside its folder.
    jail: Option<ImportJail>,
}

impl Resolver for PluginResolver {
    fn resolve<'js>(&mut self, _ctx: &Ctx<'js>, base: &str, name: &str, _attrs: Option<ImportAttributes<'js>>) -> rquickjs::Result<String> {
        if name == "openagentd" {
            return Ok(name.into());
        }
        // Relative or absolute file paths only (on Windows also `.\x`, `C:\x`, `\\server\x`).
        let relative = name.starts_with("./") || name.starts_with("../") || (cfg!(windows) && (name.starts_with(".\\") || name.starts_with("..\\")));
        if !(relative || name.starts_with('/') || Path::new(name).is_absolute()) {
            return Err(rquickjs::Error::new_resolving_message(base, name, "only relative imports and \"openagentd\" are supported"));
        }
        let dir = Path::new(base).parent().unwrap_or(Path::new("/"));
        let p = normalize(&dir.join(name));
        let s = p.to_string_lossy();
        let candidates = [p.clone(), PathBuf::from(format!("{s}.ts")), PathBuf::from(format!("{s}.js")), p.join("index.ts"), p.join("index.js")];
        if let Some(c) = candidates.iter().find(|c| c.is_file()) {
            return match &self.jail {
                None => Ok(c.to_string_lossy().into_owned()),
                Some(jail) => jail.check(c, name).map(|real| real.to_string_lossy().into_owned()).map_err(|d| rquickjs::Error::new_resolving_message(base, name, d.message)),
            };
        }
        Err(rquickjs::Error::new_resolving_message(base, name, "file not found"))
    }
}

pub(crate) struct PluginLoader;

impl Loader for PluginLoader {
    fn load<'js>(&mut self, ctx: &Ctx<'js>, name: &str, _attrs: Option<ImportAttributes<'js>>) -> rquickjs::Result<Module<'js, rquickjs::module::Declared>> {
        if name == "openagentd" {
            return Module::declare(ctx.clone(), name, MODULE);
        }
        let src = std::fs::read_to_string(name).map_err(|e| rquickjs::Error::new_loading_message(name, e.to_string()))?;
        let js = transpile::transpile(Path::new(name), &src).map_err(|e| rquickjs::Error::new_loading_message(name, e))?;
        Module::declare(ctx.clone(), name, js)
    }
}
