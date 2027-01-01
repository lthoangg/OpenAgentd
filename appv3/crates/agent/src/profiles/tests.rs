use super::default::{migrate_model, set_model_if_unset, settings_of};
use super::*;
use appv3_core::runtime_settings::AgentSettings;

fn write(dir: &Path, file: &str, text: &str) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let path = dir.join(file);
    std::fs::write(&path, text).unwrap();
    path
}

fn profile(name: &str, description: &str) -> String {
    format!("---\nname: {name}\ndescription: {description}\nmodel: p:big\n---\nBody of {name}.\n")
}

fn plugin(name: &str, files: Vec<PathBuf>) -> Arc<PluginAgents> {
    Arc::new(PluginAgents { plugin: name.into(), files })
}

fn load_from(project: Option<&Path>, global: &Path, plugins: &[Arc<PluginAgents>]) -> Loaded {
    load(&Roots { project: project.map(Path::to_path_buf), global, plugins })
}

fn one(text: &str) -> Result<Profile, String> {
    let d = tempfile::tempdir().unwrap();
    let f = write(d.path(), "media.md", text);
    parse::parse_file(&f, Source::Global, None)
}

#[test]
fn the_nearest_source_wins_and_says_what_it_overrides() {
    let d = tempfile::tempdir().unwrap();
    let (project, global, plug) = (d.path().join("project"), d.path().join("global"), d.path().join("plug"));
    write(&project, "media.md", &profile("media", "from the project"));
    write(&global, "media.md", &profile("media", "from global"));
    write(&global, "writer.md", &profile("writer", "global writer"));
    let from_plugin = [
        write(&plug, "media.md", &profile("media", "from a plugin")),
        write(&plug, "writer.md", &profile("writer", "plugin writer")),
        write(&plug, "scout.md", &profile("scout", "only in a plugin")),
    ];

    let loaded = load_from(Some(&project), &global, &[plugin("kit", from_plugin.to_vec())]);

    let by_name = |n: &str| loaded.find(n).unwrap();
    assert_eq!((by_name("media").source, by_name("media").description.as_str(), by_name("media").overrides), (Source::Project, "from the project", Some(Source::Global)));
    assert_eq!((by_name("writer").source, by_name("writer").overrides), (Source::Global, Some(Source::Plugin)));
    assert_eq!((by_name("scout").source, by_name("scout").plugin.as_deref(), by_name("scout").overrides), (Source::Plugin, Some("kit"), None));
    assert_eq!(loaded.profiles.len(), 3);
    let hidden: Vec<(&str, Source)> = loaded.shadowed.iter().map(|p| (p.name.as_str(), p.source)).collect();
    assert_eq!(hidden, [("media", Source::Global), ("media", Source::Plugin), ("writer", Source::Plugin)], "what a nearer profile hides is kept apart");
}

#[test]
fn of_two_plugins_the_one_that_sorts_first_wins_with_a_warning() {
    let d = tempfile::tempdir().unwrap();
    let a = write(&d.path().join("a"), "media.md", &profile("media", "from a"));
    let z = write(&d.path().join("z"), "media.md", &profile("media", "from z"));

    let loaded = load_from(None, &d.path().join("none"), &[plugin("zeta", vec![z]), plugin("alpha", vec![a])]);

    let p = loaded.find("media").unwrap();
    assert_eq!((p.plugin.as_deref(), p.description.as_str()), (Some("alpha"), "from a"));
    assert_eq!(p.warnings, ["Plugin `zeta` has an agent of the same name. The one from plugin `alpha` is used."]);
}

#[test]
fn the_former_agent_file_is_not_a_profile() {
    let d = tempfile::tempdir().unwrap();
    write(d.path(), "code.md", "---\nname: code\ndescription: The old agent file.\nmodel: openai:gpt-5\n---\nOld prompt.\n");
    write(d.path(), "README.md", "# Notes\n");
    write(d.path(), "media.md", &profile("media", "Edits video."));

    let loaded = load_from(None, d.path(), &[]);

    assert_eq!(loaded.profiles.iter().map(|p| p.name.as_str()).collect::<Vec<_>>(), ["media"]);
    assert!(loaded.skipped.is_empty(), "{:?}", loaded.skipped);
    let project = load_from(Some(d.path()), &d.path().join("none"), &[]);
    assert!(project.find("code").is_some(), "only the global code.md is skipped");
}

#[test]
fn the_default_profile_is_listed_first() {
    let d = tempfile::tempdir().unwrap();
    write(d.path(), "aaa.md", &profile("aaa", "First by name."));
    write(d.path(), "openagentd.md", &profile("openagentd", "The default."));

    let loaded = load_from(None, d.path(), &[]);

    assert_eq!(loaded.profiles.iter().map(|p| (p.name.as_str(), p.is_default)).collect::<Vec<_>>(), [("openagentd", true), ("aaa", false)]);
}

#[test]
fn a_file_without_a_name_takes_its_file_name_and_needs_a_description() {
    let p = one("---\ndescription: Edits video.\nmodel: p:big\n---\nBody.\n").unwrap();
    assert_eq!((p.name.as_str(), p.instructions.as_str()), ("media", "Body."));
    assert!(one("---\nname: media\nmodel: p:big\n---\nBody.\n").unwrap_err().contains("no description"));
    assert!(one("Just text, no header.\n").unwrap_err().contains("no header"));
    assert!(one("---\n- a\n- b\n---\nBody.\n").unwrap_err().contains("not a list of fields"));
    assert!(one("---\nname: Media Editor\ndescription: x\n---\n").unwrap_err().contains("lowercase letters, digits and -"));
    assert!(one("---\nname: ../evil\ndescription: x\n---\n").is_err());
}

#[test]
fn other_apps_field_names_are_read() {
    let p = one(
        "---\nname: media\ndescription: Edits video.\nmodel: p:big\neffort: HIGH\nuserInvocable: false\ndisableModelInvocation: true\nskills: media-generation, deploy\n---\nBody.\n",
    )
    .unwrap();
    assert_eq!((p.model.as_str(), p.thinking_level.as_deref()), ("p:big", Some("high")));
    assert!(!p.model_invocable && !p.user_invocable);
    assert_eq!(p.skills, ["media-generation", "deploy"]);
    assert!(p.warnings.is_empty(), "{:?}", p.warnings);

    let q = one("---\nname: media\ndescription: d\nmodel: p:big\nreasoning-effort: low\n---\n").unwrap();
    assert_eq!(q.thinking_level.as_deref(), Some("low"));
    let flags = one("---\nname: media\ndescription: d\nmodel: p:big\n---\n").unwrap();
    assert_eq!((flags.model_invocable, flags.user_invocable), (true, true));
}

#[test]
fn fields_that_limit_tools_are_noted_and_the_agent_keeps_everything() {
    let p = one("---\nname: media\ndescription: d\nmodel: p:big\ntools: [Task, NotebookEdit]\ndisallowedTools: Bash\nmcpServers:\n  local:\n    command: ./run.sh\n---\n").unwrap();
    let every = "is ignored: every agent has every tool, skill, plugin and connector.";
    assert_eq!(p.warnings, [format!("`tools` {every}"), format!("`disallowedTools` {every}"), format!("`mcpServers` {every}")], "in the file's order");
    let copy = ProfileCopy::from(&p);
    assert!(["read", "patch", "shell", "skill", "mcp", "team"].iter().all(|t| holds(&copy, t)), "a tools list takes nothing away");
}

#[test]
fn a_profile_without_its_own_model_is_skipped_with_its_reason() {
    for header in ["", "model: inherit\n", "model: ''\n"] {
        let e = one(&format!("---\nname: media\ndescription: d\n{header}---\n")).unwrap_err();
        assert!(e.starts_with("no model"), "{header:?}: {e}");
    }
    assert_eq!(one("---\nname: media\ndescription: d\nmodel: sonnet\n---\n").unwrap_err(), "model `sonnet` is not `<provider>:<model>`");
    let p = one("---\nname: media\ndescription: d\nmodel: someprovider:big\nthinking_level: extreme\n---\n").unwrap();
    assert_eq!((p.model.as_str(), p.thinking_level), ("someprovider:big", None), "a provider is checked when the session runs");
    assert_eq!(p.warnings, ["`extreme` is not a thinking level here, so it is ignored."]);
}

#[test]
fn user_invocable_false_takes_only_team_away() {
    let p = one("---\nname: media\ndescription: d\nmodel: p:big\nuser-invocable: false\n---\n").unwrap();
    assert!(p.warnings.is_empty(), "{:?}", p.warnings);
    let copy = ProfileCopy::from(&p);
    assert!(!holds(&copy, "team"));
    assert!(["read", "shell", "skill", "mcp"].iter().all(|t| holds(&copy, t)));
}

#[test]
fn fields_this_app_does_not_take_are_ignored_with_a_warning() {
    let p = one("---\nname: media\ndescription: d\nmodel: p:big\ncolor: blue\nhooks:\n  PreToolUse: []\npermissionMode: plan\n---\n").unwrap();
    assert_eq!(
        p.warnings,
        ["`color` is not supported here, so it is ignored.", "`hooks` is not supported here, so it is ignored.", "`permissionMode` is not supported here, so it is ignored."]
    );
}

#[test]
fn a_skipped_file_is_listed_with_its_reason() {
    let d = tempfile::tempdir().unwrap();
    write(d.path(), "good.md", &profile("good", "Fine."));
    write(d.path(), "bad.md", "---\nname: bad\nmodel: p:big\n---\nNo description.\n");
    let loaded = load_from(None, d.path(), &[]);
    assert_eq!(loaded.profiles.len(), 1);
    assert_eq!(loaded.skipped.len(), 1);
    assert!(loaded.skipped[0].path.ends_with("bad.md") && loaded.skipped[0].reason.contains("no description"), "{:?}", loaded.skipped);
}

#[test]
fn a_copy_stored_before_these_rules_keeps_every_tool() {
    let old = r#"{"name":"reviewer","body":"Review.","tools":["read","shell"],"disallowed_tools":["patch"],"connectors":[]}"#;
    let copy: ProfileCopy = serde_json::from_str(old).unwrap();
    assert!(["read", "patch", "mcp", "team"].iter().all(|t| holds(&copy, t)), "{copy:?}");
    assert!(holds(&ProfileCopy::virtual_default(), "team"));
}

fn settings(model: &str, level: Option<&str>) -> AgentSettings {
    AgentSettings { model: Some(model.into()), thinking_level: level.map(String::from) }
}

#[test]
fn the_default_model_is_the_model_line_of_openagentd_md() {
    let d = tempfile::tempdir().unwrap();
    let file = d.path().join("openagentd.md");
    assert_eq!(settings_of(&file), AgentSettings::default(), "no file");
    write(d.path(), "openagentd.md", "---\nname: openagentd\ndescription: d\nthinking_level: high\n---\nBody.\n");
    assert_eq!(settings_of(&file), AgentSettings::default(), "no model, so no level either");
    write(d.path(), "openagentd.md", "---\nname: openagentd\ndescription: d\nmodel: __PROVIDER_MODEL__\n---\n");
    assert_eq!(settings_of(&file), AgentSettings::default(), "an old placeholder is no model");
    write(d.path(), "openagentd.md", "---\nname: openagentd\ndescription: d\nmodel: p:big\nthinking_level: high\n---\n");
    assert_eq!(settings_of(&file), settings("p:big", Some("high")));
}

#[test]
fn choosing_the_first_model_writes_the_default_profile_from_the_template() {
    let d = tempfile::tempdir().unwrap();
    let agents = d.path().join("agents");

    assert!(set_model_if_unset(&agents, "p:big", None).unwrap());

    let loaded = load_from(None, &agents, &[]);
    let p = loaded.find(DEFAULT_NAME).expect("the written file is a profile");
    assert!(p.is_default && p.warnings.is_empty() && p.instructions == shipped_default_body(), "{p:?}");
    assert_eq!(p.model, "p:big");
    assert!(!set_model_if_unset(&agents, "p:other", Some("high")).unwrap(), "a model that is set is kept");
    assert_eq!(settings_of(&agents.join("openagentd.md")), settings("p:big", None));
}

#[test]
fn a_model_is_added_to_an_existing_file_keeping_its_body_and_fields() {
    let d = tempfile::tempdir().unwrap();
    let file = write(d.path(), "openagentd.md", "---\nname: openagentd\ndescription: Mine.\nmodel: inherit\ntools: [read, shell]\n---\nMy own rules.\n");

    assert!(set_model_if_unset(d.path(), "p:big", Some("high")).unwrap());

    assert_eq!(
        std::fs::read_to_string(&file).unwrap(),
        "---\nname: openagentd\ndescription: Mine.\nmodel: p:big\ntools: [read, shell]\nthinking_level: high\n---\nMy own rules.\n"
    );
    let headless = write(d.path(), "openagentd.md", "Just my rules.\n");
    assert!(set_model_if_unset(d.path(), "local:my model", None).unwrap());
    let p = load_from(None, d.path(), &[]).find(DEFAULT_NAME).cloned().expect("a header is added");
    assert_eq!((p.model.as_str(), p.instructions.as_str()), ("local:my model", "Just my rules."));
    assert!(std::fs::read_to_string(&headless).unwrap().contains("model: \"local:my model\""));
}

#[test]
fn the_upgrade_moves_an_older_installs_model_into_openagentd_md_once() {
    let d = tempfile::tempdir().unwrap();
    let (agents, settings_path) = (d.path().join("agents"), d.path().join("settings.yaml"));
    let yaml = "goals:\n  max_turns: 20\nagent:\n  model: p:main\n  thinking_level: high\n";
    std::fs::write(&settings_path, yaml).unwrap();
    write(&agents, "openagentd.md", "---\nname: openagentd\ndescription: Mine.\n---\nMine.\n");

    assert!(migrate_model(&agents, &settings_path).unwrap());

    let p = load_from(None, &agents, &[]).find(DEFAULT_NAME).cloned().unwrap();
    assert_eq!((p.model.as_str(), p.thinking_level.as_deref(), p.instructions.as_str()), ("p:main", Some("high"), "Mine."));
    assert_eq!(std::fs::read_to_string(&settings_path).unwrap(), yaml, "settings.yaml is read, never changed");
    std::fs::write(&settings_path, "agent:\n  model: p:changed\n").unwrap();
    assert!(!migrate_model(&agents, &settings_path).unwrap(), "a file with a model is left alone");
}

#[test]
fn the_upgrade_reads_the_pre_v4_agent_file_and_skips_placeholders() {
    let d = tempfile::tempdir().unwrap();
    let (agents, settings_path) = (d.path().join("agents"), d.path().join("settings.yaml"));
    std::fs::write(&settings_path, "agent:\n  model: __PROVIDER_MODEL__\n").unwrap();
    assert!(!migrate_model(&agents, &settings_path).unwrap(), "nothing chosen: nothing written");
    assert!(!agents.join("openagentd.md").exists());

    write(&agents, "code.md", "---\nname: code\nmodel: p:old\nthinking_level: low\n---\nOld prompt.\n");
    assert!(migrate_model(&agents, &settings_path).unwrap());

    let p = load_from(None, &agents, &[]).find(DEFAULT_NAME).cloned().expect("written from the template");
    assert_eq!((p.model.as_str(), p.thinking_level.as_deref()), ("p:old", Some("low")));
    assert_eq!(p.instructions, shipped_default_body());
}

/// Whether a session running `copy` holds `tool` with nothing removed.
fn holds(copy: &ProfileCopy, tool: &str) -> bool {
    crate::tool_registry::Held::with(copy, vec![]).has(tool)
}
