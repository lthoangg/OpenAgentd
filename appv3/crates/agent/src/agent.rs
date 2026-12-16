//! The agent loop. Running one tool call lives in `dispatch`.

mod dispatch;
mod gate;
use dispatch::ToolProgress;

use crate::checkpointer::Checkpointer;
use crate::errors::AgentError;
use crate::hooks::otel::RunEnd;
use crate::hooks::{AgentState, HookRef, ModelRequest, RunContext};
use crate::streaming::{stream_and_assemble, ModelError, StreamArgs};
use crate::util::Event;
use appv3_providers::{usage::usage_to_dict, AssistantMessage, ChatMessage, ContentBlock, LlmProvider, MessageMeta, ToolCall, Usage};
use appv3_tools::{Suspension, ToolContext, ToolRef, ToolSet, WorkspacePaths};
use futures::stream::{FuturesUnordered, StreamExt};
use serde_json::{json, Map, Value};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

pub const MAX_AGENT_ITERATIONS: usize = 5000;
/// Tool calls that run at once, in a step and inside one `script`; the rest
/// wait for a slot, so none is dropped.
pub const MAX_CONCURRENT_TOOLS: usize = 25;
pub const ASK_HUMAN: &str = "ask_human";
pub const PLAN: &str = crate::tools::plan::PLAN_TOOL;
pub const SCRIPT: &str = crate::tools::script::SCRIPT_TOOL;
pub const ASK_MERGED_INTO_PRIMARY: &str = "Merged into your other ask_human call — the user sees a single card with every question.";
pub const SUBMIT_DEFERRED: &str = "Not submitted: this response also asks the user a question. Call plan with submit: true after they answer.";
pub const SUBMIT_MERGED: &str = "Merged into your later plan submission in this response.";
/// Turn metadata key: a scheduled task started this turn, so nobody is there
/// to answer `ask_human` or review a plan. Both tools stay listed (the tool
/// definitions are part of the cached prompt prefix): `ask_human` refuses,
/// and `plan` saves without opening a review.
pub const UNATTENDED_META: &str = "unattended";
/// Turn metadata key beside [`UNATTENDED_META`]: why nobody is there.
const UNATTENDED_REASON_META: &str = "unattended_reason";

/// Why nobody is there to answer a turn. The run's metadata carries it as
/// [`UNATTENDED_META`] `true` plus `unattended_reason` (absent for a
/// scheduled task); [`Self::insert_into`] and [`Self::of`] are the only code
/// that spells that pair, so a reason never travels without the flag.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unattended {
    /// A scheduled task started the turn.
    Scheduled,
    /// A one-shot `agentd run`.
    Run,
    /// A goal turn, while goals may not ask.
    Goal,
    /// A delegated session: its sender, not a person, reads it.
    Delegate,
}

impl Unattended {
    fn reason(self) -> Option<&'static str> {
        match self {
            Self::Scheduled => None,
            Self::Run => Some("run"),
            Self::Goal => Some("goal"),
            Self::Delegate => Some("delegate"),
        }
    }

    pub(crate) fn insert_into(self, meta: &mut Map<String, Value>) {
        meta.insert(UNATTENDED_META.into(), Value::Bool(true));
        if let Some(reason) = self.reason() {
            meta.insert(UNATTENDED_REASON_META.into(), Value::from(reason));
        }
    }

    /// The turn's reason, or `None` when someone is there. An unknown
    /// reason reads as a scheduled task, the wording that names no one.
    pub(crate) fn of(meta: &Map<String, Value>) -> Option<Self> {
        if !meta.get(UNATTENDED_META).and_then(Value::as_bool).unwrap_or(false) {
            return None;
        }
        Some(match meta.get(UNATTENDED_REASON_META).and_then(Value::as_str) {
            Some("run") => Self::Run,
            Some("goal") => Self::Goal,
            Some("delegate") => Self::Delegate,
            _ => Self::Scheduled,
        })
    }

    /// What a tool that waits on a person answers in such a turn.
    fn refusal(self, tool: &str) -> String {
        match self {
            Self::Goal => crate::prompts::s("goal_unattended_refusal").replace("{tool}", tool),
            Self::Delegate => format!(
                "Error: Tool '{tool}' is unavailable: you work for the agent that sent your task, and the user is not following this session. Decide what you can; if you need a decision, end your turn with the question as your final answer."
            ),
            Self::Run | Self::Scheduled => {
                let why = if self == Self::Run { "this is a one-shot run" } else { "a scheduled task started this turn" };
                format!("Error: Tool '{tool}' is unavailable: {why}, so nobody is there to answer. Decide on your own and explain your choices in your final reply.")
            }
        }
    }
}
/// Key of a user message's `extra`: `agentd run` sent it through a running
/// server, so its turn is unattended as an in-process run's is (see
/// [`mark_one_shot_run`]).
pub const ONE_SHOT_RUN_EXTRA: &str = "one_shot_run";

static ONE_SHOT_RUN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// `agentd run` calls this: the process runs one turn for a caller that
/// cannot answer, so every turn in it is unattended.
pub fn mark_one_shot_run() {
    ONE_SHOT_RUN.store(true, std::sync::atomic::Ordering::Relaxed);
}

pub(crate) fn is_one_shot_run() -> bool {
    ONE_SHOT_RUN.load(std::sync::atomic::Ordering::Relaxed)
}

/// A `plan` call that also submits the plan for review.
fn submits_plan(call: &ToolCall) -> bool {
    call.function.name == PLAN && crate::tools::plan::submits(&call.function.arguments)
}

fn waits_on_a_person(call: &ToolCall) -> bool {
    call.function.name == ASK_HUMAN || submits_plan(call) || opens_confirm(call)
}

/// A call that changes setup only after the user confirms it on a card.
fn opens_confirm(call: &ToolCall) -> bool {
    crate::confirm::opens(&call.function.name, &call.function.arguments)
}

/// Hidden notes after a reply hit `max_tokens`, with and without a tool call.
pub const TRUNCATED_TOOL_CALL_NOTICE: &str = "Error: Your tool call was truncated and could not be executed because you exceeded the maximum output token limit (max_tokens). Retry in smaller steps, for example several smaller `patch` calls instead of one large one.";
pub const TRUNCATED_REPLY_NOTICE: &str =
    "Error: Your response was cut off because you exceeded the maximum output token limit (max_tokens). Please continue your response from where you left off.";
/// A tool call that streaming could not assemble: its name or JSON arguments
/// were incomplete. Reasoning alone is not an answer, so this goes back to the
/// model as a hidden note and the turn continues.
pub const DROPPED_TOOL_CALL_NOTICE: &str = "Error: Your tool call could not be executed because it was incomplete or its arguments were not valid JSON. Retry the call with a tool name and complete, valid JSON arguments.";

/// Tool names only the session injects; an agent config cannot claim them.
const RESERVED_TOOLS: [&str; 3] = [ASK_HUMAN, PLAN, crate::tools::plan::LEGACY_SUBMIT_PLAN_TOOL];

#[derive(Clone)]
pub struct Agent {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub provider: Arc<dyn LlmProvider>,
    pub model_id: Option<String>,
    /// The level `provider` was built with (agent config), if any.
    pub thinking_level: Option<String>,
    pub system_prompt: String,
    pub tools: ToolSet,
    pub mcp_servers: Vec<String>,
    pub max_iterations: usize,
    pub source_path: Option<PathBuf>,
    pub config_stamp: Vec<(PathBuf, Option<i128>)>,
}

impl Agent {
    pub fn new(provider: Arc<dyn LlmProvider>, name: &str, system_prompt: &str, tools: Vec<ToolRef>, model_id: Option<String>) -> Self {
        let mut set = ToolSet::new();
        for t in tools {
            if RESERVED_TOOLS.contains(&t.name()) {
                tracing::warn!("reserved_tool_name_rejected agent={} tool={}", name, t.name());
                continue;
            }
            set.add(t);
        }
        Self {
            id: uuid::Uuid::now_v7().to_string(),
            name: name.to_string(),
            description: None,
            provider,
            model_id,
            thinking_level: None,
            system_prompt: system_prompt.to_string(),
            tools: set,
            mcp_servers: vec![],
            max_iterations: MAX_AGENT_ITERATIONS,
            source_path: None,
            config_stamp: vec![],
        }
    }
}

pub struct RunOptions<'a> {
    pub session_id: Option<String>,
    pub metadata: Map<String, Value>,
    pub hooks: Vec<HookRef>,
    pub injected_tools: Vec<ToolRef>,
    pub interrupt: Option<Event>,
    pub hard_cancel: Option<Event>,
    pub checkpointer: Option<&'a Checkpointer>,
    pub provider: Option<Arc<dyn LlmProvider>>,
    pub model_id: Option<String>,
    pub paths: Arc<WorkspacePaths>,
    pub workspace: Option<String>,
}

#[derive(Debug, Default)]
pub struct RunOutcome {
    pub messages: Vec<ChatMessage>,
    /// Run metadata written by the loop (`question_suspended`).
    pub metadata: Map<String, Value>,
}

struct ToolRunResult {
    text: String,
    parts: Option<Vec<ContentBlock>>,
    mcp_app: Option<Value>,
    duration_ms: Option<f64>,
    /// What the permission gate did (`extra.permission` on the tool row).
    permission: Option<&'static str>,
}

/// Ends the run's `agent_run` span when the run's future is dropped (a
/// hard stop) or panics. A run that returns ends it in [`Agent::run`]
/// first, which makes this a no-op.
pub(crate) struct RunSpanGuard(Vec<HookRef>);

impl RunSpanGuard {
    pub(crate) fn new(hooks: Vec<HookRef>) -> Self {
        Self(hooks)
    }

    fn end(&self, outcome: RunEnd<'_>) {
        if let Some(o) = self.0.iter().find_map(|h| h.as_otel()) {
            o.end_run(outcome);
        }
    }
}

impl Drop for RunSpanGuard {
    fn drop(&mut self) {
        self.end(RunEnd::Cancelled);
    }
}

enum Dispatch {
    Ok,
    Cancelled,
    Suspended,
}

fn round3(x: f64) -> f64 {
    appv3_core::pymath::py_round(x, 3)
}

fn has_payload(a: &AssistantMessage) -> bool {
    a.content.as_deref().map(|c| !c.trim().is_empty()).unwrap_or(false) || a.tool_calls.as_ref().map(|t| !t.is_empty()).unwrap_or(false)
}

fn tool_msg(tc: &ToolCall, content: &str) -> ChatMessage {
    ChatMessage::Tool { content: Some(content.to_string()), tool_call_id: tc.id.clone(), name: Some(tc.function.name.clone()), parts: None, meta: MessageMeta::default() }
}

/// A user message the model reads and the transcript hides: a note from the
/// loop itself, with any extra marker keys.
fn hidden_note(content: &str, markers: &[&str]) -> ChatMessage {
    let mut e = Map::from_iter([("hidden_from_user".to_string(), json!(true))]);
    for m in markers {
        e.insert((*m).to_string(), json!(true));
    }
    ChatMessage::User { content: Some(content.to_string()), parts: None, meta: MessageMeta { extra: Some(e), ..MessageMeta::default() } }
}

/// Back-to-back retries of one kind in a run (an empty reply, a tool call
/// streaming could not assemble). Progress resets it; the turn fails once
/// [`Self::CAP`] retries in a row are spent.
#[derive(Default)]
struct RetryBudget {
    used: u32,
}

impl RetryBudget {
    const CAP: u32 = 3;

    /// Counts one retry; `false` when it is over the cap.
    fn take(&mut self) -> bool {
        self.used += 1;
        self.used <= Self::CAP
    }

    fn reset(&mut self) {
        self.used = 0;
    }
}

/// Merge duplicate question calls into the primary call.
fn merge_question_calls(primary: &mut ToolCall, dups: &[ToolCall]) {
    let parse = |s: &str| serde_json::from_str::<Value>(if s.is_empty() { "{}" } else { s });
    let Ok(mut merged) = parse(&primary.function.arguments) else {
        return;
    };
    let mut qs: Vec<Value> = merged.get("questions").and_then(|q| q.as_array()).cloned().unwrap_or_default();
    for tc in dups {
        match parse(&tc.function.arguments) {
            Ok(v) => qs.extend(v.get("questions").and_then(|q| q.as_array()).cloned().unwrap_or_default()),
            Err(_) => return,
        }
    }
    qs.truncate(4);
    if let Some(o) = merged.as_object_mut() {
        o.insert("questions".into(), Value::Array(qs));
        primary.function.arguments = merged.to_string();
    }
}

impl Agent {
    async fn sync(cp: Option<&Checkpointer>, ctx: &RunContext, state: &mut AgentState) {
        if let Some(c) = cp {
            c.sync(ctx, state).await;
        }
    }

    async fn system_prompt_for_call(hooks: &[HookRef], ctx: &RunContext, state: &AgentState, base: String) -> String {
        let mut p = base;
        for h in hooks {
            p = h.wrap_system_prompt(ctx, state, p).await;
        }
        p
    }

    /// Innermost model-call prep: final prompt + `before_model_call` hooks.
    async fn prepare_call(hooks: &[HookRef], ctx: &RunContext, state: &mut AgentState, mut req: ModelRequest) -> ModelRequest {
        let prompt = Self::system_prompt_for_call(hooks, ctx, state, req.system_prompt.clone()).await;
        let mut changed = false;
        for h in hooks {
            changed |= h.before_model_call(ctx, state, &prompt).await;
        }
        if changed {
            req.messages = state.messages_for_llm();
        }
        req.system_prompt = prompt;
        req
    }

    /// `Agent.run` for one turn.
    pub async fn run(&self, history: Vec<ChatMessage>, opts: RunOptions<'_>) -> Result<RunOutcome, AgentError> {
        // A fresh contextvar-like slot: the OTel hook attaches the agent_run
        // span to it for the rest of the run.
        let guard = RunSpanGuard::new(opts.hooks.clone());
        let stop = opts.interrupt.clone();
        let result = appv3_core::otel::inherit(self.run_inner(history, opts)).await;
        // Every run ends its span here, including compaction-only and failed
        // runs. A soft Stop returns Ok with the partial answer, so the stop
        // event (not the result) marks it cancelled.
        match &result {
            Ok(_) if stop.as_ref().is_some_and(Event::is_set) => guard.end(RunEnd::Cancelled),
            Ok(_) => guard.end(RunEnd::Ok),
            Err(AgentError::Cancelled) => guard.end(RunEnd::Cancelled),
            Err(e) => {
                let (name, qualified) = crate::errors::python_exception_names(e);
                guard.end(RunEnd::Err(name, &qualified, &e.to_string()));
            }
        }
        result
    }

    async fn run_inner(&self, history: Vec<ChatMessage>, opts: RunOptions<'_>) -> Result<RunOutcome, AgentError> {
        let mut provider = opts.provider.clone().unwrap_or_else(|| self.provider.clone());
        let mut active_model = opts.model_id.clone().or_else(|| self.model_id.clone());
        let hooks = opts.hooks.clone();
        let mut run_tools = self.tools.clone();
        for t in &opts.injected_tools {
            run_tools.add(t.clone());
        }
        crate::tool_registry::order_block(&mut run_tools);
        let messages: Vec<ChatMessage> = history.into_iter().filter(|m| !matches!(m, ChatMessage::System { .. })).collect();
        let ctx = RunContext { session_id: opts.session_id.clone(), run_id: uuid::Uuid::now_v7().to_string(), agent_name: self.name.clone(), workspace: opts.workspace.clone() };
        let mut state = AgentState::new(messages, self.system_prompt.clone());
        let base_ctx = ToolContext {
            session_id: ctx.session_id.clone(),
            agent_name: self.name.clone(),
            tool_call_id: String::new(),
            paths: opts.paths.clone(),
            workspace: opts.workspace.clone(),
            output: None,
            metadata: state.metadata.clone(),
            messages: None,
        };
        // Before the tool definitions: a tool's description may depend on them
        // (the connectors an agent profile allows).
        for (k, v) in &opts.metadata {
            state.metadata.lock().unwrap().entry(k.clone()).or_insert_with(|| v.clone());
        }
        let tool_defs = run_tools.definitions_for(&base_ctx);
        state.tool_names = {
            let mut n = run_tools.names();
            n.sort();
            n
        };
        state.tool_defs = tool_defs.clone();
        {
            let mut m = state.metadata.lock().unwrap();
            if let Some(s) = &ctx.session_id {
                m.insert("session_id".into(), json!(s));
            }
            m.insert("agent_name".into(), json!(self.name));
            if let Some(em) = active_model.as_deref().filter(|s| !s.is_empty()) {
                m.insert("effective_model".into(), json!(em));
            }
        }
        if let Some(cp) = opts.checkpointer {
            cp.seed_state(&mut state);
        }
        let run_start = Instant::now();
        tracing::info!("agent_run_start agent={} message_count={} tools={} session={:?}", self.name, state.messages.len(), run_tools.names().len(), ctx.session_id);
        for h in &hooks {
            h.before_agent(&ctx, &mut state).await;
        }
        let sem = tokio::sync::Semaphore::new(MAX_CONCURRENT_TOOLS);
        let interrupted = || opts.interrupt.as_ref().map(|e| e.is_set()).unwrap_or(false);
        let mut label = active_model.clone().unwrap_or_else(|| "primary".into());

        let mut iteration = 0usize;
        let mut empty_retries = RetryBudget::default();
        let mut dropped_retries = RetryBudget::default();
        let mut plugin_continuations = 0usize;
        let mut total_tokens = 0i64;
        let mut last_assistant: Option<AssistantMessage> = None;

        while iteration < self.max_iterations {
            if interrupted() {
                tracing::info!("agent_iteration_interrupted agent={} iteration={}", self.name, iteration);
                break;
            }
            iteration += 1;
            let iter_start = Instant::now();
            let mut req = ModelRequest { messages: state.messages_for_llm(), system_prompt: state.system_prompt.clone() };
            let mut hook_updated = false;
            for h in &hooks {
                if let Some(r) = h.before_model(&ctx, &mut state, &req).await {
                    req = r;
                    hook_updated = true;
                }
            }
            if hook_updated {
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
            }
            // A steer moved the turn to other settings: this call already uses them.
            if let Some(sw) = state.model_switch.take() {
                provider = sw.provider;
                active_model = sw.model_id;
                label = active_model.clone().unwrap_or_else(|| "primary".into());
                let mut m = state.metadata.lock().unwrap();
                match active_model.as_deref().filter(|s| !s.is_empty()) {
                    Some(em) => m.insert("effective_model".into(), json!(em)),
                    None => m.shift_remove("effective_model"),
                };
                match sw.thinking_level.as_deref().filter(|s| !s.is_empty()) {
                    Some(t) => m.insert("thinking_level".into(), json!(t)),
                    None => m.shift_remove("thinking_level"),
                };
            }
            let otel_hook = hooks.iter().find_map(|h| h.as_otel());
            if state.meta_get("stop_after_before_model") == Some(Value::Bool(true)) {
                match otel_hook {
                    Some(o) => {
                        let span = o.start_model_span(&ctx, &req);
                        let _ = appv3_core::otel::scope(Some(span.ctx()), Self::prepare_call(&hooks, &ctx, &mut state, req)).await;
                        let stub = AssistantMessage::default();
                        o.end_model_span(&span, crate::hooks::otel::ModelOutcome::Ok(&stub, Default::default()));
                    }
                    None => {
                        let _ = Self::prepare_call(&hooks, &ctx, &mut state, req).await;
                    }
                }
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                tracing::info!("agent_iteration_done agent={} iteration={} action=before_model_only", self.name, iteration);
                break;
            }

            // ── model call with transient-failure resume ──
            let model_span = otel_hook.map(|o| (o, o.start_model_span(&ctx, &req)));
            let span_ctx = model_span.as_ref().map(|(_, s)| s.ctx()).or_else(appv3_core::otel::current);
            let call = appv3_core::otel::scope(span_ctx, async {
                let ModelRequest { messages, system_prompt } = Self::prepare_call(&hooks, &ctx, &mut state, req).await;
                if let Some((o, span)) = &model_span {
                    o.record_request(span, &ctx, &system_prompt, &tool_defs, &messages);
                }
                stream_and_assemble(StreamArgs {
                    ctx: &ctx,
                    state: &state,
                    hooks: &hooks,
                    interrupt: opts.interrupt.as_ref(),
                    hard_cancel: opts.hard_cancel.as_ref(),
                    system_prompt: &system_prompt,
                    messages,
                    tool_defs: &tool_defs,
                    provider: provider.clone(),
                    label: &label,
                    agent_name: &self.name,
                    agent_id: &self.id,
                })
                .await
            })
            .await;
            if let Some((o, span)) = &model_span {
                use crate::hooks::otel::ModelOutcome;
                match &call {
                    Ok((a, _, timing)) => o.end_model_span(span, ModelOutcome::Ok(a, *timing)),
                    Err(ModelError::Agent(AgentError::Cancelled)) => {
                        span.exit_with_exception("asyncio.exceptions.CancelledError", "");
                    }
                    Err(ModelError::Agent(e)) => {
                        let (name, qual) = crate::errors::python_exception_names(e);
                        o.end_model_span(span, ModelOutcome::Err(name, &qual, &e.to_string()));
                    }
                    Err(ModelError::Transient { error_type, message }) => o.end_model_span(span, ModelOutcome::Err(error_type, &format!("httpx2.{error_type}"), message)),
                }
            }
            let (mut assistant, usage): (AssistantMessage, Option<Usage>) = match call {
                Ok((a, u, _)) => (a, u),
                Err(ModelError::Agent(e)) => return Err(e),
                // The turn's stream retries transport failures until the
                // network is back or the user stops, so it does not end here.
                Err(ModelError::Transient { error_type, .. }) => {
                    return Err(AgentError::Connection {
                        message: format!(
                            "Could not reach the LLM provider after a transient connectivity failure ({error_type}). Check your network connection and the provider's base URL in Settings → Model providers."
                        ),
                        error_type: Some(error_type),
                        provider: Some(label.clone()),
                    });
                }
            };

            // ── _finish_model_iteration ──
            // A name the model meant plainly (`bash` for `shell`) becomes that
            // tool's before history, mode checks, hooks or plugins see it.
            for tc in assistant.tool_calls.iter_mut().flatten() {
                if let Some(to) = appv3_tools::resolve_tool_alias(&run_tools, &tc.function.name, &tc.function.arguments) {
                    tracing::info!("tool_alias_resolved agent={} from={} to={} id={}", self.name, tc.function.name, to, tc.id);
                    tc.function.name = to;
                }
            }
            let tc_list = assistant.tool_calls.clone().unwrap_or_default();
            let effective = state.meta_str("effective_model");
            tracing::info!(
                "llm_response agent={} iteration={} elapsed={:.2}s content_len={} tool_calls={} tokens={}/{}",
                self.name,
                iteration,
                iter_start.elapsed().as_secs_f64(),
                assistant.content.as_deref().map(|c| c.len()).unwrap_or(0),
                tc_list.len(),
                usage.as_ref().map(|u| u.prompt_tokens).unwrap_or(0),
                usage.as_ref().map(|u| u.completion_tokens).unwrap_or(0)
            );
            let extra = assistant.meta.extra.clone().unwrap_or_default();
            // A safety classifier cut the response off. Anthropic requires the
            // refused turn to leave the context (replaying it is refused
            // again), and any tool call in it is truncated: drop it, keep the
            // usage, and end the turn on an error the user can act on.
            if extra.get("finish_reason").and_then(|v| v.as_str()) == Some("refusal") {
                let details = extra.get("stop_details");
                let field = |k: &str| details.and_then(|d| d.get(k)).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
                tracing::warn!("agent_model_refusal agent={} iteration={} category={:?} dropped_tool_calls={}", self.name, iteration, field("category"), tc_list.len());
                if let Some(u) = &usage {
                    total_tokens += u.total_tokens;
                    state.usage.total_tokens = total_tokens;
                    state.meta_set("total_tokens", json!(total_tokens));
                }
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                let who = effective.clone().or_else(|| active_model.clone()).unwrap_or_else(|| "The model".into());
                let reason = match field("explanation") {
                    Some(e) => format!(": {}", e.trim_end_matches('.')),
                    None => String::new(),
                };
                return Err(AgentError::Refusal {
                    message: format!(
                        "{who} declined to continue{reason}. Sending the same request again usually gets declined too: rephrase the request or switch to another model."
                    ),
                    provider: active_model.clone(),
                });
            }
            let dropped = extra.get("dropped_tool_calls").map(crate::util::truthy).unwrap_or(false);
            if !dropped {
                dropped_retries.reset();
            }
            // A call cut short by Stop returns nothing; that is the user
            // stopping, not the model answering empty. Thinking streamed
            // before Stop is not an answer but is kept, like partial text.
            let thought = assistant.reasoning_content.as_deref().is_some_and(|r| !r.trim().is_empty());
            if !has_payload(&assistant) && !thought && !dropped && interrupted() {
                tracing::info!("agent_iteration_interrupted agent={} iteration={}", self.name, iteration);
                break;
            }
            if !has_payload(&assistant) && !dropped && !interrupted() {
                let aborted = !extra.get("finish_reason").map(crate::util::truthy).unwrap_or(false);
                let prev_tool = matches!(state.messages.last(), Some(ChatMessage::Tool { .. }));
                if aborted || prev_tool {
                    if empty_retries.take() {
                        let n = empty_retries.used;
                        tracing::warn!("agent_empty_response_retry agent={} iteration={} attempt={}/{} aborted={}", self.name, iteration, n, RetryBudget::CAP, aborted);
                        // Back off 0.5 s, 1 s, 2 s: an instant retry resends the
                        // same request into the same state. Stop ends the wait.
                        let backoff = Duration::from_millis(500 << (n - 1));
                        match opts.interrupt.as_ref() {
                            Some(stop) => {
                                tokio::select! {
                                    _ = tokio::time::sleep(backoff) => {}
                                    _ = stop.wait() => {}
                                }
                            }
                            None => tokio::time::sleep(backoff).await,
                        }
                        if interrupted() {
                            tracing::info!("agent_iteration_interrupted agent={} iteration={}", self.name, iteration);
                            break;
                        }
                        continue;
                    }
                    let who = effective.clone().or_else(|| active_model.clone()).unwrap_or_else(|| "The model".into());
                    let how = if aborted { "each time disconnecting before signalling end-of-turn" } else { "after a tool result" };
                    return Err(AgentError::Request {
                        message: format!("{who} returned an empty response {} times in a row, {how}.", empty_retries.used),
                        status: None,
                        provider: active_model.clone(),
                    });
                }
            } else if has_payload(&assistant) {
                empty_retries.reset();
            }
            let mut extra = extra;
            extra.insert("duration_ms".into(), json!(round3(run_start.elapsed().as_secs_f64() * 1000.0)));
            let model_for_msg = effective.clone().or_else(|| active_model.clone());
            extra.insert("model".into(), model_for_msg.clone().map(Value::String).unwrap_or(Value::Null));
            // Additive v3 key; v2 readers ignore it.
            if let Some(t) = state.meta_str("thinking_level") {
                extra.insert("thinking_level".into(), json!(t));
            }
            // Additive v3 keys: the stored credential (key or account) that
            // answered, so the transcript can name it after a reload.
            if let Some((id, label)) = provider.served_credential() {
                extra.insert("credential_id".into(), json!(id));
                extra.insert("credential_label".into(), json!(label));
            }
            if let Some(u) = &usage {
                let ud = usage_to_dict(u, model_for_msg.as_deref());
                extra.insert("usage".into(), ud.clone());
                total_tokens += u.total_tokens;
                state.usage.last_prompt_tokens = u.prompt_tokens;
                state.usage.last_completion_tokens = u.completion_tokens;
                state.usage.total_tokens = total_tokens;
                state.usage.last_usage = Some(ud.clone());
                state.meta_set("total_tokens", json!(total_tokens));
                state.meta_set("last_usage", ud);
            }
            assistant.meta.extra = Some(extra);
            for h in &hooks {
                h.after_model(&ctx, &mut state, &mut assistant).await;
            }
            state.messages.push(ChatMessage::Assistant(assistant.clone()));
            last_assistant = Some(assistant.clone());

            // ── _handle_finish_reason ──
            let finish = assistant.meta.extra.as_ref().and_then(|e| e.get("finish_reason")).and_then(|v| v.as_str()).map(String::from);
            if tc_list.is_empty() {
                if finish.as_deref() == Some("pause_turn") {
                    continue;
                }
                if matches!(finish.as_deref(), Some("max_tokens") | Some("length")) {
                    let dropped_tcs = assistant.meta.extra.as_ref().and_then(|e| e.get("dropped_tool_calls")).map(crate::util::truthy).unwrap_or(false);
                    let content = if dropped_tcs { TRUNCATED_TOOL_CALL_NOTICE } else { TRUNCATED_REPLY_NOTICE };
                    state.messages.push(hidden_note(content, &[]));
                    Self::sync(opts.checkpointer, &ctx, &mut state).await;
                    continue;
                }
                // Streaming dropped a call it could not assemble: no tool
                // ran, and a turn left here would end on `done` with nothing
                // for the user. Tell the model, hidden from the user, and let
                // it retry with valid arguments, at most 3 times in a row.
                if dropped {
                    if !dropped_retries.take() {
                        let who = effective.clone().or_else(|| active_model.clone()).unwrap_or_else(|| "The model".into());
                        return Err(AgentError::Request {
                            message: format!("{who} sent an incomplete tool call {} times in a row.", dropped_retries.used),
                            status: None,
                            provider: active_model.clone(),
                        });
                    }
                    tracing::warn!("agent_dropped_tool_call_retry agent={} iteration={} attempt={}/{}", self.name, iteration, dropped_retries.used, RetryBudget::CAP);
                    state.messages.push(hidden_note(DROPPED_TOOL_CALL_NOTICE, &[]));
                    Self::sync(opts.checkpointer, &ctx, &mut state).await;
                    continue;
                }
                if plugin_continuations < crate::plugins::MAX_STOPPING_CONTINUATIONS {
                    let sctx = crate::plugins::TurnStoppingCtx {
                        session_id: ctx.session_id.as_deref(),
                        run_id: &ctx.run_id,
                        workspace: ctx.workspace.as_deref(),
                        agent_name: &ctx.agent_name,
                        response_text: assistant.content.as_deref().unwrap_or(""),
                        continuation: plugin_continuations,
                    };
                    if let Some(steer) = crate::plugins::check_turn_stopping(&sctx).await {
                        plugin_continuations += 1;
                        state.messages.push(hidden_note(&steer, &["plugin_stopping_steer"]));
                        Self::sync(opts.checkpointer, &ctx, &mut state).await;
                        continue;
                    }
                }
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                break;
            }

            if interrupted() {
                for tc in &tc_list {
                    state.messages.push(tool_msg(tc, "Cancelled by user."));
                }
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                break;
            }

            // ── _dispatch_tools ──
            tracing::info!("tool_dispatch agent={} count={}", self.name, tc_list.len());
            // Calls that wait on a person run one at a time: `ask_human`
            // first, so its card is open while the others work, and the rest
            // last (a submitting `plan` ends the turn after the step). In a
            // turn nobody is watching, `ask_human` refuses and a submitting
            // `plan` only saves, so they run with the others.
            let unattended = Unattended::of(&state.metadata.lock().unwrap()).is_some();
            let (pausing_calls, other_calls): (Vec<ToolCall>, Vec<ToolCall>) = tc_list.iter().cloned().partition(|tc| !unattended && waits_on_a_person(tc));
            let (user_asks, pausing_calls): (Vec<ToolCall>, Vec<ToolCall>) = pausing_calls.into_iter().partition(|tc| tc.function.name == ASK_HUMAN);
            let meta = state.metadata.clone();
            let mut base_ctx = base_ctx.clone();
            // `skill` reads the conversation; `update_goal` hands it to the
            // completion check.
            if tc_list.iter().any(|tc| tc.function.name == "skill" || tc.function.name == crate::tools::goal::UPDATE_GOAL_TOOL) {
                base_ctx.messages = Some(Arc::new(state.messages_for_llm()));
            }
            let base_ctx = &base_ctx;
            // The question opens now and the turn pauses on it only after the
            // other calls finish; an answer given meanwhile is in its row by
            // then. Saved first, so the assistant row precedes the row the
            // question writes.
            let mut asked_early: Option<(ToolCall, Result<ToolRunResult, Suspension>)> = None;
            if let Some(first) = user_asks.first() {
                let mut primary = first.clone();
                merge_question_calls(&mut primary, &user_asks[1..]);
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                let asked = self.run_tool(&ctx, &meta, &hooks, &run_tools, base_ctx, &primary, &sem, None).await;
                asked_early = Some((primary, asked));
            }
            let mut results: Vec<Option<Result<ToolRunResult, Suspension>>> = (0..other_calls.len()).map(|_| None).collect();
            let progress: Vec<Arc<ToolProgress>> = other_calls.iter().map(|_| Arc::default()).collect();
            'groups: for group in dispatch::run_order(&run_tools, &other_calls) {
                let mut futs: FuturesUnordered<_> = group
                    .into_iter()
                    .map(|i| {
                        let fut = self.run_tool(&ctx, &meta, &hooks, &run_tools, base_ctx, &other_calls[i], &sem, Some(&progress[i]));
                        async move { (i, fut.await) }
                    })
                    .collect();
                loop {
                    let next = match &opts.interrupt {
                        Some(ev) => tokio::select! {
                            biased;
                            _ = ev.wait() => None,
                            n = futs.next() => Some(n),
                        },
                        None => Some(futs.next().await),
                    };
                    match next {
                        None => break 'groups,
                        Some(None) => break,
                        Some(Some((i, r))) => results[i] = Some(r),
                    }
                }
            }
            // Leaving the loop above dropped any call a stop interrupted;
            // calls of later groups never started.
            for ((tc, r), p) in other_calls.iter().zip(results).zip(&progress) {
                match r {
                    None => {
                        let (duration_ms, text) = p.cancelled();
                        for h in &hooks {
                            h.on_tool_cancelled(&ctx, tc, &text, duration_ms).await;
                        }
                        let mut m = tool_msg(tc, &text);
                        if let (Some(d), ChatMessage::Tool { meta, .. }) = (duration_ms, &mut m) {
                            meta.extra = Some(Map::from_iter([("duration_ms".to_string(), json!(d))]));
                        }
                        state.messages.push(m);
                    }
                    Some(Err(_)) => {
                        // A non-ask tool suspending is unexpected; record it like v2's gather error (dropped).
                        tracing::error!("tool_gather_error error=unexpected suspension tool={}", tc.function.name);
                    }
                    Some(Ok(r)) => {
                        let mut m = tool_msg(tc, &r.text);
                        if let ChatMessage::Tool { parts, meta, .. } = &mut m {
                            let mut e = Map::new();
                            if let Some(d) = r.duration_ms {
                                e.insert("duration_ms".into(), json!(d));
                            }
                            if let Some(p) = r.permission {
                                e.insert("permission".into(), json!(p));
                            }
                            if let Some(app) = r.mcp_app {
                                e.insert("mcp_app".into(), app);
                            }
                            if !e.is_empty() {
                                meta.extra = Some(e);
                            }
                            *parts = r.parts;
                        }
                        state.messages.push(m);
                    }
                }
            }
            let dispatch = if interrupted() {
                // A question that opened is dismissed by the stop itself.
                if let Some((primary, Ok(r))) = &asked_early {
                    state.messages.push(tool_msg(primary, &r.text));
                }
                Dispatch::Cancelled
            } else if pausing_calls.is_empty() && asked_early.is_none() {
                Dispatch::Ok
            } else {
                // ── _dispatch_question ──
                // A question wins over a plan submission: the answer may
                // change the plan, so the submission waits for it. Of several
                // submissions the last opens the review. A change to confirm
                // waits behind a question, and opens its card only alone.
                let (submit_calls, rest): (Vec<ToolCall>, Vec<ToolCall>) = pausing_calls.into_iter().partition(submits_plan);
                let (confirm_calls, ask_calls): (Vec<ToolCall>, Vec<ToolCall>) = rest.into_iter().partition(opens_confirm);
                let mut confirm_calls = confirm_calls.into_iter();
                let (held, held_reason, primary, asked) = if let Some((primary, asked)) = asked_early {
                    for tc in &user_asks[1..] {
                        state.messages.push(tool_msg(tc, ASK_MERGED_INTO_PRIMARY));
                    }
                    (submit_calls, SUBMIT_DEFERRED, primary, Some(asked))
                } else if let Some(first) = ask_calls.first() {
                    let mut primary = first.clone();
                    let dups = &ask_calls[1..];
                    if !dups.is_empty() {
                        merge_question_calls(&mut primary, dups);
                        for tc in dups {
                            state.messages.push(tool_msg(tc, ASK_MERGED_INTO_PRIMARY));
                        }
                    }
                    (submit_calls, SUBMIT_DEFERRED, primary, None)
                } else if let Some(first) = confirm_calls.next() {
                    (submit_calls, SUBMIT_DEFERRED, first, None)
                } else {
                    let mut submits = submit_calls;
                    let last = submits.pop().expect("a pausing call");
                    (submits, SUBMIT_MERGED, last, None)
                };
                for tc in confirm_calls {
                    state.messages.push(tool_msg(&tc, crate::confirm::CONFIRM_DEFERRED));
                }
                // A held-back submission still saves its change, in order.
                for tc in &held {
                    crate::tools::plan::hold_submit(&meta, &tc.id, held_reason);
                    let text = match self.run_tool(&ctx, &meta, &hooks, &run_tools, base_ctx, tc, &sem, None).await {
                        Ok(r) => r.text,
                        Err(_) => held_reason.to_string(),
                    };
                    state.messages.push(tool_msg(tc, &text));
                }
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                let outcome = match asked {
                    Some(asked) => asked,
                    None => self.run_tool(&ctx, &meta, &hooks, &run_tools, base_ctx, &primary, &sem, None).await,
                };
                match outcome {
                    Err(Suspension::Question { question_id, session_id }) => {
                        let s = json!({"question_id": question_id, "session_id": session_id, "tool_call_id": primary.id});
                        state.meta_set("question_suspended", s);
                        tracing::info!("question_suspended agent={} question_id={}", self.name, question_id);
                        Dispatch::Suspended
                    }
                    Ok(r) => {
                        state.messages.push(tool_msg(&primary, &r.text));
                        Dispatch::Ok
                    }
                }
            };
            match dispatch {
                Dispatch::Cancelled => {
                    Self::sync(opts.checkpointer, &ctx, &mut state).await;
                    break;
                }
                Dispatch::Suspended => break,
                Dispatch::Ok => {}
            }
            Self::sync(opts.checkpointer, &ctx, &mut state).await;
            let sleep = matches!(assistant.content.as_deref().map(str::trim), Some("<sleep>") | Some("[sleep]"));
            if sleep {
                break;
            }
        }

        // ── _finalize_run ──
        if let Some(last) = &last_assistant {
            for h in &hooks {
                h.after_agent(&ctx, &mut state, last).await;
            }
        }
        Self::sync(opts.checkpointer, &ctx, &mut state).await;
        tracing::info!(
            "agent_run_done agent={} elapsed={:.2}s iterations={} total_messages={} total_tokens={}",
            self.name,
            run_start.elapsed().as_secs_f64(),
            iteration,
            state.messages.len(),
            total_tokens
        );
        let metadata = state.metadata.lock().unwrap().clone();
        Ok(RunOutcome { messages: state.messages, metadata })
    }
}

#[cfg(test)]
mod tests;
