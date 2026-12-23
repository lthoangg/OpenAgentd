//! The arguments of the commands that manage an install from a terminal:
//! `sessions`, `models`, `config`, `mcp`, `schedule`, `workspace` and
//! `completions`.

use clap::{Args, Subcommand, ValueEnum};
use std::path::PathBuf;

#[derive(Debug, Subcommand)]
pub enum SessionsCmd {
    /// List sessions, newest activity first
    #[command(visible_alias = "ls")]
    List(SessionsListArgs),
    /// Find sessions by their title or what was said in them
    Search(SessionsSearchArgs),
    /// Print a session's conversation
    Show(SessionShowArgs),
    /// Write a session's conversation as Markdown or JSON
    Export(SessionExportArgs),
    /// Give a session a title of your own
    Rename(SessionRenameArgs),
    /// Pin a session to the top of the sidebar
    Pin(SessionPinArgs),
    /// Unpin a session
    Unpin(SessionPinArgs),
    /// Delete sessions with their files and snapshots
    #[command(visible_alias = "delete")]
    Rm(SessionRmArgs),
}

#[derive(Debug, Args)]
pub struct SessionsListArgs {
    /// Only sessions of this workspace folder (`.` for the current one)
    #[arg(short = 'w', long, value_name = "DIR")]
    pub workspace: Option<PathBuf>,
    /// How many to list (1-100)
    #[arg(short = 'n', long, default_value_t = 20, value_parser = clap::value_parser!(u8).range(1..=100))]
    pub limit: u8,
    /// Print the sessions as JSON
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct SessionsSearchArgs {
    /// The text to find, as written (an agent's own session is left out)
    pub text: String,
    /// Sessions of this workspace folder instead of the current one
    #[arg(short = 'w', long, value_name = "DIR", default_value = ".")]
    pub workspace: PathBuf,
    /// Search the sessions of every workspace
    #[arg(short, long, conflicts_with = "workspace")]
    pub all: bool,
    /// How many to list (1-100)
    #[arg(short = 'n', long, default_value_t = 10, value_parser = clap::value_parser!(u8).range(1..=100))]
    pub limit: u8,
    /// Print the matches as JSON
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Args)]
pub struct SessionShowArgs {
    /// Session ID (from `agentd sessions list`)
    pub id: String,
}

#[derive(Debug, Args)]
pub struct SessionRenameArgs {
    /// The new title; automatic titles no longer replace it
    pub title: String,
    /// Session ID (from `agentd sessions list`); an agent's own session when left out
    #[arg(long, value_name = "ID", env = "AGENTD_SESSION_ID")]
    pub session: String,
}

#[derive(Debug, Args)]
pub struct SessionPinArgs {
    /// Session ID (from `agentd sessions list`); an agent's own session when left out
    #[arg(value_name = "ID", env = "AGENTD_SESSION_ID")]
    pub id: String,
}

#[derive(Debug, Args)]
pub struct SessionExportArgs {
    /// Session ID (from `agentd sessions list`)
    pub id: String,
    /// Markdown transcript, or every message as JSON
    #[arg(long, value_enum, default_value_t = ExportFormat::Md)]
    pub format: ExportFormat,
    /// Write to this file instead of stdout
    #[arg(short, long, value_name = "FILE")]
    pub output: Option<PathBuf>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum ExportFormat {
    Md,
    Json,
}

#[derive(Debug, Args)]
pub struct SessionRmArgs {
    /// Session IDs
    #[arg(required = true)]
    pub ids: Vec<String>,
    /// Delete without asking
    #[arg(short, long)]
    pub yes: bool,
}

#[derive(Debug, Args)]
pub struct ModelsArgs {
    /// Only this provider (e.g. openai)
    pub provider: Option<String>,
    /// Ask the providers for their current list instead of the saved one
    #[arg(long)]
    pub refresh: bool,
    /// Print the models as JSON
    #[arg(long)]
    pub json: bool,
}

#[derive(Debug, Subcommand)]
pub enum ConfigCmd {
    /// Print the configuration, data, and state folders and the main files
    Path {
        /// Print them as JSON
        #[arg(long)]
        json: bool,
    },
    /// Open a config file in $VISUAL / $EDITOR
    Edit {
        /// Which file
        #[arg(value_enum, default_value_t = ConfigFile::Settings)]
        file: ConfigFile,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum ConfigFile {
    /// settings.yaml: models, providers, app settings
    Settings,
    /// server.yaml: host, port, access key, logging
    Server,
    /// mcp.json: MCP servers
    Mcp,
}

pub const MCP_EXAMPLES: &str = "\
Examples:
  agentd mcp list
  agentd mcp add docs -- npx -y docs-mcp                  A local (stdio) server
  agentd mcp add search --url https://mcp.example.com/mcp --header 'Authorization=Bearer …'
  agentd mcp restart docs
  agentd mcp remove docs";

#[derive(Debug, Subcommand)]
pub enum McpCmd {
    /// Show the MCP servers and their state
    #[command(visible_alias = "ls")]
    List {
        /// Print them as JSON
        #[arg(long)]
        json: bool,
    },
    /// Add an MCP server and start it
    Add(McpAddArgs),
    /// Remove an MCP server
    #[command(visible_alias = "rm")]
    Remove {
        name: String,
        /// Remove without asking
        #[arg(short, long)]
        yes: bool,
    },
    /// Restart an MCP server
    Restart { name: String },
}

#[derive(Debug, Args)]
#[command(group(clap::ArgGroup::new("target").required(true).args(["url", "command"])))]
pub struct McpAddArgs {
    /// Name for the server (letters, digits, - and _)
    pub name: String,
    /// A remote server's URL (HTTP; with --sse, the older SSE transport)
    #[arg(long, conflicts_with = "command")]
    pub url: Option<String>,
    /// Use the SSE transport for --url
    #[arg(long, conflicts_with = "command")]
    pub sse: bool,
    /// HTTP header for --url, as NAME=VALUE (repeatable)
    #[arg(long = "header", value_name = "NAME=VALUE", conflicts_with = "command", value_parser = key_value)]
    pub headers: Vec<(String, String)>,
    /// Environment variable for a local server, as NAME=VALUE (repeatable)
    #[arg(long = "env", value_name = "NAME=VALUE", value_parser = key_value)]
    pub env: Vec<(String, String)>,
    /// A local server's command and its arguments, after `--`
    #[arg(last = true, value_name = "COMMAND")]
    pub command: Vec<String>,
}

/// `NAME=VALUE`.
fn key_value(raw: &str) -> Result<(String, String), String> {
    match raw.split_once('=') {
        Some((k, v)) if !k.trim().is_empty() => Ok((k.trim().to_string(), v.to_string())),
        _ => Err("expected NAME=VALUE".into()),
    }
}

#[derive(Debug, Subcommand)]
pub enum ScheduleCmd {
    /// Show the scheduled tasks
    #[command(visible_alias = "ls")]
    List {
        /// Print them as JSON
        #[arg(long)]
        json: bool,
    },
    /// Pause a task
    Pause { slug: String },
    /// Resume a paused task
    Resume { slug: String },
    /// Run a task now
    Run { slug: String },
    /// Delete a task
    #[command(visible_alias = "remove")]
    Rm {
        slug: String,
        /// Delete without asking
        #[arg(short, long)]
        yes: bool,
    },
}

#[derive(Debug, Args)]
pub struct CompletionsArgs {
    /// The shell
    pub shell: clap_complete::Shell,
}

#[derive(Debug, Subcommand)]
pub enum WorkspaceCmd {
    /// Show the sidebar's workspaces
    #[command(visible_alias = "ls")]
    List {
        /// Print them as JSON
        #[arg(long)]
        json: bool,
    },
    /// Add a folder to the sidebar, or show a hidden one again
    Add { path: PathBuf },
    /// Hide a workspace from the sidebar; its sessions and files stay
    Hide { path: PathBuf },
    /// Point a workspace at another folder (after a rename, move or copy),
    /// keeping its sessions, worktrees, automations and groups. The old
    /// folder, if it is still there, is left as it is
    Relocate {
        /// The workspace's current path
        from: PathBuf,
        /// The folder it should use now (must exist)
        to: PathBuf,
        /// Move without asking
        #[arg(short, long)]
        yes: bool,
    },
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cli::{Cli, Command};
    use clap::error::ErrorKind;
    use clap::Parser;

    fn parse(args: &[&str]) -> Result<Option<Command>, clap::Error> {
        Cli::try_parse_from(std::iter::once("agentd").chain(args.iter().copied())).map(|c| c.command)
    }

    fn kind(args: &[&str]) -> ErrorKind {
        parse(args).expect_err("must not parse").kind()
    }

    #[test]
    fn sessions_and_models_commands() {
        let Some(Command::Sessions(SessionsCmd::List(l))) = parse(&["sessions", "ls", "-w", ".", "-n", "5", "--json"]).unwrap() else { panic!("not sessions list") };
        assert_eq!((l.workspace.as_deref(), l.limit, l.json), (Some(std::path::Path::new(".")), 5, true));
        assert_eq!(kind(&["sessions", "list", "-n", "0"]), ErrorKind::ValueValidation);
        let Some(Command::Sessions(SessionsCmd::Export(e))) = parse(&["sessions", "export", "abc", "--format", "json", "-o", "x.json"]).unwrap() else { panic!("not export") };
        assert_eq!((e.id.as_str(), e.format, e.output.as_deref()), ("abc", ExportFormat::Json, Some(std::path::Path::new("x.json"))));
        assert!(matches!(parse(&["sessions", "show", "abc"]).unwrap(), Some(Command::Sessions(SessionsCmd::Show(_)))));
        let Some(Command::Sessions(SessionsCmd::Rm(r))) = parse(&["sessions", "delete", "a", "b", "-y"]).unwrap() else { panic!("not rm") };
        assert_eq!((r.ids.len(), r.yes), (2, true));
        assert_eq!(kind(&["sessions", "rm"]), ErrorKind::MissingRequiredArgument);
        let Some(Command::Models(m)) = parse(&["models", "openai", "--refresh", "--json"]).unwrap() else { panic!("not models") };
        assert_eq!((m.provider.as_deref(), m.refresh, m.json), (Some("openai"), true, true));
    }

    #[test]
    fn mcp_schedule_config_and_completions_commands() {
        let Some(Command::Mcp(McpCmd::Add(a))) = parse(&["mcp", "add", "docs", "--env", "K=v=w", "--", "npx", "-y", "docs-mcp"]).unwrap() else { panic!("not mcp add") };
        assert_eq!((a.name.as_str(), a.command.join(" "), a.env.clone()), ("docs", "npx -y docs-mcp".to_string(), vec![("K".to_string(), "v=w".to_string())]));
        let Some(Command::Mcp(McpCmd::Add(u))) = parse(&["mcp", "add", "s", "--url", "https://x/mcp", "--sse", "--header", "A=b"]).unwrap() else { panic!("not mcp add") };
        assert_eq!((u.url.as_deref(), u.sse, u.headers.len()), (Some("https://x/mcp"), true, 1));
        assert_eq!(kind(&["mcp", "add", "x"]), ErrorKind::MissingRequiredArgument, "a URL or a command");
        assert_eq!(kind(&["mcp", "add", "x", "--url", "https://x", "--", "cmd"]), ErrorKind::ArgumentConflict);
        assert_eq!(kind(&["mcp", "add", "x", "--env", "novalue", "--", "cmd"]), ErrorKind::ValueValidation);
        assert_eq!(kind(&["mcp", "add", "x", "--header", "A=b", "--", "cmd"]), ErrorKind::ArgumentConflict, "--header is for --url");
        assert!(matches!(parse(&["mcp", "ls"]).unwrap(), Some(Command::Mcp(McpCmd::List { json: false }))));
        assert!(matches!(parse(&["mcp", "rm", "x", "-y"]).unwrap(), Some(Command::Mcp(McpCmd::Remove { yes: true, .. }))));
        assert!(matches!(parse(&["mcp", "restart", "x"]).unwrap(), Some(Command::Mcp(McpCmd::Restart { .. }))));
        for (args, want) in [(["schedule", "pause", "t"], "pause"), (["schedule", "resume", "t"], "resume"), (["schedule", "run", "t"], "run"), (["schedules", "rm", "t"], "rm")] {
            let Some(Command::Schedule(s)) = parse(&args).unwrap() else { panic!("not schedule") };
            let got = match s {
                ScheduleCmd::Pause { .. } => "pause",
                ScheduleCmd::Resume { .. } => "resume",
                ScheduleCmd::Run { .. } => "run",
                ScheduleCmd::Rm { .. } => "rm",
                ScheduleCmd::List { .. } => "list",
            };
            assert_eq!(got, want);
        }
        assert!(matches!(parse(&["config", "path", "--json"]).unwrap(), Some(Command::Config(ConfigCmd::Path { json: true }))));
        assert!(matches!(parse(&["config", "edit"]).unwrap(), Some(Command::Config(ConfigCmd::Edit { file: ConfigFile::Settings }))));
        assert!(matches!(parse(&["config", "edit", "mcp"]).unwrap(), Some(Command::Config(ConfigCmd::Edit { file: ConfigFile::Mcp }))));
        assert!(matches!(parse(&["completions", "zsh"]).unwrap(), Some(Command::Completions(_))));
        assert_eq!(kind(&["completions", "tcsh"]), ErrorKind::InvalidValue);
    }

    #[test]
    fn workspace_commands() {
        assert!(matches!(parse(&["workspace", "ls", "--json"]).unwrap(), Some(Command::Workspace(WorkspaceCmd::List { json: true }))));
        assert!(matches!(parse(&["workspaces", "add", "."]).unwrap(), Some(Command::Workspace(WorkspaceCmd::Add { .. }))));
        assert!(matches!(parse(&["workspace", "hide", "/x"]).unwrap(), Some(Command::Workspace(WorkspaceCmd::Hide { .. }))));
        let Some(Command::Workspace(WorkspaceCmd::Relocate { from, to, yes })) = parse(&["workspace", "relocate", "/a/agentd", "../openagentd", "-y"]).unwrap() else {
            panic!("not relocate")
        };
        assert_eq!((from.as_path(), to.as_path(), yes), (std::path::Path::new("/a/agentd"), std::path::Path::new("../openagentd"), true));
        assert_eq!(kind(&["workspace", "relocate", "/a"]), ErrorKind::MissingRequiredArgument);
    }
}
