//! Configuring MCP servers: shared by the Settings API (`/api/mcp`) and by
//! the `mcp` tool's `servers`, `save` and `remove` actions. The tool never
//! writes `mcp.json` itself: `save` and `remove` become a card the user
//! confirms ([`appv3_agent::confirm`]), and [`apply`] runs on the server
//! once they choose Apply.
//!
//! The agent never reads a secret: every view it gets masks `env` and
//! `headers` values and OAuth client credentials. A `${NAME}` reference is
//! not a secret, so it shows as written.

use crate::config::{self as cfgmod, OAuthConfig, ServerConfig};
use crate::{McpManager, ServerState, ServerStatus};
use appv3_agent::confirm::Proposal;
use indexmap::IndexMap;
use serde_json::{json, Value};
use std::hash::{Hash, Hasher};
use std::time::Duration;

/// Stands for a stored value the reader may not see.
pub const MASK: &str = "********";
pub const SAVE_CHANGE: &str = "mcp_save";
pub const REMOVE_CHANGE: &str = "mcp_remove";
/// How long `apply` waits for a saved server to become ready.
const START_WAIT: Duration = Duration::from_secs(15);
const MAX_TOOL_NAMES: usize = 20;

// ── secrets in config ───────────────────────────────────────────────────────

fn whole_ref_re() -> &'static regex::Regex {
    static RE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| regex::Regex::new(r"^\$\{[A-Za-z_][A-Za-z0-9_]*\}$").unwrap());
    &RE
}

fn oauth_env_key(name: &str, field: &str) -> String {
    cfgmod::secret_name(name, field)
}

/// Store a connector's API key as a named secret in `credentials.yaml` and
/// return the `${NAME}` reference a header uses in its place.
pub fn store_api_key(name: &str, key: &str) -> std::io::Result<String> {
    let env_key = oauth_env_key(name, "API_KEY");
    save_env_values(&[(env_key.clone(), key.to_string())])?;
    Ok(format!("${{{env_key}}}"))
}

/// Store MCP client secrets as named secrets in `credentials.yaml`;
/// `mcp.json` keeps only the `${NAME}` references.
fn save_env_values(values: &[(String, String)]) -> std::io::Result<()> {
    if values.is_empty() {
        return Ok(());
    }
    let values = values.to_vec();
    appv3_core::credentials::update(move |f| {
        for (k, v) in values {
            f.secrets.insert(k, v);
        }
    })?;
    Ok(())
}

/// Move literal OAuth client credentials out of `mcp.json` into
/// `credentials.yaml` (`_store_oauth_secrets`).
pub fn store_oauth_secrets(name: &str, cfg: ServerConfig) -> std::io::Result<ServerConfig> {
    let ServerConfig::Http { url, headers, oauth: Some(o), enabled, timeout, kind } = cfg else { return Ok(cfg) };
    let re = whole_ref_re();
    let mut env = vec![];
    let mut client_id = o.client_id.clone();
    let mut client_secret = o.client_secret.clone();
    if let Some(id) = client_id.clone().filter(|v| !v.is_empty() && v != MASK && !re.is_match(v)) {
        let key = oauth_env_key(name, "CLIENT_ID");
        env.push((key.clone(), id));
        client_id = Some(format!("${{{key}}}"));
    }
    if let Some(sec) = client_secret.clone().filter(|v| !v.is_empty() && v != MASK && !re.is_match(v)) {
        let key = oauth_env_key(name, "CLIENT_SECRET");
        env.push((key.clone(), sec));
        client_secret = Some(format!("${{{key}}}"));
    }
    save_env_values(&env)?;
    Ok(ServerConfig::Http { url, headers, oauth: Some(OAuthConfig { client_id, client_secret }), enabled, timeout, kind })
}

fn keep_masked(new: IndexMap<String, String>, old: &IndexMap<String, String>) -> IndexMap<String, String> {
    new.into_iter().map(|(k, v)| if v == MASK && old.contains_key(&k) { (k.clone(), old[&k].clone()) } else { (k, v) }).collect()
}

/// Put the stored values back where `new` carries [`MASK`] for them
/// (`_merge_masked_http_headers` + `_merge_masked_oauth`, and `env`).
pub fn merge_masked(new: ServerConfig, existing: Option<&ServerConfig>) -> ServerConfig {
    match (new, existing) {
        (ServerConfig::Http { url, headers, oauth, enabled, timeout, kind }, Some(ServerConfig::Http { headers: old_h, oauth: old_o, .. })) => {
            let oauth = match (oauth, old_o) {
                (Some(n), Some(o)) => Some(OAuthConfig {
                    client_id: if n.client_id.as_deref() == Some(MASK) { o.client_id.clone() } else { n.client_id },
                    client_secret: if n.client_secret.as_deref() == Some(MASK) { o.client_secret.clone() } else { n.client_secret },
                }),
                (n, _) => n,
            };
            ServerConfig::Http { url, headers: keep_masked(headers, old_h), oauth, enabled, timeout, kind }
        }
        (ServerConfig::Stdio { command, args, env, enabled, timeout, cwd }, Some(ServerConfig::Stdio { env: old_env, .. })) => {
            ServerConfig::Stdio { command, args, env: keep_masked(env, old_env), enabled, timeout, cwd }
        }
        (new, _) => new,
    }
}

fn has_mask(cfg: &ServerConfig) -> bool {
    match cfg {
        ServerConfig::Stdio { env, .. } => env.values().any(|v| v == MASK),
        ServerConfig::Http { headers, oauth, .. } => {
            headers.values().any(|v| v == MASK) || oauth.as_ref().is_some_and(|o| o.client_id.as_deref() == Some(MASK) || o.client_secret.as_deref() == Some(MASK))
        }
    }
}

fn mask_value(v: &str) -> String {
    if whole_ref_re().is_match(v) && !cfgmod::is_stored_secret_ref(v) {
        v.to_string()
    } else {
        MASK.to_string()
    }
}

pub(crate) fn mask_map(m: &IndexMap<String, String>) -> Value {
    Value::Object(m.iter().map(|(k, v)| (k.clone(), json!(mask_value(v)))).collect())
}

/// A server's config as the agent may see it: `env` and `headers` values
/// and OAuth credentials masked, `${NAME}` references kept.
pub fn agent_view(cfg: &ServerConfig) -> Value {
    let mut v = match cfg {
        ServerConfig::Stdio { command, args, env, enabled, .. } => json!({"transport": "stdio", "command": command, "args": args, "env": mask_map(env), "enabled": enabled}),
        ServerConfig::Http { url, headers, oauth, enabled, .. } => {
            let oauth = oauth.as_ref().map(|o| {
                let m = |s: &Option<String>| s.as_deref().filter(|s| !s.is_empty()).map(mask_value);
                json!({"client_id": m(&o.client_id), "client_secret": m(&o.client_secret)})
            });
            json!({"transport": "http", "url": url, "headers": mask_map(headers), "oauth": oauth, "enabled": enabled})
        }
    };
    if let Some(t) = cfg.timeout() {
        v["timeout"] = json!(t);
    }
    if let Some(dir) = cfg.cwd() {
        v["cwd"] = json!(dir.display().to_string());
    }
    v
}

/// Validate one server entry exactly as `mcp.json` is validated.
pub fn parse_entry(name: &str, entry: &Value) -> Result<ServerConfig, String> {
    cfgmod::validate_server_name(name)?;
    if !entry.is_object() {
        return Err("config must be a JSON object: {\"command\": …} for stdio or {\"url\": …} for http.".into());
    }
    let mut cfg = cfgmod::parse_config(&json!({"servers": {name: entry}})).map_err(|e| e.replace("for MCPConfig", "for this server config"))?;
    cfg.servers.shift_remove(name).ok_or_else(|| "config is empty.".into())
}

/// A fingerprint of `name`'s stored entry (`"absent"` without one), so a
/// confirmed change applies only to the entry the card described.
fn fingerprint(cfg: Option<&ServerConfig>) -> String {
    match cfg {
        None => "absent".into(),
        Some(c) => {
            let mut h = std::hash::DefaultHasher::new();
            c.dump().to_string().hash(&mut h);
            format!("{:016x}", h.finish())
        }
    }
}

// ── the agent's views and proposals ─────────────────────────────────────────

fn state_line(st: &ServerStatus) -> String {
    let state = if !st.enabled { "disabled" } else { st.state.as_str() };
    let origin = st.plugin.as_deref().map(|p| format!(", from plugin {p}")).unwrap_or_default();
    let mut line = format!("- {} ({}, {state}{origin})", st.name, st.transport);
    if let Some(e) = st.error.as_deref().filter(|e| !e.is_empty()) {
        line.push_str(&format!(" — error: {e}"));
    }
    if st.state == ServerState::AuthRequired {
        line.push_str(" — needs sign-in: the human connects it in Settings → Connectors");
    }
    if !st.tool_names.is_empty() {
        let shown: Vec<&str> = st.tool_names.iter().take(MAX_TOOL_NAMES).map(String::as_str).collect();
        let more = st.tool_names.len().saturating_sub(MAX_TOOL_NAMES);
        line.push_str(&format!(" — {} tools: {}{}", st.tool_names.len(), shown.join(", "), if more > 0 { format!(", … {more} more") } else { String::new() }));
    }
    line
}

/// What `mcp(action='servers')` lists: its `status` argument. `active` is
/// every enabled server whatever its state (ready, starting, failing,
/// waiting for sign-in or approval), `disabled` the ones turned off, and
/// `available` the gallery's connectors not added yet. Without `status`
/// it lists the added servers, and the gallery shrinks to one line.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ServersView {
    pub active: bool,
    pub disabled: bool,
    pub available: bool,
}

impl Default for ServersView {
    fn default() -> Self {
        Self { active: true, disabled: true, available: false }
    }
}

impl ServersView {
    pub const STATUSES: [&'static str; 3] = ["active", "disabled", "available"];

    /// The view a `status` argument asks for: a list of [`Self::STATUSES`],
    /// or one of them as a string (also comma-separated, or a JSON-encoded
    /// list). Missing, null or empty means the default.
    pub fn parse(v: Option<&Value>) -> Result<Self, String> {
        let bad = |what: &str| format!("status {what}: use a list of 'active', 'disabled' and 'available', e.g. status=['active', 'available'].");
        let words: Vec<String> = match v {
            None | Some(Value::Null) => vec![],
            Some(Value::String(s)) => match serde_json::from_str::<Value>(s.trim()) {
                Ok(Value::Array(items)) => return Self::parse(Some(&Value::Array(items))),
                _ => s.split(',').map(|w| w.trim().to_string()).filter(|w| !w.is_empty()).collect(),
            },
            Some(Value::Array(items)) => items.iter().map(|i| i.as_str().map(|s| s.trim().to_string()).ok_or_else(|| bad("must hold strings"))).collect::<Result<_, _>>()?,
            Some(_) => return Err(bad("must be a list")),
        };
        if words.is_empty() {
            return Ok(Self::default());
        }
        let mut view = Self { active: false, disabled: false, available: false };
        for w in &words {
            match w.to_lowercase().as_str() {
                "active" => view.active = true,
                "disabled" => view.disabled = true,
                "available" => view.available = true,
                _ => return Err(bad(&format!("has an unknown value '{w}'"))),
            }
        }
        Ok(view)
    }

    fn shows(&self, st: &ServerStatus) -> bool {
        if st.enabled {
            self.active
        } else {
            self.disabled
        }
    }

    /// Whether it lists any added server.
    pub fn added(&self) -> bool {
        self.active || self.disabled
    }
}

/// `mcp(action='servers')`: the configured servers `view` asks for, their
/// state and their config with secrets masked, then the servers plugins
/// provide (the user manages those in Settings → Plugins). Empty when
/// `view` lists no added server.
pub fn servers_text(m: &McpManager, view: ServersView) -> String {
    if !view.added() {
        return String::new();
    }
    servers_list_text(m, cfgmod::load_config(), view)
}

// ── the gallery, for the agent ──────────────────────────────────────────────

/// How a gallery connector signs in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GalleryAuth {
    None,
    OAuth,
    Key,
}

/// A ready-made connector from the gallery, for the agent to suggest.
#[derive(Clone, Debug)]
pub struct GalleryHint {
    pub id: String,
    pub name: String,
    pub url: String,
    pub auth: GalleryAuth,
}

type GallerySource = Box<dyn Fn() -> Vec<GalleryHint> + Send + Sync>;

fn gallery_source() -> &'static std::sync::OnceLock<GallerySource> {
    static S: std::sync::OnceLock<GallerySource> = std::sync::OnceLock::new();
    &S
}

/// Where `action='servers'` reads the gallery from (the API server's last
/// good list). Set once at startup.
pub fn set_gallery_source(f: impl Fn() -> Vec<GalleryHint> + Send + Sync + 'static) {
    let _ = gallery_source().set(Box::new(f));
}

fn same_address(a: &str, b: &str) -> bool {
    a.trim().trim_end_matches('/').eq_ignore_ascii_case(b.trim().trim_end_matches('/'))
}

/// What `mcp(action='servers')` says about the gallery's connectors not
/// added yet: each and how to add it when `view` asks for `available`,
/// else one line counting them (nothing when none is left).
pub fn gallery_text(view: ServersView) -> Option<String> {
    let hints = gallery_source().get().map(|f| f()).unwrap_or_default();
    gallery_text_from(&hints, cfgmod::load_config().ok().as_ref(), view.available)
}

fn gallery_text_from(hints: &[GalleryHint], cfg: Option<&cfgmod::McpConfig>, full: bool) -> Option<String> {
    let configured = |url: &str| cfg.is_some_and(|c| c.servers.values().any(|sc| matches!(sc, ServerConfig::Http { url: u, .. } if same_address(u, url))));
    let left: Vec<&GalleryHint> = hints.iter().filter(|h| !configured(&h.url)).collect();
    if !full {
        let n = left.len();
        let (is, it) = if n == 1 { ("is", "it") } else { ("are", "them") };
        return (n > 0).then(|| format!("{n} ready-made connector{} {is} not added yet (Settings → Connectors shows {it} too): list {it} with status=['available'].", plural(n)));
    }
    if left.is_empty() {
        return Some(if hints.is_empty() { "No ready-made connectors are available.".into() } else { "Every ready-made connector is already added.".into() });
    }
    let lines: Vec<String> = left
        .into_iter()
        .map(|h| {
            let how = match h.auth {
                GalleryAuth::None => format!("free, no account: add it with action='save', server='{}', config={{\"url\": \"{}\"}}", h.id, h.url),
                GalleryAuth::OAuth => {
                    format!("signs in with the human's account: add it with action='save', server='{}', config={{\"url\": \"{}\"}}, then the human signs in", h.id, h.url)
                }
                GalleryAuth::Key => "needs the human's key: the human turns it on in Settings → Connectors".to_string(),
            };
            format!("- {} ({}) — {how}", h.name, h.id)
        })
        .collect();
    Some(format!("Ready-made connectors the human can turn on (Settings → Connectors shows them too):\n{}", lines.join("\n")))
}

fn plural(n: usize) -> &'static str {
    if n == 1 {
        ""
    } else {
        "s"
    }
}

/// [`servers_text`] for a loaded `mcp.json`.
fn servers_list_text(m: &McpManager, cfg: Result<cfgmod::McpConfig, String>, view: ServersView) -> String {
    let all_plugin_servers = m.plugin_servers();
    let plugin_servers: Vec<_> = all_plugin_servers.iter().filter(|(st, _)| view.shows(st)).collect();
    let mut lines = match cfg {
        Err(e) => vec![format!("mcp.json is invalid, so no server runs from it: {e}")],
        Ok(cfg) if cfg.servers.is_empty() && all_plugin_servers.is_empty() => return "No MCP servers are configured. Add one with action='save'.".into(),
        Ok(cfg) if cfg.servers.is_empty() => vec!["No MCP servers are configured in mcp.json. Add one with action='save'.".to_string()],
        Ok(cfg) => {
            let mut shown = vec![];
            for (name, sc) in &cfg.servers {
                let st = m.get_status(name).unwrap_or_else(|| ServerStatus {
                    name: name.clone(),
                    transport: sc.transport().into(),
                    enabled: sc.enabled(),
                    state: ServerState::Stopped,
                    error: None,
                    tool_names: vec![],
                    started_at: None,
                    plugin: None,
                    project: None,
                });
                if view.shows(&st) {
                    shown.push(state_line(&st));
                    shown.push(format!("  config: {}", agent_view(sc)));
                }
            }
            if shown.is_empty() {
                vec![format!("No {} MCP servers in mcp.json.", if view.active { "enabled" } else { "disabled" })]
            } else {
                std::iter::once("MCP servers (secrets show as ********; send them back unchanged to keep them):".to_string()).chain(shown).collect()
            }
        }
    };
    if !plugin_servers.is_empty() {
        lines.push("Servers from plugins (read-only: save and remove do not apply to them; the human manages them in Settings → Plugins):".to_string());
        for (st, sc) in plugin_servers {
            lines.push(state_line(st));
            lines.push(format!("  config: {}", agent_view(sc)));
        }
    }
    lines.join("\n")
}

fn clip(s: &str, max: usize) -> String {
    match s.char_indices().nth(max) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

/// What `mcp(action='servers')` adds in `workspace`: its project's servers
/// `view` asks for (named as the agent knows them), or why its
/// `.agents/mcp.json` is unusable. Empty when there is nothing to say.
pub fn project_servers_text(m: &McpManager, workspace: &str, view: ServersView) -> String {
    let mut lines = vec![];
    if !view.added() {
        return String::new();
    }
    if let Some(e) = m.project_error(workspace) {
        lines.push(format!("This project's .agents/mcp.json is invalid, so none of its servers run: {e}"));
    }
    let servers: Vec<_> = m.project_servers(workspace).into_iter().filter(|(st, _)| view.shows(st)).collect();
    if !servers.is_empty() {
        lines.push(
            "Servers from this project's .agents/mcp.json (this workspace only; each runs once the human approves it, and save and remove do not apply: edit the file):"
                .to_string(),
        );
        for (mut st, sc) in servers {
            if let Some(p) = &st.project {
                st.name = p.name.clone();
            }
            lines.push(state_line(&st));
            lines.push(format!("  config: {}", agent_view(&sc)));
        }
    }
    lines.join("\n")
}

fn keys(m: &IndexMap<String, String>) -> String {
    m.keys().map(|k| format!("`{k}`")).collect::<Vec<_>>().join(", ")
}

pub(crate) fn describe(cfg: &ServerConfig) -> String {
    match cfg {
        ServerConfig::Stdio { command, args, env, .. } => {
            let line = std::iter::once(command.as_str()).chain(args.iter().map(String::as_str)).collect::<Vec<_>>().join(" ");
            let env = if env.is_empty() { String::new() } else { format!(" with environment variables {}", keys(env)) };
            format!("runs `{}` on this computer{env}", clip(&line, 300).replace('`', "'"))
        }
        ServerConfig::Http { url, headers, oauth, .. } => {
            let hdr = if headers.is_empty() { String::new() } else { format!(" with headers {}", keys(headers)) };
            let oauth = if oauth.is_some() { ", signing in with OAuth" } else { "" };
            format!("connects to `{}`{hdr}{oauth}", clip(url, 300).replace('`', "'"))
        }
    }
}

/// The card for `mcp(action='save')`: add `name`, or replace its entry.
pub fn propose_save(name: &str, entry: &Value) -> Result<Proposal, String> {
    let sc = parse_entry(name, entry)?;
    let cfg = cfgmod::load_config().map_err(|e| format!("mcp.json is invalid, so it cannot be changed from chat: {e}"))?;
    let existing = cfg.servers.get(name);
    if existing.is_none() && has_mask(&sc) {
        return Err(format!("'{MASK}' stands for a stored value, and '{name}' has none. Leave the value out; the human enters secrets in Settings → Connectors."));
    }
    let merged = merge_masked(sc.clone(), existing);
    if has_mask(&merged) {
        return Err(format!("'{MASK}' stands for a stored value, but '{name}' has no stored value under that key."));
    }
    if existing.is_some_and(|e| *e == merged) {
        return Err(format!("No change: '{name}' is already configured like that."));
    }
    let verb = if existing.is_some() { "Update" } else { "Add" };
    let mut q = format!("{verb} MCP server **{name}**: {}.", describe(&merged));
    q.push_str(if merged.enabled() { " It starts now and runs in every later session." } else { " It is saved disabled and does not start." });
    let apply = if merged.enabled() { "Save it to mcp.json and start it." } else { "Save it to mcp.json." };
    Ok(Proposal { question: q, apply: apply.into(), change: json!({"type": SAVE_CHANGE, "name": name, "config": entry, "before": fingerprint(existing)}) })
}

/// The card for `mcp(action='remove')`.
pub fn propose_remove(name: &str) -> Result<Proposal, String> {
    let cfg = cfgmod::load_config().map_err(|e| format!("mcp.json is invalid, so it cannot be changed from chat: {e}"))?;
    let Some(existing) = cfg.servers.get(name) else {
        let names: Vec<&str> = cfg.servers.keys().map(String::as_str).collect();
        return Err(format!("MCP server '{name}' is not configured. Servers: {}.", if names.is_empty() { "none".to_string() } else { names.join(", ") }));
    };
    Ok(Proposal {
        question: format!("Remove MCP server **{name}** (it {}). It stops now.", describe(existing)),
        apply: "Remove it from mcp.json and stop it.".into(),
        change: json!({"type": REMOVE_CHANGE, "name": name, "before": fingerprint(Some(existing))}),
    })
}

/// What the agent reads about a server after a change.
pub fn status_sentence(st: &ServerStatus) -> String {
    let n = &st.name;
    match st.state {
        _ if !st.enabled => format!("MCP server '{n}' is saved, disabled."),
        ServerState::Ready => {
            let shown: Vec<&str> = st.tool_names.iter().take(MAX_TOOL_NAMES).map(String::as_str).collect();
            format!(
                "MCP server '{n}' is ready with {} tool{}{}. Find them with mcp(action='search', server='{n}').",
                st.tool_names.len(),
                if st.tool_names.len() == 1 { "" } else { "s" },
                if shown.is_empty() { String::new() } else { format!(": {}", shown.join(", ")) }
            )
        }
        ServerState::AuthRequired => {
            format!("MCP server '{n}' is saved but needs sign-in: ask the human to open Settings → Connectors and click Sign in on '{n}'. Its tools appear once they have.")
        }
        ServerState::Error => format!(
            "MCP server '{n}' is saved but failed to start: {}. Fix it with action='save', or remove it.",
            st.error.as_deref().filter(|e| !e.is_empty()).unwrap_or("unknown error")
        ),
        s => format!("MCP server '{n}' is saved and still {s}; check it with action='servers'."),
    }
}

/// Apply a confirmed `mcp_save` / `mcp_remove` change on `m`, if the entry
/// is still the one the card described.
pub async fn apply(m: &McpManager, change: &Value) -> Result<String, String> {
    let name = change["name"].as_str().unwrap_or_default().to_string();
    if let Some(plugin) = m.plugin_of(&name) {
        return Err(crate::plugin::managed_by_plugin_message(&name, &plugin));
    }
    let mut cfg = cfgmod::load_config().map_err(|e| format!("mcp.json is invalid: {e}"))?;
    if change["before"].as_str() != Some(fingerprint(cfg.servers.get(&name)).as_str()) {
        return Err(format!("MCP server '{name}' changed since this was proposed. Check it with action='servers' and propose again."));
    }
    match change["type"].as_str() {
        Some(SAVE_CHANGE) => {
            let sc = parse_entry(&name, &change["config"])?;
            let sc = merge_masked(sc, cfg.servers.get(&name));
            let sc = store_oauth_secrets(&name, sc).map_err(|e| e.to_string())?;
            cfg.servers.insert(name.clone(), sc);
            cfgmod::save_config(&cfg)?;
            let st = m.restart_server(&name, START_WAIT).await.map_err(|e| format!("it was saved but could not start: {e}"))?;
            tracing::info!("mcp_server_saved_from_chat server={} state={}", name, st.state);
            Ok(status_sentence(&st))
        }
        Some(REMOVE_CHANGE) => {
            cfg.servers.shift_remove(&name);
            cfgmod::save_config(&cfg)?;
            m.remove_runner(&name).await;
            tracing::info!("mcp_server_removed_from_chat server={}", name);
            Ok(format!("MCP server '{name}' is removed and stopped."))
        }
        other => Err(format!("unknown MCP change '{}'.", other.unwrap_or(""))),
    }
}

#[cfg(test)]
mod tests;
