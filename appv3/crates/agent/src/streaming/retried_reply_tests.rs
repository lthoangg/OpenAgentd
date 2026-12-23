//! A reply cut midway and asked for again: the live feed says what to take
//! back, and an attach after the retry replays the new attempt only.

use super::*;
use crate::events;
use crate::hooks::publisher::StreamPublisherHook;
use crate::stream_store::store;
use appv3_providers::{ChatCompletionDelta, ChunkStream, FunctionCallDelta, ToolCallDelta};
use async_trait::async_trait;
use std::sync::Mutex;

/// One request's stream: chunks, then the error that cut it, if any.
type Attempt = (Vec<ChatCompletionDelta>, Option<ProviderError>);

struct Attempts {
    left: Mutex<Vec<Attempt>>,
    kw: Kwargs,
}

#[async_trait]
impl LlmProvider for Attempts {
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
        let (deltas, end) = self.left.lock().unwrap().remove(0);
        let chunks = deltas.into_iter().map(|d| Ok(ChatCompletionChunk::delta("mock", "mock", d, None, None)));
        Ok(Box::pin(futures::stream::iter(chunks.chain(end.map(Err)).collect::<Vec<_>>())))
    }
}

fn text(s: &str) -> ChatCompletionDelta {
    ChatCompletionDelta { content: Some(s.into()), ..Default::default() }
}

fn thinking(s: &str) -> ChatCompletionDelta {
    ChatCompletionDelta { reasoning_content: Some(s.into()), ..Default::default() }
}

fn call(id: Option<&str>, name: &str) -> ChatCompletionDelta {
    let function = FunctionCallDelta { name: Some(name.into()), arguments: Some("{}".into()), ..Default::default() };
    ChatCompletionDelta { tool_calls: Some(vec![ToolCallDelta { index: Some(0), id: id.map(String::from), function: Some(function) }]), ..Default::default() }
}

fn cut() -> Option<ProviderError> {
    Some(ProviderError::StreamCut("the stream ended before message_stop".into()))
}

/// Runs one model call of `attempts` in the live turn `sid`.
async fn run_call(sid: &str, hook: Arc<StreamPublisherHook>, attempts: Vec<Attempt>) -> AssistantMessage {
    let ctx = RunContext { session_id: Some(sid.into()), run_id: "run".into(), agent_name: "lead".into(), workspace: None };
    let state = AgentState::new(vec![], String::new());
    let hooks: Vec<HookRef> = vec![hook];
    let args = StreamArgs {
        ctx: &ctx,
        state: &state,
        hooks: &hooks,
        interrupt: None,
        hard_cancel: None,
        system_prompt: "",
        messages: vec![ChatMessage::user("hi")],
        tool_defs: &[],
        provider: Arc::new(Attempts { left: Mutex::new(attempts), kw: Kwargs::new() }),
        label: "mock:mock",
        agent_name: "lead",
        agent_id: "lead-id",
    };
    stream_and_assemble(args).await.unwrap().0
}

fn publisher(sid: &str) -> Arc<StreamPublisherHook> {
    store().init_turn(sid, false);
    Arc::new(StreamPublisherHook::new(sid, "lead", true))
}

/// The frames `sub` has received by the end of the turn: name and payload.
async fn frames(sid: &str, mut sub: crate::stream_store::Subscription) -> Vec<(String, Value)> {
    store().mark_done(sid);
    let mut out = vec![];
    while let Some(e) = sub.next().await {
        out.push((e.event.clone(), serde_json::from_str(&e.data).unwrap()));
    }
    out
}

/// The client is told how much of the cut attempt to take back, after the
/// "retrying" notice and before the first word of the next attempt. Text is
/// counted as the web client counts it (UTF-16 units).
#[tokio::test(start_paused = true)]
async fn a_retry_tells_the_live_client_what_the_cut_attempt_had_sent() {
    let sid = "retried-reply-live";
    let hook = publisher(sid);
    let sub = store().attach(sid).unwrap();
    let first = (vec![thinking("hm"), text("par🙂"), text("tial"), call(Some("t1"), "read")], cut());
    let msg = run_call(sid, hook, vec![first, (vec![text("whole")], None)]).await;
    assert_eq!(msg.content.as_deref(), Some("whole"));

    let got = frames(sid, sub).await;
    let names: Vec<&str> = got.iter().map(|(n, _)| n.as_str()).filter(|n| *n != "thinking" && *n != "tool_call").collect();
    let reset = names.iter().position(|n| *n == "reply_reset").unwrap_or_else(|| panic!("no reset in {names:?}"));
    assert_eq!(&names[reset - 1..], ["provider_status", "reply_reset", "message"], "{names:?}");
    let (_, reset) = got.iter().find(|(n, _)| n == "reply_reset").unwrap();
    assert_eq!(reset["agent"], "lead");
    assert_eq!(reset["text_chars"], 9);
    assert_eq!(reset["thinking_chars"], 2);
    assert_eq!(reset["tool_call_ids"], json!(["t1"]));
}

/// A client that opens the chat after the retry gets the new attempt only.
/// Text an earlier reply of the turn streamed is not the cut attempt's.
#[tokio::test(start_paused = true)]
async fn an_attach_after_a_retry_replays_only_what_still_counts() {
    let sid = "retried-reply-attach";
    let hook = publisher(sid);
    store().push_event(sid, &events::message("lead", "Earlier. ", None), false);
    let first = (vec![thinking("hm"), text("par🙂tial"), call(Some("t1"), "read")], cut());
    run_call(sid, hook, vec![first, (vec![text("whole")], None)]).await;

    let sub = store().attach(sid).unwrap();
    let got = frames(sid, sub).await;
    let seen: Vec<(&str, &str)> = got.iter().map(|(n, d)| (n.as_str(), d["text"].as_str().unwrap_or(""))).collect();
    assert_eq!(seen, [("message", "Earlier. whole")]);
}

/// Each cut takes back its own attempt, and a retry that repeats a call the
/// provider gave no id announces it again.
#[tokio::test(start_paused = true)]
async fn every_cut_takes_back_its_own_attempt() {
    let sid = "retried-reply-twice";
    let hook = publisher(sid);
    let sub = store().attach(sid).unwrap();
    let attempts = vec![(vec![text("one"), call(None, "read")], cut()), (vec![text("three")], cut()), (vec![text("whole"), call(None, "read")], None)];
    run_call(sid, hook, attempts).await;

    assert_eq!(store().debug_state(sid).unwrap()["content"]["lead"], "whole");
    let got = frames(sid, sub).await;
    let resets: Vec<&Value> = got.iter().filter(|(n, _)| n == "reply_reset").map(|(_, d)| &d["text_chars"]).collect();
    assert_eq!(resets, [3, 5]);
    assert_eq!(got.iter().filter(|(n, _)| n == "tool_call").count(), 2);
}

/// Nothing had streamed, so there is nothing to take back.
#[tokio::test(start_paused = true)]
async fn a_retry_before_any_output_sends_no_reset() {
    let sid = "retried-reply-early";
    let hook = publisher(sid);
    let sub = store().attach(sid).unwrap();
    run_call(sid, hook, vec![(vec![], cut()), (vec![text("whole")], None)]).await;
    assert!(frames(sid, sub).await.iter().all(|(n, _)| n != "reply_reset"));
}
