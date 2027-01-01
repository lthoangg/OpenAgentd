//! One step can add more than the room left above the trigger: the next call
//! does not fit the model, and neither does a request to summarise it whole.

use super::*;
use crate::hooks::Hook;
use appv3_providers::mock::MockTurn;

const WINDOW: i64 = 100_000;

/// A reply whose call sent `prompt_tokens` and read a file of `chars`.
fn read_step(prompt_tokens: i64, chars: usize) -> [ChatMessage; 2] {
    let [mut call, result] = tool_turn("r1", "read", json!({"path": "big.log"}), &"x".repeat(chars));
    call.meta_mut().extra = reply_with_usage("", prompt_tokens).meta().extra.clone();
    [call, result]
}

fn history(prompt_tokens: i64, chars: usize) -> Vec<ChatMessage> {
    let mut h = vec![ChatMessage::user("Find the crash.")];
    h.extend(tool_turn("r0", "read", json!({"path": "old.log"}), &"o".repeat(30_000)));
    h.extend(read_step(prompt_tokens, chars));
    h
}

fn result_len(request: &[ChatMessage], id: &str) -> usize {
    request.iter().find_map(|m| matches!(m, ChatMessage::Tool { tool_call_id, .. } if tool_call_id == id).then(|| m.content().unwrap().len())).expect("the call keeps a result")
}

/// 70,000 tokens were sent, then one step read 200,000 characters: whole,
/// the summary request would not fit the 100,000-token window. The newest
/// results are cut, and what the last call sent stays the same (it is cached).
#[tokio::test]
async fn a_summary_request_that_would_not_fit_cuts_the_newest_results() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let mut hook = hook_with(provider.clone());
    hook.summariser.max_token_length = DEFAULT_MAX_TOKEN_LENGTH;
    hook.summariser.context_window = Some(WINDOW);

    compact_with(&hook, history(70_000, 200_000)).await;

    let request = summariser_request(&provider, 0);
    assert!(result_len(&request, "r1") < 10_000, "the newest result was sent whole");
    assert_eq!(result_len(&request, "r0"), 30_000, "an earlier result was rewritten");
    assert_eq!(sent_max_tokens(&provider, 0), Some(DEFAULT_MAX_TOKEN_LENGTH), "the room the cut made goes to the summary");
}

/// A session reopened on a smaller model: the newest results are not enough,
/// so older ones are cut too.
#[tokio::test]
async fn a_summary_request_still_too_long_cuts_older_results() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let mut hook = hook_with(provider.clone());
    hook.summariser.context_window = Some(70_000);

    compact_with(&hook, history(70_000, 200_000)).await;

    let request = summariser_request(&provider, 0);
    assert!(result_len(&request, "r1") < 10_000 && result_len(&request, "r0") < 10_000);
}

/// Some models take less than their whole window as a prompt.
#[tokio::test]
async fn a_summary_request_over_the_prompt_limit_is_cut_too() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let mut hook = hook_with(provider.clone());
    hook.summariser.context_window = Some(4 * WINDOW);
    hook.summariser.longest_prompt = Some(WINDOW);

    compact_with(&hook, history(70_000, 200_000)).await;

    assert!(result_len(&summariser_request(&provider, 0), "r1") < 10_000);
}

/// A model the registry does not know has no window to check against, so the
/// provider's refusal says it.
#[tokio::test]
async fn a_refused_summary_is_asked_again_with_the_newest_results_cut() {
    let refused = MockTurn::Error(appv3_providers::ProviderError::http(400, "https://provider.test/v1", "prompt is too long".into(), vec![]));
    let provider = Arc::new(MockProvider::new(vec![refused, MockProvider::text("Summary.")]));

    compact_with(&hook_with(provider.clone()), history(70_000, 200_000)).await;

    assert_eq!(result_len(&summariser_request(&provider, 0), "r1"), 200_000);
    let retry = summariser_request(&provider, 1);
    assert!(result_len(&retry, "r1") < 10_000);
    assert_eq!(result_len(&retry, "r0"), 30_000);
}

async fn summarises_before_the_next_call(prompt_tokens: i64, chars: usize) -> bool {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let mut hook = hook_with(provider);
    hook.custom_threshold = Arc::new(|| Some(80_000));
    hook.summariser.longest_prompt = Some(WINDOW);
    let mut state = AgentState::new(history(prompt_tokens, chars), String::new());
    state.last_prompt_tokens = prompt_tokens;
    let req = ModelRequest { messages: state.messages_for_llm(), system_prompt: "sys".into() };
    hook.before_model(&ctx(), &mut state, &req).await;
    hook.before_model_call(&ctx(), &mut state, "sys").await
}

/// The last call was under the trigger, so the size it reported does not
/// start a summary: the provider refused the next call, and every one after.
#[tokio::test]
async fn a_call_that_would_not_fit_the_window_is_summarised_first() {
    assert!(summarises_before_the_next_call(70_000, 200_000).await, "the next call would be refused");
    assert!(!summarises_before_the_next_call(70_000, 20_000).await, "it still fits, and is under the trigger");
}

/// A nearly full context leaves the summary little room. When that was not
/// enough, the second try cuts the newest results to give it more.
#[tokio::test]
async fn a_summary_cut_off_for_lack_of_room_gets_more_on_the_second_try() {
    let MockTurn::Chunks(mut half) = MockProvider::text("Half a") else { unreachable!() };
    half.last_mut().unwrap().choices[0].finish_reason = Some("length".into());
    let provider = Arc::new(MockProvider::new(vec![MockTurn::Chunks(half), MockProvider::text("Summary.")]));
    let mut hook = hook_with(provider.clone());
    hook.summariser.max_token_length = DEFAULT_MAX_TOKEN_LENGTH;
    hook.summariser.context_window = Some(WINDOW);

    compact_with(&hook, history(70_000, 80_000)).await;

    let (first, second) = (sent_max_tokens(&provider, 0).unwrap(), sent_max_tokens(&provider, 1).unwrap());
    assert!(first < 3_000 && second > 10_000, "asked for {first}, then {second}");
    assert_eq!(result_len(&summariser_request(&provider, 0), "r1"), 80_000);
    assert!(result_len(&summariser_request(&provider, 1), "r1") < 10_000);
}
