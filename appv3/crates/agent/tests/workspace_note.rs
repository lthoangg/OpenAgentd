//! The `<workspace>` note on real repositories and a real turn: the system
//! prompt names no workspace, every session is told its own root once,
//! and a member on another checkout, a fork, or a relocated repository is
//! told where it works now (`appv3_agent::workspace_note`).

use crate::common;

use appv3_agent::delegation::engine;
use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::workspace_note::{self, first_note, moved_note, AnnounceEvent, WORKSPACE_NOTE_KEY};
use appv3_agent::worktrees as wt;
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

fn git(dir: &Path, args: &[&str]) {
    let o = std::process::Command::new("git").arg("-C").arg(dir).args(args).output().unwrap();
    assert!(o.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&o.stderr));
}

fn init_repo(dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
    for (k, v) in [("user.name", "t"), ("user.email", "t@t"), ("commit.gpgsign", "false")] {
        git(dir, &["config", k, v]);
    }
    std::fs::write(dir.join("README.md"), "hi\n").unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-qm", "init"]);
}

fn ws(p: &Path) -> String {
    appv3_agent::manager::validate_workspace(&p.display().to_string(), true).unwrap()
}

async fn session(pool: &appv3_db::DbPool, workspace: &str) -> String {
    let id = uuid::Uuid::now_v7();
    appv3_db::create_session(pool, appv3_db::NewSession { id: Some(id), workspace: workspace.into(), ..Default::default() }).await.unwrap();
    id.to_string()
}

/// The contents of the session's workspace notes, oldest first.
async fn notes(pool: &appv3_db::DbPool, sid: &str) -> Vec<String> {
    let rows = appv3_db::llm_window_rows(pool, sid, true).await.unwrap();
    rows.into_iter().filter(|r| r.extra_json().is_some_and(|e| e.get(WORKSPACE_NOTE_KEY).is_some())).filter_map(|r| r.content).collect()
}

/// A member started on a worktree hears its own root, and nothing says
/// another folder is the one in its prompt.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_member_on_a_worktree_is_told_its_own_root() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let app = tmp.path().join("app");
    init_repo(&app);
    let wt_dir = tmp.path().join("app-wt");
    git(&app, &["worktree", "add", "-q", "-b", "feature", wt_dir.to_str().unwrap()]);
    let (app, wt_dir) = (ws(&app), ws(&wt_dir));
    let lead = session(&pool, &app).await;
    workspace_note::transition(&pool, &lead, AnnounceEvent::sync(&app)).await.unwrap();

    let (member, _) = engine::create_session(&pool, &lead, &wt_dir, "build the feature", false, false).await.unwrap();

    let notes = notes(&pool, &member).await;
    assert_eq!(notes, [first_note(&wt_dir, false)], "one note, naming the member's own checkout");
    assert!(!notes[0].contains(&format!("`{app}`")) && !notes[0].contains("system prompt"), "{}", notes[0]);
}

/// A fork copies its sender's conversation, notes included; on a worktree
/// it hears one more note: where it works now, a checkout of the same repo.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_fork_on_a_worktree_is_told_it_moved_to_another_checkout() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let app = tmp.path().join("app");
    init_repo(&app);
    let wt_dir = tmp.path().join("app-wt");
    git(&app, &["worktree", "add", "-q", "-b", "feature", wt_dir.to_str().unwrap()]);
    let (app, wt_dir) = (ws(&app), ws(&wt_dir));
    let lead = session(&pool, &app).await;
    workspace_note::transition(&pool, &lead, AnnounceEvent::sync(&app)).await.unwrap();
    appv3_db::save_message(&pool, &lead, appv3_db::NewMessage::user("map the code")).await.unwrap();

    let (fork, _) = engine::create_session(&pool, &lead, &wt_dir, "try it on a branch", false, true).await.unwrap();

    let notes = notes(&pool, &fork).await;
    assert_eq!(notes, [first_note(&app, false), moved_note(&app, &wt_dir, true, false)]);
    assert!(notes[1].contains("another checkout (git worktree) of the same repository"), "{}", notes[1]);
    assert!(!notes[1].contains("system prompt"), "{}", notes[1]);
}

/// Locate folder moves the session's workspace; its next turn hears the
/// move once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_relocated_repository_is_announced_once() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let old = tmp.path().join("agentd");
    init_repo(&old);
    let old_ws = ws(&old);
    wt::register_workspace(&pool, &old_ws).await.unwrap();
    let sid = session(&pool, &old_ws).await;
    workspace_note::transition(&pool, &sid, AnnounceEvent::sync(&old_ws)).await.unwrap();

    let target = tmp.path().join("openagentd");
    std::fs::rename(&old, &target).unwrap();
    let new_ws = ws(&target);
    wt::relocate_repository(&pool, &old_ws, &new_ws, false).await.unwrap();
    let row = appv3_db::get_session(&pool, &sid).await.unwrap().unwrap();
    assert_eq!(row.workspace, new_ws);

    // What the next turn does first, twice: the second has nothing to say.
    assert!(workspace_note::transition(&pool, &sid, AnnounceEvent::sync(&row.workspace)).await.unwrap());
    assert!(!workspace_note::transition(&pool, &sid, AnnounceEvent::sync(&row.workspace)).await.unwrap());
    assert_eq!(notes(&pool, &sid).await, [first_note(&old_ws, false), moved_note(&old_ws, &new_ws, false, false)]);
}

/// A session from before notes existed: its next real turn sends a system
/// prompt without the path and a conversation that is told it once, after
/// the old messages and before the new one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_existing_session_is_told_on_its_next_turn() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let project = tmp.path().join("project");
    std::fs::create_dir_all(&project).unwrap();
    let root = ws(&project);
    let sid = session(&pool, &root).await;
    appv3_db::save_message(&pool, &sid, appv3_db::NewMessage::user("old question")).await.unwrap();
    appv3_db::save_message(&pool, &sid, appv3_db::NewMessage::assistant(Some("old answer".into()))).await.unwrap();

    let mock = Arc::new(MockProvider::new(vec![MockProvider::text("Done.")]));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    let md = appv3_core::settings::settings().agents_dir.join("code.md");
    let agent = loader::rebuild_agent_from_disk(&md, &factory).unwrap();
    let live = AgentSession::new(agent, None, Some(root.clone()), pool.clone(), factory, None);
    live.handle_user_message(UserMessage { content: "next".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), live.wait_turn_finished()).await.expect("turn finishes");

    let calls = mock.calls.lock().unwrap();
    let (messages, _, _) = calls.first().expect("the model was called");
    let all: Vec<String> = messages.iter().map(|m| m.content().unwrap_or_default().to_string()).collect();
    assert!(matches!(messages[0], ChatMessage::System { .. }) && !all[0].contains(&root), "the system prompt names no workspace");
    let rest = all[1..].join("\n---\n");
    assert_eq!(rest.matches("<workspace>").count(), 1, "{rest}");
    let (old, note, new) = (rest.find("old answer").unwrap(), rest.find(&first_note(&root, false)).unwrap(), rest.find("next").unwrap());
    assert!(old < note && note < new, "{rest}");
}

/// The prompt cache holds: across turns, and across a move to another
/// folder, each request repeats the one before it byte for byte (system
/// prompt included) and only appends. A note never edits what was sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_request_extends_the_one_before_even_after_a_move() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let (first_dir, second_dir) = (tmp.path().join("first"), tmp.path().join("second"));
    std::fs::create_dir_all(&first_dir).unwrap();
    std::fs::create_dir_all(&second_dir).unwrap();
    let (first, second) = (ws(&first_dir), ws(&second_dir));
    let sid = uuid::Uuid::now_v7().to_string();

    let mock = Arc::new(MockProvider::new(vec![MockProvider::text("A1."), MockProvider::text("A2."), MockProvider::text("A3.")]));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    let md = appv3_core::settings::settings().agents_dir.join("code.md");
    let agent = loader::rebuild_agent_from_disk(&md, &factory).unwrap();
    let live = AgentSession::new(agent, None, Some(first.clone()), pool.clone(), factory, None);
    for (content, workspace) in [("one", None), ("two", None), ("three", Some(second.clone()))] {
        live.handle_user_message(UserMessage { content: content.into(), session_id: sid.clone(), origin: "user".into(), workspace, ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), live.wait_turn_finished()).await.expect("turn finishes");
    }

    let calls = mock.calls.lock().unwrap();
    let sent: Vec<Vec<(String, String)>> =
        calls.iter().map(|(messages, _, _)| messages.iter().map(|m| (m.role().to_string(), m.content().unwrap_or_default().to_string())).collect()).collect();
    assert_eq!(sent.len(), 3, "{sent:#?}");
    for pair in sent.windows(2) {
        let (before, after) = (&pair[0], &pair[1]);
        assert_eq!(&after[..before.len()], &before[..], "a request must start with the one before it, unchanged:\nbefore: {before:#?}\nafter: {after:#?}");
    }
    let tail = sent[2].last().unwrap().1.clone();
    assert!(tail.starts_with(&moved_note(&first, &second, false, false)) && tail.ends_with("three"), "the move is said with the new prompt: {tail}");
    assert_eq!(sent[2].iter().filter(|(role, _)| role != "system").map(|(_, c)| c.matches("<workspace>\n").count()).sum::<usize>(), 2, "one first note, one move");
}
