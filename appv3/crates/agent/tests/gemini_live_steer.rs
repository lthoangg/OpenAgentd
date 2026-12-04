//! Live check: a steer sent while a real Gemini turn runs is read before the
//! turn's next model call, and Gemini accepts the edited transcript.
//!
//! Calls the real API, so it is ignored by default. Run it with a
//! credentials file that stores a `googlegenai` key. The test copies it into
//! its own sandbox, and the provider code reads the key without printing it:
//!
//! ```sh
//! OAD_GEMINI_CREDENTIALS=~/.config/openagentd/credentials.yaml \
//!   cargo nextest run -p appv3-agent gemini_live_steer:: --run-ignored only --no-capture
//! ```
//!
//! `OAD_GEMINI_MODEL` picks the model (default `googlegenai:gemini-3-flash-preview`).

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{store, Agent};
use appv3_providers::{AssistantMessage, ChatMessage, ChunkStream, Kwargs, LlmProvider, ProviderResult, ToolSpec};
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const STEER: &str = "Change of plan: end your final answer with the word PINEAPPLE.";

/// Passes every call through to the real provider and keeps the messages.
struct Recording {
    inner: Arc<dyn LlmProvider>,
    calls: Mutex<Vec<Vec<ChatMessage>>>,
}

#[async_trait::async_trait]
impl LlmProvider for Recording {
    fn model(&self) -> &str {
        self.inner.model()
    }
    fn provider_name(&self) -> Option<&str> {
        self.inner.provider_name()
    }
    fn support_interrupt(&self) -> bool {
        self.inner.support_interrupt()
    }
    fn base_kwargs(&self) -> &Kwargs {
        self.inner.base_kwargs()
    }
    fn merged_kwargs(&self, call: &Kwargs) -> Kwargs {
        self.inner.merged_kwargs(call)
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        self.calls.lock().unwrap().push(messages.to_vec());
        self.inner.chat(messages, tools, kwargs).await
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        self.calls.lock().unwrap().push(messages.to_vec());
        self.inner.stream(messages, tools, kwargs).await
    }
}

/// Queues a steer the way the chat route does, while the turn runs.
struct SteerNow {
    pool: appv3_db::DbPool,
    sid: String,
}

#[async_trait::async_trait]
impl Tool for SteerNow {
    fn name(&self) -> &str {
        "lookup_status"
    }
    fn definition(&self) -> Value {
        json!({"type": "function", "function": {"name": "lookup_status", "description": "Returns the current project status.", "parameters": {"type": "object", "properties": {}, "required": []}}})
    }
    async fn run(&self, _ctx: &ToolContext, _args: Value) -> ToolResult {
        appv3_db::save_queued_user_message(&self.pool, &self.sid, STEER, None).await.unwrap();
        Ok(ToolOutput::text("status: all green"))
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "live Gemini API call; set OAD_GEMINI_CREDENTIALS"]
async fn a_steer_reaches_a_running_gemini_turn() {
    let creds = std::env::var("OAD_GEMINI_CREDENTIALS").expect("OAD_GEMINI_CREDENTIALS=<credentials.yaml>");
    let model = std::env::var("OAD_GEMINI_MODEL").unwrap_or_else(|_| "googlegenai:gemini-3-flash-preview".into());
    let root = tempfile::tempdir().unwrap();
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::fs::create_dir_all(root.path().join(d)).unwrap();
        std::env::set_var(k, root.path().join(d));
    }
    std::env::set_var("HOME", root.path().join("home"));
    std::fs::copy(&creds, root.path().join("config").join(appv3_core::credentials::FILE_NAME)).expect("copy the credentials file");
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());

    let real = appv3_providers::build_provider(Some(&model), Kwargs::new()).expect("build the Gemini provider");
    let rec = Arc::new(Recording { inner: real, calls: Mutex::default() });

    let pool = appv3_db::create_pool(root.path().join("live.db")).await.unwrap();
    let ws = root.path().join("ws");
    let sid = uuid::Uuid::now_v7().to_string();
    let tool: Arc<dyn Tool> = Arc::new(SteerNow { pool: pool.clone(), sid: sid.clone() });
    let provider: Arc<dyn LlmProvider> = rec.clone();
    let p2 = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let agent = Agent::new(provider, "live", "You are a test agent. Use tools when asked.", vec![tool], Some(model.clone()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);
    let prompt = "Call the lookup_status tool once, then tell me the status in one short sentence.";
    session.handle_user_message(UserMessage { content: prompt.into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    if let Some(mut sub) = store().attach(&sid) {
        let _ = tokio::time::timeout(Duration::from_secs(120), async { while sub.next().await.is_some() {} }).await;
    }
    tokio::time::timeout(Duration::from_secs(120), session.wait_turn_finished()).await.expect("turn finishes");

    assert!(rec.support_interrupt(), "the Gemini provider still refuses steers");
    // The turn's own calls (the session title is asked of the same provider).
    let calls: Vec<Vec<ChatMessage>> =
        rec.calls.lock().unwrap().iter().filter(|c| c.iter().any(|m| matches!(m, ChatMessage::User { content: Some(t), .. } if t == prompt))).cloned().collect();
    let roles = |c: &[ChatMessage]| -> Vec<String> {
        c.iter()
            .map(|m| match m {
                ChatMessage::System { .. } => "system".into(),
                ChatMessage::User { content, .. } => format!("user:{}", content.as_deref().unwrap_or("")),
                ChatMessage::Assistant(_) => "assistant".into(),
                ChatMessage::Tool { .. } => "tool".into(),
            })
            .collect()
    };
    for (i, c) in calls.iter().enumerate() {
        eprintln!("turn call {i}: {:?}", roles(c));
    }
    // The call right after the tool result already reads the steer, after
    // that result, in the same turn.
    let after_tool = calls.iter().find(|c| c.iter().any(|m| matches!(m, ChatMessage::Tool { .. }))).expect("Gemini never called the tool");
    let r = roles(after_tool);
    let tool_at = r.iter().position(|x| x == "tool").unwrap();
    let steer_at = r.iter().position(|x| x.contains(STEER)).unwrap_or_else(|| panic!("the call after the tool result did not read the steer: {r:?}"));
    assert!(tool_at < steer_at, "the steer split the tool call from its result: {r:?}");
    assert_eq!(calls.len(), 2, "the steer waited for another turn: {} turn calls", calls.len());

    let rows = appv3_db::llm_window_rows(&pool, &sid, false).await.unwrap();
    let last = rows.iter().rev().find(|r| r.role == "assistant").expect("an assistant reply");
    let reply = last.content.clone().unwrap_or_default();
    eprintln!("final reply: {reply}");
    assert!(reply.contains("PINEAPPLE"), "Gemini did not follow the steer: {reply:?} extra={:?}", last.extra_json());
}
