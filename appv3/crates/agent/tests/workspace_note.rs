//! The `<workspace>` note on real repositories and a real turn: the system
//! prompt names no workspace, every session is told its own root once,
//! and a member on another checkout, a fork, or a relocated repository is
//! told where it works now (`appv3_agent::workspace_note`).

use crate::common;

use appv3_agent::delegation::engine;
use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::workspace_note::{self, first_note, instructions_note, moved_note, AnnounceEvent, WORKSPACE_NOTE_KEY};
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

/// Everything in the session's model window but its `<current_date>`,
/// `<available_skills>`, `<workspace_files>` and `<attribution>` notes
/// (tested on their own), oldest first.
async fn window(pool: &appv3_db::DbPool, sid: &str) -> Vec<String> {
    appv3_db::llm_window_rows(pool, sid, true)
        .await
        .unwrap()
        .into_iter()
        .filter(|r| !common::is_context_note(r) || r.extra_json().is_some_and(|e| e.get(WORKSPACE_NOTE_KEY).is_some()))
        .filter_map(|r| r.content)
        .collect()
}

/// The session's `<workspace_files>` notes, oldest first.
async fn files(pool: &appv3_db::DbPool, sid: &str) -> Vec<String> {
    let rows = appv3_db::llm_window_rows(pool, sid, true).await.unwrap();
    rows.into_iter().filter(|r| r.extra_json().is_some_and(|e| e.get(appv3_db::WORKSPACE_FILES_KEY).is_some())).filter_map(|r| r.content).collect()
}

/// The note holding a project's root `AGENTS.md`.
fn rules(body: &str, replaces: bool) -> String {
    instructions_note("AGENTS.md", body, replaces)
}

/// A repository whose committed `AGENTS.md` says `rule`.
fn init_repo_with_rules(dir: &Path, rule: &str) {
    init_repo(dir);
    std::fs::write(dir.join("AGENTS.md"), rule).unwrap();
    git(dir, &["add", "."]);
    git(dir, &["commit", "-qm", "rules"]);
}

/// A lead in repository `app` (rule "App rule.") that has been told its
/// workspace and asked one thing, plus a worktree of `app` whose
/// `AGENTS.md` was edited on its branch, and another repository.
struct Team {
    _tmp: tempfile::TempDir,
    pool: appv3_db::DbPool,
    lead: String,
    app: String,
    worktree: String,
    other: String,
    chat: String,
}

async fn team() -> Team {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let (app, wt_dir, other) = (tmp.path().join("app"), tmp.path().join("app-wt"), tmp.path().join("other"));
    init_repo_with_rules(&app, "App rule.");
    git(&app, &["worktree", "add", "-q", "-b", "feature", wt_dir.to_str().unwrap()]);
    std::fs::write(wt_dir.join("AGENTS.md"), "Branch rule.").unwrap();
    init_repo_with_rules(&other, "Other rule.");
    // Chat's folder is the home directory; its `AGENTS.md` is never read.
    std::fs::write(tmp.path().join("home").join("AGENTS.md"), "Home rule.").unwrap();
    let (app, worktree, other, chat) = (ws(&app), ws(&wt_dir), ws(&other), ws(&tmp.path().join("home")));
    let lead = session(&pool, &app).await;
    workspace_note::transition(&pool, &lead, AnnounceEvent::sync(&app)).await.unwrap();
    appv3_db::save_message(&pool, &lead, appv3_db::NewMessage::user("map the code")).await.unwrap();
    Team { _tmp: tmp, pool, lead, app, worktree, other, chat }
}

/// S1, S2: a lead is given its project's `AGENTS.md` and files after the
/// `<workspace>` note; in Chat, neither.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lead_gets_its_projects_instructions_and_chat_gets_none() {
    let t = team().await;
    assert_eq!(window(&t.pool, &t.lead).await, [first_note(&t.app, false), rules("App rule.", false), "map the code".into()]);
    let listed = files(&t.pool, &t.lead).await;
    assert!(listed.len() == 1 && listed[0].contains("\nAGENTS.md\nREADME.md\n"), "{listed:?}");

    let chat = session(&t.pool, &t.chat).await;
    workspace_note::transition(&t.pool, &chat, AnnounceEvent::sync(&t.chat)).await.unwrap();
    assert_eq!(window(&t.pool, &chat).await, [first_note(&t.chat, true)]);
    assert!(files(&t.pool, &chat).await.is_empty());
}

/// S4, S5, S11: in the sender's checkout a fork starts with the sender's
/// rows (its instructions among them) and hears nothing new; a fresh copy
/// is told its root and the same file. A copy of a copy follows the same
/// rules.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copies_in_the_same_checkout_hold_the_instructions_once() {
    let t = team().await;
    let lead_window = window(&t.pool, &t.lead).await;

    let (fork, _, _) = engine::create_session(&t.pool, &t.lead, &t.app, false, true, None).await.unwrap();
    assert_eq!(window(&t.pool, &fork).await, lead_window, "a fork is its sender's conversation, nothing added");
    let (fresh, _, _) = engine::create_session(&t.pool, &t.lead, &t.app, false, false, None).await.unwrap();
    assert_eq!(window(&t.pool, &fresh).await, [first_note(&t.app, false), rules("App rule.", false)]);

    let (nested_fork, _, _) = engine::create_session(&t.pool, &fork, &t.app, false, true, None).await.unwrap();
    assert_eq!(window(&t.pool, &nested_fork).await, lead_window, "a fork of a fork");
    let (nested_fresh, _, _) = engine::create_session(&t.pool, &fork, &t.app, false, false, None).await.unwrap();
    assert_eq!(window(&t.pool, &nested_fresh).await, [first_note(&t.app, false), rules("App rule.", false)]);
}

/// S6, S7: on a worktree of the same repository a fresh copy reads the
/// file in its own checkout; a fork keeps the instructions it inherited
/// and is told only that it moved.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copies_on_a_worktree_read_their_own_checkout_or_keep_the_inherited_rules() {
    let t = team().await;

    let (fresh, _, _) = engine::create_session(&t.pool, &t.lead, &t.worktree, false, false, None).await.unwrap();
    assert_eq!(window(&t.pool, &fresh).await, [first_note(&t.worktree, false), rules("Branch rule.", false)]);

    let (fork, _, _) = engine::create_session(&t.pool, &t.lead, &t.worktree, false, true, None).await.unwrap();
    assert_eq!(window(&t.pool, &fork).await, [first_note(&t.app, false), rules("App rule.", false), "map the code".into(), moved_note(&t.app, &t.worktree, true, false)]);
}

/// S8, S9: in another repository a fresh copy gets that repository's
/// file; a fork gets it after the move, saying it replaces the earlier one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copies_in_another_repository_get_its_instructions() {
    let t = team().await;

    let (fresh, _, _) = engine::create_session(&t.pool, &t.lead, &t.other, false, false, None).await.unwrap();
    assert_eq!(window(&t.pool, &fresh).await, [first_note(&t.other, false), rules("Other rule.", false)]);

    let (fork, _, _) = engine::create_session(&t.pool, &t.lead, &t.other, false, true, None).await.unwrap();
    assert_eq!(
        window(&t.pool, &fork).await,
        [first_note(&t.app, false), rules("App rule.", false), "map the code".into(), moved_note(&t.app, &t.other, false, false), rules("Other rule.", true)]
    );
}

/// S10: a copy in Chat gets no project instructions, fresh or forked.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copies_in_chat_get_no_project_instructions() {
    let t = team().await;

    let (fresh, _, _) = engine::create_session(&t.pool, &t.lead, &t.chat, false, false, None).await.unwrap();
    assert_eq!(window(&t.pool, &fresh).await, [first_note(&t.chat, true)]);

    let (fork, _, _) = engine::create_session(&t.pool, &t.lead, &t.chat, false, true, None).await.unwrap();
    assert_eq!(window(&t.pool, &fork).await, [first_note(&t.app, false), rules("App rule.", false), "map the code".into(), moved_note(&t.app, &t.chat, false, true)]);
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

    let (member, _, _) = engine::create_session(&pool, &lead, &wt_dir, false, false, None).await.unwrap();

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

    let (fork, _, _) = engine::create_session(&pool, &lead, &wt_dir, false, true, None).await.unwrap();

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
    let md = appv3_core::settings::settings().runtime_settings_path();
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
/// The project's `AGENTS.md` is said once, and edited mid-session it is not
/// said again; the other folder's is appended with the move.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_request_extends_the_one_before_even_after_a_move() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let (first_dir, second_dir) = (tmp.path().join("first"), tmp.path().join("second"));
    std::fs::create_dir_all(&first_dir).unwrap();
    std::fs::create_dir_all(&second_dir).unwrap();
    std::fs::write(first_dir.join("AGENTS.md"), "First rule.").unwrap();
    std::fs::write(second_dir.join("AGENTS.md"), "Second rule.").unwrap();
    let (first, second) = (ws(&first_dir), ws(&second_dir));
    let sid = uuid::Uuid::now_v7().to_string();

    let mock = Arc::new(MockProvider::new(vec![MockProvider::text("A1."), MockProvider::text("A2."), MockProvider::text("A3.")]));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    let md = appv3_core::settings::settings().runtime_settings_path();
    let agent = loader::rebuild_agent_from_disk(&md, &factory).unwrap();
    let live = AgentSession::new(agent, None, Some(first.clone()), pool.clone(), factory, None);
    for (i, (content, workspace)) in [("one", None), ("two", None), ("three", Some(second.clone()))].into_iter().enumerate() {
        live.handle_user_message(UserMessage { content: content.into(), session_id: sid.clone(), origin: "user".into(), workspace, ..Default::default() }).await.unwrap();
        tokio::time::timeout(Duration::from_secs(20), live.wait_turn_finished()).await.expect("turn finishes");
        if i == 0 {
            std::fs::write(first_dir.join("AGENTS.md"), "First rule, edited.").unwrap();
        }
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
    let moved = format!("{}\n\n{}", moved_note(&first, &second, false, false), workspace_note::instructions_note("AGENTS.md", "Second rule.", true));
    assert!(tail.starts_with(&moved) && tail.ends_with("three"), "the move is said with the new prompt: {tail}");
    assert_eq!(sent[2].iter().filter(|(role, _)| role != "system").map(|(_, c)| c.matches("<workspace>\n").count()).sum::<usize>(), 2, "one first note, one move");
    let all: String = sent[2].iter().map(|(_, c)| c.as_str()).collect::<Vec<_>>().join("\n");
    assert_eq!(all.matches("<attribution>\n").count(), 1, "the saved note stays in the shared prefix");
    assert_eq!(all.matches("<project_instructions").count(), 2, "one for each project: {all}");
    assert!(all.contains("First rule.") && !all.contains("First rule, edited."), "an edit mid-session is not sent: {all}");
    assert!(!sent[0][0].1.contains("First rule") && !sent[2][0].1.contains("Second rule"), "neither file is in the system prompt");
}
