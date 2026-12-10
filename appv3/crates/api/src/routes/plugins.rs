//! `GET /api/plugins` — what the plugin runtime loaded, and what it could not.
//!
//! v3-only (v2 has no equivalent; the web UI treats 404 as "not available").
//! A plugin that fails to load, or that a consumer rejects, otherwise leaves
//! only a log line. The response also lists v2 `*.py` plugins with no
//! `*.ts`/`*.js` port, which v3 silently ignores. Single-file plugins load
//! once per process, so file changes apply after a restart (as in v2).
//!
//! `bundles` lists the plugin folders (`crate::plugins`), which reload
//! without a restart: `POST /api/plugins/reload` rescans them, and
//! `PUT /api/plugins/bundles/{name}` turns one on or off.
//!
//! What plugin folders add to the app (`crate::plugin_ui`):
//! `GET /contributions` lists it; `POST /bundles/{name}/commands/{id}` runs a
//! palette command; `POST /bundles/{name}/panels/{id}/frame` gives a panel's
//! page a single-use frame address; `POST /bundles/{name}/tools/{tool}` is a
//! panel calling its own plugin's tool; `GET`/`PUT /bundles/{name}/settings`
//! read and save the settings page. A reload or a toggle publishes
//! `config_changed` with `plugins`, so every open app refetches them.
//!
//! `GET /marketplace` lists the marketplace's plugins
//! (`crate::marketplace::plugins`), each marked `installed` when a plugin
//! of that name is in a plugin folder; `?refresh=1` fetches it now.

use crate::error::{ApiError, ApiResult};
use crate::schema::Body;
use crate::util::{blocking, body_value, json};
use crate::AppState;
use axum::body::Bytes;
use axum::extract::{Path as AxPath, Query};
use axum::response::Response;
use axum::routing::{get, post, put};
use axum::Router;
use serde_json::{json as j, Value};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Longest a palette command may run.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(30);
/// Longest a panel's call of its plugin's tool may run.
const PANEL_TOOL_TIMEOUT: Duration = Duration::from_secs(120);

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/", get(list_plugins))
        .route("/reload", post(reload_plugins))
        .route("/contributions", get(contributions))
        .route("/marketplace", get(marketplace))
        .route("/bundles/{name}", put(set_bundle_enabled))
        .route("/bundles/{name}/commands/{id}", post(run_command))
        .route("/bundles/{name}/panels/{id}/frame", post(panel_frame))
        .route("/bundles/{name}/tools/{tool}", post(call_panel_tool))
        .route("/bundles/{name}/settings", get(get_settings).put(put_settings))
        .route("/bundles/{name}/settings/frame", post(settings_frame))
}

async fn list_plugins() -> Response {
    json(plugins_body().await)
}

/// Tells every open app that what plugins contribute may have changed.
fn announce_plugins_changed() {
    appv3_agent::broadcaster::publish(crate::config_watch::EVENT, j!({"resources": ["plugins"]}));
}

async fn reload_plugins() -> Response {
    crate::plugins::reload().await;
    announce_plugins_changed();
    json(plugins_body().await)
}

async fn marketplace(Query(q): Query<HashMap<String, String>>) -> Response {
    let refresh = q.get("refresh").is_some_and(|v| v == "1" || v == "true");
    let (entries, source) = crate::marketplace::plugins::load(refresh).await;
    let installed: HashSet<String> = crate::plugins::found().into_iter().map(|f| f.name).collect();
    let plugins: Vec<Value> = entries
        .iter()
        .map(|e| {
            let mut v = e.to_json();
            v["installed"] = j!(installed.contains(&e.id));
            v
        })
        .collect();
    json(j!({"source": source, "plugins": plugins}))
}

async fn contributions() -> Response {
    json(crate::plugin_ui::contributions_json())
}

/// `{"enabled": bool}`: records the choice in `plugins.json`, reloads, and
/// answers with the bundle as it is now.
async fn set_bundle_enabled(AxPath(name): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let enabled = b.bool("enabled", None);
    b.finish(&["enabled"])?;
    if !crate::plugins::found().iter().any(|f| f.name == name) {
        return Err(ApiError::not_found(format!("Plugin '{name}' not found.")));
    }
    let config_dir = appv3_core::settings().config_dir.clone();
    let n = name.clone();
    blocking(move || appv3_plugins::set_enabled(&config_dir, &n, enabled)).await.map_err(ApiError::internal)?;
    crate::plugins::reload().await;
    announce_plugins_changed();
    let modules = appv3_kernel::global().status();
    let found = crate::plugins::found();
    let f = found.iter().find(|f| f.name == name).ok_or_else(|| ApiError::not_found(format!("Plugin '{name}' not found.")))?;
    Ok(json(crate::plugins::bundle_json(f, &modules)))
}

fn plugin_not_found(name: &str) -> ApiError {
    ApiError::not_found(format!("Plugin '{name}' not found or turned off."))
}

/// What the plugin's code threw, for the app to show.
fn plugin_failed(e: appv3_plugin_host::PluginError) -> ApiError {
    ApiError::new(502, e.message)
}

/// `{"workspace"?, "session_id"?}`: runs the command and answers
/// `{"result", "actions"}` (see `JsPlugin::run_command`).
async fn run_command(AxPath((name, id)): AxPath<(String, String)>, raw: Bytes) -> ApiResult<Response> {
    let v = if raw.is_empty() { j!({}) } else { body_value(&raw)? };
    let mut b = Body::new(&v)?;
    let workspace = b.opt_str("workspace");
    let session_id = b.opt_str("session_id");
    b.finish(&["workspace", "session_id"])?;
    let bundle = crate::plugin_ui::enabled_bundle(&name).ok_or_else(|| plugin_not_found(&name))?;
    let command = bundle.contributes.commands.iter().find(|c| c.id == id).ok_or_else(|| ApiError::not_found(format!("Plugin '{name}' has no command '{id}'.")))?;
    let code = crate::plugins::code_of(&name).ok_or_else(|| ApiError::conflict(format!("Plugin '{name}' has no code running.")))?;
    let ctx = appv3_plugin_host::CommandCtx { settings: crate::plugin_ui::effective(&name), workspace, session_id };
    match tokio::time::timeout(COMMAND_TIMEOUT, code.run_command(&command.run, ctx)).await {
        Ok(Ok(out)) => Ok(json(out)),
        Ok(Err(e)) => Err(plugin_failed(e)),
        Err(_) => Err(ApiError::new(504, format!("The command took longer than {} s.", COMMAND_TIMEOUT.as_secs()))),
    }
}

/// `{"head"?}`: a single-use address for the panel's page, loaded in a
/// sandboxed frame without the access key (as an MCP app's page is).
async fn panel_frame(AxPath((name, id)): AxPath<(String, String)>, raw: Bytes) -> ApiResult<Response> {
    let v = if raw.is_empty() { j!({}) } else { body_value(&raw)? };
    let mut b = Body::new(&v)?;
    let head = b.opt_str("head").unwrap_or_default();
    b.finish(&["head"])?;
    let bundle = crate::plugin_ui::enabled_bundle(&name).ok_or_else(|| plugin_not_found(&name))?;
    let panel = bundle.contributes.panels.into_iter().find(|p| p.id == id).ok_or_else(|| ApiError::not_found(format!("Plugin '{name}' has no panel '{id}'.")))?;
    let entry = panel.entry.clone();
    let html = tokio::fs::read_to_string(&entry).await.map_err(|e| ApiError::not_found(format!("The panel's page cannot be read: {e}")))?;
    let ticket = super::mcp::issue_plugin_frame(html, &panel.connect_domains, &panel.resource_domains, head)?;
    Ok(json(j!({"ticket": ticket, "url": format!("/api/mcp/app-frames/{ticket}")})))
}

/// `{"head"?}`: a single-use address for a plugin's custom HTML settings page.
async fn settings_frame(AxPath(name): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = if raw.is_empty() { j!({}) } else { body_value(&raw)? };
    let mut b = Body::new(&v)?;
    let head = b.opt_str("head").unwrap_or_default();
    b.finish(&["head"])?;
    let bundle = crate::plugin_ui::enabled_bundle(&name).ok_or_else(|| plugin_not_found(&name))?;
    let page = bundle.contributes.settings_page.ok_or_else(|| ApiError::not_found(format!("Plugin '{name}' has no custom settings page.")))?;
    let html = tokio::fs::read_to_string(&page.entry).await.map_err(|e| ApiError::not_found(format!("The settings page cannot be read: {e}")))?;
    let ticket = super::mcp::issue_plugin_frame(html, &page.connect_domains, &page.resource_domains, head)?;
    Ok(json(j!({"ticket": ticket, "url": format!("/api/mcp/app-frames/{ticket}")})))
}

/// `{"arguments"}`: a panel calling one of its own plugin's tools, answered
/// as an MCP `CallToolResult` (`{"result": {"content", "isError"?}}`).
async fn call_panel_tool(AxPath((name, tool)): AxPath<(String, String)>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let arguments = b.dict_any("arguments");
    b.finish(&["arguments"])?;
    crate::plugin_ui::enabled_bundle(&name).ok_or_else(|| plugin_not_found(&name))?;
    let code = crate::plugins::code_of(&name).ok_or_else(|| ApiError::conflict(format!("Plugin '{name}' has no code running.")))?;
    if !code.tools().iter().any(|t| t.name == tool) {
        return Err(ApiError::not_found(format!("Plugin '{name}' has no tool '{tool}'.")));
    }
    let ctx = appv3_plugin_host::ToolCtx { session_id: None, agent_name: "panel".into(), workspace: None, call_id: format!("panel-{}", crate::util::token_urlsafe()) };
    let result = match tokio::time::timeout(PANEL_TOOL_TIMEOUT, code.run_tool(&tool, Value::Object(arguments), ctx)).await {
        Ok(Ok(Value::String(text))) => j!({"content": [{"type": "text", "text": text}]}),
        Ok(Ok(blocks)) => j!({"content": blocks}),
        // A tool that throws is a result the panel shows, as in MCP.
        Ok(Err(e)) => j!({"content": [{"type": "text", "text": e.message}], "isError": true}),
        Err(_) => return Err(ApiError::new(504, format!("The tool took longer than {} s.", PANEL_TOOL_TIMEOUT.as_secs()))),
    };
    Ok(json(j!({"result": result})))
}

/// The settings page: `{"schema", "values", "secrets"}`, where `values`
/// leaves the secrets out and `secrets` says which are set.
fn settings_body(schema: &Value, values: &serde_json::Map<String, Value>) -> Value {
    let (shown, secrets) = appv3_plugins::settings::public(schema, values);
    j!({"schema": schema, "values": shown, "secrets": secrets})
}

fn settings_schema(name: &str) -> ApiResult<Value> {
    let bundle = crate::plugin_ui::enabled_bundle(name).ok_or_else(|| plugin_not_found(name))?;
    bundle.contributes.settings.ok_or_else(|| ApiError::not_found(format!("Plugin '{name}' has no settings.")))
}

async fn get_settings(AxPath(name): AxPath<String>) -> ApiResult<Response> {
    let schema = settings_schema(&name)?;
    let n = name.clone();
    let values = blocking(move || crate::plugin_ui::saved(&n)).await;
    Ok(json(settings_body(&schema, &values)))
}

/// `{"values": {key: value | null}}`: a key left out keeps its value (so a
/// secret need not be sent again) and `null` clears it. Never logged.
async fn put_settings(AxPath(name): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let changes = b.dict_any("values");
    b.finish(&["values"])?;
    let schema = settings_schema(&name)?;
    let (n, s) = (name.clone(), schema.clone());
    let saved = blocking(move || crate::plugin_ui::save(&n, &s, &changes)).await.map_err(|e| match e {
        crate::plugin_ui::SaveError::Invalid(why) => ApiError::new(422, why),
        crate::plugin_ui::SaveError::Io(why) => ApiError::internal(why),
    })?;
    Ok(json(settings_body(&schema, &saved)))
}

async fn plugins_body() -> Value {
    let mut body = blocking(|| {
        let dirs = appv3_core::settings().plugins_dirs.clone();
        // Force both consumers so their contract errors are recorded.
        let providers: Vec<(PathBuf, String)> = appv3_providers::plugin::provider_plugins().iter().filter_map(|p| Some((p.source()?.to_path_buf(), p.info().id.clone()))).collect();
        let hooks: Vec<(PathBuf, Vec<&'static str>)> = appv3_agent::plugins::tool_plugins()
            .iter()
            .filter_map(|p| {
                let mut h = vec![];
                if p.has_before() {
                    h.push("tool.before");
                }
                if p.has_after() {
                    h.push("tool.after");
                }
                Some((p.source()?.to_path_buf(), h))
            })
            .collect();
        status(&dirs, &appv3_jsplugin::plugin_files(&dirs), &providers, &hooks, &appv3_jsplugin::problems())
    })
    .await;
    body["bundles"] = Value::Array(crate::plugins::bundles_json());
    body
}

/// v2 `*.py` plugin files across `dirs`, skipping `_*`, deduplicated.
fn v2_plugin_files(dirs: &[PathBuf]) -> Vec<PathBuf> {
    let mut seen = HashSet::new();
    let mut out = vec![];
    for d in dirs {
        let Ok(rd) = std::fs::read_dir(d) else { continue };
        let mut files: Vec<PathBuf> = rd
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_file() && p.extension().is_some_and(|e| e == "py") && !p.file_name().and_then(|n| n.to_str()).unwrap_or("_").starts_with('_'))
            .collect();
        files.sort();
        for f in files {
            if seen.insert(dunce::canonicalize(&f).unwrap_or_else(|_| f.clone())) {
                out.push(f);
            }
        }
    }
    out
}

fn stem(p: &Path) -> String {
    p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default()
}

pub fn status(dirs: &[PathBuf], files: &[PathBuf], providers: &[(PathBuf, String)], hooks: &[(PathBuf, Vec<&str>)], problems: &[(PathBuf, String)]) -> Value {
    let plugins: Vec<Value> = files
        .iter()
        .map(|f| {
            let errors: Vec<&str> = problems.iter().filter(|(p, _)| p == f).map(|(_, m)| m.as_str()).collect();
            let provider = providers.iter().find(|(p, _)| p == f).map(|(_, id)| id.clone());
            let hook_names: Vec<&str> = hooks.iter().filter(|(p, _)| p == f).flat_map(|(_, h)| h.iter().copied()).collect();
            j!({
                "name": stem(f),
                "file": file_name(f),
                "path": f.to_string_lossy(),
                "status": if errors.is_empty() { "loaded" } else { "error" },
                "provider": provider,
                "hooks": hook_names,
                "errors": errors,
            })
        })
        .collect();
    let ported: HashSet<String> = files.iter().map(|f| stem(f)).collect();
    let unported: Vec<Value> =
        v2_plugin_files(dirs).iter().filter(|p| !ported.contains(&stem(p))).map(|p| j!({"name": stem(p), "file": file_name(p), "path": p.to_string_lossy()})).collect();
    j!({
        "dirs": dirs.iter().map(|d| d.to_string_lossy()).collect::<Vec<_>>(),
        "plugins": plugins,
        "unported": unported,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_reports_loaded_errors_and_unported() {
        let d = tempfile::tempdir().unwrap();
        let p = |n: &str| {
            let f = d.path().join(n);
            std::fs::write(&f, "").unwrap();
            f
        };
        let (auth_ts, scrub_ts, bad_ts) = (p("auth.ts"), p("scrub.ts"), p("bad.ts"));
        p("auth.py"); // ported
        p("legacy.py"); // not ported
        p("_helper.py"); // helper module, not a plugin (v2 rule)
        std::fs::create_dir(d.path().join("__pycache__")).unwrap();
        let dirs = vec![d.path().to_path_buf()];
        let files = appv3_jsplugin::plugin_files(&dirs);
        let v = status(&dirs, &files, &[(auth_ts.clone(), "auth".into())], &[(scrub_ts.clone(), vec!["tool.after"])], &[(bad_ts.clone(), "bad.ts:1:5: Unexpected token".into())]);
        let by_name = |n: &str| v["plugins"].as_array().unwrap().iter().find(|x| x["name"] == n).cloned().unwrap();
        assert_eq!(by_name("auth")["provider"], "auth");
        assert_eq!(by_name("auth")["status"], "loaded");
        assert_eq!(by_name("scrub")["hooks"], j!(["tool.after"]));
        assert_eq!(by_name("bad")["status"], "error");
        assert_eq!(by_name("bad")["errors"], j!(["bad.ts:1:5: Unexpected token"]));
        assert_eq!(v["unported"].as_array().unwrap().iter().map(|x| x["file"].as_str().unwrap()).collect::<Vec<_>>(), ["legacy.py"]);
    }
}
