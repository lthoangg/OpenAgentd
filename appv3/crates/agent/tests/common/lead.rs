//! A lead session for the delegation tests: the manager on a test factory,
//! one session in a workspace folder, and the `team` tool as that session
//! calls it. The manager is process-wide, so start one lead per test.

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::tools::team::TeamTool;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, ProviderError};
use appv3_tools::paths::WorkspacePaths;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

pub struct Lead {
    pub pool: appv3_db::DbPool,
    /// The folder the lead works in, as created (`ws` is it resolved).
    pub dir: PathBuf,
    pub ws: String,
    pub sid: String,
    pub session: Arc<AgentSession>,
}

/// Starts the manager on `factory` (database `root/oad.db`) and a lead
/// session in `dir`, which it creates. `row` fills the session row's other
/// fields, such as its model.
pub async fn start_lead_in(root: &Path, dir: PathBuf, factory: ProviderFactory, row: appv3_db::NewSession) -> Lead {
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory);
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), ..row }).await.unwrap();
    let session = manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
    Lead { pool, dir, ws, sid, session }
}

/// [`start_lead_in`] `root/project`, with a default session row.
pub async fn start_lead(root: &Path, factory: ProviderFactory) -> Lead {
    start_lead_in(root, root.join("project"), factory, Default::default()).await
}

impl Lead {
    /// The context the lead's tools run in.
    pub fn tool_ctx(&self) -> ToolContext {
        ToolContext {
            session_id: Some(self.sid.clone()),
            agent_name: "code".into(),
            tool_call_id: "c1".into(),
            paths: Arc::new(WorkspacePaths::new(&self.dir, Some(self.sid.clone()))),
            workspace: Some(self.ws.clone()),
            output: None,
            metadata: Default::default(),
            messages: None,
        }
    }

    /// What the lead's `team` tool answers to `args`.
    pub async fn team(&self, args: serde_json::Value) -> String {
        self.team_in(&self.tool_ctx(), args).await
    }

    /// [`Lead::team`] run in `ctx`.
    pub async fn team_in(&self, ctx: &ToolContext, args: serde_json::Value) -> String {
        text(TeamTool::new(self.sid.clone(), self.pool.clone()).run(ctx, args).await.expect("team ran"))
    }

    /// The API id of the session behind the lead's `handle`.
    pub async fn delegate_sid(&self, handle: &str) -> String {
        let link = appv3_db::get_delegation_by_handle(&self.pool, &self.sid, handle).await.unwrap().expect("a link");
        appv3_db::codec::api_uuid(&link.session_id)
    }

    /// The status of the lead's link to `handle`.
    pub async fn link_status(&self, handle: &str) -> String {
        appv3_db::get_delegation_by_handle(&self.pool, &self.sid, handle).await.unwrap().expect("a link").status
    }

    /// The user sends `text`; returns once the lead's turn has ended.
    pub async fn say(&self, text: &str) {
        self.session.handle_user_message(UserMessage { content: text.into(), session_id: self.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), self.session.wait_turn_finished()).await.expect("turn finishes");
    }
}

/// Sets the prompt-token count past which a turn summarises first.
pub fn set_threshold(tokens: i64) {
    let mut cfg = appv3_core::runtime_settings::load_runtime_settings().unwrap();
    cfg.summarization.prompt_token_threshold = Some(tokens);
    appv3_core::runtime_settings::save_runtime_settings(&cfg).unwrap();
}

/// The messages of a request as `role: text`, for comparing prefixes.
pub fn wire(messages: &[ChatMessage]) -> Vec<String> {
    messages.iter().map(|m| format!("{:?}: {}", std::mem::discriminant(m), m.content().unwrap_or_default())).collect()
}

/// A tool's text output; panics on any other kind, and on an error given as
/// a success.
pub fn text(out: ToolOutput) -> String {
    match out {
        ToolOutput::Text(t) if !t.starts_with("Error:") => t,
        ToolOutput::Failed(t) => t,
        other => panic!("expected text, got {other:?}"),
    }
}

/// A 429 whose reset is an hour away: the retry loop parks in the quota wait.
pub fn quota_429() -> MockTurn {
    MockTurn::Error(ProviderError::http(
        429,
        "https://api.example.test/v1/messages",
        r#"{"type":"error","error":{"type":"rate_limit_error","message":"Rate limited."}}"#.into(),
        vec![("retry-after".into(), "3600".into())],
    ))
}

/// Every user message `mock` was sent, call after call.
pub fn user_texts(mock: &MockProvider) -> Vec<String> {
    mock.calls
        .lock()
        .unwrap()
        .iter()
        .flat_map(|(messages, _, _)| messages.iter())
        .filter_map(|m| match m {
            ChatMessage::User { content: Some(c), .. } => Some(c.clone()),
            _ => None,
        })
        .collect()
}
