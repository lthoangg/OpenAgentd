//! The languages Settings → Tools → Code checks lists: for each, its file
//! types, the servers an edit would start, where each comes from, and how
//! many projects run one now.
//!
//! It asks the same questions as `LspManager::detect_commands` (the
//! login-shell PATH, the bundled and managed ruff/ty, the managed TypeScript
//! server, `lsp:` commands in settings.yaml) in the same order, without a
//! project and without starting or downloading anything. A project can still
//! pick other servers: a `pyproject.toml` that declares its own ty or ruff,
//! or a project's own TypeScript, which the TypeScript server uses when the
//! project has one.

use super::managed::{find_packaged_python_command, managed_lsp_tools, ManagedLspTools};
use super::manager::{get_user_path, lsp_manager, EXTENSION_TO_LANG};
use serde_json::{json, Value};
use std::collections::BTreeSet;

/// The rows, in the order the page shows them: (id, name, language ids).
const LANGUAGES: &[(&str, &str, &[&str])] = &[
    ("python", "Python", &["python"]),
    ("typescript", "TypeScript, JavaScript", &["typescript", "typescriptreact", "javascript", "javascriptreact"]),
    ("go", "Go", &["go"]),
    ("c", "C, C++", &["c", "cpp"]),
];

/// The usual install command for a server, per platform (`std::env::consts::OS`);
/// `*` covers every platform.
const INSTALL: &[(&str, &str, &str)] = &[
    ("ty", "macos", "brew install ty"),
    ("ty", "*", "pipx install ty"),
    ("ruff", "macos", "brew install ruff"),
    ("ruff", "*", "pipx install ruff"),
    ("typescript-language-server", "*", "npm install -g typescript-language-server typescript"),
    ("gopls", "*", "go install golang.org/x/tools/gopls@latest"),
    ("clangd", "macos", "xcode-select --install"),
    ("clangd", "linux", "sudo apt install clangd"),
    ("clangd", "windows", "winget install LLVM.LLVM"),
];

fn install_hint(server: &str, os: &str) -> Option<&'static str> {
    let pick = |want: &str| INSTALL.iter().find(|(s, o, _)| *s == server && *o == want).map(|(_, _, c)| *c);
    pick(os).or_else(|| pick("*"))
}

/// Where a server comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// Shipped beside the OpenAgentd binary (ruff, ty).
    Bundled,
    /// Downloaded by OpenAgentd into its cache.
    Managed,
    /// Found on the login shell's PATH.
    Path,
    /// A command the user set under `lsp:` in settings.yaml.
    Settings,
    /// Not on this computer.
    Missing,
}

impl Source {
    pub fn as_str(self) -> &'static str {
        match self {
            Source::Bundled => "bundled",
            Source::Managed => "managed",
            Source::Path => "path",
            Source::Settings => "settings",
            Source::Missing => "missing",
        }
    }
}

/// What the lookup reads; tests give their own.
pub(crate) struct Probe<'a> {
    /// The login shell's PATH.
    pub path: &'a str,
    /// The bundled ruff/ty beside the running binary.
    pub bundled: &'a dyn Fn(&str) -> bool,
    pub managed: &'a ManagedLspTools,
    /// The `lsp:` command settings.yaml sets for a language id.
    pub custom: &'a dyn Fn(&str) -> Vec<String>,
    /// (project root, language id) of each running server.
    pub running: &'a [(String, String)],
    pub os: &'a str,
}

impl Probe<'_> {
    /// `detect_commands`' `resolve_cmd`, without a project: PATH, then the
    /// bundled and the managed ruff/ty.
    fn source(&self, name: &str) -> Source {
        if super::which_in(name, self.path).is_some() {
            return Source::Path;
        }
        if name == "ty" || name == "ruff" {
            if (self.bundled)(name) {
                return Source::Bundled;
            }
            if self.managed.python_tool_command(name, None).is_some() {
                return Source::Managed;
            }
        }
        Source::Missing
    }

    fn server(&self, name: &str, source: Source) -> Value {
        let install = (source == Source::Missing).then(|| install_hint(name, self.os)).flatten();
        json!({"name": name, "source": source.as_str(), "install": install})
    }

    /// The servers an edit in `id`'s files would start.
    fn servers(&self, id: &str) -> Vec<Value> {
        let custom = (self.custom)(id);
        if let Some(cmd) = custom.first() {
            let name = std::path::Path::new(cmd).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| cmd.clone());
            let found = super::which_in(cmd, self.path).is_some();
            return vec![self.server(&name, if found { Source::Settings } else { Source::Missing })];
        }
        match id {
            // The first type checker found, and ruff beside it (`start_servers`).
            "python" => {
                let mut out = vec![];
                let mut have_checker = false;
                for name in ["ty", "ruff", "pyright-langserver", "pylsp"] {
                    let checker = name != "ruff";
                    if checker && have_checker {
                        continue;
                    }
                    let source = self.source(name);
                    if source != Source::Missing {
                        have_checker |= checker;
                        out.push(self.server(name, source));
                    }
                }
                if out.is_empty() {
                    out = ["ty", "ruff"].iter().map(|n| self.server(n, Source::Missing)).collect();
                }
                out
            }
            "typescript" => {
                for name in ["typescript-language-server", "vtsls"] {
                    if self.source(name) == Source::Path {
                        return vec![self.server(name, Source::Path)];
                    }
                }
                let cwd = std::env::current_dir().unwrap_or_default();
                let source = if self.managed.typescript_command(&cwd).is_some() { Source::Managed } else { Source::Missing };
                vec![self.server("typescript-language-server", source)]
            }
            "go" => vec![self.server("gopls", self.source("gopls"))],
            _ => vec![self.server("clangd", self.source("clangd"))],
        }
    }

    pub fn languages(&self) -> Value {
        let rows: Vec<Value> = LANGUAGES
            .iter()
            .map(|(id, name, langs)| {
                let extensions: Vec<&str> = EXTENSION_TO_LANG.iter().filter(|(_, l)| langs.contains(l)).map(|(e, _)| *e).collect();
                let projects: BTreeSet<&str> = self.running.iter().filter(|(_, l)| langs.contains(&l.as_str())).map(|(root, _)| root.as_str()).collect();
                json!({"id": id, "name": name, "extensions": extensions, "servers": self.servers(id), "running": projects.len()})
            })
            .collect();
        Value::Array(rows)
    }
}

/// Every language the app checks, as `GET /settings/lsp` lists them.
pub async fn languages() -> Value {
    let path = get_user_path(false).await;
    let running = lsp_manager().running_servers();
    tokio::task::spawn_blocking(move || {
        let settings = appv3_core::runtime_settings::load_runtime_settings().ok();
        let custom = |id: &str| settings.as_ref().and_then(|s| s.lsp.get(id).cloned()).unwrap_or_default();
        let bundled = |name: &str| find_packaged_python_command(name).is_some();
        Probe { path: &path, bundled: &bundled, managed: managed_lsp_tools(), custom: &custom, running: &running, os: std::env::consts::OS }.languages()
    })
    .await
    .unwrap_or_else(|_| Value::Array(vec![]))
}

#[cfg(test)]
mod tests;
