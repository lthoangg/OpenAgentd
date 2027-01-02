//! `shell` `stop` ends a background command and answers with how it ended,
//! so the agent needs no `kill` whose end would come back later as a
//! failure report and start another turn.
//! Separate test binary: it sets the environment and the global settings.
#![cfg(unix)]

use appv3_tools::{jobs, shell::ShellTool, Tool, ToolContext, ToolError, ToolOutput, WorkspacePaths};
use serde_json::json;
use std::sync::Arc;

fn context(root: &std::path::Path) -> (ToolContext, String) {
    std::env::set_var("OPENAGENTD_DATA_DIR", root.join("data"));
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let sid = uuid::Uuid::now_v7().to_string();
    let ctx = ToolContext {
        session_id: Some(sid.clone()),
        agent_name: "t".into(),
        tool_call_id: "c".into(),
        paths: Arc::new(WorkspacePaths::new(root, Some(sid.clone()))),
        workspace: None,
        output: None,
        metadata: Default::default(),
        messages: None,
    };
    ctx.metadata.lock().unwrap().insert(jobs::REPORTS_META.into(), serde_json::Value::Bool(true));
    (ctx, sid)
}

async fn text(ctx: &ToolContext, args: serde_json::Value) -> String {
    match ShellTool.run(ctx, args).await.unwrap() {
        ToolOutput::Text(t) | ToolOutput::Failed(t) => t,
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn stop_ends_a_background_command_and_returns_its_output() {
    let dir = tempfile::tempdir().unwrap();
    let (ctx, sid) = context(dir.path());
    let started = text(&ctx, json!({"command": "echo serving; sleep 600", "background": true, "wait": false})).await;
    assert!(started.contains("To end it early: call shell with stop=1."), "{started}");
    let mut outcome = jobs::outcome(&sid, 1).expect("running");
    // Wait for its output to reach the log before stopping it.
    let log = jobs::running(&sid)[0].log_path.clone();
    while !std::fs::read_to_string(&log).unwrap_or_default().contains("serving") {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }

    let stopped = text(&ctx, json!({"stop": 1})).await;
    assert!(stopped.starts_with("[Stopped background command 1]\necho serving; sleep 600\nOutput (1 line, also in "), "{stopped}");
    assert!(stopped.ends_with("):\nserving"), "{stopped}");
    assert!(jobs::running(&sid).is_empty());
    let ended = outcome.wait_for(Option::is_some).await.unwrap().clone().unwrap();
    assert_eq!(ended.end, jobs::End::StoppedByAgent);
    assert!(!ended.end.tells_agent(), "a stop by the agent sends a report");

    let again = text(&ctx, json!({"stop": 1})).await;
    assert!(again.starts_with("[Background command 1 was not running: it had already ended]"), "{again}");
}

#[tokio::test]
async fn stop_beside_a_command_is_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let (ctx, _) = context(dir.path());
    let out = text(&ctx, json!({"command": "echo hi", "workdir": ".", "timeout": 10, "background": false, "wait": false, "stop": 1})).await;
    assert!(out.contains("hi"), "{out}");
    assert!(!out.contains("Background command"), "{out}");
}

#[tokio::test]
async fn stop_refuses_background_and_an_unknown_number() {
    let dir = tempfile::tempdir().unwrap();
    let (ctx, _) = context(dir.path());
    let both = ShellTool.run(&ctx, json!({"stop": 1, "background": true})).await.unwrap_err();
    assert!(matches!(both, ToolError::Argument(ref m) if m.contains("leave background false")), "{both:?}");
    let unknown = ShellTool.run(&ctx, json!({"stop": 7})).await.unwrap_err();
    assert_eq!(unknown.to_string(), "There is no background command 7 in this session.");
    let missing = ShellTool.run(&ctx, json!({})).await.unwrap_err();
    assert!(matches!(missing, ToolError::Argument(_)), "a call with neither still needs a command: {missing:?}");
}
