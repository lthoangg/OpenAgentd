//! A foreground command still running at the shell tool's ceiling is not
//! killed: it carries on as a background command the session is told
//! about. Prod: 90 calls a week hit the 270 s ceiling (builds, test runs)
//! and the agent then ran each again from the start in the background.
//! Separate test binary: it sets the environment and the global settings.
#![cfg(unix)]

use appv3_tools::{jobs, shell::ShellTool, Tool, ToolContext, ToolOutput, WorkspacePaths};
use std::sync::Arc;
use std::time::Duration;

#[tokio::test]
async fn a_command_at_the_ceiling_moves_to_the_background_instead_of_being_killed() {
    let dir = tempfile::tempdir().unwrap();
    std::env::set_var("OPENAGENTD_DATA_DIR", dir.path().join("data"));
    // The ceiling, lowered so the test does not wait 270 s.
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

    let out = ShellTool.run(&ctx, serde_json::json!({"command": "echo before; sleep 2; echo after", "timeout_seconds": 1})).await.unwrap();
    let ToolOutput::Text(text) = out else { panic!("{out:?}") };
    assert!(text.starts_with("[Moved to the background after 1s: command 1]\n\nbefore\n"), "{text}");
    assert!(text.contains("Do not run it again"), "{text}");

    let mut outcome = jobs::outcome(&sid, 1).expect("listed as a running background command");
    let ended = tokio::time::timeout(Duration::from_secs(20), outcome.wait_for(Option::is_some)).await.expect("it ends").unwrap().clone().unwrap();
    assert!(ended.succeeded(), "{ended:?}");
    assert!(ended.job.wait, "the session waits for it, as for a command it started with wait=true");
    assert_eq!(ended.tail.trim(), "before\nafter", "the log holds the output from before and after the move");
}
