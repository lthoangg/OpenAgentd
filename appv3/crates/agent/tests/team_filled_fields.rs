//! `team` called the way models with strict tool schemas call it: every
//! field filled in. A made-up `target` for the first agent, `workspace='.'`
//! and a `model` no provider runs must still start the agent, on its
//! profile's model, instead of failing every turn of the new session.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::tools::team::TeamTool;
use appv3_providers::mock::MockProvider;
use appv3_providers::{ChatMessage, LlmProvider, ProviderError};
use appv3_tools::denied::DeniedPaths;
use appv3_tools::{Tool, ToolContext, ToolOutput};
use serde_json::json;
use std::path::Path;
use std::sync::Arc;

use common::wait_until;

fn setup_roots(root: &Path) {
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
    std::env::set_var("USERPROFILE", root.join("home"));
    std::env::remove_var("CHAT_WORKSPACE_DIR");
    std::env::remove_var("AGENTS_DIR");
    std::env::set_var("OPENAGENTD_SHELL_SNAPSHOT", "false");
    std::fs::create_dir_all(root.join("home")).unwrap();
    std::fs::create_dir_all(root.join("config")).unwrap();
    std::fs::write(root.join("config").join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    let agents = appv3_core::settings::settings().agents_dir.clone();
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("code.md"), "---\nname: code\nmodel: mock:lead\ntools: []\n---\nYou are the coding agent.\n").unwrap();
    std::fs::write(agents.join("explorer.md"), "---\nname: explorer\ndescription: Reads code.\nmodel: mock:explorer\ntools:\n  - read\n---\nYou read code.\n").unwrap();
}

fn text(out: ToolOutput) -> String {
    match out {
        ToolOutput::Text(t) => t,
        other => panic!("expected text, got {other:?}"),
    }
}

fn user_texts(mock: &MockProvider) -> Vec<String> {
    mock.calls
        .lock()
        .unwrap()
        .iter()
        .flat_map(|(messages, _, _)| messages.iter())
        .filter_map(|m| match m {
            ChatMessage::User { content: Some(c), .. } => Some(c.clone()),
            _ => None,
        })
        .collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_call_with_every_field_made_up_still_starts_the_agent() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let explorer_mock = Arc::new(MockProvider::new(vec![MockProvider::text("Found 4 callers."), MockProvider::text("Second explorer here.")]));
    let (lead_p, explorer_p): (Arc<dyn LlmProvider>, Arc<dyn LlmProvider>) = (lead_mock.clone(), explorer_mock.clone());
    // Like the real factory: a model that is not '<provider>:<model>' of a
    // configured provider does not build.
    let factory: ProviderFactory = Arc::new(move |model, _| match model {
        Some("mock:explorer") => Ok(explorer_p.clone()),
        Some(m) if m.starts_with("mock:") => Ok(lead_p.clone()),
        other => Err(ProviderError::Invalid(format!("Invalid model format '{}'. Expected 'provider:model' (e.g. 'zai:glm-5-turbo').", other.unwrap_or("")))),
    });
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    manager::init(pool.clone(), factory.clone());

    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let lead = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), model: Some("mock:lead".into()), ..Default::default() }).await.unwrap();
    manager::get_or_start_agent_session(&ws, Some(&lead)).await.unwrap().expect("agent configured");
    let ctx = ToolContext {
        session_id: Some(lead.clone()),
        agent_name: "code".into(),
        tool_call_id: "c1".into(),
        denied: Arc::new(DeniedPaths::new(&dir, Some(lead.clone()))),
        workspace: Some(ws.clone()),
        output: None,
        metadata: Arc::new(std::sync::Mutex::new(serde_json::Map::new())),
        messages: None,
    };
    let call = |args: serde_json::Value| {
        let (pool, lead, ctx) = (pool.clone(), lead.clone(), ctx.clone());
        async move { text(TeamTool::new(lead, pool).run(&ctx, args).await.expect("team ran")) }
    };

    // The first agent: a handle it will only get once started, '.' for
    // here, and a model with no provider.
    let filled = json!({"action": "send", "profile": "explorer", "message": "Map every caller of parse().", "target": "explorer#1", "workspace": ".", "worktree": "main", "model": "gpt-5", "reply": true});
    let started = call(filled).await;
    assert!(started.starts_with("explorer#1 started in 'project'"), "{started}");
    assert!(started.contains("model 'gpt-5' was not used (Invalid model format 'gpt-5'.)"), "{started}");
    assert!(!started.contains("zai:"), "the note must not hand the model another model to copy: {started}");
    wait_until("the explorer's report", || user_texts(&lead_mock).iter().any(|t| t.contains("Found 4 callers."))).await;
    let link = appv3_db::get_delegation_by_handle(&pool, &lead, "explorer#1").await.unwrap().unwrap();
    let row = appv3_db::get_session(&pool, &link.session_id).await.unwrap().unwrap();
    assert_eq!(row.model.as_deref(), Some("mock:explorer"), "it runs on its profile's model");

    // With an agent working for it, an unknown target is a typo for one of
    // them, not a request for a new one.
    let typo = call(json!({"profile": "explorer", "message": "And the tests?", "target": "explorer#9"})).await;
    assert!(typo.starts_with("Error: No agent called 'explorer#9' works for this session (yours: explorer#1)"), "{typo}");

    // A model a provider runs is kept.
    let chosen = call(json!({"profile": "explorer", "message": "Map the importers.", "model": "mock:explorer"})).await;
    assert!(chosen.starts_with("explorer#2 started") && !chosen.contains("was not used"), "{chosen}");

    // A target that names another workspace means that workspace: here it
    // shares no group, so the call says so instead of starting an agent here.
    let infra = root.join("infra");
    std::fs::create_dir_all(&infra).unwrap();
    appv3_db::upsert_coding_workspace(&pool, &appv3_db::resolve_path(&infra.display().to_string()), "repo", None, None, false, false).await.unwrap();
    let elsewhere = call(json!({"profile": "explorer", "message": "Which port does the queue use?", "target": "infra", "workspace": "."})).await;
    assert!(elsewhere.starts_with("Error: 'infra' does not share a group with this workspace"), "{elsewhere}");

    // A delegate naming itself is not asking for a new agent.
    let me = appv3_db::codec::api_uuid(&link.session_id);
    let child_ctx = ToolContext { session_id: Some(me.clone()), ..ctx.clone() };
    let own = text(TeamTool::new(me, pool.clone()).run(&child_ctx, json!({"target": "explorer#1", "message": "Do the edit."})).await.unwrap());
    assert!(own.starts_with("Error: 'explorer#1' is you"), "{own}");
}
