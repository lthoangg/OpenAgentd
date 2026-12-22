//! Quitting ends every session at once and inside the few seconds the shells
//! give the server before they kill it, even when each turn is stuck. The
//! manager is process-wide, so this file has one test.

use crate::common;

use appv3_agent::hooks::{Hook, RunContext};
use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::session::UserMessage;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{LlmProvider, ToolCall};
use std::sync::Arc;
use std::time::{Duration, Instant};

const SESSIONS: usize = 5;
/// `agentd server stop` and the desktop app kill the server after 5 s; the
/// other modules stop in what is left.
const LIMIT: Duration = Duration::from_secs(4);

/// Hangs where the agent loop awaits it after a stop.
struct HangsOnCancel;

#[async_trait::async_trait]
impl Hook for HangsOnCancel {
    async fn on_tool_cancelled(&self, _ctx: &RunContext, _tc: &ToolCall, _result: &str, _duration_ms: Option<f64>) {
        std::future::pending::<()>().await
    }
}

fn reply_that_waits(root: &std::path::Path) -> MockTurn {
    let command = common::wait_for_file(&root.join("never"), "done");
    let mut reply = MockProvider::tool_call("call_1", "shell", &serde_json::json!({"command": command}).to_string());
    if let MockTurn::Chunks(chunks) = &mut reply {
        chunks[0].choices[0].delta.content = Some("Building now.".into());
    }
    reply
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stuck_sessions_stop_side_by_side_and_keep_what_they_said() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new((0..SESSIONS).map(|_| reply_that_waits(root)).collect()));
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    manager::init(pool.clone(), factory);
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();

    let mut sids = vec![];
    for _ in 0..SESSIONS {
        let sid = uuid::Uuid::now_v7().to_string();
        let session = manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
        session.push_test_hook(Arc::new(HangsOnCancel));
        let message = UserMessage { content: "build".into(), session_id: sid.clone(), workspace: Some(ws.clone()), origin: "user".into(), ..Default::default() };
        session.handle_user_message(message).await.unwrap();
        sids.push(sid);
    }
    for sid in &sids {
        common::wait_until("the command to run", || appv3_agent::store().live_turn(sid).is_some_and(|t| t.tool.is_some())).await;
    }

    let began = Instant::now();
    manager::stop().await;
    let took = began.elapsed();
    assert!(took < LIMIT, "{SESSIONS} stuck sessions took {took:?} to stop");

    let marked: Vec<String> = appv3_db::list_inflight_turns(&pool).await.unwrap().into_iter().map(|r| appv3_db::codec::api_uuid(&r.session_id)).collect();
    for sid in &sids {
        let rows = appv3_db::llm_window_rows(&pool, sid, false).await.unwrap();
        assert!(rows.iter().any(|r| r.role == "assistant" && r.content.as_deref() == Some("Building now.")), "a session lost its reply");
        assert!(rows.iter().all(|r| r.role != "tool"), "the next start says the call was cut off by a restart");
        assert!(marked.contains(sid), "the next start would not continue {sid}");
    }
}
