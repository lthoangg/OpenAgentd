//! A skill switched off for this app leaves the list a session is told about
//! and the `skill` tool refuses it, while `/name` still runs it and every file
//! in its folder stays as another tool reads it.

use appv3_tools::paths::WorkspacePaths;
use appv3_tools::{Tool, ToolContext};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Arc;

fn setup_env(root: &Path) {
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(k, root.join(d));
    }
    std::env::set_var("HOME", root.join("home"));
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
}

/// `{root}/<name>/SKILL.md` with one extra frontmatter line.
fn skill_in(root: &Path, name: &str, extra: &str) -> PathBuf {
    let dir = root.join(name);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("SKILL.md"), format!("---\nname: {name}\ndescription: The {name} skill\n{extra}---\n# {name}\nDo it.\n")).unwrap();
    dir
}

fn ctx(ws: &Path) -> ToolContext {
    ToolContext {
        session_id: None,
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        paths: Arc::new(WorkspacePaths::new(ws, None)),
        workspace: Some(ws.display().to_string()),
        output: None,
        metadata: Default::default(),
        messages: None,
    }
}

#[tokio::test]
async fn a_disabled_skill_leaves_the_list_and_is_refused_while_its_folder_stays() {
    let root = tempfile::tempdir().unwrap();
    setup_env(root.path());
    let ws = root.path().join("ws");
    let skills = appv3_core::settings().skills_dir.clone();
    let deploy = skill_in(&skills, "deploy", "");
    skill_in(&skills, "notes", "");
    let file = deploy.join("SKILL.md");
    let bytes = std::fs::read(&file).unwrap();

    let listed = appv3_agent::skills::model_skills(Some(&ws));
    assert!(listed.contains_key("deploy") && listed.contains_key("notes"), "{listed:?}");

    appv3_core::skill_state::set_disabled(&deploy, true).unwrap();

    // The next message's list is built from this: one skill gone, the other stays.
    let listed = appv3_agent::skills::model_skills(Some(&ws));
    assert!(!listed.contains_key("deploy"), "a disabled skill is left out of the model's list: {listed:?}");
    assert!(listed.contains_key("notes"));
    // It is still a skill this app knows, marked off, so it can be turned back on.
    let found: Vec<(String, bool)> = appv3_agent::skills::discover_skills(Some(&ws)).into_iter().filter(|s| s.name == "deploy").map(|s| (s.name, s.disabled)).collect();
    assert_eq!(found, [("deploy".to_string(), true)]);

    // The model asks for it by name and is told no; the user typing /deploy still runs it.
    let err = appv3_agent::skills::SkillTool.run(&ctx(&ws), json!({"skill_name": "deploy"})).await.expect_err("a disabled skill does not load for the model");
    assert!(err.to_string().contains("disabled for this app") && err.to_string().contains("/deploy"), "{err}");
    let run = appv3_agent::skills::invocation::skill_invocation("/deploy", Some(&ws)).await.expect("the user's own /deploy still runs it");
    assert_eq!(run.name, "deploy");

    // Every byte is as it was, so another tool reading the folder sees the skill.
    assert_eq!(std::fs::read(&file).unwrap(), bytes);

    // Enable puts it back with its own name and description.
    appv3_core::skill_state::set_disabled(&deploy, false).unwrap();
    let listed = appv3_agent::skills::model_skills(Some(&ws));
    assert_eq!(listed.get("deploy").map(String::as_str), Some("The deploy skill"), "{listed:?}");
    assert!(appv3_agent::skills::SkillTool.run(&ctx(&ws), json!({"skill_name": "deploy"})).await.is_ok());
}

/// The entry names the folder, so an edit to the file keeps the skill off and
/// a skill of the same name in another folder is never silently off.
#[tokio::test]
async fn the_state_follows_the_folder_through_an_edit_and_a_reread() {
    let root = tempfile::tempdir().unwrap();
    setup_env(root.path());
    let ws = root.path().join("ws");
    let skills = appv3_core::settings().skills_dir.clone();
    let deploy = skill_in(&skills, "deploy", "");
    appv3_core::skill_state::set_disabled(&deploy, true).unwrap();

    // The user rewrites the skill while it is off.
    std::fs::write(deploy.join("SKILL.md"), "---\nname: deploy\ndescription: Ship it, carefully\n---\nShip it.\n").unwrap();
    assert!(appv3_core::skill_state::is_disabled(&deploy), "an edit to the file does not turn the skill back on");
    assert!(!appv3_agent::skills::model_skills(Some(&ws)).contains_key("deploy"));

    // Another root holding a skill of the same name is a different folder, and is on.
    let elsewhere = skill_in(&ws.join(".agents/skills"), "deploy", "");
    assert!(!appv3_core::skill_state::is_disabled(&elsewhere), "the entry names one folder, never a name");

    // The state is in the config folder, so the next launch reads it as it was.
    let saved = appv3_core::skill_state::load_from(&appv3_core::skill_state::path()).unwrap();
    assert_eq!(saved.disabled.len(), 1, "{saved:?}");
    assert!(Path::new(&saved.disabled[0]).ends_with("skills/deploy"), "{saved:?}");
}

/// `disable-model-invocation: true` in the file is the other reason a skill is
/// out of the model's list, and the tool refuses it for that reason too.
#[tokio::test]
async fn a_file_that_hides_its_skill_from_the_model_is_refused_by_name_too() {
    let root = tempfile::tempdir().unwrap();
    setup_env(root.path());
    let ws = root.path().join("ws");
    let skills = appv3_core::settings().skills_dir.clone();
    skill_in(&skills, "prompt", "disable-model-invocation: true\n");

    assert!(!appv3_agent::skills::model_skills(Some(&ws)).contains_key("prompt"));
    let err = appv3_agent::skills::SkillTool.run(&ctx(&ws), json!({"skill_name": "prompt"})).await.expect_err("a skill its file hides does not load for the model");
    assert!(err.to_string().contains("disable-model-invocation"), "{err}");
    assert!(appv3_agent::skills::invocation::skill_invocation("/prompt", Some(&ws)).await.is_some(), "the user still runs it");
}

/// An agent profile names the skills a session starts with, so a skill switched
/// off here must not come back through the profile: that would load it in full
/// at session start although the session's own list no longer offers it.
#[tokio::test]
async fn a_profile_does_not_preload_a_skill_this_app_switched_off() {
    let root = tempfile::tempdir().unwrap();
    setup_env(root.path());
    let ws = root.path().join("ws");
    let skills = appv3_core::settings().skills_dir.clone();
    let deploy = skill_in(&skills, "deploy", "");

    let loaded = appv3_agent::skills::invocation::profile_skill("deploy", Some(&ws)).await;
    assert!(loaded.is_some(), "a profile loads the skill while it is on");

    appv3_core::skill_state::set_disabled(&deploy, true).unwrap();
    assert!(
        appv3_agent::skills::invocation::profile_skill("deploy", Some(&ws)).await.is_none(),
        "a profile must not preload a skill this app switched off"
    );

    appv3_core::skill_state::set_disabled(&deploy, false).unwrap();
    assert!(appv3_agent::skills::invocation::profile_skill("deploy", Some(&ws)).await.is_some(), "turning it back on restores the profile load");
}
