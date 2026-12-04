//! Cross-workspace messages end to end: a lead in one workspace sends a
//! prompt to another workspace's session, that session runs as if the user
//! typed it, and its final answer comes back as a report that wakes the
//! sender. The manager is process-wide, so one test runs every scenario on
//! one scripted provider.

use appv3_agent::delegation;
use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_agent::workspace_messages::{self as wm, Delivery, SendRequest};
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{LlmProvider, ProviderError};
use appv3_tools::{Tool, ToolContext};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

fn setup_roots(root: &Path) {
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(k, root.join(d));
    }
    std::env::set_var("HOME", root.join("home"));
    std::env::set_var("USERPROFILE", root.join("home"));
    std::env::remove_var("CHAT_WORKSPACE_DIR");
    std::env::remove_var("AGENTS_DIR");
    std::fs::create_dir_all(root.join("home")).unwrap();
    write_settings(root, true);
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let agents = appv3_core::settings::settings().agents_dir.clone();
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("code.md"), "---\nname: code\nmodel: mock:mock\n---\nYou are the coding agent.\n").unwrap();
}

/// Title generation would take scripted turns off the mock provider.
fn write_settings(root: &Path, messages: bool) {
    let dir = root.join("config");
    std::fs::create_dir_all(&dir).unwrap();
    let extra = if messages { "" } else { "workspace_messages:\n  enabled: false\n" };
    std::fs::write(dir.join("settings.yaml"), format!("title_generation:\n  enabled: false\n{extra}")).unwrap();
}

async fn user_rows(pool: &appv3_db::DbPool, sid: &str) -> Vec<(String, String, Value)> {
    let rows: Vec<(String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT kind, content, extra FROM session_messages WHERE session_id = ? AND role = 'user' ORDER BY seq, id")
            .bind(appv3_db::codec::db_id(sid))
            .fetch_all(pool)
            .await
            .unwrap();
    rows.into_iter().map(|(k, c, e)| (k, c.unwrap_or_default(), e.and_then(|e| serde_json::from_str(&e).ok()).unwrap_or(Value::Null))).collect()
}

/// The tool's text. Not `{:?}`: Debug doubles the backslashes of Windows paths.
fn text(out: appv3_tools::ToolOutput) -> String {
    match out {
        appv3_tools::ToolOutput::Text(s) => s,
        other => panic!("expected text output, got {other:?}"),
    }
}

async fn wait_turn(ws: &str, sid: &str) {
    let s = manager::find_live_session(ws, Some(sid)).expect("live session");
    tokio::time::timeout(Duration::from_secs(20), s.wait_turn_finished()).await.expect("turn finishes");
}

fn tool_names(mock: &MockProvider, call: usize) -> Vec<String> {
    let calls = mock.calls.lock().unwrap();
    calls[call].1.clone().unwrap_or_default().iter().filter_map(|t| t["function"]["name"].as_str().map(String::from)).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn send_reply_retry_and_guards() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let mock = Arc::new(MockProvider::new(vec![
        // 1. infra answers the request, then the app reads the reply.
        MockProvider::text("Queue URL is sqs://orders."),
        MockProvider::text("Wired it in."),
        // 2. infra fails, the app reads the notice; a retry answers.
        MockTurn::Error(ProviderError::Unconfigured("no key".into())),
        MockProvider::text("Noted, waiting."),
        MockProvider::text("Retried: done."),
        MockProvider::text("Thanks."),
        // 3. a plan-mode session.
        MockProvider::text("Plan drafted."),
        // 4. a follow-up in the first infra session.
        MockProvider::text("Follow-up done."),
        // 4b. a message to a session the user started in infra.
        MockProvider::text("Own session answered."),
        // 5. a turn with the switch off, then a local delegate.
        MockProvider::text("No tool."),
        MockProvider::text("Checked."),
    ]));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    manager::init(pool.clone(), factory);

    let app = root.join("app");
    let infra = root.join("infra");
    for d in [&app, &infra] {
        std::fs::create_dir_all(d).unwrap();
    }
    let app_ws = manager::validate_workspace(&app.display().to_string(), true).unwrap();
    let infra_ws = manager::validate_workspace(&infra.display().to_string(), true).unwrap();
    appv3_db::upsert_coding_workspace(&pool, &app_ws, "repo", None, None, false, false).await.unwrap();
    appv3_db::upsert_coding_workspace(&pool, &infra_ws, "repo", None, None, false, false).await.unwrap();

    let app_id = uuid::Uuid::now_v7();
    let app_sid = app_id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(app_id), title: Some("Orders service".into()), workspace: app_ws.clone(), ..Default::default() })
        .await
        .unwrap();
    let send = |workspace: &str, message: &str, session_id: Option<String>, reply: bool, mode: Option<&str>| SendRequest {
        source_session_id: app_sid.clone(),
        source_workspace: app_ws.clone(),
        workspace: workspace.into(),
        message: message.into(),
        session_id,
        reply,
        mode: mode.map(String::from),
        delivery: Default::default(),
        worktree: None,
        ..Default::default()
    };

    // ── 0. groups scope the sends ───────────────────────────────────────
    let e = wm::send(&pool, send("infra", "x", None, false, None)).await.unwrap_err();
    assert!(e.contains("does not share a group"), "ungrouped repositories cannot message each other: {e}");
    let listing = wm::list(&pool, &app_ws, None).await.unwrap();
    assert!(listing.contains("in no group") && !listing.contains("- infra — "), "{listing}");
    let acme = appv3_db::create_workspace_group(&pool, "acme", Some("app = orders service, infra = queues"), None).await.unwrap();
    for ws in [&app_ws, &infra_ws] {
        appv3_db::set_workspace_groups(&pool, ws, std::slice::from_ref(&acme.id)).await.unwrap();
    }

    // ── 1. new session + reply ──────────────────────────────────────────
    let sent = wm::send(&pool, send("INFRA", "Create the orders queue.", None, true, None)).await.unwrap();
    // A reply answers a request that was allowed when sent: untagging the
    // target mid-flight does not stop it.
    appv3_db::set_workspace_groups(&pool, &infra_ws, &[]).await.unwrap();
    assert_eq!(sent.delivery, Delivery::Started);
    assert_eq!(sent.target.name, "infra");
    let infra_sid = sent.session_id.clone();
    assert!(delegation::has_waiting(&pool, &app_sid).await);
    assert_eq!(waits_on(&pool, &app_sid).await, vec![infra_sid.clone()], "the sender knows which session it waits for");
    wait_turn(&infra_ws, &infra_sid).await;
    let rows = user_rows(&pool, &infra_sid).await;
    assert_eq!(rows[0].1, "Create the orders queue.", "the UI shows the plain message");
    let from = &rows[0].2["sent_from"];
    assert_eq!(
        (from["session_id"].as_str(), from["workspace_name"].as_str(), from["reply"].as_bool(), from["hops"].as_i64()),
        (Some(app_sid.as_str()), Some("app"), Some(true), Some(1))
    );
    assert_eq!(from["session_title"], "Orders service");
    assert!(from.get("replied_at").is_none(), "the reply is the link's state, not the request's: {from}");
    let link = |sid: String| {
        let pool = pool.clone();
        async move { appv3_db::get_session(&pool, &sid).await.unwrap().unwrap().sent_from_session_id.map(|s| appv3_db::codec::api_uuid(&s)) }
    };
    assert_eq!(link(infra_sid.clone()).await.as_deref(), Some(app_sid.as_str()), "the session the send started lists under the sender");
    assert_eq!(link(app_sid.clone()).await, None);
    let names = tool_names(&mock, 0);
    assert!(names.contains(&"team".to_string()) && !names.contains(&"workspace".to_string()), "every session gets team, and no workspace tool exists: {names:?}");
    {
        let calls = mock.calls.lock().unwrap();
        let seen = format!("{:?}", calls[0].0);
        assert!(seen.contains("[Message from the agent in workspace 'app'"), "model sees the header");
    }
    // The reply woke the app session.
    wait_turn(&app_ws, &app_sid).await;
    let app_rows = user_rows(&pool, &app_sid).await;
    let reply = app_rows.iter().find(|r| r.2.get("reply_from").is_some()).expect("reply row");
    assert_eq!(reply.0, "chat");
    assert_eq!(reply.1, "Queue URL is sqs://orders.");
    assert_eq!(reply.2["from_agent"], "code#1", "a send without a profile is the sender's first `code` agent");
    assert_eq!(reply.2["reply_from"]["status"], "completed");
    assert_eq!(reply.2["reply_from"]["session_id"], infra_sid.as_str());
    assert_eq!((reply.2["reply_from"]["handle"].as_str(), reply.2["reply_from"]["workspace_name"].as_str()), (Some("code#1"), Some("infra")));
    {
        let calls = mock.calls.lock().unwrap();
        let seen = format!("{:?}", calls[1].0);
        assert!(seen.contains(&format!("[Reply from code#1 in workspace 'infra' ({infra_ws}), session {infra_sid}, status completed]:")), "{seen}");
    }
    assert!(!delegation::has_waiting(&pool, &app_sid).await);
    assert_eq!(link_status(&pool, &app_sid, &infra_sid).await, "answered");
    assert_eq!(mock.calls.lock().unwrap().len(), 2);
    appv3_db::set_workspace_groups(&pool, &infra_ws, std::slice::from_ref(&acme.id)).await.unwrap();

    // ── 2. error notice, then the retried answer ────────────────────────
    let sent = wm::send(&pool, send(&infra_ws, "Rotate the key.", None, true, None)).await.unwrap();
    let retry_sid = sent.session_id.clone();
    wait_turn(&infra_ws, &retry_sid).await;
    wait_turn(&app_ws, &app_sid).await;
    let notices: Vec<_> = user_rows(&pool, &app_sid).await.into_iter().filter(|r| r.2["reply_from"]["session_id"] == retry_sid.as_str()).collect();
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].2["reply_from"]["status"], "error");
    assert!(notices[0].1.contains("failed: ") && notices[0].1.contains("its final answer will follow"), "{}", notices[0].1);
    // Told it failed: nothing works on it now, but a retry still answers.
    assert_eq!(link_status(&pool, &app_sid, &retry_sid).await, "notified");
    assert!(!delegation::has_waiting(&pool, &app_sid).await);
    let infra_session = manager::find_live_session(&infra_ws, Some(&retry_sid)).unwrap();
    infra_session.handle_continue(&retry_sid, Some(&infra_ws), None, None).await.unwrap();
    wait_turn(&infra_ws, &retry_sid).await;
    wait_turn(&app_ws, &app_sid).await;
    let replies: Vec<_> = user_rows(&pool, &app_sid).await.into_iter().filter(|r| r.2["reply_from"]["session_id"] == retry_sid.as_str()).collect();
    assert_eq!(replies.len(), 2);
    assert_eq!((replies[1].1.as_str(), replies[1].2["reply_from"]["status"].as_str()), ("Retried: done.", Some("completed")));
    assert_eq!(link_status(&pool, &app_sid, &retry_sid).await, "answered");

    // ── 3. plan mode, fire-and-forget ───────────────────────────────────
    let sent = wm::send(&pool, send("infra", "Plan the migration.", None, false, Some("plan"))).await.unwrap();
    wait_turn(&infra_ws, &sent.session_id).await;
    let row = appv3_db::get_session(&pool, &sent.session_id).await.unwrap().unwrap();
    assert_eq!(row.interaction_mode, "plan");
    assert!(user_rows(&pool, &app_sid).await.iter().all(|r| r.2["reply_from"]["session_id"] != sent.session_id.as_str()), "no reply was asked for");

    // ── 4. guards ───────────────────────────────────────────────────────
    let e = wm::send(&pool, send("infra", "x", Some(app_sid.clone()), false, None)).await.unwrap_err();
    assert!(e.contains("is this session"), "{e}");
    let e = wm::send(&pool, send("infra", "x", Some(uuid::Uuid::now_v7().to_string()), false, None)).await.unwrap_err();
    assert!(e.contains("not found"), "{e}");
    // A follow-up through the tool, with the arguments a GPT model sends:
    // it fills every field, the new-agent ones (`profile`, `worktree`,
    // `model`) along with `target`. The session keeps its mode and the call
    // goes through instead of looping on a rejection.
    let tool = TeamTool::new(app_sid.clone(), pool.clone());
    let c = ToolContext {
        session_id: Some(app_sid.clone()),
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        denied: Arc::new(appv3_tools::DeniedPaths::with(Path::new(&app_ws), None, Some(vec![]), Some(vec![]))),
        workspace: Some(app_ws.clone()),
        output: None,
        metadata: Default::default(),
        messages: None,
    };
    let args = json!({"action": "send", "workspace": "infra", "message": "And a dead-letter queue.", "target": infra_sid, "reply": false, "profile": "code", "worktree": null, "model": null});
    let out = text(tool.run(&c, args).await.expect("a follow-up with every field set is accepted"));
    assert_eq!(out, "Message delivered to code#1; it is working on it. No report will come back (reply=false).");
    wait_turn(&infra_ws, &infra_sid).await;
    assert_eq!(appv3_db::get_session(&pool, &infra_sid).await.unwrap().unwrap().interaction_mode, "code");
    assert_eq!(link(infra_sid.clone()).await.as_deref(), Some(app_sid.as_str()), "a follow-up keeps the link");
    let e = wm::send(&pool, send("app", "x", Some(infra_sid.clone()), false, None)).await.unwrap_err();
    assert!(e.contains("belongs to workspace"), "{e}");
    // A request already handed on three times goes no further.
    let deep = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(deep), workspace: app_ws.clone(), ..Default::default() }).await.unwrap();
    let mut extra = serde_json::Map::new();
    extra.insert("sent_from".into(), json!({"session_id": "s", "hops": 3}));
    appv3_db::save_message(&pool, &deep.to_string(), appv3_db::NewMessage { extra: Some(extra), ..appv3_db::NewMessage::user("chain") }).await.unwrap();
    let e = wm::send(&pool, SendRequest { source_session_id: deep.to_string(), ..send("infra", "x", None, false, None) }).await.unwrap_err();
    assert!(e.starts_with("Refused: this request has already been handed on 3 times"), "{e}");
    let listing = wm::list(&pool, &app_ws, None).await.unwrap();
    assert!(listing.contains("- Chat — ") && listing.contains(&format!("- app — {app_ws} (current)")) && listing.contains("- infra — "), "{listing}");
    assert!(listing.contains("Group 'acme' — app = orders service, infra = queues"), "{listing}");
    // A third, ungrouped repository stays out of reach, by name and by path.
    let billing = root.join("billing");
    std::fs::create_dir_all(&billing).unwrap();
    let billing_ws = manager::validate_workspace(&billing.display().to_string(), true).unwrap();
    appv3_db::upsert_coding_workspace(&pool, &billing_ws, "repo", None, None, false, false).await.unwrap();
    for target in ["billing", billing_ws.as_str()] {
        let e = wm::send(&pool, send(target, "x", None, false, None)).await.unwrap_err();
        assert!(e.contains("does not share a group"), "{e}");
    }
    assert!(wm::list(&pool, &app_ws, Some("billing")).await.unwrap_err().contains("does not share a group"));
    assert!(!wm::list(&pool, &app_ws, None).await.unwrap().contains("billing"));
    let sessions = wm::list(&pool, &app_ws, Some("infra")).await.unwrap();
    assert!(sessions.contains(&infra_sid) && sessions.contains("Create the orders queue."), "{sessions}");
    // Most recently active first, like the sidebar: the first infra session
    // was created first but had the latest follow-up.
    let first = sessions.lines().nth(1).unwrap_or_default();
    assert!(first.starts_with(&format!("- {infra_sid} | ")), "{sessions}");
    assert!(sessions.lines().next().unwrap().contains("most recently active first (id | title | last active | state)"), "{sessions}");

    // ── 4b. a session the user started stays theirs ─────────────────────
    // Another workspace messaging it does not list it under the sender.
    let own = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(own), workspace: infra_ws.clone(), ..Default::default() }).await.unwrap();
    let sent = wm::send(&pool, send("infra", "Check this too.", Some(own.to_string()), false, None)).await.unwrap();
    assert_eq!(sent.delivery, Delivery::Delivered);
    wait_turn(&infra_ws, &own.to_string()).await;
    assert_eq!(link(own.to_string()).await, None);

    // ── 5. the switch stops sends to other workspaces, not the tool ─────
    write_settings(root, false);
    let calls_before = mock.calls.lock().unwrap().len();
    let s = manager::find_live_session(&infra_ws, Some(&infra_sid)).unwrap();
    s.handle_continue(&infra_sid, Some(&infra_ws), None, None).await.unwrap();
    wait_turn(&infra_ws, &infra_sid).await;
    let names = tool_names(&mock, calls_before);
    assert!(names.contains(&"team".to_string()), "team is always offered: {names:?}");
    let out = text(tool.run(&c, json!({"workspace": "infra", "message": "One more thing."})).await.unwrap());
    assert!(out.starts_with("Error: sending to other workspaces is turned off in settings (workspace_messages)"), "{out}");
    let out = text(tool.run(&c, json!({"target": infra_sid, "message": "And this."})).await.unwrap());
    assert!(out.starts_with("Error: sending to other workspaces is turned off"), "a follow-up crosses workspaces too: {out}");
    // Work in this workspace is not a send to another one.
    let out = text(tool.run(&c, json!({"message": "Check the orders table.", "reply": false})).await.unwrap());
    let handle = out.split(" started in 'app'").next().unwrap().to_string();
    assert!(out.contains(" started in 'app'") && out.contains("No report will come back"), "{out}");
    let local = appv3_db::get_delegation_by_handle(&pool, &app_sid, &handle).await.unwrap().expect("a link").session_id;
    wait_turn(&app_ws, &appv3_db::codec::api_uuid(&local)).await;

    // ── 6. what is owed lives in the database ───────────────────────────
    // A server that just started reads the same answer: nothing is in memory.
    let owed = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(owed), workspace: infra_ws.clone(), ..Default::default() }).await.unwrap();
    delegation::link(&pool, &app_sid, &owed.to_string(), None, true).await.unwrap();
    assert_eq!(waits_on(&pool, &app_sid).await, vec![owed.to_string()]);
    assert!(delegation::has_pending_work(&pool, &app_sid).await);
    assert!(delegation::waiting_senders(&pool).await.contains(&app_sid));
    // Deleting the session it waits on leaves nothing owed.
    appv3_db::delete_session_rows(&pool, &owed.to_string()).await.unwrap();
    assert!(!delegation::has_waiting(&pool, &app_sid).await);
}

/// The sessions `sender` waits on a report from, as API ids.
async fn waits_on(pool: &appv3_db::DbPool, sender: &str) -> Vec<String> {
    delegation::waiting_on(pool, sender).await.iter().map(|d| appv3_db::codec::api_uuid(&d.session_id)).collect()
}

async fn link_status(pool: &appv3_db::DbPool, sender: &str, session: &str) -> String {
    appv3_db::get_delegation(pool, sender, session).await.unwrap().expect("a link").status
}
