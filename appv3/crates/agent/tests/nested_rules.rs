//! Nested `AGENTS.md` rules: when a `read` succeeds on a file inside the
//! workspace, the result the model reads carries every `AGENTS.md` between
//! the workspace root and the file's folder, outermost first, and the
//! conversation carries each one only once.

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::Agent;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, LlmProvider};
use appv3_tools::ToolRef;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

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
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        root
    })
    .path()
}

/// A workspace with two nested `AGENTS.md` folders and a file in the inner one.
fn workspace(name: &str) -> PathBuf {
    let ws = root().join(name);
    std::fs::create_dir_all(ws.join("crates/one")).unwrap();
    std::fs::write(ws.join("crates/AGENTS.md"), "Crates rule.\n").unwrap();
    std::fs::write(ws.join("crates/one/AGENTS.md"), "One rule.\n").unwrap();
    std::fs::write(ws.join("crates/one/x.txt"), "hello x\n").unwrap();
    std::fs::write(ws.join("crates/one/y.txt"), "hello y\n").unwrap();
    ws
}

fn tools() -> Vec<ToolRef> {
    vec![Arc::new(appv3_tools::read::ReadTool) as ToolRef]
}

struct Run {
    provider: Arc<MockProvider>,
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
}

/// One turn in a new session on `ws`: the model makes `steps`' calls, one
/// step per model call, then answers.
async fn turn(name: &str, ws: &Path, steps: &[Vec<(&str, &str, &str)>]) -> Run {
    let pool = appv3_db::create_pool(root().join(format!("{name}.db"))).await.unwrap();
    let mut turns: Vec<MockTurn> = steps.iter().map(|calls| MockProvider::tool_calls(calls)).collect();
    turns.push(MockProvider::text("Done."));
    let provider = Arc::new(MockProvider::new(turns));
    let p: Arc<dyn LlmProvider> = provider.clone();
    let p2 = p.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let agent = Agent::new(p, "code", "You are a test agent.", tools(), Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);
    let id = uuid::Uuid::now_v7();
    let new = appv3_db::NewSession { id: Some(id), workspace: ws.display().to_string(), ..Default::default() };
    appv3_db::create_session(&pool, new).await.unwrap();
    let sid = id.to_string();
    session.handle_user_message(UserMessage { content: "go".into(), session_id: sid, origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(30), session.wait_turn_finished()).await.expect("turn settles");
    Run { provider }
}

fn read_args(path: &str) -> String {
    json!({ "path": path }).to_string()
}

const CRATES: &str = "<project_instructions source=\"crates/AGENTS.md\">";
const ONE: &str = "<project_instructions source=\"crates/one/AGENTS.md\">";

/// The rules of a read's folders ride the result, outermost first, around
/// the file's own text.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_read_result_carries_the_nested_agents_files_outermost_first() {
    let ws = workspace("nested-first");
    let id = "r1";
    let args = read_args("crates/one/x.txt");
    let run = turn("nested-first", &ws, &[vec![(id, "read", args.as_str())]]).await;
    let text = run.result(id);
    let crates_at = text.find(CRATES).unwrap_or_else(|| panic!("the crates rule is missing from {text}"));
    let one_at = text.find(ONE).unwrap_or_else(|| panic!("the one rule is missing from {text}"));
    assert!(crates_at < one_at, "the outermost rule comes first: {text}");
    assert!(text.contains("Crates rule."), "{text}");
    assert!(text.contains("One rule."), "{text}");
    assert!(text.contains("hello x"), "{text}");
}

/// Two reads of the same folders in one step: the rule rides the first
/// result only, so the conversation is told once.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn parallel_reads_in_one_step_are_told_the_rules_once() {
    let ws = workspace("nested-parallel");
    let ax = read_args("crates/one/x.txt");
    let ay = read_args("crates/one/y.txt");
    let run = turn("nested-parallel", &ws, &[vec![("r1", "read", ax.as_str()), ("r2", "read", ay.as_str())]]).await;
    let r1 = run.result("r1");
    let r2 = run.result("r2");
    assert!(r1.contains(CRATES), "the first result carries the rule: {r1}");
    assert!(!r2.contains(CRATES), "the second result does not repeat it: {r2}");
}

/// A later step reading another file in the same folders is not told again:
/// the live conversation already carries the rules.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_later_step_is_not_told_the_rules_again() {
    let ws = workspace("nested-later");
    let ax = read_args("crates/one/x.txt");
    let ay = read_args("crates/one/y.txt");
    let run = turn("nested-later", &ws, &[vec![("r1", "read", ax.as_str())], vec![("r2", "read", ay.as_str())]]).await;
    let r1 = run.result("r1");
    let r2 = run.result("r2");
    assert!(r1.contains(CRATES), "the first result carries the rule: {r1}");
    assert!(!r2.contains(CRATES), "the later result does not repeat it: {r2}");
}
