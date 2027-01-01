//! A summary replaces the history only when the model finished writing it.

use super::*;
use appv3_providers::mock::MockTurn;
use appv3_providers::ProviderError;

/// A reply of `text` that ended with `reason`.
fn ending(text: &str, reason: &str) -> MockTurn {
    let MockTurn::Chunks(mut chunks) = MockProvider::text(text) else { unreachable!() };
    chunks.last_mut().unwrap().choices[0].finish_reason = Some(reason.into());
    MockTurn::Chunks(chunks)
}

/// A reply that writes `text` and calls a tool.
fn text_and_call(text: &str) -> MockTurn {
    let (MockTurn::Chunks(mut chunks), MockTurn::Chunks(call)) = (MockProvider::text(text), MockProvider::tool_call("c1", "read", "{}")) else { unreachable!() };
    chunks.truncate(1);
    chunks.extend(call);
    MockTurn::Chunks(chunks)
}

fn refused_call() -> MockTurn {
    MockTurn::Error(ProviderError::http(401, "https://provider.test/v1", "no".into(), vec![]))
}

fn started() -> AgentState {
    let mut state = AgentState::new(vec![ChatMessage::user("Fix it."), ChatMessage::assistant("Fixed.")], String::new());
    state.tool_defs = vec![json!({"type": "function", "function": {"name": "read", "parameters": {"type": "object"}}})];
    state
}

/// Whether `turns` produced a summary, the state after it, and the provider.
async fn summarise(turns: Vec<MockTurn>) -> (bool, AgentState, Arc<MockProvider>) {
    let provider = Arc::new(MockProvider::new(turns));
    let mut state = started();
    let done = hook_with(provider.clone()).summarise(&ctx(), &mut state, "sys").await;
    (done, state, provider)
}

/// Builds one reply, as often as a test needs it.
type Turn = fn() -> MockTurn;

/// Every way a summary can end unfinished.
fn unfinished() -> Vec<(&'static str, Turn)> {
    vec![
        ("cut off", || ending("Half a", "length")),
        ("cut off, Anthropic", || ending("Half a", "max_tokens")),
        ("refused", || ending("I can", "refusal")),
        ("filtered", || ending("I can", "content_filter")),
        ("blank", || MockProvider::text(" \n ")),
        ("text and a tool call", || text_and_call("Let me look.")),
    ]
}

#[tokio::test]
async fn an_unfinished_summary_is_not_installed() {
    for (case, turn) in unfinished() {
        let (done, state, provider) = summarise(vec![turn(), MockProvider::text("Summary.")]).await;
        assert!(done, "{case}: the second try was whole");
        assert_eq!(state.messages[summary_index(&state)].content(), Some("Summary."), "{case}");
        assert_eq!(provider.calls.lock().unwrap().len(), 2, "{case}");

        for second in [turn(), refused_call()] {
            let (done, state, provider) = summarise(vec![turn(), second, MockProvider::text("Too late.")]).await;
            assert!(!done, "{case}: installed");
            assert_eq!(provider.calls.lock().unwrap().len(), 2, "{case}: one more try at most");
            assert!(state.messages.len() == 2 && visible(&state, "Fix it.") && visible(&state, "Fixed."), "{case}: the history changed");
        }
    }
}

/// The second try at a summary that ran out of room asks for a shorter one.
#[tokio::test]
async fn a_cut_off_summary_is_asked_for_again_shorter() {
    let (_, _, provider) = summarise(vec![ending("Half a", "length"), MockProvider::text("Summary.")]).await;
    let (first, second) = (summary_instruction(&provider, 0), summary_instruction(&provider, 1));
    let added = second.strip_prefix(first.as_str()).expect("the request is the same up to its end, so it stays cached");
    assert!(added.contains("cut off") && added.contains("words"), "{added}");
    assert!(provider.calls.lock().unwrap()[1].1.is_some(), "the tools stay, for the cache");
}
