use super::threshold::cached_custom_threshold;
use super::*;
use appv3_providers::mock::MockProvider;

mod folded_results;
mod overflow;
mod unfinished;

fn hook() -> SummarizationHook {
    hook_with(Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")])))
}

/// The per-model-call threshold read is served from memory until
/// `settings.yaml` changes, and picks the change up on the next call.
#[test]
fn custom_threshold_is_cached_until_settings_yaml_changes() {
    use std::time::{Duration, SystemTime};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("settings.yaml");
    let write = |value: &str, mtime: SystemTime| {
        std::fs::write(&path, format!("summarization:\n  prompt_token_threshold: {value}\n")).unwrap();
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(mtime).unwrap();
    };
    let saved = SystemTime::now() - Duration::from_secs(3600);

    write("15000", saved);
    assert_eq!(cached_custom_threshold(&path), Some(15_000));
    // Same size and mtime: the file is not re-parsed.
    write("16000", saved);
    assert_eq!(cached_custom_threshold(&path), Some(15_000), "unchanged file was re-parsed");
    // A save moves the mtime: the next call sees the new value.
    write("50000", saved + Duration::from_secs(60));
    assert_eq!(cached_custom_threshold(&path), Some(50_000));
    // A just-written file is always re-read, so two saves inside one
    // coarse mtime tick are not missed.
    let now = SystemTime::now();
    write("20000", now);
    assert_eq!(cached_custom_threshold(&path), Some(20_000));
    write("30000", now);
    assert_eq!(cached_custom_threshold(&path), Some(30_000));
    // Deleting the override falls back to the auto threshold.
    std::fs::remove_file(&path).unwrap();
    assert_eq!(cached_custom_threshold(&path), None);
}

fn hook_with(provider: Arc<MockProvider>) -> SummarizationHook {
    SummarizationHook {
        summariser: Summariser { provider, model_id: None, max_token_length: 0, context_window: None, longest_prompt: None },
        custom_threshold: Arc::new(|| Some(1)),
        summary_prompt: "test summary prompt".into(),
        min_since_last: 0,
        at_last_summary: Mutex::new(0),
        pending: Mutex::new(false),
        plan_dir: None,
        goals: None,
        on_summary: None,
        keep_brief: false,
        guard: None,
        failed_at: Mutex::new(None),
    }
}

/// A skill the user ran with `/name` stays through a summary, as one the
/// model loaded with the `skill` tool does: its first load only.
#[test]
fn a_skill_run_by_slash_command_is_kept_through_a_summary() {
    let skill_note = |name: &str| {
        let mut m = ChatMessage::user("Skill directory: /s\n\nbody");
        m.meta_mut().extra = Some(Map::from_iter([(crate::skills::invocation::SKILL_LOAD_EXTRA.to_string(), json!(name))]));
        m
    };
    let messages = vec![ChatMessage::user("/impeccable polish"), skill_note("impeccable"), ChatMessage::user("again"), skill_note("impeccable")];
    let kept = skill_tool_pairs(&messages, &[0, 1, 2, 3]);
    assert_eq!(kept, HashSet::from([1]));
}

/// A Plan/Code mode note an older release stored, as history loading yields it.
fn mode_note(mode: &str) -> ChatMessage {
    let mut m = ChatMessage::user(format!("<interaction_mode>\n## {mode} mode\n</interaction_mode>"));
    let meta = m.meta_mut();
    meta.kind = "note".into();
    meta.pinned = true;
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("interaction_mode".into(), json!(mode));
    extra.insert("interaction_mode_prompt".into(), json!(true));
    meta.extra = Some(extra);
    m
}

async fn compact(messages: Vec<ChatMessage>) -> AgentState {
    compact_with(&hook(), messages).await
}

fn ctx() -> RunContext {
    RunContext { session_id: None, run_id: "run".into(), agent_name: "test".into(), workspace: None }
}

#[test]
fn summarization_spans_name_their_session_and_workspace() {
    let with_ws = RunContext { session_id: Some("s-1".into()), run_id: "run".into(), agent_name: "lead".into(), workspace: Some("/w/app".into()) };
    let attrs: HashMap<&str, Value> = span_identity(&with_ws).into_iter().collect();
    assert_eq!(attrs["gen_ai.conversation.id"], "s-1");
    assert_eq!(attrs["gen_ai.agent.name"], "lead");
    assert_eq!(attrs["run_id"], "run");
    assert_eq!(attrs[WORKSPACE_ATTR], "/w/app");
    let attrs: HashMap<&str, Value> = span_identity(&ctx()).into_iter().collect();
    assert!(!attrs.contains_key(WORKSPACE_ATTR));
}

async fn compact_with(hook: &SummarizationHook, messages: Vec<ChatMessage>) -> AgentState {
    let mut state = AgentState::new(messages, String::new());
    assert!(hook.summarise(&ctx(), &mut state, "sys").await, "compaction did not run");
    state
}

fn find<'a>(state: &'a AgentState, content: &str) -> (usize, &'a ChatMessage) {
    state.messages.iter().enumerate().find(|(_, m)| m.content() == Some(content)).unwrap_or_else(|| panic!("no message {content:?}"))
}

fn summary_index(state: &AgentState) -> usize {
    state.messages.iter().position(|m| m.meta().is_summary()).expect("summary inserted")
}

fn visible(state: &AgentState, content: &str) -> bool {
    state.messages_for_llm().iter().any(|m| m.content() == Some(content))
}

/// Compacting a Plan-mode session must not drop the Plan instructions: the
/// note is appended once per switch and not re-added while it exists in
/// history, so losing it leaves the model without the read-only workflow
/// and plan tools for the rest of the mode.
/// `/compact` and idle compaction mark their summary `forced`, so the UI
/// can show it apart from the reply before it; auto-compaction does not.
#[tokio::test]
async fn forced_compaction_marks_its_summary() {
    let history = || vec![ChatMessage::user("Fix it."), ChatMessage::assistant("Fixed.")];
    let forced_of = |state: &AgentState| {
        let summary = &state.messages[summary_index(state)];
        summary.meta().extra.as_ref().and_then(|e| e.get("forced")).cloned()
    };

    let auto = compact(history()).await;
    assert_eq!(forced_of(&auto), None);

    let mut state = AgentState::new(history(), String::new());
    state.mode = RunMode::Compaction;
    assert!(hook().summarise(&ctx(), &mut state, "sys").await, "compaction did not run");
    assert_eq!(forced_of(&state), Some(json!(true)));
}

/// Anthropic binds a signed thinking block to the conversation before
/// it. Our summary replaces that conversation, so a reply kept for the skill
/// it loaded fails with "bound to a different conversation" if it is sent
/// with its old thinking.
#[tokio::test]
async fn a_reply_kept_for_its_skill_loses_its_signed_thinking() {
    let [call, result] = tool_turn("s1", "skill", json!({"skill_name": "deploy"}), "SKILL BODY");
    let thought = |text: &str| {
        let mut a = appv3_providers::AssistantMessage {
            content: Some(text.into()),
            tool_calls: call.as_assistant().unwrap().tool_calls.clone(),
            reasoning_content: Some("why".into()),
            reasoning_signature: Some("sig".into()),
            raw_content_blocks: Some(vec![json!({"type": "thinking", "thinking": "why", "signature": "sig"}), json!({"type": "text", "text": text})]),
            ..Default::default()
        };
        let mut extra = Map::new();
        extra.insert("reasoning_signature".into(), json!("sig"));
        a.meta.extra = Some(extra);
        ChatMessage::Assistant(a)
    };

    let state = compact(vec![ChatMessage::user("one"), thought("Loading it."), result]).await;

    let (_, kept) = find(&state, "Loading it.");
    assert!(!kept.meta().exclude_from_context);
    let ChatMessage::Assistant(a) = kept else { panic!("not an assistant message") };
    assert_eq!(a.reasoning_signature, None);
    assert_eq!(a.raw_content_blocks.as_deref(), Some(&[json!({"type": "text", "text": "Loading it."})][..]));
    assert_eq!(a.reasoning_content.as_deref(), Some("why"), "the readable reasoning stays");
    assert!(a.meta.extra.as_ref().is_none_or(|e| !e.contains_key("reasoning_signature")));
}

const PLAN: &str = "## Steps\n1. Build\n2. Test";

fn save_plan(dir: &std::path::Path, body: &str) {
    plan::save_agent(dir, plan::PlanTarget::DataDir, plan::PlanChange::Write(body)).unwrap();
}

fn plan_notes(state: &AgentState) -> Vec<(usize, &ChatMessage)> {
    state.messages.iter().enumerate().filter(|(_, m)| extra_truthy(m, plan::SESSION_PLAN_KEY)).collect()
}

fn summariser_request(provider: &MockProvider, call: usize) -> Vec<ChatMessage> {
    provider.calls.lock().unwrap()[call].0.clone()
}

#[tokio::test]
async fn image_compaction_bounds_only_the_request_in_both_modes() {
    use appv3_providers::ContentBlock;
    let image = ContentBlock::ImageData { data: "A".repeat(12 * 1024 * 1024).into(), media_type: "image/png".into() };
    for forced in [false, true] {
        let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
        let [call, mut result] = tool_turn("r", "read", json!({"path":"image.png"}), "read image");
        let ChatMessage::Tool { parts, .. } = &mut result else { unreachable!() };
        *parts = Some(vec![image.clone(); 3]);
        let mut state = AgentState::new(vec![ChatMessage::user("inspect"), call, result], String::new());
        if forced {
            state.mode = RunMode::Compaction;
        }
        assert!(hook_with(provider.clone()).summarise(&ctx(), &mut state, "sys").await);
        let request = summariser_request(&provider, 0);
        let count = |msgs: &[ChatMessage]| {
            msgs.iter()
                .map(|m| match m {
                    ChatMessage::Tool { parts: Some(p), .. } => p.iter().filter(|b| **b == image).count(),
                    _ => 0,
                })
                .sum::<usize>()
        };
        assert_eq!(count(&request), 2);
        assert_eq!(count(&state.messages), 3);
        assert_eq!(count(&state.messages_for_llm()), 0);
    }
}

/// A `<workspace>` or `<project_instructions>` note as
/// `workspace_note::transition` saves it and history loading yields it.
fn workspace_note(key: &str, text: &str) -> ChatMessage {
    let mut m = ChatMessage::user(text);
    let meta = m.meta_mut();
    meta.kind = "note".into();
    meta.pinned = true;
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert(key.into(), json!("/repo"));
    meta.extra = Some(extra);
    m
}

const WS: &str = "<workspace>\nYour workspace root is `/repo`.\n</workspace>";
const RULES: &str = "<project_instructions source=\"AGENTS.md\">\nRun make verify.\n</project_instructions>";
const MEMORY: &str = "<openagentd_memory>\n  <global_preferences>\nUse Bun.\n  </global_preferences>\n</openagentd_memory>";
const GLOBAL: &str = "<global_instructions>\nWrite plain prose.\n</global_instructions>";
const DAY1: &str = "<current_date>2031-03-10 (UTC)</current_date>";
const DAY2: &str = "<current_date>2031-03-11 (UTC)</current_date>";
const ATTRIBUTION: &str = "<attribution>Commit and pull request instructions.</attribution>";

/// The workspace root, instructions, memory, date and attribution are said
/// once, so a summary must not take them away: all stay where they
/// were, pinned, before the summary, through every compaction.
#[tokio::test]
async fn workspace_and_project_instructions_stay_through_compaction() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary one."), MockProvider::text("Summary two.")]));
    let hook = hook_with(provider.clone());
    let mut state = compact_with(
        &hook,
        vec![
            workspace_note(appv3_db::WORKSPACE_NOTE_KEY, WS),
            workspace_note(appv3_db::PROJECT_INSTRUCTIONS_KEY, RULES),
            workspace_note(appv3_db::GLOBAL_INSTRUCTIONS_KEY, GLOBAL),
            workspace_note(appv3_db::MEMORY_NOTE_KEY, MEMORY),
            workspace_note(appv3_db::DATE_NOTE_KEY, DAY1),
            workspace_note(appv3_db::ATTRIBUTION_NOTE_KEY, ATTRIBUTION),
            ChatMessage::user("Fix it."),
            ChatMessage::assistant("Fixed."),
        ],
    )
    .await;
    state.messages.push(ChatMessage::user("Now test it."));
    state.messages.push(ChatMessage::assistant("Tests pass."));
    let main = main_turn_wire(&state, "sys");
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);

    assert_extends_main_turn(&summariser_request(&provider, 1), &main);
    let llm = state.messages_for_llm();
    let texts: Vec<&str> = llm.iter().filter_map(|m| m.content()).collect();
    assert_eq!(&texts[..6], [WS, RULES, GLOBAL, MEMORY, DAY1, ATTRIBUTION], "the conversation still opens with the notes: {texts:?}");
    for text in [WS, RULES, GLOBAL, MEMORY, DAY1, ATTRIBUTION] {
        let (i, kept) = find(&state, text);
        assert!(kept.meta().pinned && i < summary_index(&state), "{text}");
    }
    assert!(!visible(&state, "Fix it.") && !visible(&state, "Now test it."));
}

/// After a move to another repository, or a new day, the newest notes are
/// the ones that hold; the earlier ones compact like any message.
#[tokio::test]
async fn only_the_newest_workspace_and_instructions_notes_survive_compaction() {
    let (ws2, rules2) = ("<workspace>\nYour workspace is now `/other`.\n</workspace>", "<project_instructions source=\"AGENTS.md\">\nOther rule.\n</project_instructions>");
    let state = compact(vec![
        workspace_note(appv3_db::WORKSPACE_NOTE_KEY, WS),
        workspace_note(appv3_db::PROJECT_INSTRUCTIONS_KEY, RULES),
        workspace_note(appv3_db::DATE_NOTE_KEY, DAY1),
        ChatMessage::user("Fix it."),
        ChatMessage::assistant("Fixed."),
        workspace_note(appv3_db::WORKSPACE_NOTE_KEY, ws2),
        workspace_note(appv3_db::PROJECT_INSTRUCTIONS_KEY, rules2),
        workspace_note(appv3_db::DATE_NOTE_KEY, DAY2),
        ChatMessage::user("Port it."),
        ChatMessage::assistant("Ported."),
    ])
    .await;

    assert!(visible(&state, ws2) && visible(&state, rules2) && visible(&state, DAY2));
    for old in [WS, RULES, DAY1] {
        assert!(!visible(&state, old), "{old}");
        assert!(!find(&state, old).1.meta().pinned, "{old}");
    }
}

/// A skills note as `skills_note::ensure` saves it.
fn skills_note(text: &str, full: bool, skills: &[(&str, &str)]) -> ChatMessage {
    let record = crate::skills_note::Record { full, skills: skills.iter().map(|(n, d)| (n.to_string(), d.to_string())).collect() };
    let mut m = workspace_note(appv3_db::SKILLS_NOTE_KEY, text);
    m.meta_mut().extra.as_mut().unwrap().insert(appv3_db::SKILLS_NOTE_KEY.into(), serde_json::to_value(&record).unwrap());
    m
}

/// The newest skills note folded away keeps its place when it lists every
/// skill; a change note is replaced by a full list just before the summary,
/// so the conversation never holds a change without the list it changes.
#[tokio::test]
async fn compaction_keeps_a_full_skill_list() {
    let (full, delta) = ("<available_skills>\nFULL deploy\n</available_skills>", "<available_skills>\nADDED review\n</available_skills>");
    let kept = compact(vec![skills_note(full, true, &[("deploy", "Ship.")]), ChatMessage::user("Fix it."), ChatMessage::assistant("Fixed.")]).await;
    let (i, note) = find(&kept, full);
    assert!(visible(&kept, full) && note.meta().pinned && i < summary_index(&kept));

    let state = compact(vec![
        skills_note(full, true, &[("deploy", "Ship.")]),
        ChatMessage::user("Fix it."),
        ChatMessage::assistant("Fixed."),
        skills_note(delta, false, &[("deploy", "Ship."), ("review", "Review.")]),
        ChatMessage::user("Port it."),
        ChatMessage::assistant("Ported."),
    ])
    .await;
    assert!(!visible(&state, full) && !visible(&state, delta), "both folded away");
    let restated = crate::skills_note::full_text(&[("deploy".to_string(), "Ship.".to_string()), ("review".into(), "Review.".into())].into_iter().collect());
    let (i, note) = find(&state, &restated);
    assert!(visible(&state, &restated) && note.meta().pinned && i + 1 == summary_index(&state), "a full list right before the summary");
    assert!(crate::skills_note::Record::of(note.meta().extra.as_ref()).is_some_and(|r| r.full));
}

/// An agents note as `agents_note::ensure` saves it.
fn agents_note(text: &str, full: bool, agents: &[(&str, &str)]) -> ChatMessage {
    let record = crate::agents_note::Record { full, agents: agents.iter().map(|(n, d)| (n.to_string(), d.to_string())).collect() };
    let mut m = workspace_note(appv3_db::AGENTS_NOTE_KEY, text);
    m.meta_mut().extra.as_mut().unwrap().insert(appv3_db::AGENTS_NOTE_KEY.into(), serde_json::to_value(&record).unwrap());
    m
}

/// The agents list is kept like the skills list: a full note stays, a change
/// note is replaced by a full list before the summary.
#[tokio::test]
async fn compaction_keeps_a_full_agent_list() {
    let (full, delta) = ("<agents>\nFULL media\n</agents>", "<agents>\nADDED writer\n</agents>");
    let kept = compact(vec![agents_note(full, true, &[("media", "Edits video.")]), ChatMessage::user("Fix it."), ChatMessage::assistant("Fixed.")]).await;
    let (i, note) = find(&kept, full);
    assert!(visible(&kept, full) && note.meta().pinned && i < summary_index(&kept));

    let state = compact(vec![
        agents_note(full, true, &[("media", "Edits video.")]),
        ChatMessage::user("Fix it."),
        ChatMessage::assistant("Fixed."),
        agents_note(delta, false, &[("media", "Edits video."), ("writer", "Writes docs.")]),
        ChatMessage::user("Port it."),
        ChatMessage::assistant("Ported."),
    ])
    .await;
    assert!(!visible(&state, full) && !visible(&state, delta), "both folded away");
    let restated = crate::agents_note::full_text(&[("media".to_string(), "Edits video.".to_string()), ("writer".into(), "Writes docs.".into())].into_iter().collect());
    let (i, note) = find(&state, &restated);
    assert!(visible(&state, &restated) && note.meta().pinned && i + 1 == summary_index(&state), "a full list right before the summary");
}

/// The summary records what the agent said it started; only the runtime
/// knows what still runs.
#[cfg(unix)]
#[tokio::test]
async fn compaction_lists_the_background_commands_still_running_after_the_summary() {
    use appv3_tools::jobs;
    let dir = tempfile::tempdir().unwrap();
    let mut cmd = tokio::process::Command::new("sleep");
    cmd.arg("30").stdin(std::process::Stdio::null()).process_group(0);
    let spec = jobs::Start { session_id: "s-compact", dir: dir.path().join(jobs::DIR), command: "make dev", description: "", wait: false, reports: true, check_in: None };
    let job = jobs::start(cmd, spec).unwrap();
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary one."), MockProvider::text("Summary two.")]));
    let hook = hook_with(provider);
    let ctx = RunContext { session_id: Some("s-compact".into()), ..ctx() };
    let mut state = AgentState::new(vec![ChatMessage::user("Start the server."), ChatMessage::assistant("Started.")], String::new());
    assert!(hook.summarise(&ctx, &mut state, "sys").await);

    let notes = |state: &AgentState| state.messages.iter().enumerate().filter(|(_, m)| extra_truthy(m, BACKGROUND_COMMANDS_KEY)).map(|(i, m)| (i, m.clone())).collect::<Vec<_>>();
    let first = notes(&state);
    assert_eq!(first.len(), 1);
    let (at, note) = &first[0];
    assert_eq!(*at, summary_index(&state) + 1, "the note is read after the summary");
    assert_eq!((note.meta().kind.as_str(), note.meta().pinned, extra_truthy(note, "hidden_from_user")), ("note", false, true));
    let text = note.content().unwrap();
    assert!(text.starts_with("<background_commands>\n") && text.contains("- command 1 (`make dev`), started ") && text.contains(&job.log_path.display().to_string()), "{text}");

    // Once it has ended, the next compaction writes no note, and the old one is summarised away.
    assert!(jobs::stop("s-compact", job.number, jobs::End::SessionDeleted).await.is_some());
    state.messages.push(ChatMessage::user("Go on."));
    state.messages.push(ChatMessage::assistant("Done."));
    assert!(hook.summarise(&ctx, &mut state, "sys").await);
    assert!(notes(&state).iter().all(|(_, m)| m.meta().exclude_from_context), "a stale note stayed in context");
}

/// A summary keeps no assistant message verbatim, so without the
/// note the approved plan only survived as summary bullets and the agent
/// drifted off it after compaction.
#[tokio::test]
async fn compaction_restates_the_saved_plan_before_the_summary() {
    let dir = tempfile::tempdir().unwrap();
    save_plan(dir.path(), PLAN);
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let hook = hook_with(provider.clone()).with_plan_dir(dir.path().to_path_buf());
    let state =
        compact_with(&hook, vec![mode_note("code"), ChatMessage::user("Plan it."), ChatMessage::assistant("Plan submitted."), ChatMessage::assistant("Implementing step 1.")])
            .await;

    let notes = plan_notes(&state);
    assert_eq!(notes.len(), 1);
    let (idx, note) = notes[0];
    assert!(note.meta().pinned && !note.meta().exclude_from_context);
    assert_eq!(note.meta().kind, "note");
    assert_eq!(idx + 1, summary_index(&state), "the summary is read after the plan");
    assert!(note.content().unwrap().contains(&format!("\n{PLAN}\n</session_plan>")));

    let request = summariser_request(&provider, 0);
    assert!(request.last().unwrap().content().unwrap().ends_with(plan::PLAN_SUMMARY_RULE));
}

#[tokio::test]
async fn a_later_compaction_replaces_the_plan_note() {
    let dir = tempfile::tempdir().unwrap();
    save_plan(dir.path(), PLAN);
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary one."), MockProvider::text("Summary two.")]));
    let hook = hook_with(provider.clone()).with_plan_dir(dir.path().to_path_buf());
    let mut state = compact_with(&hook, vec![ChatMessage::user("Plan it."), ChatMessage::assistant("Plan written.")]).await;
    save_plan(dir.path(), "## Steps\n1. Build\n2. Test\n3. Ship");
    state.messages.push(ChatMessage::user("Add a ship step."));
    state.messages.push(ChatMessage::assistant("Added."));
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);

    let notes = plan_notes(&state);
    assert_eq!(notes.len(), 2);
    let (old, new) = (notes[0].1, notes[1].1);
    assert!(old.meta().exclude_from_context && !old.meta().pinned);
    assert!(new.meta().pinned && !new.meta().exclude_from_context);
    assert!(new.content().unwrap().contains("3. Ship"));
    let request = summariser_request(&provider, 1);
    assert!(request.iter().any(|m| m.content().is_some_and(|c| c.contains("<session_plan path="))), "the old note was cut from the summariser's history");
}

/// What a main turn sends for `state`: the system prompt, then the
/// visible history (`stream_and_assemble`).
fn main_turn_wire(state: &AgentState, system: &str) -> Vec<ChatMessage> {
    let mut wire = vec![ChatMessage::system(system)];
    wire.extend(state.messages_for_llm());
    merge_consecutive_user_messages(wire)
}

/// The summary request must be the main turn's request plus the summary
/// instruction, or it cannot read the prompt cache the turn just wrote.
fn assert_extends_main_turn(request: &[ChatMessage], main: &[ChatMessage]) {
    assert_eq!(request.len(), main.len() + 1, "the summary request is not the main turn plus one instruction");
    for (i, (sent, cached)) in request.iter().zip(main).enumerate() {
        assert_eq!(sent, cached, "the summary request rewrites message {i} of the main turn");
    }
}

/// A live goal's pinned rules note, as `goal::note_extra` marks it.
fn goal_note() -> ChatMessage {
    let mut m = ChatMessage::user("<session_goal>\nShip the settings redesign.\n</session_goal>");
    let meta = m.meta_mut();
    meta.kind = "note".into();
    meta.pinned = true;
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert("goal_note".into(), json!(true));
    meta.extra = Some(extra);
    m
}

#[tokio::test]
async fn summary_request_extends_the_main_turn_with_a_live_goal_note() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let hook = hook_with(provider.clone());
    let mut state = AgentState::new(
        vec![mode_note("code"), goal_note(), ChatMessage::user("Redesign settings."), ChatMessage::assistant("Step 1 done."), ChatMessage::assistant("Step 2 done.")],
        String::new(),
    );
    let main = main_turn_wire(&state, "sys");
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);

    assert_extends_main_turn(&summariser_request(&provider, 0), &main);
}

#[tokio::test]
async fn second_summary_request_extends_the_main_turn_with_the_plan_note() {
    let dir = tempfile::tempdir().unwrap();
    save_plan(dir.path(), PLAN);
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary one."), MockProvider::text("Summary two.")]));
    let hook = hook_with(provider.clone()).with_plan_dir(dir.path().to_path_buf());
    let mut state = compact_with(&hook, vec![mode_note("code"), ChatMessage::user("Build it."), ChatMessage::assistant("Building.")]).await;
    state.messages.push(ChatMessage::user("Now test it."));
    state.messages.push(ChatMessage::assistant("Tests pass."));
    let main = main_turn_wire(&state, "sys");
    assert!(main.iter().any(|m| m.content().is_some_and(|c| c.contains("<session_plan path="))), "the main turn sends the restated plan");
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);

    assert_extends_main_turn(&summariser_request(&provider, 1), &main);
}

#[tokio::test]
async fn live_goal_note_is_summarised_like_any_message() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let hook = hook_with(provider.clone());
    let note = goal_note();
    let note_text = note.content().unwrap().to_string();
    let mut state = AgentState::new(vec![note, ChatMessage::user("Redesign settings."), ChatMessage::assistant("Step 1 done.")], String::new());
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);

    assert!(summariser_request(&provider, 0).iter().any(|m| m.content().is_some_and(|c| c.contains(&note_text))), "the summariser did not read the goal note");
    assert!(!visible(&state, &note_text), "the summary replaces the goal note");
    assert!(!find(&state, &note_text).1.meta().pinned);
}

/// The goal's rules come back from its row ([`crate::goal::carry_note`]), so
/// a summary that copied them too would leave two versions of them.
#[test]
fn summary_prompts_leave_the_goal_note_to_the_runtime() {
    for key in ["summary_coding", "summary_chat"] {
        assert!(prompts::s(key).contains("Do not copy a `<session_goal>` note"), "{key}");
        assert!(!prompts::s(key).contains("copied verbatim, tags included") && !prompts::s(key).contains("copy that note verbatim"), "{key}");
    }
    assert!(prompts::s("runtime_notes").contains("`<session_goal>`"));
}

/// Each summary is followed by the rules of the goal the session has then,
/// from the goal's row: what the summariser wrote does not decide them.
#[tokio::test]
async fn compaction_restates_only_a_live_goal() {
    let dir = tempfile::tempdir().unwrap();
    let pool = appv3_db::create_pool(dir.path().join("t.db")).await.unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    let ctx = RunContext { session_id: Some(sid.clone()), ..ctx() };
    let hook = hook_with(Arc::new(MockProvider::new((1..=5).map(|n| MockProvider::text(&format!("Summary {n}."))).collect()))).with_goals(pool.clone());
    let mut state = AgentState::new(vec![ChatMessage::user("Go."), ChatMessage::assistant("Working.")], String::new());
    // The visible goal notes after one more summary, which must be read after it.
    let restated = async |state: &mut AgentState| -> Vec<String> {
        state.messages.push(ChatMessage::assistant("More work."));
        assert!(hook.summarise(&ctx, state, "sys").await);
        let shown = state.messages_for_llm();
        let summary = shown.iter().rposition(|m| m.meta().is_summary()).unwrap();
        let notes: Vec<usize> = (0..shown.len()).filter(|&i| shown[i].content().is_some_and(|c| c.contains("<session_goal>"))).collect();
        assert!(notes.iter().all(|&i| i > summary), "read after the summary");
        notes.into_iter().map(|i| shown[i].content().unwrap().to_string()).collect()
    };
    assert!(restated(&mut state).await.is_empty(), "no goal, no note");

    let mut goal = appv3_db::insert_session_goal(&pool, &sid, "tests pass", 50).await.unwrap();
    for _ in 0..2 {
        let notes = restated(&mut state).await;
        assert_eq!(notes.len(), 1, "one current copy, however many summaries");
        assert!(notes[0].contains("<objective>\ntests pass\n</objective>") && !notes[0].contains("<goal_paused>"), "{}", notes[0]);
    }

    (goal.status, goal.pause_reason) = ("paused".into(), Some("user".into()));
    let mut goal = appv3_db::save_session_goal(&pool, &goal).await.unwrap().unwrap();
    let paused = restated(&mut state).await;
    assert!(paused.len() == 1 && paused[0].contains("<goal_paused>"), "{paused:?}");

    (goal.status, goal.pause_reason, goal.ended_at) = ("achieved".into(), None, Some(goal.updated_at.clone()));
    appv3_db::save_session_goal(&pool, &goal).await.unwrap().unwrap();
    assert!(restated(&mut state).await.is_empty(), "an ended goal is not restated");
}

#[tokio::test]
async fn no_plan_file_adds_no_note_or_rule() {
    let dir = tempfile::tempdir().unwrap();
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let hook = hook_with(provider.clone()).with_plan_dir(dir.path().to_path_buf());
    let state = compact_with(&hook, vec![ChatMessage::user("Hi."), ChatMessage::assistant("Hello.")]).await;
    assert!(plan_notes(&state).is_empty());
    assert!(!summariser_request(&provider, 0).last().unwrap().content().unwrap().contains(plan::PLAN_SUMMARY_RULE));
}

/// A mid-turn compaction leaves the agent resuming from the summary
/// alone. A bare `## Goal…` user message reads like a new request, so
/// the model sees it framed as a handoff; the stored row (and the UI)
/// keep the plain summary.
#[tokio::test]
async fn the_model_sees_the_summary_framed_as_a_handoff() {
    let state = compact(vec![ChatMessage::user("Fix the login bug."), ChatMessage::assistant("Reading auth.rs.")]).await;
    let stored = &state.messages[summary_index(&state)];
    assert_eq!(stored.content(), Some("Summary."), "the stored summary must stay unwrapped");

    let sent = state.messages_for_llm();
    let summary = sent.iter().find(|m| m.meta().is_summary()).expect("summary sent");
    let text = summary.content().unwrap();
    assert!(text.starts_with("<conversation_summary>\nSummary.\n</conversation_summary>\n"), "{text}");
    assert!(text.contains("not a new message from the human"), "{text}");
}

/// The summariser shares the main turn's prompt-cache prefix, so a prior
/// summary must reach it exactly as the main model saw it.
#[tokio::test]
async fn the_summariser_sees_a_prior_summary_as_the_main_model_did() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary one."), MockProvider::text("Summary two.")]));
    let hook = hook_with(provider.clone());
    let mut state = compact_with(&hook, vec![ChatMessage::user("Fix the login bug."), ChatMessage::assistant("Reading auth.rs.")]).await;
    let main_view = state.messages_for_llm().into_iter().find(|m| m.meta().is_summary()).unwrap();
    state.messages.push(ChatMessage::user("Also fix logout."));
    state.messages.push(ChatMessage::assistant("On it."));
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);

    let request = summariser_request(&provider, 1);
    let prior = request.iter().find(|m| m.content().is_some_and(|c| c.contains("Summary one."))).expect("prior summary in request");
    // Consecutive user turns are merged, so the next request follows it.
    assert!(prior.content().unwrap().starts_with(main_view.content().unwrap()), "{:?}", prior.content());
}

/// The handoff needs the verbatim latest request (a summary keeps no message
/// verbatim) and the user's open task list, which otherwise shrinks to a
/// one-line paraphrase and has to be pasted in again.
#[test]
fn coding_summary_template_keeps_sections_in_order() {
    let prompt = prompts::s("summary_coding");
    let headings = [
        "## Goal",
        "## Latest Human Request",
        "## Constraints & Preferences",
        "## Progress",
        "### Done",
        "### In Progress",
        "### Blocked",
        "## Key Decisions",
        "## Next Steps",
        "## Open Work From the Human",
        "## Critical Context",
        "## Relevant Files",
    ];
    let mut at = 0;
    for h in headings {
        let i = prompt[at..].find(&format!("\n{h}\n")).unwrap_or_else(|| panic!("{h} missing or out of order"));
        at += i + 1;
    }
    assert!(prompt.contains("Start your response with exactly `## Goal`."));
}

/// "Make the second one shorter" needs the text the assistant last wrote,
/// and the summary is all that is left of it.
#[test]
fn chat_summary_quotes_a_draft_the_user_may_still_refer_to() {
    let prompt = prompts::s("summary_chat");
    assert!(prompt.contains("quote a draft, a list of options, or an open question verbatim"));
}

#[test]
fn plan_rule_keeps_plan_steps_out_of_open_work() {
    assert!(plan::PLAN_SUMMARY_RULE.contains("Open Work From the Human"));
}

/// The summariser's final instruction: the only message the hint may change.
fn summary_instruction(provider: &MockProvider, call: usize) -> String {
    summariser_request(provider, call).last().unwrap().content().unwrap().to_string()
}

/// After a plan approval the newest user-role message is the Code-mode
/// note, and summaries quoted it (or the approval) as the user's latest
/// request; a retitle then named the session after it.
#[tokio::test]
async fn the_summariser_is_told_which_message_the_user_wrote() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let hook = hook_with(provider.clone());
    compact_with(
        &hook,
        vec![ChatMessage::user("Plan the login fix."), ChatMessage::assistant("Plan submitted."), mode_note("code"), ChatMessage::assistant("Implementing step 1.")],
    )
    .await;

    let instruction = summary_instruction(&provider, 0);
    assert!(instruction.contains("<latest_human_message>\nPlan the login fix.\n</latest_human_message>"), "{instruction}");
    assert!(instruction.contains("`<session_goal>`"), "the runtime notes are named: {instruction}");
    // The hint rides on the final instruction only, so the conversation
    // before it still matches the main turn's prompt-cache prefix.
    let request = summariser_request(&provider, 0);
    assert!(!request[..request.len() - 1].iter().any(|m| m.content().is_some_and(|c| c.contains("latest_human_message"))));
}

#[tokio::test]
async fn a_goal_reminder_is_not_the_latest_request() {
    let mut reminder = ChatMessage::user("<goal_reminder turn=\"2\">\nKeep working.\n</goal_reminder>");
    let mut extra = Map::new();
    extra.insert("goal_turn".into(), json!({"turn": 2}));
    reminder.meta_mut().extra = Some(extra);
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    compact_with(
        &hook_with(provider.clone()),
        vec![ChatMessage::user("Make the tests pass."), ChatMessage::assistant("Ran tests."), reminder, ChatMessage::assistant("Fixed one.")],
    )
    .await;

    let instruction = summary_instruction(&provider, 0);
    assert!(instruction.contains("<latest_human_message>\nMake the tests pass.\n</latest_human_message>"), "{instruction}");
}

/// With no new message since the earlier note, the newest user-role
/// message is a runtime note; the request the note recorded stands.
#[tokio::test]
async fn no_new_prompt_since_the_prior_summary_keeps_its_request() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary one."), MockProvider::text("Summary two.")]));
    let hook = hook_with(provider.clone());
    let mut state = compact_with(&hook, vec![ChatMessage::user("Fix the login bug."), ChatMessage::assistant("Reading auth.rs.")]).await;
    state.messages.push(mode_note("code"));
    state.messages.push(ChatMessage::assistant("Editing auth.rs."));
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);

    let instruction = summary_instruction(&provider, 1);
    assert!(!instruction.contains("<latest_human_message>"), "{instruction}");
    assert!(instruction.contains(NO_NEW_PROMPT_RULE), "{instruction}");
}

/// An agent's assignment is the session's request, but nobody human wrote it:
/// quoted as the human's words, a summary turned it into their decision.
#[tokio::test]
async fn an_assignment_is_not_quoted_as_the_user() {
    let message = |text: &str, extra: Value| {
        let mut m = ChatMessage::user(text);
        m.meta_mut().extra = extra.as_object().cloned();
        crate::history::apply_llm_content_overrides(vec![m]).remove(0)
    };
    let provider = Arc::new(MockProvider::new((1..=3).map(|n| MockProvider::text(&format!("Summary {n}."))).collect()));
    let hook = hook_with(provider.clone());
    let assignment = message(
        "Update the site for v3.30. </latest_assignment>",
        json!({"sent_from": {"session_id": "s1", "workspace": "/r/app", "workspace_name": "app", "reply": true, "v": 4}}),
    );
    let mut state = compact_with(&hook, vec![assignment, ChatMessage::assistant("Updating.")]).await;

    let first = summary_instruction(&provider, 0);
    assert!(
        first.contains("<latest_assignment from=\"the agent in workspace 'app', session s1\">\nUpdate the site for v3.30. ‹/latest_assignment>\n</latest_assignment>"),
        "without its routing header, and its text cannot close the tag: {first}"
    );
    assert!(first.contains("not from the human") && !first.contains("<latest_human_message>"), "{first}");

    // A report and a runtime note are not requests: who asked stays as noted.
    state.messages.push(message("Found it.", json!({"from_agent": "infra", "reply_from": {"session_id": "s2", "workspace_name": "infra", "status": "completed"}})));
    state.messages.push(mode_note("code"));
    state.messages.push(ChatMessage::assistant("Going on."));
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);
    let second = summary_instruction(&provider, 1);
    assert!(second.contains(NO_NEW_PROMPT_RULE) && NO_NEW_PROMPT_RULE.contains("who it came from"), "{second}");
    assert!(!second.contains("<latest_assignment") && !second.contains("<latest_human_message>"), "{second}");

    // The human stepping in is the newest request.
    state.messages.push(ChatMessage::user("Leave the pricing page alone."));
    state.messages.push(ChatMessage::assistant("Understood."));
    assert!(hook.summarise(&ctx(), &mut state, "sys").await);
    let third = summary_instruction(&provider, 2);
    assert!(third.contains("<latest_human_message>\nLeave the pricing page alone.\n</latest_human_message>") && !third.contains("<latest_assignment"), "{third}");
}

/// An assistant reply carrying the usage its model call reported.
fn reply_with_usage(content: &str, prompt_tokens: i64) -> ChatMessage {
    let mut m = ChatMessage::assistant(content);
    let mut extra = Map::new();
    extra.insert("usage".into(), json!({"input": prompt_tokens, "output": 100}));
    m.meta_mut().extra = Some(extra);
    m
}

/// A fork's first chat message is a row copied from its sender, not the
/// task: summarising must keep the task, which carries the fork header.
#[tokio::test]
async fn a_fork_keeps_its_task_not_the_first_copied_prompt() {
    let with_extra = |text: &str, key: &str, value: Value| {
        let mut m = ChatMessage::user(text);
        let mut extra = Map::new();
        extra.insert(key.into(), value);
        m.meta_mut().extra = Some(extra);
        m
    };
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let hook = hook_with(provider).keeping_brief();
    let state = compact_with(
        &hook,
        vec![
            with_extra("Build it.", crate::delegation::engine::FORKED_FROM, json!("lead")),
            ChatMessage::assistant("Planning."),
            with_extra("Run the build.", "sent_from", json!({"session_id": "lead", "reply": true, "start": "fork"})),
            ChatMessage::assistant("Running."),
            ChatMessage::assistant("Still running."),
        ],
    )
    .await;

    assert!(visible(&state, "Run the build."), "the task was summarised away");
    assert!(!visible(&state, "Build it."), "a copied prompt was kept as the brief");
}

fn sent_max_tokens(provider: &MockProvider, call: usize) -> Option<i64> {
    provider.calls.lock().unwrap()[call].2.get("max_tokens").and_then(|v| v.as_i64())
}

/// Issue #425: a 262k-context model compacting a 246k-token history was
/// asked for a summary larger than the 15.4k tokens left in its context.
#[tokio::test]
async fn summary_budget_shrinks_to_the_room_left_in_the_context() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let mut hook = hook_with(provider.clone());
    hook.summariser.max_token_length = DEFAULT_MAX_TOKEN_LENGTH;
    hook.summariser.context_window = Some(262_144);
    let history = "x".repeat(700_000);
    compact_with(&hook, vec![ChatMessage::user(history), reply_with_usage("Done.", 246_735)]).await;

    let sent = sent_max_tokens(&provider, 0).expect("max_tokens sent");
    assert!(sent <= 262_144 - 246_735, "max_tokens {sent} does not fit the context");
    assert!(sent >= MIN_SUMMARY_TOKENS, "max_tokens {sent} leaves no room for a summary");
}

#[tokio::test]
async fn summary_budget_keeps_the_cap_when_the_context_has_room() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let mut hook = hook_with(provider.clone());
    hook.summariser.max_token_length = DEFAULT_MAX_TOKEN_LENGTH;
    hook.summariser.context_window = Some(262_144);
    compact_with(&hook, vec![ChatMessage::user("x".repeat(40_000)), reply_with_usage("Done.", 12_000)]).await;
    assert_eq!(sent_max_tokens(&provider, 0), Some(DEFAULT_MAX_TOKEN_LENGTH));
}

/// The reporter's model is not in the registry: a fixed cap could not be
/// checked against the room left, so the provider picks the budget.
#[tokio::test]
async fn unknown_context_window_sends_no_max_tokens() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]));
    let mut hook = hook_with(provider.clone());
    hook.summariser.max_token_length = DEFAULT_MAX_TOKEN_LENGTH;
    compact_with(&hook, vec![ChatMessage::user("Hi."), reply_with_usage("Hello.", 246_735)]).await;
    assert_eq!(sent_max_tokens(&provider, 0), None);
}

/// The retitle callback gets the session and its summary only when a
/// summary was written, with the newest message the user wrote.
#[tokio::test]
async fn on_summary_runs_only_after_a_successful_summary() {
    type Seen = Arc<Mutex<Vec<(String, String, Option<String>)>>>;
    let seen: Seen = Arc::default();
    let record = |seen: &Seen| -> OnSummary {
        let seen = seen.clone();
        Arc::new(move |sid: &str, text: &str, prompt: Option<&str>| seen.lock().unwrap().push((sid.into(), text.into(), prompt.map(String::from))))
    };
    let ctx = RunContext { session_id: Some("s-retitle".into()), ..ctx() };
    let history = || vec![ChatMessage::user("Fix the login page."), ChatMessage::assistant("Done."), mode_note("code")];

    let hook = hook_with(Arc::new(MockProvider::new(vec![MockProvider::text("Summary.")]))).with_on_summary(record(&seen));
    let mut state = AgentState::new(history(), String::new());
    assert!(hook.summarise(&ctx, &mut state, "sys").await);
    assert_eq!(*seen.lock().unwrap(), vec![("s-retitle".to_string(), "Summary.".to_string(), Some("Fix the login page.".to_string()))]);

    // An empty summary writes nothing and calls nothing.
    let hook = hook_with(Arc::new(MockProvider::new(vec![MockProvider::text(""), MockProvider::text("")]))).with_on_summary(record(&seen));
    let mut state = AgentState::new(history(), String::new());
    assert!(!hook.summarise(&ctx, &mut state, "sys").await);
    assert_eq!(seen.lock().unwrap().len(), 1);
}

/// A summary the model gave nothing for is not asked for again on every
/// model step of the turn, each one a full request of the whole history.
#[tokio::test]
async fn a_failed_compaction_is_not_retried_on_the_next_model_step() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text(""), MockProvider::text(""), MockProvider::text("Summary.")]));
    let hook = hook_with(provider.clone());
    let mut state =
        AgentState::new(vec![ChatMessage::user("Fix it."), ChatMessage::assistant("Fixed."), ChatMessage::user("More."), ChatMessage::assistant("Done.")], String::new());
    state.last_prompt_tokens = 100;
    let req = ModelRequest { messages: vec![], system_prompt: String::new() };
    for _ in 0..3 {
        hook.before_model(&ctx(), &mut state, &req).await;
        assert!(!hook.before_model_call(&ctx(), &mut state, "sys").await);
    }
    assert_eq!(provider.calls.lock().unwrap().len(), 2, "the summary was asked for again after both tries failed");
}

fn tool_turn(id: &str, name: &str, args: Value, out: &str) -> [ChatMessage; 2] {
    let call = appv3_providers::ToolCall {
        id: id.into(),
        kind: "function".into(),
        function: appv3_providers::FunctionCall { name: name.into(), arguments: args.to_string(), thought: None, thought_signature: None },
    };
    [ChatMessage::Assistant(appv3_providers::AssistantMessage { tool_calls: Some(vec![call]), ..Default::default() }), ChatMessage::tool(id, Some(name.into()), out)]
}

fn edit(id: &str, path: &str) -> [ChatMessage; 2] {
    tool_turn(id, "patch", json!({"patch_text": format!("*** Begin Patch\n*** Update File: {path}\n@@\n-a\n+b\n*** End Patch")}), "Patch applied successfully.")
}

fn log_notes(state: &AgentState) -> Vec<(usize, &ChatMessage)> {
    state.messages.iter().enumerate().filter(|(_, m)| !m.meta().exclude_from_context && m.meta().extra.as_ref().is_some_and(|e| e.contains_key(ledger::KEY))).collect()
}

/// The runtime, not the summary model, records which commands still fail and
/// which files changed, in a pinned note read just before the summary.
#[tokio::test]
async fn compaction_puts_the_session_log_just_before_the_summary() {
    let mut history = vec![ChatMessage::user("Fix the build.")];
    history.extend(tool_turn("c1", "shell", json!({"command": "cargo build"}), "[Failed — exit code 101]\n\nerror[E0425]"));
    history.extend(edit("c2", "src/main.rs"));
    history.push(ChatMessage::assistant("Still failing."));

    let state = compact(history).await;

    let notes = log_notes(&state);
    assert_eq!(notes.len(), 1, "one session log in context");
    let (i, note) = notes[0];
    assert_eq!(i + 1, summary_index(&state), "the log sits just before the summary");
    assert!(note.meta().pinned);
    let text = note.content().unwrap();
    assert!(text.starts_with("<session_log>\n") && text.len() <= ledger::BUDGET, "{text}");
    assert!(text.contains("Failing\n- shell: cargo build\n"), "{text}");
    assert!(text.contains("Changed files\n- src/main.rs (1 edit)\n"), "{text}");
}

/// The log is rebuilt from the earlier log's record plus what happened
/// since, so what came before the first compaction survives the second.
#[tokio::test]
async fn a_second_compaction_keeps_what_the_first_log_recorded() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Summary one."), MockProvider::text("Summary two.")]));
    let hook = hook_with(provider);
    let mut first = vec![ChatMessage::user("Fix it.")];
    first.extend(edit("c1", "src/a.rs"));
    first.extend(tool_turn("c2", "shell", json!({"command": "make test"}), "[Failed — exit code 2]"));
    first.push(ChatMessage::assistant("Edited a."));
    let mut state = compact_with(&hook, first).await;
    state.messages.push(ChatMessage::user("Go on."));
    state.messages.extend(edit("c3", "src/b.rs"));
    state.messages.extend(edit("c4", "src/a.rs"));
    state.messages.extend(tool_turn("c5", "shell", json!({"command": "make test"}), "[Succeeded]"));
    state.messages.push(ChatMessage::assistant("Edited b."));

    assert!(hook.summarise(&ctx(), &mut state, "sys").await);

    let notes = log_notes(&state);
    assert_eq!(notes.len(), 1, "the earlier log was folded into the new one");
    let text = notes[0].1.content().unwrap();
    assert!(text.contains("- src/a.rs (2 edits)\n- src/b.rs (1 edit)\n"), "{text}");
    assert!(!text.contains("Failing"), "make test passed since: {text}");
}

#[tokio::test]
async fn a_session_without_tool_calls_gets_no_session_log() {
    let state = compact(vec![ChatMessage::user("Hi."), ChatMessage::assistant("Hello.")]).await;
    assert!(log_notes(&state).is_empty());
}

/// The summary model is told the log follows it, so it explains instead of
/// repeating the lists.
#[test]
fn summary_prompts_know_the_session_log_keeps_the_lists() {
    for key in ["summary_coding", "summary_chat"] {
        assert!(prompts::s(key).contains("a session log the runtime writes"), "{key}");
    }
    assert!(prompts::s("summary_coding").contains("The session log keeps the lists"));
    // The log lists only changed files, so the summary still names files the agent only read.
    assert!(prompts::s("summary_coding").contains("why it matters: read only, or edited"));
}

/// A provider that refuses the summary request over one media file it
/// cannot decode (a video read mid-render) gets it once more without media;
/// a refusal with no media in the request is not retried.
#[tokio::test]
async fn a_summary_refused_over_media_is_asked_again_without_it() {
    use appv3_providers::mock::MockTurn;
    let refused = || MockTurn::Error(appv3_providers::ProviderError::http(400, "https://provider.test/v1", "media data is malformed".into(), vec![]));
    let video = || ChatMessage::Tool {
        content: Some("[Video: clip.mp4]".into()),
        tool_call_id: "t1".into(),
        name: Some("read".into()),
        parts: Some(vec![ContentBlock::text("[Video: clip.mp4]"), ContentBlock::MediaFile { path: "/w/clip.mp4".into(), media_type: "video/mp4".into() }]),
        meta: Default::default(),
    };
    let watch = || {
        let [call, _] = tool_turn("t1", "read", json!({"path": "clip.mp4"}), "");
        vec![ChatMessage::user("Review the clip."), call, video(), ChatMessage::assistant("Text is cut off at 0:03.")]
    };

    let provider = Arc::new(MockProvider::new(vec![refused(), MockProvider::text("Summary.")]));
    let state = compact_with(&hook_with(provider.clone()), watch()).await;
    summary_index(&state);
    assert_eq!(provider.calls.lock().unwrap().len(), 2);
    let parts: Vec<ContentBlock> = summariser_request(&provider, 1)
        .iter()
        .filter_map(|m| match m {
            ChatMessage::Tool { parts: Some(p), .. } => Some(p.clone()),
            _ => None,
        })
        .flatten()
        .collect();
    assert_eq!(parts, vec![ContentBlock::text("[Video: clip.mp4]"), ContentBlock::text("[/w/clip.mp4: left out of the summary request]")]);

    let provider = Arc::new(MockProvider::new(vec![refused(), MockProvider::text("Summary.")]));
    let mut state = AgentState::new(vec![ChatMessage::user("Fix it."), ChatMessage::assistant("Fixed.")], String::new());
    assert!(!hook_with(provider.clone()).summarise(&ctx(), &mut state, "sys").await);
    assert_eq!(provider.calls.lock().unwrap().len(), 1, "no media: the refusal stands");
}

/// llama-server without a projector refuses images with a 500: the summary
/// goes again without them, not five times with them.
#[tokio::test(start_paused = true)]
async fn a_summary_refused_over_images_with_a_server_error_is_asked_again_without_them() {
    let body = r#"{"error":{"code":500,"message":"image input is not supported - hint: provide the mmproj","type":"server_error"}}"#;
    let refusal = appv3_providers::mock::MockTurn::Error(appv3_providers::ProviderError::http(500, "http://localhost:8080/v1", body.into(), vec![]));
    let picture = ChatMessage::User {
        content: None,
        parts: Some(vec![ContentBlock::text("look"), ContentBlock::ImageData { data: "iVBORw0KGgo=".into(), media_type: "image/png".into() }]),
        meta: Default::default(),
    };
    let provider = Arc::new(MockProvider::new(vec![refusal, MockProvider::text("Summary.")]));
    let state = compact_with(&hook_with(provider.clone()), vec![picture, ChatMessage::assistant("Seen.")]).await;
    summary_index(&state);
    assert_eq!(provider.calls.lock().unwrap().len(), 2);
    assert!(!format!("{:?}", summariser_request(&provider, 1)).contains("ImageData"));
}

/// A provider may let a summary request call a tool (Gemini keeps the
/// declarations for the cache and does not enforce `tool_choice: none`); the
/// summary is then asked again with no tools at all.
#[tokio::test]
async fn a_summary_that_calls_a_tool_is_asked_again_without_tools() {
    let provider = Arc::new(MockProvider::new(vec![MockProvider::tool_call("c1", "read", "{}"), MockProvider::text("Summary.")]));
    let mut state = AgentState::new(vec![ChatMessage::user("Fix it."), ChatMessage::assistant("Fixed.")], String::new());
    state.tool_defs = vec![json!({"type": "function", "function": {"name": "read", "parameters": {"type": "object"}}})];
    assert!(hook_with(provider.clone()).summarise(&ctx(), &mut state, "sys").await, "compaction did not run");
    summary_index(&state);
    let calls = provider.calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert!(calls[0].1.is_some(), "the first request keeps the tools for the cache");
    assert!(calls[1].1.is_none(), "the retry has no tools to call");
}
