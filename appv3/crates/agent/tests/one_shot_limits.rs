//! `agentd run --final-check` reaches the model through the lead's session:
//! the lead gets the note, another session in the same process does not, and
//! a delegate never does, even when someone sets limits on its session.

use crate::common;

use appv3_agent::agent::limits::OneShotLimits;
use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::Agent;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::LlmProvider;
use std::sync::Arc;

/// Runs one turn of a session (a delegate when `delegate` is set) whose limits
/// are `limits`, and returns how many final-check notes the model was sent in all.
async fn notes_sent(delegate: bool, limits: Option<Arc<OneShotLimits>>, replies: Vec<MockTurn>) -> usize {
    let root = tempfile::tempdir().unwrap();
    common::setup_roots(root.path());
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("project");
    std::fs::create_dir_all(&ws).unwrap();
    let parent = if delegate {
        let id = uuid::Uuid::now_v7();
        appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
        Some(id.to_string())
    } else {
        None
    };
    let provider = Arc::new(MockProvider::new(replies));
    let as_dyn: Arc<dyn LlmProvider> = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(as_dyn.clone()));
    let agent = Agent::new(provider.clone(), "code", "You are a test agent.", vec![], Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool, factory, parent);
    session.set_one_shot_limits(limits);
    let sid = uuid::Uuid::now_v7().to_string();
    session.handle_user_message(UserMessage { content: "Fix the build.".into(), session_id: sid, origin: "user".into(), ..Default::default() }).await.unwrap();
    session.wait_turn_finished().await;

    let calls = provider.calls.lock().unwrap();
    let is_note = |m: &&appv3_providers::ChatMessage| format!("{m:?}").contains("hidden_from_user") && format!("{m:?}").contains("final_check");
    // Each call is sent the whole history: the note counts once, in the call that follows it.
    calls.iter().map(|(messages, _, _)| messages.iter().filter(is_note).count()).max().unwrap_or(0)
}

fn two_answers() -> Vec<MockTurn> {
    vec![MockProvider::text("Done."), MockProvider::text("Checked, done.")]
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_lead_session_that_was_given_limits_gets_the_final_check() {
    let lead = notes_sent(false, OneShotLimits::new(None, true), two_answers()).await;
    assert_eq!(lead, 1, "the check is added before the second call");

    let other = notes_sent(false, None, vec![MockProvider::text("Done.")]).await;
    assert_eq!(other, 0, "a session without limits is asked nothing");

    let delegate = notes_sent(true, OneShotLimits::new(None, true), vec![MockProvider::text("Done.")]).await;
    assert_eq!(delegate, 0, "a delegate is never checked");
}
