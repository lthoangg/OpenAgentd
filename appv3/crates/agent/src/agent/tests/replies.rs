//! How the loop answers a reply with no answer in it: thinking alone, an
//! empty reply, a cut-off one or a dropped tool call.

use super::*;

/// Reasoning is not an answer. A model that stops after only thinking, after
/// a tool result, used to end the turn with nothing visible to the user.
#[tokio::test(start_paused = true)]
async fn reasoning_only_answer_after_a_tool_retries_instead_of_ending() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_call("c1", "missing_tool", "{}"), reasoning_only_stop(), MockProvider::text("Recovered.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let out = agent.run(vec![ChatMessage::user("check CI")], run_opts(root.path(), None)).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 3, "the reasoning-only answer is retried");
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("Recovered.")), "{:?}", out.messages.last());
}

/// A thinking model that spends its whole output limit on reasoning, right
/// after a tool result, was resent the same request with no note.
#[tokio::test(start_paused = true)]
async fn reasoning_cut_off_at_the_output_limit_continues_with_a_note() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_call("c1", "missing_tool", "{}"), reasoning_only("length"), MockProvider::text("Continued.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let out = agent.run(vec![ChatMessage::user("check CI")], run_opts(root.path(), None)).await.unwrap();

    let calls = provider.calls.lock().unwrap();
    assert_eq!(calls.len(), 3);
    let sent = &calls[2].0;
    assert!(matches!(sent.last(), Some(ChatMessage::User { content: Some(c), .. }) if c == TRUNCATED_REPLY_NOTICE), "{:?}", sent.last());
    let kept = out.messages.iter().any(|m| matches!(m, ChatMessage::Assistant(a) if a.reasoning_content.as_deref() == Some("Thinking it through, but not answering.")));
    assert!(kept, "the cut-off reasoning stays in the transcript: {:?}", out.messages);
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("Continued.")), "{:?}", out.messages.last());
}

/// A model that always hits the output limit ends with an error instead of
/// looping until the iteration limit.
#[tokio::test(start_paused = true)]
async fn replies_cut_off_four_times_in_a_row_end_the_turn_with_an_error() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new((0..4).map(|_| reasoning_only("length")).collect()));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![ChatMessage::user("prove it")], run_opts(root.path(), None)).await.unwrap_err();

    assert_eq!(provider.calls.lock().unwrap().len(), 4);
    assert!(err.to_string().contains("output token limit 4 times in a row"), "{err}");
}

/// After one of the loop's own notes, a reply that is only thinking used to
/// end the turn: the retry only followed tool results.
#[tokio::test(start_paused = true)]
async fn reasoning_only_answer_after_a_hidden_note_retries_instead_of_ending() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![reasoning_only("length"), reasoning_only_stop(), MockProvider::text("Done.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let out = agent.run(vec![ChatMessage::user("prove it")], run_opts(root.path(), None)).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 3, "the thinking-only reply after the note is retried");
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("Done.")), "{:?}", out.messages.last());
}

/// Bad JSON arguments are dropped while streaming, which used to leave the
/// turn with no tool to run and no message: it ended on `done`.
#[tokio::test(start_paused = true)]
async fn a_dropped_bad_json_tool_call_gets_a_hidden_notice_and_continues() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![bad_json_tool_call(), MockProvider::text("Retried with valid JSON.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let out = agent.run(vec![ChatMessage::user("edit a file")], run_opts(root.path(), None)).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 2, "the dropped call is followed by another model call");
    let notices: Vec<&str> = out
        .messages
        .iter()
        .filter_map(|m| match m {
            ChatMessage::User { content: Some(content), meta, .. } if meta.extra.as_ref().and_then(|e| e.get("hidden_from_user")).and_then(Value::as_bool) == Some(true) => {
                Some(content.as_str())
            }
            _ => None,
        })
        .collect();
    assert_eq!(notices.len(), 1, "{:?}", out.messages);
    assert!(notices[0].contains("valid JSON"), "{}", notices[0]);
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("Retried with valid JSON.")), "{:?}", out.messages.last());
}

/// The note names the call and where its JSON broke, so the model can fix
/// it instead of sending the same call again, and never repeats the arguments.
#[tokio::test(start_paused = true)]
async fn the_dropped_call_notice_carries_the_parse_error() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![bad_json_tool_call(), MockProvider::text("Retried.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    agent.run(vec![ChatMessage::user("edit a file")], run_opts(root.path(), None)).await.unwrap();

    let calls = provider.calls.lock().unwrap();
    let Some(ChatMessage::User { content: Some(note), .. }) = calls[1].0.last() else { panic!("{:?}", calls[1].0.last()) };
    assert!(note.contains("`patch`"), "{note}");
    assert!(note.contains("EOF while parsing a string at line 1 column"), "{note}");
    assert!(note.contains("smaller"), "{note}");
    assert!(!note.contains("Begin Patch"), "the arguments are not repeated: {note}");
}

/// A model that keeps sending broken calls stops after 3 notices instead of
/// looping until the iteration limit.
#[tokio::test(start_paused = true)]
async fn dropped_tool_calls_stop_after_three_retries() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new((0..4).map(|_| bad_json_tool_call()).collect()));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![ChatMessage::user("edit a file")], run_opts(root.path(), None)).await.unwrap_err();

    assert_eq!(provider.calls.lock().unwrap().len(), 4);
    assert!(err.to_string().contains("incomplete tool call 4 times in a row"), "{err}");
}

/// After a tool result the model kept answering empty; the turn used to
/// end with nothing shown and no error.
#[tokio::test(start_paused = true)]
async fn empty_answers_after_a_tool_end_the_turn_with_an_error() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_call("c1", "missing_tool", "{}"), empty_stop(), empty_stop(), empty_stop(), empty_stop()]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![ChatMessage::user("check CI")], run_opts(root.path(), None)).await.unwrap_err();

    assert!(err.to_string().contains("empty response 4 times"), "{err}");
    assert_eq!(provider.calls.lock().unwrap().len(), 5);
}

#[tokio::test(start_paused = true)]
async fn empty_answer_retries_back_off() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_call("c1", "missing_tool", "{}"), empty_stop(), empty_stop(), MockProvider::text("CI is green.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();
    let start = tokio::time::Instant::now();

    agent.run(vec![ChatMessage::user("check CI")], run_opts(root.path(), None)).await.unwrap();

    // Two retries: 0.5 s, then 1 s.
    assert!(start.elapsed() >= Duration::from_millis(1500), "{:?}", start.elapsed());
    assert_eq!(provider.calls.lock().unwrap().len(), 4);
}

/// The first reply of a turn that is only thinking used to end the turn on
/// `done` with nothing for the user: the retry only followed a tool result
/// or one of the loop's own notes.
#[tokio::test(start_paused = true)]
async fn reasoning_only_first_reply_retries_instead_of_ending() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![reasoning_only_stop(), MockProvider::text("Here is the answer.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let out = agent.run(vec![ChatMessage::user("what is 2+2")], run_opts(root.path(), None)).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 2, "the thinking-only first reply is retried");
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("Here is the answer.")), "{:?}", out.messages.last());
}

/// A model that answers the user's message empty every time ends with an
/// error instead of a silent `done`.
#[tokio::test(start_paused = true)]
async fn empty_answers_to_the_users_message_end_the_turn_with_an_error() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new((0..4).map(|_| empty_stop()).collect()));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![ChatMessage::user("what is 2+2")], run_opts(root.path(), None)).await.unwrap_err();

    assert!(err.to_string().contains("empty response 4 times in a row, after the human's message"), "{err}");
    assert_eq!(provider.calls.lock().unwrap().len(), 4);
}

/// How many times request `call` carries the thinking-only note.
fn thinking_notes_sent(provider: &appv3_providers::mock::MockProvider, call: usize) -> usize {
    let calls = provider.calls.lock().unwrap();
    calls[call].0.iter().map(|m| if let ChatMessage::User { content: Some(c), .. } = m { c.matches(notes::THINKING_ONLY_NOTICE).count() } else { 0 }).sum()
}

/// A reply that ends inside its thinking, twice, is not resent as it was:
/// each retry carries a hidden note, the thinking stays out of the history,
/// and the run goes on to the tool call.
#[tokio::test(start_paused = true)]
async fn a_thinking_only_reply_is_retried_with_a_note() {
    use appv3_providers::mock::MockProvider;
    let provider =
        Arc::new(MockProvider::new(vec![reasoning_only_stop(), reasoning_only_stop(), MockProvider::tool_call("c1", "missing_tool", "{}"), MockProvider::text("Done.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();
    let opts = lead_opts(root.path(), Some(1200), false);
    let limits = opts.one_shot.clone().unwrap();

    let out = agent.run(vec![ChatMessage::user("what is 2+2")], opts).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 4);
    // The request merges a note into the user message before it.
    assert_eq!(thinking_notes_sent(&provider, 0), 0);
    assert_eq!(thinking_notes_sent(&provider, 1), 1);
    assert_eq!(thinking_notes_sent(&provider, 2), 2, "one note per retry");
    let kept = out.messages.iter().any(|m| matches!(m, ChatMessage::Assistant(a) if a.reasoning_content.is_some()));
    assert!(!kept, "the thinking-only replies stay out of the history: {:?}", out.messages);
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("Done.")), "{:?}", out.messages.last());
    let kinds: Vec<_> = limits.take_notes().iter().map(|n| n.kind).collect();
    assert_eq!(kinds, ["thinking_only", "thinking_only"]);
}

/// Two thinking-only replies, a tool call, then an answer; the run's output.
async fn run_two_thinking_only_replies(root: &Path) -> (Arc<appv3_providers::mock::MockProvider>, Agent, RunOutcome) {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![
        reasoning_only_stop(),
        reasoning_only_stop(),
        MockProvider::tool_call("c1", "missing_tool", "{}"),
        MockProvider::text("Done."),
        MockProvider::text("Six."),
    ]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let out = agent.run(vec![ChatMessage::user("what is 2+2")], run_opts(root, None)).await.unwrap();
    (provider, agent, out)
}

/// Each retry's note is added to the history for good: the run's messages
/// hold both, hidden from the user, before the tool call, and the call after
/// the tool result resends them with everything earlier unchanged.
#[tokio::test(start_paused = true)]
async fn thinking_only_notes_are_appended_and_kept_for_the_rest_of_the_turn() {
    let root = tempfile::tempdir().unwrap();
    let (provider, _agent, out) = run_two_thinking_only_replies(root.path()).await;

    let roles: Vec<_> = out.messages.iter().map(ChatMessage::role).collect();
    assert_eq!(roles, ["user", "user", "user", "assistant", "tool", "assistant"], "{:?}", out.messages);
    for note in &out.messages[1..3] {
        assert_eq!(note.content(), Some(notes::THINKING_ONLY_NOTICE));
        assert_eq!(note.meta().extra.as_ref().and_then(|e| e.get("hidden_from_user")), Some(&json!(true)), "{note:?}");
    }
    assert_eq!(out.messages[0].content(), Some("what is 2+2"));

    assert_eq!(provider.calls.lock().unwrap().len(), 4);
    assert_eq!(thinking_notes_sent(&provider, 2), 2);
    assert_eq!(thinking_notes_sent(&provider, 3), 2, "the call after the tool result still carries both notes");
    let calls = provider.calls.lock().unwrap();
    assert_eq!(calls[3].0[..calls[2].0.len()], calls[2].0[..], "the earlier request is an exact prefix of the later one");
}

/// The next turn is built from the earlier messages, notes included.
#[tokio::test(start_paused = true)]
async fn thinking_only_notes_are_still_sent_on_the_next_turn() {
    let root = tempfile::tempdir().unwrap();
    let (provider, agent, out) = run_two_thinking_only_replies(root.path()).await;

    let mut history = out.messages;
    history.push(ChatMessage::user("and 3+3"));
    agent.run(history, run_opts(root.path(), None)).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 5);
    assert_eq!(thinking_notes_sent(&provider, 4), 2, "the next turn's first request carries both notes");
}

/// A model that only ever thinks gets [`RetryBudget::CAP`] retries with a
/// note, then the turn ends with the empty-response error.
#[tokio::test(start_paused = true)]
async fn thinking_only_replies_end_the_turn_after_the_retry_budget() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new((0..5).map(|_| reasoning_only_stop()).collect()));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![ChatMessage::user("what is 2+2")], run_opts(root.path(), None)).await.unwrap_err();

    assert_eq!(provider.calls.lock().unwrap().len(), 4, "the first call and three retries");
    assert_eq!(thinking_notes_sent(&provider, 3), 3);
    assert!(err.to_string().contains("empty response 4 times in a row, after the human's message"), "{err}");
}

/// The give-up error still says what the model was answering.
#[tokio::test(start_paused = true)]
async fn thinking_only_replies_after_a_tool_result_end_the_turn_after_a_tool_result() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(std::iter::once(MockProvider::tool_call("c1", "missing_tool", "{}")).chain((0..5).map(|_| reasoning_only_stop())).collect()));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![ChatMessage::user("check CI")], run_opts(root.path(), None)).await.unwrap_err();

    assert_eq!(provider.calls.lock().unwrap().len(), 5);
    assert!(err.to_string().contains("empty response 4 times in a row, after a tool result"), "{err}");
}

/// An empty reply with no thinking is resent as it was, with no note.
#[tokio::test(start_paused = true)]
async fn an_empty_reply_with_no_thinking_is_resent_without_a_note() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![empty_stop(), empty_stop(), MockProvider::text("Four.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    agent.run(vec![ChatMessage::user("what is 2+2")], run_opts(root.path(), None)).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 3);
    assert!(hidden_notes_sent(&provider, 2).is_empty());
}

/// A user-role message with these extra keys, as the runtime queues them.
fn queued_user(text: &str, extra: Value) -> ChatMessage {
    ChatMessage::User { content: Some(text.into()), parts: None, meta: MessageMeta { extra: extra.as_object().cloned(), ..MessageMeta::default() } }
}

/// A goal's next step and a restart note are the runtime's, not a request: an
/// empty reply to one ends the turn without an error, like a command report.
#[tokio::test(start_paused = true)]
async fn an_empty_reply_to_a_goal_step_or_a_restart_note_ends_quietly() {
    use appv3_providers::mock::MockProvider;
    for extra in [json!({"goal_turn": {"id": "g", "turn": 2}}), json!({"restart_resume": {"continued": true}})] {
        let provider = Arc::new(MockProvider::new(vec![empty_stop(), MockProvider::text("never asked")]));
        let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
        let root = tempfile::tempdir().unwrap();

        agent.run(vec![queued_user("Continue.", extra.clone())], run_opts(root.path(), None)).await.unwrap();

        assert_eq!(provider.calls.lock().unwrap().len(), 1, "{extra}");
    }
}

/// A task a lead sent to a delegate is a request: an empty reply to it is retried.
#[tokio::test(start_paused = true)]
async fn an_empty_reply_to_a_delegated_task_is_retried() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![empty_stop(), MockProvider::text("Done.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let out = agent.run(vec![queued_user("Check the logs.", json!({"from_agent": "lead"}))], run_opts(root.path(), None)).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 2);
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("Done.")));
}

/// A stream that dies after thinking, with no end-of-turn signal, says
/// nothing about the model: it keeps the whole retry budget.
#[tokio::test(start_paused = true)]
async fn thinking_cut_off_by_a_disconnect_keeps_the_full_retry_budget() {
    use appv3_providers::mock::MockProvider;
    use appv3_providers::{ChatCompletionChunk, ChatCompletionDelta};
    let disconnected = || {
        appv3_providers::mock::MockTurn::Chunks(vec![ChatCompletionChunk::delta(
            "mock",
            "mock",
            ChatCompletionDelta { reasoning_content: Some("Thinking, then the line drops.".into()), ..Default::default() },
            None,
            None,
        )])
    };
    let provider = Arc::new(MockProvider::new((0..5).map(|_| disconnected()).collect()));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![ChatMessage::user("what is 2+2")], run_opts(root.path(), None)).await.unwrap_err();

    assert_eq!(provider.calls.lock().unwrap().len(), 4, "the first call and three retries");
    assert!(err.to_string().contains("empty response 4 times in a row, each time disconnecting"), "{err}");
}

#[tokio::test(start_paused = true)]
async fn stop_during_an_empty_answer_backoff_ends_the_turn() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_call("c1", "missing_tool", "{}"), empty_stop(), MockProvider::text("late")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();
    let stop = Event::new();
    let s = stop.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        s.set();
    });

    agent.run(vec![ChatMessage::user("check CI")], run_opts(root.path(), Some(stop))).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 2);
}
