//! A scheduled task without a session starts a new session on every run,
//! and each run gets its own AgentSession. Two runs used to share the
//! workspace's sessionless AgentSession: the second rebound it while the
//! first was still running, and the first left its in-flight mark behind,
//! so the next server start ran it again.
//!
//! A run also waits for the one before it: a slot that comes while the
//! previous run's turn is still going is skipped, as for a task in a busy
//! session. Runs used to start beside each other, so an interval shorter
//! than a run stacked sessions that all did the same work.

use crate::common;

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::scheduler::{self, TaskCreate};
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, ChunkStream, Kwargs, LlmProvider, ProviderResult, ToolSpec};
use async_trait::async_trait;
use std::sync::Arc;
use std::time::Duration;

use common::{setup_roots, wait_until_async};

/// Every model call waits for a permit from `gate`, then answers.
struct GatedProvider {
    gate: tokio::sync::Semaphore,
    kw: Kwargs,
}

#[async_trait]
impl LlmProvider for GatedProvider {
    fn model(&self) -> &str {
        "mock"
    }
    fn provider_name(&self) -> Option<&str> {
        Some("mock")
    }
    fn base_kwargs(&self) -> &Kwargs {
        &self.kw
    }
    async fn chat(&self, _: &[ChatMessage], _: Option<&[ToolSpec]>, _: &Kwargs) -> ProviderResult<appv3_providers::AssistantMessage> {
        Ok(appv3_providers::AssistantMessage { content: Some("Title".into()), ..Default::default() })
    }
    async fn stream(&self, _: &[ChatMessage], _: Option<&[ToolSpec]>, _: &Kwargs) -> ProviderResult<ChunkStream> {
        self.gate.acquire().await.expect("gate open").forget();
        let MockTurn::Chunks(chunks) = MockProvider::text("Cleaned.") else { unreachable!() };
        Ok(Box::pin(futures::stream::iter(chunks.into_iter().map(Ok))))
    }
}

async fn in_flight(pool: &appv3_db::DbPool) -> Vec<String> {
    appv3_db::list_inflight_turns(pool).await.unwrap().into_iter().map(|r| appv3_db::codec::api_uuid(&r.session_id)).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_run_of_a_task_without_a_session_gets_its_own_session_after_the_last_one_ends() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let provider = Arc::new(GatedProvider { gate: tokio::sync::Semaphore::new(0), kw: Kwargs::new() });
    let shared: Arc<dyn LlmProvider> = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(shared.clone()));
    manager::init(pool.clone(), factory);
    scheduler::init(pool.clone());
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let s = scheduler::scheduler();
    let t = s
        .create(TaskCreate {
            name: "cleanup".into(),
            slug: Some("cleanup".into()),
            workspace: ws.clone(),
            schedule_type: "every".into(),
            every_seconds: Some(3600),
            timezone: "UTC".into(),
            prompt: "clean up".into(),
            session_id: None,
            enabled: false,
            ..Default::default()
        })
        .await
        .unwrap();

    let task = async || s.get_task(&t.slug).await.unwrap().unwrap();
    s.trigger(&t.slug).await.unwrap();
    wait_until_async("the first run to fire", async || task().await.run_count == 1).await;
    wait_until_async("the first run marked in flight", async || in_flight(&pool).await.len() == 1).await;
    let first_sid = in_flight(&pool).await.remove(0);
    let first = manager::find_live_session(&ws, Some(&first_sid)).expect("the first run has its own AgentSession");

    // A second fire while the first still waits on its model call: it marks
    // the task running (a new `last_run_at`), then settles without a run.
    let fired_at = task().await.last_run_at;
    s.trigger(&t.slug).await.unwrap();
    wait_until_async("the second fire to settle", async || {
        let t = task().await;
        t.last_run_at != fired_at && t.status != "running"
    })
    .await;
    let after = task().await;
    assert_eq!((after.run_count, after.status.as_str()), (1, "pending"), "a run started beside the one still going");
    assert_eq!(in_flight(&pool).await, vec![first_sid.clone()], "a second session ran beside the first");

    // Once the first ends, the next run gets a session of its own.
    provider.gate.add_permits(1);
    tokio::time::timeout(Duration::from_secs(10), first.wait_turn_finished()).await.expect("the first run finishes");
    wait_until_async("the first run to leave no mark", async || in_flight(&pool).await.is_empty()).await;
    s.trigger(&t.slug).await.unwrap();
    wait_until_async("the next run to fire", async || task().await.run_count == 2).await;
    wait_until_async("the next run marked in flight", async || in_flight(&pool).await.len() == 1).await;
    let next_sid = in_flight(&pool).await.remove(0);
    assert_ne!(next_sid, first_sid, "the runs shared a session");
    let next = manager::find_live_session(&ws, Some(&next_sid)).expect("the next run has its own AgentSession");
    assert!(!Arc::ptr_eq(&first, &next), "the runs shared an AgentSession");

    // It finishes, and leaves no mark for the next start to run again.
    provider.gate.add_permits(1);
    tokio::time::timeout(Duration::from_secs(10), next.wait_turn_finished()).await.expect("the next run finishes");
    wait_until_async("no run left in flight", async || in_flight(&pool).await.is_empty()).await;
}
