//! Delegated sessions compact their context like any other: past the
//! prompt-token threshold mid-turn, and when idle if
//! `summarization.idle_compaction` is on. A delegate's task brief survives a
//! summary verbatim, and an idle compaction is not a report to the sender.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_core::runtime_settings::{load_runtime_settings, save_runtime_settings};
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::denied::DeniedPaths;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::{wait_until, wait_until_async};

fn setup_roots(root: &Path) {
    common::setup_roots(root);
    let agents = appv3_core::settings::settings().agents_dir.clone();
    std::fs::write(agents.join("worker.md"), "---\nname: worker\nrole: member\ndescription: Runs builds.\nmodel: mock:member\ntools:\n  - shell\n---\nYou run builds.\n").unwrap();
}

/// The mock reports 10 prompt tokens per call.
fn configure(threshold: i64, idle: bool) {
    let mut cfg = load_runtime_settings().unwrap();
    cfg.summarization.prompt_token_threshold = Some(threshold);
    cfg.summarization.idle_compaction = idle;
    cfg.summarization.idle_compaction_percent = Some(1);
    save_runtime_settings(&cfg).unwrap();
}

fn user_texts(messages: &[ChatMessage]) -> Vec<String> {
    messages
        .iter()
        .filter_map(|m| match m {
            ChatMessage::User { content: Some(c), .. } => Some(c.to_string()),
            _ => None,
        })
        .collect()
}

/// Rows of `sid` whose content matches `like`; only summaries with `summary`.
async fn count_rows(pool: &appv3_db::DbPool, sid: &str, summary: bool, like: &str) -> i64 {
    let sql = if summary {
        "SELECT COUNT(*) FROM session_messages WHERE session_id = ? AND kind = 'summary' AND content LIKE ?"
    } else {
        "SELECT COUNT(*) FROM session_messages WHERE session_id = ? AND content LIKE ?"
    };
    sqlx::query_scalar(sql).bind(appv3_db::codec::db_id(sid)).bind(like).fetch_one(pool).await.unwrap()
}

struct Team {
    pool: appv3_db::DbPool,
    ws: String,
    dir: std::path::PathBuf,
    sid: String,
}

async fn start_lead(root: &Path, member: Arc<MockProvider>, lead: Arc<MockProvider>) -> Team {
    let (m, l): (Arc<dyn LlmProvider>, Arc<dyn LlmProvider>) = (member, lead);
    let factory: ProviderFactory = Arc::new(move |model, _| Ok(if model.is_some_and(|m| m.ends_with("member")) { m.clone() } else { l.clone() }));
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory.clone());
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), ..Default::default() }).await.unwrap();
    manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
    Team { pool, ws, dir, sid }
}

impl Team {
    /// The sender hands `message` to a new `worker`; returns the delegate's session id.
    async fn delegate(&self, message: &str) -> String {
        let ctx = ToolContext {
            session_id: Some(self.sid.clone()),
            agent_name: "code".into(),
            tool_call_id: "c1".into(),
            denied: Arc::new(DeniedPaths::new(&self.dir, Some(self.sid.clone()))),
            workspace: Some(self.ws.clone()),
            output: None,
            metadata: Default::default(),
            messages: None,
        };
        let out = TeamTool::new(self.sid.clone(), self.pool.clone()).run(&ctx, serde_json::json!({"profile": "worker", "message": message})).await.expect("team ran");
        assert!(matches!(&out, ToolOutput::Text(t) if t.starts_with("worker#1 started")), "{out:?}");
        let link = appv3_db::get_delegation_by_handle(&self.pool, &self.sid, "worker#1").await.unwrap().expect("a link");
        appv3_db::codec::api_uuid(&link.session_id)
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_member_past_the_threshold_summarizes_and_keeps_its_brief() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    configure(5, false);
    // Call 0 runs a tool (10 tokens >= 5), so the next call summarises first
    // (call 1), then answers (call 2).
    let member = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("call_1", "shell", &serde_json::json!({ "command": "echo hi" }).to_string()),
        MockProvider::text("SUMMARY-OF-THE-WORK"),
        MockProvider::text("REPORT-OF-THE-TASK"),
    ]));
    let lead = Arc::new(MockProvider::new(vec![]));
    let team = start_lead(root, member.clone(), lead.clone()).await;

    let member_sid = team.delegate("BRIEF-BUILD-THE-APP").await;
    wait_until("the lead to read the report", || lead.calls.lock().unwrap().iter().any(|(m, _, _)| user_texts(m).iter().any(|t| t.contains("REPORT-OF-THE-TASK")))).await;

    assert_eq!(count_rows(&team.pool, &member_sid, true, "%SUMMARY-OF-THE-WORK%").await, 1, "the member summarised");
    let calls = member.calls.lock().unwrap();
    assert_eq!(calls.len(), 3, "tool call, summary, answer");
    let after = user_texts(&calls[2].0).join("\n");
    assert!(after.contains("SUMMARY-OF-THE-WORK"), "{after}");
    assert!(after.contains("BRIEF-BUILD-THE-APP"), "the brief was summarised away: {after}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_idle_member_compacts_without_reporting_again() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    // 10 tokens stay far under the 1000-token trigger, but reach 1% of it.
    configure(1000, true);
    let release = root.join("release");
    let build = serde_json::json!({ "command": common::wait_for_file(&release, "built") }).to_string();
    let member =
        Arc::new(MockProvider::new(vec![MockProvider::tool_call("call_1", "shell", &build), MockProvider::text("REPORT-OF-THE-TASK"), MockProvider::text("MEMBER-IDLE-SUMMARY")]));
    let lead = Arc::new(MockProvider::new(vec![]));
    let team = start_lead(root, member.clone(), lead.clone()).await;

    let member_sid = team.delegate("run the build").await;
    wait_until("the member's build to start", || !member.calls.lock().unwrap().is_empty()).await;
    let session = manager::find_live_session_serving_session(&member_sid).expect("the delegate is live");
    session.set_idle_compaction_delay(Duration::from_millis(150));
    std::fs::write(&release, "").unwrap();

    let pool = team.pool.clone();
    wait_until_async("the member's idle compaction", async || count_rows(&pool, &member_sid, true, "%MEMBER-IDLE-SUMMARY%").await == 1).await;
    tokio::time::timeout(Duration::from_secs(20), session.wait_turn_finished()).await.expect("compaction turn finishes");
    tokio::time::sleep(Duration::from_millis(300)).await;

    assert_eq!(count_rows(&team.pool, &team.sid, false, "%REPORT-OF-THE-TASK%").await, 1, "the lead got the report once");
    assert_eq!(count_rows(&team.pool, &team.sid, false, "%MEMBER-IDLE-SUMMARY%").await, 0, "the compaction reached the lead");
    assert_eq!(member.calls.lock().unwrap().len(), 3);
}
