//! A session without a plan keeps its open task board through compaction as
//! a `<task_board>` note after the summary. The note is written once, in the
//! middle of a turn that goes on in memory; the next turn reads the session
//! back from the database. Unless the note is stored where it sits in memory,
//! with the same text, that turn's request no longer starts with the requests
//! before it and the prompt cache misses.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::session::UserMessage;
use appv3_providers::mock::MockProvider;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

fn set_threshold(tokens: i64) {
    let mut cfg = appv3_core::runtime_settings::load_runtime_settings().unwrap();
    cfg.summarization.prompt_token_threshold = Some(tokens);
    appv3_core::runtime_settings::save_runtime_settings(&cfg).unwrap();
}

/// The messages of a request as `role: text`, for comparing prefixes.
fn wire(messages: &[appv3_providers::ChatMessage]) -> Vec<String> {
    messages.iter().map(|m| format!("{:?}: {}", std::mem::discriminant(m), m.content().unwrap_or_default())).collect()
}

async fn the_next_turn_extends_the_request_after_the_board_note(chat: bool) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots(root);
    set_threshold(1_000_000);
    let create = serde_json::json!({ "actions": [
        { "action": "create", "content": "Fix the parser", "status": "in_progress" },
        { "action": "create", "content": "Add the test" },
    ] })
    .to_string();
    let lead_mock = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("call_1", "todo", &create),
        MockProvider::text("Planned."),
        MockProvider::text("Answer one."),
        MockProvider::text("Answer two."),
        MockProvider::text("SUMMARY-OF-THE-SESSION"),
        MockProvider::text("Still fixing."),
        MockProvider::text("Next answer."),
    ]));
    let unused = Arc::new(MockProvider::new(vec![]));
    let factory: ProviderFactory = common::CopyRouter::factory(lead_mock.clone(), unused);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory);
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

    say("fix the parser").await;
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
    let board = "<task_board>\n[task_1] [in_progress] Fix the parser\n[task_2] [pending] Add the test\n</task_board>";
    let summary_at = after_summary.iter().position(|m| m.contains("SUMMARY-OF-THE-SESSION")).unwrap_or_else(|| panic!("{after_summary:#?}"));
    let note_at = after_summary.iter().position(|m| m.contains(board)).unwrap_or_else(|| panic!("the board is carried: {after_summary:#?}"));
    assert!(note_at >= summary_at, "the note is read with or after the summary: {after_summary:#?}");
    assert_eq!(after_summary.iter().filter(|m| m.contains("<task_board>")).count(), 1, "{after_summary:#?}");
    // Chat mode keeps its last replies after the summary; coding keeps none.
    assert_eq!(after_summary.iter().any(|m| m.ends_with(": Answer two.")), chat, "{after_summary:#?}");
    assert_eq!(next[..after_summary.len().min(next.len())], after_summary[..], "the next turn does not start with the request before it");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_coding_leads_next_turn_keeps_the_prompt_cache_after_the_board_note() {
    the_next_turn_extends_the_request_after_the_board_note(false).await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_chat_leads_next_turn_keeps_the_prompt_cache_after_the_board_note() {
    the_next_turn_extends_the_request_after_the_board_note(true).await;
}
