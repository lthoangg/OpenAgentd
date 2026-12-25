//! A session's uploads and media, a workspace's files and its file listing
//! (Quick Open, the `@` picker), cached per watcher generation, plus one
//! file's entry by path for what the listing leaves out. The git panels are
//! in `git`.

use crate::error::{ApiError, ApiResult};
use crate::fileresp::{file_response, FileOpts};
use crate::util::*;
use crate::AppState;
use appv3_agent::manager;
use appv3_agent::session::session_workspace_dir;
use appv3_agent::workspace_listing::{file_info, guess_mime, list_files, name_of};
use appv3_db as db;
use appv3_tools::ignores::{is_gitignored, load_gitignore};
use axum::extract::{Path as AxPath, State};
use axum::http::HeaderMap;
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;
use git::{commit_diff, git_diff, git_diff_files, git_discard, git_history, git_revert, git_undo, workspace_status};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

mod git;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/{session_id}/uploads/{filename}", get(get_upload))
        .route("/{session_id}/media/{*file_path}", get(get_media))
        .route("/{session_id}/files", get(|st: State<AppState>, sid: AxPath<String>, h: HeaderMap| async move { etagged(&h, list_session_files(st, sid).await).await }))
        .route("/workspace/files/read", get(read_workspace_file))
        .route("/workspace/files/stat", get(stat_workspace_file))
        // Polled after every tool call: ETag / 304 (see `with_etag`).
        .route("/workspace/files/list", get(|h: HeaderMap, q: Qs| async move { etagged(&h, list_workspace_files(q).await).await }))
        .route("/workspace/git-diff/view", get(|h: HeaderMap, q: Qs| async move { etagged(&h, git_diff(q).await).await }))
        .route("/workspace/git-diff/files", get(|h: HeaderMap, q: Qs| async move { etagged(&h, git_diff_files(q).await).await }))
        .route("/workspace/status", get(|h: HeaderMap, q: Qs| async move { etagged(&h, workspace_status(q).await).await }))
        .route("/workspace/git/history", get(git_history))
        .route("/workspace/git/discard", post(git_discard))
        .route("/workspace/git/commit-diff", get(commit_diff))
        .route("/workspace/git/undo", post(git_undo))
        .route("/workspace/git/revert", post(git_revert))
}

fn safe_resolve(root: &Path, rel: &str) -> ApiResult<PathBuf> {
    if rel.trim().is_empty() {
        return Err(ApiError::bad_request("Empty media path."));
    }
    if rel.starts_with('/') || (rel.len() >= 2 && rel.as_bytes()[1] == b':') {
        return Err(ApiError::bad_request("Absolute media paths rejected."));
    }
    let resolved = resolve(&root.join(rel));
    if !resolved.starts_with(resolve(root)) {
        return Err(ApiError::bad_request("Media path escapes session root."));
    }
    if !resolved.is_file() {
        return Err(ApiError::not_found("Media file not found."));
    }
    Ok(resolved)
}

async fn session_workspace(st: &AppState, sid: &str) -> ApiResult<PathBuf> {
    let row = match py_uuid(sid) {
        Some(u) => db::get_session(&st.pool, &u).await.ok().flatten(),
        None => None,
    };
    match row.filter(|r| !r.workspace.is_empty()) {
        Some(r) => Ok(session_workspace_dir(sid, Some(&r.workspace))),
        None => Err(ApiError::not_found("Session not found.")),
    }
}

async fn get_upload(State(st): State<AppState>, AxPath((sid, filename)): AxPath<(String, String)>, headers: HeaderMap) -> ApiResult<Response> {
    if filename.contains('/') || filename.contains('\\') || ["", ".", ".."].contains(&filename.as_str()) {
        return Err(ApiError::bad_request("Invalid upload filename."));
    }
    if py_uuid(&sid).is_none() {
        return Err(ApiError::unprocessable("Invalid session id."));
    }
    let ws = session_workspace(&st, &sid).await?;
    let resolved = safe_resolve(&ws.join("uploads"), &filename)?;
    let mime = guess_mime(&resolved);
    let name = name_of(&resolved);
    // Each upload gets a name of its own (`dedupe_upload_filename`), so the
    // bytes behind a URL do not change: the browser keeps them.
    let cache = &[("cache-control", "private, max-age=31536000, immutable")];
    Ok(file_response(&resolved, &headers, FileOpts { media_type: &mime, filename: Some(&name), disposition: "attachment", extra_headers: cache }).await)
}

async fn get_media(State(st): State<AppState>, AxPath((sid, file_path)): AxPath<(String, String)>, q: Qs, headers: HeaderMap) -> ApiResult<Response> {
    let download = q.bool("download", false)?;
    if py_uuid(&sid).is_none() {
        return Err(ApiError::unprocessable("Invalid session id."));
    }
    let resolved = safe_resolve(&session_workspace(&st, &sid).await?, &file_path)?;
    let mime = guess_mime(&resolved);
    let name = name_of(&resolved);
    // A workspace file can change under the same path: revalidate (a 304 when it did not).
    let cache = &[("cache-control", "private, no-cache")];
    Ok(file_response(&resolved, &headers, FileOpts { media_type: &mime, filename: Some(&name), disposition: if download { "attachment" } else { "inline" }, extra_headers: cache })
        .await)
}

/// The watcher generation the listing cache is keyed against: `None` when
/// the workspace is not watched, so every listing is computed afresh.
fn listing_generation(root: &Path) -> Option<u64> {
    dunce::canonicalize(root).ok().and_then(|k| crate::watch::generation(&k))
}

async fn list_session_files(State(st): State<AppState>, AxPath(sid): AxPath<String>) -> ApiResult<Response> {
    if py_uuid(&sid).is_none() {
        return Err(ApiError::unprocessable("Invalid session id."));
    }
    let root = session_workspace(&st, &sid).await?;
    crate::watch::touch_session(&root, &sid);
    let (files, truncated) = blocking(move || list_files(&root, listing_generation(&root))).await;
    Ok(json(json!({"session_id": sid, "files": files, "truncated": truncated})))
}

fn validated(ws: &str) -> ApiResult<String> {
    manager::validate_workspace(ws, true).map_err(ApiError::unprocessable)
}

async fn read_workspace_file(q: Qs, headers: HeaderMap) -> ApiResult<Response> {
    let workspace = q.req("workspace")?;
    let path = q.req("path")?;
    let download = q.bool("download", false)?;
    let root = resolve(Path::new(&validated(&workspace)?));
    let target = resolve(&root.join(&path));
    if !target.starts_with(&root) {
        return Err(ApiError::bad_request("Path escapes workspace root."));
    }
    if !target.is_file() {
        return Err(ApiError::not_found("File not found."));
    }
    let mime = guess_mime(&target);
    let name = name_of(&target);
    Ok(file_response(
        &target,
        &headers,
        FileOpts { media_type: &mime, filename: download.then_some(name.as_str()), disposition: "attachment", extra_headers: &[("cache-control", "no-store")] },
    )
    .await)
}

/// One workspace file's listing entry, found by its path. The listing leaves
/// out what is too big to browse (a gitignored directory past
/// `MAX_IGNORED_DIR_FILES`, anything past `MAX_FILES_LISTED`), yet a path the
/// agent cites there must still open in the file viewer.
async fn stat_workspace_file(q: Qs) -> ApiResult<Response> {
    let workspace = q.req("workspace")?;
    let path = q.req("path")?;
    if Path::new(&path).is_absolute() || path.starts_with('/') {
        return Err(ApiError::bad_request("Path must be relative to the workspace."));
    }
    let root = resolve(Path::new(&validated(&workspace)?));
    let info = blocking(move || {
        let target = resolve(&root.join(&path));
        if !target.starts_with(&root) {
            return Err(ApiError::bad_request("Path escapes workspace root."));
        }
        let meta = std::fs::metadata(&target).ok().filter(std::fs::Metadata::is_file).ok_or_else(|| ApiError::not_found("File not found."))?;
        let mut info = file_info(&target, &root, &root, meta, false).ok_or_else(|| ApiError::not_found("File not found."))?;
        if is_gitignored(&load_gitignore(&root), info["path"].as_str().unwrap_or_default(), false) {
            info["ignored"] = Value::Bool(true);
        }
        Ok(info)
    })
    .await?;
    Ok(json(info))
}

async fn list_workspace_files(q: Qs) -> ApiResult<Response> {
    let workspace = q.req("workspace")?;
    let resolved = validated(&workspace)?;
    crate::watch::touch_workspace(Path::new(&resolved), &workspace);
    let r2 = resolved.clone();
    let (files, truncated) = blocking(move || list_files(Path::new(&r2), listing_generation(Path::new(&r2)))).await;
    Ok(json(json!({"workspace": resolved, "files": files, "truncated": truncated})))
}

#[cfg(test)]
mod tests;
