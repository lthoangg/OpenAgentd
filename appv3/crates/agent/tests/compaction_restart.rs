//! Notes compaction places before its summary (the full skill list, the
//! session plan) are saved there, so after a restart the history loads in
//! the order it was sent and the next request extends the one before it.

use crate::common;

use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::plan::{self, PlanChange, PlanEdit, PlanTarget};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::Agent;
use appv3_core::runtime_settings::{load_runtime_settings, save_runtime_settings};
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{AssistantMessage, ChatMessage, ChunkStream, Kwargs, LlmProvider, ProviderResult, ToolSpec};
use serde_json::json;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

fn write_skill(ws: &Path, name: &str, description: &str) {
    let dir = ws.join(".agents/skills").join(name);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("SKILL.md"), format!("---\nname: {name}\ndescription: {description}\n---\nbody\n")).unwrap();
}

fn set_threshold(value: i64) {
    let mut cfg = load_runtime_settings().unwrap();
    cfg.summarization.prompt_token_threshold = Some(value);
    save_runtime_settings(&cfg).unwrap();
}

/// What the provider reads of each message.
fn wire(messages: &[ChatMessage]) -> Vec<String> {
    messages
        .iter()
        .map(|m| match m {
            ChatMessage::Assistant(a) => format!("assistant: {:?} {:?}", a.content, a.tool_calls),
            other => format!("{}: {}", other.role(), other.content().unwrap_or_default()),
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn after_compaction_and_a_restart_the_next_request_extends_the_last_one() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let project = tmp.path().join("home");
    let workspace = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();
    assert_eq!(appv3_core::settings::settings().workspace_mode(Some(&project)), "chat");
    write_skill(&project, "deploy", "Ship the app.");
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let mock = Arc::new(MockProvider::new(vec![
        MockProvider::text("A1."),
        MockProvider::text("A2."),
        MockProvider::text("A3."),
        MockProvider::text("A4."),
        MockProvider::text("Summary of one to five."),
        MockProvider::text("A5."),
        MockProvider::text("A6."),
    ]));
    let live = || {
        let provider: Arc<dyn LlmProvider> = mock.clone();
        let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
        let agent = loader::rebuild_agent_from_disk(&appv3_core::settings::settings().runtime_settings_path(), &factory).unwrap();
        AgentSession::new(agent, None, Some(workspace.clone()), pool.clone(), factory, None)
    };
    let send = |s: Arc<AgentSession>, sid: String, text: &'static str| async move {
        s.handle_user_message(UserMessage { content: text.into(), session_id: sid, origin: "user".into(), ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), s.wait_turn_finished()).await.expect("turn finishes");
    };
    let sid = uuid::Uuid::now_v7().to_string();

    set_threshold(100_000);
    let first = live();
    send(first.clone(), sid.clone(), "one").await;
    // A change note before "two", which the compaction below folds away and
    // restates as a full list before its summary.
    write_skill(&project, "review", "Review a change.");
    send(first.clone(), sid.clone(), "two").await;
    send(first.clone(), sid.clone(), "three").await;
    send(first.clone(), sid.clone(), "four").await;
    set_threshold(5);
    send(first.clone(), sid.clone(), "five").await;
    set_threshold(100_000);
    drop(first);

    send(live(), sid.clone(), "six").await;

    let calls = mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 7, "four turns, a summary, two turns");
    let (before, after) = (wire(&calls[5].0), wire(&calls[6].0));
    assert!(before.iter().any(|m| m.contains("Summary of one to five.")), "turn five ran on the summary: {before:#?}");
    assert!(!before.iter().any(|m| m.starts_with("assistant: ")), "the summary replaces every answer, in a Chat session too: {before:#?}");
    let restated = appv3_agent::skills_note::full_text(&appv3_agent::skills::model_skills(Some(&project)));
    // Consecutive user messages go out as one, so the notes and the summary share a message.
    let text = before.join("\n");
    let (note, summary) = (text.find(&restated), text.find("Summary of one to five."));
    assert!(note.is_some() && note < summary, "the full skill list goes before the summary: {text}");
    assert_eq!(&after[..before.len()], &before[..], "the request after the restart starts with the one before it, unchanged");
}

/// The session log compaction writes is saved before its summary too, so a
/// restarted session still sends it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_session_log_is_still_sent_after_a_restart() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let project = tmp.path().join("project");
    std::fs::create_dir_all(&project).unwrap();
    let workspace = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();
    assert_eq!(appv3_core::settings::settings().workspace_mode(Some(&project)), "coding");
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let mock = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("c1", "read", r#"{"path":"missing.txt"}"#),
        MockProvider::text("A1."),
        MockProvider::text("Summary of one."),
        MockProvider::text("A2."),
        MockProvider::text("A3."),
    ]));
    let live = || {
        let provider: Arc<dyn LlmProvider> = mock.clone();
        let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
        let agent = loader::rebuild_agent_from_disk(&appv3_core::settings::settings().runtime_settings_path(), &factory).unwrap();
        AgentSession::new(agent, None, Some(workspace.clone()), pool.clone(), factory, None)
    };
    let send = |s: Arc<AgentSession>, sid: String, text: &'static str| async move {
        s.handle_user_message(UserMessage { content: text.into(), session_id: sid, origin: "user".into(), ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), s.wait_turn_finished()).await.expect("turn finishes");
    };
    let sid = uuid::Uuid::now_v7().to_string();

    set_threshold(100_000);
    let first = live();
    send(first.clone(), sid.clone(), "one").await;
    set_threshold(5);
    send(first.clone(), sid.clone(), "two").await;
    set_threshold(100_000);
    drop(first);

    send(live(), sid.clone(), "three").await;

    let calls = mock.calls.lock().unwrap();
    assert_eq!(calls.len(), 5, "a tool turn, a summary, two turns");
    let (before, after) = (wire(&calls[3].0).join("\n"), wire(&calls[4].0).join("\n"));
    let (log, summary) = (before.find("<session_log>"), before.find("Summary of one."));
    assert!(log.is_some() && log < summary, "the log goes before the summary: {before}");
    assert!(before.contains("Failing\n- read: "), "the failed read is listed: {before}");
    assert!(after.contains("<session_log>") && after.find("<session_log>") < after.find("Summary of one."), "still sent after the restart: {after}");
}

/// A model that answers from its script, except that it writes each summary
/// itself: the latest requests quoted in the instruction and in the summary
/// before it. So what a later request says was asked is what the runtime
/// told the summariser, not what this test wrote.
struct Scribe(MockProvider);

impl Scribe {
    fn new(turns: Vec<MockTurn>) -> Arc<Self> {
        Arc::new(Self(MockProvider::new(turns)))
    }

    /// The text of each request it got.
    fn requests(&self) -> Vec<String> {
        self.0.calls.lock().unwrap().iter().map(|c| wire(&c.0).join("\n")).collect()
    }
}

/// Every `<latest_…>` block of `text`, in order.
fn latest_requests(text: &str) -> Vec<&str> {
    let mut found = vec![];
    for tag in ["latest_assignment", "latest_human_message"] {
        let close = format!("</{tag}>");
        for (at, _) in text.match_indices(&format!("<{tag}")) {
            if let Some(end) = text[at..].find(&close) {
                found.push((at, &text[at..at + end + close.len()]));
            }
        }
    }
    found.sort_by_key(|(at, _)| *at);
    found.into_iter().map(|(_, block)| block).collect()
}

#[async_trait::async_trait]
impl LlmProvider for Scribe {
    fn model(&self) -> &str {
        self.0.model()
    }
    fn provider_name(&self) -> Option<&str> {
        self.0.provider_name()
    }
    fn base_kwargs(&self) -> &Kwargs {
        self.0.base_kwargs()
    }
    async fn chat(&self, m: &[ChatMessage], t: Option<&[ToolSpec]>, kw: &Kwargs) -> ProviderResult<AssistantMessage> {
        self.0.chat(m, t, kw).await
    }
    async fn stream(&self, m: &[ChatMessage], t: Option<&[ToolSpec]>, kw: &Kwargs) -> ProviderResult<ChunkStream> {
        if m.last().and_then(|m| m.content()).is_some_and(|c| !latest_requests(c).is_empty() && !c.contains("<goal_check>") && kw.get("tool_choice") == Some(&json!("none"))) {
            let note = format!("Handoff note.\n{}", latest_requests(&wire(m).join("\n")).join("\n"));
            self.0.turns.lock().unwrap().push_front(MockProvider::text(&note));
        }
        self.0.stream(m, t, kw).await
    }
}

/// `turn` as a reply to a prompt of `tokens`.
fn after_prompt_of(tokens: i64, turn: MockTurn) -> MockTurn {
    let MockTurn::Chunks(mut chunks) = turn else { panic!("a reply") };
    for usage in chunks.iter_mut().filter_map(|c| c.usage.as_mut()) {
        usage.prompt_tokens = tokens;
    }
    MockTurn::Chunks(chunks)
}

/// One session through everything that used to blur it: a task from another
/// agent, a summary, an approved plan worked on as a goal, a check run inside
/// a script, an edit after the approval, a correction from the human, a
/// restart, and a smaller model that needs a second summary. What the model
/// then reads still says what was asked and by whom, what was approved, and
/// what the commands did.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_long_session_keeps_its_scope_and_proof() {
    const LARGE: &str = "mock:large";
    const SMALL: &str = "mock:small";
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots_on(tmp.path(), LARGE);
    let limit = |model: &str, window: i64| format!("{model}:\n  limits:\n    context_length: {window}\n");
    std::fs::write(tmp.path().join("config/model_registry.yaml"), limit(LARGE, 200_000) + &limit(SMALL, 40_000)).unwrap();
    let project = tmp.path().join("project");
    std::fs::create_dir_all(&project).unwrap();
    let workspace = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();

    let checks = r#"await tools.shell({ command: "exit 0" }); try { await tools.shell({ command: "exit 3" }); } catch {}"#;
    let large = Scribe::new(vec![
        MockProvider::text("On it."),
        MockProvider::tool_call("run", "script", &json!({"description": "run the checks", "code": checks}).to_string()),
        MockProvider::text("The checks ran."),
        // Under the larger model's limit, past the smaller one's trigger.
        after_prompt_of(33_000, MockProvider::text("Only the reader, then.")),
    ]);
    let small = Scribe::new(vec![
        MockProvider::tool_call("claim", "update_goal", r#"{"status": "complete", "evidence": "both checks pass"}"#),
        MockProvider::text(r#"{"met": false, "reason": "One check failed."}"#),
        MockProvider::text("One check still fails."),
    ]);
    let live = || {
        let (on_large, on_small) = (large.clone(), small.clone());
        let factory: ProviderFactory = Arc::new(move |model, _| Ok(if model == Some(SMALL) { on_small.clone() } else { on_large.clone() }));
        let tools: Vec<Arc<dyn appv3_tools::Tool>> = vec![Arc::new(appv3_tools::shell::ShellTool), Arc::new(appv3_agent::tools::script::ScriptTool)];
        let agent = Agent::new(large.clone(), "code", "You are a test agent.", tools, Some(LARGE.into()));
        AgentSession::new(agent, None, Some(workspace.clone()), pool.clone(), factory, None)
    };
    let finish = |s: Arc<AgentSession>| async move { tokio::time::timeout(Duration::from_secs(30), s.wait_turn_finished()).await.expect("turn finishes") };
    let sid = uuid::Uuid::now_v7().to_string();
    let first = live();

    // Another agent's task, then the first summary.
    let from = json!({"sent_from": {"session_id": "s-docs", "workspace": "/r/docs", "workspace_name": "docs", "reply": false, "hops": 1, "v": 4}});
    let task = UserMessage { content: "Port the parser.".into(), session_id: sid.clone(), origin: "workspace".into(), extra: from.as_object().cloned(), ..Default::default() };
    first.handle_user_message(task).await.unwrap();
    finish(first.clone()).await;
    first.handle_compact(&sid, Some(&workspace)).await.unwrap();
    finish(first.clone()).await;

    // The plan is approved and worked on, then changed.
    let dir = appv3_tools::paths::session_artifacts_dir(Some(&sid));
    let at = || PlanTarget::Workspace { root: &project, session_id: &sid };
    plan::save_agent(&dir, at(), PlanChange::Write("# Port\n\n1. Port the reader.\n\n## Done when\n\nBoth checks pass.")).unwrap();
    plan::submit(&dir, 1);
    first.approve_plan(&sid, 1, Some(Some(1))).await.unwrap();
    finish(first.clone()).await;
    plan::save_agent(&dir, at(), PlanChange::Edit(&[PlanEdit { old: "1. Port the reader.".into(), new: "1. Port the reader.\n2. Port the writer.".into() }])).unwrap();

    first
        .handle_user_message(UserMessage { content: "Only the reader: leave the writer alone.".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() })
        .await
        .unwrap();
    finish(first.clone()).await;
    drop(first);

    // A new process, on the smaller model.
    appv3_db::update_session(&pool, &sid, appv3_db::SessionUpdate { model: Some(Some(SMALL.into())), ..Default::default() }).await.unwrap();
    let second = live();
    second.resume_goal(&sid).await.unwrap();
    finish(second.clone()).await;

    let (before, after) = (large.requests(), small.requests());
    assert_eq!(before.len(), 5, "the task, a summary, the goal turn's two calls, the correction");
    assert!(after.len() >= 4, "a summary, the claim, its check, the answer: {}", after.len());
    assert!(after[0].contains("<latest_human_message>") && !after[1].contains("The checks ran."), "the smaller model summarised before its first step");

    let last = &after[2];
    assert!(last.contains("<goal_check>"), "the last request of the claim is its check: {last}");
    let asked = latest_requests(last);
    assert_eq!(asked.len(), 2, "{last}");
    assert!(asked[0].starts_with("<latest_assignment from=\"the agent in workspace 'docs', session s-docs\"") && asked[0].contains("Port the parser."), "{}", asked[0]);
    assert!(asked[1].starts_with("<latest_human_message>") && asked[1].contains("Only the reader: leave the writer alone."), "{}", asked[1]);
    assert!(last.contains("2. Port the writer.") && last.contains("The human approved revision 1. What changed since then is not approved."), "{last}");
    // The check quotes the objective itself; the goal's own rules are apart from it.
    assert_eq!(last.matches("<session_goal>\nThe human approved the session plan").count(), 1, "the goal's rules, once: {last}");
    assert!(last.contains("ran `exit 0` in a script: succeeded") && last.contains("ran `exit 3` in a script: failed, exit code 3"), "{last}");
}
