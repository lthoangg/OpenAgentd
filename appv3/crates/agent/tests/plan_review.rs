//! The session plan end to end: the `plan` tool writes it, `submit: true`
//! marks it in review and returns, and the turn replies. The plan stays in
//! review across a later message, Stop, a scheduled run and a report.
//! Approve, comments and an agent edit still move it.

use appv3_agent::agent::{SUBMIT_DEFERRED, SUBMIT_MERGED};
use appv3_agent::loader::ProviderFactory;
use appv3_agent::plan::{self, ReviewState};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::Agent;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use async_trait::async_trait;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

/// Settings are process-wide, so every test shares one set of roots.
fn root() -> &'static Path {
    static ROOT: OnceLock<tempfile::TempDir> = OnceLock::new();
    ROOT.get_or_init(|| {
        let dir = tempfile::tempdir().unwrap();
        for (k, d) in [
            ("OPENAGENTD_DATA_DIR", "data"),
            ("OPENAGENTD_CONFIG_DIR", "config"),
            ("OPENAGENTD_STATE_DIR", "state"),
            ("OPENAGENTD_CACHE_DIR", "cache"),
            ("OPENAGENTD_WORKSPACE_DIR", "ws"),
        ] {
            std::env::set_var(k, dir.path().join(d));
        }
        std::env::set_var("HOME", dir.path().join("home"));
        std::env::set_var("USERPROFILE", dir.path().join("home"));
        std::env::remove_var("CHAT_WORKSPACE_DIR");
        std::fs::create_dir_all(dir.path().join("home")).unwrap();
        // Title generation would take scripted turns off the mock provider.
        std::fs::create_dir_all(dir.path().join("config")).unwrap();
        std::fs::write(dir.path().join("config").join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        dir
    })
    .path()
}

/// Stands in for the user editing the plan file while the turn runs.
struct UserEdit;

#[async_trait]
impl Tool for UserEdit {
    fn name(&self) -> &str {
        "user_edit"
    }
    async fn run(&self, ctx: &ToolContext, args: Value) -> ToolResult {
        let doc = plan::sync(&ctx.artifacts_dir()).expect("a plan to edit");
        std::fs::write(&doc.path, args["content"].as_str().unwrap()).unwrap();
        Ok(ToolOutput::text("edited"))
    }
}

struct Harness {
    pool: appv3_db::DbPool,
    session: Arc<AgentSession>,
    provider: Arc<MockProvider>,
    sid: String,
    ws: PathBuf,
}

/// A lead session in a new git workspace (or in `ws` when given).
async fn harness(name: &str, ws: Option<PathBuf>, turns: Vec<MockTurn>) -> Harness {
    let root = root();
    let pool = appv3_db::create_pool(root.join(format!("{name}.db"))).await.unwrap();
    let ws = ws.unwrap_or_else(|| {
        let ws = root.join(name);
        std::fs::create_dir_all(&ws).unwrap();
        let ok = std::process::Command::new("git").args(["init", "-q"]).current_dir(&ws).status().unwrap().success();
        assert!(ok, "git init");
        ws
    });
    let provider = Arc::new(MockProvider::new(turns));
    let p: Arc<dyn LlmProvider> = provider.clone();
    let p2 = p.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let agent = Agent::new(p, "code", "You are a test agent.", vec![Arc::new(UserEdit)], Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);
    let id = uuid::Uuid::now_v7();
    let new = appv3_db::NewSession { id: Some(id), workspace: ws.display().to_string(), ..Default::default() };
    appv3_db::create_session(&pool, new).await.unwrap();
    Harness { pool, session, provider, sid: id.to_string(), ws }
}

impl Harness {
    /// Send a user message and wait until the turn ends or pauses.
    async fn send(&self, text: &str) {
        self.session.handle_user_message(UserMessage { content: text.into(), session_id: self.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
        self.settle().await;
    }

    async fn settle(&self) {
        tokio::time::timeout(Duration::from_secs(10), self.session.wait_turn_finished()).await.expect("turn settles");
    }

    /// Approve the current plan the way the approve route does.
    async fn approve(&self) {
        let revision = plan::sync(&self.data_dir()).expect("a plan").revision;
        self.session.approve_plan(&self.sid, revision, None).await.expect("approved");
        self.settle().await;
    }

    /// Send comments on the current plan the way the chat route does for a
    /// message with a `<plan-comments>` block.
    async fn request_changes(&self, text: &str) {
        let revision = plan::sync(&self.data_dir()).expect("a plan").revision;
        let text = &format!("<plan-comments revision=\"{revision}\">\n{text}\n</plan-comments>");
        assert_eq!(plan::decision::comments_revision(text), Some(revision));
        plan::decision::record_changes_requested(&self.sid, revision);
        let extra = Some(plan::decision::decision_extra("changes", revision, false));
        self.session.handle_user_message(UserMessage { content: text.into(), session_id: self.sid.clone(), origin: "user".into(), extra, ..Default::default() }).await.unwrap();
        self.settle().await;
    }

    /// Approve with "Approve and keep going" the way the approve route
    /// does: the goal starts from the plan's Done when, and the approval's
    /// turn is its first.
    async fn approve_and_keep_going(&self, max_turns: i64) {
        let revision = plan::sync(&self.data_dir()).expect("a plan").revision;
        self.session.approve_plan(&self.sid, revision, Some(Some(max_turns))).await.expect("approved");
        tokio::time::timeout(Duration::from_secs(20), async {
            loop {
                self.settle().await;
                if !appv3_db::has_queued_user_messages(&self.pool, &self.sid).await.unwrap() && !self.session.is_busy() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("the goal's turns settle");
    }

    fn calls(&self) -> usize {
        self.provider.calls.lock().unwrap().len()
    }

    fn review(&self) -> ReviewState {
        plan::sync(&self.data_dir()).expect("a plan").review
    }

    /// The text of the last user message the provider was sent on call `i`.
    fn last_user_text(&self, i: usize) -> String {
        self.request(i).iter().rev().find(|m| matches!(m, ChatMessage::User { .. })).and_then(|m| m.content().map(String::from)).expect("a user message")
    }

    /// The messages the provider was sent on call `i`.
    fn request(&self, i: usize) -> Vec<ChatMessage> {
        self.provider.calls.lock().unwrap()[i].0.clone()
    }

    fn last_tool_result(&self, i: usize) -> String {
        self.request(i).iter().rev().find(|m| matches!(m, ChatMessage::Tool { .. })).and_then(|m| m.content().map(String::from)).expect("a tool result")
    }

    async fn stored_result(&self, call: &str) -> String {
        let rows = appv3_db::llm_window_rows(&self.pool, &self.sid, false).await.unwrap();
        rows.iter().find(|r| r.tool_call_id.as_deref() == Some(call)).and_then(|r| r.content.clone()).expect("tool result row")
    }

    fn id8(&self) -> String {
        self.sid.replace('-', "")[24..].to_string()
    }

    fn data_dir(&self) -> PathBuf {
        root().join("data").join("sessions").join(&self.sid)
    }
}

fn write(content: &str) -> String {
    json!({"action": "write", "content": content}).to_string()
}

/// Submit the current plan without changing it.
const SUBMIT: &str = r#"{"submit": true}"#;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn submit_returns_and_the_turn_replies() {
    let h = harness(
        "approve",
        None,
        vec![
            MockProvider::tool_call("c1", "plan", &write("# Fix the bug\n1. Patch it")),
            MockProvider::tool_call("c2", "plan", r#"{"submit": true, "summary": "Ready."}"#),
            MockProvider::text("The plan is ready."),
            MockProvider::text("Implementing step 1."),
        ],
    )
    .await;
    h.send("Plan the fix.").await;

    // The submission returns and the turn replies. No question holds it.
    assert_eq!((h.calls(), h.session.state().as_str()), (3, "idle"));
    assert!(appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().is_none());
    assert_eq!(h.review(), ReviewState::InReview { revision: 1 });
    assert_eq!(h.stored_result("c2").await, plan::submitted_text(1));
    assert!(h.last_tool_result(2).contains("Submitted plan revision 1 for review"), "{}", h.last_tool_result(2));
    let rel = format!(".agents/plans/fix-the-bug-{}.md", h.id8());
    assert_eq!(std::fs::read_to_string(h.ws.join(&rel)).unwrap(), "# Fix the bug\n1. Patch it\n");
    assert_eq!(std::fs::read_to_string(h.ws.join(".agents/plans/.gitignore")).unwrap(), "*\n");
    let status = std::process::Command::new("git").args(["status", "--porcelain"]).current_dir(&h.ws).output().unwrap();
    assert_eq!(String::from_utf8_lossy(&status.stdout), "", "the plan stays out of git");
    assert_eq!(h.last_tool_result(1), format!("Plan saved as revision 1 (2 lines) at {rel}."));

    h.approve().await;
    assert_eq!((h.calls(), h.session.state().as_str()), (4, "idle"));
    assert_eq!(h.stored_result("c2").await, plan::submitted_text(1), "approve does not rewrite the tool row");
    // The approval is call 3; call 2 is the submit reply.
    let approval = h.last_user_text(3);
    assert!(approval.contains(&format!("Approved plan revision 1. Implement the plan in `{rel}` from its first step")), "{approval}");
    assert_eq!(plan::sync(&h.data_dir()).unwrap().approved_revision, Some(1));
    let rows = appv3_db::llm_window_rows(&h.pool, &h.sid, false).await.unwrap();
    let decision = rows.iter().find_map(|r| r.extra_json().and_then(|e| e.get("plan_decision").cloned())).expect("the approval carries its decision");
    assert_eq!(decision, json!({"decision": "approve", "revision": 1}));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn submit_needs_a_plan() {
    let h = harness("code", None, vec![MockProvider::tool_call("c1", "plan", SUBMIT), MockProvider::text("OK.")]).await;
    h.send("Submit.").await;
    assert_eq!((h.calls(), h.session.state().as_str()), (2, "idle"), "a failed submission does not end the turn");
    assert_eq!(h.last_tool_result(1), "Error: There is no plan to submit. Write it first (action \"write\").");
}

/// The turn that submits tells the user the plan is ready, not that it is done.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_submitting_turn_notifies_plan_ready() {
    let mut heard = appv3_agent::broadcaster::broadcaster().tap("desktop_notification");
    let call = json!({"action": "write", "content": "# Ship it\n1. a", "submit": true, "summary": "Two steps."}).to_string();
    let h = harness("plan_ready", None, vec![MockProvider::tool_call("c1", "plan", &call), MockProvider::text("Ready for review.")]).await;
    h.send("Plan it.").await;
    let note = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let n = heard.recv().await.expect("the tap stays open");
            if n["session_id"] == h.sid.as_str() {
                return n;
            }
        }
    })
    .await
    .expect("a notification");
    assert_eq!((note["kind"].as_str(), note["body"].as_str()), (Some("input_needed"), Some("Two steps.")), "{note}");
    assert!(note["title"].as_str().unwrap().starts_with("Plan ready"), "{note}");
    assert!(note["metadata"]["question_id"].is_null(), "don't trigger recovery of a missing question card: {note}");
    assert_eq!(note["ask"], json!({"q": note["notification_id"], "plan": true}));
    while let Ok(next) = heard.try_recv() {
        assert_ne!(next["session_id"], h.sid.as_str(), "a second notification replaces Plan ready: {next}");
    }
    assert_eq!((h.calls(), h.session.state().as_str()), (2, "idle"));
    assert!(appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().is_none());
    assert_eq!(h.review(), ReviewState::InReview { revision: 1 });
}

/// A reply that is not a decision leaves the plan in review, and Approve
/// still applies.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_plain_reply_leaves_the_plan_in_review() {
    let h = harness(
        "plain_reply",
        None,
        vec![
            MockProvider::tool_call("c1", "plan", &json!({"action": "write", "content": "# P\n1. a", "submit": true}).to_string()),
            MockProvider::text("Step 1 patches the parser."),
            MockProvider::text("The parser module."),
            MockProvider::text("Implementing."),
        ],
    )
    .await;
    h.send("Plan it.").await;
    h.send("What does step 1 touch?").await;
    assert_eq!(h.review(), ReviewState::InReview { revision: 1 });
    assert_eq!((h.calls(), h.session.state().as_str()), (3, "idle"));
    let result = h.stored_result("c1").await;
    assert!(result.starts_with("Plan saved as revision 1 ") && result.contains(&plan::submitted_text(1)) && !result.contains("Not approved"), "{result}");
    h.approve().await;
    assert_eq!(plan::sync(&h.data_dir()).unwrap().approved_revision, Some(1));
}

/// A plan in review does not block the session: a scheduled run and a
/// queued report both start, and the plan stays in review.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_scheduled_run_and_a_report_start_while_in_review() {
    let call = json!({"action": "write", "content": "# P\n1. a", "submit": true}).to_string();
    let h = harness(
        "held_review",
        None,
        vec![MockProvider::tool_call("c1", "plan", &call), MockProvider::text("Ready."), MockProvider::text("Nightly done."), MockProvider::text("Saw the report.")],
    )
    .await;
    h.send("Plan it.").await;
    assert_eq!((h.calls(), h.review()), (2, ReviewState::InReview { revision: 1 }));

    let scheduled = UserMessage { content: "nightly check".into(), session_id: h.sid.clone(), origin: "scheduled_task".into(), ..Default::default() };
    h.session.handle_user_message(scheduled).await.expect("a scheduled run starts");
    h.settle().await;
    let report = Some(serde_json::Map::from_iter([("from_agent".to_string(), json!("shell"))]));
    appv3_db::save_queued_user_message(&h.pool, &h.sid, "[Background command 1 succeeded after 3s]", report).await.unwrap();
    assert!(h.session.activate_queued_user_messages(&h.sid).await, "the report starts a turn");
    h.settle().await;
    assert_eq!((h.calls(), h.review()), (4, ReviewState::InReview { revision: 1 }));
    assert!(h.request(3).iter().any(|m| m.content().is_some_and(|c| c.contains("[Background command 1 succeeded"))), "the report's turn did not read it");
}

/// Stop leaves a submitted plan in review.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stop_leaves_the_plan_in_review() {
    let (h, gate) = submitting_turn("stop_review").await;
    appv3_agent::service::interrupt_agent(&h.session, Some(&h.sid)).await;
    gate.notify_one();
    h.settle().await;
    assert_eq!((h.session.state().as_str(), h.review()), ("idle", ReviewState::InReview { revision: 1 }));
    let result = h.stored_result("c1").await;
    assert!(result.contains(&plan::submitted_text(1)) && !result.contains("stopped the review"), "{result}");
}

/// After an approved plan, different work gets its own plan: a `write` over
/// the approved one is refused once, and `new` keeps it and starts afresh.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn different_work_after_approval_starts_a_new_plan() {
    let new_b = json!({"action": "new", "content": "# Feature B\n1. b", "submit": true}).to_string();
    let h = harness(
        "new_plan",
        None,
        vec![
            MockProvider::tool_call("c1", "plan", &json!({"action": "write", "content": "# Feature A\n1. a", "submit": true}).to_string()),
            MockProvider::text("Ready."),
            MockProvider::text("Implemented A."),
            MockProvider::tool_call("c2", "plan", &write("# Feature B\n1. b")),
            MockProvider::tool_call("c3", "plan", &new_b),
            MockProvider::text("Ready B."),
        ],
    )
    .await;
    h.send("Plan feature A.").await;
    h.approve().await;
    let a = format!(".agents/plans/feature-a-{}.md", h.id8());

    h.send("Now plan feature B.").await;
    assert!(h.stored_result("c2").await.contains("For different work, use action \"new\""));
    assert_eq!(h.session.state(), "idle");
    let doc = plan::sync(&h.data_dir()).unwrap();
    assert_eq!(doc.workspace_path(), Some(format!(".agents/plans/feature-b-{}.md", h.id8())));
    assert_eq!((doc.content.as_str(), doc.revision, doc.approved_revision, doc.review), ("# Feature B\n1. b", 1, None, ReviewState::InReview { revision: 1 }));
    assert_eq!(std::fs::read_to_string(h.ws.join(&a)).unwrap(), "# Feature A\n1. a\n", "the approved plan is kept");
}

/// "Approve and keep going": the approval starts a goal from the plan's Done
/// when, the approval's turn is its first, and the next turn is pointed at
/// the plan.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approving_with_keep_going_runs_the_plan_as_a_goal() {
    let content = "# Ship it\n\n## Approach\n1. Build\n2. Test\n\n**Done when:** `bun test` passes.";
    let h = harness(
        "keep_going",
        None,
        vec![
            MockProvider::tool_call("c1", "plan", &json!({"action": "write", "content": content, "submit": true}).to_string()),
            MockProvider::text("Ready."),
            MockProvider::text("Built it."),
            MockProvider::text("Testing next."),
        ],
    )
    .await;
    h.send("Plan the release.").await;

    h.approve_and_keep_going(2).await;
    let g = appv3_db::latest_session_goal(&h.pool, &h.sid).await.unwrap().expect("a goal");
    assert_eq!(g.objective, "`bun test` passes.");
    assert_eq!((g.max_turns, g.turns_used, g.pause_reason.as_deref()), (2, 2, Some("turn_limit")), "the approval's turn was the goal's first: {g:?}");

    // The rules reach the model, then the approval that says the goal runs the plan.
    let first = h.request(2);
    let rules = first.iter().position(|m| m.content().is_some_and(|c| c.contains("<objective>\n`bun test` passes.\n</objective>"))).expect("the rules reach the model");
    let approval = first.iter().rposition(|m| m.content().is_some_and(|c| c.contains("Approved plan revision 1."))).expect("the approval reaches the model");
    assert!(rules <= approval, "the approval follows the rules");
    let text = first[approval].content().unwrap();
    assert!(text.contains("from its first step, in order") && text.contains("keep going until done"), "{text}");
    assert!(!text.contains("todo") && !text.contains("task_board"), "{text}");

    // The next goal turn names the plan file.
    let rows = appv3_db::llm_window_rows(&h.pool, &h.sid, false).await.unwrap();
    let reminder = rows.iter().find(|r| r.extra_json().is_some_and(|e| e.get("goal_turn").is_some())).and_then(|r| r.content.clone()).expect("a goal reminder");
    assert!(reminder.contains(&format!("Follow the plan in `.agents/plans/ship-it-{}.md`.", h.id8())), "{reminder}");
}

/// A goal ends (here: out of turns), then a new plan is approved with keep
/// going. The old goal's `<goal_ended>` note must not read as "stop": it
/// comes before the new `<session_goal>` and says a newer goal replaced it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_keep_going_plan_after_an_ended_goal_starts_work() {
    let a = "# A\n\n## Approach\n1. a\n\n**Done when:** a works.";
    let b = "# B\n\n## Approach\n1. b\n\n**Done when:** b works.";
    let h = harness(
        "keep_going_twice",
        None,
        vec![
            MockProvider::tool_call("c1", "plan", &json!({"action": "write", "content": a, "submit": true}).to_string()),
            MockProvider::text("Plan A is ready."),
            MockProvider::text("Did a."),
            MockProvider::tool_call("c2", "plan", &json!({"action": "new", "content": b, "submit": true}).to_string()),
            MockProvider::text("Plan B is ready."),
            MockProvider::text("Doing b."),
        ],
    )
    .await;
    h.send("Plan A.").await;
    h.approve_and_keep_going(1).await;
    h.send("Plan B.").await;
    assert_eq!(h.review(), ReviewState::InReview { revision: 1 });
    h.approve_and_keep_going(1).await;

    let resumed = h.request(5);
    let approval = resumed.iter().rposition(|m| m.content().is_some_and(|c| c.contains("Approved plan revision 1."))).expect("B's approval");
    let _rules = resumed.iter().rposition(|m| m.content().is_some_and(|c| c.contains("<objective>\nb works.\n</objective>"))).expect("B's rules reach the model");
    for (i, m) in resumed.iter().enumerate() {
        let Some(c) = m.content().filter(|c| c.contains("<goal_ended")) else { continue };
        if i >= approval {
            assert!(!c.contains("Do not continue"), "a stale stop note with the approval: {c}");
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn comments_from_the_chat_send_the_plan_back() {
    let h = harness(
        "changes_code",
        None,
        vec![MockProvider::tool_calls(&[("c1", "plan", &write("# Plan\n1. a\n2. b")), ("c2", "plan", SUBMIT)]), MockProvider::text("Ready."), MockProvider::text("Revising.")],
    )
    .await;
    h.send("Plan it.").await;
    assert_eq!(h.review(), ReviewState::InReview { revision: 1 });

    h.request_changes("Drop step 2.").await;
    assert!(h.last_user_text(2).contains("Drop step 2."));
    assert_eq!(h.review(), ReviewState::ChangesRequested { revision: 1 });
    assert_eq!(h.stored_result("c2").await, plan::submitted_text(1));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn ask_human_in_the_same_response_defers_submit() {
    let ask = json!({"questions": [{"question": "Which database?", "header": "DB"}]}).to_string();
    let h =
        harness("defer", None, vec![MockProvider::tool_call("c1", "plan", &write("# Plan")), MockProvider::tool_calls(&[("c2", "plan", SUBMIT), ("c3", "ask_human", &ask)])]).await;
    h.send("Plan it.").await;
    assert_eq!(h.session.state(), "waiting_input");
    let row = appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().unwrap();
    assert_eq!((row.tool_call_id.as_str(), row.kind()), ("c3", None), "the question is asked");
    assert_eq!(h.stored_result("c2").await, SUBMIT_DEFERRED);
    assert_eq!(h.review(), ReviewState::Drafting);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn one_call_writes_and_submits() {
    let call = json!({"action": "write", "content": "# Ship it\n1. a", "submit": true, "summary": "First draft."}).to_string();
    let h = harness("write_and_submit", None, vec![MockProvider::tool_call("c1", "plan", &call), MockProvider::text("Ready."), MockProvider::text("Implementing.")]).await;
    h.send("Plan it.").await;

    assert_eq!((h.calls(), h.session.state().as_str()), (2, "idle"));
    let rel = format!(".agents/plans/ship-it-{}.md", h.id8());
    assert_eq!(std::fs::read_to_string(h.ws.join(&rel)).unwrap(), "# Ship it\n1. a\n");
    assert_eq!(h.review(), ReviewState::InReview { revision: 1 });
    let saved = format!("Plan saved as revision 1 (2 lines) at {rel}.\n{}", plan::submitted_text(1));
    assert_eq!(h.stored_result("c1").await, saved);
    h.approve().await;
    assert_eq!(h.stored_result("c1").await, saved, "approve does not rewrite the tool row");
}

/// A refused `plan` write with `submit: true` puts no revision up for review.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_write_submits_nothing() {
    let call = json!({"action": "write", "content": "# P\n1. mine", "submit": true}).to_string();
    let h = harness(
        "refused_submit",
        None,
        vec![
            MockProvider::tool_call("c1", "plan", &write("# P\n1. a")),
            MockProvider::tool_call("c2", "user_edit", &json!({"content": "# P\n1. a (user)"}).to_string()),
            MockProvider::tool_call("c3", "plan", &call),
            MockProvider::text("I'll merge their edit."),
        ],
    )
    .await;
    h.send("Plan.").await;

    assert!(h.last_tool_result(3).starts_with("Error: The human edited the plan since you last saw it"), "{}", h.last_tool_result(3));
    assert_eq!((h.calls(), h.session.state().as_str()), (4, "idle"));
    assert_eq!(h.review(), ReviewState::Drafting);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_deferred_submission_still_saves() {
    let ask = json!({"questions": [{"question": "Which database?", "header": "DB"}]}).to_string();
    let call = json!({"action": "write", "content": "# Plan\n1. a", "submit": true}).to_string();
    let h = harness("defer_saves", None, vec![MockProvider::tool_calls(&[("c1", "plan", &call), ("c2", "ask_human", &ask)])]).await;
    h.send("Plan it.").await;

    let row = appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().unwrap();
    assert_eq!((row.tool_call_id.as_str(), row.kind()), ("c2", None));
    assert_eq!(plan::sync(&h.data_dir()).unwrap().content, "# Plan\n1. a");
    let result = h.stored_result("c1").await;
    assert!(result.starts_with(&format!("{SUBMIT_DEFERRED}\nPlan saved as revision 1 ")), "{result}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn merged_submissions_save_in_order_and_the_last_submits() {
    let first = json!({"action": "write", "content": "# Plan\n1. a", "submit": true}).to_string();
    let second = json!({"action": "edit", "edits": [{"old": "1. a", "new": "1. b"}], "submit": true}).to_string();
    let h = harness("merge_saves", None, vec![MockProvider::tool_calls(&[("c1", "plan", &first), ("c2", "plan", &second)]), MockProvider::text("Ready.")]).await;
    h.send("Plan it.").await;

    assert_eq!((h.calls(), h.session.state().as_str()), (2, "idle"));
    assert_eq!(h.review(), ReviewState::InReview { revision: 2 });
    assert_eq!(plan::sync(&h.data_dir()).unwrap().content, "# Plan\n1. b");
    let result = h.stored_result("c1").await;
    assert!(result.starts_with(&format!("{SUBMIT_MERGED}\nPlan saved as revision 1 ")), "{result}");
    assert!(appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().is_none());
    assert!(h.stored_result("c2").await.contains(&plan::submitted_text(2)), "{}", h.stored_result("c2").await);
}

/// The step's other calls run first and are recorded; the turn then replies.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn other_calls_finish_then_the_turn_replies() {
    let submit = json!({"action": "edit", "edits": [{"old": "1. a", "new": "1. b"}], "submit": true}).to_string();
    let edit = json!({"content": "# Plan\n1. a\n2. mine"}).to_string();
    let h = harness(
        "submit_with_others",
        None,
        vec![
            MockProvider::tool_call("c1", "plan", &write("# Plan\n1. a")),
            MockProvider::tool_calls(&[("c2", "plan", &submit), ("c3", "user_edit", &edit)]),
            MockProvider::text("The updated plan is ready."),
        ],
    )
    .await;
    h.send("Plan it.").await;

    assert_eq!((h.calls(), h.session.state().as_str()), (3, "idle"));
    assert_eq!(h.stored_result("c3").await, "edited");
    assert_eq!(plan::sync(&h.data_dir()).unwrap().content, "# Plan\n1. b\n2. mine");
    assert_eq!(h.review(), ReviewState::InReview { revision: 3 });
    let rows = appv3_db::llm_window_rows(&h.pool, &h.sid, false).await.unwrap();
    assert!(rows.iter().any(|r| r.content.as_deref() == Some("The updated plan is ready.")));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn outside_edit_is_announced_once() {
    let h = harness(
        "announce",
        None,
        vec![MockProvider::tool_call("c1", "plan", &write("# Plan\n1. a")), MockProvider::text("Saved."), MockProvider::text("Seen."), MockProvider::text("Again.")],
    )
    .await;
    h.send("Write a plan.").await;
    let doc = plan::sync(&h.data_dir()).unwrap();
    std::fs::write(&doc.path, "# Plan\n1. a\n2. added in my editor\n").unwrap();

    // Consecutive user-side messages reach the model merged, so find the text.
    let notes = |i: usize| -> Vec<String> {
        h.request(i).iter().filter_map(|m| m.content()).flat_map(|c| c.match_indices("<plan_updated ").map(|(at, _)| c[at..].to_string()).collect::<Vec<_>>()).collect()
    };
    h.send("Continue.").await;
    let seen = notes(2);
    assert_eq!(seen.len(), 1, "{seen:?}");
    assert!(
        seen[0].starts_with(&format!("<plan_updated path=\".agents/plans/plan-{}.md\" revision=\"2\">\n# Plan\n1. a\n2. added in my editor\n</plan_updated>", h.id8())),
        "{}",
        seen[0]
    );
    h.send("Continue again.").await;
    assert_eq!(notes(3).len(), 1, "no second note for the same edit");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn write_refuses_once_over_unseen_edits() {
    let h = harness(
        "guard",
        None,
        vec![
            MockProvider::tool_call("c1", "plan", &write("# P\n1. a")),
            MockProvider::tool_call("c2", "user_edit", &json!({"content": "# P\n1. a (user)"}).to_string()),
            MockProvider::tool_call("c3", "plan", &write("# P\n1. mine")),
            MockProvider::tool_call("c4", "plan", &write("# P\n1. mine")),
            MockProvider::text("Done."),
        ],
    )
    .await;
    h.send("Plan.").await;
    let rel = format!(".agents/plans/p-{}.md", h.id8());
    assert_eq!(
        h.last_tool_result(3),
        format!("Error: The human edited the plan since you last saw it (revision 2). Read {rel} and apply your change with action \"edit\", or call write again to replace their version.")
    );
    assert_eq!(h.last_tool_result(4), format!("Plan saved as revision 3 (2 lines) at {rel}."));
    assert_eq!(std::fs::read_to_string(h.ws.join(&rel)).unwrap(), "# P\n1. mine\n");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn chat_workspace_keeps_plan_in_data_dir() {
    let home = root().join("home");
    let h = harness("chat", Some(home.clone()), vec![MockProvider::tool_call("c1", "plan", &write("# Chat plan")), MockProvider::text("Saved.")]).await;
    h.send("Plan.").await;
    let file = h.data_dir().join(plan::PLAN_FILENAME);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "# Chat plan\n");
    assert!(!home.join(".agents").exists());
    let result = h.last_tool_result(1);
    assert!(result.starts_with("Plan saved as revision 1 (1 line) at "), "{result}");
    assert!(result.contains(&h.sid), "{result}");
    assert!(result.ends_with(&format!("{}.", plan::PLAN_FILENAME)), "{result}");
}

/// Hold the reply after the submit result has reached the model.
async fn submitting_turn(name: &str) -> (Harness, Arc<tokio::sync::Notify>) {
    let gate = Arc::new(tokio::sync::Notify::new());
    let call = json!({"action": "write", "content": "# P\n1. a", "submit": true}).to_string();
    let h = harness(name, None, vec![MockProvider::tool_call("c1", "plan", &call), MockProvider::gated(gate.clone(), MockProvider::text("Ready."))]).await;
    h.session.handle_user_message(UserMessage { content: "Plan it.".into(), session_id: h.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while h.calls() < 2 {
            tokio::task::yield_now().await;
        }
    })
    .await
    .expect("submitted while the reply is gated");
    assert!(h.session.is_busy());
    assert_eq!(h.review(), ReviewState::InReview { revision: 1 });
    (h, gate)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn approve_while_busy_is_refused() {
    let (h, gate) = submitting_turn("busy_approve").await;
    let err = h.session.approve_plan(&h.sid, 1, None).await.unwrap_err();
    assert!(matches!(err, plan::decision::ApproveError::Busy));
    assert_eq!(err.to_string(), "The agent is working. Approve once its turn ends.");
    assert_eq!(h.review(), ReviewState::InReview { revision: 1 });
    gate.notify_one();
    h.settle().await;
    assert_eq!(plan::sync(&h.data_dir()).unwrap().approved_revision, None);
}
