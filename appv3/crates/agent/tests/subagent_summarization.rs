//! Members (subagents) compact their context like the lead does: past the
//! prompt-token threshold mid-turn, and when idle if
//! `summarization.idle_compaction` is on. A member's task brief survives a
//! summary verbatim, and an idle compaction is not a report to the lead.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::UserMessage;
use appv3_agent::{manager, subagents};
use appv3_core::runtime_settings::{load_runtime_settings, save_runtime_settings};
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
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
    factory: ProviderFactory,
    ws: String,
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
    let session = manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
    session.handle_user_message(UserMessage { content: "build it".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), session.wait_turn_finished()).await.expect("lead turn finishes");
    Team { pool, factory, ws, sid }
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
    let lead = Arc::new(MockProvider::new(vec![MockProvider::text("delegated")]));
    let team = start_lead(root, member.clone(), lead.clone()).await;

    subagents::spawn_subagent(&team.sid, "worker", "BRIEF-BUILD-THE-APP", &team.ws, &team.pool, &team.factory).await.expect("member spawned");
    wait_until("the lead to read the report", || lead.calls.lock().unwrap().iter().any(|(m, _, _)| user_texts(m).iter().any(|t| t.contains("REPORT-OF-THE-TASK")))).await;

    let member_sid = subagents::with_instance(&team.sid, "worker#1", |i| i.session_id.clone()).expect("member registered");
    assert_eq!(count_rows(&team.pool, &member_sid, true, "%SUMMARY-OF-THE-WORK%").await, 1, "the member summarised");
    let calls = member.calls.lock().unwrap();
    assert_eq!(calls.len(), 3, "tool call, summary, answer");
    let after = user_texts(&calls[2].0).join("\n");
    assert!(after.contains("SUMMARY-OF-THE-WORK"), "{after}");
    assert!(after.contains("[Task from Lead]: BRIEF-BUILD-THE-APP"), "the brief was summarised away: {after}");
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
    let lead = Arc::new(MockProvider::new(vec![MockProvider::text("delegated")]));
    let team = start_lead(root, member.clone(), lead.clone()).await;

    subagents::spawn_subagent(&team.sid, "worker", "run the build", &team.ws, &team.pool, &team.factory).await.expect("member spawned");
    wait_until("the member's build to start", || !member.calls.lock().unwrap().is_empty()).await;
    let (member_sid, session) = subagents::with_instance(&team.sid, "worker#1", |i| (i.session_id.clone(), i.session.clone())).expect("member registered");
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
