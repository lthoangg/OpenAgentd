//! A lead whose context is summarised while a delegate still works is told
//! so by the runtime. The summary holds what the agent wrote down; only the
//! runtime knows what has not come back, and without the note a lead handed
//! the work out again or listed its team to find out.

use crate::common;

use appv3_providers::mock::MockProvider;
use serde_json::json;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::lead::{set_threshold, start_lead, start_lead_in, wire, Lead};
use common::wait_until;

/// A lead whose first turn has ended; its copies run on `member`.
async fn lead_after_its_first_turn(root: &Path, member: Arc<MockProvider>) -> Lead {
    common::setup_roots(root);
    let lead = start_lead(root, common::CopyRouter::factory(Arc::new(MockProvider::new(vec![MockProvider::text("delegated")])), member)).await;
    lead.say("build it").await;
    lead
}

async fn compact(lead: &Lead) {
    lead.session.handle_compact(&lead.sid, Some(&lead.ws)).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), lead.session.wait_turn_finished()).await.expect("compaction finishes");
}

/// `(content, kind, extra, seq)` of the lead's rows whose content starts with `prefix`, or of its summaries.
async fn rows(lead: &Lead, prefix: Option<&str>) -> Vec<(String, String, Option<String>, i64)> {
    let sql = match prefix {
        Some(_) => "SELECT content, kind, extra, seq FROM session_messages WHERE session_id = ? AND content LIKE ? ORDER BY seq",
        None => "SELECT content, kind, extra, seq FROM session_messages WHERE session_id = ? AND kind = 'summary' AND ? IS NOT NULL ORDER BY seq",
    };
    sqlx::query_as(sql).bind(appv3_db::codec::db_id(&lead.sid)).bind(format!("{}%", prefix.unwrap_or(""))).fetch_all(&lead.pool).await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lead_summarised_while_a_delegate_works_is_told_who_still_works_for_it() {
    let tmp = tempfile::tempdir().unwrap();
    let member = Arc::new(MockProvider::new(vec![MockProvider::hang()]));
    let lead = lead_after_its_first_turn(tmp.path(), member.clone()).await;
    let started = lead.team(json!({"message": "Port the parser to the new API.\nKeep the tests green."})).await;
    assert!(started.starts_with("agent#1 started"), "{started}");
    wait_until("the member to start", || !member.calls.lock().unwrap().is_empty()).await;

    compact(&lead).await;

    let summaries = rows(&lead, None).await;
    assert_eq!(summaries.len(), 1, "the lead was summarised once");
    let notes = rows(&lead, Some("<delegated_work>")).await;
    assert_eq!(notes.len(), 1, "one note names what is still out: {notes:?}");
    let (content, kind, extra, seq) = &notes[0];
    let extra: serde_json::Value = serde_json::from_str(extra.as_deref().unwrap_or("{}")).unwrap();
    assert_eq!((kind.as_str(), &extra["hidden_from_user"], &extra["delegated_work"]), ("note", &serde_json::json!(true), &serde_json::json!(true)));
    assert!(*seq > summaries[0].3, "the note is read after the summary");
    let child = appv3_db::get_delegation_by_handle(&lead.pool, &lead.sid, "agent#1").await.unwrap().expect("a link").session_id;
    let line = format!("\n- agent#1 in 'project' ({}), session {}, report owed: Port the parser to the new API.\n", lead.ws, appv3_db::codec::api_uuid(&child));
    assert!(content.contains(&line), "{content}");
    assert!(!content.contains("Keep the tests green"), "only the first line of the task: {content}");
    assert!(content.ends_with("Do not hand this work out again or do it yourself.\n</delegated_work>"), "{content}");

    lead.team(json!({"action": "stop", "target": "agent#1"})).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lead_with_nothing_out_gets_no_note() {
    let tmp = tempfile::tempdir().unwrap();
    let member = Arc::new(MockProvider::new(vec![MockProvider::text("REPORT")]));
    let lead = lead_after_its_first_turn(tmp.path(), member).await;

    compact(&lead).await;

    assert_eq!(rows(&lead, None).await.len(), 1, "the lead was summarised once");
    assert!(rows(&lead, Some("<delegated_work>")).await.is_empty());
}

/// The note is written once, in the middle of a turn that goes on in memory.
/// The next turn reads the session back from the database: unless the note
/// is stored where it sits in memory, that turn's request no longer starts
/// with the requests before it, and the prompt cache misses.
async fn the_next_turn_extends_the_request_after_a_mid_turn_summary(chat: bool) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
    set_threshold(1_000_000);
    let member = Arc::new(MockProvider::new(vec![MockProvider::hang()]));
    let todo = serde_json::json!({ "actions": [{ "action": "read" }] }).to_string();
    let lead_mock = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("call_1", "todo", &todo),
        MockProvider::text("Delegated."),
        MockProvider::text("Answer one."),
        MockProvider::text("Answer two."),
        MockProvider::text("SUMMARY-OF-THE-SESSION"),
        MockProvider::text("Still waiting."),
        MockProvider::text("Next answer."),
    ]));
    let dir = if chat { appv3_core::settings::settings().chat_workspace_root() } else { root.join("project") };
    let lead = start_lead_in(root, dir, common::CopyRouter::factory(lead_mock.clone(), member.clone()), Default::default()).await;
    assert_eq!(appv3_core::settings::settings().workspace_mode(Some(Path::new(&lead.ws))), if chat { "chat" } else { "coding" });

    lead.say("build it").await;
    lead.team(json!({"message": "Port the parser."})).await;
    wait_until("the member to start", || !member.calls.lock().unwrap().is_empty()).await;
    // Enough replies that chat mode keeps its last three after the summary.
    lead.say("one").await;
    lead.say("two").await;
    // The mock reports 10 prompt tokens per call: the next turn summarises before its first answer.
    set_threshold(5);
    lead.say("how is it going?").await;
    set_threshold(1_000_000);
    lead.say("and now?").await;

    let (after_summary, next) = {
        let calls = lead_mock.calls.lock().unwrap();
        assert_eq!(calls.len(), 7, "tool call, three answers, summary, answer, next answer");
        (wire(&calls[5].0), wire(&calls[6].0))
    };
    assert!(after_summary.iter().any(|m| m.contains("SUMMARY-OF-THE-SESSION")) && after_summary.iter().any(|m| m.contains("<delegated_work>")), "{after_summary:#?}");
    // Chat mode keeps its last replies after the summary; coding keeps none.
    assert_eq!(after_summary.iter().any(|m| m.ends_with(": Answer two.")), chat, "{after_summary:#?}");
    assert_eq!(next[..after_summary.len().min(next.len())], after_summary[..], "the next turn does not start with the request before it");
    lead.team(json!({"action": "stop", "target": "agent#1"})).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_coding_leads_next_turn_keeps_the_prompt_cache_after_the_note() {
    the_next_turn_extends_the_request_after_a_mid_turn_summary(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_chat_leads_next_turn_keeps_the_prompt_cache_after_the_note() {
    the_next_turn_extends_the_request_after_a_mid_turn_summary(true).await;
}
