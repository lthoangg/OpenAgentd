//! The `agentd` command tree.
//!
//! Bare `agentd` prints help; the name is kept for a future TUI. The
//! top-level help lists the commands in groups (`GROUPS`), drawn from the
//! tree itself so a new command cannot go missing from it.

use clap::builder::styling::{AnsiColor, Effects, Styles};
use clap::builder::PossibleValuesParser;
use clap::{Args, CommandFactory, FromArgMatches, Parser, Subcommand, ValueEnum};
use std::path::PathBuf;

pub mod manage;

/// Top-level help groups, in order. Every visible command is in one.
const GROUPS: &[(&str, &[&str])] = &[
    ("Server", &["server"]),
    ("Agents", &["run", "sessions", "models", "auth", "credentials"]),
    ("Setup", &["doctor", "config", "mcp", "schedule", "workspace", "plugin", "lsp", "remote", "transfer"]),
    ("Maintenance", &["cleanup", "upgrade", "completions"]),
];

fn styles() -> Styles {
    Styles::styled()
        .header(AnsiColor::BrightWhite.on_default() | Effects::BOLD)
        .usage(AnsiColor::BrightWhite.on_default() | Effects::BOLD)
        .literal(AnsiColor::Cyan.on_default() | Effects::BOLD)
        .placeholder(AnsiColor::BrightBlack.on_default())
        .error(AnsiColor::Red.on_default() | Effects::BOLD)
        .valid(AnsiColor::Green.on_default())
        .invalid(AnsiColor::Yellow.on_default())
}

/// The commands of `cmd`, grouped per `GROUPS`, as help text.
fn grouped_commands(cmd: &clap::Command) -> String {
    let styles = styles();
    let (header, literal) = (styles.get_header(), styles.get_literal());
    let visible: Vec<&clap::Command> = cmd.get_subcommands().filter(|c| !c.is_hide_set() && c.get_name() != "help").collect();
    let width = visible.iter().map(|c| c.get_name().len()).max().unwrap_or(0);
    let mut out = String::new();
    for (title, names) in GROUPS {
        out += &format!("{header}{title}:{header:#}\n");
        for name in *names {
            let Some(c) = visible.iter().find(|c| c.get_name() == *name) else { continue };
            let about = c.get_about().map(|a| a.to_string()).unwrap_or_default();
            let aliases: Vec<&str> = c.get_visible_aliases().collect();
            let alias = if aliases.is_empty() { String::new() } else { format!(" [alias: {}]", aliases.join(", ")) };
            out += &format!("  {literal}{name}{literal:#}{}  {about}{alias}\n", " ".repeat(width - name.len()));
        }
        out += "\n";
    }
    out
}

/// The command tree with the house styles and the grouped top-level help.
pub fn command() -> clap::Command {
    let cmd = Cli::command().styles(styles());
    let groups = grouped_commands(&cmd);
    let header = styles().get_header().to_owned();
    cmd.help_template(format!("{{about-with-newline}}\n{{usage-heading}} {{usage}}\n\n{groups}{header}Options:{header:#}\n{{options}}{{after-help}}"))
}

/// Parse the process arguments (exits on `--help`, `--version`, errors).
pub fn parse() -> Cli {
    let matches = command().get_matches();
    Cli::from_arg_matches(&matches).unwrap_or_else(|e| e.exit())
}

const EXAMPLES: &str = "\
Examples:
  agentd server start                          Start the background server
  agentd server start --public --key --qr      Serve phones on the LAN and show a QR code to scan
  agentd server start --cloud                  Start, then sign in so your phone reaches it from anywhere
  agentd server status                         Check the background server
  agentd run 'Summarize this repo'             Run one agent turn in this folder
  git diff | agentd run 'Review this change'   Send piped text with the prompt
  agentd auth copilot                          Log in to an OAuth provider";

#[derive(Debug, Parser)]
#[command(name = "agentd", version = concat!("v", env!("CARGO_PKG_VERSION")), about = "OpenAgentd — local-first coding agent", after_help = EXAMPLES)]
pub struct Cli {
    #[command(subcommand)]
    pub command: Option<Command>,
}

#[derive(Debug, Subcommand)]
pub enum Command {
    /// Start, stop, and inspect the API server
    #[command(subcommand)]
    Server(ServerCmd),
    /// Run one agent turn in a workspace and print the reply
    Run(RunArgs),
    /// List, search, show, export, rename, pin, and delete sessions (only `rm` needs the server)
    #[command(subcommand)]
    Sessions(manage::SessionsCmd),
    /// List the models `agentd run --model` accepts
    Models(manage::ModelsArgs),
    /// Log in to or out of OAuth model providers
    Auth(AuthArgs),
    /// List stored provider credentials or import keys from a dotenv file
    #[command(subcommand)]
    Credentials(CredentialsCmd),
    /// Check the configuration and report problems
    Doctor {
        /// Print the checks as JSON
        #[arg(long)]
        json: bool,
    },
    /// Show where the configuration lives, or open a config file in $EDITOR
    #[command(subcommand)]
    Config(manage::ConfigCmd),
    /// List, add, remove, and restart MCP servers (needs the server)
    #[command(subcommand, after_help = manage::MCP_EXAMPLES)]
    Mcp(manage::McpCmd),
    /// List, pause, resume, run, and delete scheduled tasks (needs the server)
    #[command(subcommand, name = "schedule", alias = "schedules")]
    Schedule(manage::ScheduleCmd),
    /// List, add, hide, and relocate the sidebar's workspaces (needs the server)
    #[command(subcommand, name = "workspace", alias = "workspaces")]
    Workspace(manage::WorkspaceCmd),
    /// Print a shell completion script
    Completions(manage::CompletionsArgs),
    /// Remove old sessions and generated files (dry run by default)
    Cleanup(CleanupArgs),
    /// Import or export agent configuration
    #[command(subcommand)]
    Transfer(TransferCmd),
    /// Inspect or install managed language servers
    #[command(subcommand)]
    Lsp(LspCmd),
    /// Install, remove, list, and check plugins
    #[command(subcommand, after_help = PLUGIN_EXAMPLES)]
    Plugin(PluginCmd),
    /// Update agentd to the latest release
    #[command(visible_alias = "update")]
    Upgrade(UpgradeArgs),
    /// Remote control: sign this computer in to your OpenAgentd account (optional)
    // `agentd cloud` is the name it had: kept as a hidden alias so old docs
    // and scripts still work.
    #[command(subcommand, name = "remote", alias = "cloud")]
    Cloud(CloudCmd),
}

#[derive(Debug, Args, Default)]
pub struct UpgradeArgs {
    /// Started by the server's update API (`/api/server/update`): leave the
    /// server's process tree, log to upgrade.log, and record the outcome
    #[arg(long, hide = true)]
    pub from_server: bool,
}

#[derive(Debug, Subcommand)]
pub enum CloudCmd {
    /// Join your account with an invitation link from another device (asks for it)
    Join {
        #[command(flatten)]
        roles: CloudRoles,
    },
    /// Sign in; your phone scans the code this shows, or a device that can add
    /// devices adds this one with a 6-digit code. On an account with no
    /// devices yet, this computer creates it.
    Login {
        #[command(flatten)]
        roles: CloudRoles,
    },
    /// Add a device that signed in (when this computer can add devices)
    Approve,
    /// Get back into your account with its recovery code when no device that
    /// can add devices is left. This computer can then add devices, and the
    /// others are signed out
    Recover {
        #[command(flatten)]
        roles: CloudRoles,
    },
    /// Show whether this computer is signed in and reachable
    Status,
    /// Sign out and erase this computer's account keys (local data stays)
    Logout {
        /// Do not ask for confirmation
        #[arg(long, short)]
        yes: bool,
    },
}

/// What this computer asks to be in the account. Without a flag it only
/// serves: a computer used from the terminal has nobody at its screen to
/// approve devices, so it joins as a member that other devices reach.
#[derive(Debug, Clone, Copy, clap::Args)]
pub struct CloudRoles {
    /// Also open sessions to the account's other computers (use as client)
    #[arg(long)]
    pub client: bool,
    /// Do not serve sessions; only open them (use as client only)
    #[arg(long, requires = "client")]
    pub no_server: bool,
}

impl CloudRoles {
    pub fn roles(self) -> openagentd_cloud::keys::Roles {
        openagentd_cloud::keys::Roles { server: !self.no_server, client: self.client }
    }
}

const PLUGIN_EXAMPLES: &str = "\
A plugin is a folder with a plugin.json that adds skills, MCP servers, and
(in dev.openagentd/) code with tools to the server.

Examples:
  agentd plugin check ./my-plugin                     Validate a folder without installing it
  agentd plugin add https://github.com/acme/tools     Show what a plugin adds, then ask to install it
  agentd plugin add ./my-plugin --yes                 Install a local folder without asking
  agentd plugin list                                  List the installed plugins
  agentd plugin remove changelog-tools                Remove a plugin and keep its data";

#[derive(Debug, Subcommand)]
pub enum ServerCmd {
    /// Start the background server
    Start(StartArgs),
    /// Stop the background server
    Stop,
    /// Restart the background server
    Restart(StartArgs),
    /// Show whether the server is running and healthy
    #[command(alias = "health")]
    Status(StatusArgs),
    /// Follow the server log
    Logs(LogsArgs),
    /// Run the server in the foreground (desktop sidecar, `make run`)
    #[command(hide = true)]
    Serve(ServeArgs),
}

#[derive(Debug, Args, Default)]
pub struct AddrArgs {
    /// Server host (default: server.yaml, then 127.0.0.1)
    #[arg(long)]
    pub host: Option<String>,
    /// Server port (default: server.yaml, then 4082)
    #[arg(long, value_parser = clap::value_parser!(u16).range(1..))]
    pub port: Option<u16>,
}

#[derive(Debug, Args)]
pub struct StartArgs {
    #[command(flatten)]
    pub addr: AddrArgs,
    /// Listen on every interface (0.0.0.0) so phones and other computers can
    /// connect; needs an access key
    #[arg(long, conflicts_with = "host")]
    pub public: bool,
    /// Prompt for the access key clients must send (required beyond loopback)
    #[arg(long)]
    pub key: bool,
    /// Accepted for older scripts: start always waits until the server is
    /// ready (up to 30 s) and exits 1 if it is not
    #[arg(long)]
    pub wait: bool,
    /// Print a QR code the OpenAgentd mobile app can scan to connect (needs a
    /// LAN host and an access key)
    #[arg(long)]
    pub qr: bool,
    /// Then sign this computer in to your OpenAgentd account, as `agentd
    /// remote login` does: your phone scans the code it shows
    #[arg(long)]
    pub cloud: bool,
}

#[derive(Debug, Args)]
pub struct StatusArgs {
    #[command(flatten)]
    pub addr: AddrArgs,
    /// Print a QR code the OpenAgentd mobile app can scan to connect
    #[arg(long)]
    pub qr: bool,
}

#[derive(Debug, Args)]
pub struct LogsArgs {
    /// Lines to show before following
    #[arg(short = 'n', long, default_value_t = 50)]
    pub lines: usize,
}

#[derive(Debug, Args)]
pub struct ServeArgs {
    /// Bind host
    #[arg(long, default_value = "127.0.0.1")]
    pub host: String,
    /// Bind port (0 picks a free port)
    #[arg(long, default_value_t = 0)]
    pub port: u16,
    /// Print one `OPENAGENTD_HANDSHAKE {json}` line on stdout once listening
    #[arg(long)]
    pub handshake: bool,
    /// Require a random session token and include it in the handshake
    #[arg(long)]
    pub generate_token: bool,
    /// Exit when this process is gone
    #[arg(long, value_name = "PID")]
    pub parent_pid: Option<i32>,
    /// Read the desktop app's approval key as one line on stdin (the app only)
    #[arg(long, hide = true)]
    pub approval_key_stdin: bool,
}

#[derive(Debug, Args)]
#[command(after_help = RUN_HELP)]
pub struct RunArgs {
    /// Prompt to send to the agent (`-` reads it from stdin)
    #[arg(value_name = "PROMPT")]
    pub text: Option<String>,
    /// The prompt, as a flag (same as the positional PROMPT)
    // A prompt is free text: a Markdown list starts with a dash.
    #[arg(long, value_name = "PROMPT", conflicts_with = "text", allow_hyphen_values = true)]
    pub prompt: Option<String>,
    /// Model override, e.g. openai:gpt-5.5
    #[arg(long)]
    pub model: Option<String>,
    /// Thinking level override
    #[arg(long)]
    pub thinking: Option<String>,
    /// Workspace directory (default: the current directory)
    #[arg(short = 'C', long = "cd", value_name = "DIR", conflicts_with = "session")]
    pub cd: Option<PathBuf>,
    /// Continue the workspace's latest session
    #[arg(short = 'c', long = "continue", conflicts_with = "session")]
    pub continue_session: bool,
    /// Continue the session with this ID, in its own workspace
    #[arg(long, value_name = "ID")]
    pub session: Option<String>,
    /// Attach a file or image (repeatable)
    #[arg(short = 'f', long = "file", value_name = "PATH")]
    pub files: Vec<PathBuf>,
    /// Stop the run after this long and exit 4 (e.g. 90s, 10m, 1h)
    #[arg(long, value_name = "DURATION", value_parser = parse_duration)]
    pub timeout: Option<std::time::Duration>,
    /// Tell the agent how much of this time has passed (at 50%, 75% and 90%) so
    /// it finishes its outputs in time; a count of seconds or e.g. 90m. Needs a
    /// run with no server running
    #[arg(long, value_name = "DURATION", value_parser = parse_duration)]
    pub time_limit: Option<std::time::Duration>,
    /// The first time the agent would end the run with a text answer, ask it to
    /// check its work against the task once. Needs a run with no server running
    #[arg(long)]
    pub final_check: bool,
    /// What to print: the reply text, every stream event as a JSON line, or
    /// one JSON object with the result at the end
    #[arg(long, value_enum, default_value_t = RunOutput::Text, conflicts_with = "json")]
    pub output: RunOutput,
    /// Same as `--output events`
    #[arg(long)]
    pub json: bool,
    /// Also write the final reply to this file
    #[arg(short = 'o', long = "output-file", value_name = "FILE")]
    pub output_file: Option<PathBuf>,
    /// Delete the session when the run ends without an error
    #[arg(long, conflicts_with_all = ["continue_session", "session"])]
    pub ephemeral: bool,
}

const RUN_HELP: &str = "\
Piped input: text on stdin is sent with the prompt, in a fenced block (up to
1 MB). With `-` as the prompt, stdin is the whole prompt.

When this install's server runs (`agentd server start`), the run goes through
it, so the app shows it live; otherwise the agent runs in this process.

Exit codes: 0 done, 1 error, 2 usage error, 3 the agent needed input it
could not get (or no model is set up), 4 stopped by --timeout or a usage limit.

Examples:
  agentd run 'Fix the failing test'
  git diff | agentd run 'Review this change' --output result
  agentd run -f screenshot.png 'What is wrong on this page?'
  agentd run --timeout 10m --ephemeral -o notes.md 'Summarize the open TODOs'";

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum RunOutput {
    /// The reply text
    Text,
    /// Every stream event as one JSON line
    Events,
    /// One JSON object at the end: session_id, status, reply, usage, files_changed
    Result,
}

/// `90`, `90s`, `10m`, `1h`, `1h30m`.
pub fn parse_duration(raw: &str) -> Result<std::time::Duration, String> {
    let raw = raw.trim();
    if let Ok(secs) = raw.parse::<u64>() {
        return (secs > 0).then(|| std::time::Duration::from_secs(secs)).ok_or_else(|| "must be more than 0".into());
    }
    let (mut total, mut digits) = (0u64, String::new());
    for c in raw.chars() {
        if c.is_ascii_digit() {
            digits.push(c);
            continue;
        }
        let unit = match c {
            's' => 1,
            'm' => 60,
            'h' => 3600,
            _ => return Err(format!("unknown unit {c:?}: use s, m or h (e.g. 90s, 10m, 1h)")),
        };
        let n: u64 = digits.parse().map_err(|_| format!("expected a number before {c:?}"))?;
        total = total.saturating_add(n.saturating_mul(unit));
        digits.clear();
    }
    if !digits.is_empty() || total == 0 {
        return Err("expected a duration such as 90s, 10m or 1h".into());
    }
    Ok(std::time::Duration::from_secs(total))
}

fn oauth_providers() -> PossibleValuesParser {
    PossibleValuesParser::new(appv3_providers::oauth::PROVIDERS.map(|(id, _)| id))
}

/// `auth <provider>` logs in; `auth list` / `auth logout <provider>`.
#[derive(Debug, Args)]
#[command(args_conflicts_with_subcommands = true)]
pub struct AuthArgs {
    #[command(subcommand)]
    pub action: Option<AuthCmd>,
    /// Provider to log in to
    #[arg(value_parser = oauth_providers())]
    pub provider: Option<String>,
    /// Use the headless device-code flow (codex)
    #[arg(long)]
    pub device: bool,
    /// Add another account instead of reconnecting the one in use
    #[arg(long, conflicts_with = "account")]
    pub add: bool,
    /// Reconnect this account (label or credential id)
    #[arg(long, value_name = "ACCOUNT")]
    pub account: Option<String>,
}

#[derive(Debug, Subcommand)]
pub enum AuthCmd {
    /// Show which providers are logged in
    List,
    /// Remove a provider's saved logins (all accounts unless --account)
    Logout {
        #[arg(value_parser = oauth_providers())]
        provider: String,
        /// Only this account (label or credential id)
        #[arg(long, value_name = "ACCOUNT")]
        account: Option<String>,
    },
}

#[derive(Debug, Subcommand)]
pub enum CredentialsCmd {
    /// Show stored credentials per provider (labels and masked keys only)
    List,
    /// Import provider keys and secrets referenced by mcp.json from a dotenv file
    ///
    /// The file is left unchanged. Keys already stored identically are skipped.
    Import {
        /// Path of the dotenv file (e.g. a project's .env)
        path: PathBuf,
        /// Label for the imported credentials
        #[arg(long, default_value = "Imported")]
        label: String,
    },
}

#[derive(Debug, Args)]
pub struct CleanupArgs {
    /// Only remove sessions and files not used for this many days
    #[arg(long, value_name = "DAYS", default_value_t = 14)]
    pub older_than_days: u32,
    /// Delete the listed items (default: dry run)
    #[arg(long)]
    pub apply: bool,
    /// Compact the SQLite database afterwards
    #[arg(long, requires = "apply")]
    pub vacuum: bool,
    /// Largest folders to list (0 lists all)
    #[arg(long, value_name = "N", default_value_t = 8)]
    pub limit: usize,
}

#[derive(Debug, Subcommand)]
pub enum TransferCmd {
    /// Pack agents, skills, commands, plugins, and config into a .tar.gz
    ///
    /// credentials.yaml (API keys, OAuth logins) and the server access key
    /// are left out or redacted unless --include-secrets is given.
    Export(ExportArgs),
    /// Unpack an export archive into the config directory
    ///
    /// Existing files are kept unless --force is given.
    Import(ImportArgs),
}

#[derive(Debug, Args)]
pub struct ExportArgs {
    /// Archive path (default: ./openagentd-export-<timestamp>.tar.gz)
    #[arg(short, long, value_name = "PATH")]
    pub output: Option<PathBuf>,
    /// Keep API keys and the access key (trusted channels only)
    #[arg(long)]
    pub include_secrets: bool,
    /// Config directory to export (default: the active one)
    #[arg(long, value_name = "DIR")]
    pub config_dir: Option<PathBuf>,
}

#[derive(Debug, Args)]
pub struct ImportArgs {
    /// Archive made by `agentd transfer export`
    pub archive: PathBuf,
    /// Overwrite files that already exist
    #[arg(long)]
    pub force: bool,
    /// Config directory to import into (default: the active one)
    #[arg(long, value_name = "DIR")]
    pub config_dir: Option<PathBuf>,
}

#[derive(Debug, Subcommand)]
pub enum LspCmd {
    /// Show managed language server status
    Status,
    /// Install a managed language server
    Install(LspInstallArgs),
}

#[derive(Debug, Subcommand)]
pub enum PluginCmd {
    /// Install a plugin from a folder, a git URL, or the marketplace
    ///
    /// Shows what the plugin adds (skills, MCP servers and their exact
    /// commands, permissions, tools) and asks before installing. The plugin's
    /// code runs once, with no permissions, only to list its tools.
    ///
    /// The source is a local folder, or a git URL: https://..., ssh://...,
    /// user@host:path, or file://... Any other kind of URL is refused.
    ///
    /// A plugin's name (agentd plugin add media-generation) installs its
    /// marketplace entry, pinned to the entry's commit and fingerprint. A
    /// folder of that name here wins; ./name always means the folder.
    ///
    /// Without --yes a terminal is asked. When stdin is not a terminal (an
    /// agent, a script), only the summary is printed and the exit status is
    /// 2: nothing is installed.
    #[command(verbatim_doc_comment)]
    Add(PluginAddArgs),
    /// Remove an installed plugin and keep its data folder
    Remove(PluginRemoveArgs),
    /// Turn an installed plugin on
    Enable(PluginToggleArgs),
    /// Turn an installed plugin off (it stays installed)
    ///
    /// A disabled plugin's skills, MCP servers and tools are unavailable until
    /// it is enabled again.
    #[command(verbatim_doc_comment)]
    Disable(PluginToggleArgs),
    /// Show the installed plugins and their state
    ///
    /// Asks the local server when it is running, else reads the plugin folders.
    List,
    /// Check a plugin folder without installing it
    ///
    /// Validates the manifest, then loads the plugin's code with no
    /// permissions to list its tools. Exits 1 when the manifest is rejected or
    /// the code does not load.
    #[command(verbatim_doc_comment)]
    Check(PluginCheckArgs),
    /// Update marketplace plugins to their newest reviewed commit
    ///
    /// An update that asks for nothing new (no new permission, network host,
    /// MCP server or page origin) installs; one that asks for more is shown
    /// and needs your OK. The previous version is kept and put back if the
    /// new one does not load. Plugins from a folder or a git URL are never
    /// updated here.
    #[command(verbatim_doc_comment)]
    Update(PluginUpdateArgs),
}

#[derive(Debug, Args)]
pub struct PluginAddArgs {
    /// Folder, git URL (https://, ssh://, user@host:path, file://), or a
    /// plugin's name in the marketplace
    pub source: String,
    /// Folder inside the source that holds the plugin, when it is not the root
    #[arg(long, value_name = "SUBFOLDER")]
    pub path: Option<PathBuf>,
    /// Install exactly this commit (its full id) of a git URL; with a
    /// marketplace name, install only if its entry is still at this commit
    /// (exit code 3 when it has moved on)
    #[arg(long, value_name = "COMMIT")]
    pub rev: Option<String>,
    /// Refuse the plugin unless its files have this fingerprint
    /// (`agentd plugin check` prints it)
    #[arg(long, value_name = "HEX")]
    pub sha256: Option<String>,
    /// Install without asking
    #[arg(short, long)]
    pub yes: bool,
}

#[derive(Debug, Args)]
pub struct PluginRemoveArgs {
    /// Name from the plugin's manifest, or its folder name
    pub name: String,
    /// Remove without asking
    #[arg(short, long)]
    pub yes: bool,
}

#[derive(Debug, Args)]
pub struct PluginToggleArgs {
    /// Name from the plugin's manifest, or its folder name
    pub name: String,
}

#[derive(Debug, Args)]
pub struct PluginCheckArgs {
    /// The plugin folder
    pub folder: PathBuf,
}

#[derive(Debug, Args)]
pub struct PluginUpdateArgs {
    /// One plugin's name; every marketplace plugin when left out
    pub name: Option<String>,
    /// Install an update that asks for more without asking
    #[arg(short, long)]
    pub yes: bool,
    /// Install only this commit (the one whose asks you saw); when the
    /// marketplace has moved on, nothing is installed and it exits 3
    #[arg(long, value_name = "COMMIT", requires = "name", conflicts_with = "auto")]
    pub rev: Option<String>,
    /// Unattended (the server's daily check): install only updates that ask
    /// for nothing new and leave the rest waiting for an OK
    #[arg(long, conflicts_with = "yes")]
    pub auto: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, ValueEnum)]
pub enum LspComponent {
    Typescript,
    Python,
}

#[derive(Debug, Clone, Copy, PartialEq, ValueEnum)]
pub enum PythonTool {
    Ruff,
    Ty,
}

#[cfg(test)]
impl RunArgs {
    /// The prompt, from the argument or `--prompt`.
    pub fn prompt_text(&self) -> &str {
        self.text.as_deref().or(self.prompt.as_deref()).unwrap_or("")
    }
}

impl PythonTool {
    pub fn name(self) -> &'static str {
        match self {
            PythonTool::Ruff => "ruff",
            PythonTool::Ty => "ty",
        }
    }
}

#[derive(Debug, Args)]
pub struct LspInstallArgs {
    pub component: LspComponent,
    /// Python tool to install (required for python)
    #[arg(required_if_eq("component", "python"))]
    pub tool: Option<PythonTool>,
    /// Exact PyPI version (default: latest)
    #[arg(long)]
    pub version: Option<String>,
    /// Download again even if already installed
    #[arg(long)]
    pub force: bool,
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::error::ErrorKind;
    use clap::CommandFactory;

    fn parse(args: &[&str]) -> Result<Option<Command>, clap::Error> {
        Cli::try_parse_from(std::iter::once("agentd").chain(args.iter().copied())).map(|c| c.command)
    }

    fn kind(args: &[&str]) -> ErrorKind {
        parse(args).expect_err("must not parse").kind()
    }

    #[test]
    fn the_tree_is_consistent() {
        Cli::command().debug_assert();
    }

    #[test]
    fn every_visible_command_is_in_one_help_group() {
        let cmd = Cli::command();
        let grouped: Vec<&str> = GROUPS.iter().flat_map(|(_, names)| names.iter().copied()).collect();
        for c in cmd.get_subcommands().filter(|c| !c.is_hide_set() && c.get_name() != "help") {
            assert_eq!(grouped.iter().filter(|n| **n == c.get_name()).count(), 1, "{} must be in exactly one group", c.get_name());
        }
        for name in &grouped {
            assert!(cmd.find_subcommand(name).is_some(), "{name} is grouped but not a command");
        }
    }

    #[test]
    fn top_level_help_lists_the_groups_in_order() {
        let help = command().render_help().to_string();
        let at = |s: &str| help.find(s).unwrap_or_else(|| panic!("{s:?} missing from:\n{help}"));
        assert!(at("Server:") < at("Agents:") && at("Agents:") < at("Setup:") && at("Setup:") < at("Maintenance:") && at("Maintenance:") < at("Options:"));
        assert!(help.contains("upgrade") && help.contains("[alias: update]"), "{help}");
        assert!(help.contains("Examples:"), "{help}");
    }

    #[test]
    fn serve_is_hidden_from_server_help_but_still_runs() {
        let mut server = Cli::command().find_subcommand("server").unwrap().clone();
        assert!(!server.render_help().to_string().lines().any(|l| l.trim_start().starts_with("serve")));
        assert!(matches!(parse(&["server", "serve"]).unwrap(), Some(Command::Server(ServerCmd::Serve(_)))));
    }

    #[test]
    fn version_matches_the_release_contract() {
        assert_eq!(Cli::command().render_version(), format!("agentd v{}\n", appv3_core::VERSION));
    }

    #[test]
    fn bare_agentd_has_no_command() {
        assert!(parse(&[]).unwrap().is_none());
    }

    #[test]
    fn desktop_sidecar_invocation_parses() {
        let args = ["server", "serve", "--host", "127.0.0.1", "--port", "0", "--handshake", "--generate-token", "--parent-pid", "42"];
        let Some(Command::Server(ServerCmd::Serve(a))) = parse(&args).unwrap() else { panic!("not serve") };
        assert_eq!((a.host.as_str(), a.port, a.handshake, a.generate_token, a.parent_pid), ("127.0.0.1", 0, true, true, Some(42)));
        let Some(Command::Server(ServerCmd::Serve(d))) = parse(&["server", "serve"]).unwrap() else { panic!("not serve") };
        assert_eq!((d.host.as_str(), d.port, d.handshake, d.parent_pid), ("127.0.0.1", 0, false, None));
    }

    #[test]
    fn start_flags_parse_and_port_zero_is_refused() {
        let Some(Command::Server(ServerCmd::Start(a))) = parse(&["server", "start", "--host", "0.0.0.0", "--port", "9000", "--key", "--wait"]).unwrap() else {
            panic!("not start")
        };
        assert_eq!((a.addr.host.as_deref(), a.addr.port, a.key, a.wait), (Some("0.0.0.0"), Some(9000), true, true));
        assert!(!a.public && !a.qr);
        assert_eq!(kind(&["server", "start", "--port", "0"]), ErrorKind::ValueValidation);
    }

    #[test]
    fn public_and_qr_flags() {
        let Some(Command::Server(ServerCmd::Start(c))) = parse(&["server", "start", "--cloud"]).unwrap() else { panic!("not start") };
        assert!(c.cloud && !c.qr);
        let Some(Command::Server(ServerCmd::Restart(rc))) = parse(&["server", "restart", "--cloud"]).unwrap() else { panic!("not restart") };
        assert!(rc.cloud);
        let Some(Command::Server(ServerCmd::Start(a))) = parse(&["server", "start", "--public", "--port", "4082", "--key", "--qr"]).unwrap() else { panic!("not start") };
        assert_eq!((a.public, a.qr, a.cloud, a.addr.host.as_deref(), a.addr.port), (true, true, false, None, Some(4082)));
        let Some(Command::Server(ServerCmd::Restart(r))) = parse(&["server", "restart", "--public", "--qr"]).unwrap() else { panic!("not restart") };
        assert!(r.public && r.qr);
        assert_eq!(kind(&["server", "start", "--public", "--host", "1.2.3.4"]), ErrorKind::ArgumentConflict);
        let Some(Command::Server(ServerCmd::Status(s))) = parse(&["server", "status", "--qr"]).unwrap() else { panic!("not status") };
        assert!(s.qr);
    }

    #[test]
    fn health_is_a_hidden_alias_of_status() {
        assert!(matches!(
            parse(&["server", "health", "--port", "5000"]).unwrap(),
            Some(Command::Server(ServerCmd::Status(StatusArgs { addr: AddrArgs { port: Some(5000), .. }, qr: false })))
        ));
        let mut server = Cli::command().find_subcommand("server").unwrap().clone();
        assert!(!server.render_help().to_string().lines().any(|l| l.trim_start().starts_with("health")));
    }

    #[test]
    fn run_flags_and_conflicts() {
        let Some(Command::Run(a)) = parse(&["run", "--prompt", "hi", "-C", "/tmp", "-c", "--json", "--model", "openai:gpt-5.5", "--thinking", "high"]).unwrap() else {
            panic!("not run")
        };
        assert_eq!(a.prompt_text(), "hi");
        let Some(Command::Run(p)) = parse(&["run", "Summarize this repo", "-c"]).unwrap() else { panic!("not run") };
        assert_eq!((p.prompt_text(), p.continue_session), ("Summarize this repo", true));
        assert_eq!(kind(&["run", "one", "--prompt", "two"]), ErrorKind::ArgumentConflict);
        assert_eq!(a.cd.as_deref(), Some(std::path::Path::new("/tmp")));
        assert!(a.continue_session && a.json && a.session.is_none());
        assert_eq!((a.model.as_deref(), a.thinking.as_deref()), (Some("openai:gpt-5.5"), Some("high")));
        let Some(Command::Run(s)) = parse(&["run", "--prompt", "hi", "--session", "abc"]).unwrap() else { panic!("not run") };
        assert_eq!(s.session.as_deref(), Some("abc"));
        assert_eq!(kind(&["run", "--prompt", "hi", "--continue", "--session", "abc"]), ErrorKind::ArgumentConflict);
        assert_eq!(kind(&["run", "--prompt", "hi", "--cd", "/tmp", "--session", "abc"]), ErrorKind::ArgumentConflict);
    }

    #[test]
    fn run_scripting_flags() {
        let Some(Command::Run(a)) = parse(&["run", "-f", "a.png", "--file", "b.md", "--timeout", "10m", "--output", "result", "-o", "reply.md", "--ephemeral", "hi"]).unwrap()
        else {
            panic!("not run")
        };
        assert_eq!(a.files, vec![std::path::PathBuf::from("a.png"), std::path::PathBuf::from("b.md")]);
        assert_eq!(a.timeout, Some(std::time::Duration::from_secs(600)));
        assert_eq!(a.output, RunOutput::Result);
        assert_eq!(a.output_file.as_deref(), Some(std::path::Path::new("reply.md")));
        assert!(a.ephemeral);
        // The prompt may come from stdin, so none is needed to parse.
        let Some(Command::Run(bare)) = parse(&["run"]).unwrap() else { panic!("not run") };
        assert_eq!((bare.text.as_deref(), bare.output), (None, RunOutput::Text));
        let Some(Command::Run(dash)) = parse(&["run", "-"]).unwrap() else { panic!("not run") };
        assert_eq!(dash.text.as_deref(), Some("-"));
        assert_eq!(kind(&["run", "--output", "events", "--json", "hi"]), ErrorKind::ArgumentConflict);
        assert_eq!(kind(&["run", "--output", "yaml", "hi"]), ErrorKind::InvalidValue);
        assert_eq!(kind(&["run", "--timeout", "soon", "hi"]), ErrorKind::ValueValidation);
        assert_eq!(kind(&["run", "--ephemeral", "--continue", "hi"]), ErrorKind::ArgumentConflict);
        assert_eq!(kind(&["run", "--ephemeral", "--session", "abc", "hi"]), ErrorKind::ArgumentConflict);
    }

    #[test]
    fn durations_read_as_seconds_minutes_and_hours() {
        let secs = |raw: &str| parse_duration(raw).map(|d| d.as_secs());
        assert_eq!(secs("90"), Ok(90));
        assert_eq!(secs("90s"), Ok(90));
        assert_eq!(secs("10m"), Ok(600));
        assert_eq!(secs("1h30m"), Ok(5400));
        assert!(secs("0").is_err() && secs("5d").is_err() && secs("m").is_err() && secs("10m5").is_err());
    }

    #[test]
    fn a_prompt_given_as_a_flag_may_start_with_a_dash() {
        // A Markdown list as the prompt.
        let Some(Command::Run(a)) = parse(&["run", "--prompt", "- You are given a file", "--json"]).unwrap() else { panic!("not run") };
        assert_eq!(a.prompt_text(), "- You are given a file");
        assert!(a.json);
    }

    #[test]
    fn auth_shapes() {
        let auth = |args: &[&str]| match parse(args).unwrap() {
            Some(Command::Auth(a)) => a,
            other => panic!("not auth: {other:?}"),
        };
        let a = auth(&["auth", "copilot", "--device"]);
        assert_eq!((a.provider.as_deref(), a.device, a.action.is_none()), (Some("copilot"), true, true));
        assert!(matches!(auth(&["auth", "list"]).action, Some(AuthCmd::List)));
        assert!(matches!(auth(&["auth", "logout", "codex"]).action, Some(AuthCmd::Logout { ref provider, account: None }) if provider == "codex"));
        assert!(matches!(auth(&["auth", "logout", "codex", "--account", "Work"]).action, Some(AuthCmd::Logout { ref account, .. }) if account.as_deref() == Some("Work")));
        let add = auth(&["auth", "codex", "--add"]);
        assert!(add.add && add.provider.as_deref() == Some("codex"));
        assert_eq!(kind(&["auth", "--list"]), ErrorKind::UnknownArgument);
        assert_eq!(kind(&["cloud", "login", "--first-device"]), ErrorKind::UnknownArgument);
        let bare = auth(&["auth"]);
        assert!(bare.action.is_none() && bare.provider.is_none());
        assert_eq!(kind(&["auth", "nope"]), ErrorKind::InvalidValue);
        assert_eq!(kind(&["auth", "logout", "nope"]), ErrorKind::InvalidValue);
    }

    #[test]
    fn cloud_recover_asks_for_roles_as_login_does() {
        let Some(Command::Cloud(CloudCmd::Recover { roles })) = parse(&["cloud", "recover"]).unwrap() else { panic!("not recover") };
        assert_eq!(roles.roles(), openagentd_cloud::keys::Roles::SERVER, "serves only unless asked, as login does");
        let Some(Command::Cloud(CloudCmd::Recover { roles })) = parse(&["cloud", "recover", "--client"]).unwrap() else { panic!("not recover") };
        assert_eq!(roles.roles(), openagentd_cloud::keys::Roles::BOTH);
    }

    #[test]
    fn remote_is_the_name_and_cloud_still_works_hidden() {
        for name in ["remote", "cloud"] {
            assert!(matches!(parse(&[name, "login"]).unwrap(), Some(Command::Cloud(CloudCmd::Login { .. }))), "{name} login");
            assert!(matches!(parse(&[name, "status"]).unwrap(), Some(Command::Cloud(CloudCmd::Status))), "{name} status");
            assert_eq!(kind(&[name, "login", "--help"]), ErrorKind::DisplayHelp, "{name} login --help");
        }
        let help = Cli::command().render_help().to_string();
        assert!(help.lines().any(|l| l.trim_start().starts_with("remote")), "{help}");
        assert!(!help.lines().any(|l| l.trim_start().starts_with("cloud")), "the old name stays out of help:\n{help}");
        assert!(!help.contains("OpenAgentd Cloud"), "{help}");
    }

    #[test]
    fn update_is_an_alias_of_upgrade() {
        assert!(matches!(parse(&["update"]).unwrap(), Some(Command::Upgrade(UpgradeArgs { from_server: false }))));
        assert!(matches!(parse(&["upgrade"]).unwrap(), Some(Command::Upgrade(UpgradeArgs { from_server: false }))));
        assert!(matches!(parse(&["upgrade", "--from-server"]).unwrap(), Some(Command::Upgrade(UpgradeArgs { from_server: true }))));
        let mut upgrade = Cli::command().find_subcommand("upgrade").unwrap().clone();
        assert!(!upgrade.render_help().to_string().contains("from-server"), "internal flag stays out of help");
    }

    #[test]
    fn lsp_python_needs_a_tool() {
        assert_eq!(kind(&["lsp", "install", "python"]), ErrorKind::MissingRequiredArgument);
        let Some(Command::Lsp(LspCmd::Install(a))) = parse(&["lsp", "install", "python", "ruff", "--version", "0.6.0", "--force"]).unwrap() else { panic!("not lsp install") };
        assert_eq!((a.component, a.tool, a.version.as_deref(), a.force), (LspComponent::Python, Some(PythonTool::Ruff), Some("0.6.0"), true));
        assert!(matches!(parse(&["lsp", "install", "typescript"]).unwrap(), Some(Command::Lsp(LspCmd::Install(LspInstallArgs { tool: None, .. })))));
    }

    #[test]
    fn cleanup_defaults_and_vacuum_needs_apply() {
        let Some(Command::Cleanup(a)) = parse(&["cleanup"]).unwrap() else { panic!("not cleanup") };
        assert_eq!((a.older_than_days, a.apply, a.vacuum, a.limit), (14, false, false, 8));
        assert_eq!(kind(&["cleanup", "--vacuum"]), ErrorKind::MissingRequiredArgument);
        assert!(matches!(parse(&["cleanup", "--apply", "--vacuum", "--limit", "0"]).unwrap(), Some(Command::Cleanup(CleanupArgs { vacuum: true, limit: 0, .. }))));
    }

    fn plugin_cmd(args: &[&str]) -> PluginCmd {
        match parse(args).unwrap() {
            Some(Command::Plugin(p)) => p,
            other => panic!("not plugin: {other:?}"),
        }
    }

    #[test]
    fn plugin_check_and_list_parse() {
        let PluginCmd::Check(c) = plugin_cmd(&["plugin", "check", "./folder"]) else { panic!("not check") };
        assert_eq!(c.folder, std::path::Path::new("./folder"));
        assert!(matches!(plugin_cmd(&["plugin", "list"]), PluginCmd::List));
        assert_eq!(kind(&["plugin", "check"]), ErrorKind::MissingRequiredArgument);
        assert_eq!(kind(&["plugin"]), ErrorKind::DisplayHelpOnMissingArgumentOrSubcommand);
    }

    #[test]
    fn plugin_add_and_remove_parse() {
        let PluginCmd::Add(a) = plugin_cmd(&["plugin", "add", "https://example.com/x.git", "--path", "plugins/tools", "--yes"]) else { panic!("not add") };
        assert_eq!((a.source.as_str(), a.path.as_deref(), a.yes), ("https://example.com/x.git", Some(std::path::Path::new("plugins/tools")), true));
        let PluginCmd::Add(a) = plugin_cmd(&["plugin", "add", "./local", "-y"]) else { panic!("not add") };
        assert_eq!((a.source.as_str(), a.path, a.yes), ("./local", None, true));
        let PluginCmd::Add(a) = plugin_cmd(&["plugin", "add", "./local"]) else { panic!("not add") };
        assert!(!a.yes);
        let PluginCmd::Remove(r) = plugin_cmd(&["plugin", "remove", "changelog-tools", "--yes"]) else { panic!("not remove") };
        assert_eq!((r.name.as_str(), r.yes), ("changelog-tools", true));
        // A source that starts with '-' is only reachable after `--`; the command still refuses it.
        let PluginCmd::Add(a) = plugin_cmd(&["plugin", "add", "--", "--upload-pack=x"]) else { panic!("not add") };
        assert_eq!(a.source, "--upload-pack=x");
        assert_eq!(kind(&["plugin", "add", "--upload-pack=x"]), ErrorKind::UnknownArgument);
        assert_eq!(kind(&["plugin", "add"]), ErrorKind::MissingRequiredArgument);
        assert_eq!(kind(&["plugin", "remove"]), ErrorKind::MissingRequiredArgument);
    }

    #[test]
    fn transfer_parses() {
        let Some(Command::Transfer(TransferCmd::Export(e))) = parse(&["transfer", "export", "-o", "x.tar.gz", "--include-secrets"]).unwrap() else { panic!("not export") };
        assert_eq!((e.output.as_deref(), e.include_secrets), (Some(std::path::Path::new("x.tar.gz")), true));
        assert_eq!(kind(&["transfer", "migrate", "openclaw"]), ErrorKind::InvalidSubcommand);
        assert_eq!(kind(&["transfer", "import"]), ErrorKind::MissingRequiredArgument);
    }

    #[test]
    fn unknown_commands_are_usage_errors() {
        assert_eq!(kind(&["bogus"]), ErrorKind::InvalidSubcommand);
        assert_eq!(kind(&["serve"]), ErrorKind::InvalidSubcommand);
    }

    #[test]
    fn run_takes_a_time_limit_and_a_final_check() {
        let Some(Command::Run(a)) = parse(&["run", "--time-limit", "90m", "--final-check", "go"]).unwrap() else { panic!("not run") };
        assert_eq!(a.time_limit, Some(std::time::Duration::from_secs(5400)));
        assert!(a.final_check);
        let Some(Command::Run(a)) = parse(&["run", "--time-limit", "900", "go"]).unwrap() else { panic!("not run") };
        assert_eq!((a.time_limit, a.final_check), (Some(std::time::Duration::from_secs(900)), false));
        assert_eq!(kind(&["run", "--time-limit", "0", "go"]), ErrorKind::ValueValidation);
    }
}
