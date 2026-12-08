//! `team` called the way models with strict tool schemas call it: every
//! field filled in. A made-up `target` for the first agent, `workspace='.'`,
//! and a `profile` and `model` that no longer exist must still start the
//! agent, a copy on its sender's model, instead of failing every turn of the
//! new session.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::tools::team::TeamTool;
use appv3_providers::mock::MockProvider;
use appv3_providers::{LlmProvider, ProviderError};
use appv3_tools::{Tool, ToolContext};
use serde_json::json;
use std::sync::Arc;

use common::lead::{start_lead_in, text, user_texts};
use common::wait_until;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_call_with_every_field_made_up_still_starts_the_agent() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    common::setup_roots_on(root, "mock:lead");
    let lead_mock = Arc::new(MockProvider::new(vec![]));
    let copy_mock = Arc::new(MockProvider::new(vec![MockProvider::text("Found 4 callers."), MockProvider::text("Second copy here.")]));
    let router: Arc<dyn LlmProvider> = Arc::new(common::CopyRouter { lead: lead_mock.clone(), copy: copy_mock.clone() });
    // Like the real factory: a model that is not '<provider>:<model>' of a
    // configured provider does not build.
    let factory: ProviderFactory = Arc::new(move |model, _| match model {
        Some(m) if m.starts_with("mock:") => Ok(router.clone()),
        other => Err(ProviderError::Invalid(format!("Invalid model format '{}'. Expected 'provider:model' (e.g. 'zai:glm-5-turbo').", other.unwrap_or("")))),
    });
    let row = appv3_db::NewSession { model: Some("mock:lead".into()), ..Default::default() };
    let team = start_lead_in(root, root.join("project"), factory, row).await;
    let (pool, lead, ctx) = (team.pool.clone(), team.sid.clone(), team.tool_ctx());
    let call = |args: serde_json::Value| team.team(args);

    // The first agent: a handle it will only get once started, '.' for
    // here, and a profile and a model with no provider, both ignored.
    let filled = json!({"action": "send", "profile": "explorer", "message": "Map every caller of parse().", "target": "agent#1", "workspace": ".", "worktree": "main", "model": "gpt-5", "reply": true});
    let started = call(filled).await;
    assert!(started.starts_with("agent#1 started in 'project'"), "{started}");
    assert!(!started.contains("gpt-5") && !started.contains("explorer"), "the ignored fields leave no trace: {started}");
    wait_until("the copy's report", || user_texts(&lead_mock).iter().any(|t| t.contains("Found 4 callers."))).await;
    let link = appv3_db::get_delegation_by_handle(&pool, &lead, "agent#1").await.unwrap().unwrap();
    let row = appv3_db::get_session(&pool, &link.session_id).await.unwrap().unwrap();
    assert_eq!(row.model.as_deref(), Some("mock:lead"), "a copy runs its sender's model");

    // With an agent working for it, an unknown target is a typo for one of
    // them, not a request for a new one.
    let typo = call(json!({"message": "And the tests?", "target": "agent#9"})).await;
    assert!(typo.starts_with("Error: No agent called 'agent#9' works for this session (yours: agent#1)"), "{typo}");

    // A model a provider runs is ignored too: the copy runs its sender's.
    let chosen = call(json!({"message": "Map the importers.", "model": "mock:other"})).await;
    assert!(chosen.starts_with("agent#2 started"), "{chosen}");
    let second = appv3_db::get_delegation_by_handle(&pool, &lead, "agent#2").await.unwrap().unwrap();
    assert_eq!(appv3_db::get_session(&pool, &second.session_id).await.unwrap().unwrap().model.as_deref(), Some("mock:lead"));

    // A target that names another workspace means that workspace: here it
    // shares no group, so the call says so instead of starting an agent here.
    let infra = root.join("infra");
    std::fs::create_dir_all(&infra).unwrap();
    appv3_db::upsert_coding_workspace(&pool, &appv3_db::resolve_path(&infra.display().to_string()), "repo", None, None, false, false).await.unwrap();
    let elsewhere = call(json!({"message": "Which port does the queue use?", "target": "infra", "workspace": "."})).await;
    assert!(elsewhere.starts_with("Error: 'infra' does not share a group with this workspace"), "{elsewhere}");

    // A delegate naming itself is not asking for a new agent.
    let me = appv3_db::codec::api_uuid(&link.session_id);
    let child_ctx = ToolContext { session_id: Some(me.clone()), ..ctx.clone() };
    let own = text(TeamTool::new(me, pool.clone()).run(&child_ctx, json!({"target": "agent#1", "message": "Do the edit."})).await.unwrap());
    assert!(own.starts_with("Error: 'agent#1' is you"), "{own}");
}
