//! The skills a session may load reach it as hidden `<available_skills>`
//! notes (`appv3_agent::skills_note`); the `skill` tool's text is fixed.
//! A change to the installed skills is told by a note with the change, a
//! removed skill refuses to load, and a skill's body loads fresh.

use crate::common;

use appv3_agent::delegation::engine::{self, Job};
use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::skills_note::{self, SKILLS_NOTE_KEY};
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use appv3_tools::paths::WorkspacePaths;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

fn roots(tmp: &Path) -> (String, PathBuf) {
    common::setup_roots(tmp);
    let project = tmp.join("project");
    std::fs::create_dir_all(&project).unwrap();
    (appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap(), project)
}

fn write_skill(ws: &Path, name: &str, description: &str, body: &str) {
    let dir = ws.join(".agents/skills").join(name);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("SKILL.md"), format!("---\nname: {name}\ndescription: {description}\n---\n{body}\n")).unwrap();
}

async fn skills_notes(pool: &appv3_db::DbPool, sid: &str) -> Vec<String> {
    let rows = appv3_db::llm_window_rows(pool, sid, true).await.unwrap();
    rows.into_iter().filter(|r| r.extra_json().is_some_and(|e| e.get(SKILLS_NOTE_KEY).is_some())).filter_map(|r| r.content).collect()
}

fn live(pool: &appv3_db::DbPool, workspace: &str, mock: &Arc<MockProvider>) -> Arc<AgentSession> {
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    let agent = loader::rebuild_agent_from_disk(&appv3_core::settings::settings().runtime_settings_path(), &factory).unwrap();
    AgentSession::new(agent, None, Some(workspace.to_string()), pool.clone(), factory, None)
}

async fn send(live: &AgentSession, sid: &str, content: &str) {
    live.handle_user_message(UserMessage { content: content.into(), session_id: sid.into(), origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), live.wait_turn_finished()).await.expect("turn finishes");
}

fn ctx(ws: &Path, session: &str) -> ToolContext {
    ToolContext {
        session_id: Some(session.into()),
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        paths: Arc::new(WorkspacePaths::new(ws, Some(session.into()))),
        workspace: Some(ws.display().to_string()),
        output: None,
        metadata: Default::default(),
        messages: None,
    }
}

fn text(out: ToolOutput) -> String {
    match out {
        ToolOutput::Text(t) => t,
        other => panic!("expected text, got {other:?}"),
    }
}

/// The first turn lists the skills; a turn after an install, an edit and a
/// removal appends one note with the change, a turn with nothing changed
/// none. The tools block and every earlier message stay as they were.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn skills_are_listed_once_and_changes_are_appended() {
    let tmp = tempfile::tempdir().unwrap();
    let (workspace, project) = roots(tmp.path());
    write_skill(&project, "deploy", "Ship the app.", "Step one.");
    write_skill(&project, "lint", "Check the code.", "Run the linter.");
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    let mock = Arc::new(MockProvider::new((1..=3).map(|i| MockProvider::text(&format!("A{i}."))).collect()));
    let s = live(&pool, &workspace, &mock);

    send(&s, &sid, "one").await;
    let first = skills_notes(&pool, &sid).await;
    assert_eq!(first.len(), 1, "{first:#?}");
    assert!(first[0].starts_with("<available_skills>\nSkills you can load with the `skill` tool:\n- **deploy**: Ship the app.\n- **lint**: Check the code.\n"), "{}", first[0]);
    write_skill(&project, "deploy", "Ship the app to production.", "Step two.");
    write_skill(&project, "review", "Review a change.", "Read the diff.");
    std::fs::remove_dir_all(project.join(".agents/skills/lint")).unwrap();
    send(&s, &sid, "two").await;
    send(&s, &sid, "three").await;

    let notes = skills_notes(&pool, &sid).await;
    assert_eq!(notes.len(), 2, "one change note, none for the unchanged turn: {notes:#?}");
    assert_eq!(
        notes[1],
        "<available_skills>\nThe skills changed since the list above.\nSkills added:\n- **review**: Review a change.\nSkills removed (they can no longer be loaded): lint\nSkills changed:\n- **deploy**: Ship the app to production.\n</available_skills>"
    );
    let calls = mock.calls.lock().unwrap();
    let tools = |i: usize| serde_json::to_string(&calls[i].1).unwrap();
    assert_eq!(tools(0), tools(2), "the tools block does not change with the skills");
    assert!(!tools(0).contains("Ship the app"), "no skill in the tool's text");
}

/// A skill's body is read on every load; a removed skill refuses, even one
/// loaded before.
#[tokio::test]
async fn bodies_load_fresh_and_a_removed_skill_refuses() {
    let tmp = tempfile::tempdir().unwrap();
    let (_, project) = roots(tmp.path());
    write_skill(&project, "deploy", "Ship the app.", "Step one.");
    write_skill(&project, "lint", "Check the code.", "Run the linter.");
    let session = ctx(&project, "skills-load");
    let load = |name: &str| appv3_agent::skills::SkillTool.run(&session, json!({"skill_name": name}));

    assert!(text(load("deploy").await.unwrap()).contains("Step one."));
    write_skill(&project, "deploy", "Ship the app.", "Step two.");
    assert!(text(load("deploy").await.unwrap()).contains("Step two."), "a load reads the current body");

    std::fs::remove_dir_all(project.join(".agents/skills/deploy")).unwrap();
    let err = load("deploy").await.unwrap_err().to_string();
    assert!(err.starts_with("Skill 'deploy' is not installed: it was removed or renamed, so it cannot be loaded. Installed skills: lint"), "{err}");
}

/// A fork holds its sender's notes; a fresh copy is given its own list.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn copies_get_the_skill_list() {
    let tmp = tempfile::tempdir().unwrap();
    let (workspace, project) = roots(tmp.path());
    write_skill(&project, "deploy", "Ship the app.", "Step one.");
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let lead = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(lead), workspace: workspace.clone(), ..Default::default() }).await.unwrap();
    let lead = lead.to_string();
    assert!(skills_note::ensure(&pool, &lead, &workspace).await.unwrap());
    assert!(!skills_note::ensure(&pool, &lead, &workspace).await.unwrap(), "nothing changed");
    appv3_db::save_message(&pool, &lead, appv3_db::NewMessage::user("map the code")).await.unwrap();

    let (fork, _, _) = engine::create_session(&pool, &lead, &workspace, false, true, Job::Full).await.unwrap();
    let (fresh, _, _) = engine::create_session(&pool, &lead, &workspace, false, false, Job::Full).await.unwrap();
    let want = skills_notes(&pool, &lead).await;
    for sid in [&fork, &fresh] {
        assert_eq!(skills_notes(&pool, sid).await, want, "{sid}");
    }
}
