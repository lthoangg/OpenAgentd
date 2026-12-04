//! The stdio transport: the server is a child process, one JSON message per line.

use super::{rpc_result, McpError, Pending};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

pub(super) struct Stdio {
    pub(super) stdin: Arc<tokio::sync::Mutex<Option<tokio::process::ChildStdin>>>,
    child: tokio::sync::Mutex<tokio::process::Child>,
    tree: appv3_core::proctree::ProcessTree,
    pub(super) pending: Pending,
}

/// `mcp.client.stdio.DEFAULT_INHERITED_ENV_VARS`.
#[cfg(windows)]
const INHERITED_ENV: &[&str] =
    &["APPDATA", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "PATH", "PATHEXT", "PROCESSOR_ARCHITECTURE", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "USERNAME", "USERPROFILE"];
#[cfg(not(windows))]
const INHERITED_ENV: &[&str] = &["HOME", "LOGNAME", "PATH", "SHELL", "TERM", "USER"];

/// `mcp.client.stdio.get_default_environment()`.
fn default_environment() -> HashMap<String, String> {
    INHERITED_ENV.iter().filter_map(|k| std::env::var(k).ok().filter(|v| !v.starts_with("()")).map(|v| (k.to_string(), v))).collect()
}

/// The server's child process: a clean environment plus `env`, piped stdin and
/// stdout, and `cwd` as its working directory when given.
pub(super) fn stdio_command(command: &str, args: &[String], env: &[(String, String)], cwd: Option<&Path>) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(command);
    cmd.args(args).env_clear().envs(default_environment()).envs(env.iter().cloned());
    // An agent drives it: see `AGENT_MARKER_ENV`. Last, so a config cannot unset it.
    cmd.env(appv3_core::auth::AGENT_MARKER_ENV, "1");
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdin(std::process::Stdio::piped()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::inherit());
    cmd.kill_on_drop(true);
    appv3_core::proctree::configure(&mut cmd);
    cmd
}

impl Stdio {
    pub(super) fn spawn(command: &str, args: &[String], env: &[(String, String)], cwd: Option<&Path>) -> Result<Self, McpError> {
        // A bad working directory fails the spawn with the same errno as a
        // missing command; name the directory, as Python's does.
        if let Some(dir) = cwd.filter(|d| !d.is_dir()) {
            let shown = crate::config::py_repr_str(&dir.display().to_string());
            return Err(if dir.exists() {
                McpError::Transport("NotADirectoryError", format!("[Errno 20] Not a directory: {shown}"))
            } else {
                McpError::Transport("FileNotFoundError", format!("[Errno 2] No such file or directory: {shown}"))
            });
        }
        let mut cmd = stdio_command(command, args, env, cwd);
        let mut child = cmd.spawn().map_err(|e| match e.kind() {
            // v2 (anyio.open_process) surfaces the errno text without the filename.
            std::io::ErrorKind::NotFound => McpError::Transport("FileNotFoundError", "[Errno 2] No such file or directory".into()),
            std::io::ErrorKind::PermissionDenied => McpError::Transport("PermissionError", "[Errno 13] Permission denied".into()),
            _ => McpError::Transport("OSError", e.to_string()),
        })?;
        let tree = appv3_core::proctree::ProcessTree::attach(&child);
        let stdin = Arc::new(tokio::sync::Mutex::new(child.stdin.take()));
        let stdout = child.stdout.take().expect("piped stdout");
        let pending: Pending = Arc::default();
        let p2 = pending.clone();
        let w2 = stdin.clone();
        tokio::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                    tracing::debug!("mcp_stdio_unparsed_line line={}", line.chars().take(200).collect::<String>());
                    continue;
                };
                match (msg.get("id"), msg.get("method").and_then(|m| m.as_str())) {
                    (Some(id), None) => {
                        let tx = id.as_i64().and_then(|id| p2.lock().unwrap().map.remove(&id));
                        if let Some(tx) = tx {
                            let _ = tx.send(rpc_result(msg));
                        }
                    }
                    // Server → client request: answer ping, reject the rest.
                    (Some(id), Some(method)) => {
                        let reply = if method == "ping" {
                            json!({"jsonrpc": "2.0", "id": id, "result": {}})
                        } else {
                            json!({"jsonrpc": "2.0", "id": id, "error": {"code": -32601, "message": "Method not found"}})
                        };
                        let mut g = w2.lock().await;
                        if let Some(w) = g.as_mut() {
                            let mut line = reply.to_string();
                            line.push('\n');
                            let _ = w.write_all(line.as_bytes()).await;
                            let _ = w.flush().await;
                        }
                    }
                    _ => {}
                }
            }
            let mut g = p2.lock().unwrap();
            g.closed = true;
            for (_, tx) in g.map.drain() {
                let _ = tx.send(Err(McpError::Rpc("Connection closed".into())));
            }
        });
        Ok(Stdio { stdin, child: tokio::sync::Mutex::new(child), tree, pending })
    }

    /// Write one message. The write runs in its own task, so a caller that is
    /// dropped mid-write (a stopped turn, a timeout) never leaves half a line
    /// on the pipe to corrupt every later message.
    pub(super) async fn write(&self, msg: &Value) -> Result<(), McpError> {
        let mut line = serde_json::to_string(msg).unwrap_or_default();
        line.push('\n');
        tokio::spawn(write_line(self.stdin.clone(), line)).await.unwrap_or_else(|e| Err(McpError::Transport("BrokenResourceError", e.to_string())))
    }

    pub(super) async fn close(&self) {
        self.stdin.lock().await.take();
        let mut child = self.child.lock().await;
        // MCP shutdown: close stdin, wait, then kill the whole process tree.
        if tokio::time::timeout(std::time::Duration::from_secs(2), child.wait()).await.is_err() {
            self.tree.terminate(&mut child, std::time::Duration::from_secs(2)).await;
        }
    }
}

pub(super) async fn write_line(stdin: Arc<tokio::sync::Mutex<Option<tokio::process::ChildStdin>>>, line: String) -> Result<(), McpError> {
    let mut g = stdin.lock().await;
    let Some(w) = g.as_mut() else { return Err(McpError::Rpc("Connection closed".into())) };
    w.write_all(line.as_bytes()).await.map_err(|e| McpError::Transport("BrokenResourceError", e.to_string()))?;
    w.flush().await.map_err(|e| McpError::Transport("BrokenResourceError", e.to_string()))
}
