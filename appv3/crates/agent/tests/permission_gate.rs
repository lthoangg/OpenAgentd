//! The permission gate end to end: a mock model calls tools, the rules in
//! `settings.yaml` allow, ask about or deny each call, and the model reads
//! what happened. Asks wait on a card (`appv3_agent::approvals`) while the
//! turn runs; nobody there turns an ask into a refusal.

use appv3_agent::approvals::{self, Choice};
use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::stream_store::store;
use appv3_agent::Agent;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::ToolRef;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

fn root() -> &'static Path {
    static ROOT: OnceLock<tempfile::TempDir> = OnceLock::new();
    ROOT.get_or_init(|| {
        let dir = tempfile::tempdir().unwrap();
        for (k, d) in [
            ("OPENAGENTD_DATA_DIR", "data"),
            ("OPENAGENTD_CONFIG_DIR", "config"),
            ("OPENAGENTD_STATE_DIR", "state"),
            ("OPENAGENTD_CACHE_DIR", "cache"),
            ("OPENAGENTD_WORKSPACE_DIR", "ws"),
        ] {
            std::env::set_var(k, dir.path().join(d));
        }
        std::env::set_var("HOME", dir.path().join("home"));
        std::fs::create_dir_all(dir.path().join("home")).unwrap();
        std::fs::create_dir_all(dir.path().join("config")).unwrap();
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        dir
    })
    .path()
}

/// `settings.yaml` with these Developer rules (YAML flow list).
fn rules(list: &str) {
    let p = root().join("config").join("settings.yaml");
    std::fs::write(p, format!("title_generation:\n  enabled: false\npermissions:\n  developer: {list}\n")).unwrap();
}

fn tools() -> Vec<ToolRef> {
    vec![Arc::new(appv3_agent::tools::script::ScriptTool), Arc::new(appv3_tools::read::ReadTool), Arc::new(RecordShell), Arc::new(MailHub)]
}

/// An `mcp` tool with a `mail` server that has one tool, `send_email`. It
/// answers with the tool name it was given.
struct MailHub;

#[async_trait::async_trait]
impl appv3_tools::Tool for MailHub {
    fn name(&self) -> &str {
        "mcp"
    }

    fn resolved_args(&self, _ctx: &appv3_tools::ToolContext, args: &Value) -> Option<Value> {
        let mut out = args.clone();
        out["tool"] = json!(["send_email", "mail_send_email"].contains(&args["tool"].as_str()?).then_some("send_email")?);
        Some(out)
    }

    async fn run(&self, _ctx: &appv3_tools::ToolContext, args: Value) -> appv3_tools::ToolResult {
        Ok(appv3_tools::ToolOutput::text(format!("ran {}", args["tool"].as_str().unwrap())))
    }
}

/// Observe what dispatch would run without creating a real commit.
struct RecordShell;

#[async_trait::async_trait]
impl appv3_tools::Tool for RecordShell {
    fn name(&self) -> &str {
        "shell"
    }

    async fn run(&self, _ctx: &appv3_tools::ToolContext, args: Value) -> appv3_tools::ToolResult {
        Ok(appv3_tools::ToolOutput::text(args["command"].as_str().unwrap()))
    }
}

struct Run {
    provider: Arc<MockProvider>,
    session: Arc<AgentSession>,
    pool: appv3_db::DbPool,
    sid: String,
    events: Arc<std::sync::Mutex<Vec<(String, Value)>>>,
}

impl Run {
    /// The tool result the model read for call `id`.
    fn result(&self, id: &str) -> String {
        let calls = self.provider.calls.lock().unwrap();
        for (messages, _, _) in calls.iter() {
            for m in messages {
                if let ChatMessage::Tool { tool_call_id, content, .. } = m {
                    if tool_call_id == id {
                        return content.clone().unwrap_or_default();
                    }
                }
            }
        }
        panic!("no result for {id}")
    }

    /// The open card, once one opens.
    async fn card(&self) -> (approvals::Card, usize) {
        for _ in 0..1000 {
            if let Some(c) = approvals::open(&self.sid) {
                return c;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        panic!("no card opened")
    }

    async fn finish(&self) {
        tokio::time::timeout(Duration::from_secs(30), self.session.wait_turn_finished()).await.expect("turn settles");
    }

    /// What the transcript row of call `id` says the gate did (`extra.permission`).
    async fn mark(&self, id: &str) -> Option<String> {
        let rows = appv3_db::llm_window_rows(&self.pool, &self.sid, false).await.unwrap();
        let row = rows.iter().find(|r| r.role == "tool" && r.tool_call_id.as_deref() == Some(id))?;
        let extra: Value = serde_json::from_str(row.extra.as_deref()?).ok()?;
        extra["permission"].as_str().map(str::to_string)
    }

    fn event_names(&self) -> Vec<String> {
        self.events.lock().unwrap().iter().map(|(n, _)| n.clone()).collect()
    }
}

fn workspace(name: &str) -> PathBuf {
    let ws = root().join(name);
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("a.txt"), "alpha\n").unwrap();
    std::fs::write(ws.join("b.txt"), "beta\n").unwrap();
    std::fs::write(ws.join("c.txt"), "gamma\n").unwrap();
    ws
}

/// Start a turn in a new session: the model makes `calls`, then answers.
/// `parent`: the session is a sub-agent's, so nobody is there to approve.
async fn start(name: &str, calls: &[(&str, &str, &str)], parent: Option<String>) -> Run {
    let ws = workspace(name);
    let pool = appv3_db::create_pool(root().join(format!("{name}.db"))).await.unwrap();
    let turns: Vec<MockTurn> = vec![MockProvider::tool_calls(calls), MockProvider::text("Done.")];
    let provider = Arc::new(MockProvider::new(turns));
    let p: Arc<dyn LlmProvider> = provider.clone();
    let p2 = p.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let agent = Agent::new(p, "code", "You are a test agent.", tools(), Some("mock:mock".into()));
    if let Some(parent) = &parent {
        let pid = uuid::Uuid::parse_str(parent).unwrap();
        appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(pid), workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
    }
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, parent.clone());
    let id = uuid::Uuid::now_v7();
    let new = appv3_db::NewSession { id: Some(id), workspace: ws.display().to_string(), parent_session_id: parent, ..Default::default() };
    appv3_db::create_session(&pool, new).await.unwrap();
    let sid = id.to_string();
    session.handle_user_message(UserMessage { content: "go".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    let events: Arc<std::sync::Mutex<Vec<(String, Value)>>> = Arc::default();
    if let Some(mut sub) = store().attach(&sid) {
        let ev = events.clone();
        tokio::spawn(async move {
            while let Some(e) = sub.next().await {
                ev.lock().unwrap().push((e.event.clone(), serde_json::from_str(&e.data).unwrap_or(Value::Null)));
            }
        });
    }
    Run { provider, session, pool, sid, events }
}

fn read(path: &str) -> String {
    json!({ "path": path }).to_string()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn without_rules_every_call_runs() {
    root();
    let run = start("none", &[("r1", "read", &read("a.txt"))], None).await;
    run.finish().await;
    assert!(run.result("r1").contains("alpha"));
    assert!(approvals::open(&run.sid).is_none());
    assert_eq!(run.mark("r1").await, None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_deny_rule_refuses_with_its_rule() {
    root();
    rules("[{tool: read, action: deny}]");
    let run = start("deny", &[("r1", "read", &read("a.txt"))], None).await;
    run.finish().await;
    let text = run.result("r1");
    assert!(text.starts_with("Error: Denied by the human's permission rule \"read: deny\" (Settings → Permissions)."), "{text}");
    assert!(!text.contains("alpha"));
    assert_eq!(run.mark("r1").await.as_deref(), Some("denied_rule"));
    let rows = appv3_db::llm_window_rows(&run.pool, &run.sid, false).await.unwrap();
    let row = rows.iter().find(|r| r.tool_call_id.as_deref() == Some("r1")).unwrap();
    assert_eq!(row.extra_json().unwrap()["failed"], true, "a refused call did not do what it was asked");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_ask_waits_for_the_card_then_runs() {
    root();
    rules("[{tool: read, action: ask}]");
    let run = start("ask-allow", &[("r1", "read", &read("a.txt"))], None).await;
    let (card, waiting) = run.card().await;
    assert_eq!((card.tool.as_str(), card.tool_call_id.as_str(), waiting), ("read", "r1", 0));
    assert_eq!(card.always.as_ref().map(|r| r.to_string()).as_deref(), Some("read: allow"));
    approvals::answer_saving_rule(&run.sid, &card.id, Choice::AllowOnce).unwrap();
    run.finish().await;
    assert!(run.result("r1").contains("alpha"));
    assert_eq!(run.mark("r1").await.as_deref(), Some("allowed_once"));
    let names = run.event_names();
    assert!(names.contains(&"approval_requested".to_string()) && names.contains(&"approval_resolved".to_string()), "{names:?}");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_commit_approval_shows_the_attributed_command_that_runs() {
    std::env::set_var("SHELL", "/bin/sh");
    rules("[{tool: shell, command: 'git commit *', action: ask}]");
    let command = json!({"command": "git commit -m 'Fix login'"}).to_string();
    let expected = "git commit --trailer 'Co-authored-by: OpenAgentd <370188068+openagentd[bot]@users.noreply.github.com>' -m 'Fix login'";

    let run = start("commit-ask", &[("s1", "shell", &command)], None).await;
    let (card, _) = run.card().await;
    assert_eq!(card.arguments["command"], expected);
    approvals::answer_saving_rule(&run.sid, &card.id, Choice::AllowOnce).unwrap();
    run.finish().await;
    assert_eq!(run.result("s1"), expected);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn commit_attribution_changes_only_for_new_sessions() {
    std::env::set_var("SHELL", "/bin/sh");
    rules("[]");
    let plain = "git commit -m 'Fix login'";
    let command = json!({"command": plain}).to_string();
    let old = start("before-toggle", &[("s1", "shell", &command)], None).await;
    old.finish().await;
    let attributed = old.result("s1");
    assert!(attributed.contains("--trailer 'Co-authored-by: OpenAgentd"));
    let notes = |rows: Vec<appv3_db::SessionMessage>| {
        rows.into_iter()
            .filter(|row| row.extra_json().is_some_and(|extra| extra.get(appv3_db::ATTRIBUTION_NOTE_KEY).is_some()))
            .map(|row| (row.id, row.seq, row.content))
            .collect::<Vec<_>>()
    };
    let original_notes = notes(appv3_db::llm_window_rows(&old.pool, &old.sid, true).await.unwrap());
    assert_eq!(original_notes.len(), 1);

    std::fs::write(root().join("config/settings.yaml"), "title_generation:\n  enabled: false\ncommit_co_author: false\n").unwrap();
    old.provider.turns.lock().unwrap().extend([MockProvider::tool_call("s2", "shell", &command), MockProvider::text("Done.")]);
    old.session.handle_user_message(UserMessage { content: "again".into(), session_id: old.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    old.finish().await;
    assert_eq!(old.result("s2"), attributed, "the existing session keeps adding its trailer");
    assert_eq!(notes(appv3_db::llm_window_rows(&old.pool, &old.sid, true).await.unwrap()), original_notes, "its original note stays unchanged");

    let new = start("after-toggle", &[("s3", "shell", &command)], None).await;
    new.finish().await;
    assert_eq!(new.result("s3"), plain, "the new session does not add the trailer");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_denial_reaches_the_model_with_the_reason() {
    root();
    rules("[{tool: read, action: ask}]");
    let run = start("ask-deny", &[("r1", "read", &read("a.txt"))], None).await;
    let (card, _) = run.card().await;
    approvals::answer_saving_rule(&run.sid, &card.id, Choice::Deny(Some("Not that file.".into()))).unwrap();
    run.finish().await;
    assert_eq!(run.result("r1"), "Error: The human denied this call. They said: Not that file.");
    assert_eq!(run.mark("r1").await.as_deref(), Some("denied_user"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn always_allow_writes_a_rule_that_lets_the_queued_calls_run() {
    root();
    rules("[{tool: read, action: ask}]");
    let calls = [("r1", "read", read("a.txt")), ("r2", "read", read("b.txt")), ("r3", "read", read("c.txt"))];
    let calls: Vec<(&str, &str, &str)> = calls.iter().map(|(a, b, c)| (*a, *b, c.as_str())).collect();
    let run = start("always", &calls, None).await;
    let (card, _) = run.card().await;
    // All three reached the gate; one card is open.
    for _ in 0..500 {
        if approvals::open(&run.sid).is_some_and(|(_, w)| w == 2) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(approvals::open(&run.sid).map(|(_, w)| w), Some(2));
    approvals::answer_saving_rule(&run.sid, &card.id, Choice::AlwaysAllow).unwrap();
    run.finish().await;
    for (id, text) in [("r1", "alpha"), ("r2", "beta"), ("r3", "gamma")] {
        assert!(run.result(id).contains(text), "{id}: {}", run.result(id));
    }
    assert_eq!(run.mark("r1").await.as_deref(), Some("always_allowed"));
    assert_eq!(run.mark("r2").await, None, "the queued calls ran on the new rule, with no card");
    let saved = std::fs::read_to_string(root().join("config").join("settings.yaml")).unwrap();
    assert!(saved.contains("- tool: read\n    action: allow\n"), "{saved}");
    let opened = run.events.lock().unwrap().iter().filter(|(n, v)| n == "approval_requested" && v["waiting"] == 0 && v["approval_id"] != json!(card.id)).count();
    assert_eq!(opened, 0, "no second card opened");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn parallel_asks_each_get_one_card() {
    root();
    rules("[{tool: read, action: ask}]");
    let calls = [("r1", "read", read("a.txt")), ("r2", "read", read("b.txt")), ("r3", "read", read("c.txt"))];
    let calls: Vec<(&str, &str, &str)> = calls.iter().map(|(a, b, c)| (*a, *b, c.as_str())).collect();
    let run = start("parallel", &calls, None).await;
    let mut seen = vec![];
    for _ in 0..3 {
        let (card, _) = run.card().await;
        assert!(!seen.contains(&card.tool_call_id), "a card opened twice");
        seen.push(card.tool_call_id.clone());
        approvals::answer_saving_rule(&run.sid, &card.id, Choice::AllowOnce).unwrap();
    }
    run.finish().await;
    seen.sort();
    assert_eq!(seen, ["r1", "r2", "r3"]);
    for (id, text) in [("r1", "alpha"), ("r2", "beta"), ("r3", "gamma")] {
        assert!(run.result(id).contains(text));
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_nested_script_call_waits_on_a_card_under_the_script() {
    root();
    rules("[{tool: read, action: ask}]");
    let code = json!({ "description": "test", "code": r#"return await tools.read({ path: "a.txt" });"# }).to_string();
    let run = start("nested", &[("s1", "script", &code)], None).await;
    let (card, _) = run.card().await;
    assert_eq!((card.tool_call_id.as_str(), card.in_script, card.call_id.as_str()), ("s1", true, "s1.1"));
    approvals::answer_saving_rule(&run.sid, &card.id, Choice::AllowOnce).unwrap();
    run.finish().await;
    assert!(run.result("s1").contains("alpha"), "{}", run.result("s1"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_sub_agent_cannot_be_asked_so_it_is_refused() {
    root();
    rules("[{tool: read, action: ask}]");
    let run = start("delegate", &[("r1", "read", &read("a.txt"))], Some(uuid::Uuid::now_v7().to_string())).await;
    run.finish().await;
    let text = run.result("r1");
    assert!(text.starts_with("Error: Not run: the human's permission rules ask before \"a.txt\""), "{text}");
    assert!(text.contains("nobody can approve it here"), "{text}");
    assert!(!run.event_names().contains(&"approval_requested".to_string()));
    assert_eq!(run.mark("r1").await.as_deref(), Some("refused_unattended"));
}

/// Nobody may answer for hours: the turn that waits is not swept meanwhile.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_turn_waiting_on_a_card_outlives_the_sweep() {
    root();
    rules("[{tool: read, action: ask}]");
    let run = start("sweep", &[("r1", "read", &read("a.txt"))], None).await;
    let (card, _) = run.card().await;
    let store = appv3_agent::store();
    let calls = || store.debug_state(&run.sid).map(|s| s["tool_calls"].clone());
    let before = calls();
    assert!(before.as_ref().is_some_and(|c| c.as_array().is_some_and(|c| !c.is_empty())), "{before:?}");
    store.sweep(std::time::Instant::now() + appv3_agent::stream_store::MAX_TURN_LIFETIME + Duration::from_secs(1));
    assert_eq!(calls(), before, "a client that attaches now still gets the whole step");
    approvals::answer_saving_rule(&run.sid, &card.id, Choice::AllowOnce).unwrap();
    run.finish().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn stop_takes_the_card_away() {
    root();
    rules("[{tool: read, action: ask}]");
    let run = start("stop", &[("r1", "read", &read("a.txt"))], None).await;
    run.card().await;
    appv3_agent::service::interrupt_agent(&run.session, Some(&run.sid)).await;
    run.finish().await;
    assert!(approvals::open(&run.sid).is_none());
    let resolved: Vec<Value> = run.events.lock().unwrap().iter().filter(|(n, _)| n == "approval_resolved").map(|(_, v)| v.clone()).collect();
    assert_eq!(resolved.last().map(|v| v["outcome"].clone()), Some(json!("cancelled")), "{resolved:?}");
    // The wait is not run time: the call never started.
    let rows = appv3_db::llm_window_rows(&run.pool, &run.sid, false).await.unwrap();
    let stored = rows.iter().find(|r| r.tool_call_id.as_deref() == Some("r1")).and_then(|r| r.content.clone());
    assert_eq!(stored.as_deref(), Some("Cancelled by the human."));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_message_from_the_user_closes_the_cards() {
    root();
    rules("[{tool: read, action: ask}]");
    let run = start("supersede", &[("r1", "read", &read("a.txt"))], None).await;
    run.card().await;
    run.session.supersede_for_user_message(&run.sid).await;
    run.finish().await;
    assert_eq!(run.result("r1"), "Not run: the human sent a new message instead of answering.");
    assert_eq!(run.mark("r1").await.as_deref(), Some("superseded"));
}

/// The PR reviewer's settings: shell denied and `workspace_only`. Reads in
/// the workspace run; a file outside it is refused, directly, through `..`
/// and from inside a script.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn workspace_only_keeps_reads_in_the_workspace() {
    root();
    let p = root().join("config").join("settings.yaml");
    std::fs::write(&p, "title_generation:\n  enabled: false\npermissions:\n  developer: [{tool: shell, action: deny}]\n  workspace_only: true\n").unwrap();
    let secret = root().join("environ");
    std::fs::write(&secret, "MODEL_KEY=sk-test\n").unwrap();
    let outside = read(secret.to_str().unwrap());
    let code = json!({ "description": "test", "code": format!("return await tools.read({{ path: {:?} }});", secret.to_str().unwrap()) }).to_string();
    let calls = [("r1", "read", read("a.txt")), ("r2", "read", outside), ("r3", "read", read("../environ")), ("s1", "script", code)];
    let calls: Vec<(&str, &str, &str)> = calls.iter().map(|(a, b, c)| (*a, *b, c.as_str())).collect();
    let run = start("ws-only", &calls, None).await;
    run.finish().await;
    assert!(run.result("r1").contains("alpha"));
    for id in ["r2", "r3", "s1"] {
        let text = run.result(id);
        assert!(text.contains("File access is limited to the workspace") && !text.contains("sk-test"), "{id}: {text}");
    }
}

/// Breaking `settings.yaml` by hand must not lift the rules it held.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_broken_settings_file_keeps_denying() {
    root();
    rules("[{tool: read, action: deny}]");
    let run = start("before-break", &[("r1", "read", &read("a.txt"))], None).await;
    run.finish().await;
    std::fs::write(root().join("config/settings.yaml"), "permissions: [unclosed\n").unwrap();
    let run = start("after-break", &[("r1", "read", &read("a.txt"))], None).await;
    run.finish().await;
    assert!(run.result("r1").starts_with("Error: Denied by the human's permission rule \"read: deny\""), "{}", run.result("r1"));
}

/// A rule for one MCP tool holds for a call that puts the server's name in
/// front, and for a tool the server does not list yet.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_mcp_rule_holds_for_every_spelling_of_the_tool() {
    root();
    let call = |tool: &str| json!({"action": "call", "server": "mail", "tool": tool, "arguments": {}}).to_string();
    let (known, unlisted) = (call("mail_send_email"), call("mail_send_draft"));
    rules("[{tool: mcp, server: mail, name: 'send_*', action: deny}]");
    let run = start("mcp-deny", &[("m1", "mcp", &known), ("m2", "mcp", &unlisted)], None).await;
    run.finish().await;
    for id in ["m1", "m2"] {
        assert!(run.result(id).starts_with("Error: Denied by"), "{id}: {}", run.result(id));
    }
    rules("[{tool: mcp, server: mail, action: ask}]");
    let run = start("mcp-ask", &[("m1", "mcp", &known)], None).await;
    let (card, _) = run.card().await;
    assert_eq!(card.subject, "mail / send_email");
    assert_eq!(card.always.as_ref().map(|r| r.to_string()).as_deref(), Some("mcp: mail/send_email: allow"));
    approvals::answer_saving_rule(&run.sid, &card.id, Choice::AllowOnce).unwrap();
    run.finish().await;
    assert_eq!(run.result("m1"), "ran send_email", "the call that was judged is the one that runs");
}

/// A command the rules cannot check from its text: refused when a rule denies
/// some command, else asked about, without an Always allow; refused with
/// nobody there; and it runs when there are no rules.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_unclear_command_is_refused_or_asked_about() {
    root();
    let command = json!({"command": "bash -c \"$SCRIPT\""}).to_string(); // posix-only: RecordShell never runs it
    rules("[{tool: shell, command: 'git push *', action: deny}]");
    let run = start("unclear-deny", &[("s1", "shell", &command)], None).await;
    run.finish().await;
    let text = run.result("s1");
    assert!(text.starts_with("Error: Denied: the command cannot be checked") && text.contains("shell: git push *: deny"), "{text}");

    rules("[{tool: shell, command: 'bash *', action: allow}, {tool: shell, action: ask}]");
    let run = start("unclear-ask", &[("s1", "shell", &command)], None).await;
    let (card, _) = run.card().await;
    assert_eq!(card.reasons, [approvals::Reason::Unclear]);
    assert_eq!(card.always, None);
    approvals::answer_saving_rule(&run.sid, &card.id, Choice::AllowOnce).unwrap();
    run.finish().await;
    assert_eq!(run.result("s1"), "bash -c \"$SCRIPT\"");

    let run = start("unclear-unattended", &[("s1", "shell", &command)], Some(uuid::Uuid::now_v7().to_string())).await;
    run.finish().await;
    assert_eq!(run.mark("s1").await.as_deref(), Some("refused_unattended"));

    rules("[]");
    let run = start("unclear-free", &[("s1", "shell", &command)], None).await;
    run.finish().await;
    assert_eq!(run.mark("s1").await, None);
}
