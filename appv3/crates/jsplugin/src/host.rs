//! QuickJS bridge to `appv3-plugin-host`'s native functions (`__n.sync`,
//! `__n.async`, `__n.re`, `__n.log`).

use appv3_plugin_host::{async_call, envelope, sync_call, HostState, NativeError};
use rquickjs::prelude::Async;
use rquickjs::{Ctx, Function, Object};
use serde_json::{json, Value};
use std::cell::Cell;
use std::rc::Rc;
use std::time::Instant;

/// `last_tick` is the watchdog's heartbeat (`runtime.rs`). A sync native
/// blocks the plugin's thread and with it the ticker, so the time it took is
/// not JavaScript running without yielding: the heartbeat is refreshed when
/// the native returns. An async native that returns has done the same: the
/// script resumes right then, possibly before the ticker has run, so it
/// refreshes the heartbeat too (`await sleep(1)` hands the script a new budget).
pub fn install(ctx: &Ctx<'_>, st: Rc<HostState>, last_tick: Rc<Cell<Instant>>) -> rquickjs::Result<()> {
    let n = Object::new(ctx.clone())?;
    let plugin = st.plugin.clone();
    n.set(
        "log",
        Function::new(ctx.clone(), move |level: String, msg: String| match level.as_str() {
            "debug" => tracing::debug!(target: "plugin", "[{}] {}", plugin, msg),
            "warn" => tracing::warn!(target: "plugin", "[{}] {}", plugin, msg),
            "error" => tracing::error!(target: "plugin", "[{}] {}", plugin, msg),
            _ => tracing::info!(target: "plugin", "[{}] {}", plugin, msg),
        })?,
    )?;
    let s1 = st.clone();
    let beat = last_tick.clone();
    n.set(
        "sync",
        Function::new(ctx.clone(), move |name: String, arg: String| -> String {
            let arg: Value = serde_json::from_str(&arg).unwrap_or(Value::Null);
            let reply = envelope(sync_call(&s1, &name, arg));
            beat.set(Instant::now());
            reply
        })?,
    )?;
    // Regex ops take the haystack as a plain JS string: routing it through
    // the JSON envelope would escape and re-parse every tool output per call.
    let s3 = st.clone();
    n.set(
        "re",
        Function::new(ctx.clone(), move |op: String, id: f64, text: String| -> String {
            let re = s3.regexes.borrow();
            let id = if id >= 0.0 { id as u64 } else { u64::MAX };
            let r = match op.as_str() {
                "test" => re.test(id, &text).map(|b| json!(b)),
                "first" => re.exec(id, &text, false),
                _ => re.exec(id, &text, true),
            };
            envelope(r.map_err(NativeError::error))
        })?,
    )?;
    let s2 = st;
    n.set(
        "async",
        Function::new(
            ctx.clone(),
            Async(move |name: String, arg: String| {
                let st = s2.clone();
                let beat = last_tick.clone();
                async move {
                    let arg: Value = serde_json::from_str(&arg).unwrap_or(Value::Null);
                    let reply = envelope(async_call(st, &name, arg).await);
                    beat.set(Instant::now());
                    Ok::<String, rquickjs::Error>(reply)
                }
            }),
        )?,
    )?;
    ctx.globals().set("__n", n)?;
    Ok(())
}
