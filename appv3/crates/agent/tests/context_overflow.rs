//! A turn whose next request would not fit its model: the history is
//! summarised first, and when that fails the request still goes out in a form
//! that fits, or the turn ends saying why.

use crate::steer_model_switch::SteerWith;
use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{store, Agent};
use appv3_providers::mock::{MockCall, MockProvider, MockTurn};
use appv3_providers::{ChatMessage, LlmProvider, ProviderError};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// The model the turns here run on, and the prompt tokens it takes.
const SMALL: &str = "mock:small";
const SMALL_WINDOW: i64 = 40_000;
/// A model with room for what [`SMALL`] cannot take.
const LARGE: &str = "mock:large";

/// Fresh roots whose registry knows [`SMALL`]'s window, and a workspace with
/// `big.log`: with what a reply reading it had sent, too long for [`SMALL`].
fn workspace(root: &Path) -> std::path::PathBuf {
    workspace_on(root, SMALL)
}

/// [`workspace`] for a turn that starts on `model`.
fn workspace_on(root: &Path, model: &str) -> std::path::PathBuf {
    crate::common::setup_roots_on(root, model);
    let limit = |model: &str, window: i64| format!("{model}:\n  limits:\n    context_length: {window}\n");
    std::fs::write(root.join("config/model_registry.yaml"), limit(SMALL, SMALL_WINDOW) + &limit(LARGE, 200_000)).unwrap();
    let ws = root.join("project");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("big.log"), "0123456789\n".repeat(4_000)).unwrap();
    ws
}

/// `turn` as a reply to a prompt of `tokens`.
fn after_prompt_of(tokens: i64, turn: MockTurn) -> MockTurn {
    let MockTurn::Chunks(mut chunks) = turn else { panic!("a reply") };
    for usage in chunks.iter_mut().filter_map(|c| c.usage.as_mut()) {
        usage.prompt_tokens = tokens;
    }
    MockTurn::Chunks(chunks)
}

fn too_long() -> MockTurn {
    MockTurn::Error(ProviderError::http(400, "https://provider.test/v1", r#"{"error":{"message":"prompt is too long"}}"#.into(), vec![]))
}

fn read_big(prompt_tokens: i64) -> MockTurn {
    after_prompt_of(prompt_tokens, MockProvider::tool_call("r1", "read", r#"{"path": "big.log"}"#))
}

/// The text a request carries as the result of call `id`.
fn result_of<'a>(call: &'a MockCall, id: &str) -> &'a str {
    call.0.iter().find_map(|m| matches!(m, ChatMessage::Tool { tool_call_id, .. } if tool_call_id == id).then(|| m.content().unwrap())).expect("the call's result")
}

struct Ran {
    pool: appv3_db::DbPool,
    sid: String,
    /// The `error` event's message, when the turn ended with one.
    error: Option<String>,
}

/// One turn on [`SMALL`] in `ws`.
async fn turn(root: &Path, ws: &Path, on: Arc<MockProvider>) -> Ran {
    turn_steered(root, ws, (SMALL, on), None).await
}

/// One turn in `ws` that starts `on` a model. Its `steer_now` tool is a human
/// moving it `to` another one.
async fn turn_steered(root: &Path, ws: &Path, (model, on): (&str, Arc<MockProvider>), to: Option<(&'static str, Arc<MockProvider>)>) -> Ran {
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let first: Arc<dyn LlmProvider> = on.clone();
    let sid = uuid::Uuid::now_v7().to_string();
    let steer = SteerWith { pool: pool.clone(), sid: sid.clone(), model: to.as_ref().map(|t| t.0), thinking: None };
    let factory: ProviderFactory = Arc::new(move |model, _| {
        Ok(match &to {
            Some((name, provider)) if model == Some(*name) => provider.clone(),
            _ => on.clone(),
        } as Arc<dyn LlmProvider>)
    });
    let agent = Agent::new(first, "code", "You are a test agent.", vec![Arc::new(appv3_tools::read::ReadTool), Arc::new(steer)], Some(model.into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);
    session.handle_user_message(UserMessage { content: "Find the crash.".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    let mut error = None;
    if let Some(mut sub) = store().attach(&sid) {
        tokio::time::timeout(Duration::from_secs(20), async {
            while let Some(e) = sub.next().await {
                if e.event == "error" {
                    error = serde_json::from_str::<Value>(&e.data).ok().and_then(|v| v["message"].as_str().map(String::from));
                }
            }
        })
        .await
        .expect("the turn ends");
    }
    session.wait_turn_finished().await;
    Ran { pool, sid, error }
}

/// The summary that had to make room came back empty: the next request goes
/// out with its long results cut, and what is saved stays whole.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_needed_summary_sends_a_shorter_request() {
    let root = tempfile::tempdir().unwrap();
    let ws = workspace(root.path());
    let model = Arc::new(MockProvider::new(vec![read_big(30_000), MockProvider::text(""), MockProvider::text(""), MockProvider::text("It crashed at boot.")]));

    let ran = turn(root.path(), &ws, model.clone()).await;

    assert_eq!(ran.error, None);
    let calls = model.calls.lock().unwrap().clone();
    assert_eq!(calls.len(), 4, "the read, the summary that failed twice, the answer");
    let sent = result_of(&calls[3], "r1");
    assert!(sent.len() < 10_000 && sent.contains("left out"), "sent {} characters", sent.len());
    let rows = appv3_db::llm_window_rows(&ran.pool, &ran.sid, false).await.unwrap();
    let saved = rows.iter().find(|r| r.tool_call_id.as_deref() == Some("r1")).unwrap();
    assert_eq!(saved.content.as_ref().unwrap().len(), 44_000, "the saved result is whole");
}

/// Shortened and still refused: one error that says what to do, no loop.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_needed_summary_sends_a_shorter_request_once_and_then_says_why() {
    let root = tempfile::tempdir().unwrap();
    let ws = workspace(root.path());
    let model = Arc::new(MockProvider::new(vec![read_big(30_000), MockProvider::text(""), MockProvider::text(""), too_long()]));

    let ran = turn(root.path(), &ws, model.clone()).await;

    assert_eq!(model.calls.lock().unwrap().len(), 4, "not sent again");
    let error = ran.error.expect("the turn says why it ended");
    assert!(error.contains("too long for mock:small") && error.contains("larger context window") && error.contains("prompt is too long"), "{error}");
}

/// `turn`, ended with `reason`.
fn ending(turn: MockTurn, reason: &str) -> MockTurn {
    let MockTurn::Chunks(mut chunks) = turn else { panic!("a reply") };
    chunks.last_mut().unwrap().choices[0].finish_reason = Some(reason.into());
    MockTurn::Chunks(chunks)
}

/// The saved messages a later turn would load, after both tries at a summary
/// ended with `reason`.
async fn saved_after_two_summaries_ending(reason: &str) -> Vec<appv3_db::models::SessionMessage> {
    let root = tempfile::tempdir().unwrap();
    let ws = workspace(root.path());
    let part = || ending(MockProvider::text("## Goal\nFind the"), reason);
    let model = Arc::new(MockProvider::new(vec![read_big(30_000), part(), part(), MockProvider::text("It crashed at boot.")]));
    let ran = turn(root.path(), &ws, model).await;
    assert_eq!(ran.error, None);
    appv3_db::llm_window_rows(&ran.pool, &ran.sid, false).await.unwrap()
}

/// What a reloaded session reads after a summary that never finished.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unfinished_summary_is_not_installed_in_the_saved_history() {
    let rows = saved_after_two_summaries_ending("refusal").await;
    assert!(rows.iter().all(|r| r.kind != "summary"), "a refused summary was saved");
    assert!(rows.iter().any(|r| r.tool_call_id.as_deref() == Some("r1")), "the history is still read");
}

/// The one exception: the history does not fit the model any more, so part of
/// a summary, marked as such, is all that lets the session go on.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unfinished_summary_is_not_installed_unless_the_history_cannot_be_sent() {
    let rows = saved_after_two_summaries_ending("length").await;
    let summary = rows.iter().find(|r| r.kind == "summary").expect("the cut-off summary is kept");
    let text = summary.content.as_deref().unwrap();
    assert!(text.starts_with("## Goal\nFind the") && text.contains("cut off here"), "{text}");
}

/// A reply that reads `big.log` while the human moves the turn to another model.
fn read_big_and_steer(prompt_tokens: i64) -> MockTurn {
    after_prompt_of(prompt_tokens, MockProvider::tool_calls(&[("r1", "read", r#"{"path": "big.log"}"#), ("s1", "steer_now", "{}")]))
}

fn steer(prompt_tokens: i64) -> MockTurn {
    after_prompt_of(prompt_tokens, MockProvider::tool_call("s1", "steer_now", "{}"))
}

fn scripted(turns: Vec<MockTurn>) -> Arc<MockProvider> {
    Arc::new(MockProvider::new(turns))
}

/// The requests `model` got.
fn calls(model: &MockProvider) -> Vec<MockCall> {
    model.calls.lock().unwrap().clone()
}

/// The history is too long for the smaller model, so the model that still
/// takes it writes the summary, and the smaller one starts from that.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_switch_reaches_compaction_first_to_a_model_the_history_does_not_fit() {
    let root = tempfile::tempdir().unwrap();
    let ws = workspace_on(root.path(), LARGE);
    let large = scripted(vec![read_big_and_steer(35_000), MockProvider::text("The log is read.")]);
    let small = scripted(vec![MockProvider::text("It crashed at boot.")]);

    let ran = turn_steered(root.path(), &ws, (LARGE, large.clone()), Some((SMALL, small.clone()))).await;

    assert_eq!(ran.error, None);
    assert_eq!(calls(&large).len(), 2, "the read, then the summary");
    let sent = calls(&small);
    assert_eq!(sent.len(), 1, "only the answer");
    let text: Vec<&str> = sent[0].0.iter().filter_map(|m| m.content()).collect();
    assert!(text.iter().any(|t| t.contains("The log is read.")), "the summary is not in {text:?}");
    assert!(text.iter().map(|t| t.len()).sum::<usize>() < 20_000, "the history was sent too");
}

/// Past the smaller model's trigger but short enough for it: that model
/// writes the summary.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_switch_reaches_compaction_first_to_a_model_the_history_fits() {
    let root = tempfile::tempdir().unwrap();
    let ws = workspace_on(root.path(), LARGE);
    let large = scripted(vec![steer(33_000)]);
    let small = scripted(vec![MockProvider::text("The log is read."), MockProvider::text("It crashed at boot.")]);

    let ran = turn_steered(root.path(), &ws, (LARGE, large.clone()), Some((SMALL, small.clone()))).await;

    assert_eq!(ran.error, None);
    assert_eq!((calls(&large).len(), calls(&small).len()), (1, 2), "calls to the larger and the smaller model");
}

/// The larger model cannot be reached any more: the smaller one gets a
/// request cut to fit it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_switch_reaches_compaction_first_and_a_failed_summary_still_goes_on() {
    let root = tempfile::tempdir().unwrap();
    let ws = workspace_on(root.path(), LARGE);
    let signed_out = MockTurn::Error(ProviderError::http(401, "https://provider.test/v1", "signed out".into(), vec![]));
    let large = scripted(vec![read_big_and_steer(35_000), signed_out]);
    let small = scripted(vec![MockProvider::text("It crashed at boot.")]);

    let ran = turn_steered(root.path(), &ws, (LARGE, large.clone()), Some((SMALL, small.clone()))).await;

    assert_eq!(ran.error, None);
    let sent = calls(&small);
    assert_eq!(sent.len(), 1);
    assert!(result_of(&sent[0], "r1").len() < 10_000, "the long result was sent whole");
}

/// The larger model has room for everything, so nothing is summarised.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_switch_reaches_compaction_first_to_a_larger_model() {
    let root = tempfile::tempdir().unwrap();
    let ws = workspace_on(root.path(), SMALL);
    let small = scripted(vec![read_big_and_steer(35_000)]);
    let large = scripted(vec![MockProvider::text("It crashed at boot.")]);

    let ran = turn_steered(root.path(), &ws, (SMALL, small.clone()), Some((LARGE, large.clone()))).await;

    assert_eq!(ran.error, None);
    assert_eq!((calls(&small).len(), calls(&large).len()), (1, 1), "calls to the smaller and the larger model");
    assert_eq!(result_of(&calls(&large)[0], "r1").len(), 44_000);
}
