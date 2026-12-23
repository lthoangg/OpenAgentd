//! `agentd sessions` and `agentd models` against the real binary, with a
//! stand-in model provider, with and without this install's own background
//! server.

use crate::common;

use common::mock::*;
use serde_json::Value;

fn out(o: &std::process::Output) -> String {
    String::from_utf8_lossy(&o.stdout).into_owned()
}

fn err(o: &std::process::Output) -> String {
    String::from_utf8_lossy(&o.stderr).into_owned()
}

fn run_session(root: &std::path::Path, base: &str, prompt: &str) -> String {
    let ran = agentd(root, base, &["run", "--model", "local:mock-1", "--output", "result", prompt]);
    assert_eq!(ran.status.code(), Some(0), "{}", err(&ran));
    serde_json::from_str::<Value>(out(&ran).trim()).unwrap()["session_id"].as_str().unwrap().to_string()
}

fn listed(root: &std::path::Path, base: &str, sid: &str) -> Value {
    let o = agentd(root, base, &["sessions", "list", "--json"]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let rows: Value = serde_json::from_str(&out(&o)).unwrap();
    rows.as_array().unwrap().iter().find(|r| r["id"] == sid).unwrap_or_else(|| panic!("{sid} not in {rows}")).clone()
}

/// The desktop app's server cannot be reached from a command, so everything
/// but delete reads and writes the database itself.
#[test]
fn sessions_are_listed_read_renamed_and_pinned_with_no_server() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| says("The answer is 42."));
    settings(root.path(), true);
    let o = agentd(root.path(), &base, &["sessions", "list"]);
    assert!(o.status.success() && out(&o).contains("No sessions yet"), "{}{}", out(&o), err(&o));

    let sid = run_session(root.path(), &base, "What is the answer?");
    let row = listed(root.path(), &base, &sid);
    assert!(row.get("running").is_none(), "what it is doing now is not known: {row}");
    let o = agentd(root.path(), &base, &["sessions", "show", &sid]);
    assert!(out(&o).contains("What is the answer?") && out(&o).contains("The answer is 42."), "{}{}", out(&o), err(&o));
    let o = agentd(root.path(), &base, &["sessions", "export", &sid, "--format", "json"]);
    let exported: Value = serde_json::from_str(&out(&o)).unwrap();
    assert_eq!((exported["session"]["id"].as_str(), exported["messages"].as_array().unwrap().len()), (Some(sid.as_str()), 2));

    let o = agentd(root.path(), &base, &["sessions", "rename", "  Release notes  ", "--session", &sid]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let o = agentd(root.path(), &base, &["sessions", "pin", &sid]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    let row = listed(root.path(), &base, &sid);
    assert!(row["title"] == "Release notes" && row["pinned_at"].is_string(), "{row}");
    let o = agentd(root.path(), &base, &["sessions", "unpin", &sid]);
    assert_eq!(o.status.code(), Some(0), "{}", err(&o));
    assert!(listed(root.path(), &base, &sid).get("pinned_at").is_none());

    for (args, why) in [
        (vec!["rename", " ", "--session", &sid], "cannot be empty"),
        (vec!["rename", &"x".repeat(256), "--session", &sid], "longer than 255"),
        (vec!["rename", "Lost", "--session", "00000000-0000-7000-8000-000000000000"], "session not found"),
        (vec!["rename", "Whose?"], "--session"),
        (vec!["rm", "--yes", &sid], "needs the background server"),
    ] {
        let o = agentd(root.path(), &base, &[&["sessions"], &args[..]].concat());
        assert!(!o.status.success() && err(&o).contains(why), "{args:?}: {}", err(&o));
    }
    assert_eq!(listed(root.path(), &base, &sid)["title"], "Release notes");
}

#[test]
fn search_finds_sessions_by_title_and_by_what_was_said() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| says("Set retry_limit to 5% in the config."));
    settings(root.path(), true);
    let sid = run_session(root.path(), &base, "How do I stop the uploads failing?");
    let found = |args: &[&str]| {
        let o = agentd(root.path(), &base, &[&["sessions", "search", "--json"], args].concat());
        assert_eq!(o.status.code(), Some(0), "{}", err(&o));
        serde_json::from_str::<Vec<Value>>(&out(&o)).unwrap()
    };
    let hits = found(&["RETRY_LIMIT"]);
    assert!(hits.len() == 1 && hits[0]["id"] == sid.as_str() && hits[0]["excerpt"] == "Set retry_limit to 5% in the config.", "{hits:?}");
    assert_eq!(found(&["uploads"]).len(), 1, "the user's words count too");
    assert!(found(&["retry-limit"]).is_empty() && found(&["5_"]).is_empty(), "the text is matched as written");

    let o = agentd(root.path(), &base, &["sessions", "rename", "Flaky network", "--session", &sid]);
    assert!(o.status.success(), "{}", err(&o));
    assert!(found(&["flaky"])[0]["excerpt"].is_null(), "only the title has it");

    let other = root.path().join("home").display().to_string();
    assert!(found(&["uploads", "--workspace", &other]).is_empty());
    assert_eq!(found(&["uploads", "--all"]).len(), 1);
    let o = agentd(root.path(), &base, &["sessions", "search", "uploads"]);
    assert!(out(&o).contains(&sid) && out(&o).contains("stop the uploads failing"), "{}", out(&o));
    let o = agentd(root.path(), &base, &["sessions", "search", "nowhere"]);
    assert!(o.status.success() && out(&o).contains("--all"), "{}{}", out(&o), err(&o));
}

/// "Rename this session to …": the agent's command needs no id, and `agentd`
/// is the version that runs the agent, whatever this machine has on `PATH`.
#[cfg(unix)]
#[test]
fn an_agent_renames_its_own_session() {
    let root = tempfile::tempdir().unwrap();
    // The agent's shell drops OPENAGENTD_*, and this install's folders are not the default ones.
    let dir = root.path().display().to_string();
    let env = format!("OPENAGENTD_ENV=production OPENAGENTD_DATA_DIR='{dir}/data' OPENAGENTD_CONFIG_DIR='{dir}/config' OPENAGENTD_STATE_DIR='{dir}/state'");
    let (base, _) = provider(move |n| match n {
        0 => calls("shell", serde_json::json!({"command": format!("{env} agentd sessions rename 'Release notes'")})),
        _ => says("Renamed."),
    });
    settings(root.path(), true);
    let sid = run_session(root.path(), &base, "Rename this session to Release notes");
    assert_eq!(listed(root.path(), &base, &sid)["title"], "Release notes");
}

#[cfg(unix)]
#[test]
fn sessions_list_show_export_and_rm() {
    let root = tempfile::tempdir().unwrap();
    let (base, _) = provider(|_| says("The answer is 42."));
    let _server = Server::start(root.path(), &base);
    let sid = run_session(root.path(), &base, "What is the answer?");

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
