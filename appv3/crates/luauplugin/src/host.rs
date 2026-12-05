//! Luau bridge to `appv3-plugin-host`'s native functions (`__n`).

use appv3_plugin_host::{async_call, envelope, sync_call, HostState, ImportJail, NativeError};
use mlua::{Lua, LuaSerdeExt, Table, Value as LuaValue};
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};
use std::rc::Rc;

fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Resolve a relative Luau module (`./helper`, `./sub/mod`) inside `jail`.
fn resolve_luau(from: &str, spec: &str, jail: Option<&ImportJail>) -> Result<PathBuf, String> {
    let relative = spec.starts_with("./") || spec.starts_with("../");
    if !relative {
        return Err(format!("only relative require(\"./...\") and \"@openagentd\" are supported (got '{spec}')"));
    }
    let dir = Path::new(from).parent().unwrap_or(Path::new("/"));
    let p = normalize(&dir.join(spec));
    let s = p.to_string_lossy();
    let candidates = [p.clone(), PathBuf::from(format!("{s}.luau")), p.join("init.luau")];
    if let Some(c) = candidates.iter().find(|c| c.is_file()) {
        return match jail {
            None => Ok(c.clone()),
            Some(jail) => jail.check(c, spec).map_err(|d| d.message),
        };
    }
    Err(format!("module '{spec}' not found"))
}

pub fn install(lua: &Lua, st: Rc<HostState>, jail: Option<ImportJail>) -> mlua::Result<Table> {
    let n = lua.create_table()?;

    let plugin = st.plugin.clone();
    n.set(
        "log",
        lua.create_function(move |_, (level, msg): (String, String)| {
            match level.as_str() {
                "debug" => tracing::debug!(target: "plugin", "[{}] {}", plugin, msg),
                "warn" => tracing::warn!(target: "plugin", "[{}] {}", plugin, msg),
                "error" => tracing::error!(target: "plugin", "[{}] {}", plugin, msg),
                _ => tracing::info!(target: "plugin", "[{}] {}", plugin, msg),
            }
            Ok(())
        })?,
    )?;

    let s1 = st.clone();
    n.set(
        "sync",
        lua.create_function(move |_, (name, arg): (String, String)| {
            let arg: Value = serde_json::from_str(&arg).unwrap_or(Value::Null);
            Ok(envelope(sync_call(&s1, &name, arg)))
        })?,
    )?;

    let s3 = st.clone();
    n.set(
        "re",
        lua.create_function(move |_, (op, id, text): (String, f64, String)| {
            let re = s3.regexes.borrow();
            let id = if id >= 0.0 { id as u64 } else { u64::MAX };
            let r = match op.as_str() {
                "test" => re.test(id, &text).map(|b| json!(b)),
                "first" => re.exec(id, &text, false),
                _ => re.exec(id, &text, true),
            };
            Ok(envelope(r.map_err(NativeError::error)))
        })?,
    )?;

    let s2 = st;
    n.set(
        "async",
        lua.create_async_function(move |_, (name, arg): (String, String)| {
            let st = s2.clone();
            async move {
                let arg: Value = serde_json::from_str(&arg).unwrap_or(Value::Null);
                Ok(envelope(async_call(st, &name, arg).await))
            }
        })?,
    )?;

    n.set(
        "jsonEncode",
        lua.create_function(|lua, val: LuaValue| {
            let j: Value = lua.from_value(val).map_err(|e| mlua::Error::RuntimeError(format!("jsonEncode: {e}")))?;
            serde_json::to_string(&j).map_err(|e| mlua::Error::RuntimeError(format!("jsonEncode: {e}")))
        })?,
    )?;

    n.set(
        "jsonDecode",
        lua.create_function(|lua, text: String| {
            let j: Value = serde_json::from_str(&text).map_err(|e| mlua::Error::RuntimeError(format!("jsonDecode: {e}")))?;
            let opts = mlua::serde::SerializeOptions::new().serialize_none_to_null(false);
            lua.to_value_with(&j, opts)
        })?,
    )?;

    // Jailed module loader for relative `require("./...")`.
    n.set(
        "readModule",
        lua.create_function(move |_, (from, spec): (String, String)| {
            let resolved = resolve_luau(&from, &spec, jail.as_ref()).map_err(mlua::Error::RuntimeError)?;
            let src = std::fs::read_to_string(&resolved).map_err(|e| mlua::Error::RuntimeError(format!("cannot read {spec}: {e}")))?;
            Ok((resolved.to_string_lossy().into_owned(), src))
        })?,
    )?;

    // Compile a Luau source string into a function with a custom `require` env.
    n.set(
        "compileModule",
        lua.create_function(|lua, (name, src, env): (String, String, Table)| {
            let f = lua.load(&src).set_name(&name).set_environment(env).into_function()?;
            Ok(f)
        })?,
    )?;

    Ok(n)
}
