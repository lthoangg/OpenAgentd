//! An account picked while a turn runs serves the turn's next model call,
//! not only the next turn: a long run would otherwise stay on the account
//! the user is trying to leave. A member's calls stay on its lead's account
//! for the whole turn. Its own binary: the env and the credential store are
//! process-global.

use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{store, Agent};
use appv3_core::credentials as cstore;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::pool::PIN_KWARG;
use appv3_providers::{ChatMessage, ChunkStream, Kwargs, LlmProvider, ProviderResult, ToolSpec};
use appv3_tools::{Tool, ToolContext, ToolOutput, ToolResult};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Picks an account the way the composer does: only the session row changes.
struct PickAccount {
    pool: appv3_db::DbPool,
    sid: String,
    id: String,
}

#[async_trait::async_trait]
impl Tool for PickAccount {
    fn name(&self) -> &str {
        "pick_account"
    }
    async fn run(&self, _ctx: &ToolContext, _args: Value) -> ToolResult {
        let upd = appv3_db::SessionUpdate { credential_id: Some(Some(self.id.clone())), ..Default::default() };
        appv3_db::update_session(&self.pool, &self.sid, upd).await.unwrap();
        Ok(ToolOutput::text("ok"))
    }
}

/// A provider pinned to one account, naming it as the credential pool does
/// (`served_credential`), so the transcript can say which account answered.
struct OnAccount {
    inner: Arc<MockProvider>,
    id: String,
    label: String,
}

#[async_trait::async_trait]
impl LlmProvider for OnAccount {
    fn model(&self) -> &str {
        self.inner.model()
    }
    fn provider_name(&self) -> Option<&str> {
        self.inner.provider_name()
    }
    fn base_kwargs(&self) -> &Kwargs {
        self.inner.base_kwargs()
    }
    async fn chat(&self, m: &[ChatMessage], t: Option<&[ToolSpec]>, kw: &Kwargs) -> ProviderResult<appv3_providers::AssistantMessage> {
        self.inner.chat(m, t, kw).await
    }
    async fn stream(&self, m: &[ChatMessage], t: Option<&[ToolSpec]>, kw: &Kwargs) -> ProviderResult<ChunkStream> {
        self.inner.stream(m, t, kw).await
    }
    fn served_credential(&self) -> Option<(String, String)> {
        Some((self.id.clone(), self.label.clone()))
    }
    fn pinned_credential(&self) -> Option<String> {
        Some(self.label.clone())
    }
}

/// A temporary home with one stored `router9` account, "Work"; returns its id.
fn setup(root: &std::path::Path) -> String {
    crate::common::setup_roots(root);
    // The sessions below carry their own model ("router9:m") and no stored
    // profile, so `session_profile::ensure` copies the default profile into
    // them; a default model there would become the session's runtime model
    // and the credential pin would not fit it. No default agent file.
    let _ = std::fs::remove_file(appv3_core::settings().agents_dir.join("openagentd.md"));
    cstore::update(|f| {
        let mut c = cstore::Credential::new("Work");
        c.values.insert("ROUTER9_API_KEY".into(), "work-key".into());
        f.provider_mut("router9").push(c.clone());
        c.id
    })
    .unwrap()
}

/// Builds per pin: the provider built for each pin (`None`: no pin).
type Built = Arc<Mutex<HashMap<Option<String>, Arc<MockProvider>>>>;

/// A factory whose providers answer `script` and are keyed by the pin they carry.
fn per_pin(script: fn() -> Vec<MockTurn>) -> (ProviderFactory, Built) {
    let built: Built = Arc::default();
    let b2 = built.clone();
    let factory: ProviderFactory = Arc::new(move |_m, kw| {
        let pin = kw.get(PIN_KWARG).and_then(|v| v.as_str()).map(String::from);
        let p = b2.lock().unwrap().entry(pin.clone()).or_insert_with(|| Arc::new(MockProvider::new(script()))).clone();
        Ok(match pin {
            Some(id) => Arc::new(OnAccount { inner: p, id, label: "Work".into() }) as Arc<dyn LlmProvider>,
            None => p as Arc<dyn LlmProvider>,
        })
    });
    (factory, built)
}

fn calls(built: &Built, pin: Option<&str>) -> usize {
    built.lock().unwrap().get(&pin.map(String::from)).map(|p| p.calls.lock().unwrap().len()).unwrap_or(0)
}

/// Runs one turn; returns the account each live answer named.
async fn run_turn(session: &AgentSession, sid: &str) -> Vec<Option<String>> {
    let mut accounts = vec![];
    session.handle_user_message(UserMessage { content: "go".into(), session_id: sid.to_string(), origin: "user".into(), ..Default::default() }).await.unwrap();
    if let Some(mut sub) = store().attach(sid) {
        let _ = tokio::time::timeout(Duration::from_secs(10), async {
            while let Some(e) = sub.next().await {
                if e.event == "message" {
                    let v: serde_json::Value = serde_json::from_str(&e.data).unwrap();
                    accounts.push(v["metadata"]["credential_label"].as_str().map(String::from));
                }
            }
        })
        .await;
    }
    tokio::time::timeout(Duration::from_secs(10), session.wait_turn_finished()).await.expect("turn finishes");
    accounts
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_account_picked_mid_turn_serves_the_next_call() {
    let root = tempfile::tempdir().unwrap();
    let work = setup(root.path());

    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    // The turn starts on the agent's own provider (no pin yet).
    let agent_mock = Arc::new(MockProvider::new(vec![MockProvider::tool_call("c1", "pick_account", "{}"), MockProvider::text("old account")]));
    let (factory, built) = per_pin(|| vec![MockProvider::text("new account")]);
    let tool: Arc<dyn Tool> = Arc::new(PickAccount { pool: pool.clone(), sid: sid.clone(), id: work.clone() });
    let agent = Agent::new(agent_mock.clone(), "code", "You are a test agent.", vec![tool], Some("router9:m".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);

    let live = run_turn(&session, &sid).await;
    assert!(!live.is_empty() && live.iter().all(|a| a.as_deref() == Some("Work")), "the live answer names its account: {live:?}");

    assert_eq!(agent_mock.calls.lock().unwrap().len(), 1, "the call after the pick still went to the old account");
    assert_eq!(calls(&built, Some(&work)), 1, "the picked account was not called");

    // The reply names the account that answered (what the composer chip
    // shows as in use) and the session names its lock (what the tray shows).
    let rows = appv3_db::llm_window_rows(&pool, &sid, false).await.unwrap();
    let last = rows.iter().rev().find(|r| r.role == "assistant").expect("an assistant row");
    assert_eq!(last.content.as_deref(), Some("new account"));
    let extra = last.extra_json().unwrap_or_default();
    assert_eq!((extra["credential_id"].as_str(), extra["credential_label"].as_str()), (Some(work.as_str()), Some("Work")));
    let row = appv3_db::get_session(&pool, &sid).await.unwrap().unwrap();
    assert_eq!(row.credential_id.as_deref().and_then(appv3_providers::pool::credential_label_by_id).as_deref(), Some("Work"));
}

/// The summary the next call needs goes to the picked account too: the old
/// one may be out of quota, which is often why it was left.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_switch_reaches_compaction_first_with_a_new_account() {
    let root = tempfile::tempdir().unwrap();
    let work = setup(root.path());
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let sid = uuid::Uuid::now_v7().to_string();
    let MockTurn::Chunks(mut pick) = MockProvider::tool_call("c1", "pick_account", "{}") else { unreachable!() };
    pick.last_mut().unwrap().usage.as_mut().unwrap().prompt_tokens = 300_000;
    let agent_mock = Arc::new(MockProvider::new(vec![MockTurn::Chunks(pick)]));
    let (factory, built) = per_pin(|| vec![MockProvider::text("Summary."), MockProvider::text("new account")]);
    let tool: Arc<dyn Tool> = Arc::new(PickAccount { pool: pool.clone(), sid: sid.clone(), id: work.clone() });
    let agent = Agent::new(agent_mock.clone(), "code", "You are a test agent.", vec![tool], Some("router9:m".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);

    run_turn(&session, &sid).await;

    assert_eq!(agent_mock.calls.lock().unwrap().len(), 1, "the old account wrote the summary");
    assert_eq!(calls(&built, Some(&work)), 2, "the summary, then the answer");
    let rows = appv3_db::llm_window_rows(&pool, &sid, false).await.unwrap();
    assert!(rows.iter().any(|r| r.kind == "summary"));
}

/// A team member has no lock of its own: it runs on its lead's. Every model
/// call of its turn goes to that account, not only the first.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_member_stays_on_the_lead_account_for_the_whole_turn() {
    let root = tempfile::tempdir().unwrap();
    let work = setup(root.path());
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let lead =
        appv3_db::create_session(&pool, appv3_db::NewSession { workspace: ws.display().to_string(), credential_id: Some(work.clone()), ..Default::default() }).await.unwrap();
    let lead_id = appv3_db::codec::api_uuid(&lead.id);
    let child = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: ws.display().to_string(), parent_session_id: Some(lead_id.clone()), ..Default::default() })
        .await
        .unwrap();
    let child_id = appv3_db::codec::api_uuid(&child.id);

    // Two model calls: a tool call, then the answer. The tool changes nothing.
    let (factory, built) = per_pin(|| vec![MockProvider::tool_call("c1", "pick_account", "{}"), MockProvider::text("done")]);
    let tool: Arc<dyn Tool> = Arc::new(PickAccount { pool: pool.clone(), sid: lead_id.clone(), id: work.clone() });
    let agent_mock = Arc::new(MockProvider::new(vec![MockProvider::text("agent's own provider")]));
    let agent = Agent::new(agent_mock.clone(), "explorer#1", "You are a test agent.", vec![tool], Some("router9:m".into()));
    let member = AgentSession::new(agent, Some(child_id.clone()), Some(ws.display().to_string()), pool.clone(), factory, Some(lead_id));

    run_turn(&member, &child_id).await;

    assert_eq!(calls(&built, Some(&work)), 2, "a call left the lead's account");
    assert_eq!(calls(&built, None) + agent_mock.calls.lock().unwrap().len(), 0, "a call went to the provider's auto choice");
}

/// The agent's own provider, noting which conversation it was bound to.
struct Bound {
    inner: MockProvider,
    roots: std::sync::Mutex<Vec<String>>,
}

#[async_trait::async_trait]
impl LlmProvider for Bound {
    fn model(&self) -> &str {
        self.inner.model()
    }
    fn base_kwargs(&self) -> &Kwargs {
        self.inner.base_kwargs()
    }
    fn provider_name(&self) -> Option<&str> {
        self.inner.provider_name()
    }
    fn bind_session(&self, root: &str) {
        self.roots.lock().unwrap().push(root.to_string());
    }
    async fn chat(&self, m: &[ChatMessage], t: Option<&[ToolSpec]>, kw: &Kwargs) -> ProviderResult<appv3_providers::AssistantMessage> {
        self.inner.chat(m, t, kw).await
    }
    async fn stream(&self, m: &[ChatMessage], t: Option<&[ToolSpec]>, kw: &Kwargs) -> ProviderResult<ChunkStream> {
        self.inner.stream(m, t, kw).await
    }
}

/// A sub-agent reads its lead's prompt cache, so the account pool must see
/// both as one conversation.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lead_and_its_sub_agent_are_one_conversation_to_the_pool() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
    let ws = root.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let new = |parent: Option<String>| appv3_db::NewSession { workspace: ws.display().to_string(), parent_session_id: parent, ..Default::default() };
    let lead = appv3_db::codec::api_uuid(&appv3_db::create_session(&pool, new(None)).await.unwrap().id);
    let child = appv3_db::codec::api_uuid(&appv3_db::create_session(&pool, new(Some(lead.clone()))).await.unwrap().id);
    for (sid, parent) in [(&lead, None), (&child, Some(lead.clone()))] {
        let own = Arc::new(Bound { inner: MockProvider::new(vec![MockProvider::text("done")]), roots: Default::default() });
        let (factory, _) = per_pin(Vec::new);
        let agent = Agent::new(own.clone(), "code", "You are a test agent.", vec![], Some("router9:m".into()));
        let session = AgentSession::new(agent, Some(sid.clone()), Some(ws.display().to_string()), pool.clone(), factory, parent);
        run_turn(&session, sid).await;
        assert_eq!(*own.roots.lock().unwrap(), std::slice::from_ref(&lead));
    }
}
