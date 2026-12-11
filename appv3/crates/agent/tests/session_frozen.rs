//! A turn stores what its session froze (`appv3_agent::session_frozen`)
//! and the next turn after a restart sends it again.

use crate::common;

use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::session_frozen::{forget, get_or_freeze};
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use std::sync::Arc;
use std::time::Duration;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restart_keeps_what_the_session_froze() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let project = tmp.path().join("project");
    std::fs::create_dir_all(&project).unwrap();
    let workspace = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let mock = Arc::new(MockProvider::new(vec![MockProvider::text("A1."), MockProvider::text("A2."), MockProvider::text("A3.")]));
    let live = || {
        let provider: Arc<dyn LlmProvider> = mock.clone();
        let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
        let agent = loader::rebuild_agent_from_disk(&appv3_core::settings::settings().runtime_settings_path(), &factory).unwrap();
        AgentSession::new(agent, None, Some(workspace.clone()), pool.clone(), factory, None)
    };
    let send = |s: Arc<AgentSession>, sid: String, text: &'static str| async move {
        s.handle_user_message(UserMessage { content: text.into(), session_id: sid, origin: "user".into(), ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), s.wait_turn_finished()).await.expect("turn finishes");
    };
    let sid = uuid::Uuid::now_v7().to_string();

    send(live(), sid.clone(), "one").await;
    // Something the session froze while it ran, as a tool description does.
    assert_eq!(get_or_freeze(Some(&sid), "probe", || "first".into()), "first");
    send(live(), sid.clone(), "two").await;
    let stored = appv3_db::session_frozen_prompt(&pool, &sid).await.unwrap().expect("stored with the session");
    assert!(stored.contains("\"probe\":\"first\""), "{stored}");

    forget(&sid);
    send(live(), sid.clone(), "three").await;
    assert_eq!(get_or_freeze(Some(&sid), "probe", || "second".into()), "first", "the next turn after a restart reads the stored text");
}
