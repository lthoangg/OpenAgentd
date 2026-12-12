//! `team(mode=...)` and the model layers. `explore` (formerly `read_only`)
//! and `review` start fresh with only their brief, without the tools that
//! change things, and can start only read-only agents themselves; `full`
//! keeps every tool. `full` and `review` run on the edit-and-review model,
//! `explore` on the explore model, an empty layer on the one above it. An
//! agent forks only when it runs its sender's model and thinking level. A
//! request that asks for what cannot be still starts, and the result says
//! what was changed.

use crate::common;

use appv3_providers::mock::MockProvider;
use appv3_providers::ChatMessage;
use appv3_tools::paths::WorkspacePaths;
use appv3_tools::ToolContext;
use serde_json::json;
use std::sync::Arc;

use common::lead::start_lead_in;
use common::wait_until;

fn tool_names(call: &appv3_providers::mock::MockCall) -> Vec<String> {
    call.1.clone().unwrap_or_default().iter().filter_map(|t| t["function"]["name"].as_str().map(String::from)).collect()
}

fn user_texts(call: &appv3_providers::mock::MockCall) -> Vec<String> {
    call.0
        .iter()
        .filter_map(|m| match m {
            ChatMessage::User { content: Some(c), .. } => Some(c.clone()),
            _ => None,
        })
        .collect()
}

fn save_read_only_model(model: Option<&str>, level: Option<&str>) {
    let mut a = appv3_core::runtime_settings::agent_settings().unwrap();
    a.explore_model = model.map(String::from);
    a.explore_thinking_level = level.map(String::from);
    appv3_core::runtime_settings::save_agent_settings(&a).unwrap();
}

fn save_agent_model(model: Option<&str>, level: Option<&str>) {
    let mut a = appv3_core::runtime_settings::agent_settings().unwrap();
    a.agent_model = model.map(String::from);
    a.agent_thinking_level = level.map(String::from);
    appv3_core::runtime_settings::save_agent_settings(&a).unwrap();
}

async fn model_of(pool: &appv3_db::DbPool, sid: &str) -> (bool, Option<String>, Option<String>) {
    let row = appv3_db::get_session(pool, sid).await.unwrap().unwrap();
    (row.read_only(), row.model, row.thinking_level)
}

async fn forked_rows(pool: &appv3_db::DbPool, sid: &str) -> usize {
    appv3_db::llm_window_rows(pool, sid, true).await.unwrap().iter().filter_map(|r| r.extra_json()).filter(|e| e.get("forked_from").is_some()).count()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_read_only_agent_starts_fresh_on_its_own_model_without_editing_tools() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    save_read_only_model(Some("mock:small"), Some("low"));
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let copy_mock = Arc::new(MockProvider::new(vec![MockProvider::text("Defined in src/lib.rs:3.")]));
    let row = appv3_db::NewSession { model: Some("mock:lead".into()), thinking_level: Some("high".into()), ..Default::default() };
    let lead = start_lead_in(root, root.join("project"), common::CopyRouter::factory(lead_mock.clone(), copy_mock.clone()), row).await;
    appv3_db::save_message(&lead.pool, &lead.sid, appv3_db::NewMessage::user("Find where parse is defined")).await.unwrap();

    let out = lead.team(json!({"message": "Where is parse defined?", "mode": "read_only"})).await;
    assert!(out.starts_with("agent#1 started"), "{out}");
    let child = lead.delegate_sid("agent#1").await;
    let row = appv3_db::get_session(&lead.pool, &child).await.unwrap().unwrap();
    assert!(row.read_only());
    assert_eq!((row.model.as_deref(), row.thinking_level.as_deref()), (Some("mock:small"), Some("low")), "the read-only model from Settings");
    assert_eq!(forked_rows(&lead.pool, &child).await, 0, "a read-only agent never forks");

    wait_until("the read-only agent's first request", || !copy_mock.calls.lock().unwrap().is_empty()).await;
    let call = copy_mock.calls.lock().unwrap()[0].clone();
    let names = tool_names(&call);
    assert!(!names.iter().any(|n| n == "patch" || n == "memory"), "{names:?}");
    assert!(names.iter().any(|n| n == "shell") && names.iter().any(|n| n == "read") && names.iter().any(|n| n == "team"), "{names:?}");
    let users = user_texts(&call);
    assert_eq!(users.len(), 1, "only its brief: {users:?}");
    assert!(users[0].contains("[You are a read-only agent") && users[0].ends_with("\nWhere is parse defined?"), "{users:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_read_only_request_corrects_a_fork_and_a_full_agent_from_a_read_only_one() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let copy_mock = Arc::new(MockProvider::new(vec![]));
    let row = appv3_db::NewSession { model: Some("mock:lead".into()), thinking_level: Some("high".into()), ..Default::default() };
    let lead = start_lead_in(root, root.join("project"), common::CopyRouter::factory(lead_mock.clone(), copy_mock.clone()), row).await;
    appv3_db::save_message(&lead.pool, &lead.sid, appv3_db::NewMessage::user("Map the callers")).await.unwrap();

    // Fork together with read_only: it starts fresh, and the result says so.
    let out = lead.team(json!({"message": "List the callers of parse", "mode": "read_only", "fork": true})).await;
    assert!(out.starts_with("agent#1 started") && out.contains("fork was ignored"), "{out}");
    let child = lead.delegate_sid("agent#1").await;
    let row = appv3_db::get_session(&lead.pool, &child).await.unwrap().unwrap();
    assert!(row.read_only());
    assert_eq!((row.model.as_deref(), row.thinking_level.as_deref()), (Some("mock:lead"), Some("high")), "Same as main: its sender's model");
    assert_eq!(forked_rows(&lead.pool, &child).await, 0);

    // A read-only agent asking for a full one gets a read-only one.
    let ctx = ToolContext {
        session_id: Some(child.clone()),
        agent_name: "code".into(),
        tool_call_id: "c2".into(),
        paths: Arc::new(WorkspacePaths::new(&lead.dir, Some(child.clone()))),
        workspace: Some(lead.ws.clone()),
        output: None,
        metadata: Default::default(),
        messages: None,
    };
    let team = appv3_agent::tools::team::TeamTool::new(child.clone(), lead.pool.clone());
    let out = common::lead::text(appv3_tools::Tool::run(&team, &ctx, json!({"message": "Fix parse", "mode": "full"})).await.unwrap());
    assert!(out.contains(" started in ") && out.contains("It started read-only"), "{out}");
    let grandchild = appv3_db::delegations_from(&lead.pool, &child).await.unwrap().remove(0).session_id;
    assert!(appv3_db::get_session(&lead.pool, &grandchild).await.unwrap().unwrap().read_only());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn each_mode_runs_its_layer_and_a_full_agent_on_another_model_starts_fresh() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    save_agent_model(Some("mock:mid"), Some("medium"));
    save_read_only_model(Some("mock:small"), None);
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let copy_mock = Arc::new(MockProvider::new(vec![]));
    let row = appv3_db::NewSession { model: Some("mock:lead".into()), thinking_level: Some("high".into()), ..Default::default() };
    let lead = start_lead_in(root, root.join("project"), common::CopyRouter::factory(lead_mock.clone(), copy_mock.clone()), row).await;
    appv3_db::save_message(&lead.pool, &lead.sid, appv3_db::NewMessage::user("Fix parse")).await.unwrap();

    // full, a fork by default in this checkout: another model, so fresh.
    let out = lead.team(json!({"message": "Fix parse in src/lib.rs"})).await;
    assert!(out.starts_with("agent#1 started") && out.contains("started fresh"), "{out}");
    let full = lead.delegate_sid("agent#1").await;
    assert_eq!(model_of(&lead.pool, &full).await, (false, Some("mock:mid".into()), Some("medium".into())));
    assert_eq!(forked_rows(&lead.pool, &full).await, 0, "no fork across a model change");

    let out = lead.team(json!({"message": "Review the diff", "mode": "review"})).await;
    assert!(out.starts_with("agent#2 started") && !out.contains("started fresh"), "{out}");
    assert_eq!(model_of(&lead.pool, &lead.delegate_sid("agent#2").await).await, (true, Some("mock:mid".into()), Some("medium".into())));

    let out = lead.team(json!({"message": "Where is parse?", "mode": "explore"})).await;
    assert!(out.starts_with("agent#3 started"), "{out}");
    assert_eq!(model_of(&lead.pool, &lead.delegate_sid("agent#3").await).await, (true, Some("mock:small".into()), None));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_full_agent_on_its_senders_model_still_forks() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    save_agent_model(Some("mock:lead"), Some("high"));
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let copy_mock = Arc::new(MockProvider::new(vec![]));
    let row = appv3_db::NewSession { model: Some("mock:lead".into()), thinking_level: Some("high".into()), ..Default::default() };
    let lead = start_lead_in(root, root.join("project"), common::CopyRouter::factory(lead_mock.clone(), copy_mock.clone()), row).await;
    appv3_db::save_message(&lead.pool, &lead.sid, appv3_db::NewMessage::user("Fix parse")).await.unwrap();

    let out = lead.team(json!({"message": "Fix parse"})).await;
    assert!(out.starts_with("agent#1 started") && !out.contains("started fresh"), "{out}");
    let child = lead.delegate_sid("agent#1").await;
    assert!(forked_rows(&lead.pool, &child).await > 0, "same model and level: a fork");
}
