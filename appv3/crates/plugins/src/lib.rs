//! Plugin bundles: a folder with a manifest that adds skills, MCP servers,
//! and (in `dev.openagentd/`) QuickJS code to the server.
//!
//! The folder follows Agent Plugins 1.0 (`plugin.json`, `skills/`,
//! `mcp.json`). Everything specific to this server lives under the
//! `dev.openagentd` extension namespace: the manifest's
//! `extensions["dev.openagentd"]` object and the `dev.openagentd/` folder.
//!
//! The crate is pure. [`discover`] lists candidate folders and [`load`]
//! validates one into a [`Bundle`]; both only read files. Nothing here
//! starts a process or opens a socket, and the one write is
//! [`set_enabled`], which updates `plugins.json`. Every path a bundle
//! supplies (manifest, MCP files, `SKILL.md`, code, `./` commands and
//! working directories) must resolve inside the bundle's canonical root;
//! a manifest that does not is rejected, anything else is skipped with a
//! warning in [`Bundle::warnings`].
#![forbid(unsafe_code)]

mod agents;
mod asks;
mod contributes;
mod find;
mod fingerprint;
mod loader;
mod manifest;
mod mcp;
mod permissions;
mod remote;
pub mod settings;
mod skills;
mod state;
mod util;

#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::path::PathBuf;

pub use asks::new_asks;
pub use contributes::{check_settings_schema, Command, Contributes, Keybinding, Panel, PanelPlacement, SettingsPage, StatusItem, ThemeFile};
pub use find::discover;
pub use loader::{data_dir_name, load};
pub use state::{disabled, set_enabled, STATE_FILE};

/// The extension namespace: the manifest `extensions` key and the folder.
pub const NAMESPACE: &str = "dev.openagentd";

/// The highest plugin API this server implements: `extensions["dev.openagentd"].api`.
/// A plugin that asks for a newer one is refused with a message saying so;
/// `openagentd.d.ts` and `openagentd.d.luau` export the same number as `API_VERSION`.
pub const PLUGIN_API: u32 = 2;

/// The oldest plugin API still loaded. The window is the current API and the
/// one before it: when `PLUGIN_API` goes up, this follows one minor release
/// later, and a plugin for an older API is refused with a message saying so.
pub const PLUGIN_API_OLDEST: u32 = 1;

/// The app version plugins are checked against (`engines.openagentd`). Every
/// crate in the workspace carries the release version.
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");

/// What a bundle's code may do, from
/// `extensions["dev.openagentd"].permissions`. The default allows nothing
/// beyond reading the bundle's own files and writing its data folder.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Permissions {
    /// Hosts `fetch` may reach.
    pub net: Net,
    /// May open a local listening port (an OAuth callback).
    pub listen: bool,
    /// More folders the code may read and write (absolute paths).
    pub fs: Vec<PathBuf>,
    /// Commands, by bare name, the code may run.
    pub subprocess: Vec<String>,
    /// Environment variables the code may read.
    pub env: Vec<String>,
    /// The calling session's workspace, reached by a tool's `ctx.files`.
    pub workspace: WorkspaceAccess,
    /// Providers whose saved key or sign-in the code may read (`credentials.get`).
    pub credentials: Vec<String>,
}

/// How far a bundle's tools reach into the workspace of the session calling them.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum WorkspaceAccess {
    /// No workspace access (the default).
    #[default]
    None,
    /// `ctx.files.read` / `exists`.
    Read,
    /// Also `ctx.files.write`.
    Write,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum Net {
    /// No network access (the default).
    #[default]
    None,
    /// Only these hosts; `*.example.com` also matches subdomains.
    Hosts(Vec<String>),
    /// Any host (`"net": true`).
    Any,
}

/// The `$schema` value of an Agent Plugins 1.0 `plugin.json`.
pub const PLUGIN_SCHEMA: &str = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json";

/// The `$schema` value of an Agent Plugins 1.0 `mcp.json`.
pub const MCP_SCHEMA: &str = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json";

/// A validated plugin folder: what [`load`] returns.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bundle {
    /// The canonical bundle root (`dunce::canonicalize`).
    pub root: PathBuf,
    /// The manifest `name`.
    pub name: String,
    pub version: Option<String>,
    pub description: Option<String>,
    /// The bundle's persistent data folder: `data_root.join(data_dir_name(&name))`.
    /// [`load`] does not create it.
    pub data_dir: PathBuf,
    pub skills: Vec<Skill>,
    /// The profiles in `agents/*.md`, by file name.
    pub agents: Vec<Agent>,
    pub mcp_servers: Vec<McpServer>,
    /// The canonical `dev.openagentd/plugin.ts`, `plugin.js`, or `plugin.luau`,
    /// when one exists inside the root.
    pub code: Option<PathBuf>,
    /// From `extensions["dev.openagentd"].permissions`; the default (nothing
    /// allowed) when absent or invalid.
    pub permissions: Permissions,
    /// The plugin API version the manifest declares (1 when absent).
    pub api: u32,
    /// What the plugin adds to the app's UI, from
    /// `extensions["dev.openagentd"].contributes`.
    pub contributes: Contributes,
    /// Non-fatal problems, each starting with the file they concern, e.g.
    /// `plugin.json: unknown field 'commands' ignored`.
    pub warnings: Vec<String>,
    /// Changes when a file that defines the bundle changes: the manifest,
    /// every MCP file and `SKILL.md` that was read, and everything under
    /// `dev.openagentd/` (except `node_modules` and `.git`). Computed from
    /// each file's relative path, length, and modification time.
    pub fingerprint: u64,
}

/// One agent profile: a markdown file in `agents/`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Agent {
    /// The profile's `name:`, else the file name without `.md`.
    pub name: String,
    /// The canonical file, inside the bundle root.
    pub file: PathBuf,
}

/// One skill: a folder holding a `SKILL.md`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skill {
    /// The folder name. A different `name:` in the frontmatter only warns.
    pub name: String,
    /// The canonical skill folder, inside the bundle root.
    pub dir: PathBuf,
    /// From the `SKILL.md` frontmatter; never empty.
    pub description: String,
}

/// One MCP server a bundle declares.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpServer {
    /// The key in `mcpServers`.
    pub name: String,
    pub transport: Transport,
}

/// How to reach an MCP server, with every placeholder already expanded.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Transport {
    /// A local process.
    ///
    /// `command` is the absolute path for a `./` command (always inside the
    /// root), else the bare name as written. `env` is the configured
    /// environment (placeholders expanded) overlaid with `PLUGIN_ROOT` and
    /// `PLUGIN_DATA`. `cwd` is the plugin root when not configured.
    Stdio { command: String, args: Vec<String>, env: BTreeMap<String, String>, cwd: PathBuf },
    /// A remote `"streamable-http"` server. The URL is absolute `http(s)`,
    /// without user information or a fragment, and plain `http` only for
    /// loopback.
    Http { url: String, headers: BTreeMap<String, String> },
    /// A remote `"sse"` server (the legacy HTTP+SSE transport); the same
    /// fields and checks as [`Transport::Http`].
    Sse { url: String, headers: BTreeMap<String, String> },
}
