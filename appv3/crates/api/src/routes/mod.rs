//! Router assembly.

pub mod agent;
pub mod agent_profiles;
pub mod agents;
pub mod desktop;
pub mod events;
pub mod health;
mod hosted_model;
pub mod keybindings;
pub mod library;
pub mod mcp;
pub mod mcp_gallery;
pub mod mcp_sign_in;
pub mod misc;
pub mod modules;
pub mod permissions;
pub mod plugins;
pub mod preview;
mod provider_usage;
pub mod scheduler;
pub mod server_name;
pub mod server_update;
pub mod settings;
pub mod terminal;
pub mod web_search;

use crate::util::json_code;
use crate::AppState;
use axum::Router;
use serde_json::json;

pub fn router() -> Router<AppState> {
    Router::new()
        .nest("/api/health", health::router())
        .nest("/api/events", events::router())
        .nest("/api/agent", agent::router())
        .nest("/api/agents", agents::router())
        .nest("/api/agent-profiles", agent_profiles::router())
        .nest("/api/skills", library::skills_router())
        .nest("/api/commands", library::commands_router())
        .nest("/api/snippets", library::snippets_router())
        .nest("/api/scheduler", scheduler::router())
        .nest("/api/settings", settings::router())
        .nest("/api/settings/keybindings", keybindings::router())
        .nest("/api/settings/web-search", web_search::router())
        .nest("/api/mcp", mcp::router())
        .nest("/api/plugins", plugins::router())
        .nest("/api/modules", modules::router())
        .nest("/api/auth", misc::auth_router())
        .nest("/api/diagnostics", misc::diagnostics_router())
        .nest("/api/observability", misc::observability_router())
        .nest("/api/terminal", terminal::router())
        .nest("/api/preview", preview::router())
        .route("/agent-page/{id}", axum::routing::get(preview::agent_host_page))
        .nest("/api/desktop", desktop::router())
        .nest("/api/cloud", crate::cloud::routes::router())
        .nest("/api/server", server_update::router().merge(server_name::router()))
        .fallback(|| async { json_code(404, json!({"detail": "Not Found"})) })
        .method_not_allowed_fallback(|| async { json_code(405, json!({"detail": "Method Not Allowed"})) })
}
