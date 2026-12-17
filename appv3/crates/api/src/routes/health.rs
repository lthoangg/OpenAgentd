//! Health endpoints.

use crate::error::ApiError;
use crate::util::json;
use crate::AppState;
use appv3_core::VERSION;
use axum::extract::State;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use serde_json::json as j;

pub fn router() -> Router<AppState> {
    Router::new().route("/live", get(live)).route("/ready", get(ready))
}

/// Features the web UI can rely on, so a newer client keeps its fallback on a
/// server from before one was added: push events that replace polling, and
/// the plugin and module status APIs.
/// `chat.command_files`: a chat message `/name args` runs the user's command
/// file of that name, so the client sends it as typed instead of expanding it.
/// `api.plugin_install`: Settings → Plugins installs marketplace plugins and
/// removes plugins itself, instead of handing that to an agent.
pub const CAPABILITIES: &[&str] = &[
    "events.workspace_files_changed",
    "events.config_changed",
    "events.mcp_status_changed",
    "api.plugins",
    "api.modules",
    "api.cloud",
    "api.server_update",
    "api.server_name",
    "api.keybindings",
    "api.themes",
    "api.plugin_updates",
    "api.plugin_install",
    "chat.command_files",
];

async fn live() -> Response {
    json(j!({"status": "ok", "version": VERSION, "capabilities": CAPABILITIES}))
}

async fn ready(State(st): State<AppState>) -> Result<Response, ApiError> {
    let db_ok = sqlx::query("SELECT 1").execute(&st.pool).await.is_ok();
    if !db_ok {
        tracing::warn!("health_ready_db_failed");
    }
    let agent = if appv3_agent::manager::agent_model_configured() { "ok" } else { "unconfigured" };
    let body = j!({
        "status": if db_ok { "ok" } else { "degraded" },
        "version": VERSION,
        "checks": {"db": if db_ok { "ok" } else { "fail" }, "agent": agent},
        "capabilities": CAPABILITIES,
    });
    if !db_ok {
        return Err(ApiError::with_detail(503, body));
    }
    Ok(json(body))
}
