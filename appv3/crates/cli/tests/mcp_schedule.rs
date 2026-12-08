//! `agentd mcp` and `agentd schedule` against this install's own background
//! server, with a stand-in model provider.

use crate::common;

#[cfg(unix)]
use common::mock::*;
#[cfg(unix)]
use serde_json::{json, Value};

#[cfg(unix)]
fn out(o: &std::process::Output) -> String {
    String::from_utf8_lossy(&o.stdout).into_owned()
}

fn err(o: &std::process::Output) -> String {
    String::from_utf8_lossy(&o.stderr).into_owned()
}

#[cfg(unix)]
#[test]
fn mcp_add_list_restart_and_remove() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| says("hi"));
    let _server = Server::start(root.path(), &base);

    // A command that exits at once: added (and saved), but it fails to start.
    let o = agentd(root.path(), &base, &["mcp", "add", "broken", "--env", "TOKEN=t", "--", "sh", "-c", "exit 3"]);
    assert_eq!(o.status.code(), Some(1), "{}{}", out(&o), err(&o));
    assert!(out(&o).contains("failed to start"), "{}{}", out(&o), err(&o));
    let saved = std::fs::read_to_string(root.path().join("config/mcp.json")).unwrap();
    assert!(saved.contains("\"broken\"") && saved.contains("exit 3"), "saved where the app reads it:\n{saved}");

    let o = agentd(root.path(), &base, &["mcp", "list", "--json"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let servers: Value = serde_json::from_str(&out(&o)).unwrap();
    assert!(servers.as_array().unwrap().iter().any(|s| s["name"] == "broken"), "{servers}");
    let o = agentd(root.path(), &base, &["mcp", "list"]);
    assert!(out(&o).contains("broken") && out(&o).contains("sh -c exit 3"), "{}", out(&o));

    let o = agentd(root.path(), &base, &["mcp", "restart", "broken"]);
    assert_eq!(o.status.code(), Some(1), "{}", out(&o));
    let o = agentd(root.path(), &base, &["mcp", "restart", "nope"]);
    assert_eq!(o.status.code(), Some(1));

    let o = agentd(root.path(), &base, &["mcp", "remove", "broken"]);
    assert_eq!(o.status.code(), Some(2), "nobody to ask: --yes is needed");
    let o = agentd(root.path(), &base, &["mcp", "remove", "--yes", "broken"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let saved = std::fs::read_to_string(root.path().join("config/mcp.json")).unwrap();
    assert!(!saved.contains("\"broken\""), "{saved}");
}

/// An agent's shell cannot add an MCP server past the card the user applies.
#[test]
fn an_agent_cannot_add_an_mcp_server() {
    let root = tempfile::tempdir().unwrap();
    let workspace = root.path().join("proj");
    std::fs::create_dir_all(&workspace).unwrap();
    let mut cmd = std::process::Command::new(env!("CARGO_BIN_EXE_agentd"));
    cmd.args(["mcp", "add", "x", "--", "echo"]).current_dir(&workspace).stdin(std::process::Stdio::null());
    common::sandbox(&mut cmd, root.path());
    cmd.env("AGENTD_AGENT", "1");
    let o = cmd.output().unwrap();
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("an agent cannot add MCP servers"), "{}", err(&o));
}

/// A POST to this install's server, as the app makes one; the status.
#[cfg(unix)]
fn post(root: &std::path::Path, path: &str, body: Value) -> u16 {
    let yaml = std::fs::read_to_string(root.join("config/server.yaml")).unwrap();
    let port = yaml.lines().find_map(|l| l.strip_prefix("port: ")).unwrap().trim().to_string();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    // Plain HTTP: no system roots, whose first load costs seconds on macOS.
    rt.block_on(async {
        reqwest::Client::builder()
            .no_proxy()
            .tls_built_in_native_certs(false)
            .build()
            .unwrap()
            .post(format!("http://127.0.0.1:{port}{path}"))
            .json(&body)
            .send()
            .await
            .unwrap()
            .status()
            .as_u16()
    })
}

/// A task made through the API, as the app or the agent makes one, on the
/// stand-in model.
#[cfg(unix)]
fn create_task(root: &std::path::Path) {
    assert_eq!(post(root, "/api/settings/default-model", json!({"provider_model": "local:mock-1"})), 200);
    let workspace = root.join("proj");
    std::fs::create_dir_all(&workspace).unwrap();
    let body = json!({"name": "Daily notes", "slug": "daily-notes", "workspace": workspace, "schedule_type": "every", "every_seconds": 86400, "prompt": "write notes"});
    assert_eq!(post(root, "/api/scheduler/tasks", body), 201);
}

#[cfg(unix)]
#[test]
fn schedule_list_pause_resume_run_and_rm() {
    let root = tempfile::tempdir().unwrap();
    let (base, bodies) = provider(|_| says("notes written"));
    let _server = Server::start(root.path(), &base);
    create_task(root.path());

    let o = agentd(root.path(), &base, &["schedule", "list"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    assert!(out(&o).contains("daily-notes") && out(&o).contains("every 1d"), "{}", out(&o));

    let o = agentd(root.path(), &base, &["schedule", "pause", "daily-notes"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let o = agentd(root.path(), &base, &["schedule", "list", "--json"]);
    let tasks: Value = serde_json::from_str(&out(&o)).unwrap();
    assert_eq!(tasks[0]["status"], "paused", "{tasks}");

    let o = agentd(root.path(), &base, &["schedule", "resume", "daily-notes"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let o = agentd(root.path(), &base, &["schedule", "list", "--json"]);
    let tasks: Value = serde_json::from_str(&out(&o)).unwrap();
    assert_ne!(tasks[0]["status"], "paused", "{tasks}");

    let o = agentd(root.path(), &base, &["schedule", "run", "daily-notes"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let started = std::time::Instant::now();
    while bodies.lock().unwrap().is_empty() && started.elapsed() < std::time::Duration::from_secs(20) {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    assert!(bodies.lock().unwrap()[0].contains("write notes"), "the task ran");

    let o = agentd(root.path(), &base, &["schedule", "pause", "no-such-task"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("not found"), "{}", err(&o));

    let o = agentd(root.path(), &base, &["schedule", "rm", "--yes", "daily-notes"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let o = agentd(root.path(), &base, &["schedule", "list", "--json"]);
    assert_eq!(out(&o).trim(), "[]");
}
