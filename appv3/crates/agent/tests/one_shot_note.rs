//! A one-shot run's prompt is followed by a hidden note that tells the agent
//! nobody can reply and the run ends with its turn; an app turn gets none.
//! Later turns of the run (a background command's report) stay unattended.

use crate::common;

use appv3_agent::agent::ONE_SHOT_RUN_EXTRA;
use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::Agent;
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use serde_json::{json, Map};
use std::sync::Arc;

struct Run {
    _root: tempfile::TempDir,
    pool: appv3_db::DbPool,
    session: Arc<AgentSession>,
    sid: String,
}

async fn run(one_shot: bool, replies: Vec<appv3_providers::mock::MockTurn>) -> Run {
    let root = tempfile::tempdir().unwrap();
    common::setup_roots(root.path());
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("project");
    std::fs::create_dir_all(&ws).unwrap();
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(replies));
    let p2 = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let agent = Agent::new(provider, "code", "You are a test agent.", vec![], Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);

    let sid = uuid::Uuid::now_v7().to_string();
    let extra = one_shot.then(|| Map::from_iter([(ONE_SHOT_RUN_EXTRA.to_string(), json!(true))]));
    session.handle_user_message(UserMessage { content: "Fix the build.".into(), session_id: sid.clone(), origin: "user".into(), extra, ..Default::default() }).await.unwrap();
    session.wait_turn_finished().await;
    Run { _root: root, pool, session, sid }
}

async fn notes_after_prompt(one_shot: bool) -> Vec<String> {
    let r = run(one_shot, vec![MockProvider::text("Done.")]).await;
    let rows = common::without_context_notes(appv3_db::llm_window_rows(&r.pool, &r.sid, false).await.unwrap());
    let prompt = rows.iter().position(|r| r.role == "user" && r.content.as_deref() == Some("Fix the build.")).expect("prompt saved");
    rows[prompt + 1..].iter().filter(|r| r.kind == "note").map(|r| r.content.clone().unwrap_or_default()).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_one_shot_prompt_is_told_its_turn_is_the_only_one() {
    let notes = notes_after_prompt(true).await;
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(notes[0].starts_with("<one_shot_run>"), "{notes:?}");
    assert!(notes[0].contains("never end with pending work"), "{notes:?}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_app_prompt_gets_no_one_shot_note() {
    assert_eq!(notes_after_prompt(false).await, Vec::<String>::new());
}

/// A background command's report reaches the session as a queued message;
/// the turn it starts belongs to the same run, so `ask_human` refuses.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_report_turn_in_a_one_shot_run_cannot_ask() {
    let ask = r#"{"questions":[{"question":"Which file?","header":"File"}]}"#;
    let r = run(true, vec![MockProvider::text("Started."), MockProvider::tool_call("ask_1", "ask_human", ask), MockProvider::text("Decided.")]).await;
    appv3_db::save_queued_user_message(&r.pool, &r.sid, "The build finished.", None).await.unwrap();
    assert!(r.session.activate_queued_user_messages(&r.sid).await);
    r.session.wait_turn_finished().await;

    assert!(appv3_db::get_pending_question(&r.pool, &r.sid).await.unwrap().is_none(), "a question opened");
    let rows = appv3_db::llm_window_rows(&r.pool, &r.sid, false).await.unwrap();
    let result = rows.iter().find(|row| row.tool_call_id.as_deref() == Some("ask_1")).expect("ask_human answered");
    assert!(result.content.as_deref().unwrap_or("").contains("this is a one-shot run"), "{:?}", result.content);
}
