//! The sidebar's workspaces: validating and browsing for a folder, hiding,
//! relocating and registering a repository, and the workspace tree.

use super::super::helpers::*;
use crate::error::{loc, verr, ApiError, ApiResult};
use crate::util::*;
use crate::AppState;
use appv3_agent::manager;
use appv3_db::DbPool;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use bytes::Bytes;
use serde_json::{json, Value};

// ── workspace pickers ───────────────────────────────────────────────────────

pub(super) async fn validate_workspace(q: Qs) -> ApiResult<Response> {
    let ws = q.req("workspace")?;
    let resolved = manager::validate_workspace(&ws, true).map_err(ApiError::unprocessable)?;
    Ok(json(json!({"workspace": resolved})))
}

pub(super) async fn browse_workspace(q: Qs) -> ApiResult<Response> {
    let path = q.opt("path").filter(|p| !p.is_empty());
    blocking(move || {
        let root = match &path {
            Some(p) => resolve(&expanduser(p)),
            None => resolve(&home()),
        };
        if !root.is_dir() {
            return Err(ApiError::unprocessable(format!("Not a directory: {}", root.display())));
        }
        let rd = std::fs::read_dir(&root).map_err(|_| ApiError::new(403, format!("Cannot read directory: {}", root.display())))?;
        let mut entries: Vec<std::fs::DirEntry> = rd.flatten().collect();
        entries.sort_by_key(|e| e.file_name().to_string_lossy().to_lowercase());
        let mut dirs = vec![];
        for e in entries {
            let name = e.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            if e.path().is_dir() {
                dirs.push(json!({"name": name, "path": resolve(&e.path()).display().to_string()}));
            }
        }
        let parent = root.parent().filter(|p| *p != root.as_path()).map(|p| p.display().to_string());
        Ok(json(json!({"path": root.display().to_string(), "parent": parent, "directories": dirs})))
    })
    .await
}

pub(super) async fn update_visibility(State(st): State<AppState>, raw: Bytes) -> ApiResult<Response> {
    let b = body_value(&raw)?;
    let mut errs = vec![];
    let ws = match b.get("workspace") {
        Some(Value::String(s)) => s.clone(),
        None => {
            errs.push(verr("missing", &loc(&["body", "workspace"]), "Field required", b.clone()));
            String::new()
        }
        Some(o) => {
            errs.push(verr("string_type", &loc(&["body", "workspace"]), "Input should be a valid string", o.clone()));
            String::new()
        }
    };
    let hidden = match b.get("hidden") {
        None => {
            errs.push(verr("missing", &loc(&["body", "hidden"]), "Field required", b.clone()));
            false
        }
        Some(_) => match opt_bool_field(&b, "hidden") {
            Ok(v) => v.unwrap_or(false),
            Err(e) => return Err(e),
        },
    };
    if !errs.is_empty() {
        return Err(ApiError::validation(errs));
    }
    let workspace = validate_workspace_or_422(&ws, !hidden)?;
    if hidden {
        appv3_agent::worktrees::hide_workspace(&st.pool, &workspace).await.map_err(ApiError::internal)?;
    } else {
        register_session_workspace(&st.pool, &workspace).await?;
    }
    Ok(json(json!({"workspace": workspace, "hidden": hidden})))
}

/// `POST /agent/workspace/relocate {from, to, dry_run?}`: a
/// sidebar repository (its folder renamed, moved, or copied) takes the
/// folder `to`, keeping its sessions, worktrees, scheduled tasks and
/// groups. `dry_run` answers what would move, for the confirmation.
pub(super) async fn relocate_workspace(State(st): State<AppState>, raw: Bytes) -> ApiResult<Response> {
    let b = body_value(&raw)?;
    let mut errs = vec![];
    let mut field = |k: &str| match b.get(k) {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        None => {
            errs.push(verr("missing", &loc(&["body", k]), "Field required", b.clone()));
            String::new()
        }
        Some(o) => {
            errs.push(verr("string_type", &loc(&["body", k]), "Input should be a non-empty string", o.clone()));
            String::new()
        }
    };
    let (from, to) = (field("from"), field("to"));
    let dry_run = opt_bool_field(&b, "dry_run")?.unwrap_or(false);
    if !errs.is_empty() {
        return Err(ApiError::validation(errs));
    }
    use appv3_agent::worktrees::RelocateError;
    let report = appv3_agent::worktrees::relocate_repository(&st.pool, &from, &to, dry_run).await.map_err(|e| match e {
        RelocateError::Invalid(d) => ApiError::unprocessable(d),
        RelocateError::Busy(titles) => ApiError::conflict(format!("Stop the running sessions first: {}.", titles.join(", "))),
    })?;
    let s = &report.summary;
    Ok(json(json!({
        "from": from,
        "workspace": report.workspace,
        "dry_run": dry_run,
        "sessions": s.sessions,
        "scheduled_tasks": s.scheduled_tasks,
        "worktrees": s.worktrees.iter().map(|(p, managed)| json!({"path": p, "managed": managed})).collect::<Vec<_>>(),
        "groups": s.groups,
        "merge": s.merge,
        "target_sessions": s.target_sessions,
        "moved_worktrees": report.moved.iter().map(|(old, new)| json!({"from": old, "to": new})).collect::<Vec<_>>(),
        "warnings": report.warnings,
    })))
}

pub(super) async fn workspace_tree(State(st): State<AppState>) -> ApiResult<Response> {
    let tree = appv3_agent::workspace_tree::build(&st.pool).await?;
    Ok(json_status(StatusCode::OK, &tree))
}

/// Record a session's folder as a sidebar workspace, filed under its
/// repository when it is a worktree or a subfolder of one. The Chat
/// workspace is never listed.
pub(super) async fn register_session_workspace(pool: &DbPool, workspace: &str) -> ApiResult<()> {
    appv3_agent::worktrees::register_workspace(pool, workspace).await.map_err(ApiError::internal)
}
