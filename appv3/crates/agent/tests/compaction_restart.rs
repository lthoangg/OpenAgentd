//! Notes compaction places before its summary (the full skill list, the
//! session plan) are saved there, so after a restart the history loads in
//! the order it was sent and the next request extends the one before it.

use crate::common;

use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_core::runtime_settings::{load_runtime_settings, save_runtime_settings};
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

fn write_skill(ws: &Path, name: &str, description: &str) {
    let dir = ws.join(".agents/skills").join(name);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("SKILL.md"), format!("---\nname: {name}\ndescription: {description}\n---\nbody\n")).unwrap();
}

fn set_threshold(value: i64) {
    let mut cfg = load_runtime_settings().unwrap();
    cfg.summarization.prompt_token_threshold = Some(value);
    save_runtime_settings(&cfg).unwrap();
}

/// What the provider reads of each message.
fn wire(messages: &[ChatMessage]) -> Vec<String> {
    messages
        .iter()
        .map(|m| match m {
            ChatMessage::Assistant(a) => format!("assistant: {:?} {:?}", a.content, a.tool_calls),
            other => format!("{}: {}", other.role(), other.content().unwrap_or_default()),
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn after_compaction_and_a_restart_the_next_request_extends_the_last_one() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    // A Chat session: compaction there keeps the last three answers, so the
    // summary goes before the first one it kept, not at the end.
    let project = tmp.path().join("home");
    let workspace = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();
    assert_eq!(appv3_core::settings::settings().workspace_mode(Some(&project)), "chat");
    write_skill(&project, "deploy", "Ship the app.");
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let mock = Arc::new(MockProvider::new(vec![
        MockProvider::text("A1."),
        MockProvider::text("A2."),
        MockProvider::text("A3."),
        MockProvider::text("A4."),
        MockProvider::text("Summary of one and two."),
        MockProvider::text("A5."),
        MockProvider::text("A6."),
    ]));
    let live = || {
        let provider: Arc<dyn LlmProvider> = mock.clone();
        let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
        let agent = loader::rebuild_agent_from_disk(&appv3_core::settings::settings().runtime_settings_path(), &factory).unwrap();
        AgentSession::new(agent, None, Some(workspace.clone()), pool.clone(), factory, None)
    };
    let send = |s: Arc<AgentSession>, sid: String, text: &'static str| async move {
        s.handle_user_message(UserMessage { content: text.into(), session_id: sid, origin: "user".into(), ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), s.wait_turn_finished()).await.expect("turn finishes");
    };
    let sid = uuid::Uuid::now_v7().to_string();

    set_threshold(100_000);
    let first = live();
    send(first.clone(), sid.clone(), "one").await;
    // A change note before "two", which the compaction below folds away and
    // restates as a full list before its summary.
    write_skill(&project, "review", "Review a change.");
    send(first.clone(), sid.clone(), "two").await;
    send(first.clone(), sid.clone(), "three").await;
    send(first.clone(), sid.clone(), "four").await;
    set_threshold(5);
    send(first.clone(), sid.clone(), "five").await;
    set_threshold(100_000);
    drop(first);

    send(live(), sid.clone(), "six").await;

    let calls = mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 7, "four turns, a summary, two turns");
    let (before, after) = (wire(&calls[5].0), wire(&calls[6].0));
    assert!(before.iter().any(|m| m.contains("Summary of one and two.")) && before.iter().any(|m| m.contains("A2.")), "turn five ran on the summary and kept answers: {before:#?}");
    let restated = appv3_agent::skills_note::full_text(&appv3_agent::skills::model_skills(Some(&project)));
    // Consecutive user messages go out as one, so the notes and the summary share a message.
    let text = before.join("\n");
    let (note, summary) = (text.find(&restated), text.find("Summary of one and two."));
    assert!(note.is_some() && note < summary, "the full skill list goes before the summary: {text}");
    assert_eq!(&after[..before.len()], &before[..], "the request after the restart starts with the one before it, unchanged");
}

/// The session log compaction writes is saved before its summary too, so a
/// restarted session still sends it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_session_log_is_still_sent_after_a_restart() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let project = tmp.path().join("project");
    std::fs::create_dir_all(&project).unwrap();
    let workspace = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();
    assert_eq!(appv3_core::settings::settings().workspace_mode(Some(&project)), "coding");
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let mock = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("c1", "read", r#"{"path":"missing.txt"}"#),
        MockProvider::text("A1."),
        MockProvider::text("Summary of one."),
        MockProvider::text("A2."),
        MockProvider::text("A3."),
    ]));
    let live = || {
        let provider: Arc<dyn LlmProvider> = mock.clone();
        let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
        let agent = loader::rebuild_agent_from_disk(&appv3_core::settings::settings().runtime_settings_path(), &factory).unwrap();
        AgentSession::new(agent, None, Some(workspace.clone()), pool.clone(), factory, None)
    };
    let send = |s: Arc<AgentSession>, sid: String, text: &'static str| async move {
        s.handle_user_message(UserMessage { content: text.into(), session_id: sid, origin: "user".into(), ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), s.wait_turn_finished()).await.expect("turn finishes");
    };
    let sid = uuid::Uuid::now_v7().to_string();

    set_threshold(100_000);
    let first = live();
    send(first.clone(), sid.clone(), "one").await;
    set_threshold(5);
    send(first.clone(), sid.clone(), "two").await;
    set_threshold(100_000);
    drop(first);

    send(live(), sid.clone(), "three").await;

    let calls = mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 5, "a tool turn, a summary, two turns");
    let (before, after) = (wire(&calls[3].0).join("\n"), wire(&calls[4].0).join("\n"));
    let (log, summary) = (before.find("<session_log>"), before.find("Summary of one."));
    assert!(log.is_some() && log < summary, "the log goes before the summary: {before}");
    assert!(before.contains("Failing\n- read: "), "the failed read is listed: {before}");
    assert!(after.contains("<session_log>") && after.find("<session_log>") < after.find("Summary of one."), "still sent after the restart: {after}");
}
