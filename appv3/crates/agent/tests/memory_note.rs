//! Memory reaches a session as one hidden `<openagentd_memory>` note in
//! its history, never in the system prompt (`appv3_agent::memory_note`):
//! the prompt cache holds across turns, page edits and a restart.

use crate::common;

use appv3_agent::delegation::engine::{self, Job};
use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::memory_note::{self, MEMORY_NOTE_KEY};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// Throw-away roots with a project folder; returns its workspace path.
fn roots(tmp: &Path) -> String {
    common::setup_roots(tmp);
    let project = tmp.join("project");
    std::fs::create_dir_all(&project).unwrap();
    appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap()
}

fn memory() -> PathBuf {
    let root = appv3_memory::global_memory_root();
    std::fs::create_dir_all(root.join("projects")).unwrap();
    root
}

async fn memory_notes(pool: &appv3_db::DbPool, sid: &str) -> Vec<String> {
    let rows = appv3_db::llm_window_rows(pool, sid, true).await.unwrap();
    rows.into_iter().filter(|r| r.extra_json().is_some_and(|e| e.get(MEMORY_NOTE_KEY).is_some())).filter_map(|r| r.content).collect()
}

/// A live session on `mock`.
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

/// Each request repeats the one before it byte for byte and only appends:
/// across a turn, an edit to a memory page, and a server restart (a new
/// live session on the same database). Memory is said once, before the
/// first message, and its edit is not sent mid-session.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_request_extends_the_one_before_across_a_memory_edit_and_a_restart() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = roots(tmp.path());
    let root = memory();
    std::fs::write(root.join("preferences.md"), "# User Preferences\n\n- Use Bun, not npm.\n").unwrap();
    std::fs::write(root.join("projects/tv.md"), "# Living-room TV\n\nNordvik TV, GameBox on HDMI 1.\n").unwrap();
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let sid = uuid::Uuid::now_v7().to_string();

    let mock = Arc::new(MockProvider::new(vec![MockProvider::text("A1."), MockProvider::text("A2."), MockProvider::text("A3.")]));
    let first = live(&pool, &workspace, &mock);
    send(&first, &sid, "one").await;
    std::fs::write(root.join("preferences.md"), "# User Preferences\n\n- Use pnpm.\n").unwrap();
    send(&first, &sid, "two").await;
    drop(first);
    let restarted = live(&pool, &workspace, &mock);
    send(&restarted, &sid, "three").await;

    let sent = sent(&mock);
    assert_eq!(sent.len(), 3, "{sent:#?}");
    for pair in sent.windows(2) {
        let (before, after) = (&pair[0], &pair[1]);
        assert_eq!(&after[..before.len()], &before[..], "a request must start with the one before it, unchanged:\nbefore: {before:#?}\nafter: {after:#?}");
    }
    let system = &sent[2][0].1;
    assert!(system.contains("## Memory") && !system.contains("<openagentd_memory>\n") && !system.contains("Use Bun"), "the system prompt holds the rules only");
    let all: String = sent[2][1..].iter().map(|(_, c)| c.as_str()).collect::<Vec<_>>().join("\n---\n");
    assert_eq!(all.matches("<openagentd_memory>").count(), 1, "{all}");
    assert!(all.contains("Use Bun, not npm.") && all.contains("projects/tv.md: Living-room TV") && !all.contains("Use pnpm"), "{all}");
    let (note, one) = (all.find("<openagentd_memory>").unwrap(), all.find("one").unwrap());
    assert!(note < one, "memory comes before the first message: {all}");
    assert_eq!(memory_notes(&pool, &sid).await.len(), 1);
}

/// With nothing in memory there is no note; a page saved later reaches the
/// session's next turn, appended before that turn's message.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_empty_memory_sends_no_note_until_it_holds_something() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = roots(tmp.path());
    let root = memory();
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    let mock = Arc::new(MockProvider::new(vec![MockProvider::text("A1."), MockProvider::text("A2.")]));
    let s = live(&pool, &workspace, &mock);

    send(&s, &sid, "one").await;
    assert!(memory_notes(&pool, &sid).await.is_empty());
    std::fs::write(root.join("user.md"), "# About the user\n\n- Name: Hoang\n").unwrap();
    send(&s, &sid, "two").await;

    let last: String = sent(&mock)[1][1..].iter().map(|(_, c)| c.as_str()).collect::<Vec<_>>().join("\n---\n");
    let (one, note, two) = (last.find("one").unwrap(), last.find("Name: Hoang").expect("the note is sent"), last.rfind("two").unwrap());
    assert!(one < note && note < two, "{last}");
    assert_eq!(memory_notes(&pool, &sid).await.len(), 1);
}

/// A fork holds its sender's note, copied with the conversation; a fresh
/// copy is given its own. Neither gets a second one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copies_get_one_memory_note_each() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = roots(tmp.path());
    std::fs::write(memory().join("preferences.md"), "# User Preferences\n\n- Use Bun.\n").unwrap();
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let lead = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(lead), workspace: workspace.clone(), ..Default::default() }).await.unwrap();
    let lead = lead.to_string();
    appv3_agent::workspace_note::transition(&pool, &lead, appv3_agent::workspace_note::AnnounceEvent::sync(&workspace)).await.unwrap();
    assert!(memory_note::ensure(&pool, &lead, &workspace).await.unwrap());
    assert!(!memory_note::ensure(&pool, &lead, &workspace).await.unwrap(), "said once");
    appv3_db::save_message(&pool, &lead, appv3_db::NewMessage::user("map the code")).await.unwrap();

    let (fork, _, _) = engine::create_session(&pool, &lead, &workspace, false, true, Job::Full).await.unwrap();
    let (fresh, _, _) = engine::create_session(&pool, &lead, &workspace, false, false, Job::Full).await.unwrap();
    for sid in [&lead, &fork, &fresh] {
        let notes = memory_notes(&pool, sid).await;
        assert_eq!(notes.len(), 1, "{sid}: {notes:?}");
        assert!(notes[0].contains("Use Bun."), "{notes:?}");
    }
}

/// A page about a folder (`workspaces:` frontmatter) is in the note in
/// full for a session there, and one list line anywhere else. A move to
/// another folder with pages of its own adds them in a new note; a move to
/// one without adds nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_page_about_a_folder_shows_in_full_there_and_follows_a_move() {
    let tmp = tempfile::tempdir().unwrap();
    let project = roots(tmp.path());
    let (tv_dir, plain_dir) = (tmp.path().join("tv-setup"), tmp.path().join("plain"));
    std::fs::create_dir_all(tv_dir.join("launcher")).unwrap();
    std::fs::create_dir_all(&plain_dir).unwrap();
    let tv = appv3_agent::manager::validate_workspace(&tv_dir.display().to_string(), true).unwrap();
    let plain = appv3_agent::manager::validate_workspace(&plain_dir.display().to_string(), true).unwrap();
    let root = memory();
    std::fs::write(root.join("preferences.md"), "# User Preferences\n\n- Use Bun.\n").unwrap();
    std::fs::write(root.join("projects/tv.md"), format!("---\nworkspaces: [{tv}]\n---\n# Living-room TV\n\nNordvik TV.\n\n- GameBox on HDMI 1.\n")).unwrap();
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let new_session = |ws: String| {
        let pool = pool.clone();
        async move {
            let id = uuid::Uuid::now_v7();
            appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws, ..Default::default() }).await.unwrap();
            id.to_string()
        }
    };

    let there = new_session(tv.clone()).await;
    let below = format!("{tv}/launcher");
    assert!(memory_note::ensure(&pool, &there, &below).await.unwrap());
    let note = &memory_notes(&pool, &there).await[0];
    assert!(note.contains("<page path=\"projects/tv.md\">\n# Living-room TV\n\nNordvik TV.\n\n- GameBox on HDMI 1.\n    </page>"), "{note}");
    assert!(!note.contains("- projects/tv.md:"), "shown in full, not listed too: {note}");

    let elsewhere = new_session(project.clone()).await;
    assert!(memory_note::ensure(&pool, &elsewhere, &project).await.unwrap());
    let note = &memory_notes(&pool, &elsewhere).await[0];
    assert!(note.contains("- projects/tv.md: Living-room TV — Nordvik TV.") && !note.contains("GameBox"), "{note}");

    // Moves: to a folder without pages of its own, nothing; to the TV folder, its page.
    assert!(!memory_note::ensure(&pool, &elsewhere, &plain).await.unwrap());
    assert!(memory_note::ensure(&pool, &elsewhere, &tv).await.unwrap());
    assert!(!memory_note::ensure(&pool, &elsewhere, &tv).await.unwrap(), "said once");
    let notes = memory_notes(&pool, &elsewhere).await;
    assert_eq!(notes.len(), 2, "{notes:?}");
    assert!(
        notes[1].starts_with(&format!("<openagentd_memory>\nMemory pages about `{tv}`, where you work now:\n  <workspace_knowledge>")) && notes[1].contains("GameBox on HDMI 1."),
        "{}",
        notes[1]
    );
}
