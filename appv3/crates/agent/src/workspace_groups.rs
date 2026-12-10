//! `team(action='set_groups')`: the agent proposes groups for a
//! repository to join or leave, and the user confirms them on a card
//! ([`crate::confirm`]). Its other groups stay as they are: a lead may not
//! see them (`list` shows only what it can reach). Groups decide which
//! agents may message each other ([`crate::workspace_messages::can_reach`]),
//! so the card names the repositories that gain or lose that reach.

use crate::confirm::Proposal;
use crate::workspace_messages::{registered_workspaces, Target};
use appv3_db::{self as db, codec, DbPool};
use serde_json::{json, Value};
use std::collections::BTreeSet;

/// The stored change's `type`.
pub const SET_GROUPS_CHANGE: &str = "set_groups";
/// Most groups one repository may be put in at once.
pub const MAX_GROUPS: usize = 20;

fn looks_like_path(q: &str) -> bool {
    q.starts_with('~') || q.contains('/') || q.contains('\\') || std::path::Path::new(q).is_absolute()
}

/// The registered workspace `query` (a workspace name or path) names.
pub fn find_workspace<'a>(targets: &'a [Target], query: &str) -> Result<&'a Target, String> {
    let q = query.trim();
    if q.is_empty() {
        return Err("workspace is required: a workspace's name or path.".into());
    }
    let found: Vec<&Target> = if looks_like_path(q) {
        let resolved = db::resolve_path(q);
        targets.iter().filter(|t| t.path == resolved || db::resolve_path(&t.path) == resolved).collect()
    } else {
        targets.iter().filter(|t| t.name.eq_ignore_ascii_case(q)).collect()
    };
    match found.as_slice() {
        [] => Err(format!(
            "'{q}' is not a workspace registered in OpenAgentd. To add that folder to the sidebar, propose team(action='add_workspace', workspace='<its absolute path>')."
        )),
        [one] => Ok(*one),
        many => {
            let paths: Vec<&str> = many.iter().map(|t| t.path.as_str()).collect();
            Err(format!("Several workspaces are named '{q}': {}. Pass the path instead.", paths.join(", ")))
        }
    }
}

/// The repository `query` (a workspace name or path) names, among every
/// registered workspace. A worktree resolves to its repository.
pub fn resolve_repo(targets: &[Target], query: &str) -> Result<Target, String> {
    let t = find_workspace(targets, query)?;
    if t.kind == "chat" {
        return Err("Chat is in no group: it can already message every workspace, and every workspace can message it.".into());
    }
    let repo = t.repo().to_string();
    targets.iter().find(|r| r.kind != "worktree" && r.path == repo).cloned().ok_or_else(|| format!("The repository of '{}' ({repo}) is not registered in OpenAgentd.", t.name))
}

/// Group names given as `field`: trimmed, valid, deduplicated (case-insensitive).
pub fn parse_group_names(field: &str, v: Option<&Value>) -> Result<Vec<String>, String> {
    let items = match v {
        None | Some(Value::Null) => return Ok(vec![]),
        Some(Value::Array(items)) => items,
        Some(_) => return Err(format!("{field}: Input should be a valid list of group names")),
    };
    let mut out: Vec<String> = vec![];
    for (i, it) in items.iter().enumerate() {
        let Some(s) = it.as_str() else { return Err(format!("{field}.{i}: Input should be a valid string")) };
        let name = db::clean_name(s).map_err(|e| format!("{field}.{i}: {e}"))?;
        if !out.iter().any(|o| o.eq_ignore_ascii_case(&name)) {
            out.push(name);
        }
    }
    if out.len() > MAX_GROUPS {
        return Err(format!("{field}: at most {MAX_GROUPS} groups."));
    }
    Ok(out)
}

/// Other repositories `repo` shares a group with, given its group ids.
fn reach(targets: &[Target], repo: &str, groups: &BTreeSet<String>) -> BTreeSet<String> {
    targets.iter().filter(|t| t.kind == "repo" && t.path != repo && t.groups.iter().any(|g| groups.contains(g))).map(|t| t.name.clone()).collect()
}

fn names(set: &BTreeSet<String>) -> String {
    set.iter().map(|n| format!("**{n}**")).collect::<Vec<_>>().join(", ")
}

fn quoted(names: &BTreeSet<String>) -> String {
    names.iter().map(|n| format!("`{n}`")).collect::<Vec<_>>().join(", ")
}

/// A brief on the card: one line, in quotes.
fn brief_text(b: &str) -> String {
    format!("\"{}\"", b.replace(['\n', '\r'], " ").replace('`', "'"))
}

/// What joining `join`, leaving `leave` and setting `brief` (of the one
/// group in `join`; `Some("")` clears it) would change, as a card; `Ok(None)`
/// when nothing would.
pub async fn propose(pool: &DbPool, workspace: &str, join: &[String], leave: &[String], brief: Option<&str>) -> Result<Option<Proposal>, String> {
    if join.is_empty() && leave.is_empty() {
        return Err("team(action='set_groups') needs group names in join, leave, or both.".into());
    }
    if let Some(n) = join.iter().find(|j| leave.iter().any(|l| l.eq_ignore_ascii_case(j))) {
        return Err(format!("'{n}' is in both join and leave."));
    }
    let brief = match brief {
        None => None,
        Some(_) if join.len() != 1 => return Err("brief describes one group: pass exactly that group's name in join (the repo stays in it if it already is).".into()),
        Some(b) => Some(db::clean_brief(Some(b)).map_err(|e| e.to_string())?),
    };
    let err = |e: anyhow::Error| e.to_string();
    let targets = registered_workspaces(pool).await.map_err(err)?;
    let repo = resolve_repo(&targets, workspace)?;
    let groups = db::list_workspace_groups(pool).await.map_err(|e| e.to_string())?;
    let before: BTreeSet<String> = repo.groups.iter().cloned().collect();
    let mut after = before.clone();
    let mut joining: Vec<Value> = vec![];
    let mut new_names: Vec<String> = vec![];
    for name in join {
        match groups.iter().find(|g| g.name.eq_ignore_ascii_case(name)) {
            Some(g) => {
                if after.insert(g.id.clone()) {
                    joining.push(json!({"name": g.name, "id": g.id}));
                }
            }
            None => {
                new_names.push(name.clone());
                joining.push(json!({"name": name, "id": null}));
            }
        }
    }
    for name in leave {
        match groups.iter().find(|g| g.name.eq_ignore_ascii_case(name)) {
            Some(g) => {
                after.remove(&g.id);
            }
            None => return Err(format!("There is no group named '{name}' to leave.")),
        }
    }
    // The brief's group: an existing one (with its current brief) or a new one.
    let brief_change = brief.and_then(|b| match groups.iter().find(|g| g.name.eq_ignore_ascii_case(&join[0])) {
        Some(g) if g.brief == b => None,
        Some(g) => Some(json!({"name": g.name, "id": g.id, "before": g.brief, "after": b})),
        None => Some(json!({"name": join[0], "id": null, "before": null, "after": b})),
    });
    let membership_changes = !new_names.is_empty() || before != after;
    if !membership_changes && brief_change.is_none() {
        return Ok(None);
    }

    let mut parts: Vec<String> = vec![];
    if membership_changes {
        let name_of = |id: &String| groups.iter().find(|g| &g.id == id).map(|g| g.name.clone()).unwrap_or_default();
        let joined: BTreeSet<String> = after.difference(&before).map(name_of).chain(new_names.iter().map(|n| format!("{n} (new)"))).collect();
        let left: BTreeSet<String> = before.difference(&after).map(name_of).collect();
        let mut moves = vec![];
        if !joined.is_empty() {
            moves.push(format!("join {}", quoted(&joined)));
        }
        if !left.is_empty() {
            moves.push(format!("leave {}", quoted(&left)));
        }
        parts.push(format!("Change the workspace groups of **{}** (`{}`): {}.", repo.name, repo.path, moves.join("; ")));
        let gained: BTreeSet<String> = reach(&targets, &repo.path, &after).difference(&reach(&targets, &repo.path, &before)).cloned().collect();
        let lost: BTreeSet<String> = reach(&targets, &repo.path, &before).difference(&reach(&targets, &repo.path, &after)).cloned().collect();
        if !gained.is_empty() {
            parts.push(format!("Agents in **{}** and {} can then message each other.", repo.name, names(&gained)));
        }
        if !lost.is_empty() {
            parts.push(format!("They can no longer message {}.", names(&lost)));
        }
        if gained.is_empty() && lost.is_empty() {
            parts.push("Which workspaces it can message does not change.".into());
        }
    }
    if let Some(b) = &brief_change {
        let group = b["name"].as_str().unwrap_or_default();
        parts.push(match b["after"].as_str() {
            Some(a) => format!("Set the brief of group `{group}` to {}; agents in its repos read it when they list workspaces.", brief_text(a)),
            None => format!("Clear the brief of group `{group}`."),
        });
        if let Some(old) = b["before"].as_str() {
            parts.push(format!("It now reads {}.", brief_text(old)));
        }
    }
    let before_ids: Vec<&String> = before.iter().collect();
    let leaving: Vec<&String> = before.difference(&after).collect();
    Ok(Some(Proposal {
        question: parts.join(" "),
        apply: "Save it now. You can change it later in Settings → Workspaces.".into(),
        change: json!({"type": SET_GROUPS_CHANGE, "repo": repo.path, "name": repo.name, "before": before_ids, "join": joining, "leave": leaving, "brief": brief_change}),
    }))
}

/// Apply a confirmed `set_groups` change, if nothing it depends on changed
/// since the card opened. Every check runs before anything is written.
pub async fn apply(pool: &DbPool, change: &Value) -> Result<String, String> {
    let err = |e: anyhow::Error| e.to_string();
    let repo_path = change["repo"].as_str().unwrap_or_default();
    let targets = registered_workspaces(pool).await.map_err(err)?;
    let Some(repo) = targets.iter().find(|t| t.kind == "repo" && t.path == repo_path).cloned() else {
        return Err(format!("'{repo_path}' is no longer a registered workspace."));
    };
    let before: BTreeSet<String> = change["before"].as_array().into_iter().flatten().filter_map(Value::as_str).map(String::from).collect();
    let current: BTreeSet<String> = repo.groups.iter().cloned().collect();
    if before != current {
        return Err(format!("the groups of '{}' changed since this was proposed. Check them with team(action='list') and propose again.", repo.name));
    }
    let groups = db::list_workspace_groups(pool).await.map_err(|e| e.to_string())?;
    let leave: BTreeSet<&str> = change["leave"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let mut ids: Vec<String> = current.iter().filter(|g| !leave.contains(g.as_str())).cloned().collect();
    let mut to_create: Vec<String> = vec![];
    for g in change["join"].as_array().into_iter().flatten() {
        let name = g["name"].as_str().unwrap_or_default();
        match g["id"].as_str() {
            Some(id) if groups.iter().any(|x| x.id == id) => ids.push(id.to_string()),
            Some(_) => return Err(format!("group '{name}' was deleted since this was proposed.")),
            None if groups.iter().any(|x| x.name.eq_ignore_ascii_case(name)) => {
                return Err(format!("a group named '{name}' was created since this was proposed, so joining it would reach workspaces the card did not show. Propose again."))
            }
            None => to_create.push(name.to_string()),
        }
    }
    let brief = change.get("brief").filter(|b| b.is_object());
    if let Some(id) = brief.and_then(|b| b["id"].as_str()) {
        let name = brief.and_then(|b| b["name"].as_str()).unwrap_or_default();
        let Some(g) = groups.iter().find(|x| x.id == id) else { return Err(format!("group '{name}' was deleted since this was proposed.")) };
        if g.brief.as_deref() != brief.and_then(|b| b["before"].as_str()) {
            return Err(format!("the brief of '{}' changed since this was proposed. Propose again.", g.name));
        }
    }
    let brief_after = |name: &str| brief.filter(|b| b["id"].is_null() && b["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name))).and_then(|b| b["after"].as_str());

    for name in &to_create {
        let g = db::create_workspace_group(pool, name, brief_after(name), None).await.map_err(|e| e.to_string())?;
        ids.push(g.id);
    }
    db::set_workspace_groups(pool, &repo.path, &ids).await.map_err(|e| e.to_string())?;
    if let Some(b) = brief.filter(|b| b["id"].is_string()) {
        db::update_workspace_group(pool, b["id"].as_str().unwrap_or_default(), None, Some(b["after"].as_str()), None).await.map_err(|e| e.to_string())?;
    }

    let targets = registered_workspaces(pool).await.map_err(err)?;
    let now: BTreeSet<String> = targets.iter().find(|t| t.path == repo.path).map(|t| t.groups.iter().cloned().collect()).unwrap_or_default();
    let group_names: Vec<String> = db::list_workspace_groups(pool).await.map_err(|e| e.to_string())?.into_iter().filter(|g| now.contains(&g.id)).map(|g| g.name).collect();
    let reachable: Vec<String> = reach(&targets, &repo.path, &now).into_iter().collect();
    tracing::info!("workspace_groups_set repo={} groups={} brief={}", repo.path, now.iter().map(|g| codec::api_uuid(g)).collect::<Vec<_>>().join(","), brief.is_some());
    let groups_text = if group_names.is_empty() { "no group".to_string() } else { format!("groups: {}", group_names.join(", ")) };
    // One card changes one repository, so a model asked to group two of them
    // must learn here that the second needs its own call.
    let reach_text = if reachable.is_empty() {
        "It shares a group with no other repository: to put another repository in it, call team(action='set_groups') again with that repository as workspace.".to_string()
    } else {
        format!("It can message (and be messaged by): {}.", reachable.join(", "))
    };
    let brief_text = match brief {
        Some(b) if b["after"].is_string() => format!(" The brief of '{}' is set.", b["name"].as_str().unwrap_or_default()),
        Some(b) => format!(" The brief of '{}' is cleared.", b["name"].as_str().unwrap_or_default()),
        None => String::new(),
    };
    Ok(format!("'{}' is now in {groups_text}. {reach_text}{brief_text}", repo.name))
}
