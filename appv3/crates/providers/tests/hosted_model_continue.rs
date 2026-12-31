#![allow(dead_code)] // `common`'s other helpers are unused in this binary.

//! The hosted model sends only what a conversation added, and the endpoint
//! still reads, byte for byte, the body the app would have sent whole. The
//! same through a real session's undo and redo: the agent crate's
//! `tests/hosted_continue.rs`.

use appv3_providers::factory::build_provider;
use appv3_providers::hosted_model::{self, BASE_URL_ENV, FLAG_ENV, PROVIDER_ID};
use appv3_providers::{AssistantMessage, ChatMessage, ContentBlock, Kwargs, ProviderError, ToolSpec};
use futures::StreamExt;
use serde_json::json;
use std::sync::Arc;

mod common;
#[path = "common/gate.rs"]
mod gate;
use gate::{Gate, Tokens};

/// An isolated home on a gate whose model list was read.
async fn gate(offers: bool) -> (tempfile::TempDir, Gate) {
    let root = tempfile::tempdir().unwrap();
    let gate = Gate::start(offers).await;
    common::setup(root.path());
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, &gate.url);
    hosted_model::set_model_tokens(Some(Arc::new(Tokens::default())));
    hosted_model::refresh_models().await.unwrap();
    (root, gate)
}

fn session(id: &str) -> Kwargs {
    // Subagents share their lead's cache key; the session id is their own.
    Kwargs::from_iter([("session_id".to_string(), json!(id)), ("prompt_cache_key".to_string(), json!("root"))])
}

async fn ask_with(messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kw: &Kwargs) -> Result<(), ProviderError> {
    let p = build_provider(Some(&format!("{PROVIDER_ID}:hosted-model")), Kwargs::new()).unwrap();
    let mut s = p.stream(messages, tools, kw).await?;
    while let Some(c) = s.next().await {
        c?;
    }
    Ok(())
}

async fn ask(messages: &[ChatMessage], id: &str) {
    ask_with(messages, None, &session(id)).await.unwrap();
}

fn chat(texts: &[&str]) -> Vec<ChatMessage> {
    let mut m = vec![ChatMessage::system("sys")];
    m.extend(texts.iter().enumerate().map(|(i, t)| if i % 2 == 0 { ChatMessage::user(*t) } else { ChatMessage::assistant(*t) }));
    m
}

/// Every continued call was answered 409 and sent again whole: both bodies
/// are the same bytes. Returns how many there were.
fn compared(gate: &Gate) -> usize {
    let calls = gate.calls();
    let continued: Vec<usize> = (0..calls.len()).filter(|i| calls[*i].base.is_some()).collect();
    for i in &continued {
        assert_eq!((calls[*i].status, calls[i + 1].base.is_none()), (409, true));
        assert!(calls[*i].whole == calls[i + 1].whole, "call {i}: the joined body differs from the whole one");
        assert_eq!(calls[*i].request_id, calls[i + 1].request_id, "one call, one id");
    }
    continued.len()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_growing_chat_sends_only_its_new_part() {
    let (_root, gate) = gate(true).await;
    let texts = ["một – \u{1f600}", "hai \u{2028}", "ba", "bốn", "năm"];
    for n in [1, 3, 5] {
        ask(&chat(&texts[..n]), "a").await;
    }
    let calls = gate.calls();
    assert_eq!(calls.iter().map(|c| (c.base.is_some(), c.status)).collect::<Vec<_>>(), [(false, 200), (true, 200), (true, 200)]);
    for (i, c) in calls.iter().enumerate() {
        let whole = c.whole.clone().unwrap();
        assert_eq!(c.keep, Some(whole.len() - 2), "up to the end of the last message, in bytes");
        assert_eq!(c.json()["messages"].as_array().unwrap().len(), 2 + 2 * i);
    }
    let added = String::from_utf8(calls[2].whole.clone().unwrap()[calls[1].keep.unwrap()..].to_vec()).unwrap();
    assert_eq!(added, r#",{"role":"assistant","content":"bốn"},{"role":"user","content":"năm"}]}"#);
    assert_eq!(calls[2].sent, added.len());
}

/// Whatever became of the history, the endpoint reads the whole body.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_changed_history_is_read_exactly_as_if_sent_whole() {
    let (_root, gate) = gate(true).await;
    gate.state.lock().unwrap().compare = true;
    let first = chat(&["one", "two", "three"]);
    let mut image = first.clone();
    image.push(ChatMessage::User {
        content: None,
        parts: Some(vec![ContentBlock::ImageData { data: "QUJD".repeat(5000).into(), media_type: "image/png".into() }]),
        meta: Default::default(),
    });
    let image_later = [image.clone(), vec![ChatMessage::assistant("seen"), ChatMessage::user("more")]].concat();
    let thought = AssistantMessage { content: Some("two".into()), reasoning_content: Some("hm".into()), ..Default::default() };
    let cases = [
        ("grown", chat(&["one", "two", "three", "four", "five"]), true),
        ("sent again", first.clone(), true),
        ("undone, then a new message", chat(&["one", "two", "other"]), false),
        ("undone to the start", chat(&["other"]), false),
        ("undone, shorter", chat(&["one"]), false),
        ("edited", chat(&["ONE", "two", "three", "four", "five"]), false),
        ("a message removed", chat(&["one", "two"]), false),
        ("compacted", chat(&["a summary of it all, longer than the chat it replaces, which is short", "ok", "go on"]), false),
        ("reasoning added", vec![ChatMessage::system("sys"), ChatMessage::user("one"), ChatMessage::Assistant(thought), ChatMessage::user("three")], false),
        ("an image added", image, true),
    ];
    for (why, history, continues) in cases {
        ask(&first, "a").await;
        let before = compared(&gate);
        ask(&history, "a").await;
        assert_eq!(compared(&gate) - before, usize::from(continues), "{why}");
    }
    let before = compared(&gate);
    ask(&image_later, "a").await;
    assert_eq!(compared(&gate) - before, 1);
    let calls = gate.calls();
    assert!(calls[calls.len() - 2].sent < 200, "the image was sent again");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn changed_tools_or_settings_send_the_whole_body() {
    let (_root, gate) = gate(true).await;
    let tool = |name: &str| vec![json!({"type": "function", "function": {"name": name, "description": "", "parameters": {}}})];
    let level = |l: &str| {
        let mut k = session("a");
        k.insert("thinking_level".into(), json!(l));
        k
    };
    let next = chat(&["one", "two", "three"]);
    ask_with(&chat(&["one"]), Some(&tool("read")), &level("low")).await.unwrap();
    ask_with(&next, Some(&tool("read")), &level("low")).await.unwrap();
    ask_with(&next, Some(&tool("write")), &level("low")).await.unwrap();
    ask_with(&next, Some(&tool("write")), &level("high")).await.unwrap();
    let calls = gate.calls();
    assert_eq!(calls.iter().map(|c| c.base.is_some()).collect::<Vec<_>>(), [false, true, false, false]);
    assert!(calls[1].sent < 100, "the tools were sent again");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn sessions_at_once_never_continue_one_another() {
    let (_root, gate) = gate(true).await;
    let run = |id: &'static str| async move {
        let mut texts = vec![id];
        for _ in 0..6 {
            ask(&chat(&texts), id).await;
            texts.extend(["reply", id]);
        }
    };
    tokio::join!(run("lead"), run("subagent"), run("other"));
    let calls = gate.calls();
    assert_eq!(calls.len(), 18, "no call was sent twice");
    assert_eq!(calls.iter().filter(|c| c.base.is_some()).count(), 15);
    for c in &calls {
        let text = c.text();
        assert_eq!(["lead", "subagent", "other"].iter().filter(|id| text.contains(&format!("\"{id}\""))).count(), 1, "{text}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_forgotten_base_costs_one_whole_send_and_goes_on() {
    let (_root, gate) = gate(true).await;
    ask(&chat(&["one"]), "a").await;
    gate.state.lock().unwrap().kept.clear();
    ask(&chat(&["one", "two", "three"]), "a").await;
    ask(&chat(&["one", "two", "three", "four", "five"]), "a").await;
    let calls = gate.calls();
    assert_eq!(calls.iter().map(|c| (c.base.is_some(), c.status)).collect::<Vec<_>>(), [(false, 200), (true, 409), (false, 200), (true, 200)]);
}

/// An older endpoint reads the short body as bad JSON.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_400_stops_continuing_until_the_models_are_read_again() {
    let (_root, gate) = gate(true).await;
    ask(&chat(&["one"]), "a").await;
    gate.state.lock().unwrap().script.push_back(400);
    ask(&chat(&["one", "two", "three"]), "a").await;
    ask(&chat(&["one", "two", "three", "four", "five"]), "a").await;
    let calls = gate.calls();
    assert_eq!(calls.iter().map(|c| (c.base.is_some(), c.status)).collect::<Vec<_>>(), [(false, 200), (true, 400), (false, 200), (false, 200)]);
    assert!(calls[2..].iter().all(|c| c.keep.is_none()));
    hosted_model::refresh_models().await.unwrap();
    ask(&chat(&["one"]), "a").await;
    ask(&chat(&["one", "two", "three"]), "a").await;
    assert!(gate.last().base.is_some());
}

/// A refusal of the whole body is the user's to see, as before.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_whole_body_is_reported_once() {
    let (_root, gate) = gate(true).await;
    ask(&chat(&["one"]), "a").await;
    gate.state.lock().unwrap().script.extend([400, 400]);
    let e = ask_with(&chat(&["one", "two", "three"]), None, &session("a")).await.unwrap_err();
    assert_eq!((e.status(), gate.calls().len()), (Some(400), 3));
}

/// Nothing is remembered before a 200, and a refusal loses nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refusal_changes_what_is_remembered_in_no_way() {
    let (_root, gate) = gate(true).await;
    gate.state.lock().unwrap().script.push_back(503);
    ask_with(&chat(&["one"]), None, &session("a")).await.unwrap_err();
    ask(&chat(&["one"]), "a").await;
    assert!(gate.last().base.is_none(), "a refused body is not kept");
    let next = chat(&["one", "two", "three"]);
    gate.state.lock().unwrap().script.push_back(503);
    ask_with(&next, None, &session("a")).await.unwrap_err();
    ask(&next, "a").await;
    let calls = gate.calls();
    assert_eq!(calls[2..].iter().map(|c| (c.base.is_some(), c.status)).collect::<Vec<_>>(), [(true, 503), (true, 200)]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_token_continues_and_another_account_starts_over() {
    let (_root, gate) = gate(true).await;
    ask(&chat(&["one"]), "a").await;
    gate.state.lock().unwrap().script.push_back(401);
    ask(&chat(&["one", "two", "three"]), "a").await;
    let calls = gate.calls();
    assert_eq!(calls[1..].iter().map(|c| (c.base.is_some(), c.status)).collect::<Vec<_>>(), [(true, 401), (true, 200)]);
    hosted_model::set_model_tokens(Some(Arc::new(Tokens::default())));
    hosted_model::refresh_models().await.unwrap();
    ask(&chat(&["one", "two", "three", "four", "five"]), "a").await;
    assert!(gate.last().base.is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_the_feature_or_a_session_neither_header_is_sent() {
    let (_root, gate) = gate(false).await;
    for texts in [&["one"][..], &["one", "two", "three"]] {
        ask(&chat(texts), "a").await;
    }
    gate.state.lock().unwrap().offers = true;
    hosted_model::refresh_models().await.unwrap();
    ask_with(&chat(&["one"]), None, &Kwargs::new()).await.unwrap();
    assert!(gate.calls().iter().all(|c| c.base.is_none() && c.keep.is_none() && c.status == 200));
}

/// A summary is not streamed; it goes on from the chat it summarises.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_answer_that_is_not_streamed_is_read() {
    let (_root, gate) = gate(true).await;
    let p = build_provider(Some(&format!("{PROVIDER_ID}:hosted-model")), Kwargs::new()).unwrap();
    for texts in [&["one"][..], &["one", "two", "three"]] {
        let reply = p.chat(&chat(texts), None, &session("a")).await.unwrap();
        assert!(reply.content.unwrap().starts_with("Answer"));
    }
    assert!(gate.last().base.is_some());
}
