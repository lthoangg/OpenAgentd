//! The response id on a `chat` span: which stream's id is recorded.

use super::*;
use appv3_core::otel::{Span, SpanKind};
use appv3_providers::{ChatCompletionDelta, ChunkStream};
use async_trait::async_trait;
use futures::StreamExt;
use std::sync::Mutex;

fn ctx() -> RunContext {
    RunContext { session_id: None, run_id: "run".into(), agent_name: "lead".into(), workspace: None }
}

/// One step of a [`Scripted`] stream.
enum Step {
    Chunk(ChatCompletionChunk),
    /// The connection drops.
    Drop,
    /// Nothing more comes until the gate opens.
    Wait(Arc<tokio::sync::Notify>),
    /// Nothing more ever comes.
    Hang,
}

/// Streams the scripted steps of each request in turn.
struct Scripted {
    streams: Mutex<Vec<Vec<Step>>>,
    kw: Kwargs,
}

fn scripted(mut streams: Vec<Vec<Step>>) -> Arc<dyn LlmProvider> {
    streams.reverse();
    Arc::new(Scripted { streams: Mutex::new(streams), kw: Kwargs::new() })
}

#[async_trait]
impl LlmProvider for Scripted {
    fn model(&self) -> &str {
        "mock"
    }
    fn provider_name(&self) -> Option<&str> {
        Some("mock")
    }
    fn base_kwargs(&self) -> &Kwargs {
        &self.kw
    }
    async fn chat(&self, _: &[ChatMessage], _: Option<&[ToolSpec]>, _: &Kwargs) -> appv3_providers::ProviderResult<AssistantMessage> {
        unreachable!()
    }
    async fn stream(&self, _: &[ChatMessage], _: Option<&[ToolSpec]>, _: &Kwargs) -> appv3_providers::ProviderResult<ChunkStream> {
        let steps = self.streams.lock().unwrap().pop().expect("a scripted stream per request");
        Ok(Box::pin(futures::stream::iter(steps).then(|step| async move {
            match step {
                Step::Chunk(c) => Ok(c),
                Step::Drop => Err(dropped_error()),
                Step::Wait(gate) => {
                    gate.notified().await;
                    Ok(ChatCompletionChunk::delta("", "mock", ChatCompletionDelta::default(), None, None))
                }
                Step::Hang => std::future::pending().await,
            }
        })))
    }
}

fn dropped_error() -> ProviderError {
    ProviderError::Network("SSE stream ended before terminal \"message_stop\" frame".into())
}

/// A chunk of response `id` carrying `text`; `done` ends the stream.
fn chunk_of(id: &str, text: &str, done: bool) -> Step {
    let delta = ChatCompletionDelta { content: Some(text.into()), ..Default::default() };
    Step::Chunk(ChatCompletionChunk::delta(id, "mock", delta, done.then(|| "stop".to_string()), None))
}

/// The `chat` span one call to `provider` ends up with, as the agent loop
/// records it; `interrupt` is what stops the call early.
async fn chat_span(provider: Arc<dyn LlmProvider>, interrupt: Option<Event>) -> (Span, AssistantMessage) {
    use crate::hooks::otel::{ModelOutcome, OtelHook};
    let ctx = ctx();
    let state = AgentState::new(vec![], String::new());
    let span = Span::start_with_parent("chat mock", SpanKind::Client, None, vec![]);
    let args = StreamArgs {
        ctx: &ctx,
        state: &state,
        hooks: &[],
        interrupt: interrupt.as_ref(),
        hard_cancel: None,
        system_prompt: "",
        messages: vec![ChatMessage::user("hi")],
        tool_defs: &[],
        provider,
        label: "mock:mock",
        agent_name: "lead",
        agent_id: "lead-id",
    };
    let (msg, _, timing) = stream_and_assemble(args).await.unwrap();
    OtelHook::new("lead", Some("mock:mock")).end_model_span(&span, ModelOutcome::Ok(&msg, timing));
    (span, msg)
}

/// Calls that overlap each record the id of their own response, whichever
/// finishes first.
#[tokio::test(start_paused = true)]
async fn concurrent_calls_record_their_own_response_id() {
    let (gate_a, gate_b) = (Arc::new(tokio::sync::Notify::new()), Arc::new(tokio::sync::Notify::new()));
    let a = scripted(vec![vec![chunk_of("resp-a", "one ", false), Step::Wait(gate_a.clone()), chunk_of("resp-a", "two", true)]]);
    let b = scripted(vec![vec![chunk_of("resp-b", "three ", false), Step::Wait(gate_b.clone()), chunk_of("resp-b", "four", true)]]);
    let release = async {
        // Both are mid-stream before either goes on; B finishes first.
        tokio::time::sleep(Duration::from_millis(10)).await;
        gate_b.notify_one();
        tokio::time::sleep(Duration::from_millis(10)).await;
        gate_a.notify_one();
    };
    let (((span_a, msg_a), (span_b, msg_b)), ()) = tokio::join!(async { tokio::join!(chat_span(a, None), chat_span(b, None)) }, release);
    assert_eq!(msg_a.content.as_deref(), Some("one two"));
    assert_eq!(msg_b.content.as_deref(), Some("three four"));
    assert_eq!(span_a.attr("gen_ai.response.id"), Some(json!("resp-a")));
    assert_eq!(span_b.attr("gen_ai.response.id"), Some(json!("resp-b")));
}

/// A stream that drops and is retried records the id of the retry, not of
/// the partial first attempt.
#[tokio::test(start_paused = true)]
async fn a_retried_call_records_the_response_id_of_the_accepted_stream() {
    let provider = scripted(vec![vec![chunk_of("resp-first", "par", false), Step::Drop], vec![chunk_of("resp-second", "whole ", false), chunk_of("resp-second", "answer", true)]]);
    let (span, msg) = chat_span(provider, None).await;
    assert_eq!(msg.content.as_deref(), Some("whole answer"));
    assert_eq!(span.attr("gen_ai.response.id"), Some(json!("resp-second")));
}

/// Chunks of one stream that name different responses give no id at all.
#[tokio::test]
async fn chunks_with_different_ids_record_no_response_id() {
    let provider = scripted(vec![vec![chunk_of("resp-a", "x", false), chunk_of("resp-b", "y", true)]]);
    let (span, msg) = chat_span(provider, None).await;
    assert_eq!(msg.content.as_deref(), Some("xy"));
    assert!(!span.has_attr("gen_ai.response.id"));
}

/// A call stopped mid-stream has no complete response to join to.
#[tokio::test(start_paused = true)]
async fn a_stopped_call_records_no_response_id() {
    let provider = scripted(vec![vec![chunk_of("resp-a", "partial", false), Step::Hang]]);
    let stop = Event::new();
    let stopper = stop.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(1)).await;
        stopper.set();
    });
    let (span, msg) = chat_span(provider, Some(stop)).await;
    assert_eq!(msg.content.as_deref(), Some("partial"));
    assert!(!span.has_attr("gen_ai.response.id"));
}
