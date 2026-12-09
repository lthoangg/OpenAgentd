//! A turn only agents worked in stays quiet: a session another workspace's
//! send started runs its request without a "Done" notification and with
//! `quiet` on `session_turn_completed`, so clients do not mark it unread.
//! Once the user writes into a turn, it notifies as usual. In a turn only
//! agents worked in, `ask_human` does not reach the user, who is not
//! following it: the agent is told to ask the sending agent instead.
//! A plan submitted in such a turn opens no review either: it goes back to
//! the sending agent in the final answer.

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::tools::ask_human::AskHumanTool;
use appv3_agent::tools::plan::PlanTool;
use appv3_agent::{broadcaster, Agent};
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::Duration;

fn setup_env(root: &std::path::Path) {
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
    // Title generation would take scripted turns off the mock provider.
    let config = root.join("config");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(config.join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
}

/// The `session_turn_completed` payload for `sid`, and whether a
/// `desktop_notification` for it went out, from what the turn published.
async fn turn_end(global: &mut broadcaster::GlobalSubscription, sid: &str) -> (Value, bool) {
    let mut completed = None;
    let mut notified = false;
    // The turn has ended: its events are sent, so a short silence ends the drain.
    while let Ok(Some(e)) = tokio::time::timeout(Duration::from_millis(100), global.next()).await {
        if !e.data.contains(sid) {
            continue;
        }
        match e.event.as_str() {
            "desktop_notification" => notified = true,
            "session_turn_completed" => completed = Some(serde_json::from_str::<Value>(&e.data).unwrap()),
            _ => {}
        }
    }
    (completed.expect("session_turn_completed"), notified)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_only_turn_is_quiet_and_the_users_own_turn_notifies() {
    let root = tempfile::tempdir().unwrap();
    setup_env(root.path());
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("infra");
    std::fs::create_dir_all(&ws).unwrap();
    let ws = ws.display().to_string();

    let sender = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: "/r/app".into(), title: Some("Orders API".into()), ..Default::default() }).await.unwrap();
    let sid = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(sid), workspace: ws.clone(), title: Some("Orders table".into()), ..Default::default() }).await.unwrap();
    appv3_db::set_sent_from_session(&pool, &sid.to_string(), &sender.id).await.unwrap();
    let sid = sid.to_string();

    let ask = r#"{"questions":[{"question":"Which region?","header":"Region"}]}"#;
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![
        MockProvider::text("Queue created."),
        MockProvider::text("Renamed it."),
        MockProvider::tool_call("q1", "ask_human", ask),
        MockProvider::text("Assumed us-east-1."),
        MockProvider::tool_call("q2", "ask_human", ask),
    ]));
    let p2 = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let ask_human = AskHumanTool { session_id: sid.clone(), pool: pool.clone(), agent_name: "code".into() };
    let agent = Agent::new(provider.clone(), "code", "You are a test agent.", vec![Arc::new(ask_human) as appv3_tools::ToolRef], Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.clone()), pool.clone(), factory, None);
    let mut global = broadcaster::broadcaster().attach();

    // The other workspace's agent asks; nobody needs to read the answer.
    let mut extra = serde_json::Map::new();
    extra.insert("sent_from".into(), json!({"session_id": appv3_db::codec::api_uuid(&sender.id), "workspace": "/r/app", "workspace_name": "app", "reply": false, "hops": 1}));
    let request = |content: &str| UserMessage { content: content.into(), session_id: sid.clone(), origin: "workspace".into(), extra: Some(extra.clone()), ..Default::default() };
    session.handle_user_message(request("Create the orders queue.")).await.unwrap();
    session.wait_turn_finished().await;
    let (completed, notified) = turn_end(&mut global, &sid).await;
    assert_eq!(completed["quiet"], json!(true), "{completed}");
    assert!(!notified, "an agent-only turn sends no Done");

    // The user writes into the same session: that turn is theirs.
    session.handle_user_message(UserMessage { content: "Rename it to orders-v2.".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    session.wait_turn_finished().await;
    let (completed, notified) = turn_end(&mut global, &sid).await;
    assert!(completed.get("quiet").is_none(), "{completed}");
    assert!(notified, "the user's turn notifies");

    // An agent-only turn: the question goes back as guidance, not to the user.
    session.handle_user_message(request("Add a dead-letter queue.")).await.unwrap();
    session.wait_turn_finished().await;
    let (_, notified) = turn_end(&mut global, &sid).await;
    assert!(!notified, "no question reaches the user");
    assert!(appv3_db::get_pending_question(&pool, &sid).await.unwrap().is_none());
    let results: Vec<(Option<String>,)> = sqlx::query_as("SELECT content FROM session_messages WHERE session_id = ? AND role = 'tool' ORDER BY seq")
        .bind(appv3_db::codec::db_id(&sid))
        .fetch_all(&pool)
        .await
        .unwrap();
    let guidance = results.last().and_then(|r| r.0.clone()).unwrap_or_default();
    assert!(guidance.contains("The user is not following this session") && guidance.contains("'app'"), "{guidance}");
    assert!(guidance.contains("No reply was asked for"), "reply=false: decide and state assumptions: {guidance}");

    // The user writes in: their turn's question reaches them.
    session.handle_user_message(UserMessage { content: "Which region should it use?".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    let mut asked = None;
    while let Ok(Some(e)) = tokio::time::timeout(Duration::from_secs(5), global.next()).await {
        if e.event == "desktop_notification" && e.data.contains(&sid) {
            asked = Some(serde_json::from_str::<Value>(&e.data).unwrap());
            break;
        }
    }
    assert_eq!(asked.expect("a question notifies")["kind"], "input_needed");
    assert!(appv3_db::get_pending_question(&pool, &sid).await.unwrap().is_some());
}

/// The user's turn pauses on a question that is then dismissed, so it never
/// closes; the next run starts with a request from another agent. Where
/// that run's prompts begin is its own: the user's earlier prompt does not
/// make it the user's turn.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_run_after_a_dismissed_question_counts_only_its_own_prompts() {
    let root = tempfile::tempdir().unwrap();
    setup_env(root.path());
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("infra");
    std::fs::create_dir_all(&ws).unwrap();
    let ws = ws.display().to_string();

    let sender = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: "/r/app".into(), title: Some("Orders API".into()), ..Default::default() }).await.unwrap();
    let sid = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(sid), workspace: ws.clone(), title: Some("Orders table".into()), ..Default::default() }).await.unwrap();
    appv3_db::set_sent_from_session(&pool, &sid.to_string(), &sender.id).await.unwrap();
    let sid = sid.to_string();

    let ask = r#"{"questions":[{"question":"Which region?","header":"Region"}]}"#;
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockProvider::tool_call("q1", "ask_human", ask), MockProvider::text("Queue created.")]));
    let p2 = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let ask_human = AskHumanTool { session_id: sid.clone(), pool: pool.clone(), agent_name: "code".into() };
    let agent = Agent::new(provider.clone(), "code", "You are a test agent.", vec![Arc::new(ask_human) as appv3_tools::ToolRef], Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.clone()), pool.clone(), factory, None);
    let mut global = broadcaster::broadcaster().attach();

    session.handle_user_message(UserMessage { content: "Which region should it use?".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    session.wait_turn_finished().await;
    assert_eq!(session.state(), "waiting_input");
    let question = appv3_db::get_pending_question(&pool, &sid).await.unwrap().expect("the question is open");
    session.handle_question_dismiss(&question.id, "dismissed").await.unwrap();
    while let Ok(Some(_)) = tokio::time::timeout(Duration::from_millis(100), global.next()).await {}

    let mut extra = serde_json::Map::new();
    extra.insert("sent_from".into(), json!({"session_id": appv3_db::codec::api_uuid(&sender.id), "workspace": "/r/app", "workspace_name": "app", "reply": false, "hops": 1}));
    session
        .handle_user_message(UserMessage {
            content: "Create the orders queue.".into(),
            session_id: sid.clone(),
            origin: "workspace".into(),
            extra: Some(extra),
            ..Default::default()
        })
        .await
        .unwrap();
    session.wait_turn_finished().await;
    let (completed, notified) = turn_end(&mut global, &sid).await;
    assert_eq!(completed["quiet"], json!(true), "the agent's run read the user's earlier prompt as its own: {completed}");
    assert!(!notified, "an agent-only turn sends no Done");
}

/// A Plan-mode session another agent messaged: its plan submit opens no
/// review the user would have to answer, and the plan reaches the sender
/// in the reply.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_plan_submitted_in_an_agent_only_turn_goes_back_to_the_sender() {
    let root = tempfile::tempdir().unwrap();
    setup_env(root.path());
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("infra");
    std::fs::create_dir_all(&ws).unwrap();
    let ws = ws.display().to_string();

    let sender = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: "/r/app".into(), title: Some("Orders API".into()), ..Default::default() }).await.unwrap();
    let sender_id = appv3_db::codec::api_uuid(&sender.id);
    let sid = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(sid), workspace: ws.clone(), interaction_mode: Some("plan".into()), ..Default::default() }).await.unwrap();
    let sid = sid.to_string();
    appv3_agent::delegation::link(&pool, &sender_id, &sid, true).await.unwrap();

    let submit = r##"{"action":"write","content":"# Orders queue\n1. Create the queue.","submit":true}"##;
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockProvider::tool_call("p1", "plan", submit), MockProvider::text("Plan: 1. Create the queue.")]));
    let p2 = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let plan = PlanTool { session_id: sid.clone(), coding: false, pool: pool.clone() };
    // The reply is delivered through the agent manager; the sender's
    // workspace does not exist, so no turn starts there.
    appv3_agent::manager::init(pool.clone(), factory.clone());
    let agent = Agent::new(provider.clone(), "code", "You are a test agent.", vec![Arc::new(plan) as appv3_tools::ToolRef], Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.clone()), pool.clone(), factory, None);

    let mut extra = serde_json::Map::new();
    extra.insert("sent_from".into(), json!({"session_id": sender_id, "workspace": "/r/app", "workspace_name": "app", "reply": true, "hops": 1, "v": 2}));
    session
        .handle_user_message(UserMessage {
            content: "Plan the orders queue.".into(),
            session_id: sid.clone(),
            origin: "workspace".into(),
            extra: Some(extra),
            ..Default::default()
        })
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(20), session.wait_turn_finished()).await.expect("the turn finishes");

    assert!(appv3_db::get_pending_question(&pool, &sid).await.unwrap().is_none(), "no review waits on the user");
    let tool_results: Vec<(Option<String>,)> = sqlx::query_as("SELECT content FROM session_messages WHERE session_id = ? AND role = 'tool' ORDER BY seq")
        .bind(appv3_db::codec::db_id(&sid))
        .fetch_all(&pool)
        .await
        .unwrap();
    let result = tool_results.last().and_then(|r| r.0.clone()).unwrap_or_default();
    assert!(result.starts_with("Not submitted for review") && result.contains("'app'") && result.contains("final answer"), "{result}");
    assert!(result.contains("Plan saved as revision 1"), "the plan is still saved: {result}");

    let sender_rows: Vec<(Option<String>,)> =
        sqlx::query_as("SELECT content FROM session_messages WHERE session_id = ? AND role = 'user' ORDER BY seq").bind(&sender.id).fetch_all(&pool).await.unwrap();
    assert!(sender_rows.iter().any(|r| r.0.as_deref() == Some("Plan: 1. Create the queue.")), "the sender receives the plan: {sender_rows:?}");
}
