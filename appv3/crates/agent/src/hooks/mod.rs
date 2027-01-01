//! Agent lifecycle hooks.
//!
//! [`Hook::wrap_system_prompt`] rewrites the system prompt (date, workspace
//! instructions), applied in hook order (outermost first). Tool calls run
//! [`Hook::before_tool`] (hook order) + [`Hook::after_tool`] (reverse order).

pub mod basic;
pub mod lsp;
pub mod otel;
pub mod publisher;
pub mod summarization;
pub mod title;

use crate::events::ProviderStatus;
use appv3_providers::{AssistantMessage, ChatCompletionChunk, ChatMessage, ToolCall};
use async_trait::async_trait;
use serde_json::{Map, Value};
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub type SharedMeta = Arc<Mutex<Map<String, Value>>>;

#[derive(Debug, Clone)]
pub struct RunContext {
    pub session_id: Option<String>,
    pub run_id: String,
    pub agent_name: String,
    /// Workspace root the turn runs in; recorded on the `agent_run`,
    /// `chat`, `execute_tool` and summarization spans so
    /// `/api/observability/*` can filter and break down by workspace.
    pub workspace: Option<String>,
}

pub struct AgentState {
    pub messages: Vec<ChatMessage>,
    /// Prompt tokens of the latest model call: what the summarization
    /// threshold compares.
    pub last_prompt_tokens: i64,
    pub metadata: SharedMeta,
    pub system_prompt: String,
    pub tool_names: Vec<String>,
    pub tool_defs: Vec<Value>,
    pub mode: RunMode,
    /// Set by a `before_model` hook to run the rest of the turn on another
    /// provider (a steer sent with another model or thinking level).
    pub model_switch: Option<ModelSwitch>,
    /// What the next model call goes to; `None` outside a run.
    pub active: Option<ActiveModel>,
    /// What the calls before a switch went to, until one is answered after it.
    pub previous: Option<ActiveModel>,
}

/// The provider and model a run's calls go to.
#[derive(Clone)]
pub struct ActiveModel {
    pub provider: Arc<dyn appv3_providers::LlmProvider>,
    pub model: Option<String>,
}

impl ActiveModel {
    /// The model id, or "primary" when the provider picks it.
    pub fn label(&self) -> String {
        self.model.clone().unwrap_or_else(|| "primary".into())
    }

    pub fn named(&self) -> Option<&str> {
        self.model.as_deref().filter(|s| !s.is_empty())
    }
}

/// What a run is for.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum RunMode {
    /// A turn: call the model until it answers.
    #[default]
    Conversation,
    /// `/compact` or idle compaction: the hooks prepare one model call, the
    /// summarization hook compacts the history (whatever its threshold
    /// says), and the run ends without calling the model.
    Compaction,
}

/// The provider, model and thinking level the rest of a run switches to.
pub struct ModelSwitch {
    pub provider: Arc<dyn appv3_providers::LlmProvider>,
    pub model_id: Option<String>,
    pub thinking_level: Option<String>,
}

impl AgentState {
    pub fn new(messages: Vec<ChatMessage>, system_prompt: String) -> Self {
        Self {
            messages,
            last_prompt_tokens: 0,
            metadata: Arc::new(Mutex::new(Map::new())),
            system_prompt,
            tool_names: vec![],
            tool_defs: vec![],
            mode: RunMode::Conversation,
            model_switch: None,
            active: None,
            previous: None,
        }
    }
    /// Messages visible to the LLM (no system, no excluded), as the model
    /// reads them (see [`summarization::model_view::for_model`]).
    pub fn messages_for_llm(&self) -> Vec<ChatMessage> {
        summarization::model_view::for_model(self.messages.iter().filter(|m| !m.meta().exclude_from_context && !matches!(m, ChatMessage::System { .. })))
    }
    pub fn meta_get(&self, key: &str) -> Option<Value> {
        self.metadata.lock().unwrap().get(key).cloned()
    }
    pub fn meta_str(&self, key: &str) -> Option<String> {
        self.meta_get(key).and_then(|v| v.as_str().map(String::from))
    }
    pub fn meta_pop(&self, key: &str) -> Option<Value> {
        self.metadata.lock().unwrap().shift_remove(key)
    }
}

/// Immutable per-LLM-call view.
#[derive(Debug, Clone)]
pub struct ModelRequest {
    pub messages: Vec<ChatMessage>,
    pub system_prompt: String,
}

/// Per-tool-call scratch space shared across `before_tool`/`after_tool`.
pub struct ToolCallScope {
    /// Id announced to the UI (resolved against streamed deltas).
    pub ui_id: String,
    pub started: Instant,
    pub output: Option<appv3_tools::OutputSink>,
    pub duration_ms: Option<f64>,
    pub mcp_app: Option<Value>,
    /// What the permission gate did, when it stepped in (see `agent/gate.rs`).
    pub permission: Option<&'static str>,
}

#[async_trait]
pub trait Hook: Send + Sync {
    /// The OTel hook drives the model/tool spans from `Agent::run`.
    fn as_otel(&self) -> Option<&otel::OtelHook> {
        None
    }
    async fn before_agent(&self, _ctx: &RunContext, _state: &mut AgentState) {}
    async fn after_agent(&self, _ctx: &RunContext, _state: &mut AgentState, _resp: &AssistantMessage) {}
    async fn before_model(&self, _ctx: &RunContext, _state: &mut AgentState, _req: &ModelRequest) -> Option<ModelRequest> {
        None
    }
    /// `wrap_model_call` system-prompt rewrite.
    async fn wrap_system_prompt(&self, _ctx: &RunContext, _state: &AgentState, prompt: String) -> String {
        prompt
    }
    /// Innermost `wrap_model_call` work that runs with the final system
    /// prompt (summarisation). Returns `true` when `state.messages` changed
    /// and the request window must be rebuilt.
    async fn before_model_call(&self, _ctx: &RunContext, _state: &mut AgentState, _system_prompt: &str) -> bool {
        false
    }
    /// The reply starts from nothing: the call's first request, or a retry
    /// after a cut one. What `on_model_delta` got since `before_model` no
    /// longer counts.
    async fn on_model_attempt(&self, _ctx: &RunContext) {}
    async fn on_model_delta(&self, _ctx: &RunContext, _state: &AgentState, _chunk: &ChatCompletionChunk) {}
    async fn after_model(&self, _ctx: &RunContext, _state: &mut AgentState, _resp: &mut AssistantMessage) {}
    async fn on_rate_limit(&self, _ctx: &RunContext, _retry_after: i64, _attempt: i64, _max_attempts: i64) {}
    async fn on_provider_retry(&self, _ctx: &RunContext, _info: &ProviderStatus) {}
    async fn on_provider_exhausted(&self, _ctx: &RunContext, _info: &ProviderStatus) {}
    /// Pre-execution half of `wrap_tool_call`. `Err(text)` short-circuits
    /// the call with that result (e.g. permission denied).
    async fn before_tool(&self, _ctx: &RunContext, _meta: &SharedMeta, _tc: &ToolCall, _scope: &mut ToolCallScope) -> Result<(), String> {
        Ok(())
    }
    /// Whether `before_tool` / `after_tool` also wrap the calls a `script`
    /// makes. A hook that draws transcript rows or reshapes results for the
    /// model says no: the script reads those results, the model does not.
    fn wraps_nested_calls(&self) -> bool {
        true
    }
    /// A call a `script` made has ended, whatever `wraps_nested_calls` says.
    /// The stream publisher tells the live feed here, so the UI refreshes
    /// what the call changed without drawing a card for it.
    async fn after_nested_tool(&self, _ctx: &RunContext, _tc: &ToolCall) {}
    /// Post-execution half of `wrap_tool_call` (runs innermost-first).
    async fn after_tool(&self, _ctx: &RunContext, _meta: &SharedMeta, _tc: &ToolCall, _scope: &mut ToolCallScope, _result: &mut String) {}
    /// A call still running when the user stopped the turn was dropped;
    /// `result` is the tool message recorded in its place (the output it
    /// had streamed, then a "Cancelled by the human" note). `after_tool` never
    /// runs for such a call.
    async fn on_tool_cancelled(&self, _ctx: &RunContext, _tc: &ToolCall, _result: &str, _duration_ms: Option<f64>) {}
}

pub type HookRef = Arc<dyn Hook>;
