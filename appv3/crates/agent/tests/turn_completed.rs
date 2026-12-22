//! A plugin's `turn.completed` hook fires once when a turn closes, with the
//! same `run_id` its tool hooks saw and the turn's final answer.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::plugins::{BeforeDecision, PluginCtx, ToolHooks, ToolPlugin, TurnCompletedCtx, TurnCompletedStatus};
use appv3_agent::service;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::tools::ask_human::AskHumanTool;
use appv3_agent::Agent;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{LlmProvider, ProviderError};
use appv3_tools::{Tool, ToolContext, ToolRef, ToolResult};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone, PartialEq, Eq)]
struct Completion {
    session_id: Option<String>,
    run_id: String,
    workspace: Option<String>,
    agent_name: String,
    status: TurnCompletedStatus,
    response_text: String,
}

#[derive(Default)]
struct Recorder {
    tool_runs: Mutex<Vec<String>>,
    completions: Mutex<Vec<Completion>>,
}

#[async_trait::async_trait]
impl ToolPlugin for Recorder {
    fn id(&self) -> &str {
        "turn-completed-recorder"
    }
    fn has_before(&self) -> bool {
        true
    }
    fn has_turn_completed(&self) -> bool {
        true
    }
    async fn before(&self, ctx: &PluginCtx<'_>, _args: &mut Value) -> Result<BeforeDecision, String> {
        self.tool_runs.lock().unwrap().push(ctx.run_id.to_string());
        Ok(BeforeDecision::Continue)
    }
    async fn turn_completed(&self, ctx: &TurnCompletedCtx<'_>) -> Result<(), String> {
        self.completions.lock().unwrap().push(Completion {
            session_id: ctx.session_id.map(String::from),
            run_id: ctx.run_id.to_string(),
            workspace: ctx.workspace.map(String::from),
            agent_name: ctx.agent_name.to_string(),
            status: ctx.status,
            response_text: ctx.response_text.to_string(),
        });
        Ok(())
    }
}

struct RecorderModule(Arc<Recorder>);

#[async_trait::async_trait]
impl appv3_kernel::Module for RecorderModule {
    fn id(&self) -> &str {
        "test-turn-completed"
    }
    fn register(&self, r: &mut appv3_kernel::Registrar) -> anyhow::Result<()> {
        r.add(ToolHooks(self.0.clone()));
        Ok(())
    }
}

async fn recorder() -> &'static Arc<Recorder> {
    static R: tokio::sync::OnceCell<Arc<Recorder>> = tokio::sync::OnceCell::const_new();
    R.get_or_init(|| async {
        let r = Arc::new(Recorder::default());
        let kernel = appv3_kernel::global();
        kernel.add(RecorderModule(r.clone())).unwrap();
        kernel.start("test-turn-completed").await.unwrap();
        r
    })
    .await
}

fn setup(root: &Path) {
    common::setup_roots(root);
}

fn workspace(root: &Path, name: &str) -> PathBuf {
    let ws = root.join(name);
    std::fs::create_dir_all(&ws).unwrap();
    ws
}

fn session_with(pool: appv3_db::DbPool, ws: &Path, provider: Arc<dyn LlmProvider>, tools: Vec<ToolRef>, parent: Option<String>) -> Arc<AgentSession> {
    let p = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p.clone()));
    let agent = Agent::new(provider, "code", "You are a test agent.", tools, Some("mock:mock".into()));
    AgentSession::new(agent, None, Some(ws.display().to_string()), pool, factory, parent)
}

async fn completions() -> Vec<Completion> {
    recorder().await.completions.lock().unwrap().clone()
}

async fn tool_runs() -> Vec<String> {
    recorder().await.tool_runs.lock().unwrap().clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_completed_turn_reports_the_tool_run_id_and_final_answer() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    recorder().await;
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = workspace(root.path(), "project");
    std::fs::write(ws.join("hello.txt"), "hello world\n").unwrap();
    let provider: Arc<dyn LlmProvider> =
        Arc::new(MockProvider::new(vec![MockProvider::tool_call("call_1", "read", r#"{"path":"hello.txt"}"#), MockProvider::text("The file says hello world.")]));
    let session = session_with(pool, &ws, provider, vec![Arc::new(appv3_tools::read::ReadTool)], None);
    let sid = uuid::Uuid::now_v7().to_string();

    session.handle_user_message(UserMessage { content: "hi".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    session.wait_turn_finished().await;

    let done = completions().await;
    assert_eq!(done.len(), 1, "{done:?}");
    let c = &done[0];
    assert_eq!(c.status, TurnCompletedStatus::Completed);
    assert_eq!(c.response_text, "The file says hello world.");
    assert_eq!(c.session_id.as_deref(), Some(sid.as_str()));
    assert_eq!(c.workspace.as_deref(), Some(ws.to_string_lossy().as_ref()));
    assert_eq!(c.agent_name, "code");
    assert!(!c.run_id.is_empty());
    assert_eq!(tool_runs().await, vec![c.run_id.clone()], "the completion names the run its tool hooks saw");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_turn_reports_the_error_without_an_answer() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    recorder().await;
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = workspace(root.path(), "project");
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockTurn::Error(ProviderError::Invalid("bad request".into()))]));
    let session = session_with(pool, &ws, provider, vec![], None);
    let sid = uuid::Uuid::now_v7().to_string();

    session.handle_user_message(UserMessage { content: "hi".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    session.wait_turn_finished().await;

    assert_eq!(session.state(), "error");
    let done = completions().await;
    assert_eq!(done.len(), 1, "{done:?}");
    assert_eq!(done[0].status, TurnCompletedStatus::Error);
    assert_eq!(done[0].response_text, "");
    assert!(!done[0].run_id.is_empty());
}

struct NeverEnds;

#[async_trait::async_trait]
impl Tool for NeverEnds {
    fn name(&self) -> &str {
        "never_ends"
    }
    async fn run(&self, _ctx: &ToolContext, _args: Value) -> ToolResult {
        std::future::pending().await
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stopped_turn_reports_once_even_when_close_and_stop_race() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    recorder().await;
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = workspace(root.path(), "project");
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockProvider::tool_call("call_1", "never_ends", "{}")]));
    let session = session_with(pool, &ws, provider, vec![Arc::new(NeverEnds)], None);
    let sid = uuid::Uuid::now_v7().to_string();

    session.handle_user_message(UserMessage { content: "build".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    common::wait_until_async("the tool to start", async || !tool_runs().await.is_empty()).await;
    service::interrupt_agent(&session, Some(&sid)).await;
    session.wait_turn_finished().await;

    let done = completions().await;
    assert_eq!(done.len(), 1, "close and stop must not both report it: {done:?}");
    assert_eq!(done[0].status, TurnCompletedStatus::Stopped);
    assert_eq!(done[0].response_text, "");
    assert_eq!(tool_runs().await, vec![done[0].run_id.clone()]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stopping_a_turn_paused_on_a_question_reports_it_stopped() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    recorder().await;
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = workspace(root.path(), "project");
    let sid = uuid::Uuid::now_v7().to_string();
    let ask = r#"{"questions": [{"question": "Which file?", "header": "File"}]}"#;
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockProvider::tool_call("ask_1", "ask_human", ask)]));
    let ask_human = Arc::new(AskHumanTool { session_id: sid.clone(), pool: pool.clone() });
    let session = session_with(pool.clone(), &ws, provider, vec![ask_human], None);

    session.handle_user_message(UserMessage { content: "pick one".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    common::wait_until_async("the question to open", async || session.state() == "waiting_input").await;
    assert!(appv3_db::get_pending_question(&pool, &sid).await.unwrap().is_some());
    assert!(completions().await.is_empty(), "a turn waiting on the user has not closed");

    service::interrupt_agent(&session, Some(&sid)).await;
    session.wait_turn_finished().await;

    let done = completions().await;
    assert_eq!(done.len(), 1, "{done:?}");
    assert_eq!(done[0].status, TurnCompletedStatus::Stopped);
    assert_eq!(done[0].session_id.as_deref(), Some(sid.as_str()));
    assert_eq!(tool_runs().await, vec![done[0].run_id.clone()]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_direct_session_stop_reports_once() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    recorder().await;
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = workspace(root.path(), "project");
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockProvider::tool_call("call_1", "never_ends", "{}")]));
    let session = session_with(pool, &ws, provider, vec![Arc::new(NeverEnds)], None);
    let sid = uuid::Uuid::now_v7().to_string();

    session.handle_user_message(UserMessage { content: "build".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    common::wait_until_async("the tool to start", async || !tool_runs().await.is_empty()).await;
    assert!(session.handle_stop().await);
    session.wait_turn_finished().await;

    let done = completions().await;
    assert_eq!(done.len(), 1, "{done:?}");
    assert_eq!(done[0].status, TurnCompletedStatus::Stopped);
    assert_eq!(tool_runs().await, vec![done[0].run_id.clone()]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn dismissing_a_paused_question_reports_the_turn_stopped_once() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    recorder().await;
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = workspace(root.path(), "project");
    let sid = uuid::Uuid::now_v7().to_string();
    let ask = r#"{"questions": [{"question": "Which file?", "header": "File"}]}"#;
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockProvider::tool_call("ask_1", "ask_human", ask)]));
    let ask_human = Arc::new(AskHumanTool { session_id: sid.clone(), pool: pool.clone() });
    let session = session_with(pool.clone(), &ws, provider, vec![ask_human], None);

    session.handle_user_message(UserMessage { content: "pick one".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    common::wait_until_async("the question to open", async || session.state() == "waiting_input").await;
    let question = appv3_db::get_pending_question(&pool, &sid).await.unwrap().unwrap();
    session.handle_question_dismiss(&question.id, "dismissed").await.unwrap();
    session.wait_turn_finished().await;

    let done = completions().await;
    assert_eq!(done.len(), 1, "{done:?}");
    assert_eq!(done[0].status, TurnCompletedStatus::Stopped);
    assert_eq!(tool_runs().await, vec![done[0].run_id.clone()]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_question_resume_keeps_the_run_id_and_answer_baseline() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    recorder().await;
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = workspace(root.path(), "project");
    let sid = uuid::Uuid::now_v7().to_string();
    let ask = r#"{"questions": [{"question": "Which file?", "header": "File"}]}"#;
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockProvider::tool_call("ask_1", "ask_human", ask), MockProvider::text("Fixed a.rs.")]));
    let ask_human = Arc::new(AskHumanTool { session_id: sid.clone(), pool: pool.clone() });
    let session = session_with(pool.clone(), &ws, provider, vec![ask_human], None);

    session.handle_user_message(UserMessage { content: "pick one".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    common::wait_until_async("the question to open", async || session.state() == "waiting_input").await;
    let question = appv3_db::get_pending_question(&pool, &sid).await.unwrap().unwrap();
    session.handle_question_answer(&question.id, &json!([["a.rs"]])).await.unwrap();
    session.wait_turn_finished().await;

    let done = completions().await;
    assert_eq!(done.len(), 1, "{done:?}");
    assert_eq!(done[0].status, TurnCompletedStatus::Completed);
    assert_eq!(done[0].response_text, "Fixed a.rs.");
    assert_eq!(tool_runs().await, vec![done[0].run_id.clone()], "the answer resumes the same run");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_member_session_reports_its_own_answer() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    recorder().await;
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = workspace(root.path(), "project");
    let parent = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
    let sid = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(sid), workspace: ws.display().to_string(), parent_session_id: Some(parent.id.clone()), ..Default::default() })
        .await
        .unwrap();
    let sid = sid.to_string();
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockProvider::text("Member answer.")]));
    let session = session_with(pool, &ws, provider, vec![], Some(parent.id));

    session.handle_user_message(UserMessage { content: "work".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    session.wait_turn_finished().await;

    let done = completions().await;
    assert_eq!(done.len(), 1, "{done:?}");
    assert_eq!(done[0].status, TurnCompletedStatus::Completed);
    assert_eq!(done[0].session_id.as_deref(), Some(sid.as_str()));
    assert_eq!(done[0].response_text, "Member answer.", "a member has no turn_floor, so its own baseline must find the answer");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_user_message_superseding_a_paused_question_reports_the_old_turn_stopped_once() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    recorder().await;
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = workspace(root.path(), "project");
    let sid = uuid::Uuid::now_v7().to_string();
    let ask = r#"{"questions": [{"question": "Which file?", "header": "File"}]}"#;
    let provider: Arc<dyn LlmProvider> =
        Arc::new(MockProvider::new(vec![MockProvider::tool_call("ask_1", "ask_human", ask), MockProvider::text("This belongs to the next turn.")]));
    let ask_human = Arc::new(AskHumanTool { session_id: sid.clone(), pool: pool.clone() });
    let session = session_with(pool.clone(), &ws, provider, vec![ask_human], None);

    // The message is first in line for the senders' lock, ahead of the turn
    // that needs it to let go of the session: it finds the question open and
    // the turn still pausing on it.
    let held = session.user_message_lock.lock().await;
    let mut send = std::pin::pin!(async {
        let _guard = session.lock_to_send().await;
        session.handle_user_message(UserMessage { content: "do this instead".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await
    });
    assert!(futures::poll!(send.as_mut()).is_pending());
    session.handle_user_message(UserMessage { content: "pick one".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    common::wait_until_async("the question to open", async || session.state() == "waiting_input").await;
    drop(held);
    tokio::time::timeout(std::time::Duration::from_secs(10), send).await.expect("the message is not stuck behind the pause").unwrap();
    session.wait_turn_finished().await;

    let done = completions().await;
    assert_eq!(done.len(), 2, "{done:?}");
    assert_eq!((done[0].status, done[0].response_text.as_str()), (TurnCompletedStatus::Stopped, ""));
    assert_eq!((done[1].status, done[1].response_text.as_str()), (TurnCompletedStatus::Completed, "This belongs to the next turn."));
    assert_ne!(done[0].run_id, done[1].run_id, "the superseding message starts a new run");
}
