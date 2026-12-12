//! The global `AGENTS.md` reaches a session as one hidden
//! `<global_instructions>` note in its history, never in the system prompt
//! (`appv3_agent::global_note`): written once, it holds across an edit to
//! the file and a restart, and the next session reads the edit.

use crate::common;

use appv3_agent::delegation::engine::{self, Job};
use appv3_agent::global_note::{self, GLOBAL_INSTRUCTIONS_KEY};
use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

/// Throw-away roots with a project folder; returns the workspace and the
/// global `AGENTS.md` path.
fn roots(tmp: &Path) -> (String, std::path::PathBuf) {
    common::setup_roots(tmp);
    let project = tmp.join("project");
    std::fs::create_dir_all(&project).unwrap();
    let global = tmp.join("home/.agents/AGENTS.md");
    std::fs::create_dir_all(global.parent().unwrap()).unwrap();
    (appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap(), global)
}

async fn global_notes(pool: &appv3_db::DbPool, sid: &str) -> Vec<String> {
    let rows = appv3_db::llm_window_rows(pool, sid, true).await.unwrap();
    rows.into_iter().filter(|r| r.extra_json().is_some_and(|e| e.get(GLOBAL_INSTRUCTIONS_KEY).is_some())).filter_map(|r| r.content).collect()
}

fn live(pool: &appv3_db::DbPool, workspace: &str, mock: &Arc<MockProvider>) -> Arc<AgentSession> {
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    let md = appv3_core::settings::settings().runtime_settings_path();
    let agent = loader::rebuild_agent_from_disk(&md, &factory).unwrap();
    AgentSession::new(agent, None, Some(workspace.to_string()), pool.clone(), factory, None)
}

async fn send(live: &AgentSession, sid: &str, content: &str) {
    live.handle_user_message(UserMessage { content: content.into(), session_id: sid.into(), origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), live.wait_turn_finished()).await.expect("turn finishes");
}

fn sent(mock: &MockProvider) -> Vec<Vec<(String, String)>> {
    mock.calls.lock().unwrap().iter().map(|(messages, _, _)| messages.iter().map(|m| (m.role().to_string(), m.content().unwrap_or_default().to_string())).collect()).collect()
}

/// Said once, before the first message, without a path; an edit to the
/// file and a restart leave the session's requests growing only, and a
/// new session reads the edited file.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_global_instructions_are_a_note_written_once_per_session() {
    let tmp = tempfile::tempdir().unwrap();
    let (workspace, global) = roots(tmp.path());
    std::fs::write(&global, "Write plain prose.\n").unwrap();
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    let mock = Arc::new(MockProvider::new((1..=4).map(|i| MockProvider::text(&format!("A{i}."))).collect()));

    let first = live(&pool, &workspace, &mock);
    send(&first, &sid, "one").await;
    std::fs::write(&global, "Write in French.\n").unwrap();
    send(&first, &sid, "two").await;
    drop(first);
    let restarted = live(&pool, &workspace, &mock);
    send(&restarted, &sid, "three").await;
    assert_eq!(global_notes(&pool, &sid).await, [global_note::text("Write plain prose.")]);

    let sent = sent(&mock);
    for pair in sent.windows(2) {
        let (before, after) = (&pair[0], &pair[1]);
        assert_eq!(&after[..before.len()], &before[..], "a request must start with the one before it, unchanged:\nbefore: {before:#?}\nafter: {after:#?}");
    }
    let system = &sent[0][0].1;
    assert!(!system.contains("plain prose") && !system.contains("Global Instructions"), "not in the system prompt:\n{system}");
    let all: String = sent[2][1..].iter().map(|(_, c)| c.as_str()).collect::<Vec<_>>().join("\n---\n");
    assert!(!all.contains(&global.display().to_string()) && !all.contains("French"), "{all}");
    assert!(all.find("<global_instructions>").unwrap() < all.find("one").unwrap(), "{all}");

    let next = uuid::Uuid::now_v7().to_string();
    send(&live(&pool, &workspace, &mock), &next, "four").await;
    assert_eq!(global_notes(&pool, &next).await, [global_note::text("Write in French.")], "the next session reads the edit");
}

/// A fork holds its sender's note, copied with the conversation; a fresh
/// copy is given its own. Without the file there is none.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copies_get_one_global_note_each_and_no_file_means_none() {
    let tmp = tempfile::tempdir().unwrap();
    let (workspace, global) = roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let lead = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(lead), workspace: workspace.clone(), ..Default::default() }).await.unwrap();
    let lead = lead.to_string();
    assert!(!global_note::ensure(&pool, &lead).await.unwrap(), "no file, no note");
    std::fs::write(&global, "Rule.").unwrap();
    assert!(global_note::ensure(&pool, &lead).await.unwrap());
    assert!(!global_note::ensure(&pool, &lead).await.unwrap(), "said once");
    appv3_db::save_message(&pool, &lead, appv3_db::NewMessage::user("map the code")).await.unwrap();

    let (fork, _, _) = engine::create_session(&pool, &lead, &workspace, false, true, Job::Full).await.unwrap();
    let (fresh, _, _) = engine::create_session(&pool, &lead, &workspace, false, false, Job::Full).await.unwrap();
    for sid in [&lead, &fork, &fresh] {
        assert_eq!(global_notes(&pool, sid).await, [global_note::text("Rule.")], "{sid}");
    }
}
