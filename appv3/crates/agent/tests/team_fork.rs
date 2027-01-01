//! `team` starts copies of the sending agent: the same system prompt and
//! tools byte for byte (so its requests read the sender's prompt cache) on
//! the sender's model. A fork, the default in the sender's checkout, also
//! starts with the sender's conversation up to the step that started it;
//! `fork=false` starts from the message alone. The manager is
//! process-wide, so each test sets up its own roots.

use crate::common;

use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_agent::workspace_note::{self, AnnounceEvent};
use appv3_db::NewMessage;
use appv3_providers::mock::MockProvider;
use appv3_providers::ChatMessage;
use appv3_tools::paths::WorkspacePaths;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use serde_json::{json, Value};
use std::sync::Arc;

use common::{wait_until, CopyRouter};

fn text(out: ToolOutput) -> String {
    match out {
        ToolOutput::Text(t) | ToolOutput::Failed(t) => t,
        other => panic!("expected text, got {other:?}"),
    }
}

fn system(call: &appv3_providers::mock::MockCall) -> String {
    match call.0.first() {
        Some(ChatMessage::System { content, .. }) => content.clone().unwrap_or_default(),
        other => panic!("no system message first: {other:?}"),
    }
}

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

fn assistant_call(id: &str, name: &str) -> NewMessage {
    let mut m = NewMessage::assistant(None);
    m.tool_calls = Some(json!([{"id": id, "type": "function", "function": {"name": name, "arguments": "{}"}}]));
    m
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_fork_starts_with_the_conversation_and_a_copy_with_the_message_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let copy_mock = Arc::new(MockProvider::new(vec![MockProvider::text("Fixed in src/lib.rs:3."), MockProvider::text("Callers: a.rs, b.rs.")]));
    let factory = CopyRouter::factory(lead_mock.clone(), copy_mock.clone());
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory);

    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("AGENTS.md"), "Run make verify.").unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let lead = id.to_string();
    appv3_db::create_session(
        &pool,
        appv3_db::NewSession { id: Some(id), workspace: ws.clone(), model: Some("mock:lead".into()), thinking_level: Some("high".into()), ..Default::default() },
    )
    .await
    .unwrap();
    // The lead's first turn was told its workspace, its project's
    // `AGENTS.md` and files, and the date before its prompt.
    workspace_note::transition(&pool, &lead, AnnounceEvent::sync(&ws)).await.unwrap();
    appv3_agent::skills_note::ensure(&pool, &lead, &ws).await.unwrap();
    appv3_agent::date_note::ensure(&pool, &lead).await.unwrap();
    let skills = appv3_agent::skills_note::full_text(&appv3_agent::skills::model_skills(Some(std::path::Path::new(&ws))));
    let opening = format!(
        "{}\n\n{}\n\n{}\n\n{skills}\n\n{}",
        workspace_note::first_note(&ws, false),
        workspace_note::instructions_note("AGENTS.md", "Run make verify.", false),
        appv3_agent::workspace_files::note(&dir).unwrap(),
        appv3_agent::date_note::text(appv3_agent::date_note::today())
    );
    let attribution = "<attribution>\nThe sender's attribution note.\n</attribution>";
    let mut note = NewMessage::user(attribution);
    note.kind = Some(appv3_db::kind::NOTE.into());
    note.pinned = Some(true);
    note.extra = json!({"hidden_from_user": true, (appv3_db::ATTRIBUTION_NOTE_KEY): true}).as_object().cloned();
    appv3_db::save_message(&pool, &lead, note).await.unwrap();
    // What the lead did so far: a finished step, an answer whose usage it
    // paid for, then the step that is calling `team` right now.
    appv3_db::save_message(&pool, &lead, NewMessage::user("Read src/lib.rs and fix the bug")).await.unwrap();
    appv3_db::save_message(&pool, &lead, assistant_call("c0", "read")).await.unwrap();
    let mut result = NewMessage::user("fn main() {}");
    result.role = "tool".into();
    result.tool_call_id = Some("c0".into());
    appv3_db::save_message(&pool, &lead, result).await.unwrap();
    let mut answer = NewMessage::assistant(Some("The bug is on line 3.".into()));
    answer.extra = Some(serde_json::Map::from_iter([("usage".to_string(), json!({"total_tokens": 900}))]));
    appv3_db::save_message(&pool, &lead, answer).await.unwrap();
    appv3_db::save_message(&pool, &lead, NewMessage::user("Go ahead")).await.unwrap();
    appv3_db::save_message(&pool, &lead, assistant_call("c9", "team")).await.unwrap();

    manager::get_or_start_agent_session(&ws, Some(&lead)).await.unwrap().expect("agent configured");
    let ctx = ToolContext {
        session_id: Some(lead.clone()),
        agent_name: "code".into(),
        tool_call_id: "c9".into(),
        paths: Arc::new(WorkspacePaths::new(&dir, Some(lead.clone()))),
        workspace: Some(ws.clone()),
        output: None,
        metadata: Arc::new(std::sync::Mutex::new(serde_json::Map::new())),
        messages: None,
    };
    let team = TeamTool::new(lead.clone(), pool.clone());

    // In this checkout, a fork by default.
    let out = text(team.run(&ctx, json!({"message": "Fix the bug on line 3"})).await.unwrap());
    assert!(out.starts_with("agent#1 started"), "{out}");
    wait_until("the fork's first request", || !copy_mock.calls.lock().unwrap().is_empty()).await;
    let fork_call = copy_mock.calls.lock().unwrap()[0].clone();
    let users = user_texts(&fork_call);
    // The fork reads the lead's own `<workspace>` and instructions notes,
    // and no others: it works in the same checkout.
    assert_eq!(users[0], format!("{opening}\n\n{attribution}\n\nRead src/lib.rs and fix the bug"), "{users:?}");
    assert_eq!(users.iter().map(|u| u.matches("<workspace>\n").count()).sum::<usize>(), 1, "{users:?}");
    assert_eq!(users.iter().map(|u| u.matches("<project_instructions").count()).sum::<usize>(), 1, "{users:?}");
    let task = users.last().unwrap();
    // The task follows the sender's last prompt, which it called `team` in
    // answer to; consecutive user messages go out as one.
    assert!(task.starts_with("Go ahead\n\n[You are a fork of the conversation above") && task.ends_with("\nFix the bug on line 3"), "{task}");
    let calls: Vec<String> = fork_call.0.iter().filter_map(|m| m.as_assistant()).flat_map(|a| a.tool_calls.iter().flatten().map(|c| c.id.clone())).collect();
    assert_eq!(calls, ["c0"], "the step that started the fork is not copied");

    let child = appv3_db::get_delegation_by_handle(&pool, &lead, "agent#1").await.unwrap().unwrap().session_id;
    let row = appv3_db::get_session(&pool, &child).await.unwrap().unwrap();
    assert_eq!((row.model.as_deref(), row.thinking_level.as_deref()), (Some("mock:lead"), Some("high")), "a copy runs its sender's model");
    assert_eq!(row.title.as_deref(), Some("agent#1"));
    let copied: Vec<Value> =
        appv3_db::llm_window_rows(&pool, &child, true).await.unwrap().iter().filter_map(|r| r.extra_json()).filter(|e| e.get("forked_from").is_some()).collect();
    assert_eq!(copied.len(), 11, "the lead's six notes and its five rows: {copied:?}");
    assert!(copied.iter().all(|e| e["forked_from"] == json!(lead) && e.get("usage").is_none()), "{copied:?}");

    // The lead reads the report; its request and the fork's open alike.
    wait_until("the lead's turn on the report", || !lead_mock.calls.lock().unwrap().is_empty()).await;
    let lead_call = lead_mock.calls.lock().unwrap()[0].clone();
    assert_eq!(system(&fork_call), system(&lead_call), "a copy's system prompt is its sender's");
    // Up to the fork's own task, its request is the lead's, byte for byte:
    // it reads the lead's prompt cache.
    let wire = |call: &appv3_providers::mock::MockCall| call.0.iter().map(|m| (m.role().to_string(), m.content().unwrap_or_default().to_string())).collect::<Vec<_>>();
    let (fork_wire, lead_wire) = (wire(&fork_call), wire(&lead_call));
    let shared = fork_wire.len() - 1;
    assert_eq!(fork_wire[..shared], lead_wire[..shared], "the fork's request must open with the lead's");
    assert_eq!(tool_names(&fork_call), tool_names(&lead_call), "a copy's tools are its sender's");
    assert!(tool_names(&fork_call).iter().any(|t| t == "ask_human"), "{:?}", tool_names(&fork_call));

    // fork=false: only the message.
    let out = text(team.run(&ctx, json!({"message": "List the callers of main", "fork": false})).await.unwrap());
    assert!(out.starts_with("agent#2 started"), "{out}");
    wait_until("the copy's first request", || copy_mock.calls.lock().unwrap().len() >= 2).await;
    let copy_call = copy_mock.calls.lock().unwrap()[1].clone();
    let users = user_texts(&copy_call);
    assert_eq!(users.len(), 1, "{users:?}");
    // Its own workspace and attribution notes, then the request.
    let notes_and_task = users[0].strip_prefix(&format!("{opening}\n\n<attribution>\n")).unwrap_or_else(|| panic!("{users:?}"));
    let (_, request) = notes_and_task.split_once("</attribution>\n\n").unwrap_or_else(|| panic!("{users:?}"));
    assert!(!users[0].contains(attribution), "a copy does not inherit the sender's note");
    assert!(request.starts_with("[You are a copy of the agent") && request.ends_with("\nList the callers of main"), "{users:?}");
    assert_eq!(system(&copy_call), system(&lead_call));
}
