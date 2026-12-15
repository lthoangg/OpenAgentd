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
        self.stop.set();
        Ok(Box::pin(futures::stream::pending()))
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
    let provider = Arc::new(StoppedMidCall { stop: stop.clone(), calls: Mutex::new(0), kw: Kwargs::new() });
    let agent = Agent::new(provider.clone(), "code", "You help.", vec![], Some("mock:mock".into()));
    let root = tempfile::tempdir().unwrap();
    let opts = RunOptions {
        session_id: None,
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
    };

    agent.run(vec![ChatMessage::user("hi")], opts).await.unwrap();

    assert_eq!(*provider.calls.lock().unwrap(), 1);
    let text = String::from_utf8(logs.0.lock().unwrap().clone()).unwrap();
    assert!(!text.contains("agent_empty_response_retry"), "{text}");
    assert!(text.contains("agent_iteration_interrupted"), "{text}");
}

fn run_opts(root: &Path, interrupt: Option<Event>) -> RunOptions<'_> {
    RunOptions {
        session_id: None,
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
