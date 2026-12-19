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
    /// Nothing more ever comes.
    Hang,
    /// Sets the event while the stream is being polled, as a stop arriving just
    /// as the stream ends does.
    Stop(Event),
}

/// Streams the scripted steps of each request in turn.
struct Scripted {
    streams: Mutex<Vec<Vec<Step>>>,
    kw: Kwargs,
    reports_id: bool,
}

/// A provider whose chunk ids are its server's.
fn scripted(streams: Vec<Vec<Step>>) -> Arc<dyn LlmProvider> {
    scripted_with(streams, true)
}

fn scripted_with(mut streams: Vec<Vec<Step>>, reports_id: bool) -> Arc<dyn LlmProvider> {
    streams.reverse();
    Arc::new(Scripted { streams: Mutex::new(streams), kw: Kwargs::new(), reports_id })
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
    fn reports_response_id(&self) -> bool {
        self.reports_id
    }
    async fn chat(&self, _: &[ChatMessage], _: Option<&[ToolSpec]>, _: &Kwargs) -> appv3_providers::ProviderResult<AssistantMessage> {
        unreachable!()
    }
    async fn stream(&self, _: &[ChatMessage], _: Option<&[ToolSpec]>, _: &Kwargs) -> appv3_providers::ProviderResult<ChunkStream> {
        let steps = self.streams.lock().unwrap().pop().expect("a scripted stream per request");
        Ok(Box::pin(
            futures::stream::iter(steps)
                .then(|step| async move {
                    match step {
                        Step::Chunk(c) => Some(Ok(c)),
                        Step::Drop => Some(Err(dropped_error())),
                        Step::Hang => std::future::pending().await,
                        Step::Stop(event) => {
                            event.set();
                            None
                        }
                    }
                })
                .filter_map(|item| async move { item }),
        ))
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

/// Ids from a provider that makes up its own are not the server's, however
/// consistent they are.
#[tokio::test]
async fn a_provider_that_makes_its_own_ids_records_no_response_id() {
    let provider = scripted_with(vec![vec![chunk_of("made-up", "x", false), chunk_of("made-up", "y", true)]], false);
    let (span, msg) = chat_span(provider, None).await;
    assert_eq!(msg.content.as_deref(), Some("xy"));
    assert!(!span.has_attr("gen_ai.response.id"));
}

/// A connection that closes cleanly before the model finished leaves a
/// partial message, not a response to join to.
#[tokio::test]
async fn a_stream_that_ends_without_a_finish_reason_records_no_response_id() {
    let provider = scripted(vec![vec![chunk_of("resp-a", "cut off", false)]]);
    let (span, msg) = chat_span(provider, None).await;
    assert_eq!(msg.content.as_deref(), Some("cut off"));
    assert!(!span.has_attr("gen_ai.response.id"));
}

/// Mixed ids in an attempt that is then retried do not taint the retry.
#[tokio::test(start_paused = true)]
async fn a_retry_after_mixed_ids_records_the_clean_attempts_id() {
    let provider = scripted(vec![vec![chunk_of("resp-a", "x", false), chunk_of("resp-b", "y", false), Step::Drop], vec![chunk_of("resp-c", "whole", true)]]);
    let (span, msg) = chat_span(provider, None).await;
    assert_eq!(msg.content.as_deref(), Some("whole"));
    assert_eq!(span.attr("gen_ai.response.id"), Some(json!("resp-c")));
}

/// The usage chunk that closes a stream carries the same id and changes nothing.
#[tokio::test]
async fn a_closing_usage_chunk_keeps_the_response_id() {
    let usage = Usage { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7, ..Default::default() };
    let provider = scripted(vec![vec![chunk_of("resp-a", "hi", true), Step::Chunk(ChatCompletionChunk::usage_only("resp-a", "mock", usage))]]);
    let (span, _) = chat_span(provider, None).await;
    assert_eq!(span.attr("gen_ai.response.id"), Some(json!("resp-a")));
}

/// A stop that lands as the stream ends (the end is read after the stop was
/// set) is still a stopped call.
#[tokio::test]
async fn a_stop_set_as_the_stream_ends_records_no_response_id() {
    let stop = Event::new();
    let provider = scripted(vec![vec![chunk_of("resp-a", "hi", true), Step::Stop(stop.clone())]]);
    let (span, msg) = chat_span(provider, Some(stop)).await;
    assert_eq!(msg.content.as_deref(), Some("hi"));
    assert!(!span.has_attr("gen_ai.response.id"));
}
