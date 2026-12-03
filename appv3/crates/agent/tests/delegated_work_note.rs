//! A lead whose context is summarised while a subagent still works is told
//! so by the runtime. The summary holds what the agent wrote down; only the
//! runtime knows what has not come back, and without the note a lead handed
//! the work out again or listed its subagents to find out.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{manager, subagents};
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::wait_until;

struct Lead {
    pool: appv3_db::DbPool,
    factory: ProviderFactory,
    ws: String,
    sid: String,
    session: Arc<AgentSession>,
}

/// A lead whose first turn has ended, and a `worker` profile on `member`.
async fn lead_after_its_first_turn(root: &Path, member: Arc<MockProvider>) -> Lead {
    common::setup_roots(root);
    let agents = appv3_core::settings::settings().agents_dir.clone();
    std::fs::write(agents.join("worker.md"), "---\nname: worker\nrole: member\ndescription: Edits.\nmodel: mock:member\ntools:\n  - read\n---\nYou edit.\n").unwrap();
    let (m, l): (Arc<dyn LlmProvider>, Arc<dyn LlmProvider>) = (member, Arc::new(MockProvider::new(vec![MockProvider::text("delegated")])));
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
    Lead { pool, factory, ws, sid, session }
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
async fn a_lead_summarised_while_a_subagent_works_is_told_who_still_works_for_it() {
    let tmp = tempfile::tempdir().unwrap();
    let member = Arc::new(MockProvider::new(vec![MockProvider::hang()]));
    let lead = lead_after_its_first_turn(tmp.path(), member.clone()).await;
    subagents::spawn_subagent(&lead.sid, "worker", "Port the parser to the new API.\nKeep the tests green.", &lead.ws, &lead.pool, &lead.factory).await.expect("member spawned");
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
    assert!(content.contains("\n- worker#1, working for ") && content.contains(": Port the parser to the new API.\n"), "{content}");
    assert!(!content.contains("Keep the tests green"), "only the first line of the task: {content}");
    assert!(content.ends_with("Do not hand this work out again or do it yourself.\n</delegated_work>"), "{content}");

    subagents::stop_subagent(&lead.sid, "worker#1", &lead.pool).await.unwrap();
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

fn set_threshold(tokens: i64) {
    let mut cfg = appv3_core::runtime_settings::load_runtime_settings().unwrap();
    cfg.summarization.prompt_token_threshold = Some(tokens);
    appv3_core::runtime_settings::save_runtime_settings(&cfg).unwrap();
}

/// The messages of a request as `role: text`, for comparing prefixes.
fn wire(messages: &[appv3_providers::ChatMessage]) -> Vec<String> {
    messages.iter().map(|m| format!("{:?}: {}", std::mem::discriminant(m), m.content().unwrap_or_default())).collect()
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
    let agents = appv3_core::settings::settings().agents_dir.clone();
    std::fs::write(agents.join("worker.md"), "---\nname: worker\nrole: member\ndescription: Edits.\nmodel: mock:member\ntools:\n  - read\n---\nYou edit.\n").unwrap();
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
    let (m, l): (Arc<dyn LlmProvider>, Arc<dyn LlmProvider>) = (member.clone(), lead_mock.clone());
    let factory: ProviderFactory = Arc::new(move |model, _| Ok(if model.is_some_and(|m| m.ends_with("member")) { m.clone() } else { l.clone() }));
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory.clone());
    let dir = if chat { appv3_core::settings::settings().chat_workspace_root() } else { root.join("project") };
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    assert_eq!(appv3_core::settings::settings().workspace_mode(Some(Path::new(&ws))), if chat { "chat" } else { "coding" });
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), ..Default::default() }).await.unwrap();
    let session = manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
    let say = async |text: &str| {
        session.handle_user_message(UserMessage { content: text.into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), session.wait_turn_finished()).await.expect("turn finishes");
    };

    say("build it").await;
    subagents::spawn_subagent(&sid, "worker", "Port the parser.", &ws, &pool, &factory).await.expect("member spawned");
    wait_until("the member to start", || !member.calls.lock().unwrap().is_empty()).await;
    // Enough replies that chat mode keeps its last three after the summary.
    say("one").await;
    say("two").await;
    // The mock reports 10 prompt tokens per call: the next turn summarises before its first answer.
    set_threshold(5);
    say("how is it going?").await;
    set_threshold(1_000_000);
    say("and now?").await;

    let (after_summary, next) = {
        let calls = lead_mock.calls.lock().unwrap();
        assert_eq!(calls.len(), 7, "tool call, three answers, summary, answer, next answer");
        (wire(&calls[5].0), wire(&calls[6].0))
    };
    assert!(after_summary.iter().any(|m| m.contains("SUMMARY-OF-THE-SESSION")) && after_summary.iter().any(|m| m.contains("<delegated_work>")), "{after_summary:#?}");
    // Chat mode keeps its last replies after the summary; coding keeps none.
    assert_eq!(after_summary.iter().any(|m| m.ends_with(": Answer two.")), chat, "{after_summary:#?}");
    assert_eq!(next[..after_summary.len().min(next.len())], after_summary[..], "the next turn does not start with the request before it");
    subagents::stop_subagent(&sid, "worker#1", &pool).await.unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_coding_leads_next_turn_keeps_the_prompt_cache_after_the_note() {
    the_next_turn_extends_the_request_after_a_mid_turn_summary(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_chat_leads_next_turn_keeps_the_prompt_cache_after_the_note() {
    the_next_turn_extends_the_request_after_a_mid_turn_summary(true).await;
}
