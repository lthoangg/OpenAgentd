//! `StreamPublisherHook` — publishes agent events to the stream store.

use super::{AgentState, Hook, ModelRequest, RunContext, SharedMeta, ToolCallScope};
use crate::events::{self, utf16_len, Envelope, ProviderStatus, Streamed, UsageFrame};
use crate::stream_store::store;
use appv3_providers::{AssistantMessage, ChatCompletionChunk, ToolCall};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// FIFO tool_call_id resolution.
#[derive(Default)]
pub struct ToolIdResolver {
    queues: HashMap<String, Vec<String>>,
    resolved: HashMap<String, String>,
}

impl ToolIdResolver {
    pub fn register(&mut self, name: &str, id: &str) -> bool {
        let q = self.queues.entry(name.to_string()).or_default();
        if q.iter().any(|x| x == id) {
            return false;
        }
        q.push(id.to_string());
        true
    }
    pub fn resolve_start(&mut self, name: &str, internal: &str) -> String {
        let q = self.queues.entry(name.to_string()).or_default();
        let id = if let Some(i) = q.iter().position(|x| x == internal) {
            q.remove(i);
            internal.to_string()
        } else if !q.is_empty() {
            q.remove(0)
        } else {
            internal.to_string()
        };
        if q.is_empty() {
            self.queues.remove(name);
        }
        self.resolved.insert(internal.to_string(), id.clone());
        id
    }
    pub fn resolve_end(&mut self, internal: &str) -> String {
        self.resolved.remove(internal).unwrap_or_else(|| internal.to_string())
    }
    /// Calls a cut attempt announced and that will never start.
    fn forget(&mut self, ids: &[String]) {
        self.queues.retain(|_, q| {
            q.retain(|id| !ids.contains(id));
            !q.is_empty()
        });
    }
}

/// The model a live event names: the one the stored row will carry
/// (`provider:model`), so the transcript's label does not change when the
/// turn ends. The bare name the provider's stream reports (`reported`) is
/// only for a run that has no model id of its own.
fn shown_model(state: &AgentState, reported: Option<String>) -> Option<String> {
    state.meta_str("effective_model").filter(|m| !m.is_empty()).or(reported)
}

#[derive(Default)]
struct Totals {
    prompt: i64,
    completion: i64,
    cached: Option<i64>,
    thoughts: Option<i64>,
    tool_use: Option<i64>,
    count: i64,
    models: BTreeSet<String>,
    current_model: Option<String>,
}

pub struct StreamPublisherHook {
    session_id: String,
    agent: String,
    publish_reasoning: bool,
    resolver: Mutex<ToolIdResolver>,
    turn_started: Mutex<Option<Instant>>,
    model_started: Mutex<Option<Instant>>,
    /// First reasoning delta of the current model call, and the first
    /// content or tool-call delta after it; their gap is how long it thought.
    reasoning_span: Mutex<(Option<Instant>, Option<Instant>)>,
    totals: Mutex<Totals>,
    /// What the model call's current attempt has streamed.
    attempt: Mutex<Streamed>,
}

impl StreamPublisherHook {
    pub fn new(session_id: &str, agent: &str, publish_reasoning: bool) -> Self {
        Self {
            session_id: session_id.to_string(),
            agent: agent.to_string(),
            publish_reasoning,
            resolver: Mutex::new(ToolIdResolver::default()),
            turn_started: Mutex::new(None),
            model_started: Mutex::new(None),
            reasoning_span: Mutex::new((None, None)),
            totals: Mutex::new(Totals::default()),
            attempt: Mutex::new(Streamed::default()),
        }
    }

    fn push(&self, e: Envelope) {
        store().push_event(&self.session_id, &e, false);
    }

    /// A tool call started or ended: tell clients what the session does now
    /// (the dashboard's second line). Only while its turn runs.
    fn publish_now(&self) {
        if store().is_running(&self.session_id) {
            crate::broadcaster::publish("session_activity", json!({"session_id": self.session_id, "now": crate::session_now::working(&self.session_id)}));
        }
    }

    fn publish_usage(&self, usage: &Value, state: &AgentState) {
        let int = |k: &str| usage.get(k).and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)));
        let prompt = int("input").unwrap_or(0);
        let completion = int("output").unwrap_or(0);
        let cached = int("cache");
        let thoughts = int("thoughts");
        let tool_use = int("tool_use");
        let cost = usage.get("cost").and_then(|c| c.as_object()).and_then(|c| c.get("estimated_usd")).cloned();
        let display_model = {
            let mut t = self.totals.lock().unwrap();
            t.prompt += prompt;
            t.completion += completion;
            if let Some(c) = cached {
                t.cached = Some(t.cached.unwrap_or(0) + c);
            }
            if let Some(c) = thoughts {
                t.thoughts = Some(t.thoughts.unwrap_or(0) + c);
            }
            if let Some(c) = tool_use {
                t.tool_use = Some(t.tool_use.unwrap_or(0) + c);
            }
            t.count += 1;
            shown_model(state, t.current_model.clone())
        };
        let mut metadata = json!({"agent": self.agent});
        if let Some(m) = display_model.filter(|m| !m.is_empty()) {
            metadata["model"] = json!(m);
        }
        self.push(events::usage(
            &UsageFrame {
                prompt_tokens: prompt,
                completion_tokens: completion,
                total_tokens: prompt + completion,
                cached_tokens: cached,
                thoughts_tokens: thoughts,
                tool_use_tokens: tool_use,
                estimated_cost_usd: cost,
            },
            metadata,
        ));
    }
}

#[async_trait]
impl Hook for StreamPublisherHook {
    /// A script's nested calls show in its own row, not as rows of their own.
    fn wraps_nested_calls(&self) -> bool {
        false
    }
    async fn before_agent(&self, _ctx: &RunContext, _state: &mut AgentState) {
        *self.turn_started.lock().unwrap() = Some(Instant::now());
    }

    async fn before_model(&self, _ctx: &RunContext, _state: &mut AgentState, _req: &ModelRequest) -> Option<ModelRequest> {
        *self.model_started.lock().unwrap() = Some(Instant::now());
        *self.reasoning_span.lock().unwrap() = (None, None);
        *self.attempt.lock().unwrap() = Streamed::default();
        None
    }

    async fn on_model_attempt(&self, _ctx: &RunContext) {
        let sent = std::mem::take(&mut *self.attempt.lock().unwrap());
        if sent == Streamed::default() {
            return;
        }
        *self.reasoning_span.lock().unwrap() = (None, None);
        self.resolver.lock().unwrap().forget(&sent.tool_call_ids);
        self.push(events::reply_reset(&self.agent, &sent));
    }

    async fn after_model(&self, _ctx: &RunContext, state: &mut AgentState, resp: &mut AssistantMessage) {
        let started = self.turn_started.lock().unwrap().or(*self.model_started.lock().unwrap());
        if let Some(s) = started {
            let ms = appv3_core::pymath::py_round(s.elapsed().as_secs_f64() * 1000.0, 3);
            resp.meta.extra.get_or_insert_with(Default::default).insert("duration_ms".into(), json!(ms));
        }
        // Additive key; older readers ignore it.
        if let (Some(from), until) = *self.reasoning_span.lock().unwrap() {
            let elapsed = until.unwrap_or_else(Instant::now).duration_since(from);
            let ms = appv3_core::pymath::py_round(elapsed.as_secs_f64() * 1000.0, 3);
            resp.meta.extra.get_or_insert_with(Default::default).insert("thinking_duration_ms".into(), json!(ms));
        }
        let usage = resp.meta.extra.as_ref().and_then(|e| e.get("usage")).filter(|u| u.is_object()).cloned();
        if let Some(u) = usage {
            self.publish_usage(&u, state);
        }
    }

    async fn on_model_delta(&self, _ctx: &RunContext, state: &AgentState, chunk: &ChatCompletionChunk) {
        let display_model = {
            let mut t = self.totals.lock().unwrap();
            if !chunk.model.is_empty() {
                t.current_model = Some(chunk.model.clone());
                t.models.insert(chunk.model.clone());
            }
            shown_model(state, t.current_model.clone())
        };
        let Some(choice) = chunk.choices.first() else {
            return;
        };
        let mut metadata = json!({});
        if let Some(m) = display_model.filter(|m| !m.is_empty()) {
            metadata["model"] = json!(m);
        }
        if let Some(t) = state.meta_str("thinking_level") {
            metadata["thinking_level"] = json!(t);
        }
        // The account that is answering, as the saved row names it: the
        // composer shows it from the first word on.
        if let Some(label) = state.meta_str("credential_label") {
            metadata["credential_label"] = json!(label);
        }
        let d = &choice.delta;
        {
            let mut span = self.reasoning_span.lock().unwrap();
            if d.reasoning_content.as_deref().is_some_and(|r| !r.is_empty()) {
                span.0.get_or_insert_with(Instant::now);
            } else if span.0.is_some() && span.1.is_none() && (d.content.as_deref().is_some_and(|c| !c.is_empty()) || d.tool_calls.is_some()) {
                span.1 = Some(Instant::now());
            }
        }
        if self.publish_reasoning {
            if let Some(r) = d.reasoning_content.as_deref().filter(|s| !s.is_empty()) {
                self.attempt.lock().unwrap().thinking_chars += utf16_len(r);
                self.push(events::thinking(&self.agent, r, Some(metadata.clone())));
            }
        }
        if let Some(c) = d.content.as_deref().filter(|s| !s.is_empty()) {
            self.attempt.lock().unwrap().text_chars += utf16_len(c);
            self.push(events::message(&self.agent, c, Some(metadata.clone())));
        }
        for tc in d.tool_calls.iter().flatten() {
            let name = tc.function.as_ref().and_then(|f| f.name.clone()).unwrap_or_default();
            if name.is_empty() {
                continue;
            }
            let id = match tc.id.as_deref().filter(|s| !s.is_empty()) {
                Some(i) => i.to_string(),
                None => format!("{}:{}:{}", self.agent, name, tc.index.map(|i| i.to_string()).unwrap_or_else(|| "None".into())),
            };
            if !self.resolver.lock().unwrap().register(&name, &id) {
                continue;
            }
            self.attempt.lock().unwrap().tool_call_ids.push(id.clone());
            self.push(events::tool_call(&self.agent, Some(&id), &name, Some(metadata.clone())));
        }
    }

    async fn before_tool(&self, _ctx: &RunContext, _meta: &SharedMeta, tc: &ToolCall, scope: &mut ToolCallScope) -> Result<(), String> {
        let name = tc.function.name.clone();
        let ui_id = self.resolver.lock().unwrap().resolve_start(&name, &tc.id);
        scope.ui_id = ui_id.clone();
        scope.started = Instant::now();
        let streamed = stream_arguments(&name, &tc.function.arguments);
        self.push(events::tool_start(&self.agent, Some(&ui_id), &name, Some(&streamed)));
        self.publish_now();
        let seq = Arc::new(AtomicI64::new(0));
        let sid = self.session_id.clone();
        let agent = self.agent.clone();
        let tname = name.clone();
        let tid = ui_id.clone();
        scope.output = Some(Arc::new(move |text: String| {
            if text.is_empty() {
                return;
            }
            let n = seq.fetch_add(1, Ordering::SeqCst) + 1;
            store().push_event(&sid, &events::tool_output_delta(&agent, Some(&tid), &tname, &text, n), false);
        }));
        Ok(())
    }

    async fn after_tool(&self, _ctx: &RunContext, _meta: &SharedMeta, tc: &ToolCall, scope: &mut ToolCallScope, result: &mut String) {
        let ms = appv3_core::pymath::py_round(scope.started.elapsed().as_secs_f64() * 1000.0, 3);
        scope.duration_ms = Some(ms);
        let mut metadata = json!({"duration_ms": ms});
        if let Some(app) = &scope.mcp_app {
            metadata["mcp_app"] = app.clone();
        }
        if let Some(p) = scope.permission {
            metadata["permission"] = json!(p);
        }
        let end_id = self.resolver.lock().unwrap().resolve_end(&tc.id);
        let r = if result.is_empty() { None } else { Some(result.as_str()) };
        self.push(events::tool_end(&self.agent, Some(&end_id), &tc.function.name, r, Some(metadata)));
        self.publish_now();
    }

    async fn on_tool_cancelled(&self, _ctx: &RunContext, tc: &ToolCall, result: &str, duration_ms: Option<f64>) {
        let end_id = self.resolver.lock().unwrap().resolve_end(&tc.id);
        let metadata = duration_ms.map(|ms| json!({"duration_ms": ms}));
        self.push(events::tool_end(&self.agent, Some(&end_id), &tc.function.name, Some(result), metadata));
    }

    async fn after_nested_tool(&self, _ctx: &RunContext, tc: &ToolCall) {
        self.push(events::nested_tool_end(&self.agent, &tc.id, &tc.function.name, &tc.function.arguments));
    }

    async fn on_rate_limit(&self, _ctx: &RunContext, retry_after: i64, attempt: i64, max_attempts: i64) {
        self.push(events::rate_limit(retry_after, attempt, max_attempts));
    }

    async fn on_provider_retry(&self, _ctx: &RunContext, info: &ProviderStatus) {
        self.push(events::provider_status(&self.agent, info));
    }

    async fn on_provider_exhausted(&self, _ctx: &RunContext, info: &ProviderStatus) {
        self.push(events::provider_status(&self.agent, info));
    }

    async fn after_agent(&self, _ctx: &RunContext, _state: &mut AgentState, _resp: &AssistantMessage) {
        let t = std::mem::take(&mut *self.totals.lock().unwrap());
        if t.count > 1 && (t.prompt != 0 || t.completion != 0) {
            let models: Value = if t.models.is_empty() { Value::Null } else { json!(t.models.iter().collect::<Vec<_>>()) };
            self.push(events::usage(
                &UsageFrame {
                    prompt_tokens: t.prompt,
                    completion_tokens: t.completion,
                    total_tokens: t.prompt + t.completion,
                    cached_tokens: t.cached,
                    thoughts_tokens: t.thoughts,
                    tool_use_tokens: t.tool_use,
                    estimated_cost_usd: None,
                },
                json!({"turn_total": true, "agent": self.agent, "models": models}),
            ));
        }
    }
}

/// The arguments the live feed carries. A described shell call sends only its
/// description: the UI shows just that, and the command (often long) stays
/// in history, loaded when the transcript reloads.
fn stream_arguments(name: &str, arguments: &str) -> String {
    if name == "shell" {
        if let Ok(v) = serde_json::from_str::<Value>(arguments) {
            if let Some(d) = v.get("description").and_then(Value::as_str).map(str::trim).filter(|d| !d.is_empty()) {
                return json!({ "description": d }).to_string();
            }
        }
    }
    arguments.to_string()
}

#[cfg(test)]
mod stream_arguments_tests {
    use super::stream_arguments;

    #[test]
    fn described_shell_drops_the_command() {
        let out = stream_arguments("shell", r#"{"command":"bun test --all","description":"run tests"}"#);
        assert_eq!(out, r#"{"description":"run tests"}"#);
    }

    #[test]
    fn undescribed_shell_and_other_tools_keep_their_args() {
        let a = r#"{"command":"ls","description":"  "}"#;
        assert_eq!(stream_arguments("shell", a), a);
        let b = r#"{"path":"x","description":"d"}"#;
        assert_eq!(stream_arguments("read", b), b);
    }
}
