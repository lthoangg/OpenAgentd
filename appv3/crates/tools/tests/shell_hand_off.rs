//! A foreground command still running at the shell tool's ceiling is not
//! killed: it carries on as a background command the session is told
//! about. Prod: 90 calls a week hit the 270 s ceiling (builds, test runs)
//! and the agent then ran each again from the start in the background.
//! Separate test binary: it sets the environment and the global settings.
#![cfg(unix)]

use appv3_tools::{jobs, shell::ShellTool, Tool, ToolContext, ToolOutput, WorkspacePaths};
use std::sync::Arc;
use std::time::Duration;

/// A session that hears when a background command ends, with the ceiling
/// lowered so a test does not wait 270 s.
fn session(dir: &tempfile::TempDir) -> (String, ToolContext) {
    std::env::set_var("OPENAGENTD_DATA_DIR", dir.path().join("data"));
    std::env::set_var("OPENAGENTD_SHELL_HAND_OFF_SECONDS", "1");
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let sid = uuid::Uuid::now_v7().to_string();
    let ctx = ToolContext {
        session_id: Some(sid.clone()),
        agent_name: "t".into(),
        tool_call_id: "c".into(),
        paths: Arc::new(WorkspacePaths::new(dir.path(), Some(sid.clone()))),
        workspace: None,
        output: None,
        metadata: Default::default(),
        messages: None,
    };
    ctx.metadata.lock().unwrap().insert(jobs::REPORTS_META.into(), serde_json::Value::Bool(true));
    (sid, ctx)
}

async fn ended(sid: &str) -> Arc<jobs::Ended> {
    let mut outcome = jobs::outcome(sid, 1).expect("listed as a running background command");
    let end = tokio::time::timeout(Duration::from_secs(20), outcome.wait_for(Option::is_some)).await.expect("it ends").unwrap().clone();
    end.unwrap()
}

#[tokio::test]
async fn a_command_at_the_ceiling_moves_to_the_background_instead_of_being_killed() {
    let dir = tempfile::tempdir().unwrap();
    let (sid, ctx) = session(&dir);

    let out = ShellTool.run(&ctx, serde_json::json!({"command": "echo before; sleep 2; echo after", "timeout": 1})).await.unwrap();
    let ToolOutput::Text(text) = out else { panic!("{out:?}") };
    assert!(text.starts_with("[Moved to the background after 1s: command 1]\n\nbefore\n"), "{text}");
    assert!(text.contains("Do not run it again"), "{text}");

    let ended = ended(&sid).await;
    assert!(ended.succeeded(), "{ended:?}");
    assert!(ended.job.wait, "the session waits for it, as for a command it started with wait=true");
    assert_eq!(ended.tail.trim(), "before\nafter", "the log holds the output from before and after the move");
}

/// The reply shortens a long output; the log the report calls the full
/// output keeps every line.
#[tokio::test]
async fn the_log_of_a_moved_command_holds_every_line() {
    let dir = tempfile::tempdir().unwrap();
    let (sid, ctx) = session(&dir);
    let out = ShellTool.run(&ctx, serde_json::json!({"command": "seq 1 40000; sleep 2; echo after", "timeout": 1})).await.unwrap();
    let ToolOutput::Text(text) = out else { panic!("{out:?}") };
    assert!(text.len() < 100_000, "the reply is shortened: {}", text.len());

    let ended = ended(&sid).await;
    let log = std::fs::read_to_string(&ended.job.log_path).unwrap();
    let want: String = (1..=40000).map(|n| format!("{n}\n")).chain(["after\n".to_string()]).collect();
    assert!(log == want, "{} of {} lines are in the log", log.lines().count(), want.lines().count());
    assert_eq!(ended.lines, 40001);
    let spilled = ctx.artifacts_dir().join(".tool_results").join("shell");
    assert_eq!(std::fs::read_dir(spilled).map_or(0, |d| d.count()), 0, "no second copy is left behind");
}
