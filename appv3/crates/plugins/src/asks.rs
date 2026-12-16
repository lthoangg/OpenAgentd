//! What a new version of a plugin asks for that the installed one does not:
//! the rule automatic updates follow. An update that asks for nothing new
//! installs by itself; one that asks for more waits for the user's OK.
//!
//! Counted as asking for more: a wider permission (a network host, any
//! network, a listening port, a folder, a command, an environment variable,
//! more workspace access, a provider's credentials), a new or changed MCP
//! server (its command, arguments, environment names, folder, address or
//! headers), new files for a plugin that runs a local (stdio) MCP server, a
//! panel or settings page that reaches a new origin, and code where there was
//! none.
//!
//! Trust: the marketplace's pin (commit and fingerprint) proves the files
//! are the ones its maintainers reviewed, not who wrote them. A plugin's own
//! code runs in the sandbox, inside the permissions compared here, so new
//! code there needs no OK. A stdio MCP server runs outside it with the
//! user's rights, so any change to the files of a plugin that has one asks.
//! Hooks, host APIs, skills and agents are not compared: the marketplace
//! review is the check for those.

use crate::{Bundle, Net, Transport, WorkspaceAccess};

/// The new things `new` asks for, in a user's words; empty when none.
/// `files_changed`: its files differ from the installed copy's (their
/// fingerprints differ).
pub fn new_asks(old: &Bundle, new: &Bundle, files_changed: bool) -> Vec<String> {
    let mut out = Vec::new();
    let (o, n) = (&old.permissions, &new.permissions);
    match (&o.net, &n.net) {
        (Net::Any, _) | (_, Net::None) => {}
        (_, Net::Any) => out.push("network access to any host".to_string()),
        (old_net, Net::Hosts(hosts)) => {
            let had: &[String] = if let Net::Hosts(h) = old_net { h } else { &[] };
            for h in hosts.iter().filter(|h| !had.contains(h)) {
                out.push(format!("network access to {h}"));
            }
        }
    }
    if n.listen && !o.listen {
        out.push("a local listening port".to_string());
    }
    let more = |label: &str, old: &[String], new: &[String], out: &mut Vec<String>| {
        for item in new.iter().filter(|i| !old.contains(i)) {
            out.push(format!("{label} {item}"));
        }
    };
    let paths = |v: &[std::path::PathBuf]| v.iter().map(|p| p.to_string_lossy().into_owned()).collect::<Vec<_>>();
    more("the folder", &paths(&o.fs), &paths(&n.fs), &mut out);
    more("running", &o.subprocess, &n.subprocess, &mut out);
    more("the environment variable", &o.env, &n.env, &mut out);
    more("credentials of", &o.credentials, &n.credentials, &mut out);
    let rank = |w: WorkspaceAccess| match w {
        WorkspaceAccess::None => 0,
        WorkspaceAccess::Read => 1,
        WorkspaceAccess::Write => 2,
    };
    if rank(n.workspace) > rank(o.workspace) {
        out.push(if n.workspace == WorkspaceAccess::Write { "writing files in your workspace" } else { "reading files in your workspace" }.to_string());
    }
    // A server's command lives under the plugin's own folder, which differs
    // between the installed copy and the new one: compare it relative to it.
    let shape = |b: &Bundle, t: &Transport| match t {
        Transport::Stdio { command, args, env, cwd } => {
            let root = b.root.to_string_lossy();
            let cwd = cwd.strip_prefix(&b.root).map(|p| p.to_path_buf()).unwrap_or_else(|_| cwd.clone());
            format!("{} {:?} {:?} {:?}", command.replace(root.as_ref(), "<root>"), args, env.keys().collect::<Vec<_>>(), cwd)
        }
        Transport::Http { url, headers } | Transport::Sse { url, headers } => format!("{url} {headers:?}"),
    };
    for server in &new.mcp_servers {
        match old.mcp_servers.iter().find(|s| s.name == server.name) {
            None => out.push(format!("a new MCP server, {}", server.name)),
            Some(before) if shape(old, &before.transport) != shape(new, &server.transport) => out.push(format!("a changed MCP server, {}", server.name)),
            Some(_) if files_changed && matches!(server.transport, Transport::Stdio { .. }) => {
                out.push(format!("new files for its MCP server {}, which runs outside the sandbox", server.name));
            }
            Some(_) => {}
        }
    }
    let origins = |b: &Bundle| {
        let mut all: Vec<String> = b.contributes.panels.iter().flat_map(|p| p.connect_domains.iter().chain(&p.resource_domains).cloned()).collect();
        if let Some(page) = &b.contributes.settings_page {
            all.extend(page.connect_domains.iter().chain(&page.resource_domains).cloned());
        }
        all
    };
    let had = origins(old);
    let mut seen = Vec::new();
    for origin in origins(new).into_iter().filter(|o| !had.contains(o)) {
        if !seen.contains(&origin) {
            out.push(format!("a page that reaches {origin}"));
            seen.push(origin);
        }
    }
    if new.code.is_some() && old.code.is_none() {
        out.push("running its own code".to_string());
    }
    out
}
