use super::*;
use crate::scheduler::{init, scheduler};

#[test]
fn at_datetime_reads_iso_8601_with_and_without_an_offset() {
    assert!(py_fromisoformat("2026-09-10T15:00:00Z").is_ok());
    assert_eq!(py_fromisoformat("2026-09-10 15:00").unwrap().1, None);
}

/// Strict-schema models fill every field, sending `""` for the unused
/// ones; those count as unset, not as a conflicting schedule.
#[tokio::test]
async fn schedule_tool_create_and_update() {
    let dir = tempfile::tempdir().unwrap().keep();
    init(appv3_db::create_pool(dir.join("t.db")).await.unwrap());
    let ctx = ToolContext {
        session_id: None,
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        paths: std::sync::Arc::new(appv3_tools::WorkspacePaths::new(&dir, None)),
        workspace: Some(dir.to_string_lossy().to_string()),
        output: None,
        metadata: Default::default(),
        messages: None,
    };
    let args = serde_json::json!({
        "action": "create", "name": "check-deploy", "schedule_type": "every",
        "at_datetime": "", "every_seconds": 90, "cron_expression": "", "timezone": "",
        "prompt": "x", "session_id": "", "max_runs": 2, "enabled": false, "slug": ""
    });
    let out = match ScheduleTaskTool.run(&ctx, args).await {
        Ok(ToolOutput::Text(t)) => t,
        other => panic!("unexpected: {other:?}"),
    };
    assert!(out.starts_with("Scheduled task created."), "{out}");
    assert!(out.contains("schedule    : every"), "{out}");

    // ── update ── (same test: the scheduler is a process-wide singleton)
    async fn run(ctx: &ToolContext, args: serde_json::Value) -> String {
        match ScheduleTaskTool.run(ctx, args).await {
            Ok(ToolOutput::Text(t)) if !t.starts_with("Error:") => t,
            Ok(ToolOutput::Failed(t)) => t,
            Err(e) => format!("ERR {e:?}"),
            other => panic!("unexpected: {other:?}"),
        }
    }
    // Blank fields from strict-schema models are "unchanged"; `enabled` stays false.
    let out = run(
        &ctx,
        serde_json::json!({
            "action": "update", "slug": "check-deploy", "name": "", "schedule_type": "", "at_datetime": "",
            "every_seconds": 120, "cron_expression": "", "timezone": "", "prompt": "", "session_id": "", "max_runs": null
        }),
    )
    .await;
    assert!(out.starts_with("Task 'check-deploy' updated."), "{out}");
    assert!(out.contains("slug=check-deploy") && out.contains("schedule=every 120s"), "{out}");
    assert!(out.contains("status=paused") && out.contains("runs=0/2"), "{out}");

    // The run count survives later updates.
    let s = scheduler();
    let mut t = s.get_task("check-deploy").await.unwrap().unwrap();
    t.run_count = 1;
    s.update(t).await.unwrap();

    // Resume and pause through `enabled`.
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "check-deploy", "enabled": true})).await;
    assert!(out.contains("status=enabled/pending") && out.contains("runs=1/2") && out.contains("next="), "{out}");
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "check-deploy", "enabled": false})).await;
    assert!(out.contains("status=paused"), "{out}");
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "check-deploy", "enabled": true, "prompt": "y", "max_runs": 5})).await;
    assert!(out.contains("status=enabled") && out.contains("runs=1/5") && out.contains("schedule=every 120s"), "{out}");
    assert_eq!(s.get_task("check-deploy").await.unwrap().unwrap().prompt, "y");

    // A field that does not fit the task's schedule type is refused, nothing changes.
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "check-deploy", "cron_expression": "0 9 * * *"})).await;
    assert!(out.starts_with("Error: cron_expression does not apply"), "{out}");
    assert_eq!(s.get_task("check-deploy").await.unwrap().unwrap().every_seconds, Some(120));

    // Switching to cron needs its field and keeps slug and run count.
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "check-deploy", "schedule_type": "cron"})).await;
    assert!(out.contains("cron_expression is required"), "{out}");
    let out = run(
        &ctx,
        serde_json::json!({
            "action": "update", "slug": "check-deploy", "schedule_type": "cron",
            "cron_expression": "0 9 * * 1-5", "timezone": "Europe/Paris"
        }),
    )
    .await;
    assert!(out.contains("schedule=cron '0 9 * * 1-5' (Europe/Paris)") && out.contains("runs=1/5"), "{out}");
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "check-deploy", "cron_expression": "not cron"})).await;
    assert!(out.starts_with("Error: invalid task configuration"), "{out}");

    // Unknown slug, empty update, rename, unknown timezone.
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "nope", "prompt": "z"})).await;
    assert_eq!(out, "Error: no task with slug 'nope'.");
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "check-deploy", "prompt": "", "timezone": ""})).await;
    assert!(out.starts_with("ERR") && out.contains("at least one field to change"), "{out}");
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "check-deploy", "name": "other"})).await;
    assert!(out.starts_with("ERR") && out.contains("name cannot be changed"), "{out}");
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "check-deploy", "timezone": "Mars/Base"})).await;
    assert_eq!(out, "Error: unknown timezone 'Mars/Base'.");

    // A naive `at_datetime` is read in the task's own timezone unless one is given.
    let out = run(
        &ctx,
        serde_json::json!({
            "action": "create", "name": "once", "schedule_type": "at",
            "at_datetime": "2099-01-01T09:00:00", "timezone": "Europe/Paris", "prompt": "x"
        }),
    )
    .await;
    assert!(out.contains("2099-01-01 08:00:00"), "{out}");
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "once", "at_datetime": "2099-06-01T09:00:00"})).await;
    assert!(out.contains("next=2099-06-01 07:00:00"), "{out}");
    let out = run(&ctx, serde_json::json!({"action": "update", "slug": "once", "at_datetime": "2099-06-01T09:00:00", "timezone": "UTC"})).await;
    assert!(out.contains("next=2099-06-01 09:00:00"), "{out}");
}

/// The create reply names the timezone the task runs in, so the model can
/// tell the user when it will run.
#[tokio::test]
async fn creating_a_task_reports_its_timezone() {
    let dir = tempfile::tempdir().unwrap().keep();
    init(appv3_db::create_pool(dir.join("t.db")).await.unwrap());
    let ctx = ToolContext {
        session_id: None,
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        paths: std::sync::Arc::new(appv3_tools::WorkspacePaths::new(&dir, None)),
        workspace: Some(dir.to_string_lossy().to_string()),
        output: None,
        metadata: Default::default(),
        messages: None,
    };
    let args = serde_json::json!({
        "action": "create", "name": "news-blog", "schedule_type": "cron",
        "cron_expression": "0 8,20 * * *", "prompt": "Write today's post.", "enabled": false
    });
    let Ok(ToolOutput::Text(out)) = ScheduleTaskTool.run(&ctx, args).await else { panic!("create failed") };
    assert!(out.contains(&format!("timezone    : {}", local_timezone())), "{out}");
    assert_eq!(scheduler().get_task("news-blog").await.unwrap().unwrap().timezone, local_timezone());
}

/// `trigger` from the session the task runs in, during the agent's own turn:
/// that session is busy, so the run would be skipped. The tool used to reply
/// "triggered immediately" anyway; it now says so and starts nothing.
#[tokio::test(flavor = "current_thread")]
async fn trigger_from_the_tasks_own_busy_session_says_it_will_not_run_now() {
    let dir = tempfile::tempdir().unwrap().keep();
    init(appv3_db::create_pool(dir.join("t.db")).await.unwrap());
    let metadata: serde_json::Map<String, Value> = serde_json::json!({"session_id": "019f0000-0000-7000-8000-00000000abcd"}).as_object().unwrap().clone();
    let ctx = ToolContext {
        session_id: None,
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        paths: std::sync::Arc::new(appv3_tools::WorkspacePaths::new(&dir, None)),
        workspace: Some(dir.to_string_lossy().to_string()),
        output: None,
        metadata: std::sync::Arc::new(std::sync::Mutex::new(metadata)),
        messages: None,
    };
    let create = serde_json::json!({
        "action": "create", "name": "watch-loop", "schedule_type": "every", "every_seconds": 600,
        "session_id": "current", "max_runs": 3, "prompt": "check"
    });
    let Ok(ToolOutput::Text(out)) = ScheduleTaskTool.run(&ctx, create).await else { panic!("create failed") };
    assert!(out.starts_with("Scheduled task created."), "{out}");

    let Ok(ToolOutput::Text(out)) = ScheduleTaskTool.run(&ctx, serde_json::json!({"action": "trigger", "slug": "watch-loop"})).await else { panic!("trigger failed") };

    assert!(!out.contains("triggered immediately"), "{out}");
    assert!(out.contains("busy with your turn") && out.contains("next run"), "{out}");
    let s = scheduler();
    let t = s.get_task("watch-loop").await.unwrap().unwrap();
    assert_eq!(s.st.lock().unwrap().dispatch.state(&t.id).queued(), 0, "a run was started that the busy session would skip");
    assert_eq!(t.run_count, 0);
}
