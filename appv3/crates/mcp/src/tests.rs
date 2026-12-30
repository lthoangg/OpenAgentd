use super::*;

/// Tiny MCP server over stdio implemented as a shell script.
#[tokio::test]
async fn stdio_roundtrip() {
    let d = tempfile::tempdir().unwrap();
    let script = d.path().join("srv.py");
    std::fs::write(
        &script,
        r#"import sys, json
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    if m["method"] == "initialize":
        r = {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "t", "version": "1"}}
    elif m["method"] == "tools/list":
        r = {"tools": [{"name": "echo", "description": "Echo", "inputSchema": {"type": "object", "properties": {"x": {"type": "string"}}}}]}
    elif m["method"] == "tools/call":
        r = {"content": [{"type": "text", "text": "got " + m["params"]["arguments"].get("x", "")}]}
    else:
        r = {}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
"#,
    )
    .unwrap();
    let Some(py) = which_in("python3", &std::env::var("PATH").unwrap_or_default()) else { return };
    let c = McpClient::stdio(&py, &[script.display().to_string()], &[]).unwrap();
    c.initialize().await.unwrap();
    let tools = c.list_tools().await.unwrap();
    assert_eq!(tools[0]["name"], "echo");
    let r = c.call_tool("echo", json!({"x": "hi"})).await.unwrap();
    assert_eq!(tool::extract_text(r.get("content")), "got hi");
    c.close().await;
    assert!(c.list_tools().await.is_err());
}

/// The `mcp` tool over `m`, and a context that denies paths outside `dir`.
fn hub_in(m: &Arc<McpManager>, dir: &std::path::Path) -> (hub::McpHubTool, appv3_tools::ToolContext) {
    let meta = serde_json::Map::new();
    let ctx = appv3_tools::ToolContext {
        session_id: None,
        agent_name: "t".into(),
        tool_call_id: "c".into(),
        paths: Arc::new(appv3_tools::WorkspacePaths::new(dir, None)),
        workspace: None,
        output: None,
        metadata: Arc::new(Mutex::new(meta)),
        messages: None,
    };
    (hub::McpHubTool::new(m.clone()), ctx)
}

/// The text a tool answered; anything else fails the test.
fn text(r: appv3_tools::ToolResult) -> String {
    match r {
        Ok(appv3_tools::ToolOutput::Text(t)) => t,
        other => panic!("{other:?}"),
    }
}

/// The `mcp` tool searches and calls a live stdio server end to end.
#[tokio::test]
async fn hub_searches_and_calls_a_live_server() {
    let d = tempfile::tempdir().unwrap();
    let script = d.path().join("srv.py");
    std::fs::write(
            &script,
            r#"import sys, json
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    if m["method"] == "initialize":
        r = {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "t", "version": "1"}}
    elif m["method"] == "tools/list":
        r = {"tools": [{"name": "echo", "description": "Echo text back", "annotations": {"readOnlyHint": True}, "inputSchema": {"type": "object", "properties": {"x": {"type": "string"}}, "required": ["x"]}}]}
    elif m["method"] == "tools/call":
        r = {"content": [{"type": "text", "text": "got " + m["params"]["arguments"].get("x", "")}]}
    else:
        r = {}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
"#,
        )
        .unwrap();
    let path = std::env::var("PATH").unwrap_or_default();
    let Some(py) = which_in("python3", &path) else { return };
    let cfg = config::parse_config(&json!({"servers": {"echoes": {"command": py, "args": [script.display().to_string()], "env": {"PATH": path}}}})).unwrap();
    let m = Arc::new(McpManager::default());
    m.spawn_runner("echoes", &cfg.servers["echoes"]);
    m.wait_until_ready(Duration::from_secs(20)).await;
    assert_eq!(m.get_status("echoes").unwrap().state.as_str(), "ready");

    let (hub, ctx) = hub_in(&m, d.path());
    use appv3_tools::Tool;
    let found = text(hub.run(&ctx, json!({"action": "search", "query": "echo"})).await);
    assert!(found.contains(r#""server":"echoes","tool":"echo","read_only":true"#), "{found}");
    let got = text(hub.run(&ctx, json!({"action": "call", "server": "echoes", "tool": "echo", "arguments": {"x": "hi"}})).await);
    assert_eq!(got, "got hi");
    m.stop_all().await;
}

/// A server that answers the handshake but never `tools/call`, logging
/// every method it receives (with the cancelled request's id).
fn silent_server(d: &std::path::Path) -> Option<(String, std::path::PathBuf, std::path::PathBuf)> {
    let script = d.join("silent.py");
    let log = d.join("methods.log");
    let src = r#"import sys, json
log = open(sys.argv[1], "a")
for line in sys.stdin:
    m = json.loads(line)
    log.write(m.get("method", "") + " " + json.dumps((m.get("params") or {}).get("requestId")) + "\n"); log.flush()
    if "id" not in m or m["method"] == "tools/call": continue
    r = {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "t", "version": "1"}} if m["method"] == "initialize" else {}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
"#;
    std::fs::write(&script, src).unwrap();
    let py = which_in("python3", &std::env::var("PATH").unwrap_or_default())?;
    Some((py, script, log))
}

async fn logged_cancel(log: &std::path::Path) -> String {
    for _ in 0..50 {
        let text = std::fs::read_to_string(log).unwrap_or_default();
        if text.contains("notifications/cancelled") {
            return text;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    std::fs::read_to_string(log).unwrap_or_default()
}

#[test]
fn initialize_waits_for_a_sign_in_in_progress() {
    let wait = std::time::Duration::from_secs(600);
    let c = McpClient::http("https://example.invalid/mcp", &[], None, config::HttpKind::Streamable).unwrap();
    assert_eq!(c.deadline("initialize").as_secs(), 30);
    let c = c.with_sign_in_wait(Some(wait));
    // The user approves in a browser during `initialize`'s first 401.
    assert_eq!(c.deadline("initialize"), wait);
    assert_eq!(c.deadline("tools/list").as_secs(), 30);
}

#[tokio::test]
async fn stdio_tool_call_times_out_and_is_cancelled() {
    let d = tempfile::tempdir().unwrap();
    let Some((py, script, log)) = silent_server(d.path()) else { return };
    let c = McpClient::stdio(&py, &[script.display().to_string(), log.display().to_string()], &[]).unwrap();
    // Handshake on the default deadline: Python can take over 1 s to start on Windows.
    c.initialize().await.unwrap();
    let c = c.with_timeout(Some(1));
    let e = c.call_tool("echo", json!({})).await.unwrap_err();
    assert!(e.to_string().contains("timed out after 1 s"), "{e}");
    assert_eq!(c.pending_len(), 0);
    // `tools/call` was request 2 (after `initialize`).
    let text = logged_cancel(&log).await;
    assert!(text.contains("notifications/cancelled 2"), "{text}");
    c.close().await;
}

#[tokio::test]
async fn dropping_a_stdio_call_cancels_it() {
    let d = tempfile::tempdir().unwrap();
    let Some((py, script, log)) = silent_server(d.path()) else { return };
    let c = McpClient::stdio(&py, &[script.display().to_string(), log.display().to_string()], &[]).unwrap();
    c.initialize().await.unwrap();
    assert!(tokio::time::timeout(std::time::Duration::from_millis(300), c.call_tool("echo", json!({}))).await.is_err());
    assert_eq!(c.pending_len(), 0);
    let text = logged_cancel(&log).await;
    assert!(text.contains("notifications/cancelled 2"), "{text}");
    c.close().await;
}

#[test]
fn server_timeout_is_validated_and_round_trips() {
    let ok = config::parse_config(&json!({"servers": {"a": {"command": "x", "timeout": 120}}})).unwrap();
    assert_eq!(ok.servers["a"].timeout(), Some(120));
    assert_eq!(ok.servers["a"].dump()["timeout"], 120);
    let none = config::parse_config(&json!({"servers": {"a": {"command": "x"}}})).unwrap();
    assert!(none.servers["a"].dump().get("timeout").is_none());
    for bad in [json!(0), json!(271), json!("x")] {
        assert!(config::parse_config(&json!({"servers": {"a": {"command": "x", "timeout": bad}}})).is_err(), "{bad}");
    }
}

/// A server whose one tool reports the directory it runs in and the
/// `PLUGIN_MARK` of its environment, as `<directory>|<mark>`.
const WHERE_SERVER: &str = r#"import sys, json, os
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    if m["method"] == "initialize":
        r = {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "t", "version": "1"}}
    elif m["method"] == "tools/list":
        r = {"tools": [{"name": "where", "description": "Report the working directory", "annotations": {"readOnlyHint": True}, "inputSchema": {"type": "object", "properties": {}}}]}
    elif m["method"] == "tools/call":
        r = {"content": [{"type": "text", "text": os.getcwd() + "|" + os.environ.get("PLUGIN_MARK", "")}]}
    else:
        r = {}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
"#;

fn real(path: impl AsRef<Path>) -> std::path::PathBuf {
    std::fs::canonicalize(path).unwrap()
}

#[tokio::test]
async fn a_stdio_server_starts_in_its_working_directory_when_it_has_one() {
    let Some(py) = which_in("python3", &std::env::var("PATH").unwrap_or_default()) else { return };
    let d = tempfile::tempdir().unwrap();
    let script = d.path().join("srv.py");
    std::fs::write(&script, WHERE_SERVER).unwrap();
    let work = d.path().join("work");
    std::fs::create_dir(&work).unwrap();
    let args = [script.display().to_string()];
    let said = |c: McpClient| async move {
        c.initialize().await.unwrap();
        let r = c.call_tool("where", json!({})).await.unwrap();
        c.close().await;
        tool::extract_text(r.get("content"))
    };
    let in_work = said(McpClient::stdio_in(&py, &args, &[], Some(&work)).unwrap()).await;
    assert_eq!(real(in_work.split('|').next().unwrap()), real(&work));
    // No directory: the child keeps this process's, as it always did.
    let here = said(McpClient::stdio(&py, &args, &[]).unwrap()).await;
    assert_eq!(real(here.split('|').next().unwrap()), real(std::env::current_dir().unwrap()));
}

#[test]
fn a_relative_program_path_is_looked_for_in_the_servers_directory() {
    let dir = Path::new("/plugins/p");
    assert_eq!(program_in("./bin/server", Some(dir)), dir.join("./bin/server").display().to_string());
    assert_eq!(program_in("bin/server", Some(dir)), dir.join("bin/server").display().to_string());
    assert_eq!(program_in("node", Some(dir)), "node", "a bare name is looked up on PATH");
    assert_eq!(program_in("./bin/server", None), "./bin/server", "without a directory nothing changes");
    assert_eq!(program_in("node", None), "node");
    #[cfg(unix)]
    assert_eq!(program_in("/usr/bin/node", Some(dir)), "/usr/bin/node");
}

/// A plugin's server runs in its directory with its environment, and the
/// `mcp` tool searches and calls it by its `<plugin>/<server>` name.
#[tokio::test]
async fn a_plugin_server_runs_live_and_the_mcp_tool_reaches_it_by_its_full_name() {
    let path = std::env::var("PATH").unwrap_or_default();
    let Some(py) = which_in("python3", &path) else { return };
    let d = tempfile::tempdir().unwrap();
    let script = d.path().join("srv.py");
    std::fs::write(&script, WHERE_SERVER).unwrap();
    let work = d.path().join("plugins").join("changelog-tools");
    std::fs::create_dir_all(&work).unwrap();
    let mut env = IndexMap::new();
    env.insert("PATH".to_string(), path);
    env.insert("PLUGIN_MARK".to_string(), "from-plugin".to_string());
    let cfg = ServerConfig::Stdio { command: py, args: vec![script.display().to_string()], env, enabled: true, timeout: None, cwd: Some(work.clone()) };
    let m = Arc::new(McpManager::default());
    m.apply_plugin_servers(vec![plugin::Wanted { name: "changelog-tools/github".into(), plugin: "changelog-tools".into(), config: cfg }]).await;
    m.wait_until_ready(Duration::from_secs(20)).await;
    let st = m.get_status("changelog-tools/github").unwrap();
    assert_eq!((st.state.as_str(), st.plugin.as_deref()), ("ready", Some("changelog-tools")), "{st:?}");
    assert_eq!(st.tool_names, ["changelog-tools/github_where"]);

    let (hub, ctx) = hub_in(&m, d.path());
    use appv3_tools::Tool;
    let found = text(hub.run(&ctx, json!({"action": "search", "server": "changelog-tools/github"})).await);
    assert!(found.contains(r#""server":"changelog-tools/github","tool":"where","read_only":true"#), "{found}");
    let got = text(hub.run(&ctx, json!({"action": "call", "server": "changelog-tools/github", "tool": "where"})).await);
    let (dir, mark) = got.split_once('|').unwrap();
    assert_eq!((real(dir), mark), (real(&work), "from-plugin"));
    // The `<server>_<tool>` name older transcripts used reaches it too.
    let older = text(hub.run(&ctx, json!({"action": "call", "server": "changelog-tools/github", "tool": "changelog-tools/github_where"})).await);
    assert_eq!(older, got);

    m.apply_plugin_servers(vec![]).await;
    assert!(m.get_status("changelog-tools/github").is_none());
}

use appv3_core::machine::{check_table, Machine};
use state::{ManagerEvent, ManagerMachine, ManagerState, RunnerEvent, RunnerMachine};
use RunnerState::*;

const RUNNER_STATES: [RunnerState; 9] =
    [Stopped, Starting, Ready, Unreachable, Error, AuthRequired, NeedsApproval, Stopping { keep_session: false }, Stopping { keep_session: true }];
const RUNNER_EVENTS: [RunnerEvent; 8] = [
    RunnerEvent::Ready,
    RunnerEvent::Failed,
    RunnerEvent::Unreachable,
    RunnerEvent::Lost,
    RunnerEvent::NeedsAuth,
    RunnerEvent::Stop { keep_session: false },
    RunnerEvent::Stop { keep_session: true },
    RunnerEvent::Finished,
];

/// Every runner starts once: only a ready server, or one still being tried
/// slowly, changes after it settled. Any other settled runner is final.
#[test]
fn runner_transitions_follow_the_table() {
    check_table::<RunnerMachine>(&RUNNER_STATES, &RUNNER_EVENTS);
    assert_eq!(RUNNER_STATES.map(|s| s.server_state().as_str()), ["stopped", "starting", "ready", "error", "error", "auth_required", "needs_approval", "stopped", "stopped"]);
    assert_eq!(RUNNER_STATES.map(RunnerState::settled), [true, false, true, true, true, true, true, false, false]);
}

#[test]
fn a_settled_runner_refuses_every_event() {
    for state in [Stopped, Error, AuthRequired, NeedsApproval] {
        for event in RUNNER_EVENTS {
            assert_eq!(RunnerMachine::step(&state, &event), None, "{state:?} / {event:?}");
        }
    }
}

#[test]
fn a_stopping_runner_is_not_made_ready_and_a_ready_one_fails_only_by_losing_its_server() {
    assert_eq!(RunnerMachine::step(&Stopping { keep_session: false }, &RunnerEvent::Ready), None);
    assert_eq!(RunnerMachine::step(&Ready, &RunnerEvent::Failed), Some(Error));
    assert_eq!(RunnerMachine::step(&Ready, &RunnerEvent::Lost), Some(Starting), "a lost connection is tried again");
    assert_eq!(RunnerMachine::step(&Starting, &RunnerEvent::Lost), None, "only a ready server can lose its connection");
    assert_eq!(RunnerMachine::step(&Ready, &RunnerEvent::NeedsAuth), None);
    assert_eq!(RunnerMachine::step(&Starting, &RunnerEvent::Finished), None, "only a stop ends a start in `stopped`");
}

#[test]
fn a_second_stop_keeps_the_session_if_either_asked_to() {
    let first = RunnerMachine::step(&Ready, &RunnerEvent::Stop { keep_session: true }).unwrap();
    assert_eq!(RunnerMachine::step(&first, &RunnerEvent::Stop { keep_session: false }), Some(Stopping { keep_session: true }));
    let first = RunnerMachine::step(&Ready, &RunnerEvent::Stop { keep_session: false }).unwrap();
    assert_eq!(RunnerMachine::step(&first, &RunnerEvent::Stop { keep_session: true }), Some(Stopping { keep_session: true }));
}

#[test]
fn manager_transitions_follow_the_table() {
    check_table::<ManagerMachine>(&[ManagerState::Idle, ManagerState::Running], &[ManagerEvent::Start, ManagerEvent::Reload, ManagerEvent::Stop]);
    assert_eq!(ManagerMachine::step(&ManagerState::Running, &ManagerEvent::Start), None, "start is idempotent");
}

#[tokio::test]
async fn a_late_completion_does_not_overwrite_a_settled_runner() {
    let cfg = config::parse_config(&json!({"servers": {"s": {"command": "x"}}})).unwrap();
    let runner = Runner::new("s", &cfg.servers["s"], Starting, None);
    assert!(!runner.wait_settled(Duration::from_millis(10)).await, "starting is not settled");
    assert!(runner.settle(RunnerEvent::Failed, Some("boom".into())));
    assert!(!runner.settle(RunnerEvent::Finished, None), "a stale stop is ignored");
    let st = runner.status();
    assert_eq!((st.state.as_str(), st.error.as_deref()), ("error", Some("boom")));
    assert!(runner.wait_settled(Duration::from_millis(10)).await);
}

/// A stop and a failed start can arrive together; whichever comes first,
/// the runner ends in `error` with its reason, never in `stopped` with the
/// reason lost, and a stop that came second is refused.
#[test]
fn a_stop_racing_a_failed_start_ends_in_error() {
    let cfg = config::parse_config(&json!({"servers": {"s": {"command": "x"}}})).unwrap();
    for _ in 0..200 {
        let runner = Runner::new("s", &cfg.servers["s"], Starting, None);
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let stopper = {
            let (runner, barrier) = (runner.clone(), barrier.clone());
            std::thread::spawn(move || {
                barrier.wait();
                runner.request_stop(false)
            })
        };
        barrier.wait();
        assert!(runner.settle(RunnerEvent::Failed, Some("boom".into())), "a start that fails settles from `starting` or `stopping`");
        stopper.join().unwrap();
        let st = runner.status();
        assert_eq!((st.state.as_str(), st.error.as_deref()), ("error", Some("boom")));
        assert!(!runner.request_stop(false), "a settled runner is not stopped again");
    }
}

/// Two callers stop one runner at once; the process going down wins, in
/// either order, and exactly one of them found it running.
#[test]
fn two_stops_at_once_join_and_keep_the_session_if_either_asked() {
    let cfg = config::parse_config(&json!({"servers": {"s": {"command": "x"}}})).unwrap();
    for _ in 0..200 {
        let runner = Runner::new("s", &cfg.servers["s"], Ready, None);
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let a = {
            let (runner, barrier) = (runner.clone(), barrier.clone());
            std::thread::spawn(move || {
                barrier.wait();
                runner.request_stop(true)
            })
        };
        barrier.wait();
        let b = runner.request_stop(false);
        assert!(a.join().unwrap() && b, "the second stop joins the first");
        assert_eq!(runner.state(), Stopping { keep_session: true });
    }
}

/// A start attempt that fails has settled, but the server is not ready.
#[tokio::test]
async fn a_server_that_cannot_start_settles_as_an_error() {
    let d = tempfile::tempdir().unwrap();
    let missing = d.path().join("no-such-server").display().to_string();
    let cfg = config::parse_config(&json!({"servers": {"broken": {"command": missing, "env": {"PATH": d.path().display().to_string()}}}})).unwrap();
    let m = McpManager::default();
    m.spawn_runner("broken", &cfg.servers["broken"]);
    m.wait_until_ready(Duration::from_secs(20)).await;
    let st = m.get_status("broken").unwrap();
    assert_eq!(st.state.as_str(), "error", "{st:?}");
    assert!(st.error.is_some());
    assert_eq!(m.tools_for_server("broken").map(|t| t.len()), Some(0));
}

/// Stopping a ready server leaves the runner stopped, without its tools
/// or client, rather than still claiming `ready`.
#[tokio::test]
async fn stopping_a_ready_server_leaves_it_stopped_without_tools() {
    let path = std::env::var("PATH").unwrap_or_default();
    let py = which_in("python3", &path).expect("this test needs python3 on PATH: it runs a small stdio MCP server");
    let d = tempfile::tempdir().unwrap();
    let script = d.path().join("srv.py");
    std::fs::write(&script, WHERE_SERVER).unwrap();
    let cfg = config::parse_config(&json!({"servers": {"w": {"command": py, "args": [script.display().to_string()], "env": {"PATH": path}}}})).unwrap();
    let m = McpManager::default();
    m.spawn_runner("w", &cfg.servers["w"]);
    m.wait_until_ready(Duration::from_secs(20)).await;
    let runner = m.runners.read().unwrap().get("w").cloned().unwrap();
    assert_eq!(m.get_status("w").unwrap().state.as_str(), "ready");

    McpManager::stop_runner(&runner).await;
    let st = m.get_status("w").unwrap();
    assert_eq!(st.state.as_str(), "stopped", "{st:?}");
    assert!(st.tool_names.is_empty());
    assert_eq!(m.tools_for_server("w").map(|t| t.len()), Some(0));
    assert!(runner.client().is_none());
}

/// A stdio server that answers `initialize` and `tools/list`, then exits.
const DYING_SERVER: &str = r#"import sys, json
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    if m["method"] == "initialize":
        r = {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "t", "version": "1"}}
    else:
        r = {"tools": [{"name": "t", "description": "A tool", "inputSchema": {"type": "object", "properties": {}}}]}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
    if m["method"] == "tools/list":
        sys.exit(0)
"#;

/// A server that was ready and then dies must not stay `ready`: its tools
/// would be offered to the agent and fail on every call.
#[tokio::test]
async fn a_ready_server_that_exits_becomes_an_error_without_tools() {
    let path = std::env::var("PATH").unwrap_or_default();
    let py = which_in("python3", &path).expect("this test needs python3 on PATH: it runs a small stdio MCP server");
    let d = tempfile::tempdir().unwrap();
    let script = d.path().join("srv.py");
    std::fs::write(&script, DYING_SERVER).unwrap();
    let cfg = config::parse_config(&json!({"servers": {"d": {"command": py, "args": [script.display().to_string()], "env": {"PATH": path}}}})).unwrap();
    let m = McpManager::default();
    m.spawn_runner("d", &cfg.servers["d"]);
    let runner = m.runners.read().unwrap().get("d").cloned().unwrap();
    let mut state = runner.state.subscribe();
    let died = tokio::time::timeout(Duration::from_secs(20), state.wait_for(|s| *s == Error)).await;
    assert!(died.is_ok(), "still {:?}", runner.state());
    let st = m.get_status("d").unwrap();
    assert_eq!(st.state.as_str(), "error");
    assert!(st.error.as_deref().is_some_and(|e| e.contains("closed")), "{st:?}");
    assert_eq!(m.tools_for_server("d").map(|t| t.len()), Some(0));
    assert!(runner.client().is_none());
}

/// A stdio server that exits after listing its tools the first time it is
/// started (`argv[1]` is a file that remembers it) and stays up after that.
const CRASHES_ONCE_SERVER: &str = r#"import sys, json, os
marker = sys.argv[1]
first = not os.path.exists(marker)
with open(marker, "a") as f: f.write("start\n")
for line in sys.stdin:
    m = json.loads(line)
    if "id" not in m: continue
    if m["method"] == "initialize":
        r = {"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "t", "version": "1"}}
    else:
        r = {"tools": [{"name": "t", "description": "A tool", "inputSchema": {"type": "object", "properties": {}}}]}
    print(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": r}), flush=True)
    if first and m["method"] == "tools/list":
        sys.exit(0)
"#;

/// A server that crashes once is connected again on its own: its tools come
/// back and nobody has to restart it.
#[tokio::test]
async fn a_ready_server_that_exits_is_connected_again() {
    let path = std::env::var("PATH").unwrap_or_default();
    let py = which_in("python3", &path).expect("this test needs python3 on PATH: it runs a small stdio MCP server");
    let d = tempfile::tempdir().unwrap();
    let script = d.path().join("srv.py");
    std::fs::write(&script, CRASHES_ONCE_SERVER).unwrap();
    let marker = d.path().join("starts");
    let args = [script.display().to_string(), marker.display().to_string()];
    let cfg = config::parse_config(&json!({"servers": {"c": {"command": py, "args": args, "env": {"PATH": path}}}})).unwrap();
    let m = McpManager::default();
    m.spawn_runner("c", &cfg.servers["c"]);
    let runner = m.runners.read().unwrap().get("c").cloned().unwrap();
    let mut state = runner.state.subscribe();
    // Ready with a second start on record is the reconnected server. The states
    // in between are not counted: the first `ready` can be over before this
    // task runs, and a watch keeps only the newest value.
    let starts = || std::fs::read_to_string(&marker).unwrap_or_default().lines().count();
    // `is_ok` here drops the guard `wait_for` returns, which locks the state.
    let back = tokio::time::timeout(Duration::from_secs(20), state.wait_for(|s| *s == Error || (*s == Ready && starts() == 2))).await.is_ok();
    assert!(back, "still {:?} after {} starts", runner.state(), starts());
    assert_eq!(runner.state(), Ready);
    assert_eq!(starts(), 2, "started twice");
    assert_eq!(m.get_status("c").unwrap().error, None);
    assert_eq!(m.tools_for_server("c").map(|t| t.len()), Some(1));
    assert!(runner.client().is_some());
    m.stop_all().await;
}

/// A Streamable HTTP server that keeps sessions: `initialize` opens one,
/// every other request needs one it knows, and DELETE ends it. Returns
/// its URL, the requests it got (`<what> <session>`), and its sessions.
async fn session_server() -> (String, Arc<Mutex<Vec<String>>>, Arc<Mutex<Vec<String>>>) {
    use axum::http::{HeaderMap, Method, StatusCode};
    use axum::response::IntoResponse;
    let log: Arc<Mutex<Vec<String>>> = Arc::default();
    let open: Arc<Mutex<Vec<String>>> = Arc::default();
    let opened = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let (log2, open2) = (log.clone(), open.clone());
    let handle = move |method: Method, headers: HeaderMap, body: String| {
        let (log, open, opened) = (log2.clone(), open2.clone(), opened.clone());
        async move {
            let session = headers.get("mcp-session-id").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
            let known = open.lock().unwrap().contains(&session);
            if method == Method::DELETE {
                log.lock().unwrap().push(format!("DELETE {session}"));
                open.lock().unwrap().retain(|s| *s != session);
                return StatusCode::OK.into_response();
            }
            if method != Method::POST {
                return StatusCode::METHOD_NOT_ALLOWED.into_response();
            }
            let msg: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let (Some(id), Some(what)) = (msg.get("id").cloned(), msg["method"].as_str()) else { return StatusCode::ACCEPTED.into_response() };
            if what == "initialize" {
                let session = format!("s-{}", opened.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1);
                log.lock().unwrap().push(format!("initialize {session}"));
                open.lock().unwrap().push(session.clone());
                let result = json!({"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "fake", "version": "1"}});
                return ([("mcp-session-id", session)], axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": result}))).into_response();
            }
            log.lock().unwrap().push(format!("{what} {session}"));
            if !known {
                return StatusCode::NOT_FOUND.into_response();
            }
            let result = json!({"tools": [{"name": "draw", "description": "Draw on the canvas"}]});
            axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
        }
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/mcp", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, axum::Router::new().fallback(axum::routing::any(handle))).await.unwrap() });
    (url, log, open)
}

/// A server keeps state for a session (a canvas an app drew on). Ending
/// the session with every restart of this process lost that state.
#[tokio::test]
async fn an_http_servers_session_outlives_a_restart_of_the_process() {
    let (url, log, open) = session_server().await;
    let dir = tempfile::tempdir().unwrap();
    let cfg = config::parse_config(&json!({"servers": {"t-kept-session": {"url": url}}})).unwrap();
    // One process: its manager, with the sessions file every process shares.
    let process = || async {
        let m = McpManager { sessions: Arc::new(sessions::SessionStore::at(dir.path().join("mcp-sessions.json"))), ..Default::default() };
        m.spawn_runner("t-kept-session", &cfg.servers["t-kept-session"]);
        m.wait_until_ready(Duration::from_secs(20)).await;
        let st = m.get_status("t-kept-session").unwrap();
        assert_eq!((st.state.as_str(), st.tool_names.len()), ("ready", 1), "{st:?}");
        m
    };
    let seen = || std::mem::take(&mut *log.lock().unwrap());

    let first = process().await;
    first.stop().await;
    assert_eq!(seen(), ["initialize s-1", "tools/list s-1"], "stopping the process does not end the session");

    let second = process().await;
    assert_eq!(seen(), ["tools/list s-1"], "the next process goes on with it");

    // Stopping the one server (a restart, a removal) ends its session.
    let runner = second.runners.read().unwrap().get("t-kept-session").cloned().unwrap();
    McpManager::stop_runner(&runner).await;
    assert_eq!(seen(), ["DELETE s-1"]);
    let third = process().await;
    assert_eq!(seen(), ["initialize s-2", "tools/list s-2"]);

    // A session the server dropped meanwhile is replaced by a new one.
    third.stop().await;
    open.lock().unwrap().clear();
    let fourth = process().await;
    assert_eq!(seen(), ["tools/list s-2", "initialize s-3", "tools/list s-3"]);
    fourth.stop().await;
    assert_eq!(process().await.get_status("t-kept-session").unwrap().state.as_str(), "ready");
    assert_eq!(seen(), ["tools/list s-3"]);
}

#[tokio::test]
async fn an_apps_call_waits_for_a_server_that_is_still_connecting() {
    let (url, _, _) = session_server().await;
    let dir = tempfile::tempdir().unwrap();
    let cfg = config::parse_config(&json!({"servers": {"t-app-waits": {"url": url}}})).unwrap();
    let m = McpManager { sessions: Arc::new(sessions::SessionStore::at(dir.path().join("mcp-sessions.json"))), ..Default::default() };
    m.spawn_runner("t-app-waits", &cfg.servers["t-app-waits"]);
    assert_eq!(m.get_status("t-app-waits").unwrap().state.as_str(), "starting");
    let answer = m.call_app_tool("t-app-waits", "draw", json!({})).await;
    assert!(answer.is_ok(), "{answer:?}");
    m.stop().await;
}

/// A plugin's server is third-party code: nothing in its env or headers is
/// filled in from the environment or the stored keys. The user's own and a
/// project's servers keep their references.
#[test]
fn a_plugins_server_gets_no_secret_references_filled_in() {
    std::env::set_var("OAD_MCP_TEST_PLUGIN_SECRET", "s3cret");
    let values: IndexMap<String, String> = [("Authorization".to_string(), "Bearer ${OAD_MCP_TEST_PLUGIN_SECRET}".to_string())].into();
    assert_eq!(launch_values("plug/srv", Some("plug"), &values), values);
    assert_eq!(launch_values("srv", None, &values)["Authorization"], "Bearer s3cret");
}

/// A Streamable HTTP server that keeps sessions, with two switches: `drop`
/// ends the live session on the next request that carries it (answering
/// 404), and `broken` answers 404 to every request. Returns the URL, the
/// request log, and the two switches.
async fn dropping_session_server() -> (String, Arc<Mutex<Vec<String>>>, Arc<std::sync::atomic::AtomicBool>, Arc<std::sync::atomic::AtomicBool>) {
    use axum::http::{HeaderMap, Method, StatusCode};
    use axum::response::IntoResponse;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    let log: Arc<Mutex<Vec<String>>> = Arc::default();
    let drop = Arc::new(AtomicBool::new(false));
    let broken = Arc::new(AtomicBool::new(false));
    let open: Arc<Mutex<Vec<String>>> = Arc::default();
    let opened = Arc::new(AtomicUsize::new(0));
    let handle = {
        let (log, drop, broken, open, opened) = (log.clone(), drop.clone(), broken.clone(), open.clone(), opened.clone());
        move |method: Method, headers: HeaderMap, body: String| {
            let (log, drop, broken, open, opened) = (log.clone(), drop.clone(), broken.clone(), open.clone(), opened.clone());
            async move {
                let session = headers.get("mcp-session-id").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                let known = open.lock().unwrap().contains(&session);
                if broken.load(Ordering::SeqCst) {
                    log.lock().unwrap().push(format!("404 {method} {session}"));
                    return StatusCode::NOT_FOUND.into_response();
                }
                if method == Method::DELETE {
                    log.lock().unwrap().push(format!("DELETE {session}"));
                    open.lock().unwrap().retain(|s| *s != session);
                    return StatusCode::OK.into_response();
                }
                if method != Method::POST {
                    return StatusCode::METHOD_NOT_ALLOWED.into_response();
                }
                let msg: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
                let (Some(id), Some(what)) = (msg.get("id").cloned(), msg["method"].as_str()) else { return StatusCode::ACCEPTED.into_response() };
                if what == "initialize" {
                    let session = format!("s-{}", opened.fetch_add(1, Ordering::SeqCst) + 1);
                    log.lock().unwrap().push(format!("initialize {session}"));
                    open.lock().unwrap().push(session.clone());
                    let result = json!({"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "fake", "version": "1"}});
                    return ([("mcp-session-id", session)], axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": result}))).into_response();
                }
                log.lock().unwrap().push(format!("{what} {session}"));
                if !known || drop.swap(false, Ordering::SeqCst) {
                    if known {
                        open.lock().unwrap().retain(|s| *s != session);
                    }
                    return StatusCode::NOT_FOUND.into_response();
                }
                let result = match msg["method"].as_str() {
                    Some("tools/call") => json!({"content": [{"type": "text", "text": "drawn"}]}),
                    _ => json!({"tools": [{"name": "draw", "description": "Draw on the canvas"}]}),
                };
                axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
            }
        }
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/mcp", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, axum::Router::new().fallback(axum::routing::any(handle))).await.unwrap() });
    (url, log, drop, broken)
}

/// A ready server's session manager for the session-drop tests.
async fn dropped_session_manager(url: String) -> (Arc<McpManager>, Arc<Runner>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let cfg = config::parse_config(&json!({"servers": {"t-dropped": {"url": url}}})).unwrap();
    let m = Arc::new(McpManager { sessions: Arc::new(sessions::SessionStore::at(dir.path().join("mcp-sessions.json"))), ..Default::default() });
    m.spawn_runner("t-dropped", &cfg.servers["t-dropped"]);
    m.wait_until_ready(Duration::from_secs(20)).await;
    let runner = m.runners.read().unwrap().get("t-dropped").cloned().expect("spawned above");
    assert_eq!(m.get_status("t-dropped").unwrap().state.as_str(), "ready", "the server did not become ready: {:?}", m.get_status("t-dropped"));
    (m, runner, dir)
}

/// A remote server that drops its session: the loss is signalled and the
/// runner reconnects through its backoff, and the next call works. The call
/// that met the 404 is not repeated — it may have taken effect — and its
/// error tells the model to check before repeating it.
#[tokio::test]
async fn session_dropped_reconnects_without_repeating_the_call() {
    let (url, log, drop, _broken) = dropping_session_server().await;
    let (m, runner, _dir) = dropped_session_manager(url).await;
    let client = runner.client().expect("ready");
    drop.store(true, std::sync::atomic::Ordering::SeqCst);
    let e = client.call_tool("draw", json!({})).await.unwrap_err();
    let msg = e.to_string();
    assert!(msg.contains("dropped"), "{msg}");
    assert!(msg.contains("Check before repeating"), "{msg}");
    let back = tokio::time::timeout(Duration::from_secs(20), async {
        while !log.lock().unwrap().iter().any(|l| l.starts_with("initialize s-2")) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await;
    assert!(back.is_ok(), "not reconnected: {:?}", log.lock().unwrap());
    m.wait_until_ready(Duration::from_secs(20)).await;
    assert_eq!(m.get_status("t-dropped").unwrap().state.as_str(), "ready");
    let out = runner.client().expect("ready again").call_tool("draw", json!({})).await.unwrap();
    assert!(out.get("content").is_some());
    // The failed call is not repeated: it went out once, against the dropped
    // session. (The `tools/call s-2` above is this test checking the new one.)
    let log = log.lock().unwrap().clone();
    assert_eq!(log.iter().filter(|l| l.starts_with("tools/call s-1")).count(), 1, "{log:?}");
    m.stop_all().await;
}

/// Several calls meeting the dropped session's 404 at once cause one
/// reconnect, not one per call.
#[tokio::test]
async fn session_dropped_parallel_calls_reconnect_once() {
    let (url, log, drop, _broken) = dropping_session_server().await;
    let (m, runner, _dir) = dropped_session_manager(url).await;
    let client = runner.client().expect("ready");
    drop.store(true, std::sync::atomic::Ordering::SeqCst);
    let (a, b) = tokio::join!(client.call_tool("draw", json!({})), client.call_tool("draw", json!({})));
    assert!(a.is_err(), "{a:?}");
    assert!(b.is_err(), "{b:?}");
    let back = tokio::time::timeout(Duration::from_secs(20), async {
        while log.lock().unwrap().iter().filter(|l| l.starts_with("initialize s-")).count() < 2 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        // A second reconnect would show up as one more handshake.
        tokio::time::sleep(Duration::from_millis(200)).await;
    })
    .await;
    assert!(back.is_ok(), "not reconnected: {:?}", log.lock().unwrap());
    let log = log.lock().unwrap().clone();
    assert_eq!(log.iter().filter(|l| l.starts_with("initialize ")).count(), 2, "{log:?}");
    m.wait_until_ready(Duration::from_secs(20)).await;
    assert_eq!(m.get_status("t-dropped").unwrap().state.as_str(), "ready");
    m.stop_all().await;
}

/// A server that answers 404 to every session: the runner tries again up to
/// its limit and then ends in `error`, not going for ever.
#[tokio::test]
async fn session_dropped_never_coming_back_ends_in_failed() {
    let (url, log, _drop, broken) = dropping_session_server().await;
    let (m, runner, _dir) = dropped_session_manager(url).await;
    broken.store(true, std::sync::atomic::Ordering::SeqCst);
    let client = runner.client().expect("ready");
    let call = tokio::time::timeout(Duration::from_secs(10), client.call_tool("draw", json!({}))).await;
    assert!(call.is_ok(), "the call that meets the dropped session did not answer within 10 s");
    let mut state = runner.state.subscribe();
    // The wait's `Ref` holds the channel's read lock: it must drop before
    // anything writes the state again (a later `stop_all` would deadlock).
    let reached_error = tokio::time::timeout(Duration::from_secs(30), async { state.wait_for(|s| *s == Error).await.is_ok() }).await;
    assert_eq!(reached_error, Ok(true), "waited 30 s for the runner to fail; still {:?}", runner.state());
    let st = m.get_status("t-dropped").unwrap();
    assert_eq!(st.state.as_str(), "error");
    assert!(st.error.as_deref().is_some_and(|e| e.contains("did not come back")), "{st:?}");
    // The attempts stopped: the log no longer grows.
    let n = log.lock().unwrap().len();
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(log.lock().unwrap().len(), n, "the runner kept going after it failed: {:?}", log.lock().unwrap());
    m.stop_all().await;
}

/// A first start is retried when the network was the problem: a remote server
/// that is not up yet becomes ready once it is, instead of failing at once.
#[tokio::test]
async fn first_connect_a_late_server_becomes_ready() {
    // A port nothing listens on: the runner's first connections are refused.
    let port = {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let p = l.local_addr().unwrap().port();
        drop(l);
        p
    };
    let url = format!("http://127.0.0.1:{port}/mcp");
    let dir = tempfile::tempdir().unwrap();
    let cfg = config::parse_config(&json!({"servers": {"t-late": {"url": url}}})).unwrap();
    let m = McpManager { sessions: Arc::new(sessions::SessionStore::at(dir.path().join("mcp-sessions.json"))), ..Default::default() };
    m.spawn_runner("t-late", &cfg.servers["t-late"]);

    // Let the runner's first attempts meet the closed port (this orders the
    // test; the retries themselves run on the runner's own backoff).
    tokio::time::sleep(Duration::from_millis(100)).await;

    // Now the server comes up; the runner's next try connects and is ready.
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.unwrap();
    let app = axum::Router::new().fallback(axum::routing::any(|method: axum::http::Method, body: String| async move {
        use axum::response::IntoResponse;
        if method != axum::http::Method::POST {
            return axum::http::StatusCode::METHOD_NOT_ALLOWED.into_response();
        }
        let msg: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
        let Some(id) = msg.get("id").cloned() else { return axum::http::StatusCode::ACCEPTED.into_response() };
        let result = match msg["method"].as_str() {
            Some("initialize") => json!({"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "late", "version": "1"}}),
            _ => json!({"tools": [{"name": "draw", "description": "Draw on the canvas"}]}),
        };
        axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
    }));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

    m.wait_until_ready(Duration::from_secs(10)).await;
    let st = m.get_status("t-late").unwrap();
    assert_eq!(st.state.as_str(), "ready", "the late server did not become ready: {st:?}");
    m.stop_all().await;
}

/// A first start that is a bad config, not a network problem, fails at once:
/// a missing command is not retried through the growing backoff.
#[tokio::test]
async fn first_connect_a_missing_command_fails_at_once() {
    let d = tempfile::tempdir().unwrap();
    let missing = d.path().join("no-such-command").display().to_string();
    let cfg = config::parse_config(&json!({"servers": {"broken": {"command": missing, "env": {"PATH": d.path().display().to_string()}}}})).unwrap();
    let m = McpManager::default();
    m.spawn_runner("broken", &cfg.servers["broken"]);
    let start = tokio::time::Instant::now();
    m.wait_until_ready(Duration::from_secs(10)).await;
    let elapsed = start.elapsed();
    let st = m.get_status("broken").unwrap();
    assert_eq!(st.state.as_str(), "error", "{st:?}");
    assert!(st.error.as_deref().is_some_and(|e| e.contains("No such file")), "{st:?}");
    // Not retried: it ends in error well before five growing retry waits (the
    // backoff a network failure gets) could run.
    assert!(elapsed < Duration::from_millis(200), "a missing command was retried: {elapsed:?}");
    m.stop_all().await;
}

/// A first start against a server that accepts the connection but never
/// answers is worth another try: once it starts answering, the runner is ready.
#[tokio::test]
async fn first_connect_a_server_that_never_answers_is_retried() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let answering = Arc::new(AtomicBool::new(false));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let url = format!("http://127.0.0.1:{port}/mcp");
    let flag = answering.clone();
    tokio::spawn(async move {
        let app = axum::Router::new().fallback(|method: axum::http::Method, body: String| async move {
            use axum::response::IntoResponse;
            if !flag.load(Ordering::SeqCst) {
                // Accept the request and never answer it.
                std::future::pending::<()>().await;
            }
            if method != axum::http::Method::POST {
                return axum::http::StatusCode::METHOD_NOT_ALLOWED.into_response();
            }
            let msg: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
            let Some(id) = msg.get("id").cloned() else { return axum::http::StatusCode::ACCEPTED.into_response() };
            let result = match msg["method"].as_str() {
                Some("initialize") => json!({"protocolVersion": "2025-06-18", "capabilities": {}, "serverInfo": {"name": "deaf", "version": "1"}}),
                _ => json!({"tools": [{"name": "draw", "description": "Draw on the canvas"}]}),
            };
            axum::Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
        });
        axum::serve(listener, app).await.unwrap()
    });
    let dir = tempfile::tempdir().unwrap();
    // 1 s is the shortest deadline the config takes: a silent try ends in one.
    let cfg = config::parse_config(&json!({"servers": {"t-deaf": {"url": url, "timeout": 1}}})).unwrap();
    let m = McpManager { sessions: Arc::new(sessions::SessionStore::at(dir.path().join("mcp-sessions.json"))), ..Default::default() };
    m.spawn_runner("t-deaf", &cfg.servers["t-deaf"]);
    // The silent tries run on the runner's own backoff; once the server
    // answers, the next try becomes ready.
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(1300)).await;
        answering.store(true, Ordering::SeqCst);
    });
    m.wait_until_ready(Duration::from_secs(15)).await;
    let st = m.get_status("t-deaf").unwrap();
    assert_eq!(st.state.as_str(), "ready", "the server that never answered was not retried: {st:?}");
    m.stop_all().await;
}
