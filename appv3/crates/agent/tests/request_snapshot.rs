//! The first request a lead turn, a copy's turn and a goal turn send to the
//! model, compared byte for byte with a stored snapshot.
//!
//! The tool definitions and the system prompt open the cached prompt
//! prefix, so a change to how tools are assembled must not move a byte of
//! them for a user who installed nothing. Machine-specific text (the temp
//! root, ids, the shell's environment line) is normalised first. The tool
//! list is stored once at the top level; a scenario carries its own `tools`
//! only when they differ from the lead's. After a
//! deliberate prompt or tool change, rewrite the snapshot with
//! `UPDATE_REQUEST_SNAPSHOT=1 cargo test -p appv3-agent --test integration request_snapshot::`.

use crate::common;

use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::tools::team::TeamTool;
use appv3_agent::{manager, store};
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::paths::WorkspacePaths;
use appv3_tools::{Tool, ToolContext};
use serde_json::{json, Value};
use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

const SNAPSHOT: &str = "tests/snapshots/requests.json";

/// Settings are process-wide, so every scenario shares one set of roots.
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
        std::env::set_var("OPENAGENTD_SHELL_SNAPSHOT", "false");
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        std::fs::create_dir_all(root.path().join("config")).unwrap();
        std::fs::write(root.path().join("config/settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
        // A user's first model choice writes the default agent's profile,
        // whose body is part of the prompt.
        appv3_agent::profiles::default::set_model_if_unset(&root.path().join("config/agents"), "mock:lead", None).unwrap();
        root
    })
    .path()
}

/// The first model call of a lead turn of the default agent, with a goal
/// running when `goal` is set.
async fn lead_request(name: &str, goal: bool) -> Value {
    let root = root();
    let pool = appv3_db::create_pool(root.join(format!("{name}.db"))).await.unwrap();
    let ws = root.join("project");
    std::fs::create_dir_all(&ws).unwrap();
    let mock = Arc::new(MockProvider::new(vec![MockProvider::text("Done."), MockProvider::text(&json!({"met": true, "reason": "done"}).to_string())]));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let p2 = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let agent = loader::rebuild_agent_from_disk(&appv3_agent::profiles::default::default_file(&root.join("config/agents")), &factory).unwrap();
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);
    let sid = uuid::Uuid::now_v7().to_string();
    if goal {
        let id = uuid::Uuid::parse_str(&sid).unwrap();
        appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.display().to_string(), ..Default::default() }).await.unwrap();
        session.start_goal_from_plan(&sid, "ship the release notes", Some(1)).await.unwrap();
    }
    session.handle_user_message(UserMessage { content: "hi".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    if let Some(mut sub) = store().attach(&sid) {
        let _ = tokio::time::timeout(Duration::from_secs(20), async { while sub.next().await.is_some() {} }).await;
    }
    tokio::time::timeout(Duration::from_secs(20), session.wait_turn_finished()).await.expect("turn finishes");
    let rows = appv3_db::llm_window_rows(&pool, &sid, true).await.unwrap();
    let notes: Vec<_> = rows.iter().filter(|row| row.content.as_deref().is_some_and(|text| text.starts_with("<attribution>\n"))).collect();
    assert_eq!(notes.len(), 1, "attribution is saved once in history");
    assert!(notes[0].pinned && notes[0].kind == appv3_db::kind::NOTE);
    assert_eq!(notes[0].extra_json().unwrap()["hidden_from_user"], true);
    let (visible, _, _) = appv3_db::history_page(&pool, &sid, None).await.unwrap();
    assert!(!visible.iter().any(|row| row.id == notes[0].id), "the saved note is hidden from the transcript");
    let calls = mock.calls.lock().unwrap();
    render(calls.first().expect("the model was called"))
}

/// The first model call of a copy the lead starts through `team`, built the
/// way a real delegation builds it (the lead's agent, tools and prompt, then
/// the request that says it is a copy).
async fn copy_request() -> Value {
    let root = root();
    let pool = appv3_db::create_pool(root.join("copy.db")).await.unwrap();
    // Every copy runs its sender's model: one provider answers the copy.
    let (lead_mock, copy_mock) = (Arc::new(MockProvider::new(vec![])), Arc::new(MockProvider::new(vec![MockProvider::text("Mapped.")])));
    let factory: ProviderFactory = common::CopyRouter::factory(lead_mock, copy_mock.clone());
    manager::init(pool.clone(), factory.clone());
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), ..Default::default() }).await.unwrap();
    manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
    let delegate = TeamTool::new(sid.clone(), pool.clone());
    let ctx = ToolContext {
        session_id: Some(sid.clone()),
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        paths: Arc::new(WorkspacePaths::new(&dir, Some(sid.clone()))),
        workspace: Some(ws.clone()),
        output: None,
        metadata: Default::default(),
        messages: None,
    };
    delegate.run(&ctx, json!({"message": "map the code", "fork": false})).await.expect("delegated");
    let deadline = Instant::now() + Duration::from_secs(20);
    while copy_mock.calls.lock().unwrap().is_empty() {
        assert!(Instant::now() < deadline, "the copy never called the model");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let calls = copy_mock.calls.lock().unwrap();
    render(&calls[0])
}

fn render((messages, tools, kwargs): &appv3_providers::mock::MockCall) -> Value {
    let messages: Vec<Value> = messages
        .iter()
        .map(|m| match m {
            ChatMessage::System { content, .. } => json!({"role": "system", "content": content}),
            ChatMessage::User { content, parts, .. } => json!({"role": "user", "content": content, "parts": parts.as_ref().map(|p| format!("{p:?}"))}),
            ChatMessage::Assistant(a) => json!({"role": "assistant", "debug": format!("{a:?}")}),
            ChatMessage::Tool { content, tool_call_id, name, .. } => json!({"role": "tool", "content": content, "tool_call_id": tool_call_id, "name": name}),
        })
        .collect();
    let kwargs: serde_json::Map<String, Value> = kwargs.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
    normalize(json!({"messages": messages, "tools": tools, "kwargs": kwargs}))
}

/// Replaces what differs by machine and by run.
fn normalize(v: Value) -> Value {
    let canonical = std::fs::canonicalize(root()).unwrap().display().to_string();
    let mut roots = vec![canonical.trim_start_matches(r"\\?\").to_string(), canonical.clone(), root().display().to_string()];
    roots.extend(roots.clone().iter().map(|r| r.replace('\\', "/")));
    roots.sort_by_key(|r| std::cmp::Reverse(r.len()));
    let uuid = regex::Regex::new(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}").unwrap();
    let today = regex::Regex::new(r"<current_date>\d{4}-\d{2}-\d{2} \(UTC\)</current_date>").unwrap();
    // A path under the root, which Windows writes with backslashes.
    let under_root = regex::Regex::new(r"<ROOT>[^\s`'\x22)]*").unwrap();
    fn walk(v: Value, f: &dyn Fn(&str) -> String) -> Value {
        match v {
            Value::String(s) => Value::String(f(&s)),
            Value::Array(a) => Value::Array(a.into_iter().map(|x| walk(x, f)).collect()),
            Value::Object(m) => Value::Object(m.into_iter().map(|(k, x)| (k, walk(x, f))).collect()),
            other => other,
        }
    }
    walk(v, &|s: &str| {
        let s = roots.iter().fold(s.to_string(), |s, r| s.replace(r.as_str(), "<ROOT>"));
        let s = under_root.replace_all(&s, |m: &regex::Captures| m[0].replace('\\', "/")).into_owned();
        let s = uuid.replace_all(&s, "<UUID>").into_owned();
        let s = today.replace_all(&s, "<current_date><DATE> (UTC)</current_date>").into_owned();
        match s.split_once(" Environment: ") {
            Some((head, _)) if head.contains("shell") || head.contains("command") => format!("{head} Environment: <ENV>"),
            _ => s,
        }
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn requests_match_the_snapshot() {
    let lead = lead_request("code", false).await;
    let copy = copy_request().await;
    let goal = lead_request("goal", true).await;
    for request in [&lead, &copy, &goal] {
        let messages = request["messages"].as_array().unwrap();
        let notes: Vec<_> = messages.iter().filter(|message| message["content"].as_str().is_some_and(|text| text.contains("Generated with [OpenAgentd]"))).collect();
        assert_eq!(notes.len(), 1, "each request contains one attribution note");
        assert_eq!(notes[0]["role"], "user", "attribution belongs in conversation context, not the system prompt");
        let text = notes[0]["content"].as_str().unwrap();
        assert!(text.contains("<attribution>\ngit commit: `--trailer 'Co-authored-by: OpenAgentd"), "{text}");
        assert!(!messages.iter().any(|message| message["role"] == "system" && message["content"].as_str().is_some_and(|text| text.contains("Co-authored-by: OpenAgentd"))));
    }
    let tools = lead["tools"].clone();
    let shared = |mut scenario: Value| {
        if scenario["tools"] == tools {
            scenario.as_object_mut().expect("a request is an object").remove("tools");
        }
        scenario
    };
    let got = serde_json::to_string_pretty(&json!({"tools": tools, "lead": shared(lead), "copy": shared(copy), "goal": shared(goal)})).unwrap() + "\n";
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join(SNAPSHOT);
    if std::env::var_os("UPDATE_REQUEST_SNAPSHOT").is_some() {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, &got).unwrap();
        return;
    }
    // A Windows checkout may turn the file's line endings into CRLF.
    let want = std::fs::read_to_string(&path).expect("snapshot exists; create it with UPDATE_REQUEST_SNAPSHOT=1").replace("\r\n", "\n");
    if got != want {
        let first_diff = got.lines().zip(want.lines()).enumerate().find(|(_, (g, w))| g != w).map(|(i, (g, w))| format!("line {}:\n  got:  {g}\n  want: {w}", i + 1));
        let lengths =
            || format!("lengths differ: {} lines, want {}; got's extra lines start with {:?}", got.lines().count(), want.lines().count(), got.lines().nth(want.lines().count()));
        panic!("the model request changed; {}", first_diff.unwrap_or_else(lengths));
    }
}
