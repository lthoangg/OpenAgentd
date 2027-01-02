//! Text the model reads must only point at tools and commands the model has.
//! A stale name (a removed tool or a user slash command) sends the
//! agent after something that fails, so these tests read the real prompt and
//! tool definitions of a lead turn and a delegated turn.

use appv3_agent::loader::{default_tool_registry, ProviderFactory};
use appv3_agent::prompts;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{store, Agent};
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

const TOOL_DEFINITIONS: &str = include_str!("../../tools/data/tool_definitions.json");

/// Settings are process-wide, so every test shares one set of roots.
fn root() -> &'static Path {
    static ROOT: OnceLock<tempfile::TempDir> = OnceLock::new();
    ROOT.get_or_init(|| {
        let root = tempfile::tempdir().unwrap();
        for (k, d) in [
            ("OPENAGENTD_DATA_DIR", "data"),
            ("OPENAGENTD_CONFIG_DIR", "config"),
            ("OPENAGENTD_STATE_DIR", "state"),
            ("OPENAGENTD_CACHE_DIR", "cache"),
            ("OPENAGENTD_WORKSPACE_DIR", "ws"),
        ] {
            std::env::set_var(k, root.path().join(d));
        }
        std::env::set_var("HOME", root.path().join("home"));
        std::env::set_var("USERPROFILE", root.path().join("home"));
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        std::fs::create_dir_all(root.path().join("project")).unwrap();
        root
    })
    .path()
}

/// The system prompt and tool definitions of the first model call of a turn.
async fn first_call(name: &str, delegated: bool) -> (String, Vec<Value>) {
    let (system, _, tools) = first_call_with(name, delegated, default_tool_registry().into_values().collect()).await;
    (system, tools)
}

async fn first_call_with(name: &str, delegated: bool, tools: Vec<appv3_tools::ToolRef>) -> (String, usize, Vec<Value>) {
    let root = root();
    let pool = appv3_db::create_pool(root.join(format!("{name}.db"))).await.unwrap();
    let ws = root.join("project");
    let mock = Arc::new(MockProvider::new(vec![MockProvider::text("Done.")]));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let p2 = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let parent = if delegated {
        appv3_agent::manager::init(pool.clone(), factory.clone());
        let id = uuid::Uuid::now_v7();
        appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
        Some(id.to_string())
    } else {
        None
    };
    let agent = Agent::new(provider, name, "", tools, Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, parent.clone());
    let sid = uuid::Uuid::now_v7().to_string();
    // A session of the default profile as a first start writes it.
    let copy = appv3_agent::profiles::ProfileCopy { name: "openagentd".into(), body: appv3_agent::profiles::shipped_default_body(), ..Default::default() };
    let row = appv3_db::NewSession {
        id: uuid::Uuid::parse_str(&sid).ok(),
        parent_session_id: parent,
        workspace: ws.display().to_string(),
        agent_profile: Some(serde_json::to_string(&copy).unwrap()),
        ..Default::default()
    };
    appv3_db::create_session(&pool, row).await.unwrap();
    session.handle_user_message(UserMessage { content: "hi".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    if let Some(mut sub) = store().attach(&sid) {
        let _ = tokio::time::timeout(Duration::from_secs(10), async { while sub.next().await.is_some() {} }).await;
    }
    tokio::time::timeout(Duration::from_secs(10), session.wait_turn_finished()).await.expect("turn finishes");
    let calls = mock.calls.lock().unwrap();
    let (messages, tools, _) = calls.first().expect("the model was called");
    let system = match &messages[0] {
        ChatMessage::System { content, .. } => content.clone().unwrap_or_default(),
        other => panic!("first message is not the system prompt: {other:?}"),
    };
    // The wire joins consecutive user messages, so count only the note.
    let attribution_chars = messages
        .iter()
        .filter_map(ChatMessage::content)
        .find_map(|text| {
            let (_, rest) = text.split_once("<attribution>")?;
            let (note, _) = rest.split_once("</attribution>")?;
            Some("<attribution></attribution>\n\n".len() + note.chars().count())
        })
        .unwrap_or_default();
    (system, attribution_chars, tools.clone().unwrap_or_default())
}

fn tool_names(defs: &[Value]) -> BTreeSet<String> {
    defs.iter().filter_map(|d| d.pointer("/function/name").and_then(Value::as_str).map(String::from)).collect()
}

fn strings(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::String(s) => out.push(s.clone()),
        Value::Array(a) => a.iter().for_each(|x| strings(x, out)),
        Value::Object(m) => m.values().for_each(|x| strings(x, out)),
        _ => {}
    }
}

fn files_under(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let p = e.path();
        if p.is_dir() {
            files_under(&p, out);
        } else {
            out.push(p);
        }
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_tool_definition_belongs_to_a_tool_an_agent_gets() {
    let (_, lead) = first_call("lead-tools", false).await;
    let (_, delegated) = first_call("delegated-tools", true).await;
    // A delegated session is a copy of its sender: the same tools.
    assert_eq!(tool_names(&lead), tool_names(&delegated));
    let mut live = tool_names(&lead);
    live.extend(tool_names(&delegated));
    // Opt-in tools a lead adds through `tools:` in its agent file.
    live.extend(default_tool_registry().into_keys());

    let defined: serde_json::Map<String, Value> = serde_json::from_str(TOOL_DEFINITIONS).unwrap();
    let orphans: Vec<&String> = defined.keys().filter(|n| !live.contains(*n)).collect();
    assert!(orphans.is_empty(), "tool_definitions.json describes tools no agent gets: {orphans:?}");
}

/// Every field needs a description, and no rule may sit in a schema key a
/// provider adapter drops (Gemini never sees `exclusiveMinimum`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_tool_schema_reaches_every_provider_intact() {
    let (_, lead) = first_call("lead-schema", false).await;
    let (_, delegated) = first_call("delegated-schema", true).await;
    let defined: serde_json::Map<String, Value> = serde_json::from_str(TOOL_DEFINITIONS).unwrap();

    let problems: Vec<String> = lead.iter().chain(&delegated).chain(defined.values()).flat_map(appv3_tools::schema_problems).collect();

    assert!(problems.is_empty(), "{problems:#?}");
}

/// Characters a coding lead's first request carries before any user text,
/// memory, or `AGENTS.md`: the system prompt, attribution note, and every
/// tool definition. Every turn pays for this text, so a
/// change that grows it should be a deliberate one; raise the number then.
/// Raised for the memory rules that tell the agent it has memory and to save
/// facts given inside a request.
/// Lowered by 16 once the canonical temp root (`/private` on macOS) was left
/// out, so the count is the same on every OS.
/// Raised by 358 for `delegate`'s `action` (interrupt, stop, list) and the
/// line telling the lead that a failed or stalled subagent says why.
/// Lowered by 35 when `todo_manage`, `schedule_task` and `delegate` became
/// `todo`, `schedule` and `team`.
/// Lowered to the new total when `submit_plan` merged into `plan`.
/// Raised to the new total for `update_goal`, listed for every lead so the
/// cached tool definitions do not change when a goal starts.
/// Raised by 189 for `plan`'s `new` action, which starts a fresh plan for
/// different work instead of overwriting the current one.
/// Raised by 128 for `schedule`'s `update` action, which edits a task in place
/// instead of deleting and recreating it.
/// Raised by 364 for `workspace`'s `delivery` (steer, queue, stop_and_send),
/// which lets a lead pick how a message reaches a busy session.
/// Raised by 497 for `workspace`'s `set_groups` (join, leave), the Plan note
/// naming the tools it now allows, and the self-healing skill listing slash
/// commands and workspace groups.
/// Raised by 200 for `set_groups`'s `brief`, so the agent can describe a
/// group it sets up.
/// Raised by 9 for `team`'s rule that parallel tasks get their shared
/// interface in every brief, after `shell`'s file-tool line and `team`'s
/// reply line were tightened to pay for most of it.
/// Raised by 185 for the Replying rule to name .md and .html files as Markdown
/// links instead of code spans, so they open in the viewer from the transcript.
/// Raised by 590 for the `workspace` tool's `worktree` argument and the
/// Delegating rule to give each independent feature its own worktree.
/// Raised by 62 for the `workspace` tool to say a reply may be a question to
/// answer with a follow-up (the other session's user is not there to ask).
/// Raised by 1186 for the app guide (what the app renders, opens and runs in
/// a reply), which took over the .md and .html link rule from Replying.
/// Raised by 2869 for the always-on `script` tool (code that chains tool
/// calls in one step, saved and run again by name) and the Plan note naming
/// it, with a one-line example: models given only the rules treated a tool
/// result as an array, and read every file instead of grepping them. The
/// test now counts every base tool from the registry.
/// Raised by 518 for the coding prompt to say when `script` beats direct
/// calls (and to stop reading "use a script only for…" as a ban on it):
/// leads hardly ever called it and reached for shell instead.
/// Raised by 1817 for the `secret` tool (ask for keys by name, never see
/// them), `shell`'s `secrets` argument, and the runtime protocol's line that
/// sends the agent to them instead of asking for a key in chat or reading
/// `.env`: without it, agents asked users to paste keys into the chat.
/// Lowered by 255 when sentences that repeated a parameter's own description
/// or its schema `default` were dropped from glob, grep, read and todo.
/// Raised by 266 for `preview` to say it also opens pages of the public web:
/// where they open, that the user is asked once per site, and never to type
/// the user's passwords. Without it a model does not know it may open one.
/// Raised by 90 when `browser` was regrouped (open, read, act, chain) and
/// told the model when to use it and when fetching a page was enough, so it does
/// not open a public site, and ask the user, only to read a page's text.
/// Raised by 441 for `shell`'s `wait` argument and the line that a
/// background command saves its output and reports its exit: without it a
/// model keeps polling (`sleep 45; tail log`), one request per poll.
/// Raised by 291 for `grep`'s `context` argument and the line that a result
/// cut at `max_results` says how many more lines match: without the first a
/// model spends a second request reading the file at the match, and without
/// the second it cannot tell a full result from a cut one.
/// Raised by 195 for the Delegating rule to say when reading goes to an
/// explorer (more than about five files the lead will not edit) and when the
/// lead reads itself: a lookup step on the lead's model costs many times one
/// on an explorer's, and the older, vaguer rule did not move it.
/// Raised by 95 for `browser`'s `close` action and when an unused page
/// closes: without them a page the agent is done with keeps running out of
/// sight until it lapses, and a model cannot tell a closed page will reopen.
/// Lowered to the measured size when `browser`'s `chain` action and `steps`
/// schema were removed: `script` runs several browser calls in one step.
/// Raised by 459 for `shell` to say only wait=true wakes the agent after its
/// turn and that a wait loop covers what it did not start, and for
/// `schedule` to send waiting to shell and say where recurring runs land:
/// agents polled a background PID or a job's result file with a 30-second
/// `schedule` task (three tasks in ten minutes for one login).
/// Raised by 163 to the measured size: `browser`'s `orientation` argument
/// (a device opened in portrait or landscape) added 172, and the app guide
/// lost 9 when bare URLs became clickable. Neither change moved the number.
/// Raised by 369 for parallel work: `team` lists each profile's tools and
/// says that subagents share the lead's files and what to do while one
/// works, the Delegating rule says which parallel edits go to subagents and
/// which to a worktree, and `workspace` says what a new worktree starts
/// without. In 30 days of sessions, 23% of the reports from workers that ran
/// side by side named another agent's unfinished work (3% for workers alone),
/// explorers were handed `git show` with no shell, 23% of what a lead read
/// while an explorer ran that explorer read too, and 70% of worktree
/// sessions began with an install or a cold build.
/// Lowered by 1,219 to the measured size when `workspace` and `team` merged
/// into one `team` tool: the `workspace` definition and its `delivery` and
/// `mode` arguments are gone, the shared parts are stated once, and the
/// Delegating rule names `team(worktree=…)` for a worktree.
/// Raised by 37 to the measured size when `team` started a copy of its sender
/// instead of an agent profile: the `fork` argument and the copy/fork text
/// replaced the profile list and the `profile` and `model` arguments, and the
/// memory rules became one text.
/// Lowered by 3,072 (45,120 measured before) to the measured size when the
/// text caught up with copies: the Delegating rule left `fork`'s mechanics
/// to `team`, `team` stated its actions once, and parameter descriptions
/// that repeated their schema (defaults, ranges, enums) or the tool's own
/// description were cut.
/// Raised by 73 for `todo` to say it goes alongside the next tool call (a
/// `todo` call alone in a response costs a model call of its own; see
/// `todo_usage.py`), and `runtime_notes` naming the `<task_board>` note
/// compaction now writes.
/// Raised by 121 for `script` to say images from inner calls (`read`, MCP
/// screenshots) are attached to the script result (up to 10, keeping the
/// latest).
/// Raised by 204 when the agent's prompt (`data/agentd.md`) became generic
/// and its tool mechanics moved to the runtime protocol under a heading of
/// their own, each rule with a bold label.
/// Lowered by 6714 when the runtime protocol and the agent prompt shrank to
/// the core (`prompts::core`), the coding guidance moved to the default
/// profile, and the rest went to the descriptions of the tools it is about.
/// Raised by 346 for `team`'s `agent` argument, which starts a profile from
/// the `<agents>` note: without it a model cannot name one.
/// Raised by 167 for `app_guide`'s Dashboard line, so a model can point a
/// user who asks what is running to it.
/// Raised by 141 for `patch` to say a step's edits and commands run in the
/// order written, so a model puts several edits and their test in one step.
/// Raised by 136 for the commit block, so commits credit OpenAgentd as a
/// co-author unless `settings.yaml` turns it off.
/// Raised by 235 for `app_guide`'s Plugins line, so a model can send a user
/// to install or remove a plugin in Settings, or offer a plugin's link.
/// Raised by 100 for `app_guide`'s media line, so a model can tell the user
/// an image or video from another site loads only after they click it.
/// Raised by 23 for the link in the pull request footer, so a reader of the
/// pull request can open what made it.
/// Lowered by 76 to the measured size: the core rules say to finish before
/// stopping, `ask_human` takes requests for a yes, and sentences in `patch`,
/// `script` and `team` that repeated another one were cut.
/// Raised by 137 for `app_guide`'s Voice line, so a model reads a misheard word
/// in a dictated message as the technical term it sounds like.
/// Raised by 800 for `app_guide`'s Interactive replies line, so a model can
/// add one source list, shortlist or chart after the answer and leave a
/// plain reply as prose.
/// Raised by 78 to the measured size for `plan`: reply after submitting,
/// but wait for explicit approval before implementing.
/// Raised by 695 for the full contract of `app_guide`'s Interactive replies and
/// a `compare` example: without them models sent blocks the app refuses.
const LEAD_ALWAYS_ON_CHARS: usize = 38_514;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_coding_leads_always_on_text_stays_within_its_budget() {
    let registry = default_tool_registry();
    let names: Vec<String> = appv3_agent::tool_registry::own_tool_names().into_iter().map(String::from).collect();
    let (system, attribution_chars, mut tools) = first_call_with("budget", false, names.iter().map(|n| registry[n].clone()).collect()).await;
    // Leave out what differs by machine: the temp root and the shell's OS line.
    // The prompt shows the root canonicalized (`/private/var/...` on macOS, the
    // long `C:\Users\runneradmin\...` form on Windows), so strip that form too,
    // longest first.
    let canonical = std::fs::canonicalize(root()).unwrap().display().to_string();
    let mut roots = vec![canonical.trim_start_matches(r"\\?\").to_string(), canonical.clone(), root().display().to_string()];
    roots.extend(roots.clone().iter().map(|r| r.replace('\\', "/")));
    roots.sort_by_key(|r| std::cmp::Reverse(r.len()));
    let system = roots.iter().fold(system, |s, r| s.replace(r.as_str(), ""));
    for t in tools.iter_mut().filter(|t| t["function"]["name"] == "shell") {
        let d = t["function"]["description"].as_str().unwrap().split(" Environment: ").next().unwrap().to_string();
        t["function"]["description"] = Value::String(d);
    }

    let total = system.chars().count() + attribution_chars + serde_json::to_string(&tools).unwrap().chars().count();

    assert!(total <= LEAD_ALWAYS_ON_CHARS, "always-on text grew to {total} chars (budget {LEAD_ALWAYS_ON_CHARS})");
}

/// Models reach for shell in place of the file tools (`cat`, `sed -n`, Python
/// edits), and parallel subagents can block on the same unanswered interface
/// question; the tool text a lead reads names both.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn shell_and_team_text_steer_away_from_common_waste() {
    let (_, lead) = first_call("lead-steer", false).await;
    let describe = |name: &str| {
        lead.iter()
            .find(|d| d.pointer("/function/name").and_then(Value::as_str) == Some(name))
            .and_then(|d| d.pointer("/function/description"))
            .and_then(Value::as_str)
            .map(String::from)
    };
    let shell = describe("shell").expect("a lead gets shell");
    assert!(shell.contains("To read or change a file, use read and patch rather than cat, sed -n or scripted edits"), "{shell}");
    assert!(shell.contains("Search with `rg -n PATTERN DIR`"), "{shell}");
    // Without this line a model blocks in the foreground until the time
    // limit, or loops on `sleep N; tail log` while a background command runs.
    assert!(shell.contains("a message tells you when it exits, so do not poll with sleep"), "{shell}");
    assert!(!shell.contains("do NOT"), "calm wording, not shouting: {shell}");
    // Without these, a model that must wait for something to finish (a
    // build, a login, a long job) created a `schedule` task polling every
    // 30 seconds instead: background without `wait` never wakes it once its
    // turn ends, and nothing said a wait loop can run as a waiting command.
    assert!(shell.contains("Only wait=true wakes you after your turn ends"), "{shell}");
    assert!(shell.contains("while kill -0 PID"), "{shell}");
    assert!(shell.contains("never schedule"), "{shell}");
    let script = describe("script").expect("a lead gets script");
    assert!(script.contains("shell with background=true and wait=true"), "{script}");
    let schedule = describe("schedule").expect("a lead gets schedule");
    assert!(schedule.contains("To wait for a command, process, file or CI run to finish, use shell with background=true and wait=true"), "{schedule}");
    let team = describe("team").unwrap_or_else(appv3_agent::tools::team::description);
    assert!(
        team.contains("To run independent tasks concurrently, call team several times in one turn; when tasks share an interface, decide it first and put it in every message"),
        "{team}"
    );
}

/// What 30 days of sessions showed the text left out: copies that ran side
/// by side tripped over each other's unfinished edits (nothing said they
/// share the lead's files), leads re-read what a running copy was reading
/// (nothing said what to do meanwhile), and most worktree sessions began
/// with an install or a cold build nobody had told the lead about.
#[test]
fn team_text_says_what_parallel_work_shares() {
    root();
    let team = appv3_agent::tools::team::description();
    assert!(team.starts_with("Start a copy of yourself"), "{team}");
    // The copy has the sender's prompt, tools and skills, and its model.
    assert!(team.contains("same prompt, tools and skills, on your model"), "{team}");
    assert!(!team.contains("profile"), "{team}");
    assert!(team.contains("A fork (the default in this checkout) starts with this conversation so far"), "{team}");
    assert!(team.contains("with fork=false (the default elsewhere) it sees only your message"), "{team}");
    assert!(team.contains("in this checkout unless workspace names another workspace or worktree a checkout of this repo"), "{team}");
    assert!(team.contains("so do not poll: do other work or end your turn"), "{team}");
    assert!(team.contains("Agents in this checkout share your files: give each its own files, or a worktree to edit on, and tell it what the others are changing."), "{team}");
    assert!(team.contains("which keeps its context"), "{team}");
    // What the Delegating and Parallel work rules of the system prompt said.
    assert!(team.contains("Hand off work that takes many steps when you need only its result"), "{team}");
    assert!(team.contains("Read files yourself when you will edit them or need their exact text"), "{team}");
    assert!(team.contains("A whole feature, or work another session here would collide with, gets its own worktree."), "{team}");
    assert!(team.contains("Do not redo delegated work, and check the claims you rely on."), "{team}");
    assert!(team.contains("from the last commit, without uncommitted changes, installed dependencies or build output"), "{team}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn model_facing_text_names_no_missing_tool_or_command() {
    let (lead_prompt, lead_tools) = first_call("lead-text", false).await;
    let (delegated_prompt, delegated_tools) = first_call("delegated-text", true).await;
    let mut texts = vec![lead_prompt, delegated_prompt];
    texts.extend([appv3_agent::agent::notes::TRUNCATED_TOOL_CALL_NOTICE, appv3_agent::agent::notes::TRUNCATED_REPLY_NOTICE].map(String::from));
    strings(prompts::contract(), &mut texts);
    strings(&Value::Array(lead_tools), &mut texts);
    strings(&Value::Array(delegated_tools), &mut texts);
    strings(&serde_json::from_str::<Value>(TOOL_DEFINITIONS).unwrap(), &mut texts);
    let mut skill_files = vec![];
    files_under(&Path::new(env!("CARGO_MANIFEST_DIR")).join("data/builtin_skills"), &mut skill_files);
    texts.extend(skill_files.iter().map(|p| std::fs::read_to_string(p).unwrap()));

    // Each was once in model-facing text and sent the agent somewhere it
    // cannot go.
    let stale = [
        ("/memory search", "a user slash command; the agent searches memory with shell"),
        ("grep or glob", "removed tools; the agent searches with shell"),
        ("send_to_lead", "never registered; members answer in their final reply"),
        ("`lsp`", "the lsp tool is not registered"),
        ("skill-installer", "removed skill"),
        ("ask_lead", "removed tool; a delegate asks by ending its turn with a question, which is its report"),
        ("workspace(", "removed tool; its actions are `team` calls"),
        ("edit/patch", "there is no edit tool"),
        ("then read the file back", "patch reports failures; re-reading wastes a call"),
        ("`SKILL.md` back", "patch reports failures; re-reading wastes a call"),
        ("code#", "handles are `agent#n`: every agent `team` starts is a copy of its sender"),
        ("its lead", "an agent `team` starts is a copy of its sender: it works for the agent that started it"),
        ("Your lead", "an agent `team` starts is a copy of its sender: it works for the agent that started it"),
        ("the user", "the person is \"the human\": messages in the user role also come from the app and other agents"),
        ("The user", "the person is \"the human\": messages in the user role also come from the app and other agents"),
        ("subagent", "agents `team` starts are copies of their sender, not subagent profiles"),
    ];
    for (needle, why) in stale {
        let hits: Vec<String> = texts.iter().filter(|t| t.contains(needle)).map(|t| t.chars().take(120).collect()).collect();
        assert!(hits.is_empty(), "model-facing text mentions {needle:?} ({why}): {hits:?}");
    }
}
