//! The agent loop. Running one tool call lives in `dispatch`.

pub(crate) mod attribution;
mod dispatch;
mod gate;
mod images;
pub mod limits;
pub mod notes;
mod pause;
mod retry;
use dispatch::ToolProgress;
use notes::{dropped_tool_call_note, hidden_note, THINKING_ONLY_NOTICE, TRUNCATED_REPLY_NOTICE, TRUNCATED_TOOL_CALL_NOTICE};
use pause::Pause;
use retry::RetryBudget;

use crate::checkpointer::Checkpointer;
use crate::errors::AgentError;
use crate::hooks::otel::RunEnd;
use crate::hooks::{ActiveModel, AgentState, HookRef, ModelRequest, RunContext, RunMode};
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
pub const ASK_MERGED_INTO_PRIMARY: &str = "Merged into your other ask_human call — the human sees a single card with every question.";
pub const SUBMIT_DEFERRED: &str = "Not submitted: this response also asks the human a question. Call plan with submit: true after they answer.";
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
                "Error: Tool '{tool}' is unavailable: you work for the agent that sent your task, and the human is not following this session. Decide what you can; if you need a decision, end your turn with the question as your final answer."
            ),
            Self::Run | Self::Scheduled => {
                let why = if self == Self::Run { "this is a one-shot run" } else { "a scheduled task started this turn" };
                format!("Error: Tool '{tool}' is unavailable: {why}, so nobody is there to answer. Decide on your own and explain your choices in your final reply. Leave out anything destructive or public that the human didn't ask for, and say there what needs their yes.")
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

/// Tool names only the session injects; an agent config cannot claim them.
const RESERVED_TOOLS: [&str; 2] = [ASK_HUMAN, PLAN];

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
    /// The same value as the session's stored attribution note.
    pub(crate) commit_co_author: bool,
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
            commit_co_author: true,
        }
    }
}

pub struct RunOptions<'a> {
    pub session_id: Option<String>,
    /// The id the turn's plugin hooks and spans share; `None` starts one.
    pub run_id: Option<String>,
    pub mode: RunMode,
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
    /// `agentd run`'s time limit and final check, for the lead of that run.
    pub one_shot: Option<Arc<limits::OneShotLimits>>,
}

#[derive(Debug, Default)]
pub struct RunOutcome {
    pub messages: Vec<ChatMessage>,
    /// The question the run paused on, waiting for the user's answer.
    pub question: Option<String>,
    /// The run already notified the user that a plan is ready.
    pub plan_notified: bool,
}

struct ToolRunResult {
    text: String,
    parts: Option<Vec<ContentBlock>>,
    mcp_app: Option<Value>,
    duration_ms: Option<f64>,
    /// What the permission gate did (`extra.permission` on the tool row).
    permission: Option<&'static str>,
    /// The call failed (`extra.failed` on the tool row).
    failed: bool,
    /// What a `script` ran ([`crate::tools::script::ran_record`]), in the
    /// order it ended.
    ran: Vec<Value>,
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
    /// Paused on this question.
    Suspended(String),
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

/// `e`, or when the request had to be `shortened` and was refused all the
/// same, what the person can do about it.
fn too_long(e: ModelError, shortened: bool, model: &str) -> ModelError {
    match e {
        ModelError::Agent(AgentError::Request { message, status: status @ Some(400 | 413), provider }) if shortened => ModelError::Agent(AgentError::Request {
            message: format!(
                "This conversation is too long for {model}, and summarizing it failed. Switch to a model with a larger context window, or start a new session. ({message})"
            ),
            status,
            provider,
        }),
        e => e,
    }
}

/// Move the rest of the run to `sw`. The metadata the run's spans and rows are
/// labelled with (`effective_model`, `thinking_level`) changes only here and
/// where the run starts.
fn switch_model(active: &mut ActiveModel, sw: crate::hooks::ModelSwitch, state: &mut AgentState) {
    let before = std::mem::replace(active, ActiveModel { provider: sw.provider, model: sw.model_id });
    state.previous.get_or_insert(before);
    state.active = Some(active.clone());
    let mut m = state.metadata.lock().unwrap();
    match active.named() {
        Some(em) => m.insert("effective_model".into(), json!(em)),
        None => m.shift_remove("effective_model"),
    };
    match sw.thinking_level.as_deref().filter(|s| !s.is_empty()) {
        Some(t) => m.insert("thinking_level".into(), json!(t)),
        None => m.shift_remove("thinking_level"),
    };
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
    /// Also says whether a hook changed the history (a summary made room).
    async fn prepare_call(hooks: &[HookRef], cp: Option<&Checkpointer>, ctx: &RunContext, state: &mut AgentState, mut req: ModelRequest) -> (ModelRequest, bool) {
        let prompt = Self::system_prompt_for_call(hooks, ctx, state, req.system_prompt.clone()).await;
        let mut changed = false;
        for h in hooks {
            changed |= h.before_model_call(ctx, state, &prompt).await;
        }
        if changed {
            // Saved now, not with the reply: a failed call ends the turn and would drop the finished summary.
            Self::sync(cp, ctx, state).await;
            req.messages = state.messages_for_llm();
        }
        req.system_prompt = prompt;
        (req, changed)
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
                guard.end(RunEnd::Err(crate::errors::error_type(e), &e.to_string()));
            }
        }
        result
    }

    /// One model call, streamed into an assistant message under its `chat`
    /// span. The stream retries transport failures until the network is back
    /// or the user stops, so one that still fails ends the turn.
    #[allow(clippy::too_many_arguments)]
    async fn call_model(
        &self,
        ctx: &RunContext,
        state: &mut AgentState,
        hooks: &[HookRef],
        req: ModelRequest,
        tool_defs: &[Value],
        active: &ActiveModel,
        opts: &RunOptions<'_>,
    ) -> Result<(AssistantMessage, Option<Usage>), AgentError> {
        let label = active.label();
        let otel_hook = hooks.iter().find_map(|h| h.as_otel());
        let model_span = otel_hook.map(|o| (o, o.start_model_span(ctx, &req)));
        let span_ctx = model_span.as_ref().map(|(_, s)| s.ctx()).or_else(appv3_core::otel::current);
        let call = appv3_core::otel::scope(span_ctx, async {
            let (ModelRequest { mut messages, system_prompt }, made_room) = Self::prepare_call(hooks, opts.checkpointer, ctx, state, req).await;
            let model = active.named();
            // The summary that had to make room failed, or is not tried again yet.
            let shortened = !made_room && crate::hooks::summarization::shorten_to_fit(&mut messages, state.last_prompt_tokens, model);
            if shortened {
                tracing::warn!("llm_request_shortened model={label} last_prompt_tokens={}", state.last_prompt_tokens);
            }
            if !appv3_providers::registry::may_take_images(model) {
                images::replace_images(&mut messages, model);
            }
            if let Some((o, span)) = &model_span {
                o.record_request(span, ctx, &system_prompt, tool_defs, &messages);
            }
            let mut fallbacks = images::fallbacks(&messages, model);
            let (mut refused, mut without) = (None, None);
            loop {
                let result = stream_and_assemble(StreamArgs {
                    ctx,
                    state: &mut *state,
                    hooks,
                    interrupt: opts.interrupt.as_ref(),
                    hard_cancel: opts.hard_cancel.as_ref(),
                    system_prompt: &system_prompt,
                    messages,
                    tool_defs,
                    provider: active.provider.clone(),
                    label: &label,
                    agent_name: &self.name,
                    agent_id: &self.id,
                })
                .await;
                match result {
                    Err(e) => {
                        // Refused with less in it too: the media was not the cause.
                        let Some(next) = fallbacks.find(|f| f.without.answers(&e)) else { break Err(too_long(refused.unwrap_or(e), shortened, &label)) };
                        tracing::warn!("llm_media_refused model={label}: retrying once without {}", next.without.name());
                        messages = next.messages;
                        without = Some(next.without);
                        refused.get_or_insert(e);
                    }
                    Ok(done) => {
                        if let Some(w) = without {
                            w.remember(model);
                        }
                        break Ok(done);
                    }
                }
            }
        })
        .await;
        if let Some((o, span)) = &model_span {
            use crate::hooks::otel::ModelOutcome;
            match &call {
                Ok((a, _, timing)) => o.end_model_span(span, ModelOutcome::Ok(a, timing.clone())),
                Err(ModelError::Agent(AgentError::Cancelled)) => {
                    span.exit_with_exception(crate::errors::CANCELLED, "");
                }
                Err(ModelError::Agent(e)) => {
                    o.end_model_span(span, ModelOutcome::Err(crate::errors::error_type(e), &e.to_string()));
                }
                Err(ModelError::Transient { error_type, message }) => o.end_model_span(span, ModelOutcome::Err(error_type, message)),
            }
        }
        match call {
            Ok((a, u, _)) => Ok((a, u)),
            Err(ModelError::Agent(e)) => Err(e),
            Err(ModelError::Transient { error_type, .. }) => Err(AgentError::Connection {
                message: format!(
                    "Could not reach the LLM provider after a transient connectivity failure ({error_type}). Check your network connection and the provider's base URL in Settings → Model providers."
                ),
                error_type: Some(error_type),
                provider: Some(label),
            }),
        }
    }

    /// Runs a step's tool calls and records their rows; says whether the
    /// turn goes on, was stopped, or paused on a question.
    #[allow(clippy::too_many_arguments)]
    async fn run_step(
        &self,
        ctx: &RunContext,
        state: &mut AgentState,
        hooks: &[HookRef],
        run_tools: &ToolSet,
        base_ctx: &ToolContext,
        sem: &tokio::sync::Semaphore,
        opts: &RunOptions<'_>,
        tc_list: &[ToolCall],
    ) -> Dispatch {
        let interrupted = || opts.interrupt.as_ref().is_some_and(|e| e.is_set());
        tracing::info!("tool_dispatch agent={} count={}", self.name, tc_list.len());
        // Before any call runs, so a server killed during one keeps the reply,
        // and a question's own row comes after the assistant row.
        Self::sync(opts.checkpointer, ctx, state).await;
        // Calls that ask for input run one at a time: `ask_human` first,
        // so its card is open while the others work, then confirmations
        // or a plan submission. Only the submission doesn't pause. In a
        // turn nobody is watching, `ask_human` refuses and a submitting
        // `plan` only saves, so they run with the others.
        let unattended = Unattended::of(&state.metadata.lock().unwrap()).is_some();
        // A call to a tool this run lacks (removed or made up) is answered
        // like any other unknown tool, never paused on.
        let (pausing_calls, other_calls): (Vec<ToolCall>, Vec<ToolCall>) =
            tc_list.iter().cloned().partition(|tc| !unattended && run_tools.contains(&tc.function.name) && waits_on_a_person(tc));
        let (user_asks, pausing_calls): (Vec<ToolCall>, Vec<ToolCall>) = pausing_calls.into_iter().partition(|tc| tc.function.name == ASK_HUMAN);
        let meta = state.metadata.clone();
        let mut base_ctx = base_ctx.clone();
        // `skill` reads the conversation; `update_goal` hands it to the
        // completion check.
        if tc_list.iter().any(|tc| tc.function.name == "skill" || tc.function.name == crate::tools::goal::UPDATE_GOAL_TOOL) {
            base_ctx.messages = Some(Arc::new(state.messages_for_llm()));
        }
        let base_ctx = &base_ctx;
        // The question opens now; the turn pauses on it only after the other
        // calls finish, when an answer given meanwhile is in its row.
        let mut asked_early: Option<(ToolCall, Result<ToolRunResult, Suspension>)> = None;
        if let Some(first) = user_asks.first() {
            let mut primary = first.clone();
            merge_question_calls(&mut primary, &user_asks[1..]);
            let asked = self.run_tool(ctx, &meta, hooks, run_tools, base_ctx, &primary, sem, None).await;
            asked_early = Some((primary, asked));
        }
        let mut results: Vec<Option<Result<ToolRunResult, Suspension>>> = (0..other_calls.len()).map(|_| None).collect();
        let progress: Vec<Arc<ToolProgress>> = other_calls.iter().map(|_| Arc::default()).collect();
        'groups: for group in dispatch::run_order(run_tools, &other_calls) {
            let mut futs: FuturesUnordered<_> = group
                .into_iter()
                .map(|i| {
                    let fut = self.run_tool(ctx, &meta, hooks, run_tools, base_ctx, &other_calls[i], sem, Some(&progress[i]));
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
                    for h in hooks {
                        h.on_tool_cancelled(ctx, tc, &text, duration_ms).await;
                    }
                    state.messages.push(dispatch::cancelled_msg(tc, &text, duration_ms));
                }
                Some(Err(_)) => {
                    // Only `ask_human` suspends, and it never runs here.
                    tracing::error!("tool_gather_error error=unexpected suspension tool={}", tc.function.name);
                }
                Some(Ok(r)) => dispatch::push_result(state, tc, r, base_ctx),
            }
        }
        if interrupted() {
            // A question that opened is dismissed by the stop itself.
            if let Some((primary, Ok(r))) = &asked_early {
                state.messages.push(tool_msg(primary, &r.text));
            }
            Dispatch::Cancelled
        } else if let Some(step) = pause::plan(asked_early, pausing_calls) {
            for tc in user_asks.iter().skip(1) {
                state.messages.push(tool_msg(tc, ASK_MERGED_INTO_PRIMARY));
            }
            for tc in &step.deferred_confirms {
                state.messages.push(tool_msg(tc, crate::confirm::CONFIRM_DEFERRED));
            }
            // A held-back submission still saves its change, in order.
            for tc in &step.held {
                crate::tools::plan::hold_submit(&meta, &tc.id, step.held_reason);
                let text = match self.run_tool(ctx, &meta, hooks, run_tools, base_ctx, tc, sem, None).await {
                    Ok(r) => r.text,
                    Err(_) => step.held_reason.to_string(),
                };
                state.messages.push(tool_msg(tc, &text));
            }
            Self::sync(opts.checkpointer, ctx, state).await;
            let (primary, outcome) = match step.pause {
                Pause::Asked { primary, outcome } => (primary, outcome),
                Pause::Confirm(primary) | Pause::Submit(primary) => {
                    let outcome = self.run_tool(ctx, &meta, hooks, run_tools, base_ctx, &primary, sem, None).await;
                    (primary, outcome)
                }
            };
            match outcome {
                Err(Suspension::Question { question_id, .. }) => {
                    tracing::info!("question_suspended agent={} question_id={}", self.name, question_id);
                    Dispatch::Suspended(question_id)
                }
                Ok(r) => {
                    state.messages.push(tool_msg(&primary, &r.text));
                    Dispatch::Ok
                }
            }
        } else {
            Dispatch::Ok
        }
    }

    async fn run_inner(&self, history: Vec<ChatMessage>, opts: RunOptions<'_>) -> Result<RunOutcome, AgentError> {
        let mut active = ActiveModel { provider: opts.provider.clone().unwrap_or_else(|| self.provider.clone()), model: opts.model_id.clone().or_else(|| self.model_id.clone()) };
        let hooks = opts.hooks.clone();
        let mut run_tools = self.tools.clone();
        for t in &opts.injected_tools {
            run_tools.add(t.clone());
        }
        crate::tool_registry::order_block(&mut run_tools);
        let messages: Vec<ChatMessage> = history.into_iter().filter(|m| !matches!(m, ChatMessage::System { .. })).collect();
        let ctx = RunContext {
            session_id: opts.session_id.clone(),
            run_id: opts.run_id.clone().unwrap_or_else(|| uuid::Uuid::now_v7().to_string()),
            agent_name: self.name.clone(),
            workspace: opts.workspace.clone(),
        };
        let mut state = AgentState::new(messages, self.system_prompt.clone());
        state.mode = opts.mode;
        state.active = Some(active.clone());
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
            if let Some(em) = active.named() {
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
        let mut iteration = 0usize;
        let mut empty_retries = RetryBudget::default();
        let mut dropped_retries = RetryBudget::default();
        let mut truncated_retries = RetryBudget::default();
        let mut thinking_only_how: Option<&str> = None;
        // The last message is a hidden note the loop added (a cut-off reply,
        // a dropped call, a plugin's stop steer), so a reply that answers
        // nothing is retried as it is after a tool result.
        let mut after_note = false;
        let mut plugin_continuations = 0usize;
        let mut total_tokens = 0i64;
        let mut last_assistant: Option<AssistantMessage> = None;
        let mut question: Option<String> = None;

        while iteration < self.max_iterations {
            if interrupted() {
                tracing::info!("agent_iteration_interrupted agent={} iteration={}", self.name, iteration);
                break;
            }
            iteration += 1;
            let iter_start = Instant::now();
            // The time left, for the lead of a one-shot run with a limit.
            if let Some(one_shot) = &opts.one_shot {
                if let Some(note) = one_shot.time_note() {
                    tracing::info!("agent_time_left_note agent={} iteration={}", self.name, iteration);
                    state.messages.push(hidden_note(&note, &[]));
                    after_note = true;
                }
            }
            let mut req = ModelRequest { messages: state.messages_for_llm(), system_prompt: state.system_prompt.clone() };
            let mut hook_updated = false;
            for h in &hooks {
                if let Some(r) = h.before_model(&ctx, &mut state, &req).await {
                    req = r;
                    hook_updated = true;
                }
                // A steer moved the turn to other settings: this call already
                // uses them, and so do the hooks after it that size it.
                if let Some(sw) = state.model_switch.take() {
                    switch_model(&mut active, sw, &mut state);
                }
            }
            if hook_updated {
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
            }
            // Compaction: preparing the call compacts the history; no model
            // call follows.
            if state.mode == RunMode::Compaction {
                let _ = Self::prepare_call(&hooks, opts.checkpointer, &ctx, &mut state, req).await;
                tracing::info!("agent_iteration_done agent={} iteration={} action=compaction", self.name, iteration);
                break;
            }

            let (mut assistant, usage) = self.call_model(&ctx, &mut state, &hooks, req, &tool_defs, &active, &opts).await?;

            // A name the model meant plainly (`bash` for `shell`) becomes that
            // tool's before history, mode checks, hooks or plugins see it.
            for tc in assistant.tool_calls.iter_mut().flatten() {
                if let Some(fix) = appv3_tools::repair_tool_call(&run_tools, &opts.paths, &tc.function.name, &tc.function.arguments) {
                    tracing::info!(
                        "tool_alias_resolved agent={} from={} to={} id={} arguments_rewritten={}",
                        self.name,
                        tc.function.name,
                        fix.name,
                        tc.id,
                        fix.arguments.is_some()
                    );
                    tc.function.name = fix.name;
                    if let Some(arguments) = fix.arguments {
                        tc.function.arguments = arguments;
                    }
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
            // again), and any tool call in it is truncated: drop it and end
            // the turn on an error the user can act on.
            if extra.get("finish_reason").and_then(|v| v.as_str()) == Some("refusal") {
                let details = extra.get("stop_details");
                let field = |k: &str| details.and_then(|d| d.get(k)).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
                tracing::warn!("agent_model_refusal agent={} iteration={} category={:?} dropped_tool_calls={}", self.name, iteration, field("category"), tc_list.len());
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                let who = effective.clone().or_else(|| active.model.clone()).unwrap_or_else(|| "The model".into());
                let reason = match field("explanation") {
                    Some(e) => format!(": {}", e.trim_end_matches('.')),
                    None => String::new(),
                };
                return Err(AgentError::Refusal {
                    message: format!(
                        "{who} declined to continue{reason}. Sending the same request again usually gets declined too: rephrase the request or switch to another model."
                    ),
                    provider: active.model.clone(),
                });
            }
            let dropped = extra.get("dropped_tool_calls").map(crate::util::truthy).unwrap_or(false);
            if !dropped {
                dropped_retries.reset();
            }
            // Cut off at the output limit with no call to run: the reply
            // (thinking included) stays, and a note asks the model to go on.
            let truncated = tc_list.is_empty() && matches!(extra.get("finish_reason").and_then(Value::as_str), Some("max_tokens" | "length"));
            if !truncated {
                truncated_retries.reset();
            }
            // A call cut short by Stop returns nothing; that is the user
            // stopping, not the model answering empty. Thinking streamed
            // before Stop is not an answer but is kept, like partial text.
            let thought = assistant.reasoning_content.as_deref().is_some_and(|r| !r.trim().is_empty());
            if !has_payload(&assistant) && !thought && !dropped && interrupted() {
                tracing::info!("agent_iteration_interrupted agent={} iteration={}", self.name, iteration);
                break;
            }
            // The error a thinking-only reply ends the turn with, once its
            // thinking is saved.
            let mut give_up: Option<AgentError> = None;
            if !has_payload(&assistant) && !dropped && !truncated && !interrupted() {
                let aborted = !extra.get("finish_reason").map(crate::util::truthy).unwrap_or(false);
                let prev_tool = matches!(state.messages.last(), Some(ChatMessage::Tool { .. }));
                // A report the runtime sent is not asking for an answer.
                let prev_user = matches!(state.messages.last(), Some(m @ ChatMessage::User { .. }) if !notes::is_system_report(m));
                if aborted || prev_tool || after_note || prev_user {
                    let how = if aborted {
                        "each time disconnecting before signalling end-of-turn"
                    } else if prev_tool {
                        "after a tool result"
                    } else if after_note {
                        "after being asked to continue"
                    } else {
                        "after the human's message"
                    };
                    if empty_retries.take() {
                        let n = empty_retries.used;
                        // Thinking alone resent unchanged gets the same reply, so add a note; a disconnect is resent as it was.
                        if thought && !aborted {
                            tracing::warn!("agent_thinking_only_note agent={} iteration={} attempt={}/{}", self.name, iteration, n, RetryBudget::CAP);
                            if let Some(one_shot) = &opts.one_shot {
                                one_shot.log_note("thinking_only", THINKING_ONLY_NOTICE);
                            }
                            thinking_only_how.get_or_insert(how);
                            state.messages.push(hidden_note(THINKING_ONLY_NOTICE, &[]));
                            after_note = true;
                            Self::sync(opts.checkpointer, &ctx, &mut state).await;
                            continue;
                        }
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
                    let who = effective.clone().or_else(|| active.model.clone()).unwrap_or_else(|| "The model".into());
                    // After a note, what the first thinking-only reply was answering.
                    let how = if aborted { how } else { thinking_only_how.unwrap_or(how) };
                    give_up = Some(AgentError::Request {
                        message: format!("{who} returned an empty response {} times in a row, {how}.", empty_retries.used),
                        status: None,
                        provider: active.model.clone(),
                    });
                    // Nothing to keep: end the turn here.
                    if !thought {
                        return Err(give_up.take().unwrap());
                    }
                }
            } else if has_payload(&assistant) {
                empty_retries.reset();
                thinking_only_how = None;
            }
            let mut extra = extra;
            extra.insert("duration_ms".into(), json!(round3(run_start.elapsed().as_secs_f64() * 1000.0)));
            let model_for_msg = effective.clone().or_else(|| active.model.clone());
            extra.insert("model".into(), model_for_msg.clone().map(Value::String).unwrap_or(Value::Null));
            // Additive key; older readers ignore it.
            if let Some(t) = state.meta_str("thinking_level") {
                extra.insert("thinking_level".into(), json!(t));
            }
            // Additive keys: the stored credential (key or account) that
            // answered, so the transcript can name it after a reload.
            if let Some((id, label)) = active.provider.served_credential() {
                extra.insert("credential_id".into(), json!(id));
                extra.insert("credential_label".into(), json!(label));
            }
            if let Some(u) = &usage {
                let ud = usage_to_dict(u, model_for_msg.as_deref());
                extra.insert("usage".into(), ud.clone());
                total_tokens += u.total_tokens;
                state.last_prompt_tokens = u.prompt_tokens;
            }
            state.previous = None;
            assistant.meta.extra = Some(extra);
            for h in &hooks {
                h.after_model(&ctx, &mut state, &mut assistant).await;
            }
            state.messages.push(ChatMessage::Assistant(assistant.clone()));
            after_note = false;
            last_assistant = Some(assistant.clone());
            if let Some(e) = give_up {
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                return Err(e);
            }

            // ── _handle_finish_reason ──
            let finish = assistant.meta.extra.as_ref().and_then(|e| e.get("finish_reason")).and_then(|v| v.as_str()).map(String::from);
            if tc_list.is_empty() {
                if finish.as_deref() == Some("pause_turn") {
                    continue;
                }
                if truncated {
                    if !truncated_retries.take() {
                        let who = effective.clone().or_else(|| active.model.clone()).unwrap_or_else(|| "The model".into());
                        return Err(AgentError::Request {
                            message: format!(
                                "{who} hit the output token limit {} times in a row without finishing. Raise the model's output limit or lower its thinking level.",
                                truncated_retries.used
                            ),
                            status: None,
                            provider: active.model.clone(),
                        });
                    }
                    tracing::warn!("agent_truncated_reply_continue agent={} iteration={} attempt={}/{}", self.name, iteration, truncated_retries.used, RetryBudget::CAP);
                    let dropped_tcs = assistant.meta.extra.as_ref().and_then(|e| e.get("dropped_tool_calls")).map(crate::util::truthy).unwrap_or(false);
                    let content = if dropped_tcs { TRUNCATED_TOOL_CALL_NOTICE } else { TRUNCATED_REPLY_NOTICE };
                    state.messages.push(hidden_note(content, &[]));
                    after_note = true;
                    Self::sync(opts.checkpointer, &ctx, &mut state).await;
                    continue;
                }
                // Streaming dropped a call it could not assemble: no tool
                // ran, and a turn left here would end on `done` with nothing
                // for the user. Tell the model, hidden from the user, and let
                // it retry with valid arguments, at most 3 times in a row.
                if dropped {
                    if !dropped_retries.take() {
                        let who = effective.clone().or_else(|| active.model.clone()).unwrap_or_else(|| "The model".into());
                        return Err(AgentError::Request {
                            message: format!("{who} sent an incomplete tool call {} times in a row.", dropped_retries.used),
                            status: None,
                            provider: active.model.clone(),
                        });
                    }
                    tracing::warn!("agent_dropped_tool_call_retry agent={} iteration={} attempt={}/{}", self.name, iteration, dropped_retries.used, RetryBudget::CAP);
                    state.messages.push(hidden_note(&dropped_tool_call_note(assistant.meta.extra.as_ref()), &[]));
                    after_note = true;
                    Self::sync(opts.checkpointer, &ctx, &mut state).await;
                    continue;
                }
                // The first text answer of a run asked to check its work:
                // one note, then the next text-only reply ends the run.
                if let Some(note) = opts.one_shot.as_ref().and_then(|l| l.final_check_note()) {
                    tracing::info!("agent_final_check_note agent={} iteration={}", self.name, iteration);
                    state.messages.push(hidden_note(&note, &[]));
                    after_note = true;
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
                        after_note = true;
                        Self::sync(opts.checkpointer, &ctx, &mut state).await;
                        continue;
                    }
                }
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                break;
            }

            if interrupted() {
                for tc in &tc_list {
                    state.messages.push(tool_msg(tc, "Cancelled by the human."));
                }
                Self::sync(opts.checkpointer, &ctx, &mut state).await;
                break;
            }

            let dispatch = self.run_step(&ctx, &mut state, &hooks, &run_tools, &base_ctx, &sem, &opts, &tc_list).await;
            match dispatch {
                Dispatch::Cancelled => {
                    Self::sync(opts.checkpointer, &ctx, &mut state).await;
                    break;
                }
                Dispatch::Suspended(id) => {
                    question = Some(id);
                    break;
                }
                Dispatch::Ok => {}
            }
            Self::sync(opts.checkpointer, &ctx, &mut state).await;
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
        let plan_notified = state.metadata.lock().unwrap().contains_key(crate::tools::plan::PLAN_NOTIFIED_META);
        Ok(RunOutcome { messages: state.messages, question, plan_notified })
    }
}

#[cfg(test)]
mod tests;
