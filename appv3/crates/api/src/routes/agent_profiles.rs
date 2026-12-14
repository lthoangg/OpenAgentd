//! `/api/agent-profiles`: list, save and delete agent profile files. The
//! `agent` crate (`appv3_agent::profiles`) reads, resolves and writes them;
//! this only checks the request and shapes the answer.

use crate::error::{ApiError, ApiResult};
use crate::routes::agent::helpers::validate_workspace_or_422;
use crate::util::*;
use crate::AppState;
use appv3_agent::profiles::{self, ProfileInput, Scope};
use axum::extract::Query;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use bytes::Bytes;
use serde::Deserialize;
use serde_json::json;
use std::collections::HashMap;

pub fn router() -> Router<AppState> {
    Router::new().route("/", get(list).put(save).delete(remove))
}

/// A workspace the request names, validated; `None` when it names none.
fn workspace_of(raw: Option<&String>) -> ApiResult<Option<String>> {
    match raw.map(|w| w.trim()).filter(|w| !w.is_empty()) {
        Some(w) => validate_workspace_or_422(w, true).map(Some),
        None => Ok(None),
    }
}

/// `GET /api/agent-profiles?workspace=`
async fn list(Query(q): Query<HashMap<String, String>>) -> ApiResult<Response> {
    let workspace = workspace_of(q.get("workspace"))?;
    let loaded = blocking(move || profiles::load_live(workspace.as_deref())).await;
    Ok(json(loaded.to_json()))
}

#[derive(Deserialize)]
struct SaveBody {
    scope: Scope,
    workspace: Option<String>,
    previous_name: Option<String>,
    #[serde(flatten)]
    input: ProfileInput,
}

/// `PUT /api/agent-profiles`: write one profile file and return it.
async fn save(raw: Bytes) -> ApiResult<Response> {
    let body: SaveBody = serde_json::from_value(body_value(&raw)?).map_err(|e| ApiError::unprocessable(e.to_string()))?;
    let workspace = workspace_of(body.workspace.as_ref())?;
    let saved = blocking(move || profiles::save(body.scope, workspace.as_deref(), body.previous_name.as_deref(), &body.input)).await.map_err(ApiError::unprocessable)?;
    Ok(json(saved.to_json()))
}

/// `DELETE /api/agent-profiles?scope=&workspace=&name=`
async fn remove(Query(q): Query<HashMap<String, String>>) -> ApiResult<Response> {
    let scope = match q.get("scope").map(String::as_str) {
        Some("global") => Scope::Global,
        Some("project") => Scope::Project,
        _ => return Err(ApiError::unprocessable("scope must be 'global' or 'project'.")),
    };
    let name = q.get("name").map(|n| n.trim().to_string()).filter(|n| !n.is_empty()).ok_or_else(|| ApiError::unprocessable("name is required."))?;
    let workspace = workspace_of(q.get("workspace"))?;
    blocking(move || profiles::delete(scope, workspace.as_deref(), &name)).await.map_err(ApiError::not_found)?;
    Ok(json(json!({"status": "deleted"})))
}
