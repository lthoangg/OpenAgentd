//! `tools.remove` in `settings.yaml` takes tools away: they are not in the
//! request's tools block, the prompt text and notes that go with them are
//! left out, and a call to one is answered as a call to a tool that does
//! not exist.

use crate::common;

use appv3_agent::loader::{self, ProviderFactory};
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider};
use std::sync::Arc;
use std::time::Duration;

const REMOVED: &str = "[team, preview, schedule, mcp, plan, ask_human, memory, update_goal, skill]";
/// The text that goes with a tool: the memory rules, and the notes.
const TOOL_TEXT: [&str; 3] = ["<openagentd_memory>", "<available_skills>", "<agents>"];

/// One turn in a workspace with a skill, a memory page and an agent profile
/// to list, with `settings` as `settings.yaml`'s tail: the model makes
/// `calls`, then answers. What the model was sent, per request.
async fn turn(tmp: &std::path::Path, settings: &str, calls: &[(&str, &str, &str)]) -> Vec<appv3_providers::mock::MockCall> {
    common::setup_roots(tmp);
    let project = tmp.join("project");
    let skill = project.join(".agents/skills/deploy");
    std::fs::create_dir_all(&skill).unwrap();
    std::fs::write(skill.join("SKILL.md"), "---\nname: deploy\ndescription: Ship the app.\n---\nStep one.\n").unwrap();
    let workspace = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();
    let config = appv3_core::settings::settings();
    std::fs::create_dir_all(config.config_dir.join("memory")).unwrap();
    std::fs::write(config.config_dir.join("memory/user.md"), "# About the user\n\nFacts.\n\n- Name: Sam.\n").unwrap();
    std::fs::write(config.agents_dir.join("reviewer.md"), "---\nname: reviewer\ndescription: Reviews.\nmodel: mock:mock\n---\nReview.\n").unwrap();
    std::fs::write(config.runtime_settings_path(), format!("title_generation:\n  enabled: false\n{settings}")).unwrap();

    let mut turns = vec![];
    if !calls.is_empty() {
        turns.push(MockProvider::tool_calls(calls));
    }
    turns.push(MockProvider::text("Done."));
    let mock = Arc::new(MockProvider::new(turns));
    let provider: Arc<dyn LlmProvider> = mock.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    let agent = loader::rebuild_agent_from_disk(&tmp.join("missing.md"), &factory).unwrap();
    let pool = appv3_db::create_pool(tmp.join("oad.db")).await.unwrap();
    let session = AgentSession::new(agent, None, Some(workspace), pool, factory, None);
    let sid = uuid::Uuid::now_v7().to_string();
    session.handle_user_message(UserMessage { content: "go".into(), session_id: sid, origin: "user".into(), ..Default::default() }).await.unwrap();
    tokio::time::timeout(Duration::from_secs(20), session.wait_turn_finished()).await.expect("turn finishes");
    let calls = mock.calls.lock().unwrap();
    calls.clone()
}

fn tool_names(call: &appv3_providers::mock::MockCall) -> Vec<String> {
    call.1.iter().flatten().filter_map(|t| t.pointer("/function/name")?.as_str().map(String::from)).collect()
}

/// The system prompt and the user-side messages (the notes) of a request.
fn prompt_text(call: &appv3_providers::mock::MockCall) -> String {
    let text: Vec<String> = call
        .0
        .iter()
        .filter_map(|m| match m {
            ChatMessage::System { content, .. } | ChatMessage::User { content, .. } => content.clone().map(|c| c.to_string()),
            _ => None,
        })
        .collect();
    text.join("\n")
}

/// The control: with nothing removed, every tool and the text about it are sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn by_default_every_tool_and_its_text_are_sent() {
    let tmp = tempfile::tempdir().unwrap();
    let recorded = turn(tmp.path(), "", &[]).await;
    let names = tool_names(&recorded[0]);
    for t in ["schedule", "memory", "skill", "ask_human", "team", "plan", "update_goal", "preview"] {
        assert!(names.iter().any(|n| n == t), "{t} missing from {names:?}");
    }
    let text = prompt_text(&recorded[0]);
    assert!(text.contains(appv3_agent::prompts::memory_protocol()), "memory rules");
    for note in TOOL_TEXT {
        assert!(text.contains(note), "{note} note missing: {text}");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn removed_tools_are_not_sent_and_a_call_to_one_finds_no_tool() {
    let tmp = tempfile::tempdir().unwrap();
    let ask = r#"{"questions": [{"question": "Which?", "header": "Pick"}]}"#;
    let script = r#"{"code": "for (const t of ['team', 'no_such_tool']) { try { await tools[t]({ message: 'x' }) } catch (e) { console.log(e.message) } }"}"#;
    let calls = [("c_ask", "ask_human", ask), ("c_mem", "memory", r#"{"page": "user.md", "text": "- x"}"#), ("c_none", "no_such_tool", "{}"), ("c_script", "script", script)];
    let recorded = turn(tmp.path(), &format!("tools:\n  remove: {REMOVED}\n"), &calls).await;

    assert_eq!(recorded.len(), 2, "the calls do not pause the turn");
    assert_eq!(tool_names(&recorded[0]), ["script", "patch", "read", "shell", "web"]);
    let text = prompt_text(&recorded[0]);
    assert!(text.contains("You are an agent in OpenAgentd"), "the system prompt is in the request");
    assert!(!text.contains(appv3_agent::prompts::memory_protocol()), "no memory rules");
    for note in TOOL_TEXT {
        assert!(!text.contains(note), "no {note} note: {text}");
    }

    let result = |id: &str| {
        recorded[1]
            .0
            .iter()
            .find_map(|m| match m {
                ChatMessage::Tool { tool_call_id, content, .. } if tool_call_id == id => content.clone(),
                _ => None,
            })
            .unwrap_or_else(|| panic!("no result for {id}"))
    };
    let unknown = result("c_none").replace("no_such_tool", "TOOL");
    assert_eq!(unknown, "Error: Tool 'TOOL' not found. Available tools: script, patch, read, shell, web.");
    assert_eq!(result("c_ask").replace("ask_human", "TOOL"), unknown);
    assert_eq!(result("c_mem").replace("memory", "TOOL"), unknown);
    // Inside a script too: `team` is not refused by name, it is not there.
    let out = result("c_script");
    let lines: Vec<&str> = out.lines().filter(|l| l.starts_with("→ ")).collect();
    assert_eq!(lines.len(), 2, "{out}");
    assert_eq!(lines[0].replace("team", "TOOL"), lines[1].replace("no_such_tool", "TOOL"), "{out}");
}
