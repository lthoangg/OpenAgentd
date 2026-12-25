//! Delegated sessions compact their context like any other: past the
//! prompt-token threshold mid-turn, and when idle if
//! `summarization.idle_compaction` is on. A delegate's task brief survives a
//! summary verbatim, and an idle compaction is not a report to the sender.

use crate::common;

use appv3_agent::manager;
use appv3_core::runtime_settings::{load_runtime_settings, save_runtime_settings};
use appv3_providers::mock::MockProvider;
use appv3_providers::ChatMessage;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::lead::Lead;
use common::{wait_until, wait_until_async};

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

async fn start_lead(root: &Path, member: Arc<MockProvider>, lead: Arc<MockProvider>) -> Lead {
    common::lead::start_lead(root, common::CopyRouter::factory(lead, member)).await
}

/// The sender hands `message` to a new copy of itself; returns the delegate's session id.
async fn delegate(team: &Lead, message: &str) -> String {
    let out = team.team(serde_json::json!({"message": message})).await;
    assert!(out.starts_with("agent#1 started"), "{out}");
    team.delegate_sid("agent#1").await
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_member_past_the_threshold_summarizes_and_keeps_its_brief() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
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

    let member_sid = delegate(&team, "BRIEF-BUILD-THE-APP").await;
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
    common::setup_roots(root);
    // 10 tokens stay far under the 1000-token trigger, but reach 1% of it.
    configure(1000, true);
    let release = root.join("release");
    let build = serde_json::json!({ "command": common::wait_for_file(&release, "built") }).to_string();
    let member =
        Arc::new(MockProvider::new(vec![MockProvider::tool_call("call_1", "shell", &build), MockProvider::text("REPORT-OF-THE-TASK"), MockProvider::text("MEMBER-IDLE-SUMMARY")]));
    let lead = Arc::new(MockProvider::new(vec![]));
    let team = start_lead(root, member.clone(), lead.clone()).await;

    let member_sid = delegate(&team, "run the build").await;
    wait_until("the member's build to start", || !member.calls.lock().unwrap().is_empty()).await;
    let session = manager::find_live_session_serving_session(&member_sid).expect("the delegate is live");
    session.set_idle_compaction_delay(Duration::from_millis(150));
    std::fs::write(&release, "").unwrap();

    let pool = team.pool.clone();
    wait_until_async("the member's idle compaction", async || count_rows(&pool, &member_sid, true, "%MEMBER-IDLE-SUMMARY%").await == 1).await;
    tokio::time::timeout(Duration::from_secs(20), session.wait_turn_finished()).await.expect("compaction turn finishes");
    wait_until_async("the lead to get the report", async || count_rows(&team.pool, &team.sid, false, "%REPORT-OF-THE-TASK%").await == 1).await;

    assert_eq!(count_rows(&team.pool, &team.sid, false, "%REPORT-OF-THE-TASK%").await, 1, "the lead got the report once");
    assert_eq!(count_rows(&team.pool, &team.sid, false, "%MEMBER-IDLE-SUMMARY%").await, 0, "the compaction reached the lead");
    assert_eq!(member.calls.lock().unwrap().len(), 3);
}
