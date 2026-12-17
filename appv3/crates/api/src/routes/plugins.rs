//! `GET /api/plugins` — what the plugin runtime loaded, and what it could not.
//!
//! `dirs` names the plugin directories; `bundles` lists the plugin folders
//! (`crate::plugins`), which reload without a restart: `POST /api/plugins/reload` rescans them, and
//! `PUT /api/plugins/bundles/{name}` turns one on or off.
//!
//! What plugin folders add to the app (`crate::plugin_ui`):
//! `GET /contributions` lists it; `GET /themes` lists the theme files (the user's
//! and plugins'); `POST /bundles/{name}/commands/{id}` runs a
//! palette command; `POST /bundles/{name}/panels/{id}/frame` gives a panel's
//! page a single-use frame address; `POST /bundles/{name}/tools/{tool}` is a
//! panel calling its own plugin's tool; `GET`/`PUT /bundles/{name}/settings`
//! read and save the settings page. A reload or a toggle publishes
//! `config_changed` with `plugins`, so every open app refetches them.
//!
//! `GET /marketplace` lists the marketplace's plugins
//! (`crate::marketplace::plugins`), each marked `installed` when a plugin
//! of that name is in a plugin folder; `?refresh=1` fetches it now.
//!
//! `GET|PUT /updates` reads the update records and turns automatic updates
//! on or off; `POST /bundles/{name}/update` installs a plugin's newest pin
//! after the user saw what it asks for (`crate::plugin_updates`).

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
        .route("/themes", get(themes))
        .route("/marketplace", get(marketplace))
        .route("/marketplace/{id}/install", post(install_marketplace_plugin))
        .route("/updates", get(updates).put(put_updates))
        .route("/bundles/{name}", put(set_bundle_enabled).delete(remove_bundle))
        .route("/bundles/{name}/update", post(update_bundle))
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

async fn themes() -> Response {
    json(blocking(crate::plugin_ui::themes_json).await)
}

async fn updates() -> Response {
    json(blocking(crate::plugin_updates::status_json).await)
}

/// `{"auto": bool}`.
async fn put_updates(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let auto = b.bool("auto", None);
    b.finish(&["auto"])?;
    blocking(move || crate::plugin_updates::set_enabled(auto)).await.map_err(ApiError::internal)?;
    Ok(json(blocking(crate::plugin_updates::status_json).await))
}

/// `{"rev"}`: the pending commit the user approved. Answers `{"ok": true}`;
/// 409 when nothing waits at that commit (the marketplace moved on), 422
/// when the update failed.
async fn update_bundle(AxPath(name): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    if !crate::marketplace::valid_id(&name) {
        return Err(ApiError::bad_request(format!("'{name}' is not a plugin name.")));
    }
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let rev = b.str_min1("rev");
    b.finish(&["rev"])?;
    check_rev(&rev)?;
    changed(crate::plugin_updates::update_now(name, rev).await)
}

fn check_rev(rev: &str) -> ApiResult<()> {
    if !matches!(rev.len(), 40 | 64) || !rev.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err(ApiError::bad_request("'rev' must be a full commit id."));
    }
    Ok(())
}

/// The answer to an update, install or removal.
fn changed(result: Result<(), crate::plugin_updates::ChangeError>) -> ApiResult<Response> {
    use crate::plugin_updates::ChangeError;
    match result {
        Ok(()) => Ok(json(j!({"ok": true}))),
        Err(ChangeError::NotFound(why)) => Err(ApiError::not_found(why)),
        Err(ChangeError::Conflict(why)) => Err(ApiError::conflict(why)),
        Err(ChangeError::Failed(why)) => Err(ApiError::new(422, why)),
    }
}

/// `{"rev"}`: the commit of marketplace entry `id` whose summary the user
/// saw. Answers `{"ok": true}`; 404 when the list has no such entry, 409
/// when it is installed or the entry has moved on, 422 when the install
/// failed.
async fn install_marketplace_plugin(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    if !crate::marketplace::valid_id(&id) {
        return Err(ApiError::bad_request(format!("'{id}' is not a plugin name.")));
    }
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let rev = b.str_min1("rev");
    b.finish(&["rev"])?;
    check_rev(&rev)?;
    changed(crate::plugin_updates::install_now(id, rev).await)
}

/// Removes installed plugin `name` (its folder, or only the link; its data
/// folder stays). 404 when no plugin of that name was found.
async fn remove_bundle(AxPath(name): AxPath<String>) -> ApiResult<Response> {
    changed(crate::plugin_updates::remove_now(name).await)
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
    let dirs: Vec<String> = appv3_core::settings().plugins_dirs.iter().map(|d| d.to_string_lossy().into_owned()).collect();
    j!({"dirs": dirs, "bundles": crate::plugins::bundles_json()})
}
