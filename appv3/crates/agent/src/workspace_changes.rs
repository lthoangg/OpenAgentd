//! `team(action='add_workspace' | 'hide_workspace' | 'relocate_workspace')`:
//! the agent proposes a change to the sidebar's workspaces, and the user
//! confirms it on a card ([`crate::confirm`]). The appliers run the same
//! code as the sidebar and `agentd workspace` ([`crate::worktrees`]), which
//! checks the paths again when the user taps Apply.
//!
//! A session never relocates the workspace it runs in: its own turn's
//! shell and file paths would change under it. Chat (or another
//! workspace) does it instead.

use crate::confirm::Proposal;
use crate::manager;
use crate::workspace_groups::find_workspace;
use crate::workspace_messages::{registered_workspaces, same_path, Target};
use crate::worktrees::{self, RelocateError, RelocateReport};
use appv3_core::settings::settings;
use appv3_db::{self as db, DbPool};
use serde_json::{json, Value};
use std::path::Path;

pub const ADD_CHANGE: &str = "add_workspace";
pub const HIDE_CHANGE: &str = "hide_workspace";
pub const RELOCATE_CHANGE: &str = "relocate_workspace";

fn basename(p: &str) -> String {
    Path::new(p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_else(|| p.to_string())
}

async fn targets(pool: &DbPool) -> Result<Vec<Target>, String> {
    registered_workspaces(pool).await.map_err(|e| e.to_string())
}

/// The folder `folder` as the sidebar would record it: it must exist and
/// must not be Chat's.
fn sidebar_folder(folder: &str) -> Result<String, String> {
    let path = manager::validate_workspace(folder, true)?;
    if settings().is_chat_workspace(Some(Path::new(&path))) {
        return Err("That is Chat's folder; Chat is always in the sidebar.".into());
    }
    Ok(path)
}

/// Add the folder `folder` to the sidebar; `Ok(None)` when it is already there.
pub async fn propose_add(pool: &DbPool, folder: &str) -> Result<Option<Proposal>, String> {
    let path = sidebar_folder(folder)?;
    if targets(pool).await?.iter().any(|t| same_path(&t.path, &path)) {
        return Ok(None);
    }
    Ok(Some(Proposal {
        question: format!("Add **{}** (`{path}`) to the sidebar.", basename(&path)),
        apply: "Add it now. It starts in no workspace group.".into(),
        change: json!({"type": ADD_CHANGE, "path": path}),
    }))
}

pub async fn apply_add(pool: &DbPool, change: &Value) -> Result<String, String> {
    let path = sidebar_folder(change["path"].as_str().unwrap_or_default())?;
    worktrees::register_workspace(pool, &path).await.map_err(|e| e.to_string())?;
    tracing::info!("workspace_added_by_agent path={path}");
    Ok(format!("'{}' ({path}) is in the sidebar.", basename(&path)))
}

/// Hide the workspace `query` (a name or path) from the sidebar.
pub async fn propose_hide(pool: &DbPool, query: &str) -> Result<Proposal, String> {
    let targets = targets(pool).await?;
    let t = find_workspace(&targets, query)?;
    if t.kind == "chat" {
        return Err("Chat cannot be hidden.".into());
    }
    Ok(Proposal {
        question: format!("Hide **{}** (`{}`) from the sidebar. Its sessions and files stay; it shows again when a session opens there.", t.name, t.path),
        apply: "Hide it now.".into(),
        change: json!({"type": HIDE_CHANGE, "path": t.path, "name": t.name}),
    })
}

pub async fn apply_hide(pool: &DbPool, change: &Value) -> Result<String, String> {
    let path = change["path"].as_str().unwrap_or_default();
    let name = change["name"].as_str().unwrap_or_default();
    if !targets(pool).await?.iter().any(|t| t.path == path) {
        return Err(format!("'{name}' is no longer in the sidebar."));
    }
    worktrees::hide_workspace(pool, path).await.map_err(|e| e.to_string())?;
    tracing::info!("workspace_hidden_by_agent path={path}");
    Ok(format!("'{name}' is hidden from the sidebar; its sessions stay."))
}

fn relocate_err(e: RelocateError) -> String {
    match e {
        RelocateError::Invalid(d) => d,
        RelocateError::Busy(titles) => format!("Sessions there are running; they must stop first: {}.", titles.join(", ")),
    }
}

fn plural(n: usize, one: &str) -> String {
    format!("{n} {one}{}", if n == 1 { "" } else { "s" })
}

/// What a relocate carries over, in words.
fn moves(r: &RelocateReport) -> String {
    let s = &r.summary;
    let mut parts = vec![plural(s.sessions as usize, "session")];
    if !s.worktrees.is_empty() {
        parts.push(format!("{} (links repaired)", plural(s.worktrees.len(), "worktree")));
    }
    if s.scheduled_tasks > 0 {
        parts.push(plural(s.scheduled_tasks as usize, "automation"));
    }
    if !s.groups.is_empty() {
        parts.push(format!("groups {}", s.groups.iter().map(|g| format!("`{g}`")).collect::<Vec<_>>().join(", ")));
    }
    parts.join(", ")
}

/// Point the repository `query` (a name or path) at the folder `folder`.
/// `current` is the calling session's workspace.
pub async fn propose_relocate(pool: &DbPool, current: &str, query: &str, folder: &str) -> Result<Proposal, String> {
    let targets = targets(pool).await?;
    let t = find_workspace(&targets, query)?;
    match t.kind.as_str() {
        "chat" => return Err("Chat's folder cannot be relocated.".into()),
        "repo" => {}
        kind => {
            let of = if kind == "worktree" { "a worktree" } else { "a folder" };
            return Err(format!("'{}' is {of} of {}: relocate that repository instead; its worktrees follow it.", t.name, t.repo()));
        }
    }
    let from = t.path.clone();
    let here = targets.iter().find(|x| same_path(&x.path, current)).map(|x| x.repo().to_string());
    if here.as_deref() == Some(from.as_str()) || db::rebase_path(current, &from, &from).is_some() {
        return Err(format!(
            "This session runs in '{}', so it cannot relocate it: the folder would change under this turn. Ask from Chat, or use Change folder… on the workspace in the sidebar.",
            t.name
        ));
    }
    let preview = worktrees::relocate_repository(pool, &from, folder, true).await.map_err(relocate_err)?;
    let to = preview.workspace.clone();
    let mut question = format!("Move the workspace **{}** from `{from}` to `{to}`, with its {}.", t.name, moves(&preview));
    if preview.summary.merge {
        question.push_str(&format!(" `{to}` is already in the sidebar: the two are merged into one workspace."));
    }
    if Path::new(&from).exists() {
        question.push_str(&format!(" `{from}` stays on disk as it is."));
    }
    Ok(Proposal {
        question,
        apply: "Move it now. Idle sessions there continue from the new folder.".into(),
        change: json!({"type": RELOCATE_CHANGE, "from": from, "to": to, "name": t.name}),
    })
}

pub async fn apply_relocate(pool: &DbPool, change: &Value) -> Result<String, String> {
    let from = change["from"].as_str().unwrap_or_default();
    let to = change["to"].as_str().unwrap_or_default();
    let report = worktrees::relocate_repository(pool, from, to, false).await.map_err(relocate_err)?;
    tracing::info!("workspace_relocated_by_agent from={from} to={}", report.workspace);
    let mut out = format!("The workspace now uses {} (named '{}'), with its {}.", report.workspace, basename(&report.workspace), moves(&report));
    for (old, new) in &report.moved {
        out.push_str(&format!(" Worktree {old} moved to {new}."));
    }
    if !report.warnings.is_empty() {
        out.push_str(&format!(" Git needs a hand: {}", report.warnings.join(" ")));
    }
    Ok(out)
}
