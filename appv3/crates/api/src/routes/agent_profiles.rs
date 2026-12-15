//! `/api/agent-profiles`: the agent profile files for Settings → Agents.
//! `appv3_agent::profiles` lists, reads and writes them; this checks the
//! request and shapes the answer.

use crate::error::{ApiError, ApiResult};
use crate::routes::agent::helpers::validate_workspace_or_422;
use crate::util::*;
use crate::AppState;
use appv3_agent::profiles::files::{self, FileError, FileText, Place};
use appv3_agent::profiles::{self, Profile, Skipped};
use axum::http::{HeaderMap, HeaderValue};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use bytes::Bytes;
use serde_json::{json, Value};
use std::path::Path;

pub fn router() -> Router<AppState> {
    Router::new().route("/", get(list).post(create)).route("/file", get(read).put(write).delete(remove))
}

fn file_err(e: FileError) -> ApiError {
    let status = match e {
        FileError::NotFound(_) => 404,
        FileError::Changed => 412,
        FileError::Exists(_) => 409,
        FileError::ReadOnly => 403,
        FileError::Invalid(_) => 422,
        FileError::Io(_) => 500,
    };
    ApiError::new(status, e.to_string())
}

/// `path` with the home folder as `~`, as people write it.
fn shown(path: &Path) -> String {
    match path.strip_prefix(home()) {
        Ok(rest) => format!("~/{}", rest.display()),
        Err(_) => path.display().to_string(),
    }
}

fn file_name(path: &Path) -> String {
    path.file_name().and_then(|n| n.to_str()).unwrap_or_default().to_string()
}

fn workspace(raw: Option<String>) -> ApiResult<Option<String>> {
    match raw.map(|w| w.trim().to_string()).filter(|w| !w.is_empty()) {
        Some(w) => validate_workspace_or_422(&w, true).map(Some),
        None => Ok(None),
    }
}

/// The folder a request names: `place` = global, project (with `workspace`)
/// or plugin (with `plugin`).
fn place_of(place: Option<&str>, ws: Option<String>, plugin: Option<String>) -> ApiResult<Place> {
    match place {
        Some("global") => Ok(Place::Global),
        Some("project") => workspace(ws)?.map(Place::Project).ok_or_else(|| ApiError::unprocessable("A project agent needs a workspace.")),
        Some("plugin") => plugin.filter(|p| !p.is_empty()).map(Place::Plugin).ok_or_else(|| ApiError::unprocessable("A plugin agent needs its plugin.")),
        _ => Err(ApiError::unprocessable("place must be 'global', 'project' or 'plugin'.")),
    }
}

fn place_of_query(q: &Qs) -> ApiResult<Place> {
    place_of(q.get("place"), q.opt("workspace"), q.opt("plugin"))
}

/// `in_use`: false for a profile a nearer one of the same name hides.
fn profile_json(p: &Profile, in_use: bool) -> Value {
    json!({
        "name": p.name,
        "description": p.description,
        "place": p.source.as_str(),
        "plugin": p.plugin,
        "file": file_name(&p.path),
        "path": shown(&p.path),
        "model": p.model,
        "thinking_level": p.thinking_level,
        "is_default": p.is_default,
        "user_invocable": p.user_invocable,
        "model_invocable": p.model_invocable,
        "warnings": p.warnings,
        "in_use": in_use,
    })
}

fn skipped_json(s: &Skipped) -> Value {
    json!({"place": s.source.as_str(), "plugin": s.plugin, "file": file_name(&s.path), "path": shown(&s.path), "reason": s.reason})
}

fn text_json(t: &FileText) -> Response {
    let mut r = json(json!({"file": t.file, "path": shown(&t.path), "content": t.content, "etag": t.etag, "read_only": t.read_only}));
    if let Ok(v) = HeaderValue::from_str(&t.etag) {
        r.headers_mut().insert("etag", v);
    }
    r
}

fn if_match(h: &HeaderMap) -> Option<String> {
    h.get("if-match").and_then(|v| v.to_str().ok()).map(String::from)
}

/// `GET /api/agent-profiles?workspace=`: every profile (those in use, then
/// the ones a nearer file hides), and the files that did not load.
async fn list(q: Qs) -> ApiResult<Response> {
    let ws = workspace(q.opt("workspace"))?;
    let loaded = blocking(move || profiles::load_live(ws.as_deref())).await;
    let listed = loaded.profiles.iter().map(|p| profile_json(p, true)).chain(loaded.shadowed.iter().map(|p| profile_json(p, false)));
    Ok(json(json!({
        "profiles": listed.collect::<Vec<_>>(),
        "skipped": loaded.skipped.iter().map(skipped_json).collect::<Vec<_>>(),
    })))
}

/// `POST /api/agent-profiles` `{place, workspace?, name}`: a new file from the template.
async fn create(body: Bytes) -> ApiResult<Response> {
    let b = body_value(&body)?;
    let field = |k: &str| b.get(k).and_then(Value::as_str).map(String::from);
    let place = place_of(field("place").as_deref(), field("workspace"), None)?;
    let name = field("name").map(|n| n.trim().to_string()).unwrap_or_default();
    let text = blocking(move || files::create(&place, &name)).await.map_err(file_err)?;
    Ok(text_json(&text))
}

/// `GET /api/agent-profiles/file?place=&workspace=&plugin=&file=`
async fn read(q: Qs) -> ApiResult<Response> {
    let (place, file) = (place_of_query(&q)?, q.req("file")?);
    let text = blocking(move || files::read(&place, &file)).await.map_err(file_err)?;
    Ok(text_json(&text))
}

/// `PUT /api/agent-profiles/file?…` `{content}`, with `If-Match` from the read.
async fn write(q: Qs, headers: HeaderMap, body: Bytes) -> ApiResult<Response> {
    let (place, file) = (place_of_query(&q)?, q.req("file")?);
    let b = body_value(&body)?;
    let content = b.get("content").and_then(Value::as_str).map(String::from).ok_or_else(|| ApiError::unprocessable("content must be the file's text."))?;
    let etag = if_match(&headers);
    let text = blocking(move || files::write(&place, &file, &content, etag.as_deref())).await.map_err(file_err)?;
    Ok(text_json(&text))
}

/// `DELETE /api/agent-profiles/file?…`, with `If-Match` from the read.
async fn remove(q: Qs, headers: HeaderMap) -> ApiResult<Response> {
    let (place, file) = (place_of_query(&q)?, q.req("file")?);
    let etag = if_match(&headers);
    let name = file.clone();
    blocking(move || files::delete(&place, &file, etag.as_deref())).await.map_err(file_err)?;
    Ok(json(json!({"status": "deleted", "file": name})))
}
