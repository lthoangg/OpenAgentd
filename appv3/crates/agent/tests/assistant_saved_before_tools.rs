//! The reply that calls tools is saved before the tools run, so a crash or a
//! kill while one works loses neither its text nor its calls.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{manager, restart_resume, store, Agent};
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use serde_json::Value;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Notify;

/// Prints one line, then works until the test lets it finish.
struct Gated(Arc<Notify>);

#[async_trait::async_trait]
impl Tool for Gated {
    fn name(&self) -> &str {
        "gated"
    }
    async fn run(&self, ctx: &ToolContext, _args: Value) -> ToolResult {
        ctx.output.clone().expect("running tools get an output sink")("working\n".into());
        self.0.notified().await;
        Ok(ToolOutput::text("finished"))
    }
}

struct Running {
    session: Arc<AgentSession>,
    pool: appv3_db::DbPool,
    sid: String,
    ws: String,
    gate: Arc<Notify>,
}

/// A turn whose reply says `Building now.` and calls `gated`, stopped at the
/// point where the tool has printed its first line.
async fn turn_with_a_running_tool(root: &Path) -> Running {
    common::setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();

    let mut reply = MockProvider::tool_call("call_1", "gated", "{}");
    if let appv3_providers::mock::MockTurn::Chunks(chunks) = &mut reply {
        chunks[0].choices[0].delta.content = Some("Building now.".into());
    }
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![reply, MockProvider::text("Built.")]));
    let same = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(same.clone()));
    let gate = Arc::new(Notify::new());
    let agent = Agent::new(provider, "code", "You are a test agent.", vec![Arc::new(Gated(gate.clone()))], Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.clone()), pool.clone(), factory, None);
    let sid = uuid::Uuid::now_v7().to_string();
    let message = UserMessage { content: "build".into(), session_id: sid.clone(), workspace: Some(ws.clone()), origin: "user".into(), ..Default::default() };
    session.handle_user_message(message).await.unwrap();
    let mut sub = store().attach(&sid).expect("turn is streaming");
    tokio::time::timeout(Duration::from_secs(20), async {
        while let Some(ev) = sub.next().await {
            if ev.event == "tool_output_delta" {
                return;
            }
        }
        panic!("the turn ended before its tool ran");
    })
    .await
    .expect("the tool starts");
    Running { session, pool, sid, ws, gate }
}

/// The turn's replies and results: `(role, content)` in transcript order.
async fn replies(pool: &appv3_db::DbPool, sid: &str) -> Vec<(String, String)> {
    let rows = appv3_db::llm_window_rows(pool, sid, false).await.unwrap();
    rows.into_iter().filter(|r| r.role != "user").map(|r| (r.role, r.content.unwrap_or_default())).collect()
}

fn pair(role: &str, content: &str) -> (String, String) {
    (role.into(), content.into())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_reply_is_in_the_transcript_while_its_tool_runs_and_only_once_after() {
    let root = tempfile::tempdir().unwrap();
    let t = turn_with_a_running_tool(root.path()).await;

    assert_eq!(replies(&t.pool, &t.sid).await, [pair("assistant", "Building now.")]);

    // A client that opens the session now is told the call is running, and
    // is not sent the saved text a second time.
    let mut late = store().attach(&t.sid).expect("turn is streaming");
    let mut events = vec![];
    while let Ok(Some(ev)) = tokio::time::timeout(Duration::from_millis(200), late.next()).await {
        events.push(ev.event.clone());
    }
    assert!(events.contains(&"tool_start".to_string()), "{events:?}");
    assert!(!events.contains(&"message".to_string()), "{events:?}");

    t.gate.notify_one();
    tokio::time::timeout(Duration::from_secs(20), t.session.wait_turn_finished()).await.expect("turn finishes");
    assert_eq!(replies(&t.pool, &t.sid).await, [pair("assistant", "Building now."), pair("tool", "finished"), pair("assistant", "Built.")]);
}

/// The database as a killed server leaves it, opened by the next start.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_server_killed_while_a_tool_runs_continues_from_the_saved_reply() {
    let root = tempfile::tempdir().unwrap();
    let t = turn_with_a_running_tool(root.path()).await;
    let left = root.path().join("left.db");
    sqlx::query("VACUUM INTO ?").bind(left.display().to_string()).execute(&t.pool).await.unwrap();
    t.session.stop().await;

    let pool = appv3_db::create_pool(&left).await.unwrap();
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![MockProvider::text("Back at it.")]));
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    manager::init(pool.clone(), factory);
    let report = restart_resume::resume_after_restart(&pool).await;
    assert_eq!(report.continued, std::slice::from_ref(&t.sid));
    let resumed = manager::find_live_session(&t.ws, Some(&t.sid)).expect("loaded again");
    tokio::time::timeout(Duration::from_secs(20), resumed.wait_turn_finished()).await.expect("turn finishes");

    let after = replies(&pool, &t.sid).await;
    assert_eq!(after.iter().map(|(role, _)| role.as_str()).collect::<Vec<_>>(), ["assistant", "tool", "assistant"], "{after:?}");
    assert_eq!((after[0].1.as_str(), after[2].1.as_str()), ("Building now.", "Back at it."));
}
