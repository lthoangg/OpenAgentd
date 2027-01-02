//! Retry after an error stopped a run: it goes on from the step that failed,
//! on the model picked since, and keeps every step and file before it.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::Agent;
use appv3_db::SessionUpdate;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, LlmProvider, ProviderError};
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Writes `done.txt` in the workspace.
struct Work;

#[async_trait]
impl Tool for Work {
    fn name(&self) -> &str {
        "work"
    }
    async fn run(&self, ctx: &ToolContext, _args: Value) -> ToolResult {
        std::fs::write(std::path::Path::new(ctx.workspace.as_deref().unwrap()).join("done.txt"), "step one").unwrap();
        Ok(ToolOutput::text("worked"))
    }
}

fn out_of_usage() -> MockTurn {
    MockTurn::Error(ProviderError::Http {
        status: 429,
        body: json!({"error": {"type": "insufficient_quota", "message": "You exceeded your current quota."}}).to_string(),
        headers: vec![],
        message: "HTTP 429".into(),
    })
}

struct Chat {
    session: Arc<AgentSession>,
    mock: Arc<MockProvider>,
    /// The models asked for, in order.
    models: Arc<Mutex<Vec<String>>>,
    pool: appv3_db::DbPool,
    sid: String,
    ws: std::path::PathBuf,
    _root: tempfile::TempDir,
}

impl Chat {
    async fn start(turns: Vec<MockTurn>) -> Self {
        let root = tempfile::tempdir().unwrap();
        common::setup_roots(root.path());
        let pool = appv3_db::create_pool(root.path().join("chat.db")).await.unwrap();
        let ws = root.path().join("project");
        std::fs::create_dir_all(&ws).unwrap();
        let mock = Arc::new(MockProvider::new(turns));
        let provider: Arc<dyn LlmProvider> = mock.clone();
        let models = Arc::new(Mutex::new(vec![]));
        let (made, asked) = (provider.clone(), models.clone());
        let factory: ProviderFactory = Arc::new(move |model, _| {
            asked.lock().unwrap().extend(model.map(String::from));
            Ok(made.clone())
        });
        let agent = Agent::new(provider, "lead", "You are a test agent.", vec![Arc::new(Work)], Some("mock:mock".into()));
        let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);
        let sid = uuid::Uuid::now_v7().to_string();
        session.handle_user_message(UserMessage { content: "build it".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
        let chat = Self { session, mock, models, pool, sid, ws, _root: root };
        chat.finish().await;
        chat
    }

    async fn finish(&self) {
        tokio::time::timeout(Duration::from_secs(20), self.session.wait_turn_finished()).await.expect("the turn finishes");
    }

    async fn retry(&self) {
        self.session.handle_continue(&self.sid, None, None, None).await.unwrap();
        self.finish().await;
    }

    async fn error(&self) -> Option<String> {
        appv3_db::get_session(&self.pool, &self.sid).await.unwrap().unwrap().last_error
    }

    /// What model call `n` read.
    fn read(&self, n: usize) -> Vec<ChatMessage> {
        self.mock.calls.lock().unwrap()[n].0.clone()
    }
}

#[tokio::test]
async fn a_run_out_of_usage_goes_on_from_the_step_that_failed_on_the_new_model() {
    let chat = Chat::start(vec![MockProvider::tool_call("a", "work", "{}"), out_of_usage(), MockProvider::text("All done.")]).await;
    assert!(chat.error().await.is_some(), "the run stopped on the error");

    appv3_db::update_session(&chat.pool, &chat.sid, SessionUpdate { model: Some(Some("mock:other".into())), ..Default::default() }).await.unwrap();
    chat.retry().await;

    assert_eq!(chat.error().await, None);
    let read = chat.read(2);
    assert!(matches!(read.last(), Some(ChatMessage::Tool { .. })), "it goes on from the finished step: {:?}", read.last());
    let prompts = read.iter().filter(|m| m.content().is_some_and(|c| c.contains("build it"))).count();
    assert_eq!(prompts, 1, "the prompt is not sent again");
    assert_eq!(std::fs::read_to_string(chat.ws.join("done.txt")).unwrap(), "step one", "its files stay");
    assert_eq!(chat.models.lock().unwrap().last().map(String::as_str), Some("mock:other"));
}

/// Some providers refuse a request that ends on a reply.
#[tokio::test]
async fn a_run_that_stopped_on_a_saved_reply_is_told_to_go_on() {
    let chat = Chat::start(vec![MockProvider::text("Half an ans"), MockProvider::text("wer.")]).await;

    chat.retry().await;

    let read = chat.read(1);
    let Some(ChatMessage::User { content: Some(note), meta, .. }) = read.last() else { panic!("the request ends on a reply: {:?}", read.last()) };
    assert!(note.contains("Continue from where you left off"), "{note}");
    assert_eq!(meta.extra.as_ref().unwrap()["hidden_from_user"], true, "the transcript does not show it");
}
