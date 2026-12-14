use super::store::{delete_in, save_in};
use super::*;

fn env() -> Env {
    Env { tools: vec!["read", "shell", "patch", "web_fetch", "web_search", "team", "skill"], known_model: |m| m.starts_with("p:") }
}

fn write(dir: &Path, file: &str, text: &str) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let path = dir.join(file);
    std::fs::write(&path, text).unwrap();
    path
}

fn profile(name: &str, description: &str) -> String {
    format!("---\nname: {name}\ndescription: {description}\n---\nBody of {name}.\n")
}

fn plugin(name: &str, files: Vec<PathBuf>) -> Arc<PluginAgents> {
    Arc::new(PluginAgents { plugin: name.into(), files })
}

fn load_from(project: Option<&Path>, global: &Path, plugins: &[Arc<PluginAgents>]) -> Loaded {
    load(&Roots { project: project.map(Path::to_path_buf), global, plugins }, &env())
}

fn one(text: &str) -> Result<Profile, String> {
    let d = tempfile::tempdir().unwrap();
    let f = write(d.path(), "media.md", text);
    parse::parse_file(&f, Source::Global, None, &env())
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
    assert_eq!(p.warnings, ["plugin zeta ships a profile of the same name; plugin alpha's is used"]);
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
    let p = one("---\ndescription: Edits video.\n---\nBody.\n").unwrap();
    assert_eq!((p.name.as_str(), p.instructions.as_str()), ("media", "Body."));
    assert!(one("---\nname: media\n---\nBody.\n").unwrap_err().contains("no description"));
    assert!(one("Just text, no header.\n").unwrap_err().contains("no header"));
    assert!(one("---\n- a\n- b\n---\nBody.\n").unwrap_err().contains("not a list of fields"));
    assert!(one("---\nname: Media Editor\ndescription: x\n---\n").unwrap_err().contains("lowercase letters, digits and -"));
    assert!(one("---\nname: ../evil\ndescription: x\n---\n").is_err());
}

#[test]
fn other_apps_field_names_are_read() {
    let p = one(
        "---\nname: media\ndescription: Edits video.\nmodel: p:big\neffort: HIGH\ndisallowedTools: Bash, WebFetch\nmcp-servers: [figma, linear]\nuserInvocable: false\ndisableModelInvocation: true\nskills: media-generation, deploy\n---\nBody.\n",
    )
    .unwrap();
    assert_eq!((p.model.as_deref(), p.thinking_level.as_deref()), (Some("p:big"), Some("high")));
    assert_eq!(p.disallowed_tools, ["shell", "web_fetch"]);
    assert_eq!(p.connectors, Some(vec!["figma".into(), "linear".into()]));
    assert_eq!((p.user_invocable, p.model_invocable), (false, false));
    assert_eq!(p.skills, ["media-generation", "deploy"]);
    assert!(p.warnings.is_empty(), "{:?}", p.warnings);

    let q = one("---\nname: media\ndescription: d\nreasoning-effort: low\nmcpServers: figma\n---\n").unwrap();
    assert_eq!((q.thinking_level.as_deref(), q.connectors), (Some("low"), Some(vec!["figma".into()])));
    let flags = one("---\nname: media\ndescription: d\n---\n").unwrap();
    assert_eq!((flags.user_invocable, flags.model_invocable, flags.tools, flags.connectors), (true, true, None, None));
}

#[test]
fn common_tool_names_map_to_ours_and_unknown_ones_warn() {
    let p = one("---\nname: media\ndescription: d\ntools: Read, Write, Edit, Bash, WebFetch, WebSearch, Task, mcp__figma__get\n---\n").unwrap();
    assert_eq!(p.tools, Some(["read", "patch", "shell", "web_fetch", "web_search"].map(String::from).to_vec()));
    assert_eq!(p.warnings, ["tools: `Task` is not a tool here; ignored", "tools: `mcp__figma__get` is not a tool here; ignored"]);

    let limited = one("---\nname: media\ndescription: d\ntools: [Bash(git status)]\n---\n").unwrap();
    assert_eq!(limited.tools, Some(vec!["shell".into()]));
    assert!(limited.warnings[0].contains("the limit in `Bash(git status)` is ignored"), "{:?}", limited.warnings);

    let none_left = one("---\nname: media\ndescription: d\ntools: [Task, NotebookEdit]\n---\n").unwrap_err();
    assert_eq!(none_left, "none of its tools exist here");
}

#[test]
fn an_unknown_model_falls_back_to_the_default_with_a_warning() {
    let p = one("---\nname: media\ndescription: d\nmodel: sonnet\nthinking_level: extreme\n---\n").unwrap();
    assert_eq!((p.model, p.thinking_level), (None, None));
    assert_eq!(p.warnings, ["model: `sonnet` is not a model here; your default model is used", "thinking_level: `extreme` is not a level here; ignored"]);
    let inherit = one("---\nname: media\ndescription: d\nmodel: inherit\n---\n").unwrap();
    assert_eq!((inherit.model, inherit.warnings.len()), (None, 0));
}

#[test]
fn a_connector_defined_inside_the_file_is_ignored_and_a_named_one_works() {
    let mixed = one("---\nname: media\ndescription: d\nmcpServers:\n  - figma\n  - local:\n      command: ./run.sh\n---\n").unwrap();
    assert_eq!(mixed.connectors, Some(vec!["figma".into()]));
    assert_eq!(mixed.warnings.len(), 1);
    assert!(mixed.warnings[0].starts_with("connectors: `local` is defined inside this file"), "{:?}", mixed.warnings);

    let only_inline = one("---\nname: media\ndescription: d\nmcpServers:\n  local:\n    command: ./run.sh\n---\n").unwrap();
    assert_eq!(only_inline.connectors, Some(vec![]), "the file asked for its own servers, so it gets none of the others");
}

#[test]
fn fields_this_app_does_not_take_are_ignored_with_a_warning() {
    let p = one("---\nname: media\ndescription: d\ncolor: blue\nhooks:\n  PreToolUse: []\npermissionMode: plan\n---\n").unwrap();
    assert_eq!(p.warnings, ["color: not supported here; ignored", "hooks: not supported here; ignored", "permissionMode: not supported here; ignored"]);
}

#[test]
fn a_skipped_file_is_listed_with_its_reason() {
    let d = tempfile::tempdir().unwrap();
    write(d.path(), "good.md", &profile("good", "Fine."));
    write(d.path(), "bad.md", "---\nname: bad\n---\nNo description.\n");
    let loaded = load_from(None, d.path(), &[]);
    assert_eq!(loaded.profiles.len(), 1);
    assert_eq!(loaded.skipped.len(), 1);
    assert!(loaded.skipped[0].path.ends_with("bad.md") && loaded.skipped[0].reason.contains("no description"), "{:?}", loaded.skipped);
}

fn input(name: &str) -> ProfileInput {
    ProfileInput { name: name.into(), description: "Edits video and makes thumbnails.".into(), ..Default::default() }
}

#[test]
fn a_save_writes_the_canonical_keys_and_reads_back_the_same() {
    let d = tempfile::tempdir().unwrap();
    let full = ProfileInput {
        model: Some("p:big".into()),
        thinking_level: Some("high".into()),
        tools: Some(vec!["read".into(), "shell".into()]),
        disallowed_tools: Some(vec!["team".into()]),
        skills: Some(vec!["media-generation".into()]),
        connectors: Some(vec!["figma".into()]),
        user_invocable: Some(false),
        model_invocable: Some(true),
        instructions: Some("  Cut it short.\n".into()),
        ..input("media")
    };

    let saved = save_in(d.path(), None, Source::Global, None, &full, &env()).unwrap();

    let file = std::fs::read_to_string(d.path().join("media.md")).unwrap();
    assert_eq!(
        file,
        "---\nname: media\ndescription: Edits video and makes thumbnails.\nmodel: p:big\nthinking_level: high\ntools: [read, shell]\ndisallowed-tools: [team]\nskills: [media-generation]\nconnectors: [figma]\nuser-invocable: false\n---\nCut it short.\n"
    );
    assert!(saved.warnings.is_empty(), "{:?}", saved.warnings);
    assert_eq!((saved.user_invocable, saved.model_invocable, saved.instructions.as_str()), (false, true, "Cut it short."));
    assert_eq!(ProfileCopy::from(&saved).connectors, Some(vec!["figma".into()]));
}

#[test]
fn text_that_is_not_plain_is_quoted_so_it_reads_back() {
    let d = tempfile::tempdir().unwrap();
    let tricky = ProfileInput { description: "Use it: for #1 media \"tasks\", yes".into(), ..input("media") };
    let saved = save_in(d.path(), None, Source::Global, None, &tricky, &env()).unwrap();
    assert_eq!(saved.description, "Use it: for #1 media \"tasks\", yes");
    let off = ProfileInput { description: "yes".into(), connectors: Some(vec![]), ..input("media") };
    let again = save_in(d.path(), None, Source::Global, Some("media"), &off, &env()).unwrap();
    assert_eq!((again.description.as_str(), again.connectors), ("yes", Some(vec![])));
}

#[test]
fn renaming_moves_the_file_and_a_taken_name_is_refused() {
    let d = tempfile::tempdir().unwrap();
    save_in(d.path(), None, Source::Global, None, &input("media"), &env()).unwrap();
    save_in(d.path(), None, Source::Global, None, &input("writer"), &env()).unwrap();
    assert!(save_in(d.path(), None, Source::Global, None, &input("media"), &env()).unwrap_err().contains("already exists"));
    assert!(save_in(d.path(), None, Source::Global, Some("writer"), &input("media"), &env()).unwrap_err().contains("already exists"));

    let renamed = save_in(d.path(), None, Source::Global, Some("media"), &input("video"), &env()).unwrap();

    assert!(renamed.path.ends_with("video.md") && !d.path().join("media.md").exists());
    assert!(save_in(d.path(), None, Source::Global, Some("gone"), &input("other"), &env()).unwrap_err().contains("no profile `gone`"));
}

#[test]
fn a_save_checks_the_name_the_description_and_the_tools() {
    let d = tempfile::tempdir().unwrap();
    let bad = |i: ProfileInput| save_in(d.path(), None, Source::Global, None, &i, &env()).unwrap_err();
    assert!(bad(input("Media")).contains("lowercase"));
    assert!(bad(input("a/b")).contains("lowercase"));
    assert!(bad(ProfileInput { description: "  ".into(), ..input("media") }).contains("description is required"));
    assert!(bad(ProfileInput { tools: Some(vec!["Task".into()]), ..input("media") }).contains("`Task` is not a tool"));
    assert!(bad(ProfileInput { thinking_level: Some("extreme".into()), ..input("media") }).contains("not a thinking level"));
    assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 0, "nothing is written");
}

#[cfg(unix)]
#[test]
fn a_project_folder_that_leads_outside_the_project_is_refused() {
    let d = tempfile::tempdir().unwrap();
    let (project, outside) = (d.path().join("project"), d.path().join("outside"));
    std::fs::create_dir_all(project.join(".agents")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, project.join(".agents/agents")).unwrap();

    let err = save_in(&project.join(".agents/agents"), Some(&project), Source::Project, None, &input("media"), &env()).unwrap_err();

    assert!(err.contains("outside the project"), "{err}");
    assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
}

#[cfg(unix)]
#[test]
fn a_profile_file_that_is_a_link_is_not_written_through() {
    let d = tempfile::tempdir().unwrap();
    let elsewhere = write(&d.path().join("elsewhere"), "shared.md", &profile("media", "Shared."));
    let dir = d.path().join("agents");
    std::fs::create_dir_all(&dir).unwrap();
    std::os::unix::fs::symlink(&elsewhere, dir.join("media.md")).unwrap();

    let err = save_in(&dir, None, Source::Global, Some("media"), &input("media"), &env()).unwrap_err();

    assert!(err.contains("is a link"), "{err}");
    assert!(std::fs::read_to_string(&elsewhere).unwrap().contains("Shared."));
}

#[test]
fn delete_removes_the_file_of_that_name() {
    let d = tempfile::tempdir().unwrap();
    save_in(d.path(), None, Source::Global, None, &input("media"), &env()).unwrap();
    delete_in(d.path(), None, "media", &env()).unwrap();
    assert!(!d.path().join("media.md").exists());
    assert!(delete_in(d.path(), None, "media", &env()).unwrap_err().contains("no profile `media`"));
}

#[test]
fn a_session_copy_limits_tools_by_allow_and_deny_lists() {
    let all = ProfileCopy::virtual_default();
    assert!(all.allows_tool("shell") && all.allows_tool("anything"));
    let listed = ProfileCopy { tools: Some(vec!["read".into(), "shell".into()]), disallowed_tools: vec!["shell".into()], ..all };
    assert!(listed.allows_tool("read") && !listed.allows_tool("shell") && !listed.allows_tool("patch"));
}

#[test]
fn the_default_profile_file_is_written_once_and_a_deleted_one_stays_deleted() {
    let d = tempfile::tempdir().unwrap();
    let (agents, settings) = (d.path().join("agents"), d.path().join("settings.yaml"));
    std::fs::write(&settings, "goals:\n  max_turns: 20\n").unwrap();

    assert!(ensure_default_file(&agents, &settings).unwrap());
    let file = agents.join("openagentd.md");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), DEFAULT_PROFILE);
    let loaded = load_from(None, &agents, &[]);
    let p = loaded.find(DEFAULT_NAME).expect("the shipped file is a profile");
    assert!(p.is_default && p.warnings.is_empty() && p.instructions.contains("nearest one wins"), "{p:?}");
    assert_eq!(appv3_core::runtime_settings::load_runtime_settings_from(&settings).unwrap().goals.max_turns(), 20, "the rest of settings.yaml is kept");

    std::fs::remove_file(&file).unwrap();
    assert!(!ensure_default_file(&agents, &settings).unwrap());
    assert!(!file.exists(), "a deleted file is not brought back");
}

#[test]
fn an_existing_default_profile_is_kept() {
    let d = tempfile::tempdir().unwrap();
    let (agents, settings) = (d.path().join("agents"), d.path().join("settings.yaml"));
    write(&agents, "openagentd.md", &profile("openagentd", "Mine."));

    assert!(!ensure_default_file(&agents, &settings).unwrap());

    assert!(std::fs::read_to_string(agents.join("openagentd.md")).unwrap().contains("Mine."));
    assert!(appv3_core::runtime_settings::load_runtime_settings_from(&settings).unwrap().default_agent_profile_created);
}
