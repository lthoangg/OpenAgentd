//! `/api/auth`, `/api/diagnostics`, `/api/observability` (span analytics
//! live in `crate::observability`).

use crate::error::{ApiError, ApiResult};
use crate::schema::Body;
use crate::util::*;
use crate::AppState;
use appv3_agent::manager;
use appv3_agent::WireEvent;
use appv3_core::runtime_settings as rs;
use appv3_core::settings;
use axum::extract::{Path as AxPath, State};
use axum::response::Response;
use axum::routing::{delete, get, post};
use axum::Router;
use bytes::Bytes;
use serde_json::{json, Map, Value};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

// ── auth ────────────────────────────────────────────────────────────────────

const OAUTH_PROVIDERS: [&str; 3] = ["codex", "copilot", "grok"];

pub fn auth_router() -> Router<AppState> {
    Router::new()
        .route("/check", get(|| async { json(json!({"ok": true})) }))
        .route("/{provider_id}", delete(oauth_disconnect))
        .route("/{provider_id}/login", get(oauth_login))
        .route("/{provider_id}/callback", post(oauth_callback))
}

/// Sign out stored OAuth accounts: the one `credential_id` names (404 when
/// it is gone) or, without it, every OAuth account of the provider (pasted
/// keys stay).
async fn remove_accounts(id: &str, credential_id: Option<&str>) -> ApiResult<()> {
    let (pid, cid) = (id.to_string(), credential_id.map(String::from));
    let removed = blocking(move || {
        appv3_core::credentials::update(|f| match &cid {
            Some(c) => usize::from(f.remove(&pid, c).is_some()),
            None => f.remove_oauth_accounts(&pid),
        })
    })
    .await?;
    if let Some(c) = credential_id {
        if removed == 0 {
            return Err(ApiError::not_found(format!("Credential '{c}' not found for '{id}'.")));
        }
        appv3_core::credentials::clear_cooldown(id, c);
    }
    Ok(())
}

fn legacy_plugin_refusal(id: &str, what: &str) -> ApiError {
    ApiError::unprocessable(format!("Provider '{id}' keeps a single credential and does not support {what}."))
}

/// `DELETE /api/auth/{provider}`: sign out one account (`?credential_id=`)
/// or, without it, every OAuth account of the provider (pasted tokens stay).
/// A plugin that has not opted in to multiple credentials has one account:
/// naming one is refused, and signing out clears its token directory.
async fn oauth_disconnect(AxPath(id): AxPath<String>, axum::extract::RawQuery(q): axum::extract::RawQuery) -> ApiResult<Response> {
    let plugin = appv3_providers::plugin::find_provider_plugin(&id);
    if crate::providers::find(&id).is_none() && plugin.is_none() {
        return Err(ApiError::not_found(format!("Unknown OAuth provider '{id}'.")));
    }
    let credential_id = q.as_deref().map(|q| appv3_providers::plugin::qs_first(&appv3_providers::plugin::parse_qs(q), "credential_id")).filter(|c| !c.is_empty());
    let builtin = appv3_providers::oauth::is_builtin(&id);
    if builtin {
        remove_accounts(&id, credential_id.as_deref()).await?;
    } else if let Some(p) = &plugin {
        if p.info().supports_multiple_credentials {
            // Only stored accounts go; token files of a shared legacy
            // directory are not this plugin's accounts to remove.
            remove_accounts(&id, credential_id.as_deref()).await?;
        } else if credential_id.is_some() {
            return Err(legacy_plugin_refusal(&id, "signing out one credential"));
        } else {
            remove_plugin_tokens(&id);
        }
    }
    // A plugin judges for itself whether it is still connected.
    let still_connected = match (&plugin, builtin, crate::providers::find(&id)) {
        (Some(_), false, Some(entry)) => crate::providers::provider_is_configured(&entry),
        _ => appv3_core::credentials::snapshot().enabled(&id).iter().any(|c| c.has_secret()),
    };
    if !still_connected {
        let _ = rs::forget_provider_models(&id);
    }
    crate::usage::invalidate_usage(&id, credential_id.as_deref());
    Ok(json(json!({"ok": true, "provider": id, "credential_id": credential_id})))
}

/// Remove a provider plugin's token directory.
///
/// v2 computes `Path(store.token_path("")).parent`, which is the shared
/// `provider-plugins/` root, and so wipes every plugin's tokens when one is
/// disconnected. v3 removes only this plugin's own directory.
fn remove_plugin_tokens(id: &str) {
    let dir = appv3_providers::creds::CredentialStore::for_provider(id, Default::default()).token_dir();
    if dir.is_dir() {
        let _ = std::fs::remove_dir_all(&dir);
    }
}

async fn oauth_login(AxPath(id): AxPath<String>, axum::extract::RawQuery(q): axum::extract::RawQuery) -> ApiResult<Response> {
    let builtin = OAUTH_PROVIDERS.contains(&id.as_str());
    let plugin = if builtin { None } else { appv3_providers::plugin::find_provider_plugin(&id).filter(|p| p.info().kind == "oauth" && p.has_login()) };
    if !builtin && plugin.is_none() {
        return Err(ApiError::not_found(format!("Unknown OAuth provider '{id}'. Known: ['codex', 'copilot', 'grok'].")));
    }
    let qs = q.as_deref().map(appv3_providers::plugin::parse_qs).unwrap_or_default();
    let browser = id == "codex" && appv3_providers::plugin::qs_first(&qs, "mode") == "browser";
    let multi = plugin.as_ref().is_some_and(|p| p.info().supports_multiple_credentials);
    if plugin.is_some() && !multi && !appv3_providers::plugin::qs_first(&qs, "credential_id").is_empty() {
        return Err(legacy_plugin_refusal(&id, "signing in to one credential"));
    }
    // A plugin that opted in signs in to a stored row: the one named, or a
    // new empty one reserved now, so every token write can require that the
    // row still exists (a removed account is never recreated).
    let account: Option<(String, bool)> = if multi { Some(reserve_account(&id, &appv3_providers::plugin::qs_first(&qs, "credential_id")).await?) } else { None };
    let credential_id = account.as_ref().map(|(c, _)| c.clone());
    // `?credential_id=` reconnects that account; otherwise a new one is added.
    let slot = match appv3_providers::plugin::qs_first(&qs, "credential_id") {
        c if c.is_empty() => appv3_providers::oauth::TokenSlot::new_account(&id),
        c => {
            let s = appv3_providers::oauth::TokenSlot::new(&id, &c);
            if builtin && !s.exists() {
                return Err(ApiError::not_found(format!("Credential '{c}' not found for '{id}'.")));
            }
            s
        }
    };
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel::<Arc<WireEvent>>();
    let outcome = Arc::new(std::sync::Mutex::new(LoginOutcome::Pending));
    let sink: appv3_providers::plugin::OAuthSink = {
        let tx = tx.clone();
        let outcome = outcome.clone();
        let credential_id = credential_id.clone();
        let provider_id = id.clone();
        let usage_account = credential_id.clone().or_else(|| builtin.then(|| slot.credential_id.clone()));
        Arc::new(move |event: &str, mut data: Value| {
            if event == "success" {
                crate::usage::invalidate_usage(&provider_id, usage_account.as_deref());
            }
            outcome.lock().unwrap().observe(event);
            if let Some(c) = &credential_id {
                tag_credential(&mut data, c);
            }
            let _ = tx.send(Arc::new(WireEvent::new(event.to_string(), appv3_core::pyjson::dumps(&data))));
        })
    };
    if credential_id.is_some() {
        // First event: the client learns which account this sign-in binds
        // to, so a pasted code can be sent back for it.
        sink("started", json!({"provider": id}));
    }
    // v2 runs login() in a worker thread that keeps going if the client
    // disconnects; the spawned task mirrors that.
    tokio::spawn(async move {
        let res = match (plugin, &account) {
            (Some(p), Some((cid, _))) => p.login_for(sink, appv3_providers::creds::CredentialStore::for_account(&id, cid)).await,
            (Some(p), None) => p.login(sink).await,
            (None, _) => appv3_providers::oauth::builtin_login(&id, browser, sink, slot).await,
        };
        if let Err(e) = &res {
            tracing::warn!("oauth_login_failed provider={} error={}", id, e);
            let mut o = outcome.lock().unwrap();
            if *o != LoginOutcome::Failed {
                *o = LoginOutcome::Failed;
                let mut data = json!({"message": e, "reason": "exception"});
                if let Some(c) = &credential_id {
                    tag_credential(&mut data, c);
                }
                let _ = tx.send(Arc::new(WireEvent::new("failed", appv3_core::pyjson::dumps(&data))));
            }
        }
        if let Some((cid, true)) = account {
            let o = *outcome.lock().unwrap();
            settle_reserved_row(&id, &cid, o, CODE_WAIT).await;
        }
    });
    Ok(crate::sse::sse_response(tokio_stream::wrappers::UnboundedReceiverStream::new(rx)))
}

/// How long a new account reserved by a sign-in that ended still waiting
/// (for a pasted code, or a plugin that never said how it went) is kept
/// for its callback before it is removed if still empty.
const CODE_WAIT: Duration = Duration::from_secs(15 * 60);

/// What a sign-in has said so far: the first `success` or `failed` event
/// settles it; an error from `login()` counts as failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LoginOutcome {
    Pending,
    Succeeded,
    Failed,
}

impl LoginOutcome {
    fn observe(&mut self, event: &str) {
        if *self == LoginOutcome::Pending {
            match event {
                "success" => *self = LoginOutcome::Succeeded,
                "failed" => *self = LoginOutcome::Failed,
                _ => {}
            }
        }
    }
}

/// A new account's row once its sign-in's `login()` returned: kept after a
/// success; removed now after a failure; still waiting (a pasted-code flow,
/// or a plugin that said nothing), kept for `wait` and then removed if no
/// code filled it, so an abandoned sign-in leaves no empty "Account N".
async fn settle_reserved_row(id: &str, credential_id: &str, outcome: LoginOutcome, wait: Duration) {
    match outcome {
        LoginOutcome::Succeeded => {}
        LoginOutcome::Failed => drop_if_empty(id, credential_id).await,
        LoginOutcome::Pending => {
            tokio::time::sleep(wait).await;
            drop_if_empty(id, credential_id).await;
        }
    }
}

/// Resolve or reserve the account a plugin sign-in binds to: `requested`
/// when it names an existing row (404 otherwise), else a new empty row.
/// The flag is whether the row is new.
async fn reserve_account(id: &str, requested: &str) -> ApiResult<(String, bool)> {
    let (pid, req) = (id.to_string(), requested.to_string());
    let reserved = blocking(move || {
        appv3_core::credentials::update(|f| {
            if !req.is_empty() {
                return f.find(&pid, &req).map(|c| (c.id.clone(), false));
            }
            let c = appv3_core::credentials::Credential::new(format!("Account {}", f.provider(&pid).len() + 1));
            let cid = c.id.clone();
            f.provider_mut(&pid).push(c);
            Some((cid, true))
        })
    })
    .await?;
    reserved.ok_or_else(|| ApiError::not_found(format!("Credential '{requested}' not found for '{id}'.")))
}

/// Remove a reserved row that never received anything.
async fn drop_if_empty(id: &str, credential_id: &str) {
    let (pid, cid) = (id.to_string(), credential_id.to_string());
    let _ = blocking(move || {
        appv3_core::credentials::update(|f| {
            if f.find(&pid, &cid).is_some_and(|c| !c.has_secret()) {
                f.remove(&pid, &cid);
            }
        })
    })
    .await;
}

/// Name the account on an OAuth progress event.
fn tag_credential(data: &mut Value, credential_id: &str) {
    match data {
        Value::Object(o) => {
            o.insert("credential_id".into(), json!(credential_id));
        }
        Value::Null => *data = json!({"credential_id": credential_id}),
        other => *other = json!({"data": other.clone(), "credential_id": credential_id}),
    }
}

async fn oauth_callback(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let code = b.str("code", None);
    let credential_id = b.opt_str("credential_id").filter(|c| !c.is_empty());
    let mut errs = b.into_errs(&["code", "credential_id"]);
    if errs.is_empty() {
        let stripped = crate::routes::library::py_strip(&code);
        let n = stripped.chars().count();
        if n < 1 {
            errs.push(crate::error::verr_ctx(
                "string_too_short",
                &[json!("body"), json!("code")],
                "String should have at least 1 character",
                json!(code),
                json!({"min_length": 1}),
            ));
        } else if n > 8192 {
            errs.push(crate::error::verr_ctx(
                "string_too_long",
                &[json!("body"), json!("code")],
                "String should have at most 8192 characters",
                json!(code),
                json!({"max_length": 8192}),
            ));
        }
    }
    if !errs.is_empty() {
        return Err(ApiError::validation(errs));
    }
    let code = crate::routes::library::py_strip(&code);
    let events: Arc<std::sync::Mutex<Vec<(String, Value)>>> = Default::default();
    let sink: appv3_providers::plugin::OAuthSink = {
        let events = events.clone();
        Arc::new(move |e: &str, d: Value| events.lock().unwrap().push((e.to_string(), d)))
    };
    // A pasted code binds to the account the sign-in started for; there is
    // no server-wide "pending account". A plugin that has not opted in has
    // one account and takes no credential id.
    let mut bound: Option<String> = None;
    let res = match appv3_providers::plugin::find_provider_plugin(&id).filter(|p| p.has_oauth_callback()) {
        Some(p) if p.info().supports_multiple_credentials => {
            let Some(cid) = credential_id else {
                return Err(ApiError::unprocessable(format!("credential_id is required: provider '{id}' keeps several credentials.")));
            };
            if appv3_core::credentials::snapshot().find(&id, &cid).is_none() {
                return Err(ApiError::not_found(format!("Credential '{cid}' not found for '{id}'.")));
            }
            bound = Some(cid.clone());
            p.oauth_callback_for(&code, sink, appv3_providers::creds::CredentialStore::for_account(&id, &cid)).await
        }
        Some(p) => {
            if credential_id.is_some() {
                return Err(legacy_plugin_refusal(&id, "a credential-specific OAuth callback"));
            }
            p.oauth_callback(&code, sink).await
        }
        None => match appv3_providers::oauth::builtin_callback(&id, &code, sink).await {
            Some(r) => r,
            None => return Err(ApiError::not_found(format!("OAuth callback unsupported for '{id}'"))),
        },
    };
    if let Err(e) = res {
        tracing::warn!("oauth_callback_failed provider={} error={}", id, e);
        return Err(ApiError::new(400, e));
    }
    let evs = events.lock().unwrap().clone();
    if let Some((_, d)) = evs.iter().find(|(e, _)| e == "failed") {
        let msg = d.get("message").map(|m| m.as_str().map(String::from).unwrap_or_else(|| appv3_agent::pystr::py_str(m))).unwrap_or_else(|| "OAuth callback failed".into());
        return Err(ApiError::new(400, msg));
    }
    if evs.iter().any(|(event, _)| event == "success") {
        crate::usage::invalidate_usage(&id, bound.as_deref());
    }
    let mut body = Map::new();
    body.insert("ok".into(), json!(true));
    if let Some((_, Value::Object(s))) = evs.iter().find(|(e, _)| e == "success") {
        for (k, v) in s {
            body.insert(k.clone(), v.clone());
        }
    }
    if let Some(cid) = bound {
        // The account may have been removed while the plugin worked; it is
        // never recreated, so say so rather than report a sign-in.
        if appv3_core::credentials::snapshot().find(&id, &cid).is_none() {
            return Err(ApiError::conflict(format!("Credential '{cid}' was removed during sign-in.")));
        }
        body.insert("credential_id".into(), json!(cid));
    }
    Ok(json(Value::Object(body)))
}

// ── diagnostics ─────────────────────────────────────────────────────────────

const SECRET_FIELDS: [&str; 17] = [
    "ZAI_API_KEY",
    "GOOGLE_API_KEY",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "OPENCODE_ZEN_API_KEY",
    "OPENCODE_GO_API_KEY",
    "OPENROUTER_API_KEY",
    "NVIDIA_API_KEY",
    "XAI_API_KEY",
    "DEEPSEEK_API_KEY",
    "AWS_BEARER_TOKEN_BEDROCK",
    "ROUTER9_API_KEY",
    "CLIPROXY_API_KEY",
    "LOCALAI_API_KEY",
    "VERTEXAI_API_KEY",
    "CLOUDFLARE_API_TOKEN",
    "DATABASE_URL",
];
const MAX_DIR_ENTRIES: usize = 1000;

pub fn diagnostics_router() -> Router<AppState> {
    Router::new().route("/", get(diagnostics))
}

fn dir_info(p: &Path) -> Value {
    let mut m = Map::new();
    m.insert("path".into(), json!(pstr(p)));
    m.insert("exists".into(), json!(p.exists()));
    let mut entries = Value::Null;
    let mut truncated = Value::Null;
    if p.is_dir() {
        if let Ok(rd) = std::fs::read_dir(p) {
            let mut n = 0usize;
            for _ in rd {
                n += 1;
                if n >= MAX_DIR_ENTRIES {
                    truncated = json!(true);
                    break;
                }
            }
            entries = json!(n);
        }
    }
    m.insert("entries".into(), entries);
    m.insert("entries_truncated".into(), truncated);
    Value::Object(m)
}

fn tail(path: &Path, n: usize) -> Vec<String> {
    if n == 0 || !path.is_file() {
        return vec![];
    }
    let Ok(mut f) = std::fs::File::open(path) else { return vec![] };
    let size = f.metadata().map(|m| m.len()).unwrap_or(0);
    let chunk = size.min((n as u64 * 200).max(8192));
    if f.seek(SeekFrom::Start(size - chunk)).is_err() {
        return vec![];
    }
    let mut data = vec![];
    if f.read_to_end(&mut data).is_err() {
        return vec![];
    }
    let text = String::from_utf8_lossy(&data).to_string();
    let lines: Vec<String> = text.lines().map(String::from).collect();
    lines[lines.len().saturating_sub(n)..].to_vec()
}

fn secret_present(name: &str) -> bool {
    if name == "DATABASE_URL" {
        return true; // v2 defaults it to the SQLite path under DATA_DIR.
    }
    std::env::var(name).map(|v| !v.trim().is_empty()).unwrap_or(false)
}

fn safe_env() -> Map<String, Value> {
    let mut out = Map::new();
    for (k, v) in std::env::vars() {
        if !["OPENAGENTD_", "APP_", "PYTHON"].iter().any(|p| k.starts_with(p)) {
            continue;
        }
        let up = k.to_uppercase();
        if ["KEY", "TOKEN", "SECRET", "PASSWORD"].iter().any(|s| up.contains(s)) {
            out.insert(k, json!(if v.trim().is_empty() { "<empty>" } else { "<set>" }));
        } else {
            out.insert(k, json!(v));
        }
    }
    out
}

fn machine() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("macos", "aarch64") => "arm64",
        (_, a) => a,
    }
}

async fn diagnostics(q: Qs) -> ApiResult<Response> {
    let n = q.int("tail", 200, None, None)?.clamp(0, 2000) as usize;
    let s = settings();
    let logs = s.state_dir.join("logs").join("app");
    let (log_path, err_path) = (logs.join("app.log"), logs.join("app-error.log"));
    let body = blocking(move || {
        let s = settings();
        let providers: Map<String, Value> = SECRET_FIELDS.iter().map(|k| (k.to_string(), json!(secret_present(k)))).collect();
        let loadable = std::panic::catch_unwind(manager::agent_model_configured).map(|b| json!(b)).unwrap_or(Value::Null);
        let exe = std::env::current_exe().map(|p| pstr(&p)).unwrap_or_default();
        let dirs = |p: &PathBuf| dir_info(p);
        json!({
            "version": appv3_core::VERSION,
            "app_env": s.app_env,
            "runtime": {
                "python": "n/a",
                "implementation": "Rust",
                "os": format!("{}-{}", std::env::consts::OS, machine()),
                "machine": machine(),
                "executable": exe,
                "desktop_session": appv3_core::auth::is_desktop_session(),
                "sidecar_version": appv3_core::VERSION,
            },
            "dirs": {
                "data": dirs(&s.data_dir), "config": dirs(&s.config_dir), "state": dirs(&s.state_dir), "cache": dirs(&s.cache_dir),
                "workspace": dirs(&s.workspace_dir), "skills": dirs(&s.skills_dir),
            },
            "providers": providers,
            "env": safe_env(),
            "agent": {"loaded": manager::current_agent_session().is_some(), "loadable": loadable},
            "mcp": {"servers": appv3_mcp::mcp_manager().server_names().len()},
            "log_tail": tail(&log_path, n),
            "log_path": pstr(&log_path),
            "error_log_path": pstr(&err_path),
        })
    })
    .await;
    Ok(json(body))
}

// ── observability ───────────────────────────────────────────────────────────

pub fn observability_router() -> Router<AppState> {
    Router::new().route("/summary", get(obs_summary)).route("/traces", get(obs_traces)).route("/traces/{trace_id}", get(obs_trace))
}

async fn obs_summary(State(st): State<AppState>, q: Qs) -> ApiResult<Response> {
    let days = q.int("days", 7, Some(1), Some(90))?;
    let mut filters = obs_filters(&q);
    with_subagent_sessions(&st.pool, &mut filters).await;
    with_checkouts(&st.pool, &mut filters).await;
    let known = known_workspaces(&st.pool).await;
    let leads = session_leads(&st.pool, filters.sessions.as_ref()).await;
    let mut v = tokio::task::spawn_blocking(move || crate::observability::summarize(days, &filters, &known, &leads)).await.map_err(|e| ApiError::internal(e.to_string()))?;
    label_sessions(&st.pool, &mut v).await;
    label_workspaces(&st.pool, &mut v).await;
    Ok(json(v))
}

/// Who started each agent session, so `by_session` can fold agents under
/// their lead. Under a session filter only pairs with both ends inside it
/// count, so an agent picked on its own heads its rows instead of folding
/// under a lead row the filter left with no numbers. A failed lookup lists
/// every session on its own.
async fn session_leads(pool: &appv3_db::DbPool, sessions: Option<&std::collections::BTreeSet<String>>) -> crate::observability::SessionLeads {
    match appv3_db::session_parents(pool).await {
        Ok(mut rows) => {
            if let Some(sessions) = sessions {
                let inside: std::collections::HashSet<String> = sessions.iter().map(|id| appv3_db::codec::db_id(id)).collect();
                rows.retain(|(id, parent)| inside.contains(&appv3_db::codec::db_id(id)) && inside.contains(&appv3_db::codec::db_id(parent)));
            }
            crate::observability::session_leads(rows)
        }
        Err(e) => {
            tracing::warn!("observability_session_parents_failed error={}", e);
            Default::default()
        }
    }
}

/// Add `repository` (the repository a worktree or subfolder is filed
/// under, else null) and `removed` to each `by_workspace` row, and
/// `facets.repositories` (checkout path → repository) for the filter menu,
/// so the page can fold checkouts under their repository. Removed
/// checkouts keep their filing. A failed lookup leaves rows unfiled.
async fn label_workspaces(pool: &appv3_db::DbPool, summary: &mut Value) {
    let Ok(rows) = appv3_db::checkout_repositories(pool).await else { return };
    let filed: std::collections::HashMap<String, (String, bool)> = rows.into_iter().map(|(path, source, removed)| (path, (source, removed))).collect();
    if let Some(rows) = summary.get_mut("by_workspace").and_then(Value::as_array_mut) {
        for row in rows.iter_mut() {
            let entry = row["workspace"].as_str().and_then(|ws| filed.get(ws));
            row["repository"] = json!(entry.map(|(source, _)| source));
            row["removed"] = json!(entry.is_some_and(|(_, removed)| *removed));
        }
    }
    if let Some(facets) = summary.get_mut("facets").filter(|f| f.is_object()) {
        let repositories: serde_json::Map<String, Value> = facets["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|ws| ws.as_str())
            .filter_map(|ws| filed.get(ws).map(|(source, _)| (ws.to_string(), json!(source))))
            .collect();
        facets["repositories"] = Value::Object(repositories);
    }
}

/// Every session's workspace, for spans that name a session but not its
/// workspace. A failed lookup leaves those spans unattributed rather than
/// failing the page.
async fn known_workspaces(pool: &appv3_db::DbPool) -> crate::observability::KnownWorkspaces {
    match appv3_db::session_workspaces(pool).await {
        Ok(rows) => rows.into_iter().map(|(id, ws)| (appv3_db::codec::db_id(&id), ws)).collect(),
        Err(e) => {
            tracing::warn!("observability_session_workspaces_failed error={}", e);
            Default::default()
        }
    }
}

/// Add `title` and `deleted` to each `by_session` row. Spans only carry the
/// id; the title lives in the database and can change after the turn, so it
/// is looked up per request rather than cached with the span aggregates.
/// A failed lookup leaves the rows unlabeled rather than failing the page.
async fn label_sessions(pool: &appv3_db::DbPool, summary: &mut Value) {
    let Some(rows) = summary.get_mut("by_session").and_then(Value::as_array_mut) else { return };
    let ids: Vec<String> = rows.iter().filter_map(|r| r["session_id"].as_str().map(str::to_string)).collect();
    let Ok(found) = appv3_db::get_sessions_by_ids(pool, &ids).await else { return };
    let by_id: std::collections::HashMap<String, appv3_db::ChatSession> = found.into_iter().map(|s| (appv3_db::codec::db_id(&s.id), s)).collect();
    for row in rows.iter_mut() {
        let session = row["session_id"].as_str().and_then(|id| by_id.get(&appv3_db::codec::db_id(id)));
        row["title"] = json!(session.and_then(|s| s.title.clone()));
        row["parent_session_id"] = json!(session.and_then(|s| s.parent_session_id.as_deref().map(appv3_db::codec::api_uuid)));
        row["deleted"] = json!(session.is_none());
    }
}

/// `workspace` / `model` / `session` query filters; blank values mean "all".
fn obs_filters(q: &Qs) -> crate::observability::Filters {
    let non_blank = |k: &str| q.opt(k).filter(|v| !v.trim().is_empty());
    crate::observability::Filters { workspaces: non_blank("workspace").map(|ws| [ws].into()), model: non_blank("model"), sessions: non_blank("session").map(|id| [id].into()) }
}

/// Widen a workspace filter on a repository to the worktrees and
/// subfolders filed under it, removed ones included, as the sidebar groups
/// them. A failed lookup keeps the filter to the selected path.
async fn with_checkouts(pool: &appv3_db::DbPool, filters: &mut crate::observability::Filters) {
    let Some(workspaces) = filters.workspaces.as_mut() else { return };
    let selected: Vec<String> = workspaces.iter().cloned().collect();
    for path in selected {
        let Ok(rows) = appv3_db::list_coding_workspaces_under(pool, &path).await else { continue };
        workspaces.extend(rows.into_iter().map(|row| row.path));
    }
}

/// Widen a session filter to the session's sub-agent sessions, recursively,
/// so a lead session's numbers include the work it delegated. Spans record
/// the id as the runner held it, so both the stored (hex) and the API
/// (hyphenated) form go in the set. A failed lookup, or a session the
/// database no longer has, keeps the filter to the selected id.
async fn with_subagent_sessions(pool: &appv3_db::DbPool, filters: &mut crate::observability::Filters) {
    let Some(sessions) = filters.sessions.as_mut() else { return };
    let selected: Vec<String> = sessions.iter().cloned().collect();
    for id in selected {
        let Ok(tree) = appv3_db::session_descendants(pool, &id).await else { continue };
        for (sid, _) in tree {
            sessions.insert(appv3_db::codec::api_uuid(&sid));
            sessions.insert(sid);
        }
    }
}

async fn obs_traces(State(st): State<AppState>, q: Qs) -> ApiResult<Response> {
    let days = q.int("days", 7, Some(1), Some(90))?;
    let limit = q.int("limit", 50, Some(1), Some(200))?;
    let offset = q.int("offset", 0, Some(0), None)?;
    let errors_only = match q.opt("status").as_deref() {
        None | Some("") => false,
        Some("error") => true,
        Some(_) => return Err(ApiError::unprocessable("Invalid status: expected 'error'.")),
    };
    let mut filters = obs_filters(&q);
    with_subagent_sessions(&st.pool, &mut filters).await;
    with_checkouts(&st.pool, &mut filters).await;
    let known = known_workspaces(&st.pool).await;
    let (items, total) = tokio::task::spawn_blocking(move || crate::observability::traces::list_traces_with_count(days, limit, offset, &filters, errors_only, &known))
        .await
        .map_err(|e| ApiError::internal(e.to_string()))?;
    Ok(json(json!({"traces": items, "limit": limit, "offset": offset, "total": total, "has_next": offset + limit < total})))
}

async fn obs_trace(AxPath(trace_id): AxPath<String>, q: Qs) -> ApiResult<Response> {
    let days = q.int("days", 30, Some(1), Some(90))?;
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"^(0x)?[0-9a-fA-F]{1,64}$").unwrap());
    if !RE.is_match(trace_id.strip_suffix('\n').unwrap_or(&trace_id)) {
        return Err(ApiError::unprocessable("Invalid trace_id: expected a hex string."));
    }
    let tid = trace_id.clone();
    match tokio::task::spawn_blocking(move || crate::observability::traces::get_trace(&tid, days)).await.map_err(|e| ApiError::internal(e.to_string()))? {
        Some(v) => Ok(json(v)),
        None => Err(ApiError::with_detail(404, json!({"reason": "trace_not_found", "trace_id": trace_id}))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_db::codec::api_uuid;
    use appv3_db::queries::{create_session, NewSession};

    #[tokio::test]
    async fn session_rows_get_titles_and_deleted_flags() {
        let dir = tempfile::tempdir().unwrap();
        let pool = appv3_db::create_pool(dir.path().join("oad.db")).await.unwrap();
        let lead = create_session(&pool, NewSession { workspace: "/w".into(), title: Some("Fix login".into()), ..Default::default() }).await.unwrap();
        let child = create_session(&pool, NewSession { workspace: "/w".into(), parent_session_id: Some(lead.id.clone()), ..Default::default() }).await.unwrap();
        let gone = "0190a1b2-0000-7000-8000-000000000000";
        let mut summary = json!({"by_session": [
            {"session_id": api_uuid(&lead.id)},
            {"session_id": api_uuid(&child.id)},
            {"session_id": gone},
        ]});

        label_sessions(&pool, &mut summary).await;

        let rows = summary["by_session"].as_array().unwrap();
        assert_eq!(rows[0]["title"], "Fix login");
        assert_eq!(rows[0]["deleted"], false);
        assert_eq!(rows[1]["title"], Value::Null);
        assert_eq!(rows[1]["parent_session_id"], api_uuid(&lead.id));
        assert_eq!(rows[2]["deleted"], true);
    }

    #[tokio::test]
    async fn known_workspaces_key_sessions_by_their_stored_id() {
        let dir = tempfile::tempdir().unwrap();
        let pool = appv3_db::create_pool(dir.path().join("oad.db")).await.unwrap();
        let s = create_session(&pool, NewSession { workspace: "/w/app".into(), ..Default::default() }).await.unwrap();
        let known = known_workspaces(&pool).await;
        assert_eq!(known.get(&appv3_db::codec::db_id(&api_uuid(&s.id))).map(String::as_str), Some("/w/app"));
    }

    #[tokio::test]
    async fn session_filter_widens_to_sub_agent_sessions_in_both_id_forms() {
        let dir = tempfile::tempdir().unwrap();
        let pool = appv3_db::create_pool(dir.path().join("oad.db")).await.unwrap();
        let lead = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let child = create_session(&pool, NewSession { workspace: "/w".into(), parent_session_id: Some(lead.id.clone()), ..Default::default() }).await.unwrap();
        let grandchild = create_session(&pool, NewSession { workspace: "/w".into(), parent_session_id: Some(child.id.clone()), ..Default::default() }).await.unwrap();
        let other = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();

        let mut filters = crate::observability::Filters { sessions: Some([api_uuid(&lead.id)].into()), ..Default::default() };
        with_subagent_sessions(&pool, &mut filters).await;
        let sessions = filters.sessions.unwrap();
        for s in [&lead, &child, &grandchild] {
            assert!(sessions.contains(&s.id), "hex form of {}", s.id);
            assert!(sessions.contains(&api_uuid(&s.id)), "hyphenated form of {}", s.id);
        }
        assert!(!sessions.contains(&other.id));

        // A session the database no longer has keeps the filter to itself.
        let gone = "0190a1b2-0000-7000-8000-000000000000".to_string();
        let mut filters = crate::observability::Filters { sessions: Some([gone.clone()].into()), ..Default::default() };
        with_subagent_sessions(&pool, &mut filters).await;
        assert_eq!(filters.sessions.unwrap(), [gone].into());
    }

    #[tokio::test]
    async fn agent_sessions_lead_to_the_top_of_their_chain() {
        let dir = tempfile::tempdir().unwrap();
        let pool = appv3_db::create_pool(dir.path().join("oad.db")).await.unwrap();
        let lead = create_session(&pool, NewSession { workspace: "/w".into(), ..Default::default() }).await.unwrap();
        let child = create_session(&pool, NewSession { workspace: "/w".into(), parent_session_id: Some(lead.id.clone()), ..Default::default() }).await.unwrap();
        let grandchild = create_session(&pool, NewSession { workspace: "/w".into(), parent_session_id: Some(child.id.clone()), ..Default::default() }).await.unwrap();
        let leads = session_leads(&pool, None).await;
        assert_eq!(leads.len(), 2);
        assert_eq!(leads.get(&grandchild.id), Some(&lead.id));
        assert_eq!(leads.get(&child.id), Some(&lead.id));

        // Filtered to the agent, it heads its own chain: no lead outside
        // the filter gets a row.
        let mut filters = crate::observability::Filters { sessions: Some([api_uuid(&child.id)].into()), ..Default::default() };
        with_subagent_sessions(&pool, &mut filters).await;
        let leads = session_leads(&pool, filters.sessions.as_ref()).await;
        assert_eq!(leads.len(), 1);
        assert_eq!(leads.get(&grandchild.id), Some(&child.id));
    }

    /// Worktrees, removed ones too, file under their repository: rows and
    /// facets name it, and a filter on the repository widens to them.
    #[tokio::test]
    async fn checkouts_are_filed_under_their_repository() {
        let dir = tempfile::tempdir().unwrap();
        let pool = appv3_db::create_pool(dir.path().join("oad.db")).await.unwrap();
        let root = dir.path().join("code");
        let (repo, wt, gone) = (root.join("app"), root.join("wt-a"), root.join("wt-b"));
        for p in [&repo, &wt, &gone] {
            std::fs::create_dir_all(p).unwrap();
        }
        let resolved = |p: &std::path::Path| appv3_db::resolve_path(&p.display().to_string());
        let (repo, wt, gone) = (resolved(&repo), resolved(&wt), resolved(&gone));
        appv3_db::upsert_coding_workspace(&pool, &repo, "repo", None, None, false, false).await.unwrap();
        appv3_db::upsert_coding_workspace(&pool, &wt, "worktree", Some(&repo), None, true, false).await.unwrap();
        appv3_db::upsert_coding_workspace(&pool, &gone, "worktree", Some(&repo), None, true, false).await.unwrap();
        appv3_db::mark_coding_workspace_deleted(&pool, &gone).await.unwrap();

        let mut summary = json!({
            "by_workspace": [{"workspace": repo}, {"workspace": wt}, {"workspace": gone}, {"workspace": null}],
            "facets": {"workspaces": [repo, wt]},
        });
        label_workspaces(&pool, &mut summary).await;
        let rows = summary["by_workspace"].as_array().unwrap();
        assert!(rows[0]["repository"].is_null());
        assert_eq!(rows[1]["repository"], repo);
        assert_eq!(rows[1]["removed"], false);
        assert_eq!(rows[2]["repository"], repo);
        assert_eq!(rows[2]["removed"], true);
        assert!(rows[3]["repository"].is_null());
        assert_eq!(summary["facets"]["repositories"], json!({ wt.clone(): repo }));

        let mut filters = crate::observability::Filters { workspaces: Some([repo.clone()].into()), ..Default::default() };
        with_checkouts(&pool, &mut filters).await;
        assert_eq!(filters.workspaces.unwrap(), [repo.clone(), wt.clone(), gone.clone()].into());
        // A worktree on its own stays itself.
        let mut filters = crate::observability::Filters { workspaces: Some([wt.clone()].into()), ..Default::default() };
        with_checkouts(&pool, &mut filters).await;
        assert_eq!(filters.workspaces.unwrap(), [wt].into());
    }

    /// A sign-in that returned still waiting (a pasted-code flow the user
    /// abandoned, or a plugin that never said how it went) must not leave
    /// its reserved "Account N" row behind for good; a code that arrives in
    /// time keeps it, and a failure removes it at once.
    #[tokio::test]
    async fn a_reserved_account_left_waiting_is_removed_once_its_code_wait_ends() {
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("OPENAGENTD_CONFIG_DIR", dir.path());
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        let rows = || appv3_core::credentials::load().unwrap().provider("p").iter().map(|c| c.id.clone()).collect::<Vec<_>>();
        let wait = Duration::from_millis(50);

        let (abandoned, _) = reserve_account("p", "").await.unwrap();
        let settle = tokio::spawn(async move { settle_reserved_row("p", &abandoned, LoginOutcome::Pending, wait).await });
        assert_eq!(rows().len(), 1, "kept while a code may still come");
        settle.await.unwrap();
        assert!(rows().is_empty(), "an abandoned sign-in left its empty row");

        let (filled, _) = reserve_account("p", "").await.unwrap();
        let cid = filled.clone();
        appv3_core::credentials::update(|f| f.provider_mut("p").iter_mut().find(|c| c.id == cid).unwrap().oauth = Some(json!({"access_token": "t"}))).unwrap();
        settle_reserved_row("p", &filled, LoginOutcome::Pending, wait).await;
        assert_eq!(rows(), std::slice::from_ref(&filled), "a code that came in time keeps the account");

        let (failed, _) = reserve_account("p", "").await.unwrap();
        settle_reserved_row("p", &failed, LoginOutcome::Failed, Duration::from_secs(3600)).await;
        assert_eq!(rows(), [filled], "a failed sign-in's row goes at once");
    }

    #[test]
    fn the_first_success_or_failure_settles_a_sign_in() {
        let mut o = LoginOutcome::Pending;
        o.observe("device_code");
        assert_eq!(o, LoginOutcome::Pending);
        o.observe("success");
        o.observe("failed");
        assert_eq!(o, LoginOutcome::Succeeded);
    }
}
