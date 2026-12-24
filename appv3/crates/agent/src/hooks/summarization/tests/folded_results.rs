//! Tool results a summary covers but its kept skills hold in place (see
//! [`model_view::for_model`]).

use super::*;
use appv3_providers::ToolCall;

const BIG: &str = "ten thousand lines of a log";

/// One reply that loads a skill and reads a file in the same step.
fn skill_beside_a_read() -> Vec<ChatMessage> {
    let calls = vec![ToolCall::new("s1", "skill", r#"{"skill_name":"deploy"}"#), ToolCall::new("r1", "read", r#"{"path":"big.log"}"#)];
    let mut read = ChatMessage::tool("r1", Some("read".into()), BIG);
    if let ChatMessage::Tool { parts, .. } = &mut read {
        *parts = Some(vec![ContentBlock::text("a picture")]);
    }
    vec![
        ChatMessage::Assistant(appv3_providers::AssistantMessage { tool_calls: Some(calls), ..Default::default() }),
        ChatMessage::tool("s1", Some("skill".into()), "SKILL BODY"),
        read,
    ]
}

fn result_of<'a>(sent: &'a [ChatMessage], id: &str) -> &'a ChatMessage {
    sent.iter().find(|m| matches!(m, ChatMessage::Tool { tool_call_id, .. } if tool_call_id == id)).unwrap_or_else(|| panic!("call {id} lost its result"))
}

/// Production: a reply that loaded a skill and read two files at once kept
/// 100,000 characters of file text through every later summary, so an idle
/// session was summarised again after each turn and never got shorter.
#[tokio::test]
async fn a_summary_keeps_the_skill_but_not_what_was_read_beside_it() {
    let mut history = vec![ChatMessage::user("Ship it.")];
    history.extend(skill_beside_a_read());
    history.push(ChatMessage::assistant("Shipped."));

    let state = compact(0, history).await;

    let sent = state.messages_for_llm();
    assert!(visible(&state, "SKILL BODY"), "the skill stays in context");
    let ChatMessage::Tool { content, parts, .. } = result_of(&sent, "r1") else { unreachable!() };
    assert_eq!((content.as_deref(), parts), (Some(model_view::FOLDED_RESULT), &None), "the read's result is in the summary already");
    assert!(state.messages.iter().any(|m| m.content() == Some(BIG)), "the saved result is not rewritten");
}

/// The next summary's request reads the prompt cache the turn wrote, so it
/// sends the folded result as the turn did.
#[tokio::test]
async fn the_next_summary_request_folds_the_same_results() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary one."), MockProvider::text("Summary two.")]));
    let hook = hook_with(provider.clone(), 0);
    let mut history = vec![ChatMessage::user("Ship it.")];
    history.extend(skill_beside_a_read());
    let mut state = compact_with(&hook, history).await;
    state.messages.push(ChatMessage::user("Again."));
    state.messages.push(ChatMessage::assistant("Done."));
    let main = main_turn_wire(&state, "sys");
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);

    assert_extends_main_turn(&summariser_request(&provider, 1), &main);
}

/// A Chat session keeps its last replies whole: no summary covers them yet,
/// so a skill loaded in one of them must not fold what it read.
#[tokio::test]
async fn a_reply_the_summary_did_not_cover_keeps_its_results() {
    let mut history = vec![ChatMessage::user("Hello."), ChatMessage::assistant("Hi."), ChatMessage::user("Ship it.")];
    history.extend(skill_beside_a_read());
    history.push(ChatMessage::assistant("Shipped."));

    let state = compact(2, history).await;

    assert!(visible(&state, BIG) && visible(&state, "SKILL BODY"));
    let kept = state.messages.iter().position(|m| m.content() == Some(BIG)).unwrap();
    assert!(summary_index(&state) < kept, "the summary goes before the replies it did not cover");
    assert!(!state.messages[kept].meta().pinned, "a kept reply is pinned only once a summary covers it");
}
