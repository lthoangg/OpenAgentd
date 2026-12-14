//! A session runs the agent profile it started with: `team` starts one by
//! name, an edit of its file changes only sessions started after it, a
//! session from before profiles takes the default on its first turn, and an
//! agent is told which profiles it may start in an `<agents>` note. The
//! manager is process-wide, so each test is its own process.

use crate::common;

use appv3_agent::profiles::{self, ProfileCopy, StartedBy};
use appv3_providers::mock::{MockCall, MockProvider};
use appv3_providers::ChatMessage;
use common::lead::start_lead_in;
use common::{wait_until, CopyRouter};
use std::path::Path;
use std::sync::Arc;

fn profile_file(project: &Path, name: &str, header: &str, body: &str) {
    let dir = project.join(".agents/agents");
    std::fs::create_dir_all(&dir).unwrap();
    let model = if header.contains("model:") { String::new() } else { "\nmodel: mock:profile".to_string() };
    std::fs::write(dir.join(format!("{name}.md")), format!("---\nname: {name}\n{header}{model}\n---\n{body}\n")).unwrap();
}

fn system(call: &MockCall) -> String {
    match call.0.first() {
        Some(ChatMessage::System { content, .. }) => content.clone().unwrap_or_default(),
        other => panic!("no system message first: {other:?}"),
    }
}

fn tool_names(call: &MockCall) -> Vec<String> {
    let mut names: Vec<String> = call.1.clone().unwrap_or_default().iter().filter_map(|t| t["function"]["name"].as_str().map(String::from)).collect();
    names.sort();
    names
}

fn user_texts(call: &MockCall) -> Vec<String> {
    call.0
        .iter()
        .filter_map(|m| match m {
            ChatMessage::User { content: Some(c), .. } => Some(c.clone()),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn team_starts_a_named_profile_on_its_own_instructions_tools_and_model() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let project = root.join("project");
    profile_file(
        &project,
        "media",
        "description: Edits video and makes thumbnails.\nmodel: openai:gpt-5\nthinking_level: high\ntools: [read, shell]\nuser-invocable: false",
        "Cut the video to the requested length.",
    );
    profile_file(&project, "private", "description: Only for people.\ndisable-model-invocation: true", "Secret.");
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let copy_mock = Arc::new(MockProvider::new(vec![MockProvider::text("Cut it."), MockProvider::text("Copied.")]));
    let row = appv3_db::NewSession { model: Some("mock:lead".into()), ..Default::default() };
    let lead = start_lead_in(root, project.clone(), CopyRouter::factory(lead_mock.clone(), copy_mock.clone()), row).await;
    // The lead's own request, for the prompt a copy shares.
    lead_mock.turns.lock().unwrap().push_back(MockProvider::text("Hi."));
    lead.say("hello").await;

    let out = lead.team(serde_json::json!({"message": "Shorten intro.mp4 to 30 seconds", "agent": "media", "fork": true})).await;
    assert!(out.starts_with("media#1 started"), "{out}");
    assert!(out.contains("fork was ignored"), "an agent started by name never forks: {out}");
    wait_until("the agent's first request", || !copy_mock.calls.lock().unwrap().is_empty()).await;
    let call = copy_mock.calls.lock().unwrap()[0].clone();
    let prompt = system(&call);
    assert!(prompt.starts_with(appv3_agent::prompts::core()), "{prompt}");
    let (body, guide) = (prompt.find("Cut the video to the requested length.").expect("its instructions"), prompt.find("## The OpenAgentd app").unwrap());
    assert!(appv3_agent::prompts::core().len() < body && body < guide, "core, then its instructions, then the app guide");
    assert!(!prompt.contains("nearest one wins"), "the default agent's coding guidance is not a media agent's: {prompt}");
    let lead_tools = tool_names(&lead_mock.calls.lock().unwrap()[0]);
    let without_team: Vec<String> = lead_tools.iter().filter(|t| *t != "team").cloned().collect();
    assert!(lead_tools.iter().any(|t| t == "team") && lead_tools.len() > 5, "{lead_tools:?}");
    assert_eq!(tool_names(&call), without_team, "every tool despite its tools list, and no team: it is not user-invocable");
    assert_eq!(user_texts(&call).len(), 1, "it starts fresh, with its task and notes only");

    let link = appv3_db::get_delegation_by_handle(&lead.pool, &lead.sid, "media#1").await.unwrap().expect("a link named by the profile");
    let row = appv3_db::get_session(&lead.pool, &link.session_id).await.unwrap().unwrap();
    assert_eq!((row.model.as_deref(), row.thinking_level.as_deref()), (Some("openai:gpt-5"), Some("high")), "the profile's model starts the session");
    assert_eq!((row.title.as_deref(), row.agent_name.as_deref(), row.agent_profile_name().as_str()), (Some("media#1"), Some("media#1"), "media"));

    // Refused: a profile that keeps agents out, and a name nobody has.
    let refused = lead.team(serde_json::json!({"message": "x", "agent": "private"})).await;
    assert_eq!(refused, "Error: The agent `private` cannot be started by another agent.");
    let unknown = lead.team(serde_json::json!({"message": "x", "agent": "nobody"})).await;
    assert_eq!(unknown, "Error: There is no agent named `nobody`.");
    assert!(appv3_db::get_delegation_by_handle(&lead.pool, &lead.sid, "nobody#1").await.unwrap().is_none());

    // Without `agent`, a copy of the sender: its profile, its handle.
    let copy_out = lead.team(serde_json::json!({"message": "Check the callers", "fork": false})).await;
    assert!(copy_out.starts_with("agent#1 started"), "{copy_out}");
    wait_until("the copy's first request", || copy_mock.calls.lock().unwrap().len() >= 2).await;
    let copy_call = copy_mock.calls.lock().unwrap()[1].clone();
    let lead_call = lead_mock.calls.lock().unwrap()[0].clone();
    assert_eq!(system(&copy_call), system(&lead_call), "a copy runs its sender's prompt");
    assert_eq!(tool_names(&copy_call), tool_names(&lead_call));
    let copy_link = appv3_db::get_delegation_by_handle(&lead.pool, &lead.sid, "agent#1").await.unwrap().unwrap();
    let copy_row = appv3_db::get_session(&lead.pool, &copy_link.session_id).await.unwrap().unwrap();
    assert_eq!(copy_row.agent_profile_name(), "openagentd");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_edit_of_a_profile_reaches_new_sessions_only() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let project = root.join("project");
    profile_file(&project, "media", "description: Edits video.", "Version one.");
    std::fs::create_dir_all(&project).unwrap();
    let ws = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();
    let copy = profiles::start_copy(Some(&ws), "media", StartedBy::App).await.unwrap();
    let lead_mock = Arc::new(MockProvider::new(vec![MockProvider::text("One."), MockProvider::text("Two.")]));
    let row = appv3_db::NewSession { agent_profile: Some(serde_json::to_string(&copy).unwrap()), ..Default::default() };
    let lead = start_lead_in(root, project.clone(), CopyRouter::factory(lead_mock.clone(), lead_mock.clone()), row).await;

    lead.say("first").await;
    profile_file(&project, "media", "description: Edits video.", "Version two.");
    lead.say("second").await;

    let calls = lead_mock.calls.lock().unwrap().clone();
    assert!(system(&calls[0]).contains("Version one."), "{}", system(&calls[0]));
    assert_eq!(system(&calls[0]), system(&calls[1]), "a running session keeps the profile it started with");
    let later = profiles::start_copy(Some(&ws), "media", StartedBy::App).await.unwrap();
    assert_eq!(later.body, "Version two.", "a session started after the edit reads it");
    std::fs::remove_file(project.join(".agents/agents/media.md")).unwrap();
    lead_mock.turns.lock().unwrap().push_back(MockProvider::text("Three."));
    lead.say("third").await;
    assert_eq!(system(&lead_mock.calls.lock().unwrap()[2]), system(&calls[0]), "deleting the file changes nothing for it either");
    assert!(profiles::start_copy(Some(&ws), "media", StartedBy::App).await.is_err());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_session_from_before_profiles_takes_the_default_on_its_first_turn_and_keeps_it() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let agents = root.join("config/agents");
    // The file a first model choice writes, coding guidance included.
    std::fs::remove_file(agents.join("openagentd.md")).unwrap();
    profiles::default::set_model_if_unset(&agents, "mock:lead", None).unwrap();
    let lead_mock = Arc::new(MockProvider::new(vec![MockProvider::text("One."), MockProvider::text("Two.")]));
    let lead = start_lead_in(root, root.join("project"), CopyRouter::factory(lead_mock.clone(), lead_mock.clone()), Default::default()).await;
    let row = appv3_db::get_session(&lead.pool, &lead.sid).await.unwrap().unwrap();
    assert_eq!((row.agent_profile.as_deref(), row.agent_profile_name().as_str()), (None, "openagentd"), "an old row reads as the default");

    lead.say("first").await;
    std::fs::write(agents.join("openagentd.md"), "---\nname: openagentd\ndescription: Edited.\nmodel: mock:lead\n---\nBe terse.\n").unwrap();
    lead.say("second").await;

    let calls = lead_mock.calls.lock().unwrap().clone();
    assert!(system(&calls[0]).contains("nearest one wins"), "the default's coding guidance reaches it: {}", system(&calls[0]));
    assert_eq!(system(&calls[0]), system(&calls[1]));
    let stored: ProfileCopy = serde_json::from_str(appv3_db::get_session(&lead.pool, &lead.sid).await.unwrap().unwrap().agent_profile.as_deref().unwrap()).unwrap();
    assert_eq!(stored.name, "openagentd");
    std::fs::remove_file(agents.join("openagentd.md")).unwrap();
    assert!(profiles::start_copy(None, "openagentd", StartedBy::App).await.is_err(), "with the file gone the app is not set up");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_profile_loads_its_skills_in_full_after_its_instructions() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let project = root.join("project");
    let skill = project.join(".agents/skills/media-generation");
    std::fs::create_dir_all(&skill).unwrap();
    std::fs::write(skill.join("SKILL.md"), "---\nname: media-generation\ndescription: Make media.\nuser-invocable: false\n---\nRender with ffmpeg at 30 fps.\n").unwrap();
    profile_file(&project, "media", "description: Edits video.\nskills: [media-generation, not-installed]", "Be quick.");
    let ws = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();

    let copy = profiles::start_copy(Some(&ws), "media", StartedBy::App).await.unwrap();

    assert!(copy.body.starts_with("Be quick.\n\nThese skills are loaded for you"), "{}", copy.body);
    assert!(copy.body.contains("<skill name=\"media-generation\">") && copy.body.contains("Render with ffmpeg at 30 fps."), "{}", copy.body);
    assert!(!copy.body.contains("not-installed"), "a skill that is not there is left out");
    assert_eq!(copy.skills, ["media-generation", "not-installed"]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_agent_is_told_which_profiles_it_may_start_with_only_the_changes_later() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let project = root.join("project");
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let lead = start_lead_in(root, project.clone(), CopyRouter::factory(lead_mock.clone(), lead_mock.clone()), Default::default()).await;
    let notes = || async {
        let rows = appv3_db::llm_window_rows(&lead.pool, &lead.sid, true).await.unwrap();
        rows.into_iter().filter(|r| r.extra_json().is_some_and(|e| e.get(appv3_agent::agents_note::AGENTS_NOTE_KEY).is_some())).filter_map(|r| r.content).collect::<Vec<_>>()
    };
    let ensure = || appv3_agent::agents_note::ensure(&lead.pool, &lead.sid, &lead.ws);

    assert!(!ensure().await.unwrap(), "with no profile to start, nothing is said");
    profile_file(&project, "media", "description: Edits video.", "Cut.");
    profile_file(&project, "private", "description: Only for people.\ndisable-model-invocation: true", "Secret.");
    assert!(ensure().await.unwrap());
    assert!(!ensure().await.unwrap(), "unchanged: no note");
    profile_file(&project, "media", "description: Edits video and thumbnails.", "Cut.");
    profile_file(&project, "writer", "description: Writes docs.", "Write.");
    assert!(ensure().await.unwrap());

    assert_eq!(
        notes().await,
        [
            "<agents>\nAgents you can start with `team` (pass the name as `agent`):\n- **media**: Edits video.\n</agents>",
            "<agents>\nThe agents changed since the list above.\nAgents added:\n- **writer**: Writes docs.\nAgents changed:\n- **media**: Edits video and thumbnails.\n</agents>"
        ]
    );
}
