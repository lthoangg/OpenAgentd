//! `agentd sessions` and `agentd models` against the real binary, with a
//! stand-in model provider and this install's own background server.

use crate::common;

use common::mock::*;
use serde_json::Value;

fn out(o: &std::process::Output) -> String {
    String::from_utf8_lossy(&o.stdout).into_owned()
}

fn err(o: &std::process::Output) -> String {
    String::from_utf8_lossy(&o.stderr).into_owned()
}

#[test]
fn session_commands_need_the_server_and_say_how_to_start_it() {
    let root = tempfile::tempdir().unwrap();
    settings(root.path(), true);
    let o = agentd(root.path(), &nobody_home(), &["sessions", "list"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("not running") && err(&o).contains("agentd server start"), "{}", err(&o));
}

#[cfg(unix)]
#[test]
fn sessions_list_show_export_and_rm() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| says("The answer is 42."));
    let _server = Server::start(root.path(), &base);
    let ran = agentd(root.path(), &base, &["run", "--model", "local:mock-1", "--output", "result", "What is the answer?"]);
    assert_eq!(ran.status.code(), Some(0), "{}", err(&ran));
    let sid = serde_json::from_str::<Value>(out(&ran).trim()).unwrap()["session_id"].as_str().unwrap().to_string();

    let o = agentd(root.path(), &base, &["sessions", "list", "--json"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let rows: Value = serde_json::from_str(&out(&o)).unwrap();
    assert!(rows.as_array().unwrap().iter().any(|r| r["id"] == sid.as_str()), "{rows}");

    let o = agentd(root.path(), &base, &["sessions", "list", "--workspace", "."]);
    assert!(out(&o).contains(&sid) && out(&o).contains("idle"), "{}", out(&o));

    let o = agentd(root.path(), &base, &["sessions", "show", &sid]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    assert!(out(&o).contains("What is the answer?") && out(&o).contains("The answer is 42."), "{}", out(&o));

    let o = agentd(root.path(), &base, &["sessions", "export", &sid]);
    assert!(out(&o).contains("## You\n\nWhat is the answer?\n\n## Agent\n\nThe answer is 42.\n"), "{}", out(&o));
    let o = agentd(root.path(), &base, &["sessions", "export", &sid, "--format", "json"]);
    let exported: Value = serde_json::from_str(&out(&o)).unwrap();
    assert_eq!(exported["session"]["id"], sid.as_str());

    let o = agentd(root.path(), &base, &["sessions", "rm", &sid]);
    assert_eq!(o.status.code(), Some(2), "nobody to ask: --yes is needed");
    let o = agentd(root.path(), &base, &["sessions", "rm", "--yes", &sid]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let o = agentd(root.path(), &base, &["sessions", "show", &sid]);
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("not found"), "{}", err(&o));
}

#[test]
fn models_lists_the_ids_run_takes() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| says("hi"));
    settings(root.path(), true);
    let o = agentd(root.path(), &base, &["models", "--json"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let rows: Value = serde_json::from_str(&out(&o)).unwrap();
    assert!(rows.as_array().unwrap().iter().any(|r| r["id"] == "local:mock-1"), "{rows}");
    let o = agentd(root.path(), &base, &["models", "local"]);
    assert!(out(&o).contains("local:mock-1"), "{}", out(&o));
    let o = agentd(root.path(), &base, &["models", "no-such-provider"]);
    assert_eq!(o.status.code(), Some(1));
    assert!(err(&o).contains("unknown provider"), "{}", err(&o));
}

/// An install that has never listed the provider's models asks it.
#[test]
fn models_asks_a_provider_whose_list_is_missing() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| says("hi"));
    settings(root.path(), false);
    let o = agentd(root.path(), &base, &["models", "local"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    assert!(out(&o).contains("local:mock-1"), "{}", out(&o));
}
