//! A Stop that lands while a summary is being written lets the summary
//! finish: the work is saved, the turn ends right after it, and a message
//! sent with "Stop and send" runs on the compacted context. Before, the
//! force-stop grace period dropped the summary call mid-flight. A turn that
//! fails after its summary keeps it too.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::Agent;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{AssistantMessage, ChatMessage, ChunkStream, Kwargs, LlmProvider, ProviderError, ProviderResult, ToolSpec};
use std::sync::Arc;
use std::time::Duration;

/// Answers like `inner`; the second request (the summary) only after
/// `delay`, so it outlasts the stop grace period. The others answer at once.
struct Slow {
    inner: Arc<MockProvider>,
    delay: Duration,
    /// Requests started, counted before the delay.
    started: Arc<std::sync::atomic::AtomicUsize>,
}

#[async_trait::async_trait]
impl LlmProvider for Slow {
    fn model(&self) -> &str {
        self.inner.model()
    }
    fn provider_name(&self) -> Option<&str> {
        self.inner.provider_name()
    }
    fn base_kwargs(&self) -> &Kwargs {
        self.inner.base_kwargs()
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        tokio::time::sleep(self.delay).await;
        self.inner.chat(messages, tools, kwargs).await
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        if self.started.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 1 {
            tokio::time::sleep(self.delay).await;
        }
        self.inner.stream(messages, tools, kwargs).await
    }
}

struct Harness {
    pool: appv3_db::DbPool,
    sid: String,
    ws: String,
    session: Arc<AgentSession>,
    mock: Arc<MockProvider>,
    started: Arc<std::sync::atomic::AtomicUsize>,
}

impl Harness {
    fn started(&self) -> usize {
        self.started.load(std::sync::atomic::Ordering::SeqCst)
    }
}

/// A session whose first turn has ended, on a provider whose summary request takes `delay`.
async fn session_after_one_turn(root: &std::path::Path, turns: Vec<MockTurn>, delay: Duration) -> Harness {
    common::setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let ws = root.join("project");
    std::fs::create_dir_all(&ws).unwrap();
    let mock = Arc::new(MockProvider::new(turns));
    let started = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let provider: Arc<dyn LlmProvider> = Arc::new(Slow { inner: mock.clone(), delay, started: started.clone() });
    let p2 = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let agent = Agent::new(provider, "code", "You are a test agent.", vec![], Some("mock:mock".into()));
    let ws = ws.display().to_string();
    let session = AgentSession::new(agent, None, Some(ws.clone()), pool.clone(), factory, None);
    // Far shorter than the summary call: without the guard, Stop drops it.
    session.set_stop_grace(Duration::from_millis(100));
    let sid = uuid::Uuid::now_v7().to_string();
    session.handle_user_message(UserMessage { content: "hello".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), session.wait_turn_finished()).await.expect("first turn finishes");
    Harness { pool, sid, ws, session, mock, started }
}

/// The first turn's prompt already crosses this: the next turn compacts first.
fn summarise_from_the_next_turn() {
    let mut cfg = appv3_core::runtime_settings::load_runtime_settings().unwrap();
    cfg.summarization.prompt_token_threshold = Some(1);
    appv3_core::runtime_settings::save_runtime_settings(&cfg).unwrap();
}

async fn summaries(h: &Harness) -> Vec<String> {
    let rows = appv3_db::llm_window_rows(&h.pool, &h.sid, true).await.unwrap();
    rows.into_iter().filter(|r| r.kind == "summary").map(|r| r.content.unwrap_or_default()).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn image_compaction_survives_reopening_saved_history() {
    use appv3_db::{save_message, NewMessage};
    use serde_json::json;
    let tmp = tempfile::tempdir().unwrap();
    let h = session_after_one_turn(tmp.path(), vec![MockProvider::text("Hi"), MockProvider::text("Image summary")], Duration::ZERO).await;
    let mut call = NewMessage::assistant(None);
    call.tool_calls = Some(json!([{"id":"r","type":"function","function":{"name":"read","arguments":"{}"}}]));
    save_message(&h.pool, &h.sid, call).await.unwrap();
    let mut tool = NewMessage::tool("r", "read", "Read image");
    let image = json!({"type":"image_data","media_type":"image/png","data":"A".repeat(12 * 1024 * 1024)});
    tool.extra = Some(serde_json::Map::from_iter([("parts".into(), json!([image, image, image]))]));
    let saved = save_message(&h.pool, &h.sid, tool).await.unwrap();
    let before = saved.extra.as_ref().unwrap().len();
    h.session.handle_compact(&h.sid, Some(&h.ws)).await.unwrap();
    h.session.wait_turn_finished().await;
    assert_eq!(summaries(&h).await.len(), 1);
    let sid = h.sid.clone();
    h.pool.close().await;
    drop(h);
    let reopened = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let rows = appv3_agent::history::get_messages_for_llm(&reopened, &sid).await.unwrap();
    assert!(rows.iter().any(|m| m.meta().is_summary()));
    assert!(!rows.iter().any(|m| matches!(m, ChatMessage::Tool { .. })));
    let bytes: i64 = sqlx::query_scalar("SELECT length(extra) FROM session_messages WHERE id = ?").bind(saved.id).fetch_one(&reopened).await.unwrap();
    assert_eq!(bytes as usize, before);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_and_send_during_compact_keeps_the_summary() {
    let tmp = tempfile::tempdir().unwrap();
    let h = session_after_one_turn(
        tmp.path(),
        vec![MockProvider::text("Hi there."), MockProvider::text("SUMMARY-OF-THE-SESSION"), MockProvider::text("Next answer.")],
        Duration::from_millis(600),
    )
    .await;

    h.session.handle_compact(&h.sid, Some(&h.ws)).await.unwrap();
    // The summary request is in flight.
    common::wait_until("the summary request", || h.started() == 2).await;

    // Stop and send: stop (keeping a goal), then the message.
    tokio::time::timeout(Duration::from_secs(20), appv3_agent::service::interrupt_agent_keeping_goal(&h.session, Some(&h.sid))).await.expect("stop returns");
    assert!(h.session.wait_for_stop(Duration::from_secs(1)).await, "the stop returned only after the turn ended");
    assert_eq!(summaries(&h).await, vec!["SUMMARY-OF-THE-SESSION".to_string()], "the summary was saved");

    h.session.handle_user_message(UserMessage { content: "next".into(), session_id: h.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), h.session.wait_turn_finished()).await.expect("next turn finishes");
    let calls = h.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 3, "the message ran once");
    let request: Vec<String> = calls[2].0.iter().map(|m| m.content().unwrap_or_default().to_string()).collect();
    assert!(request.iter().any(|t| t.contains("SUMMARY-OF-THE-SESSION")), "the message runs on the compacted context: {request:?}");
    assert!(!request.iter().any(|t| t == "Hi there."), "the summarised reply is gone: {request:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_during_auto_compaction_keeps_the_summary() {
    let tmp = tempfile::tempdir().unwrap();
    let h = session_after_one_turn(
        tmp.path(),
        vec![MockProvider::text("Hi there."), MockProvider::text("SUMMARY-OF-THE-SESSION"), MockProvider::text("never sent")],
        Duration::from_millis(600),
    )
    .await;
    summarise_from_the_next_turn();

    h.session.handle_user_message(UserMessage { content: "more".into(), session_id: h.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    common::wait_until("the summary request", || h.started() == 2).await;
    assert!(h.session.handle_stop().await, "turn was running");
    tokio::time::timeout(Duration::from_secs(20), h.session.wait_turn_finished()).await.expect("turn ends");

    assert_eq!(summaries(&h).await, vec!["SUMMARY-OF-THE-SESSION".to_string()], "the summary was saved");
    assert_eq!(h.mock.calls.lock().unwrap().len(), 2, "the stopped turn made no model call after the summary");
}

/// A call that ends the turn with an error drops everything not saved yet.
/// The summary written just before it is paid for, so the next turn runs on
/// it instead of asking for another.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_summary_is_kept_when_the_call_after_it_fails() {
    let tmp = tempfile::tempdir().unwrap();
    let refused = MockTurn::Error(ProviderError::http(401, "https://provider.test/v1", "bad key".into(), vec![]));
    let h = session_after_one_turn(
        tmp.path(),
        vec![MockProvider::text("Hi there."), MockProvider::text("SUMMARY-OF-THE-SESSION"), refused, MockProvider::text("Next answer.")],
        Duration::ZERO,
    )
    .await;
    summarise_from_the_next_turn();
    for text in ["more", "again"] {
        h.session.handle_user_message(UserMessage { content: text.into(), session_id: h.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), h.session.wait_turn_finished()).await.expect("turn ends");
    }

    let calls = h.mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 4, "a reply, a summary, the refused call, and one call on the same summary");
    let request: Vec<&str> = calls[3].0.iter().filter_map(|m| m.content()).collect();
    assert!(request.iter().any(|t| t.contains("SUMMARY-OF-THE-SESSION")), "{request:?}");
    assert!(request.last().unwrap().contains("again"), "{request:?}");
}
