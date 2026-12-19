//! GenAI-convention spans and metrics
//! for every agent run. The `wrap_model_call` / `wrap_tool_call` halves are
//! driven from `Agent::run` via [`Hook::as_otel`] so the span can be made
//! current for the wrapped future.
//!
//! A `chat` span's `gen_ai.usage.*` is that call's; an `agent_run` span's
//! is the total of the run's `chat` calls (compaction and title calls have
//! spans of their own). Run spans written up to v3.67 carried the last
//! call's input and output instead; the readers skip run-span usage.

mod fingerprint;

use super::{AgentState, Hook, ModelRequest, RunContext};
use crate::streaming::StreamTiming;
use appv3_core::otel::{self, Span, SpanCtx, SpanKind};
use appv3_providers::{AssistantMessage, ChatMessage, ToolCall};
use async_trait::async_trait;
use fingerprint::{last_requests, RequestFingerprint, MAX_TRACKED_REQUESTS};
use serde_json::{json, Value};
use std::sync::Mutex;
use std::time::Instant;

/// Span attribute naming the turn's workspace root (GenAI
/// semantic conventions have no workspace notion).
pub const WORKSPACE_ATTR: &str = "openagentd.workspace";
/// `chat` span attribute (GenAI semconv): seconds from issuing the request
/// to the first chunk carrying output (see [`StreamTiming::ttft`]).
pub const TTFT_ATTR: &str = "gen_ai.response.time_to_first_chunk";
/// `chat` span attribute (GenAI semconv): the id the provider gave the
/// response (see [`StreamTiming::response_id`]).
pub const RESPONSE_ID_ATTR: &str = "gen_ai.response.id";
/// `chat` span attribute: output tokens per second while the
/// model streamed output (see [`StreamTiming::output_tokens_per_second`]).
pub const OUTPUT_TPS_ATTR: &str = "openagentd.response.output_tokens_per_second";
/// `agent_run` span attribute: the run was stopped before it
/// finished. A stop is not a failure, so such runs keep status OK.
pub const RUN_CANCELLED_ATTR: &str = "openagentd.run.cancelled";
/// `chat` span attribute: short hash of the final system prompt.
pub const SYSTEM_SHA_ATTR: &str = "openagentd.request.system_sha";
/// `chat` span attribute: short hash of the tool definitions.
pub const TOOLS_SHA_ATTR: &str = "openagentd.request.tools_sha";
/// `chat` span attribute: what changed in the part of the
/// previous call's request this call sends again (`tools`, `system`,
/// `messages@N` for the first changed message). Absent when the previous
/// request is an unchanged prefix, which is what a prompt cache needs.
pub const PREFIX_CHANGE_ATTR: &str = "openagentd.request.prefix_change";
/// `agent_run` and `goal_check` span attribute: the session goal
/// a goal turn or completion check works for (API id).
pub const GOAL_ID_ATTR: &str = "openagentd.goal.id";
/// `agent_run` span attribute: which of its goal's turns the
/// run is, from 1.
pub const GOAL_TURN_ATTR: &str = "openagentd.goal.turn";
/// Exit code of a shell command, read from its `[Succeeded]` / `[Failed — exit code N]`
/// header. The span stays OK: `grep` finding nothing exits 1.
pub const TOOL_EXIT_CODE_ATTR: &str = "openagentd.tool.exit_code";
/// Set when a shell command hit its timeout (`[Timed out after Ns]`).
pub const TOOL_TIMED_OUT_ATTR: &str = "openagentd.tool.timed_out";
/// `execute_tool` span attribute: `read` or `write`, when the
/// call reads or writes a memory page.
pub const MEMORY_OP_ATTR: &str = "openagentd.memory.op";
/// `execute_tool` span attribute: the memory pages the call
/// names, relative to the memory root, comma-joined.
pub const MEMORY_PAGE_ATTR: &str = "openagentd.memory.page";
/// `execute_tool` span attribute: a memory write was refused
/// (its result starts with [`appv3_memory::REFUSAL_PREFIX`]).
pub const MEMORY_REFUSED_ATTR: &str = "openagentd.memory.refused";
/// `agent_run` span attributes: what the session's
/// `<openagentd_memory>` block holds ([`appv3_memory::BlockStats`]).
pub const MEMORY_BLOCK_CHARS_ATTR: &str = "openagentd.memory.block_chars";
pub const MEMORY_PAGES_ATTR: &str = "openagentd.memory.pages";
/// Comma-joined pinned pages cut to their limit (`""` for none).
pub const MEMORY_TRUNCATED_ATTR: &str = "openagentd.memory.truncated";
pub const MEMORY_LEFT_OUT_ATTR: &str = "openagentd.memory.left_out";
/// Pages shown in full because they are about the session's folder.
pub const MEMORY_FOLDER_PAGES_ATTR: &str = "openagentd.memory.folder_pages";

/// The `agent_run` attributes for a session's memory block.
pub fn memory_run_attrs(stats: &appv3_memory::BlockStats) -> Vec<(&'static str, Value)> {
    vec![
        (MEMORY_BLOCK_CHARS_ATTR, json!(stats.chars)),
        (MEMORY_PAGES_ATTR, json!(stats.pages)),
        (MEMORY_TRUNCATED_ATTR, json!(stats.truncated.join(","))),
        (MEMORY_LEFT_OUT_ATTR, json!(stats.left_out)),
        (MEMORY_FOLDER_PAGES_ATTR, json!(stats.folder_pages)),
    ]
}

/// The memory pages a call reads or writes, as `execute_tool` attributes.
/// Shell and script calls are not parsed: they name paths in free text.
fn memory_tool_attrs(ctx: &RunContext, tc: &ToolCall) -> Vec<(&'static str, Value)> {
    let args: Value = serde_json::from_str(&tc.function.arguments).unwrap_or(Value::Null);
    let resolve = |raw: &str| {
        let p = appv3_core::home::expanduser(raw.trim());
        match ctx.workspace.as_deref() {
            Some(ws) if p.is_relative() => std::path::Path::new(ws).join(p),
            _ => p,
        }
    };
    let (op, pages): (&str, Vec<String>) = match tc.function.name.as_str() {
        "read" => ("read", args.get("path").and_then(Value::as_str).and_then(|p| appv3_memory::page_of(&resolve(p))).into_iter().collect()),
        "memory" => {
            let root = appv3_memory::global_memory_root();
            ("write", args.get("page").and_then(Value::as_str).map(|p| appv3_memory::edit::page_name(&root, p)).into_iter().collect())
        }
        "patch" => {
            let text = args.get("patch_text").and_then(Value::as_str).unwrap_or("");
            let pages = text
                .lines()
                .filter_map(|l| ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "].iter().find_map(|h| l.strip_prefix(h)))
                .filter_map(|p| appv3_memory::page_of(&resolve(p)))
                .collect();
            ("write", pages)
        }
        _ => return vec![],
    };
    let mut pages = pages;
    pages.dedup();
    if pages.is_empty() {
        return vec![];
    }
    vec![(MEMORY_OP_ATTR, json!(op)), (MEMORY_PAGE_ATTR, json!(pages.join(",")))]
}

fn shell_outcome_attr(result: &str) -> Option<(&'static str, Value)> {
    if result.starts_with("[Succeeded]") {
        return Some((TOOL_EXIT_CODE_ATTR, json!(0)));
    }
    if result.starts_with("[Timed out after ") {
        return Some((TOOL_TIMED_OUT_ATTR, json!(true)));
    }
    let code = result.strip_prefix("[Failed — exit code ")?.split(']').next()?.trim().parse::<i64>().ok()?;
    Some((TOOL_EXIT_CODE_ATTR, json!(code)))
}

/// `set_usage_span_attributes` (usage dict from `usage_to_dict`).
pub fn set_usage_span_attributes(span: &Span, usage: &Value) {
    let get = |k: &str| usage.get(k).cloned().unwrap_or(json!(0));
    let truthy = |v: &Value| match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(o) => !o.is_empty(),
    };
    for (key, attr) in [
        ("input", "gen_ai.usage.input_tokens"),
        ("output", "gen_ai.usage.output_tokens"),
        ("cache", "gen_ai.usage.cache_read.input_tokens"),
        ("cache_write", "gen_ai.usage.cache_creation.input_tokens"),
        ("thoughts", "gen_ai.usage.reasoning_tokens"),
        ("tool_use", "gen_ai.usage.tool_use_tokens"),
    ] {
        let v = get(key);
        if truthy(&v) {
            span.set_attr(attr, v);
        }
    }
    if let Some(Value::Number(n)) = usage.get("cost").and_then(|c| c.get("estimated_usd")) {
        if n.as_f64().map(|f| f > 0.0).unwrap_or(false) {
            span.set_attr("gen_ai.usage.estimated_cost_usd", Value::Number(n.clone()));
        }
    }
}

/// Split a model id into `(provider, model)`.
pub fn parse_model_id(model_id: Option<&str>) -> (String, String) {
    match model_id {
        None | Some("") => ("unknown".into(), "unknown".into()),
        Some(m) => match m.split_once(':') {
            Some((p, rest)) => (if p.is_empty() { "unknown".into() } else { p.into() }, if rest.is_empty() { "unknown".into() } else { rest.into() }),
            None => ("unknown".into(), m.into()),
        },
    }
}

/// How a wrapped model call ended.
pub enum ModelOutcome<'a> {
    Ok(&'a AssistantMessage, StreamTiming),
    /// `(error type, message)`.
    Err(&'a str, &'a str),
}

/// How a wrapped tool call ended.
pub enum ToolOutcome<'a> {
    Ok(&'a str),
    QuestionSuspended(&'a str),
}

/// How an agent run ended, for its `agent_run` span.
pub enum RunEnd<'a> {
    Ok,
    /// Stopped by the user, or the run's future was dropped.
    Cancelled,
    /// `(error type, message)`.
    Err(&'a str, &'a str),
}

/// What a run's model calls used together, for its `agent_run` span.
#[derive(Default)]
struct RunUsage {
    input: i64,
    output: i64,
    cache: i64,
    cache_write: i64,
    thoughts: i64,
    tool_use: i64,
    cost: f64,
}

impl RunUsage {
    /// Adds one call's usage dict (from `usage_to_dict`).
    fn add(&mut self, usage: &Value) {
        let int = |k: &str| usage.get(k).and_then(Value::as_i64).unwrap_or(0);
        self.input += int("input");
        self.output += int("output");
        self.cache += int("cache");
        self.cache_write += int("cache_write");
        self.thoughts += int("thoughts");
        self.tool_use += int("tool_use");
        self.cost += usage.pointer("/cost/estimated_usd").and_then(Value::as_f64).unwrap_or(0.0);
    }

    fn as_dict(&self) -> Value {
        json!({
            "input": self.input, "output": self.output, "cache": self.cache, "cache_write": self.cache_write,
            "thoughts": self.thoughts, "tool_use": self.tool_use, "cost": {"estimated_usd": self.cost},
        })
    }
}

/// Where the hook's run is. One value under one lock: the span, the context
/// to restore, the start time and the spend belong to a run and move
/// together.
///
/// ```text
/// Idle --before_agent--> Active --end_run--> Ended
///                          ^                  |
///                          +--before_agent----+   (a hook may serve another run)
/// ```
///
/// `end_run` in `Idle` or `Ended` does nothing, which is what makes it safe
/// to call for every run.
enum Run {
    Idle,
    Active {
        span: Span,
        restore: Option<Option<SpanCtx>>,
        started: Instant,
        usage: RunUsage,
    },
    /// The span stays readable ([`OtelHook::run_span`]) after it ended.
    Ended {
        span: Span,
        started: Instant,
    },
}

pub struct OtelHook {
    agent_name: String,
    provider: String,
    model: String,
    run: Mutex<Run>,
    /// Extra `agent_run` span attributes (a goal turn's goal).
    run_attrs: Vec<(&'static str, Value)>,
}

impl OtelHook {
    pub fn new(agent_name: &str, model_id: Option<&str>) -> Self {
        let (provider, model) = parse_model_id(model_id);
        Self { agent_name: agent_name.into(), provider, model, run: Mutex::new(Run::Idle), run_attrs: Vec::new() }
    }

    /// Adds `attrs` to every `agent_run` span this hook starts (after any
    /// added before).
    pub fn with_run_attrs(mut self, attrs: Vec<(&'static str, Value)>) -> Self {
        self.run_attrs.extend(attrs);
        self
    }

    fn conv(ctx: &RunContext) -> String {
        ctx.session_id.clone().unwrap_or_else(|| "no-session".into())
    }

    /// The current run's `agent_run` span, or the last one once it ended.
    pub fn run_span(&self) -> Option<Span> {
        match &*self.run.lock().unwrap() {
            Run::Idle => None,
            Run::Active { span, .. } | Run::Ended { span, .. } => Some(span.clone()),
        }
    }

    /// End the run's `agent_run` span, once. [`Agent::run`](crate::agent::Agent::run)
    /// calls it for every run — a run without a span leaves its spend and
    /// failure unattributed. Later calls (and calls before the run started)
    /// do nothing.
    pub fn end_run(&self, outcome: RunEnd<'_>) {
        let (span, restore, usage) = {
            let mut run = self.run.lock().unwrap();
            let Run::Active { span, started, .. } = &*run else { return };
            let ended = Run::Ended { span: span.clone(), started: *started };
            let Run::Active { span, restore, usage, .. } = std::mem::replace(&mut *run, ended) else { unreachable!("matched above") };
            (span, restore, usage)
        };
        // Every way a run ends spent what its calls used.
        set_usage_span_attributes(&span, &usage.as_dict());
        match outcome {
            RunEnd::Ok => {
                span.set_ok();
                span.end();
            }
            RunEnd::Cancelled => {
                span.set_attr(RUN_CANCELLED_ATTR, true);
                span.record_exception(crate::errors::CANCELLED, "");
                span.set_ok();
                span.end();
            }
            RunEnd::Err(name, message) => {
                span.set_attr("error.type", name);
                span.exit_with_exception(name, message);
            }
        }
        if let Some(prev) = restore {
            otel::attach(prev);
        }
    }

    /// `(WORKSPACE_ATTR, workspace)` when the run has a workspace.
    fn workspace_attr(ctx: &RunContext) -> Option<(&'static str, Value)> {
        ctx.workspace.as_deref().filter(|w| !w.is_empty()).map(|w| (WORKSPACE_ATTR, json!(w)))
    }

    pub fn start_model_span(&self, ctx: &RunContext, req: &ModelRequest) -> Span {
        let mut attrs = vec![
            ("gen_ai.operation.name", json!("chat")),
            ("gen_ai.provider.name", json!(self.provider)),
            ("gen_ai.request.model", json!(self.model)),
            ("gen_ai.conversation.id", json!(Self::conv(ctx))),
            ("run_id", json!(ctx.run_id)),
            ("gen_ai.agent.name", json!(self.agent_name)),
            ("gen_ai.request.message_count", json!(req.messages.len())),
        ];
        // On the span itself too: a turn still running has no `agent_run`
        // span yet to attribute its spend through.
        attrs.extend(Self::workspace_attr(ctx));
        Span::start(format!("chat {}", self.model), SpanKind::Client, attrs)
    }

    /// Records the final request's fingerprint on `span`, and what changed
    /// in the part of this agent's previous request it sends again.
    pub fn record_request(&self, span: &Span, ctx: &RunContext, system_prompt: &str, tool_defs: &[Value], messages: &[ChatMessage]) {
        let fp = RequestFingerprint::of(system_prompt, tool_defs, messages);
        span.set_attr(SYSTEM_SHA_ATTR, json!(fp.system));
        span.set_attr(TOOLS_SHA_ATTR, json!(fp.tools));
        let key = format!("{}\u{0}{}", Self::conv(ctx), self.agent_name);
        let mut last = last_requests().lock().unwrap();
        if let Some(change) = last.get(&key).and_then(|prev| fp.change_since(prev)) {
            tracing::info!("request_prefix_changed agent={} session={:?} change={}", self.agent_name, ctx.session_id, change);
            span.set_attr(PREFIX_CHANGE_ATTR, json!(change));
        }
        if last.len() >= MAX_TRACKED_REQUESTS && !last.contains_key(&key) {
            last.clear();
        }
        last.insert(key, fp);
    }

    pub fn end_model_span(&self, span: &Span, outcome: ModelOutcome<'_>) {
        match outcome {
            ModelOutcome::Err(name, msg) => {
                span.set_attr("error.type", name);
                span.set_error();
                span.exit_with_exception(name, msg);
            }
            ModelOutcome::Ok(result, timing) => {
                let usage = result.meta.extra.as_ref().and_then(|e| e.get("usage")).cloned().unwrap_or(json!({}));
                set_usage_span_attributes(span, &usage);
                if let Run::Active { usage: spent, .. } = &mut *self.run.lock().unwrap() {
                    spent.add(&usage);
                }
                if let Some(m) = result.meta.extra.as_ref().and_then(|e| e.get("model")).filter(|m| crate::util::truthy(m)) {
                    span.set_attr("gen_ai.response.model", m.clone());
                }
                if let Some(ttft) = timing.ttft {
                    span.set_attr(TTFT_ATTR, ttft.as_secs_f64());
                }
                if let Some(id) = &timing.response_id {
                    span.set_attr(RESPONSE_ID_ATTR, id.as_str());
                }
                let output_tokens = usage.get("output").and_then(Value::as_i64).unwrap_or(0);
                if let Some(tps) = timing.output_tokens_per_second(output_tokens) {
                    span.set_attr(OUTPUT_TPS_ATTR, appv3_core::pymath::py_round(tps, 1));
                }
                span.set_ok();
                span.end();
            }
        }
    }

    pub fn start_tool_span(&self, ctx: &RunContext, tc: &ToolCall) -> Span {
        let mut attrs = vec![
            ("gen_ai.operation.name", json!("execute_tool")),
            ("gen_ai.tool.name", json!(tc.function.name)),
            ("gen_ai.tool.call.id", json!(tc.id)),
            ("gen_ai.agent.name", json!(self.agent_name)),
            ("gen_ai.conversation.id", json!(Self::conv(ctx))),
            ("run_id", json!(ctx.run_id)),
        ];
        attrs.extend(Self::workspace_attr(ctx));
        attrs.extend(memory_tool_attrs(ctx, tc));
        Span::start(format!("execute_tool {}", tc.function.name), SpanKind::Internal, attrs)
    }

    pub fn end_tool_span(&self, span: &Span, outcome: ToolOutcome<'_>) {
        match outcome {
            ToolOutcome::QuestionSuspended(msg) => {
                span.set_attr("tool.suspended", true);
                span.set_ok();
                span.exit_with_exception("QuestionSuspended", msg);
            }
            ToolOutcome::Ok(result) => {
                span.set_attr("tool.result.length", result.chars().count());
                if let Some((k, v)) = shell_outcome_attr(result) {
                    span.set_attr(k, v);
                }
                // A tool error reaches the model as `Error: <message>`.
                if result.strip_prefix("Error: ").unwrap_or(result).starts_with(appv3_memory::REFUSAL_PREFIX) {
                    span.set_attr(MEMORY_REFUSED_ATTR, true);
                }
                span.set_ok();
                span.end();
            }
        }
    }
}

#[async_trait]
impl Hook for OtelHook {
    fn as_otel(&self) -> Option<&OtelHook> {
        Some(self)
    }

    async fn before_agent(&self, ctx: &RunContext, _state: &mut AgentState) {
        let mut attrs = vec![
            ("gen_ai.agent.name", json!(self.agent_name)),
            ("gen_ai.provider.name", json!(self.provider)),
            ("gen_ai.request.model", json!(self.model)),
            ("gen_ai.conversation.id", json!(Self::conv(ctx))),
            ("run_id", json!(ctx.run_id)),
        ];
        attrs.extend(Self::workspace_attr(ctx));
        attrs.extend(self.run_attrs.iter().cloned());
        let span = Span::start(format!("agent_run {}", self.agent_name), SpanKind::Internal, attrs);
        let restore = otel::attach(Some(span.ctx()));
        *self.run.lock().unwrap() = Run::Active { span, restore, started: Instant::now(), usage: RunUsage::default() };
    }

    async fn after_agent(&self, ctx: &RunContext, _state: &mut AgentState, _resp: &AssistantMessage) {
        let elapsed = match &*self.run.lock().unwrap() {
            Run::Idle => 0.0,
            Run::Active { started, .. } | Run::Ended { started, .. } => started.elapsed().as_secs_f64(),
        };
        tracing::debug!("otel_agent_run_complete agent={} session={:?} elapsed_s={:.3}", self.agent_name, ctx.session_id, elapsed);
    }

    async fn on_rate_limit(&self, _ctx: &RunContext, retry_after: i64, attempt: i64, max_attempts: i64) {
        if let Some(span) = self.run_span() {
            span.add_event("rate_limit", vec![("retry_after_s", json!(retry_after as f64)), ("attempt", json!(attempt)), ("max_attempts", json!(max_attempts))]);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::{Agent, RunOptions};
    use crate::hooks::HookRef;
    use appv3_core::otel::StatusCode;
    use appv3_providers::mock::{MockProvider, MockTurn};
    use appv3_providers::{ChatMessage, LlmProvider, ProviderError};
    use std::sync::Arc;
    use std::time::Duration;

    fn run_opts(hook: &Arc<OtelHook>, metadata: serde_json::Map<String, Value>) -> RunOptions<'static> {
        RunOptions {
            session_id: Some("s-1".into()),
            run_id: None,
            mode: Default::default(),
            metadata,
            hooks: vec![hook.clone() as HookRef],
            injected_tools: vec![],
            interrupt: None,
            hard_cancel: None,
            checkpointer: None,
            provider: None,
            model_id: Some("mock:mock".into()),
            paths: Arc::new(appv3_tools::WorkspacePaths::new(std::path::Path::new("/tmp"), None)),
            workspace: Some("/w/app".into()),
            one_shot: None,
        }
    }

    fn agent(turns: Vec<MockTurn>) -> Agent {
        let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(turns));
        Agent::new(provider, "lead", "You are a test agent.", vec![], Some("mock:mock".into()))
    }

    #[tokio::test]
    async fn failed_run_ends_its_run_span_as_an_error() {
        let hook = Arc::new(OtelHook::new("lead", Some("mock:mock")));
        let res = agent(vec![MockTurn::Error(ProviderError::Auth("bad key".into()))]).run(vec![ChatMessage::user("hi")], run_opts(&hook, Default::default())).await;
        assert!(res.is_err());
        let span = hook.run_span().expect("run span started");
        assert!(!span.is_recording(), "a failed run must still write its agent_run span");
        assert_eq!(span.status(), StatusCode::Error);
        assert_eq!(span.attr("error.type"), Some(json!("ProviderAuthenticationError")));
        assert_eq!(span.attr(WORKSPACE_ATTR), Some(json!("/w/app")));
    }

    #[tokio::test]
    async fn compaction_only_run_ends_its_run_span() {
        let hook = Arc::new(OtelHook::new("lead", Some("mock:mock")));
        let opts = RunOptions { mode: crate::hooks::RunMode::Compaction, ..run_opts(&hook, Default::default()) };
        let res = agent(vec![]).run(vec![ChatMessage::user("hi")], opts).await;
        assert!(res.is_ok());
        let span = hook.run_span().expect("run span started");
        assert!(!span.is_recording(), "a run without an answer must still write its agent_run span");
        assert_eq!(span.status(), StatusCode::Ok);
    }

    #[tokio::test]
    async fn answered_run_ends_ok_with_usage() {
        let hook = Arc::new(OtelHook::new("lead", Some("mock:mock")));
        let res = agent(vec![MockProvider::text("hello")]).run(vec![ChatMessage::user("hi")], run_opts(&hook, Default::default())).await;
        assert!(res.is_ok());
        let span = hook.run_span().unwrap();
        assert!(!span.is_recording());
        assert_eq!(span.status(), StatusCode::Ok);
        assert!(span.has_attr("gen_ai.usage.input_tokens"));
    }

    /// A goal turn's run span names its goal and turn, so one goal's
    /// spend can be found in telemetry.
    #[tokio::test]
    async fn a_goal_turn_run_span_names_its_goal() {
        let hook = Arc::new(OtelHook::new("lead", Some("mock:mock")).with_run_attrs(vec![(GOAL_ID_ATTR, json!("g-1")), (GOAL_TURN_ATTR, json!(3))]));
        let res = agent(vec![MockProvider::text("hello")]).run(vec![ChatMessage::user("hi")], run_opts(&hook, Default::default())).await;
        assert!(res.is_ok());
        let span = hook.run_span().unwrap();
        assert_eq!(span.attr(GOAL_ID_ATTR), Some(json!("g-1")));
        assert_eq!(span.attr(GOAL_TURN_ATTR), Some(json!(3)));

        let plain = Arc::new(OtelHook::new("lead", Some("mock:mock")));
        agent(vec![MockProvider::text("hello")]).run(vec![ChatMessage::user("hi")], run_opts(&plain, Default::default())).await.unwrap();
        assert!(!plain.run_span().unwrap().has_attr(GOAL_ID_ATTR));
    }

    /// A goal turn's run span still says what the memory block held: the
    /// two sets of run attributes add up instead of replacing each other.
    #[tokio::test]
    async fn a_run_span_carries_memory_and_goal_attributes_together() {
        let stats = appv3_memory::BlockStats { chars: 1200, pages: 4, truncated: vec!["preferences.md".into()], left_out: 2, folder_pages: 1 };
        let hook = Arc::new(OtelHook::new("lead", Some("mock:mock")).with_run_attrs(memory_run_attrs(&stats)).with_run_attrs(vec![(GOAL_ID_ATTR, json!("g-1"))]));
        agent(vec![MockProvider::text("hello")]).run(vec![ChatMessage::user("hi")], run_opts(&hook, Default::default())).await.unwrap();
        let span = hook.run_span().unwrap();
        assert_eq!(span.attr(MEMORY_BLOCK_CHARS_ATTR), Some(json!(1200)));
        assert_eq!(span.attr(MEMORY_PAGES_ATTR), Some(json!(4)));
        assert_eq!(span.attr(MEMORY_TRUNCATED_ATTR), Some(json!("preferences.md")));
        assert_eq!(span.attr(MEMORY_LEFT_OUT_ATTR), Some(json!(2)));
        assert_eq!(span.attr(MEMORY_FOLDER_PAGES_ATTR), Some(json!(1)));
        assert_eq!(span.attr(GOAL_ID_ATTR), Some(json!("g-1")));
    }

    #[tokio::test]
    async fn dropped_run_ends_its_run_span_as_cancelled() {
        let hook = Arc::new(OtelHook::new("lead", Some("mock:mock")));
        let ctx = RunContext { session_id: Some("s-1".into()), run_id: "r".into(), agent_name: "lead".into(), workspace: None };
        let mut state = AgentState::new(vec![], String::new());
        appv3_core::otel::scope(None, async {
            hook.before_agent(&ctx, &mut state).await;
            drop(crate::agent::RunSpanGuard::new(vec![hook.clone() as HookRef]));
        })
        .await;
        let span = hook.run_span().unwrap();
        assert!(!span.is_recording());
        assert_eq!(span.status(), StatusCode::Ok, "a stop is not a failure");
        assert_eq!(span.attr(RUN_CANCELLED_ATTR), Some(json!(true)));
    }

    /// Presses Stop as the first chunk streams, like the user mid-answer.
    struct StopOnFirstChunk(crate::util::Event);

    #[async_trait::async_trait]
    impl crate::hooks::Hook for StopOnFirstChunk {
        async fn on_model_delta(&self, _ctx: &RunContext, _state: &AgentState, _chunk: &appv3_providers::ChatCompletionChunk) {
            self.0.set();
        }
    }

    #[tokio::test]
    async fn run_stopped_mid_answer_ends_its_run_span_as_cancelled() {
        let hook = Arc::new(OtelHook::new("lead", Some("mock:mock")));
        let stop = crate::util::Event::new();
        let mut opts = run_opts(&hook, Default::default());
        opts.interrupt = Some(stop.clone());
        opts.hooks.push(Arc::new(StopOnFirstChunk(stop)));
        let res = agent(vec![MockProvider::text("hello")]).run(vec![ChatMessage::user("hi")], opts).await;
        assert!(res.is_ok(), "a soft stop keeps the partial answer");
        let span = hook.run_span().unwrap();
        assert!(!span.is_recording());
        assert_eq!(span.status(), StatusCode::Ok, "a stop is not a failure");
        assert_eq!(span.attr(RUN_CANCELLED_ATTR), Some(json!(true)));
    }

    #[tokio::test]
    async fn run_stopped_before_its_first_call_ends_its_run_span_as_cancelled() {
        let hook = Arc::new(OtelHook::new("lead", Some("mock:mock")));
        let stop = crate::util::Event::new();
        stop.set();
        let mut opts = run_opts(&hook, Default::default());
        opts.interrupt = Some(stop);
        let res = agent(vec![]).run(vec![ChatMessage::user("hi")], opts).await;
        assert!(res.is_ok());
        let span = hook.run_span().unwrap();
        assert!(!span.is_recording());
        assert_eq!(span.attr(RUN_CANCELLED_ATTR), Some(json!(true)));
    }

    #[test]
    fn chat_and_tool_spans_carry_the_workspace() {
        let hook = OtelHook::new("lead", Some("mock:mock"));
        let mut ctx = RunContext { session_id: Some("s-1".into()), run_id: "r".into(), agent_name: "lead".into(), workspace: Some("/w/app".into()) };
        let req = ModelRequest { messages: vec![], system_prompt: String::new() };
        let tc = ToolCall::new("c1", "read", "{}");
        assert_eq!(hook.start_model_span(&ctx, &req).attr(WORKSPACE_ATTR), Some(json!("/w/app")));
        assert_eq!(hook.start_tool_span(&ctx, &tc).attr(WORKSPACE_ATTR), Some(json!("/w/app")));
        ctx.workspace = None;
        assert!(!hook.start_model_span(&ctx, &req).has_attr(WORKSPACE_ATTR));
        assert!(!hook.start_tool_span(&ctx, &tc).has_attr(WORKSPACE_ATTR));
    }

    #[test]
    fn tool_span_records_shell_exit_code_and_timeout() {
        let hook = OtelHook::new("lead", Some("mock:mock"));
        let ctx = RunContext { session_id: Some("s-1".into()), run_id: "r".into(), agent_name: "lead".into(), workspace: None };
        let tc = ToolCall::new("c1", "shell", "{}");
        let end = |result: &str| {
            let s = hook.start_tool_span(&ctx, &tc);
            hook.end_tool_span(&s, ToolOutcome::Ok(result));
            (s.attr(TOOL_EXIT_CODE_ATTR), s.attr(TOOL_TIMED_OUT_ATTR))
        };
        assert_eq!(end("[Failed — exit code 2]\n\nboom"), (Some(json!(2)), None));
        assert_eq!(end("[Succeeded]\n\nok"), (Some(json!(0)), None));
        assert_eq!(end("[Timed out after 60s]\n\n…"), (None, Some(json!(true))));
        assert_eq!(end("file contents"), (None, None));
    }

    /// Memory use is counted from these, not from regexes over stored
    /// tool calls: a read or a patch of a page names it, other files do not.
    #[test]
    fn tool_span_names_the_memory_pages_a_call_reads_or_writes() {
        let hook = OtelHook::new("lead", Some("mock:mock"));
        let root = appv3_memory::global_memory_root();
        let ctx = RunContext { session_id: Some("s-1".into()), run_id: "r".into(), agent_name: "lead".into(), workspace: Some("/w/app".into()) };
        let attrs = |name: &str, args: Value| {
            let s = hook.start_tool_span(&ctx, &ToolCall::new("c1", name, args.to_string()));
            (s.attr(MEMORY_OP_ATTR), s.attr(MEMORY_PAGE_ATTR))
        };
        let user = root.join("user.md").display().to_string();
        assert_eq!(attrs("read", json!({"path": user})), (Some(json!("read")), Some(json!("user.md"))));
        let patch = format!("*** Begin Patch\n*** Update File: {}\n@@\n-a\n+b\n*** Add File: src/main.rs\n+x\n*** End Patch", root.join("projects/tv.md").display());
        assert_eq!(attrs("patch", json!({"patch_text": patch})), (Some(json!("write")), Some(json!("projects/tv.md"))));
        assert_eq!(attrs("read", json!({"path": "src/main.rs"})), (None, None));
        assert_eq!(attrs("shell", json!({"command": format!("cat {user}")})), (None, None));
        assert_eq!(attrs("memory", json!({"action": "save", "page": "preferences.md", "text": "- Use Bun."})), (Some(json!("write")), Some(json!("preferences.md"))));

        let s = hook.start_tool_span(&ctx, &ToolCall::new("c2", "patch", "{}"));
        hook.end_tool_span(&s, ToolOutcome::Ok(&format!("{} preferences.md would be 1,600 chars", appv3_memory::REFUSAL_PREFIX)));
        assert_eq!(s.attr(MEMORY_REFUSED_ATTR), Some(json!(true)));
    }

    fn answer(output_tokens: i64) -> AssistantMessage {
        let mut a = AssistantMessage::default();
        a.meta.extra = Some(serde_json::Map::from_iter([("usage".to_string(), json!({"input": 10, "output": output_tokens}))]));
        a
    }

    /// The run span's `gen_ai.usage.*` is what the run's model calls used
    /// together, whichever way the run ends, not its last call's.
    #[tokio::test]
    async fn run_span_usage_totals_every_model_call_of_the_run() {
        let usage = |input: i64, output: i64, cache: i64, cost: f64| {
            let mut a = AssistantMessage::default();
            a.meta.extra = Some(serde_json::Map::from_iter([(
                "usage".to_string(),
                json!({"input": input, "output": output, "cache": cache, "cache_write": 5, "cost": {"estimated_usd": cost}}),
            )]));
            a
        };
        for stopped in [false, true] {
            let hook = OtelHook::new("lead", Some("mock:mock"));
            let ctx = RunContext { session_id: Some("s-1".into()), run_id: "r".into(), agent_name: "lead".into(), workspace: None };
            let req = ModelRequest { messages: vec![], system_prompt: String::new() };
            let mut state = AgentState::new(vec![], String::new());
            appv3_core::otel::scope(None, async {
                hook.before_agent(&ctx, &mut state).await;
                for (input, output, cache, cost) in [(1000, 10, 900, 0.25), (1200, 20, 1000, 0.5)] {
                    let span = hook.start_model_span(&ctx, &req);
                    hook.end_model_span(&span, ModelOutcome::Ok(&usage(input, output, cache, cost), StreamTiming::default()));
                }
                hook.end_run(if stopped { RunEnd::Cancelled } else { RunEnd::Ok });
            })
            .await;
            let span = hook.run_span().unwrap();
            assert_eq!(span.attr("gen_ai.usage.input_tokens"), Some(json!(2200)), "stopped={stopped}");
            assert_eq!(span.attr("gen_ai.usage.output_tokens"), Some(json!(30)));
            assert_eq!(span.attr("gen_ai.usage.cache_read.input_tokens"), Some(json!(1900)));
            assert_eq!(span.attr("gen_ai.usage.cache_creation.input_tokens"), Some(json!(10)));
            assert_eq!(span.attr("gen_ai.usage.estimated_cost_usd"), Some(json!(0.75)));
        }
    }

    /// A run ends once: before it began, or a second time, ending does nothing.
    #[tokio::test]
    async fn a_run_ends_once() {
        let hook = OtelHook::new("lead", Some("mock:mock"));
        hook.end_run(RunEnd::Ok);
        assert!(hook.run_span().is_none(), "ending before the run began made a span");
        let ctx = RunContext { session_id: Some("s-1".into()), run_id: "r".into(), agent_name: "lead".into(), workspace: None };
        let mut state = AgentState::new(vec![], String::new());
        appv3_core::otel::scope(None, async {
            hook.before_agent(&ctx, &mut state).await;
            hook.end_run(RunEnd::Ok);
            let span = hook.run_span().unwrap();
            assert!(!span.is_recording());
            // A late second end (the run was cancelled after it finished) must not touch the ended span.
            hook.end_run(RunEnd::Cancelled);
            assert!(!span.has_attr(RUN_CANCELLED_ATTR));
        })
        .await;
    }

    #[test]
    fn chat_span_records_time_to_first_chunk_and_output_speed() {
        let hook = OtelHook::new("lead", Some("mock:mock"));
        let timing = StreamTiming { ttft: Some(Duration::from_millis(800)), generation: Some(Duration::from_secs(2)), ..Default::default() };
        let span = Span::start_with_parent("chat mock", SpanKind::Client, None, vec![]);
        hook.end_model_span(&span, ModelOutcome::Ok(&answer(100), timing));
        assert!(span.has_attr(TTFT_ATTR));
        assert!(span.has_attr(OUTPUT_TPS_ATTR));

        // Nothing streamed (or no usage): neither is recorded.
        let span = Span::start_with_parent("chat mock", SpanKind::Client, None, vec![]);
        hook.end_model_span(&span, ModelOutcome::Ok(&answer(0), StreamTiming::default()));
        assert!(!span.has_attr(TTFT_ATTR));
        assert!(!span.has_attr(OUTPUT_TPS_ATTR));
    }

    #[test]
    fn chat_span_records_request_hashes_and_the_change_since_the_last_call() {
        let hook = OtelHook::new("lead", Some("mock:mock"));
        let ctx = RunContext { session_id: Some("fp-session".into()), run_id: "r".into(), agent_name: "lead".into(), workspace: None };
        let first = Span::start_with_parent("chat mock", SpanKind::Client, None, vec![]);
        hook.record_request(&first, &ctx, "sys", &[], &[ChatMessage::user("a")]);
        assert!(first.has_attr(SYSTEM_SHA_ATTR));
        assert!(first.has_attr(TOOLS_SHA_ATTR));
        assert!(!first.has_attr(PREFIX_CHANGE_ATTR), "nothing to compare the first call with");

        let second = Span::start_with_parent("chat mock", SpanKind::Client, None, vec![]);
        hook.record_request(&second, &ctx, "sys", &[], &[ChatMessage::user("a"), ChatMessage::user("b")]);
        assert!(!second.has_attr(PREFIX_CHANGE_ATTR));

        let third = Span::start_with_parent("chat mock", SpanKind::Client, None, vec![]);
        hook.record_request(&third, &ctx, "sys, edited", &[], &[ChatMessage::user("a"), ChatMessage::user("b")]);
        assert_eq!(third.attr(PREFIX_CHANGE_ATTR), Some(json!("system")));
    }
}
