//! The summariser's model call: its CLIENT span, the request, and what is
//! left out of it when the provider refuses it over a file or its length.

use super::threshold::longest_prompt;
use super::{get_model_limits, span_identity, DEFAULT_MAX_TOKEN_LENGTH, MIN_SUMMARY_TOKENS};
use crate::events;
use crate::hooks::otel::set_usage_span_attributes;
use crate::hooks::RunContext;
use crate::stream_store::store;
use crate::streaming::{RetryItem, RetryStream};
use crate::util::{head_chars, tail_chars};
use appv3_core::otel::{self, Span, SpanKind};
use appv3_providers::{usage::usage_to_dict, ChatMessage, ContentBlock, Kwargs, LlmProvider};
use serde_json::{json, Value};
use std::sync::Arc;

/// A failed summariser LLM call: its error type and message.
pub(super) struct LlmFailure {
    pub(super) name: String,
    pub(super) message: String,
    pub(super) cancelled: bool,
}

/// What the summariser wrote, and its usage.
pub(super) struct Summary {
    pub(super) text: String,
    pub(super) usage: Option<Value>,
    /// Why it may not replace the history, when a second try did not help.
    pub(super) fault: Option<Fault>,
}

/// Why a reply is not a whole summary.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Fault {
    /// It called a tool. What text it has is the lead-in to that call.
    Tool,
    /// It hit the output limit, so its last sections are missing.
    CutOff,
    /// The model or a filter in front of it declined to go on.
    Refused,
    Blank,
}

impl Fault {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::Tool => "tool_call",
            Self::CutOff => "cut_off",
            Self::Refused => "refused",
            Self::Blank => "empty_llm_response",
        }
    }
}

/// A model that can write the summary, and what it takes.
#[derive(Clone)]
pub(super) struct Summariser {
    pub(super) provider: Arc<dyn LlmProvider>,
    pub(super) model_id: Option<String>,
    /// Upper bound on the summary's `max_tokens`; 0 sends none.
    pub(super) max_token_length: i64,
    /// Model context window (prompt + output), when the registry knows it.
    pub(super) context_window: Option<i64>,
    /// See [`longest_prompt`].
    pub(super) longest_prompt: Option<i64>,
}

impl Summariser {
    pub(super) fn new(provider: Arc<dyn LlmProvider>, model_id: Option<&str>) -> Self {
        let limits = get_model_limits(model_id);
        Self {
            provider,
            model_id: model_id.map(String::from),
            max_token_length: limits.max_completion_tokens.map_or(DEFAULT_MAX_TOKEN_LENGTH, |m| m.min(DEFAULT_MAX_TOKEN_LENGTH)),
            context_window: limits.context_length,
            longest_prompt: longest_prompt(&limits),
        }
    }

    /// The model id its usage is counted under.
    pub(super) fn billed_model(&self) -> Option<String> {
        self.model_id.clone().or_else(|| self.provider.cost_model_id()).filter(|m| !m.is_empty())
    }

    /// By how many tokens a request of `prompt` is longer than it takes, the
    /// shortest summary included; 0 when it fits or the limits are not known.
    pub(super) fn tokens_over(&self, prompt: i64) -> i64 {
        let past_prompt = self.longest_prompt.map_or(0, |l| prompt - l);
        let past_window = self.context_window.map_or(0, |w| prompt + MIN_SUMMARY_TOKENS - w);
        past_prompt.max(past_window).max(0)
    }

    /// The LLM call inside the `summarization_llm_call` CLIENT span.
    pub(super) async fn call_llm(&self, ctx: &RunContext, messages: Vec<ChatMessage>, tools: Option<&[Value]>, max_tokens: Option<i64>) -> Result<Summary, LlmFailure> {
        let span = Span::start("summarization_llm_call", SpanKind::Client, span_identity(ctx));
        let t0 = std::time::Instant::now();
        let model_id = self.billed_model();
        let mut provider_name = self.provider.provider_name().filter(|p| !p.is_empty()).map(String::from);
        span.set_attr("gen_ai.operation.name", "summarization");
        if let Some(p) = &provider_name {
            span.set_attr("gen_ai.provider.name", p.as_str());
        }
        if let Some(mid) = &model_id {
            let mut model_name = mid.clone();
            if let Some((pp, pm)) = mid.split_once(':') {
                if provider_name.is_none() {
                    provider_name = Some(pp.to_string()).filter(|p| !p.is_empty());
                }
                if !pm.is_empty() {
                    model_name = pm.to_string();
                }
            }
            span.set_attr("gen_ai.request.model", model_name);
            if let Some(p) = &provider_name {
                span.set_attr("gen_ai.provider.name", p.as_str());
            }
        }
        if let Some(m) = max_tokens {
            span.set_attr("gen_ai.request.max_tokens", m);
        }
        let res =
            otel::scope(Some(span.ctx()), self.call_llm_inner(ctx, messages, tools, max_tokens, model_id.clone(), crate::streaming::routes_by_session(provider_name.as_deref())))
                .await;
        match res {
            Err(f) => {
                if f.cancelled {
                    span.exit_with_exception(crate::errors::CANCELLED, "");
                } else {
                    span.set_attr("error.type", f.name.as_str());
                    span.set_error();
                    span.exit_with_exception(&f.name, &f.message);
                }
                Err(f)
            }
            Ok(reply) => {
                let fault = reply.fault();
                let SummaryReply { text, usage: last_usage, .. } = reply;
                span.set_attr("summarization.llm_duration_s", json!(appv3_core::pymath::py_round(t0.elapsed().as_secs_f64(), 3)));
                span.set_attr("summarization.response_length", text.chars().count());
                let usage = last_usage.map(|u| usage_to_dict(&u, model_id.as_deref()));
                if let Some(u) = &usage {
                    tracing::info!(
                        "summarization_usage model={:?} input={:?} output={:?} cache={}",
                        model_id,
                        u.get("input"),
                        u.get("output"),
                        u.get("cache").cloned().unwrap_or(json!(0))
                    );
                    set_usage_span_attributes(&span, u);
                }
                span.set_ok();
                span.end();
                Ok(Summary { text: text.trim().to_string(), usage, fault })
            }
        }
    }

    async fn call_llm_inner(
        &self,
        ctx: &RunContext,
        messages: Vec<ChatMessage>,
        tools: Option<&[Value]>,
        max_tokens: Option<i64>,
        model_id: Option<String>,
        send_session_id: bool,
    ) -> Result<SummaryReply, LlmFailure> {
        let mut kw = Kwargs::new();
        if let Some(m) = max_tokens {
            kw.insert("max_tokens".into(), json!(m));
        }
        kw.insert("tool_choice".into(), json!("none"));
        if send_session_id {
            if let Some(s) = &ctx.session_id {
                kw.insert("session_id".into(), json!(s));
            }
        }
        let label = model_id.clone().unwrap_or_else(|| "summarizer".into());
        let mut messages = crate::streaming::fit_request_images(messages, &label).await;
        let mut result = self.stream_summary(ctx, &messages, tools, kw.clone(), &label).await;
        // A provider refuses the whole request over one file it cannot
        // decode, such as a video read while it was still being rendered.
        // The summary is worth more than the media, so try once without it.
        if refused(&result) && drop_media(&mut messages) {
            tracing::warn!("summarization_media_refused model={label}: retrying once without images, audio or video");
            result = self.stream_summary(ctx, &messages, tools, kw.clone(), &label).await;
        }
        // Too long after all: the model's window is not known, or its tokens
        // are shorter than estimated. Without this `/compact` is refused the
        // same way each time, and the session cannot go on.
        if refused(&result) && cut_newest_results(&mut messages) > 0 {
            tracing::warn!("summarization_length_refused model={label}: retrying once with the newest results cut");
            result = self.stream_summary(ctx, &messages, tools, kw.clone(), &label).await;
        }
        // Only a whole summary may replace the history, so any other reply is
        // asked for once more.
        if let Some(fault) = result.as_ref().ok().and_then(SummaryReply::fault) {
            tracing::warn!("summarization_unfinished model={label} reason={}: retrying once", fault.as_str());
            // The tools stay in the request so it matches the cached turn,
            // but a provider may not enforce `tool_choice: none` (Gemini: its
            // NONE mode drops the declarations and the cache with them). The
            // call itself is never run.
            let tools = tools.filter(|_| fault != Fault::Tool);
            if fault == Fault::CutOff {
                let room = max_tokens.map(|max| self.make_room(&mut messages, max));
                if let Some(room) = room {
                    kw.insert("max_tokens".into(), json!(room));
                }
                ask_for_shorter(&mut messages, room);
            }
            result = self.stream_summary(ctx, &messages, tools, kw, &label).await;
        }
        result.map_err(|e| match e {
            crate::streaming::ModelError::Agent(a) => {
                LlmFailure { name: crate::errors::error_type(&a).into(), message: a.to_string(), cancelled: matches!(a, crate::errors::AgentError::Cancelled) }
            }
            crate::streaming::ModelError::Transient { error_type, message } => LlmFailure { name: error_type, message, cancelled: false },
        })
    }

    /// The output budget for a second try after `max` was not enough. A budget
    /// the full context left small grows by what cutting the newest results saves.
    fn make_room(&self, messages: &mut [ChatMessage], max: i64) -> i64 {
        if max >= self.max_token_length {
            return max;
        }
        (max + (cut_newest_results(messages) / SAVED_CHARS_PER_TOKEN) as i64).min(self.max_token_length)
    }

    async fn stream_summary(
        &self,
        ctx: &RunContext,
        messages: &[ChatMessage],
        tools: Option<&[Value]>,
        kw: Kwargs,
        label: &str,
    ) -> Result<SummaryReply, crate::streaming::ModelError> {
        let mut rs = RetryStream::new(self.provider.clone(), label, messages, tools, kw, None, None);
        let mut reply = SummaryReply::default();
        loop {
            match rs.next().await? {
                Some(RetryItem::Restart) => reply = SummaryReply::default(),
                Some(RetryItem::Chunk(c)) => {
                    if c.usage.is_some() {
                        reply.usage = c.usage.clone();
                    }
                    if c.choices.first().is_some_and(|ch| ch.delta.tool_calls.as_ref().is_some_and(|t| !t.is_empty())) {
                        reply.called_tool = true;
                    }
                    if let Some(finish) = c.choices.first().and_then(|ch| ch.finish_reason.clone()).filter(|f| !f.is_empty()) {
                        reply.finish = Some(finish);
                    }
                    if let Some(content) = c.choices.first().and_then(|ch| ch.delta.content.clone()).filter(|s| !s.is_empty()) {
                        reply.text.push_str(&content);
                        if let Some(sid) = &ctx.session_id {
                            store().push_event(sid, &events::summarization_content(&ctx.agent_name, &content), false);
                        }
                    }
                }
                None => break,
            }
        }
        Ok(reply)
    }
}

/// One summary attempt: its text, last usage, whether it called a tool, and
/// the finish reason the provider gave, if any.
#[derive(Default)]
struct SummaryReply {
    text: String,
    usage: Option<appv3_providers::Usage>,
    called_tool: bool,
    finish: Option<String>,
}

impl SummaryReply {
    /// Why this is not a whole summary. A provider that gives no finish reason
    /// is taken at its word: its text counts unless there is none.
    fn fault(&self) -> Option<Fault> {
        match self.finish.as_deref() {
            Some("refusal" | "content_filter" | "SAFETY" | "RECITATION" | "PROHIBITED_CONTENT" | "BLOCKLIST" | "SPII") => Some(Fault::Refused),
            _ if self.called_tool => Some(Fault::Tool),
            Some("MALFORMED_FUNCTION_CALL" | "UNEXPECTED_TOOL_CALL") => Some(Fault::Tool),
            Some("length" | "max_tokens" | "model_context_window_exceeded") => Some(Fault::CutOff),
            _ if self.text.trim().is_empty() => Some(Fault::Blank),
            _ => None,
        }
    }
}

/// Ends the request, its last message, with how short the summary must be to
/// fit `room` output tokens. The rest stays the same, for the prompt cache.
fn ask_for_shorter(messages: &mut [ChatMessage], room: Option<i64>) {
    let words = room.map_or(600, |r| (r / 3).clamp(300, 1_200));
    if let Some(ChatMessage::User { content: Some(text), .. }) = messages.last_mut() {
        text.push_str(&format!("\n\nAn earlier attempt at this note was cut off at the output limit. Write at most {words} words in total, and keep every section, each shorter."));
    }
}

/// The provider rejected the request itself (malformed, too long, or a 500
/// over its images: the one 500 that is not retried).
fn refused(result: &Result<SummaryReply, crate::streaming::ModelError>) -> bool {
    matches!(result, Err(crate::streaming::ModelError::Agent(crate::errors::AgentError::Request { status: Some(400 | 413 | 500), .. })))
}

/// Characters kept of each end of a result [`cut_result`] cuts.
const CUT_RESULT_CHARS: usize = 2_000;

/// Keeps only both ends of a long tool result, with `note` between them;
/// returns how much shorter it got.
fn cut_result(m: &mut ChatMessage, note: &str) -> usize {
    let ChatMessage::Tool { content: Some(text), .. } = m else { return 0 };
    let (head, tail) = (head_chars(text, CUT_RESULT_CHARS), tail_chars(text, CUT_RESULT_CHARS));
    let short = format!("{head}\n[… {note} …]\n{tail}");
    let cut = text.len().saturating_sub(short.len());
    if cut > 0 {
        *text = short;
    }
    cut
}

/// The note in a result cut for the summary request.
pub(super) const LEFT_OUT_OF_SUMMARY: &str = "the middle of this result was left out of the summary request";

/// Chars per token assumed for what cutting a result saves: higher than
/// [`super::FALLBACK_CHARS_PER_TOKEN`], so the cut is rather too long.
const SAVED_CHARS_PER_TOKEN: usize = 4;

/// Cuts long tool results in a request to `model`, newest first, until it
/// should fit. For the call after one of `last_prompt` tokens, when nothing
/// else made room: the saved history stays whole. False when the request
/// already fits, or the model's limit is not known.
pub fn shorten_to_fit(messages: &mut [ChatMessage], last_prompt: i64, model: Option<&str>) -> bool {
    let over = super::tokens_over(last_prompt, messages, longest_prompt(&get_model_limits(model)));
    if over > 0 {
        cut_results(messages, over, "the middle of this result was left out to fit the model's limit; run the call again for the part you need");
    }
    over > 0
}

/// Cuts long tool results, newest first, until `over` tokens are saved;
/// returns how many characters that took out.
pub(super) fn cut_results(messages: &mut [ChatMessage], over: i64, note: &str) -> usize {
    let mut cut = 0;
    for m in messages.iter_mut().rev() {
        if (cut / SAVED_CHARS_PER_TOKEN) as i64 >= over {
            break;
        }
        cut += cut_result(m, note);
    }
    cut
}

/// Keeps only both ends of the long tool results after the last reply, and
/// returns how much shorter the request got. The last call sent everything
/// before that reply, so that part fits the model and is in its prompt cache.
pub(super) fn cut_newest_results(messages: &mut [ChatMessage]) -> usize {
    let newest = messages.iter().rposition(|m| m.role() == "assistant").map_or(0, |i| i + 1);
    messages[newest..].iter_mut().map(|m| cut_result(m, LEFT_OUT_OF_SUMMARY)).sum()
}

/// Replaces every image, audio and video block with a one-line note; false
/// when there were none.
fn drop_media(messages: &mut [ChatMessage]) -> bool {
    let mut dropped = false;
    for m in messages.iter_mut() {
        let (ChatMessage::User { parts: Some(p), .. } | ChatMessage::Tool { parts: Some(p), .. }) = m else { continue };
        for b in p.iter_mut() {
            let note = match b {
                ContentBlock::Text { .. } => continue,
                ContentBlock::MediaFile { path, .. } => format!("[{path}: left out of the summary request]"),
                _ => "[Image: left out of the summary request]".to_string(),
            };
            *b = ContentBlock::text(note);
            dropped = true;
        }
    }
    dropped
}
