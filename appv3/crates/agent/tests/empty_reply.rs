//! What a turn does with a reply that has no answer in it: a model that only
//! thinks keeps its thinking when the turn ends on an error, and a turn that
//! a background command's report started may end quietly.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{store, Agent};
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatCompletionChunk, ChatCompletionDelta, LlmProvider, Usage};
use serde_json::{json, Map};
use std::sync::Arc;
use std::time::Duration;

fn stop(delta: ChatCompletionDelta) -> MockTurn {
    MockTurn::Chunks(vec![ChatCompletionChunk::delta(
        "mock",
        "mock",
        delta,
        Some("stop".into()),
        Some(Usage { prompt_tokens: 10, completion_tokens: 14, total_tokens: 24, ..Default::default() }),
    )])
}

/// The start of the note a thinking-only reply is retried with.
const NOTE: &str = "Your last reply ended inside your thinking";

fn empty() -> MockTurn {
    stop(ChatCompletionDelta::default())
}

fn thinking_only(thought: &str) -> MockTurn {
    stop(ChatCompletionDelta { reasoning_content: Some(thought.into()), ..Default::default() })
}

struct Run {
    _root: tempfile::TempDir,
    pool: appv3_db::DbPool,
    session: Arc<AgentSession>,
    provider: Arc<MockProvider>,
    sid: String,
}

async fn start(replies: Vec<MockTurn>) -> Run {
    let root = tempfile::tempdir().unwrap();
    common::setup_roots(root.path());
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("project");
    std::fs::create_dir_all(&ws).unwrap();
    let provider = Arc::new(MockProvider::new(replies));
    let as_dyn: Arc<dyn LlmProvider> = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(as_dyn.clone()));
    let agent = Agent::new(provider.clone(), "code", "You are a test agent.", vec![], Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);
    let sid = uuid::Uuid::now_v7().to_string();
    session.handle_user_message(UserMessage { content: "Fix the build.".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    Run { _root: root, pool, session, provider, sid }
}

/// The turn's events up to `done`.
async fn events(sid: &str) -> Vec<(String, String)> {
    let Some(mut sub) = store().attach(sid) else { return vec![] };
    let mut events = vec![];
    tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(e) = sub.next().await {
            events.push((e.event.clone(), e.data.clone()));
        }
    })
    .await
    .expect("stream ends with done");
    events
}

/// The reply a model gave with thinking and nothing else, every time, ends
/// the turn on an error after the retries; the thinking of the last one is
/// in the history.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_turn_that_ends_on_thinking_alone_keeps_the_thinking() {
    let r = start(vec![
        thinking_only("First thoughts."),
        thinking_only("Second thoughts."),
        thinking_only("Third thoughts."),
        thinking_only("Fourth thoughts."),
        MockProvider::text("never asked"),
    ])
    .await;
    let events = events(&r.sid).await;
    r.session.wait_turn_finished().await;

    assert!(events.iter().any(|(e, d)| e == "error" && d.contains("empty response 4 times in a row")), "{events:?}");
    assert_eq!(r.provider.calls.lock().unwrap().len(), 4);
    let rows = appv3_db::llm_window_rows(&r.pool, &r.sid, false).await.unwrap();
    let kept: Vec<_> = rows.iter().filter(|row| row.role == "assistant").filter_map(|row| row.reasoning_content.clone()).collect();
    assert_eq!(kept, vec!["Fourth thoughts.".to_string()]);
}

/// A background command's report starts a turn; if the model has nothing to
/// add, that turn ends quietly instead of failing after four calls.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_empty_reply_to_a_command_report_ends_the_turn_quietly() {
    let r = start(vec![MockProvider::text("Started."), empty(), MockProvider::text("never asked")]).await;
    r.session.wait_turn_finished().await;
    let extra = Map::from_iter([("from_agent".to_string(), json!("shell"))]);
    appv3_db::save_queued_user_message(&r.pool, &r.sid, "The build finished.", Some(extra)).await.unwrap();
    assert!(r.session.activate_queued_user_messages(&r.sid).await);
    r.session.wait_turn_finished().await;

    assert_eq!(r.provider.calls.lock().unwrap().len(), 2);
    assert_ne!(r.session.state(), "error");
}

/// The user's own message is different: an empty reply to it is an error.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_empty_reply_to_the_users_message_is_retried() {
    let r = start(vec![empty(), MockProvider::text("Answered.")]).await;
    r.session.wait_turn_finished().await;

    assert_eq!(r.provider.calls.lock().unwrap().len(), 2);
    assert_ne!(r.session.state(), "error");
}

/// The notes a thinking-only reply is retried with are saved with the turn
/// and come back, hidden from the user, when the next turn reloads the
/// session.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn thinking_only_notes_are_saved_and_sent_again_after_a_reload() {
    let r = start(vec![thinking_only("Hm."), thinking_only("Hmm."), MockProvider::text("Four."), MockProvider::text("Six.")]).await;
    r.session.wait_turn_finished().await;

    let rows = appv3_db::llm_window_rows(&r.pool, &r.sid, false).await.unwrap();
    let first = rows.iter().position(|row| row.content.as_deref().is_some_and(|c| c.starts_with(NOTE))).expect("a saved note");
    let saved: Vec<_> = rows[first..]
        .iter()
        .map(|row| (row.role.as_str(), row.content.as_deref().unwrap_or_default().starts_with(NOTE), row.extra_json().is_some_and(|e| e["hidden_from_user"] == json!(true))))
        .collect();
    assert_eq!(saved, [("user", true, true), ("user", true, true), ("assistant", false, false)], "the notes sit before the answer");

    r.session.handle_user_message(UserMessage { content: "And 3+3?".into(), session_id: r.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    r.session.wait_turn_finished().await;

    let calls = r.provider.calls.lock().unwrap();
    assert_eq!(calls.len(), 4);
    let sent: usize = calls[3].0.iter().map(|m| m.content().unwrap_or_default().matches(NOTE).count()).sum();
    assert_eq!(sent, 2, "the reloaded turn's request carries both notes");
}
