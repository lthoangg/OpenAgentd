use super::*;
use appv3_providers::{ChunkStream, Kwargs, ProviderResult, ToolSpec};
use std::path::Path;
use std::sync::Mutex;

#[test]
fn merged_question_calls_keep_non_ascii_text_verbatim() {
    let mut primary = ToolCall::new("a", "ask_human", r#"{"questions":[{"question":"Chọn màu?"}]}"#);
    let dup = ToolCall::new("b", "ask_human", r#"{"questions": [{"question": "Größe?"}]}"#);
    merge_question_calls(&mut primary, &[dup]);
    assert_eq!(primary.function.arguments, r#"{"questions":[{"question":"Chọn màu?"},{"question":"Größe?"}]}"#);
}

/// The run metadata keeps its wire shape: `unattended: true`, and a reason
/// for every kind but a scheduled task's.
#[test]
fn unattended_reads_back_what_it_wrote() {
    for (kind, reason) in [(Unattended::Scheduled, None), (Unattended::Run, Some("run")), (Unattended::Goal, Some("goal")), (Unattended::Delegate, Some("delegate"))] {
        let mut meta = Map::new();
        kind.insert_into(&mut meta);
        assert_eq!(meta.get("unattended"), Some(&Value::Bool(true)));
        assert_eq!(meta.get("unattended_reason").and_then(Value::as_str), reason);
        assert_eq!(Unattended::of(&meta), Some(kind));
    }
    assert_eq!(Unattended::of(&Map::new()), None);
    let reason_alone = serde_json::json!({"unattended_reason": "goal"});
    assert_eq!(Unattended::of(reason_alone.as_object().unwrap()), None, "a reason without the flag is attended");
}

/// The user presses Stop while the model call is still waiting.
struct StoppedMidCall {
    stop: Event,
    calls: Mutex<usize>,
    kw: Kwargs,
    /// Thinking streamed before Stop, if any.
    reasoning: Option<&'static str>,
}

#[async_trait::async_trait]
impl LlmProvider for StoppedMidCall {
    fn model(&self) -> &str {
        "mock"
    }
    fn provider_name(&self) -> Option<&str> {
        Some("mock")
    }
    fn base_kwargs(&self) -> &Kwargs {
        &self.kw
    }
    async fn chat(&self, _: &[ChatMessage], _: Option<&[ToolSpec]>, _: &Kwargs) -> ProviderResult<AssistantMessage> {
        unreachable!("the loop streams")
    }
    async fn stream(&self, _: &[ChatMessage], _: Option<&[ToolSpec]>, _: &Kwargs) -> ProviderResult<ChunkStream> {
        *self.calls.lock().unwrap() += 1;
        use appv3_providers::{ChatCompletionChunk, ChatCompletionDelta};
        use futures::StreamExt;
        let chunks: Vec<ProviderResult<ChatCompletionChunk>> = self
            .reasoning
            .map(|r| Ok(ChatCompletionChunk::delta("mock", "mock", ChatCompletionDelta { reasoning_content: Some(r.into()), ..Default::default() }, None, None)))
            .into_iter()
            .collect();
        let stop = self.stop.clone();
        let after = futures::stream::once(async move {
            stop.set();
            futures::future::pending::<ProviderResult<ChatCompletionChunk>>().await
        });
        Ok(Box::pin(futures::stream::iter(chunks).chain(after)))
    }
}

#[derive(Clone, Default)]
struct Captured(Arc<Mutex<Vec<u8>>>);

impl std::io::Write for Captured {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// A call cut short by Stop returns nothing, which once read as the
/// model answering empty: every Stop logged `agent_empty_response_retry`.
#[tokio::test]
async fn stop_during_a_model_call_is_not_an_empty_response() {
    let logs = Captured::default();
    let sink = logs.clone();
    let subscriber = tracing_subscriber::fmt().with_writer(move || sink.clone()).with_ansi(false).finish();
    let _guard = tracing::subscriber::set_default(subscriber);
    let stop = Event::new();
    let provider = Arc::new(StoppedMidCall { stop: stop.clone(), calls: Mutex::new(0), kw: Kwargs::new(), reasoning: None });
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();
    let opts = RunOptions {
        session_id: None,
        run_id: None,
        mode: Default::default(),
        metadata: Map::new(),
        hooks: vec![],
        injected_tools: vec![],
        interrupt: Some(stop),
        hard_cancel: None,
        checkpointer: None,
        provider: None,
        model_id: None,
        paths: Arc::new(WorkspacePaths::new(root.path(), None)),
        workspace: None,
        one_shot: None,
    };

    agent.run(vec![ChatMessage::user("hi")], opts).await.unwrap();

    assert_eq!(*provider.calls.lock().unwrap(), 1);
    let text = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    assert!(!text.contains("agent_empty_response_retry"), "{text}");
    assert!(text.contains("agent_iteration_interrupted"), "{text}");
}

/// Thinking streamed before Stop is kept, so it is still there after a
/// reload, even though thinking alone is not an answer.
#[tokio::test]
async fn stop_keeps_the_thinking_streamed_so_far() {
    let stop = Event::new();
    let provider = Arc::new(StoppedMidCall { stop: stop.clone(), calls: Mutex::new(0), kw: Kwargs::new(), reasoning: Some("Weighing two fixes.") });
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let out = agent.run(vec![ChatMessage::user("hi")], run_opts(root.path(), Some(stop))).await.unwrap();

    assert_eq!(*provider.calls.lock().unwrap(), 1);
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.reasoning_content.as_deref() == Some("Weighing two fixes.")), "{:?}", out.messages.last());
}

fn run_opts(root: &Path, interrupt: Option<Event>) -> RunOptions<'_> {
    RunOptions {
        session_id: None,
        run_id: None,
        mode: Default::default(),
        metadata: Map::new(),
        hooks: vec![],
        injected_tools: vec![],
        interrupt,
        hard_cancel: None,
        checkpointer: None,
        provider: None,
        model_id: None,
        paths: Arc::new(WorkspacePaths::new(root, None)),
        workspace: None,
        one_shot: None,
    }
}

/// A response that ends the turn ("stop") with no text and no tool call.
fn empty_stop() -> appv3_providers::mock::MockTurn {
    use appv3_providers::{ChatCompletionChunk, ChatCompletionDelta, Usage};
    appv3_providers::mock::MockTurn::Chunks(vec![ChatCompletionChunk::delta(
        "mock",
        "mock",
        ChatCompletionDelta::default(),
        Some("stop".into()),
        Some(Usage { prompt_tokens: 10, completion_tokens: 14, total_tokens: 24, ..Default::default() }),
    )])
}

/// A turn that spends its whole output on reasoning and then ends its turn.
fn reasoning_only_stop() -> appv3_providers::mock::MockTurn {
    reasoning_only("stop")
}

/// A reply that is only reasoning, ending with `finish` ("length": cut off
/// at the output limit).
fn reasoning_only(finish: &str) -> appv3_providers::mock::MockTurn {
    use appv3_providers::{ChatCompletionChunk, ChatCompletionDelta, Usage};
    appv3_providers::mock::MockTurn::Chunks(vec![
        ChatCompletionChunk::delta(
            "mock",
            "mock",
            ChatCompletionDelta { reasoning_content: Some("Thinking it through, but not answering.".into()), ..Default::default() },
            None,
            None,
        ),
        ChatCompletionChunk::delta(
            "mock",
            "mock",
            ChatCompletionDelta::default(),
            Some(finish.into()),
            Some(Usage { prompt_tokens: 10, completion_tokens: 14, total_tokens: 24, ..Default::default() }),
        ),
    ])
}

/// A tool call whose argument string is cut off, so streaming drops it.
fn bad_json_tool_call() -> appv3_providers::mock::MockTurn {
    use appv3_providers::{ChatCompletionChunk, ChatCompletionDelta, FunctionCallDelta, ToolCallDelta, Usage};
    let call = ToolCallDelta {
        index: Some(0),
        id: Some("call_bad".into()),
        function: Some(FunctionCallDelta { name: Some("patch".into()), arguments: Some(r#"{"patch_text": "*** Begin Patch"#.into()), ..Default::default() }),
    };
    appv3_providers::mock::MockTurn::Chunks(vec![
        ChatCompletionChunk::delta("mock", "mock", ChatCompletionDelta { tool_calls: Some(vec![call]), ..Default::default() }, None, None),
        ChatCompletionChunk::delta(
            "mock",
            "mock",
            ChatCompletionDelta::default(),
            Some("tool_calls".into()),
            Some(Usage { prompt_tokens: 10, completion_tokens: 14, total_tokens: 24, ..Default::default() }),
        ),
    ])
}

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

    assert!(err.to_string().contains("empty response 4 times in a row, after the user's message"), "{err}");
    assert_eq!(provider.calls.lock().unwrap().len(), 4);
}

/// Thinking alone is retried once: a model that spends its output on
/// reasoning twice will not answer on a third or fourth try, and each of
/// those is a billed call.
#[tokio::test(start_paused = true)]
async fn a_thinking_only_reply_is_retried_once() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![reasoning_only_stop(), reasoning_only_stop(), MockProvider::text("never asked")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![ChatMessage::user("what is 2+2")], run_opts(root.path(), None)).await.unwrap_err();

    assert_eq!(provider.calls.lock().unwrap().len(), 2);
    assert!(err.to_string().contains("empty response 2 times in a row, after the user's message"), "{err}");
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

/// A stand-in for a real tool: answers with its own name and arguments,
/// under the real tool's schema (its name picks the contract definition).
struct Echo(&'static str);

#[async_trait::async_trait]
impl appv3_tools::Tool for Echo {
    fn name(&self) -> &str {
        self.0
    }
    async fn run(&self, _: &appv3_tools::ToolContext, args: Value) -> appv3_tools::ToolResult {
        Ok(appv3_tools::ToolOutput::text(format!("ran {} with {args}", self.0)))
    }
}

/// The tool results and the call names the model saw on its last request.
fn last_request(provider: &appv3_providers::mock::MockProvider) -> (Vec<String>, Vec<String>) {
    let calls = provider.calls.lock().unwrap();
    let messages = &calls.last().unwrap().0;
    let results = messages.iter().filter_map(|m| if let ChatMessage::Tool { content, .. } = m { content.clone() } else { None }).collect();
    let names = messages.iter().filter_map(|m| if let ChatMessage::Assistant(a) = m { a.tool_calls.clone() } else { None }).flatten().map(|tc| tc.function.name).collect();
    (results, names)
}

/// `bash {command}` is a name from another harness for our `shell`: it runs
/// `shell`, and the history names `shell`, so the next turn uses it.
#[tokio::test]
async fn an_aliased_call_runs_the_tool_it_means() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_call("c1", "bash", r#"{"command": "ls"}"#), MockProvider::text("done")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![Arc::new(Echo("shell"))], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    agent.run(vec![ChatMessage::user("list")], run_opts(root.path(), None)).await.unwrap();

    let (results, names) = last_request(&provider);
    assert_eq!(names, ["shell"]);
    assert_eq!(results.len(), 1);
    assert!(results[0].starts_with("ran shell with"), "{results:?}");
}

/// A model with no `write` tool calls one anyway: the call runs as a
/// `patch` that writes the file, over an existing one too.
#[tokio::test]
async fn a_write_call_writes_the_file_through_patch() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("old.txt"), "before\n").unwrap();
    let tools: Vec<appv3_tools::ToolRef> = vec![Arc::new(appv3_tools::patch::PatchTool)];
    let (new, old) = (r#"{"path": "new.txt", "content": "hello\n"}"#, r#"{"path": "old.txt", "content": "after\n"}"#);

    let out = run_step(tools, &[("c1", "write", new), ("c2", "write", old)], root.path(), None).await;

    assert_eq!(std::fs::read_to_string(root.path().join("new.txt")).unwrap(), "hello\n", "{:?}", tool_results(&out.messages));
    assert_eq!(std::fs::read_to_string(root.path().join("old.txt")).unwrap(), "after\n", "{:?}", tool_results(&out.messages));
    let names: Vec<_> =
        out.messages.iter().filter_map(|m| if let ChatMessage::Assistant(a) = m { a.tool_calls.clone() } else { None }).flatten().map(|tc| tc.function.name).collect();
    assert_eq!(names, ["patch", "patch"], "history names the tool that ran");
}

/// `web=query` is the tool's name and a parameter run together.
#[tokio::test]
async fn a_name_joined_to_a_parameter_runs_the_tool() {
    let root = tempfile::tempdir().unwrap();

    let out = run_step(vec![Arc::new(Echo("web"))], &[("c1", "web=query", r#"{"query": "rust"}"#)], root.path(), None).await;

    let results = tool_results(&out.messages);
    assert!(results[0].starts_with("ran web with"), "{results:?}");
}

/// The results of a step's calls, in the order the model wrote them.
fn tool_results(messages: &[ChatMessage]) -> Vec<String> {
    messages.iter().filter_map(|m| if let ChatMessage::Tool { content, .. } = m { content.clone() } else { None }).collect()
}

fn add_file(path: &str, text: &str) -> String {
    json!({"patch_text": format!("*** Begin Patch\n*** Add File: {path}\n+{text}\n*** End Patch")}).to_string()
}

/// Runs one step of `calls`, then answers "done".
async fn run_step(tools: Vec<appv3_tools::ToolRef>, calls: &[(&str, &str, &str)], root: &Path, stop: Option<Event>) -> RunOutcome {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_calls(calls), MockProvider::text("done")]));
    let agent = Agent::new(provider, "code", "You help.", tools, Some("mock:mock".into()));
    agent.run(vec![ChatMessage::user("go")], run_opts(root, stop)).await.unwrap()
}

/// Two edits and the command that tests them, in one step: the command
/// sees both edits.
#[tokio::test]
async fn a_command_after_two_patches_sees_both_edits() {
    let root = tempfile::tempdir().unwrap();
    let tools: Vec<appv3_tools::ToolRef> = vec![Arc::new(appv3_tools::patch::PatchTool), Arc::new(appv3_tools::shell::ShellTool)];
    let (a, b) = (add_file("a.txt", "first edit"), add_file("b.txt", "second edit"));
    let calls = [("c1", "patch", a.as_str()), ("c2", "patch", b.as_str()), ("c3", "shell", r#"{"command": "cat a.txt; cat b.txt"}"#)];

    let out = run_step(tools, &calls, root.path(), None).await;

    let results = tool_results(&out.messages);
    assert_eq!(results.len(), 3, "{results:?}");
    assert!(results[2].contains("first edit") && results[2].contains("second edit"), "{results:?}");
}

/// A read after a patch in the same step reads the edited file.
#[tokio::test]
async fn a_read_after_a_patch_sees_the_edit() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("notes.txt"), "old line\n").unwrap();
    let tools: Vec<appv3_tools::ToolRef> = vec![Arc::new(appv3_tools::read::ReadTool), Arc::new(appv3_tools::patch::PatchTool)];
    let edit = json!({"patch_text": "*** Begin Patch\n*** Update File: notes.txt\n@@\n-old line\n+new line\n*** End Patch"}).to_string();
    let read = r#"{"path": "notes.txt"}"#;
    let calls = [("c1", "read", read), ("c2", "patch", edit.as_str()), ("c3", "read", read)];

    let out = run_step(tools, &calls, root.path(), None).await;

    let results = tool_results(&out.messages);
    assert!(results[0].contains("old line"), "{results:?}");
    assert!(results[2].contains("new line") && !results[2].contains("old line"), "{results:?}");
}

/// A patch that fails does not stop the calls after it, and every result
/// comes back in the order written.
#[tokio::test]
async fn a_failed_patch_does_not_stop_the_command_after_it() {
    let root = tempfile::tempdir().unwrap();
    let tools: Vec<appv3_tools::ToolRef> = vec![Arc::new(appv3_tools::patch::PatchTool), Arc::new(appv3_tools::shell::ShellTool)];
    let edit = json!({"patch_text": "*** Begin Patch\n*** Update File: missing.txt\n@@\n-a\n+b\n*** End Patch"}).to_string();
    let calls = [("c1", "patch", edit.as_str()), ("c2", "shell", r#"{"command": "echo 'still ran'"}"#)];

    let out = run_step(tools, &calls, root.path(), None).await;

    let results = tool_results(&out.messages);
    assert_eq!(results.len(), 2, "{results:?}");
    assert!(results[0].starts_with("Error"), "{results:?}");
    assert!(results[1].contains("still ran"), "{results:?}");
}

/// When each call of a step started and ended, by the `id` in its arguments.
type Timeline = Arc<Mutex<Vec<(String, &'static str)>>>;

/// A stand-in tool under a real tool's name and effect: it logs when it
/// starts and ends, and takes `hold` in between.
struct Probe {
    name: &'static str,
    effect: appv3_tools::ToolEffect,
    hold: Duration,
    log: Timeline,
}

#[async_trait::async_trait]
impl appv3_tools::Tool for Probe {
    fn name(&self) -> &str {
        self.name
    }
    fn effect(&self) -> appv3_tools::ToolEffect {
        self.effect
    }
    async fn run(&self, _: &appv3_tools::ToolContext, args: Value) -> appv3_tools::ToolResult {
        let id = args["id"].as_str().unwrap_or_default().to_string();
        self.log.lock().unwrap().push((id.clone(), "start"));
        tokio::time::sleep(self.hold).await;
        self.log.lock().unwrap().push((id.clone(), "end"));
        Ok(appv3_tools::ToolOutput::text(format!("{id} done")))
    }
}

fn probes(log: &Timeline) -> Vec<appv3_tools::ToolRef> {
    use appv3_tools::ToolEffect::*;
    [("read", Reads), ("patch", Edits), ("shell", Acts)]
        .into_iter()
        .map(|(name, effect)| Arc::new(Probe { name, effect, hold: Duration::from_millis(50), log: log.clone() }) as appv3_tools::ToolRef)
        .collect()
}

/// Where `id`'s `event` sits in the timeline.
fn at(log: &Timeline, id: &str, event: &str) -> usize {
    log.lock().unwrap().iter().position(|(i, e)| i == id && *e == event).unwrap_or_else(|| panic!("{id} never logged {event}"))
}

/// Reads, edits and commands in one step, by id.
fn step(calls: &[(&'static str, &'static str)]) -> Vec<(String, &'static str, String)> {
    calls.iter().map(|(id, name)| (format!("c_{id}"), *name, json!({"id": id}).to_string())).collect()
}

async fn run_probes(calls: &[(&'static str, &'static str)]) -> Timeline {
    let log = Timeline::default();
    let root = tempfile::tempdir().unwrap();
    let owned = step(calls);
    let calls: Vec<(&str, &str, &str)> = owned.iter().map(|(c, n, a)| (c.as_str(), *n, a.as_str())).collect();
    run_step(probes(&log), &calls, root.path(), None).await;
    log
}

/// A step without an edit runs every call at once, reads and commands alike.
#[tokio::test(start_paused = true)]
async fn a_step_without_edits_runs_its_calls_together() {
    let log = run_probes(&[("r1", "read"), ("r2", "read"), ("r3", "read")]).await;
    assert!(at(&log, "r3", "start") < at(&log, "r1", "end"), "{log:?}");

    let log = run_probes(&[("s1", "shell"), ("r1", "read"), ("s2", "shell")]).await;
    assert!(at(&log, "s2", "start") < at(&log, "s1", "end"), "{log:?}");
}

/// A step with an edit runs in the order written: adjacent reads together,
/// each edit or command alone, after everything before it.
#[tokio::test(start_paused = true)]
async fn a_step_with_an_edit_runs_its_calls_in_order() {
    let log = run_probes(&[("r1", "read"), ("r2", "read"), ("p1", "patch"), ("p2", "patch"), ("s1", "shell"), ("r3", "read"), ("r4", "read")]).await;

    assert!(at(&log, "r2", "start") < at(&log, "r1", "end"), "adjacent reads run together: {log:?}");
    let after = |first: &[&str], next: &str| first.iter().all(|f| at(&log, f, "end") < at(&log, next, "start"));
    assert!(after(&["r1", "r2"], "p1"), "{log:?}");
    assert!(after(&["p1"], "p2"), "{log:?}");
    assert!(after(&["p2"], "s1"), "{log:?}");
    assert!(after(&["s1"], "r3") && after(&["s1"], "r4"), "{log:?}");
    assert!(at(&log, "r4", "start") < at(&log, "r3", "end"), "{log:?}");
}

/// Stands in for `shell`: the user presses Stop while it runs.
struct StoppedWhileRunning(Event);

#[async_trait::async_trait]
impl appv3_tools::Tool for StoppedWhileRunning {
    fn name(&self) -> &str {
        "shell"
    }
    async fn run(&self, _: &appv3_tools::ToolContext, _: Value) -> appv3_tools::ToolResult {
        self.0.set();
        futures::future::pending().await
    }
}

/// Stop during the second of three ordered calls: the first keeps its
/// result, and the third never starts and is recorded as cancelled.
#[tokio::test(start_paused = true)]
async fn stop_during_an_ordered_call_cancels_the_calls_after_it() {
    let log = Timeline::default();
    let stop = Event::new();
    let root = tempfile::tempdir().unwrap();
    let patch = Arc::new(Probe { name: "patch", effect: appv3_tools::ToolEffect::Edits, hold: Duration::from_millis(50), log: log.clone() });
    let tools: Vec<appv3_tools::ToolRef> = vec![patch, Arc::new(StoppedWhileRunning(stop.clone()))];
    let calls = [("c1", "patch", r#"{"id": "p1"}"#), ("c2", "shell", "{}"), ("c3", "patch", r#"{"id": "p2"}"#)];

    let out = run_step(tools, &calls, root.path(), Some(stop)).await;

    let results = tool_results(&out.messages);
    assert_eq!(results.len(), 3, "{results:?}");
    assert_eq!(results[0], "p1 done");
    assert!(results[1].starts_with("Cancelled by user after"), "{results:?}");
    assert_eq!(results[2], "Cancelled by user.");
    assert!(!log.lock().unwrap().iter().any(|(id, _)| id == "p2"), "{log:?}");
}

/// A user message with a picture, as an upload or a tool's image becomes.
fn with_image(text: &str) -> ChatMessage {
    let parts = vec![ContentBlock::text(text), ContentBlock::ImageData { data: "iVBORw0KGgo=".into(), media_type: "image/png".into() }];
    ChatMessage::User { content: None, parts: Some(parts), meta: Default::default() }
}

fn sent_images(sent: &[ChatMessage]) -> usize {
    sent.iter()
        .filter_map(|m| match m {
            ChatMessage::User { parts, .. } | ChatMessage::Tool { parts, .. } => parts.as_ref(),
            _ => None,
        })
        .flatten()
        .filter(|b| matches!(b, ContentBlock::ImageData { .. } | ContentBlock::ImageUrl { .. }))
        .count()
}

fn refused(status: u16) -> appv3_providers::mock::MockTurn {
    let body = r#"{"error":{"message":"Unsupported parameter: 'messages[1].content[1]' is not supported with this model."}}"#;
    appv3_providers::mock::MockTurn::Error(appv3_providers::ProviderError::http(status, "https://provider.test/v1", body.into(), vec![]))
}

/// A model the registry does not describe is sent images. When its
/// provider refuses that request, the call goes again once without them,
/// and later calls leave them out from the start.
#[tokio::test(start_paused = true)]
async fn images_refused_by_the_provider_are_left_out_and_the_turn_goes_on() {
    use appv3_providers::mock::MockProvider;
    let model = "mock:images-refused";
    let provider = Arc::new(MockProvider::new(vec![refused(400), MockProvider::text("It is a chart."), MockProvider::text("Still here.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some(model.into()));
    let root = tempfile::tempdir().unwrap();

    let out = agent.run(vec![with_image("what is this?")], run_opts(root.path(), None)).await.unwrap();

    {
        let calls = provider.calls.lock().unwrap();
        assert_eq!(calls.len(), 2, "one retry");
        assert_eq!(sent_images(&calls[0].0), 1);
        assert_eq!(sent_images(&calls[1].0), 0);
        assert!(format!("{:?}", calls[1].0).contains("can't view images"), "{:?}", calls[1].0);
    }
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("It is a chart.")), "{:?}", out.messages.last());
    assert!(!appv3_providers::registry::may_take_images(Some(model)));

    agent.run(vec![with_image("and this?")], run_opts(root.path(), None)).await.unwrap();
    assert_eq!(sent_images(&provider.calls.lock().unwrap()[2].0), 0, "a text-only model is not sent images again");
}

/// A 400 for a request without images is the request's fault: no retry.
#[tokio::test(start_paused = true)]
async fn a_refused_request_without_images_is_not_retried() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![refused(400), MockProvider::text("unused")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:no-images".into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![ChatMessage::user("hi")], run_opts(root.path(), None)).await.unwrap_err();

    assert!(matches!(err, AgentError::Request { status: Some(400), .. }), "{err:?}");
    assert_eq!(provider.calls.lock().unwrap().len(), 1);
}

/// When the call without images fails too, the images were not the cause:
/// the model keeps taking images, and the first error is the one reported.
#[tokio::test(start_paused = true)]
async fn a_request_refused_with_and_without_images_keeps_the_model_able_to_see() {
    use appv3_providers::mock::MockProvider;
    let model = "mock:refuses-everything";
    let provider = Arc::new(MockProvider::new(vec![refused(400), refused(400)]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some(model.into()));
    let root = tempfile::tempdir().unwrap();

    let err = agent.run(vec![with_image("what is this?")], run_opts(root.path(), None)).await.unwrap_err();

    assert!(matches!(err, AgentError::Request { status: Some(400), .. }), "{err:?}");
    assert_eq!(provider.calls.lock().unwrap().len(), 2);
    assert!(appv3_providers::registry::may_take_images(Some(model)));
}

/// Run options for the lead of a one-shot run with these options.
fn lead_opts(root: &Path, time_limit: Option<u64>, final_check: bool) -> RunOptions<'_> {
    let mut opts = run_opts(root, None);
    opts.one_shot = limits::OneShotLimits::new(time_limit.map(Duration::from_secs), final_check);
    opts
}

/// A tool that takes `0` seconds of (paused) time.
struct Slow(u64);

#[async_trait::async_trait]
impl appv3_tools::Tool for Slow {
    fn name(&self) -> &str {
        "shell"
    }
    async fn run(&self, _: &appv3_tools::ToolContext, _: Value) -> appv3_tools::ToolResult {
        tokio::time::sleep(Duration::from_secs(self.0)).await;
        Ok(appv3_tools::ToolOutput::text("ok"))
    }
}

/// The hidden notes a request ends with, newest last.
fn hidden_notes_sent(provider: &appv3_providers::mock::MockProvider, call: usize) -> Vec<String> {
    let calls = provider.calls.lock().unwrap();
    calls[call]
        .0
        .iter()
        .filter_map(|m| match m {
            ChatMessage::User { content: Some(c), meta, .. } if meta.extra.as_ref().is_some_and(|e| e.contains_key("hidden_from_user")) => Some(c.clone()),
            _ => None,
        })
        .collect()
}

/// With a time limit the model is told how much is left at 50%, 75% and 90%
/// of it, before the call that follows; a jump past two marks sends the
/// later one only.
#[tokio::test(start_paused = true)]
async fn a_time_limit_adds_remaining_time_notes_before_model_calls() {
    use appv3_providers::mock::MockProvider;
    let calls = [("c1", "shell", "{}")];
    let provider =
        Arc::new(MockProvider::new(vec![MockProvider::tool_calls(&calls), MockProvider::tool_calls(&calls), MockProvider::tool_calls(&calls), MockProvider::text("Done.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![Arc::new(Slow(660))], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    agent.run(vec![ChatMessage::user("build it")], lead_opts(root.path(), Some(1200), false)).await.unwrap();

    assert!(hidden_notes_sent(&provider, 0).is_empty());
    // 660 s of 1200 s: past 50%.
    let second = hidden_notes_sent(&provider, 1);
    assert_eq!(second.len(), 1, "{second:?}");
    assert!(second[0].contains("55%") && second[0].contains("9 minutes left of 20 minutes"), "{}", second[0]);
    assert!(second[0].contains("every required output exists"), "{}", second[0]);
    // 1320 s: past the limit; the last mark, once.
    let third = hidden_notes_sent(&provider, 2);
    assert_eq!(third.len(), 2, "{third:?}");
    assert!(third[1].contains("over the time limit of 20 minutes") && !third[1].contains("minutes left"), "{}", third[1]);
    assert_eq!(hidden_notes_sent(&provider, 3).len(), 2, "a mark is not sent twice");
}

/// A run with no time limit gets no notes.
#[tokio::test(start_paused = true)]
async fn no_time_limit_no_remaining_time_notes() {
    use appv3_providers::mock::MockProvider;
    let calls = [("c1", "shell", "{}")];
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_calls(&calls), MockProvider::text("Done.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![Arc::new(Slow(100_000))], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    agent.run(vec![ChatMessage::user("build it")], lead_opts(root.path(), None, false)).await.unwrap();

    assert!(hidden_notes_sent(&provider, 1).is_empty());
}

/// The first text answer of a run with a final check is followed by one
/// note; the next text-only reply ends the run.
#[tokio::test(start_paused = true)]
async fn the_first_text_answer_gets_a_final_check_once() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Done."), MockProvider::text("Checked, done."), MockProvider::text("never asked")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    let out = agent.run(vec![ChatMessage::user("build it")], lead_opts(root.path(), None, true)).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 2);
    let notes = hidden_notes_sent(&provider, 1);
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(notes[0].contains("how the tests will run them") && notes[0].contains("services left running"), "{}", notes[0]);
    assert!(matches!(out.messages.last(), Some(ChatMessage::Assistant(a)) if a.content.as_deref() == Some("Checked, done.")), "{:?}", out.messages.last());
}

/// The notes a run was given stay in a log the caller can read, so a harness
/// can show why the agent acted (the notes are hidden from the user).
#[tokio::test(start_paused = true)]
async fn the_notes_a_run_was_given_are_logged() {
    use appv3_providers::mock::MockProvider;
    let calls = [("c1", "shell", "{}")];
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_calls(&calls), MockProvider::text("Done."), MockProvider::text("Checked.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![Arc::new(Slow(660))], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();
    let opts = lead_opts(root.path(), Some(1200), true);
    let limits = opts.one_shot.clone().unwrap();

    agent.run(vec![ChatMessage::user("build it")], opts).await.unwrap();

    let notes = limits.take_notes();
    let kinds: Vec<_> = notes.iter().map(|n| n.kind).collect();
    assert_eq!(kinds, ["time_left", "final_check"]);
    assert!(notes[0].text.contains("9 minutes left of 20 minutes"), "{}", notes[0].text);
    assert!(notes[1].text.contains("services left running"), "{}", notes[1].text);
    assert!(limits.take_notes().is_empty(), "taken once");
}

/// A reply that calls a tool is not an answer: the check waits for the first
/// text-only one.
#[tokio::test(start_paused = true)]
async fn the_final_check_waits_for_a_reply_with_no_tool_call() {
    use appv3_providers::mock::MockProvider;
    let calls = [("c1", "shell", "{}")];
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_calls(&calls), MockProvider::text("Done."), MockProvider::text("Checked.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![Arc::new(Slow(1))], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    agent.run(vec![ChatMessage::user("build it")], lead_opts(root.path(), None, true)).await.unwrap();

    assert!(hidden_notes_sent(&provider, 1).is_empty());
    assert_eq!(hidden_notes_sent(&provider, 2).len(), 1);
}

/// Off unless asked for.
#[tokio::test(start_paused = true)]
async fn no_final_check_by_default() {
    use appv3_providers::mock::MockProvider;
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Done.")]));
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();

    agent.run(vec![ChatMessage::user("build it")], lead_opts(root.path(), None, false)).await.unwrap();

    assert_eq!(provider.calls.lock().unwrap().len(), 1);
}

/// The options belong to one run: another run in the same process, with
/// none or with its own, neither gets this one's notes nor uses them up.
#[tokio::test(start_paused = true)]
async fn runs_in_one_process_keep_their_own_final_check() {
    use appv3_providers::mock::MockProvider;
    let root = tempfile::tempdir().unwrap();
    let run = |final_check: bool| {
        let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Done."), MockProvider::text("Checked.")]));
        let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
        let opts = lead_opts(root.path(), None, final_check);
        async move {
            agent.run(vec![ChatMessage::user("build it")], opts).await.unwrap();
            provider
        }
    };

    let (checked, plain, also_checked) = tokio::join!(run(true), run(false), run(true));

    assert_eq!(checked.calls.lock().unwrap().len(), 2);
    assert_eq!(plain.calls.lock().unwrap().len(), 1);
    assert_eq!(also_checked.calls.lock().unwrap().len(), 2);
}
