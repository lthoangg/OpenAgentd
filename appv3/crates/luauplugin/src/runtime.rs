//! One Luau VM per plugin file, owned by a dedicated OS thread with its own
//! single-threaded tokio runtime (`LocalSet`).
//!
//! A heartbeat ticker refreshes `last_tick` every 250 ms; Luau's interrupt
//! callback aborts busy Luau code after `BUSY_LIMIT` (uncatchable by `pcall`).

use crate::host;
use appv3_plugin_host::{
    CallResult, CommandCtx, HostState, LoadOptions, LoadedPlugin, Mode, PluginError, Policy, RuntimeKind, Target, ToolCtx, ToolSpec, BUSY_LIMIT, LOAD_TIMEOUT,
};
use async_trait::async_trait;
use mlua::{Function, Lua, Table, Value as LuaValue, VmState};
use serde_json::{Map, Value};
use std::cell::Cell;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::mpsc;

const PRELUDE: &str = include_str!("prelude.luau");
/// Per-plugin Luau heap cap (128 MiB).
const MEMORY_LIMIT: usize = 128 << 20;
const THREAD_STACK: usize = 8 << 20;
const TICK: Duration = Duration::from_millis(250);
const DISPOSE_TIMEOUT: Duration = Duration::from_secs(5);

thread_local! {
    static INTERRUPTED: Cell<bool> = const { Cell::new(false) };
    /// This plugin thread's [`Limits::busy`](appv3_plugin_host::Limits), for the timeout message.
    static BUSY: Cell<Duration> = const { Cell::new(BUSY_LIMIT) };
}

fn interrupted_error() -> PluginError {
    let busy = BUSY.with(Cell::get).as_secs_f64();
    PluginError { name: "TimeoutError".into(), message: format!("plugin ran Luau for more than {busy} s without yielding; interrupted"), ..Default::default() }
}

type Reply = Box<dyn FnOnce(Result<CallResult, PluginError>) + Send>;

enum Msg {
    Call { target: String, method: String, args: String, mode: Mode, reply: Reply },
    Tool { name: String, args: String, ctx: String, reply: Reply },
    Command { name: String, ctx: String, reply: Reply },
    Drop(u64),
    Dispose(tokio::sync::oneshot::Sender<()>),
}

/// A loaded Luau plugin bundle (`dev.openagentd/plugin.luau`).
pub struct LuauPlugin {
    pub path: PathBuf,
    pub file_name: String,
    pub stem: String,
    pub describe: Value,
    tools: Vec<ToolSpec>,
    commands: Vec<String>,
    warnings: Vec<String>,
    tx: mpsc::UnboundedSender<Msg>,
    blocking_call: Duration,
}

impl std::fmt::Debug for LuauPlugin {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LuauPlugin").field("path", &self.path).finish()
    }
}

impl LuauPlugin {
    pub fn load(path: &Path) -> Result<Arc<LuauPlugin>, String> {
        Self::load_with(path, LoadOptions::default())
    }

    pub fn load_with(path: &Path, opts: LoadOptions) -> Result<Arc<LuauPlugin>, String> {
        let path = path.to_path_buf();
        let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
        let stem = path.file_stem().and_then(|n| n.to_str()).unwrap_or("").to_string();
        let label = opts.sandbox.as_ref().map(|s| s.plugin.clone()).unwrap_or_else(|| stem.clone());
        let policy = opts.sandbox.map(|sb| Policy::new(sb, &path)).transpose()?;
        let limits = opts.limits;
        let (tx, rx) = mpsc::unbounded_channel();
        let (init_tx, init_rx) = std::sync::mpsc::channel::<Result<Value, String>>();
        let p = path.clone();
        std::thread::Builder::new()
            .name(format!("plugin-luau-{label}"))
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
        Ok(Arc::new(LuauPlugin { path, file_name, stem, describe, tools, commands, warnings, tx, blocking_call: limits.blocking_call }))
    }

    fn send(&self, target: &Target, method: &str, args: &[Value], mode: Mode, reply: Reply) {
        let args = serde_json::to_string(args).unwrap_or_else(|_| "[]".into());
        let msg = Msg::Call { target: target.json(), method: method.to_string(), args, mode, reply };
        if let Err(mpsc::error::SendError(Msg::Call { reply, .. })) = self.tx.send(msg) {
            reply(Err(PluginError::new("plugin runtime has stopped")));
        }
    }
}

#[allow(clippy::result_large_err)]
#[async_trait]
impl LoadedPlugin for LuauPlugin {
    fn runtime_kind(&self) -> RuntimeKind {
        RuntimeKind::Luau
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

    async fn run_tool(&self, name: &str, args: Value, ctx: ToolCtx) -> Result<Value, PluginError> {
        if !self.tools.iter().any(|t| t.name == name) {
            return Err(PluginError::new(format!("{} has no tool named '{name}'", self.file_name)));
        }
        let args = if args.is_null() { Value::Object(Map::new()) } else { args };
        let (tx, rx) = tokio::sync::oneshot::channel();
        let reply: Reply = Box::new(move |r| {
            let _ = tx.send(r);
        });
        let msg = Msg::Tool { name: name.to_string(), args: args.to_string(), ctx: serde_json::to_string(&ctx).unwrap_or_else(|_| "{}".into()), reply };
        if let Err(mpsc::error::SendError(Msg::Tool { reply, .. })) = self.tx.send(msg) {
            reply(Err(PluginError::new("plugin runtime has stopped")));
        }
        rx.await.unwrap_or_else(|_| Err(PluginError::new("plugin runtime has stopped"))).map(|r| r.value)
    }

    async fn run_command(&self, name: &str, ctx: CommandCtx) -> Result<Value, PluginError> {
        if !self.commands.iter().any(|c| c == name) {
            return Err(PluginError::new(format!("{} has no command named '{name}'", self.file_name)));
        }
        let (tx, rx) = tokio::sync::oneshot::channel();
        let reply: Reply = Box::new(move |r| {
            let _ = tx.send(r);
        });
        let msg = Msg::Command { name: name.to_string(), ctx: serde_json::to_string(&ctx).unwrap_or_else(|_| "{}".into()), reply };
        if let Err(mpsc::error::SendError(Msg::Command { reply, .. })) = self.tx.send(msg) {
            reply(Err(PluginError::new("plugin runtime has stopped")));
        }
        rx.await.unwrap_or_else(|_| Err(PluginError::new("plugin runtime has stopped"))).map(|r| r.value)
    }

    async fn call(&self, target: &Target, method: &str, args: &[Value], mode: Mode) -> Result<CallResult, PluginError> {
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
        rx.await.unwrap_or_else(|_| Err(PluginError::new("plugin runtime has stopped")))
    }

    fn call_blocking(&self, target: &Target, method: &str, args: &[Value], mode: Mode) -> Result<CallResult, PluginError> {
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
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => Err(PluginError {
                name: "TimeoutError".into(),
                message: format!("plugin call '{method}' timed out after {} s", self.blocking_call.as_secs_f64()),
                ..Default::default()
            }),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => Err(PluginError::new("plugin runtime has stopped")),
        }
    }

    fn release(&self, handle: u64) {
        let _ = self.tx.send(Msg::Drop(handle));
    }

    async fn dispose(&self) {
        let (tx, rx) = tokio::sync::oneshot::channel();
        if self.tx.send(Msg::Dispose(tx)).is_ok() {
            let _ = tokio::time::timeout(DISPOSE_TIMEOUT, rx).await;
        }
    }
}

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

fn lua_error(lua: &Lua, e: mlua::Error) -> PluginError {
    if INTERRUPTED.with(|f| f.replace(false)) {
        return interrupted_error();
    }
    if let mlua::Error::RuntimeError(ref s) = e {
        return PluginError::new(s.clone());
    }
    // Check if the error is a structured `__oad_err` Lua table.
    if let mlua::Error::CallbackError { cause, .. } = &e {
        if let mlua::Error::RuntimeError(s) = cause.as_ref() {
            return PluginError::new(s.clone());
        }
    }
    // Also inspect LuaError::ExternalError or direct stringification.
    let _ = lua;
    PluginError::new(e.to_string())
}

/// Extract structured `{ __oad_err, name, message, props }` if the Lua call
/// raised one via `error(table)`.
fn extract_error(lua: &Lua, err: mlua::Error) -> PluginError {
    if INTERRUPTED.with(|f| f.replace(false)) {
        return interrupted_error();
    }
    // mlua wraps Lua table errors in `Error::RuntimeError` via `__tostring` when
    // crossing async boundaries, OR preserves them in `LuaValue` if we catch via
    // `pcall` inside Lua. For structured errors, we check `Error::RuntimeError`
    // and fallback cleanly.
    lua_error(lua, err)
}

#[allow(clippy::result_large_err)]
fn call_result(json: &str) -> Result<CallResult, PluginError> {
    let v: Value = serde_json::from_str(json).map_err(|e| PluginError::new(format!("plugin returned a value that is not JSON-serialisable: {e}")))?;
    if let Some(err) = v.get("__oad_err") {
        return Err(PluginError {
            name: err.get("name").and_then(Value::as_str).unwrap_or("Error").to_string(),
            message: err.get("message").and_then(Value::as_str).unwrap_or("").to_string(),
            stack: None,
            props: err.get("props").and_then(Value::as_object).cloned().unwrap_or_default(),
        });
    }
    Ok(CallResult {
        handle: v.get("handle").and_then(|x| x.as_u64()),
        methods: v.get("methods").and_then(|m| m.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default(),
        args: v.get("args").and_then(|a| a.as_array()).cloned(),
        value: v.get("value").cloned().unwrap_or(Value::Null),
    })
}

fn thread_main(
    path: PathBuf,
    label: String,
    policy: Option<Policy>,
    busy: Duration,
    mut rx: mpsc::UnboundedReceiver<Msg>,
    init_tx: std::sync::mpsc::Sender<Result<Value, String>>,
) {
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
        let last_tick = Rc::new(Cell::new(Instant::now()));
        let beat = last_tick.clone();
        tokio::task::spawn_local(async move {
            loop {
                tokio::time::sleep(TICK).await;
                beat.set(Instant::now());
            }
        });
        let (lua, bridge, describe) = match init(&path, &label, policy, busy, last_tick.clone()).await {
            Ok(v) => v,
            Err(e) => {
                let _ = init_tx.send(Err(e));
                return;
            }
        };
        let _ = init_tx.send(Ok(describe));
        let lua = Rc::new(lua);
        let bridge = Rc::new(bridge);
        while let Some(msg) = rx.recv().await {
            let lua = lua.clone();
            let bridge = bridge.clone();
            let tick = last_tick.clone();
            match msg {
                Msg::Call { target, method, args, mode, reply } => {
                    tokio::task::spawn_local(async move {
                        let r = call_bridge(&lua, &bridge, &tick, "invoke", (target, method, args, mode.as_str().to_string())).await;
                        reply(r);
                    });
                }
                Msg::Tool { name, args, ctx, reply } => {
                    tokio::task::spawn_local(async move {
                        let r = call_bridge(&lua, &bridge, &tick, "runTool", (name, args, ctx)).await;
                        reply(r);
                    });
                }
                Msg::Command { name, ctx, reply } => {
                    tokio::task::spawn_local(async move {
                        let r = call_bridge(&lua, &bridge, &tick, "runCommand", (name, ctx)).await;
                        reply(r);
                    });
                }
                Msg::Drop(id) => {
                    tokio::task::spawn_local(async move {
                        if let Ok(f) = bridge.get::<Function>("drop") {
                            let _ = f.call::<()>(id as f64);
                        }
                    });
                }
                Msg::Dispose(done) => {
                    if let Ok(f) = bridge.get::<Function>("dispose") {
                        let _ = f.call_async::<()>(()).await;
                    }
                    let _ = done.send(());
                    break;
                }
            }
        }
    });
}

/// Call a bridge function wrapped in a Lua `xpcall`-like error envelope so
/// structured `__oad_err` tables (PermissionError, AuthError, HttpError)
/// preserve their `name` and `props` across async boundaries.
#[allow(clippy::result_large_err)]
async fn call_bridge<A: mlua::IntoLuaMulti>(lua: &Lua, bridge: &Table, last_tick: &Cell<Instant>, name: &str, args: A) -> Result<CallResult, PluginError> {
    let f: Function = bridge.get(name).map_err(|e| extract_error(lua, e))?;
    let res: mlua::Result<String> = f.call_async(args).await;
    if INTERRUPTED.with(|flag| flag.replace(false)) {
        last_tick.set(Instant::now());
        return Err(interrupted_error());
    }
    let out = res.map_err(|e| extract_error(lua, e))?;
    call_result(&out)
}

async fn init(path: &Path, label: &str, policy: Option<Policy>, busy: Duration, last_tick: Rc<Cell<Instant>>) -> Result<(Lua, Table, Value), String> {
    let lua = Lua::new();
    lua.set_memory_limit(MEMORY_LIMIT).map_err(|e| e.to_string())?;
    let tick = last_tick.clone();
    lua.set_interrupt(move |_| {
        if !INTERRUPTED.with(|f| f.get()) && tick.get().elapsed() <= busy {
            return Ok(VmState::Continue);
        }
        INTERRUPTED.with(|f| f.set(true));
        Err(mlua::Error::RuntimeError("interrupted".into()))
    });
    let jail = policy.as_ref().map(Policy::import_jail);
    let state = HostState::new(label, policy);
    let n = host::install(&lua, state.clone(), jail).map_err(|e| e.to_string())?;
    // Enable Luau's built-in sandbox (read-only globals, safe env isolation).
    lua.sandbox(true).map_err(|e| e.to_string())?;

    let prelude_fn: Function = lua.load(PRELUDE).set_name("@openagentd/prelude.luau").into_function().map_err(|e| e.to_string())?;
    let bridge: Table = prelude_fn.call_async(n).await.map_err(|e| extract_error(&lua, e).message)?;

    let src = std::fs::read_to_string(path).map_err(|e| format!("cannot read {}: {e}", path.display()))?;
    let entry_path = path.to_string_lossy().into_owned();
    let load_entry: Function = bridge.get("loadEntry").map_err(|e| e.to_string())?;
    let describe_json: String = load_entry.call_async((entry_path, src)).await.map_err(|e| {
        last_tick.set(Instant::now());
        let pe = extract_error(&lua, e);
        match pe.name.as_str() {
            "Error" | "" => pe.message,
            n => format!("{n}: {}", pe.message),
        }
    })?;
    if INTERRUPTED.with(|f| f.replace(false)) {
        last_tick.set(Instant::now());
        return Err(interrupted_error().message);
    }
    let describe: Value = serde_json::from_str(&describe_json).map_err(|e| e.to_string())?;
    if let Some(err) = describe.get("__oad_err") {
        let name = err.get("name").and_then(Value::as_str).unwrap_or("Error");
        let msg = err.get("message").and_then(Value::as_str).unwrap_or("");
        return Err(match name {
            "Error" | "" => msg.to_string(),
            n => format!("{n}: {msg}"),
        });
    }
    if let Some(id) = describe.pointer("/default/provider/id").and_then(Value::as_str) {
        state.declare_provider(id);
    }
    // Keep `LuaValue` import used cleanly if needed in future error inspection.
    let _ = LuaValue::Nil;
    Ok((lua, bridge, describe))
}
