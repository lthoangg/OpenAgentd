//! The summariser's model call: its CLIENT span, the request, and what is
//! left out of it when the provider refuses it over a file or its length.

use super::{span_identity, SummarizationHook};
use crate::events;
use crate::hooks::otel::set_usage_span_attributes;
use crate::hooks::RunContext;
use crate::stream_store::store;
use crate::streaming::{RetryItem, RetryStream};
use crate::util::{head_chars, tail_chars};
use appv3_core::otel::{self, Span, SpanKind};
use appv3_providers::{usage::usage_to_dict, ChatMessage, ContentBlock, Kwargs};
use serde_json::{json, Value};

/// A failed summariser LLM call: its error type and message.
pub(super) struct LlmFailure {
    pub(super) name: String,
    pub(super) message: String,
    pub(super) cancelled: bool,
}

impl SummarizationHook {
    /// The LLM call inside the `summarization_llm_call` CLIENT span.
    pub(super) async fn call_llm(
        &self,
        ctx: &RunContext,
        messages: Vec<ChatMessage>,
        tools: Option<&[Value]>,
        max_tokens: Option<i64>,
    ) -> Result<(String, Option<Value>), LlmFailure> {
        let span = Span::start("summarization_llm_call", SpanKind::Client, span_identity(ctx));
        let t0 = std::time::Instant::now();
        let model_id = self.model_id.clone().or_else(|| self.provider.cost_model_id()).filter(|m| !m.is_empty());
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
            Ok((text, last_usage)) => {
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
                Ok((text.trim().to_string(), usage))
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
    ) -> Result<(String, Option<appv3_providers::Usage>), LlmFailure> {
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
        // The tools stay in the request so it matches the cached turn, but a
        // provider may not enforce `tool_choice: none` (Gemini: its NONE mode
        // drops the declarations and the cache with them). A summary that
        // called a tool instead of writing text is asked once more with no
        // tools to call. The call itself is never run.
        if tools.is_some() && matches!(&result, Ok(s) if s.called_tool && s.text.trim().is_empty()) {
            tracing::warn!("summarization_tool_call model={label}: retrying once without tools");
            result = self.stream_summary(ctx, &messages, None, kw, &label).await;
        }
        result.map(|s| (s.text, s.usage)).map_err(|e| match e {
            crate::streaming::ModelError::Agent(a) => {
                LlmFailure { name: crate::errors::error_type(&a).into(), message: a.to_string(), cancelled: matches!(a, crate::errors::AgentError::Cancelled) }
            }
            crate::streaming::ModelError::Transient { error_type, message } => LlmFailure { name: error_type, message, cancelled: false },
        })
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

/// One summary attempt: its text, last usage, and whether it called a tool.
#[derive(Default)]
struct SummaryReply {
    text: String,
    usage: Option<appv3_providers::Usage>,
    called_tool: bool,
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

/// Chars per token assumed for what cutting a result saves: higher than
/// [`super::FALLBACK_CHARS_PER_TOKEN`], so the cut is rather too long.
const SAVED_CHARS_PER_TOKEN: usize = 4;

/// Cuts long tool results in a request to `model`, newest first, until it
/// should fit. For the call after one of `last_prompt` tokens, when nothing
/// else made room: the saved history stays whole. False when the request
/// already fits, or the model's limit is not known.
pub fn shorten_to_fit(messages: &mut [ChatMessage], last_prompt: i64, model: Option<&str>) -> bool {
    let mut over = super::tokens_over(last_prompt, messages, super::longest_prompt(&super::get_model_limits(model)));
    if over <= 0 {
        return false;
    }
    for m in messages.iter_mut().rev() {
        if over <= 0 {
            break;
        }
        let cut = cut_result(m, "the middle of this result was left out to fit the model's limit; run the call again for the part you need");
        over -= (cut / SAVED_CHARS_PER_TOKEN) as i64;
    }
    true
}

/// Keeps only both ends of the long tool results after the last reply, and
/// returns how much shorter the request got. The last call sent everything
/// before that reply, so that part fits the model and is in its prompt cache.
pub(super) fn cut_newest_results(messages: &mut [ChatMessage]) -> usize {
    let newest = messages.iter().rposition(|m| m.role() == "assistant").map_or(0, |i| i + 1);
    messages[newest..].iter_mut().map(|m| cut_result(m, "the middle of this result was left out of the summary request")).sum()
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
