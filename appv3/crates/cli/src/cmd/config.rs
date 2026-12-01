//! `agentd config`: where this install keeps its configuration, and a
//! shortcut to edit its files.

use crate::cli::manage::{ConfigCmd, ConfigFile};
use crate::ui::{coded, field};
use anyhow::{Context, Result};
use serde_json::json;
use std::io::IsTerminal;
use std::path::PathBuf;
use std::process::ExitCode;

fn file_path(file: ConfigFile) -> PathBuf {
    let s = appv3_core::settings();
    match file {
        ConfigFile::Settings => s.config_dir.join("settings.yaml"),
        ConfigFile::Server => s.config_dir.join("server.yaml"),
        ConfigFile::Mcp => s.mcp_config_path(),
    }
}

/// `$VISUAL`, else `$EDITOR`, else `vi` (`notepad` on Windows), split into
/// the program and its arguments.
pub fn editor(visual: Option<String>, editor: Option<String>) -> Vec<String> {
    let raw = [visual, editor].into_iter().flatten().find(|e| !e.trim().is_empty()).unwrap_or_else(|| if cfg!(windows) { "notepad".into() } else { "vi".into() });
    raw.split_whitespace().map(str::to_string).collect()
}

pub fn config(cmd: &ConfigCmd) -> Result<ExitCode> {
    appv3_core::env::init_env();
    let s = appv3_core::settings();
    match cmd {
        ConfigCmd::Path { json } => {
            let files = [("settings", ConfigFile::Settings), ("server", ConfigFile::Server), ("mcp", ConfigFile::Mcp)];
            if *json {
                let mut v = json!({"config_dir": s.config_dir, "data_dir": s.data_dir, "state_dir": s.state_dir, "cache_dir": s.cache_dir, "agents_dir": s.agents_dir, "skills_dir": s.skills_dir});
                for (name, f) in files {
                    v[name] = json!(file_path(f));
                }
                println!("{}", serde_json::to_string_pretty(&v)?);
                return Ok(ExitCode::SUCCESS);
            }
            crate::ui::header("Configuration", "");
            let p = |p: &std::path::Path| crate::ui::tilde(p);
            field("Config", &p(&s.config_dir));
            field("Data", &p(&s.data_dir));
            field("State", &p(&s.state_dir));
            field("Cache", &p(&s.cache_dir));
            field("Agents", &p(&s.agents_dir));
            field("Skills", &p(&s.skills_dir));
            crate::ui::section("Files");
            for (name, f) in files {
                let path = file_path(f);
                let note = if path.exists() { String::new() } else { format!("  {}", crate::ui::dim("(not created yet)")) };
                field(name, &format!("{}{note}", p(&path)));
            }
            println!();
            Ok(ExitCode::SUCCESS)
        }
        ConfigCmd::Edit { file } => {
            if !std::io::stdin().is_terminal() || !std::io::stdout().is_terminal() {
                return Err(coded(2, "`agentd config edit` opens an editor, which needs a terminal", Some("edit the file directly: see `agentd config path`")));
            }
            let path = file_path(*file);
            if let Some(dir) = path.parent() {
                std::fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
            }
            let argv = editor(std::env::var("VISUAL").ok(), std::env::var("EDITOR").ok());
            let status = std::process::Command::new(&argv[0]).args(&argv[1..]).arg(&path).status().with_context(|| format!("start the editor {:?} (set $EDITOR)", argv[0]))?;
            if !status.success() {
                return Ok(ExitCode::FAILURE);
            }
            crate::ui::hint("Changes to server.yaml apply when the server restarts: agentd server restart");
            Ok(ExitCode::SUCCESS)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::editor;

    #[test]
    fn the_editor_is_visual_then_editor_then_a_default() {
        assert_eq!(editor(Some("code --wait".into()), Some("nano".into())), ["code", "--wait"]);
        assert_eq!(editor(Some(" ".into()), Some("nano".into())), ["nano"]);
        assert_eq!(editor(None, None), [if cfg!(windows) { "notepad" } else { "vi" }]);
    }
}
