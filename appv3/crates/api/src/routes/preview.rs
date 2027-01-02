//! `/api/preview`: start, list, and close built-in web previews,
//! and tunnel into one from another device.
//!
//! Each preview is a loopback listener owned by `appv3-preview`; these
//! routes only validate the workspace and target and shape the response.
//! `/{id}/tunnel` lets a native relay on a phone or another computer reach
//! that listener: an access key is required, and the WebSocket carries raw
//! TCP to the listener only (never to a caller-chosen address).
//! Only pages on this computer are shown: an address on another machine is
//! refused (422).

use crate::error::{ApiError, ApiResult};
use crate::middleware::{ws_reject, AuthenticatedBy};
use crate::routes::agent::helpers::validate_workspace_or_422;
use crate::util::{json, no_content, Qs};
use crate::AppState;
use appv3_preview::{agent_page, parse_url_target, resolve_workspace_file, static_backend, url_path, Audience, Backend, PreviewError, PreviewInfo};
use axum::extract::ws::rejection::WebSocketUpgradeRejection;
use axum::extract::ws::WebSocketUpgrade;
use axum::extract::Path as AxPath;
use axum::http::Extensions;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get};
use axum::Router;
use bytes::Bytes;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;

pub fn router() -> Router<AppState> {
    Router::new().route("/", get(list_previews).post(open_preview)).route("/pages", get(list_pages)).route("/{id}", delete(close_preview)).route("/{id}/tunnel", get(tunnel))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OpenRequest {
    workspace: String,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    path: Option<String>,
    #[serde(default)]
    preferred_port: Option<u16>,
}

fn preview_json(info: &PreviewInfo, path: &str) -> Value {
    let entry = appv3_preview::global().get(&info.id);
    let errors = entry.as_ref().map(|e| e.console_error_count()).unwrap_or(0);
    json!({
        "id": info.id,
        "workspace": info.workspace,
        "audience": info.audience,
        "kind": info.kind,
        "target": info.target,
        "port": info.port,
        "origin": info.origin,
        "path": path,
        "url": format!("{}{}", info.origin, path),
        "console_errors": errors,
        // What the agent opened here and still uses (`PreviewTarget`), or
        // null: the app keeps it loaded out of sight.
        "agent_page": entry.as_ref().and_then(|e| e.agent_page()),
        // Changes when that page must be loaded anew (`Entry::agent_load`).
        "agent_load": entry.as_ref().map(|e| e.agent_load()),
    })
}

fn preview_err(e: PreviewError) -> ApiError {
    match e {
        PreviewError::Invalid(m) => ApiError::unprocessable(m),
        PreviewError::Bind(m) => ApiError::internal(m),
    }
}

/// Opens the human's page. Without `?for=human` the caller is an app from
/// before the agent had pages of its own: it gets the agent's page while
/// there is one, as it expects to share it.
async fn open_preview(q: Qs, raw: Bytes) -> ApiResult<Response> {
    let req: OpenRequest = serde_json::from_slice(&raw).map_err(|e| ApiError::unprocessable(format!("Invalid preview request: {e}")))?;
    let workspace = validate_workspace_or_422(&req.workspace, true)?;
    let (backend, path) = match (req.url.as_deref().filter(|s| !s.trim().is_empty()), req.path.as_deref().filter(|s| !s.trim().is_empty())) {
        (Some(url), None) => {
            let (target, path) = parse_url_target(url).map_err(|e| ApiError::unprocessable(e.to_string()))?;
            (Backend::Upstream(target), path)
        }
        (None, Some(rel)) => {
            let rel = resolve_workspace_file(Path::new(&workspace), rel).map_err(ApiError::unprocessable)?;
            (static_backend(Path::new(&workspace)), url_path(&rel))
        }
        _ => return Err(ApiError::unprocessable("Give either url or path.")),
    };
    let shared = match q.get("for") {
        Some("human") => None,
        _ => appv3_preview::global().find(&workspace, Audience::Agent, &backend).filter(|e| e.agent_page().is_some()),
    };
    let info = match shared {
        Some(e) => e.info(),
        None => appv3_preview::global().ensure(&workspace, Audience::Human, backend, req.preferred_port).await.map_err(preview_err)?,
    };
    Ok(json(preview_json(&info, &path)))
}

/// Every preview. An agent's page comes with its full address (`url`), so an
/// app can load it out of sight without asking again.
async fn list_previews(q: Qs) -> ApiResult<Response> {
    let workspace = match q.get("workspace") {
        Some(w) => Some(validate_workspace_or_422(w, false)?),
        None => None,
    };
    let previews: Vec<Value> =
        appv3_preview::global().list(workspace.as_deref()).iter().map(|e| preview_json(&e.info(), &agent_page::served_path(&e.agent_page().unwrap_or_default()))).collect();
    Ok(json(json!({ "previews": previews })))
}

/// `GET /agent-page/{id}`: the page the desktop shell's hidden window loads,
/// framing the agent's own (`appv3_preview::agent_page::host_page`). Outside
/// `/api`, since a window cannot send the access key: it says no more than
/// the address of a local page, to whoever knows the preview's id.
pub async fn agent_host_page(AxPath(id): AxPath<String>) -> Response {
    match appv3_preview::global().get(&id).and_then(|entry| agent_page::host_page(&entry)) {
        Some(html) => axum::response::Html(html).into_response(),
        None => ApiError::not_found("The agent holds no page there.").into_response(),
    }
}

/// `GET /pages?workspace=`: the workspace's HTML pages, newest first, for the
/// address suggestions of an app from before HTML files opened as file tabs
/// (`appv3_preview::pages`).
async fn list_pages(q: Qs) -> ApiResult<Response> {
    let root = validate_workspace_or_422(&q.req("workspace")?, true)?;
    let (pages, truncated) = crate::util::blocking(move || appv3_preview::pages::workspace_pages(Path::new(&root))).await;
    Ok(json(json!({ "pages": pages, "truncated": truncated })))
}

/// `?keep_agent_page=1` (a Preview tab closing in an app from before the
/// agent had its own page): a page the agent still uses stays open, and the
/// answer says so (`{"kept": true}`).
async fn close_preview(AxPath(id): AxPath<String>, q: Qs) -> ApiResult<Response> {
    let keep = q.get("keep_agent_page").is_some_and(|v| v == "1" || v == "true");
    if keep && appv3_preview::global().get(&id).is_some_and(|e| e.agent_page().is_some()) {
        return Ok(json(json!({ "kept": true })));
    }
    if appv3_preview::global().close(&id) {
        Ok(no_content())
    } else {
        Err(ApiError::not_found("Preview not found."))
    }
}

/// `GET /{id}/tunnel?port=<relay port>`: a WebSocket of raw TCP into the
/// preview listener. Needs an access key, so a keyless server (which
/// trusts only loopback callers) never opens one. `port` is the relay's
/// loopback port on the client device; the listener accepts it as `Host`.
async fn tunnel(AxPath(id): AxPath<String>, q: Qs, ext: Extensions, ws: Result<WebSocketUpgrade, WebSocketUpgradeRejection>) -> Response {
    if ext.get::<AuthenticatedBy>().is_none() {
        tracing::warn!("preview_tunnel_unauthenticated id={}", id);
        return ws_reject();
    }
    let Some(entry) = appv3_preview::global().get(&id) else {
        return ApiError::not_found("Preview not found.").into_response();
    };
    let Ok(ws) = ws else {
        return ApiError::bad_request("A WebSocket upgrade is required.").into_response();
    };
    let port = q.get("port").and_then(|p| p.parse::<u16>().ok()).filter(|p| *p > 1024);
    let Some(port) = port else {
        return ApiError::unprocessable("port must be the relay's loopback port (above 1024).").into_response();
    };
    entry.add_alias_port(port);
    ws.max_message_size(appv3_preview::tunnel::MAX_TUNNEL_MESSAGE).on_upgrade(move |socket| appv3_preview::tunnel::pipe(entry, socket))
}
