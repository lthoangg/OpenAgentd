//! The sidebar's workspace tree: repositories with their checkouts, the
//! chat workspace, and the groups, reconciled with the disk and git.

use appv3_db::{self as db, DbPool};
use serde::Serialize;
use std::path::Path;

/// One repository in the tree, with its checkouts and the groups it tags.
#[derive(Serialize)]
pub struct Repository {
    pub path: String,
    pub name: String,
    pub worktrees: Vec<Checkout>,
    pub former_checkouts: Vec<FormerCheckout>,
    pub group_ids: Vec<String>,
    pub missing: bool,
    // The client offers the Changes view and worktrees only where there is Git.
    pub git: bool,
    pub last_activity_at: Option<String>,
}

/// A checkout filed under its repository: a worktree or a subfolder.
#[derive(Serialize)]
pub struct Checkout {
    pub path: String,
    pub name: String,
    pub managed: bool,
    pub kind: String,
    // Made outside OpenAgentd: listed, but only OpenAgentd's own can be removed here.
    pub external: bool,
    pub missing: bool,
}

/// A checkout gone from the list, kept so its sessions stay under the
/// repository.
#[derive(Serialize)]
pub struct FormerCheckout {
    pub path: String,
    pub name: String,
}

#[derive(Serialize)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub brief: Option<String>,
    pub color: Option<String>,
}

#[derive(Serialize)]
pub struct Chat {
    pub path: String,
    pub name: &'static str,
}

#[derive(Serialize)]
pub struct WorkspaceTree {
    pub repositories: Vec<Repository>,
    pub chat: Chat,
    pub groups: Vec<Group>,
}

fn basename(p: &str) -> String {
    Path::new(p).file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()
}

/// Whether `path` is inside a Git working tree: it or a parent holds `.git`
/// (a folder in a repository, a file in a worktree). Stats only, so the tree
/// can say it for every workspace without starting `git`.
fn in_git_work_tree(path: &Path) -> bool {
    path.ancestors().any(|dir| dir.join(".git").exists())
}

/// The tree the sidebar shows: every visible repository reconciled with the
/// disk and git, its checkouts and former checkouts, the groups, and the
/// chat workspace.
pub async fn build(pool: &DbPool) -> anyhow::Result<WorkspaceTree> {
    let s = appv3_core::settings::settings();
    let chat_path = s.chat_workspace_root().display().to_string();
    // The list follows the disk and git: drop rows whose folder is gone and
    // pick up checkouts git lists that have no row yet.
    let before = db::list_visible_coding_workspaces(pool).await?;
    let mut sources: Vec<String> = before.iter().filter_map(|r| if r.kind == "repo" { Some(r.path.clone()) } else { r.source_path.clone() }).collect();
    sources.sort();
    sources.dedup();
    sources.retain(|p| !s.is_chat_workspace(Some(Path::new(p))));
    let reconciled = futures::future::join_all(sources.iter().map(|src| crate::worktrees::reconcile_repo(pool, src))).await;
    let mut unlisted: std::collections::HashMap<String, Vec<crate::worktrees::UnlistedWorktree>> = Default::default();
    for (src, r) in sources.iter().zip(reconciled) {
        match r {
            Ok(items) if !items.is_empty() => {
                unlisted.insert(src.clone(), items);
            }
            Ok(_) => {}
            Err(e) => tracing::warn!("workspace_reconcile_failed path={src} err={e}"),
        }
    }
    let rows = db::list_visible_coding_workspaces(pool).await?;
    let former = db::list_former_checkouts(pool).await?;
    let activity = db::last_activity_by_workspace(pool).await?;
    let added: std::collections::HashMap<String, String> = rows.iter().map(|r| (r.path.clone(), r.created_at.clone())).collect();
    // Workspace groups: each repository's tags plus the groups themselves.
    let memberships = db::list_group_memberships(pool).await?;
    let group_ids = |path: &str| -> Vec<String> { memberships.iter().filter(|(_, p)| p == path).map(|(g, _)| db::codec::api_uuid(g)).collect() };
    let groups: Vec<Group> = db::list_workspace_groups(pool)
        .await?
        .iter()
        .map(|g| Group { id: db::codec::api_uuid(&g.id), name: g.name.clone(), brief: g.brief.clone(), color: g.color.clone() })
        .collect();
    let mut repos: Vec<(String, Repository)> = vec![];
    let mut pending = vec![];
    for row in rows {
        if s.is_chat_workspace(Some(Path::new(&row.path))) || s.is_chat_workspace(row.source_path.as_deref().map(Path::new)) {
            continue;
        }
        if row.kind == "worktree" || row.kind == "folder" {
            pending.push(row);
            continue;
        }
        let name = row.name.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| basename(&row.path));
        let entry = Repository {
            path: row.path.clone(),
            name,
            worktrees: vec![],
            former_checkouts: vec![],
            group_ids: group_ids(&row.path),
            missing: !Path::new(&row.path).is_dir(),
            git: in_git_work_tree(Path::new(&row.path)),
            last_activity_at: None,
        };
        match repos.iter_mut().find(|(p, _)| *p == row.path) {
            Some(slot) => slot.1 = entry,
            None => repos.push((row.path.clone(), entry)),
        }
    }
    for row in pending {
        let Some(source) = row.source_path.clone().filter(|p| !p.is_empty()) else { continue };
        if !repos.iter().any(|(p, _)| *p == source) {
            let missing = !Path::new(&source).is_dir();
            repos.push((
                source.clone(),
                Repository {
                    path: source.clone(),
                    name: basename(&source),
                    worktrees: vec![],
                    former_checkouts: vec![],
                    group_ids: group_ids(&source),
                    missing,
                    git: in_git_work_tree(Path::new(&source)),
                    last_activity_at: None,
                },
            ));
        }
        // A subfolder shows its path inside the repository (`web/app`).
        let rel = Path::new(&row.path).strip_prefix(&source).ok().map(|r| r.display().to_string()).filter(|r| !r.is_empty());
        let default_name = match (row.kind.as_str(), rel) {
            ("folder", Some(r)) => r,
            _ => basename(&row.path),
        };
        let name = row.name.clone().filter(|n| !n.is_empty() && !(row.kind == "folder" && *n == basename(&row.path))).unwrap_or(default_name);
        let external = row.kind == "worktree" && !row.managed;
        let missing = !Path::new(&row.path).is_dir();
        let slot = repos.iter_mut().find(|(p, _)| *p == source).unwrap();
        slot.1.worktrees.push(Checkout { path: row.path, name, managed: row.managed, kind: row.kind, external, missing });
    }
    // Checkouts git lists that have no row: shown, recorded once a session opens one.
    for (source, slot) in repos.iter_mut() {
        let Some(items) = unlisted.remove(source.as_str()) else { continue };
        for w in items {
            let name = basename(&w.path);
            slot.worktrees.push(Checkout { path: w.path, name, managed: w.managed, kind: "worktree".into(), external: !w.managed, missing: false });
        }
    }
    // Checkouts gone from the list keep their sessions under the repository.
    for row in former {
        let Some(source) = row.source_path.as_deref() else { continue };
        let Some((_, slot)) = repos.iter_mut().find(|(p, _)| p == source) else { continue };
        let name = row.name.clone().filter(|n| !n.is_empty()).unwrap_or_else(|| basename(&row.path));
        slot.former_checkouts.push(FormerCheckout { path: row.path, name });
    }
    // A repository's last activity: the newest session in any of its
    // checkouts, else when it was added. The sidebar folds idle ones.
    for (source, slot) in repos.iter_mut() {
        let checkouts = slot.worktrees.iter().map(|c| c.path.as_str()).chain(slot.former_checkouts.iter().map(|c| c.path.as_str()));
        let last = std::iter::once(source.as_str()).chain(checkouts).filter_map(|p| activity.get(p)).max().or_else(|| added.get(source.as_str())).map(|at| db::codec::api_dt(at));
        slot.last_activity_at = last;
    }
    Ok(WorkspaceTree { repositories: repos.into_iter().map(|(_, r)| r).collect(), chat: Chat { path: chat_path, name: "Chat" }, groups })
}
