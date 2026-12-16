//! `GET|PUT /api/settings/keybindings`: the user's keyboard shortcuts
//! (`appv3_core::keybindings`; `api.keybindings` in the health
//! capabilities). The web client applies them over the defaults and the
//! plugins' bindings.

use crate::error::{ApiError, ApiResult};
use crate::util::{body_value, json};
use crate::AppState;
use appv3_core::keybindings::{self as kb, Keybindings};
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use bytes::Bytes;

pub fn router() -> Router<AppState> {
    Router::new().route("/", get(get_bindings).put(put_bindings))
}

async fn get_bindings() -> ApiResult<Response> {
    let k = kb::load().map_err(|e| ApiError::unprocessable(e.to_string()))?;
    Ok(json(serde_json::to_value(k).map_err(ApiError::internal)?))
}

/// `{bindings: [{command, key}]}`; replaces the whole keymap.
async fn put_bindings(raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let next: Keybindings = serde_json::from_value(v).map_err(|e| ApiError::unprocessable(e.to_string()))?;
    let saved = kb::save(next).map_err(|e| ApiError::unprocessable(e.to_string()))?;
    Ok(json(serde_json::to_value(saved).map_err(ApiError::internal)?))
}
