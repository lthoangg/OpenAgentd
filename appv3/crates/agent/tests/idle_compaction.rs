//! Opt-in idle compaction: a lead session that stays idle after a turn is
//! compacted in the background once its context reaches the configured
//! share of the compaction trigger. Delegates still working for the lead do
//! not hold it back; an open question does.

use crate::common;

use appv3_agent::idle_compaction::PROMPT_CACHE_TTL;
use appv3_agent::loader::ProviderFactory;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::{broadcaster, delegation, manager, Agent};
use appv3_core::runtime_settings::{load_runtime_settings, save_runtime_settings};
use appv3_providers::mock::MockProvider;
use appv3_providers::{AssistantMessage, ChatMessage, ChunkStream, Kwargs, LlmProvider, ProviderResult, ToolSpec};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use common::wait_until;

/// Settings and env are process-wide, so both tests share one root and run
/// one at a time.
static SERIAL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static ROOT: std::sync::OnceLock<tempfile::TempDir> = std::sync::OnceLock::new();

fn setup_env() -> &'static Path {
    ROOT.get_or_init(|| {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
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
        std::env::set_var("OPENAGENTD_SHELL_SNAPSHOT", "false");
        std::fs::create_dir_all(root.join("home")).unwrap();
        std::fs::create_dir_all(root.join("config")).unwrap();
        // Title generation would take scripted turns off the mock providers.
        std::fs::write(root.join("config").join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
        appv3_core::settings::install(appv3_core::settings::Settings::from_env());
        crate::common::set_default_model("mock:lead");
        tmp
    })
    .path()
}

/// The mock reports 10 prompt tokens per call, so `threshold` and `percent`
/// decide whether that is enough to compact.
fn configure(enabled: bool, threshold: i64, percent: Option<i64>) {
    let mut cfg = load_runtime_settings().unwrap();
    cfg.summarization.prompt_token_threshold = Some(threshold);
    cfg.summarization.idle_compaction = enabled;
    cfg.summarization.idle_compaction_percent = percent;
    save_runtime_settings(&cfg).unwrap();
}

fn new_session(pool: &appv3_db::DbPool, ws: &Path, delay: Duration) -> Arc<AgentSession> {
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![]));
    let p2 = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(p2.clone()));
    let agent = Agent::new(provider, "code", "You are a test agent.", vec![], Some("mock:mock".into()));
    let session = AgentSession::new(agent, None, Some(ws.display().to_string()), pool.clone(), factory, None);
    session.set_idle_compaction_delay(delay);
    session
}

async fn turn(session: &AgentSession, sid: &str, text: &str) {
    session.handle_user_message(UserMessage { content: text.into(), session_id: sid.into(), origin: "user".into(), ..Default::default() }).await.unwrap();
    session.wait_turn_finished().await;
}

async fn summaries(pool: &appv3_db::DbPool, sid: &str) -> i64 {
    sqlx::query_scalar("SELECT COUNT(*) FROM session_messages WHERE session_id = ? AND kind = 'summary'").bind(appv3_db::codec::db_id(sid)).fetch_one(pool).await.unwrap()
}

async fn wait_for_summary(pool: &appv3_db::DbPool, sid: &str) {
    tokio::time::timeout(Duration::from_secs(10), async {
        while summaries(pool, sid).await == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("idle compaction ran");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_session_compacts_only_when_enabled_and_full_enough() {
    let _serial = SERIAL.lock().await;
    let root = setup_env();
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let ws = root.join("project");
    std::fs::create_dir_all(&ws).unwrap();
    let short = Duration::from_millis(40);
    let mut global = broadcaster::broadcaster().attach();

    // Enabled, 10 tokens >= 70% of 12: compacts once, without notifying.
    configure(true, 12, None);
    let s = new_session(&pool, &ws, short);
    let sid = uuid::Uuid::now_v7().to_string();
    turn(&s, &sid, "hi").await;
    wait_for_summary(&pool, &sid).await;
    s.wait_turn_finished().await;
    assert_eq!(s.state(), "idle");
    // The compaction turn does not re-arm the timer.
    tokio::time::sleep(short * 4).await;
    assert_eq!(summaries(&pool, &sid).await, 1, "compacted again");
    let mut notifications = 0;
    let mut started = vec![];
    let mut completed = vec![];
    let mut activities = vec![];
    // Every event was sent by now: the drain stops at the first silence.
    while let Ok(Some(e)) = tokio::time::timeout(Duration::from_millis(50), global.next()).await {
        if e.data.contains(&sid) {
            notifications += usize::from(e.event == "desktop_notification");
            let flagged = || serde_json::from_str::<serde_json::Value>(&e.data).unwrap()["idle_compaction"].as_bool().unwrap_or(false);
            let activity = || serde_json::from_str::<serde_json::Value>(&e.data).unwrap()["activity"].as_str().unwrap_or("").to_string();
            match e.event.as_str() {
                "session_turn_started" => {
                    started.push(flagged());
                    activities.push(format!("started:{}", activity()));
                }
                "session_turn_completed" => {
                    completed.push(flagged());
                    activities.push(format!("completed:{}", activity()));
                }
                _ => {}
            }
        }
    }
    // Clients use the flag to not mark the session unread (nothing new to
    // read) and to keep a background compaction out of "working" lists.
    assert_eq!(started, [false, true], "user turn, then the flagged idle compaction turn");
    assert_eq!(completed, [false, true], "user turn, then the flagged idle compaction turn");
    assert_eq!(notifications, 1, "idle compaction must not notify");
    // Housekeeping leaves the session as it was: idle before, during and after.
    assert_eq!(activities, ["started:working", "completed:idle", "started:idle", "completed:idle"]);

    // Disabled: nothing happens.
    configure(false, 12, None);
    let s = new_session(&pool, &ws, short);
    let sid = uuid::Uuid::now_v7().to_string();
    turn(&s, &sid, "hi").await;
    tokio::time::sleep(short * 4).await;
    assert_eq!(summaries(&pool, &sid).await, 0, "compacted while disabled");

    // Enabled but 10 tokens < 70% of 20: nothing happens…
    configure(true, 20, None);
    let s = new_session(&pool, &ws, short);
    let sid = uuid::Uuid::now_v7().to_string();
    turn(&s, &sid, "hi").await;
    tokio::time::sleep(short * 4).await;
    assert_eq!(summaries(&pool, &sid).await, 0, "compacted below the percent");

    // …until the percent is lowered to 40%: 10 >= 40% of 20.
    configure(true, 20, Some(40));
    let s = new_session(&pool, &ws, short);
    let sid = uuid::Uuid::now_v7().to_string();
    turn(&s, &sid, "hi").await;
    wait_for_summary(&pool, &sid).await;
    s.wait_turn_finished().await;

    // An open question keeps the session from compacting, even at the percent.
    configure(true, 12, None);
    let delay = Duration::from_millis(100);
    let s = new_session(&pool, &ws, delay);
    let sid = uuid::Uuid::now_v7().to_string();
    turn(&s, &sid, "hi").await;
    let qs = vec![serde_json::json!({"question": "Proceed?", "header": "Go", "options": []})];
    appv3_db::create_pending_question(&pool, &sid, "call_q", &qs).await.unwrap();
    tokio::time::sleep(delay * 3).await;
    assert_eq!(summaries(&pool, &sid).await, 0, "compacted with a question open");

    // A new turn before the delay cancels the pending timer; the second
    // turn's own timer compacts later.
    configure(true, 12, None);
    let delay = Duration::from_millis(250);
    let s = new_session(&pool, &ws, delay);
    let sid = uuid::Uuid::now_v7().to_string();
    turn(&s, &sid, "first").await;
    let first_done = tokio::time::Instant::now();
    tokio::time::sleep(Duration::from_millis(100)).await;
    turn(&s, &sid, "second").await;
    tokio::time::sleep_until(first_done + delay + Duration::from_millis(50)).await;
    assert_eq!(summaries(&pool, &sid).await, 0, "the first turn's timer fired after a newer turn");
    wait_for_summary(&pool, &sid).await;
    s.wait_turn_finished().await;
    assert_eq!(summaries(&pool, &sid).await, 1);

    // A session a scheduled task owns compacts after the scheduler's turn too.
    configure(true, 12, None);
    let s = new_session(&pool, &ws, short);
    let id = uuid::Uuid::new_v5(&uuid::Uuid::NAMESPACE_URL, b"scheduler:nightly");
    let sid = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.display().to_string(), scheduled_task_name: Some("nightly".into()), ..Default::default() })
        .await
        .unwrap();
    s.handle_user_message(UserMessage { content: "[Scheduled Task: nightly]\ncheck".into(), session_id: sid.clone(), origin: "scheduler".into(), ..Default::default() })
        .await
        .unwrap();
    s.wait_turn_finished().await;
    wait_for_summary(&pool, &sid).await;
    s.wait_turn_finished().await;
}

/// The countdown stands still while the computer sleeps, so after a wake it
/// ends long after the turn. The prompt cache is gone then: the summary would
/// pay full price for a session the user may never reopen.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_countdown_that_ends_after_the_prompt_cache_expired_does_not_compact() {
    let _serial = SERIAL.lock().await;
    let root = setup_env();
    let pool = appv3_db::create_pool(root.join("oad_sleep.db")).await.unwrap();
    let ws = root.join("project_sleep");
    std::fs::create_dir_all(&ws).unwrap();
    configure(true, 12, None);
    let s = new_session(&pool, &ws, Duration::from_secs(3600));
    let sid = uuid::Uuid::now_v7().to_string();
    turn(&s, &sid, "hi").await;
    let ms = Duration::from_millis;

    // Ends 200 ms after the cache expired.
    s.set_idle_compaction_delay(PROMPT_CACHE_TTL + ms(200));
    assert!(s.resume_idle_compaction(PROMPT_CACHE_TTL - ms(100)));
    tokio::time::sleep(ms(900)).await;
    assert_eq!(summaries(&pool, &sid).await, 0, "summarised without the prompt cache");

    // The same session, while the cache is warm.
    s.set_idle_compaction_delay(ms(100));
    assert!(s.resume_idle_compaction(ms(60)));
    wait_for_summary(&pool, &sid).await;
    s.wait_turn_finished().await;
}

/// Wraps a mock so one chosen `stream` call (the idle compaction's summariser
/// request) blocks until the test releases it.
struct Gated {
    inner: Arc<MockProvider>,
    hold_call: usize,
    streams: AtomicUsize,
    entered: AtomicBool,
    release: tokio::sync::Semaphore,
}

#[async_trait::async_trait]
impl LlmProvider for Gated {
    fn model(&self) -> &str {
        self.inner.model()
    }
    fn provider_name(&self) -> Option<&str> {
        self.inner.provider_name()
    }
    fn base_kwargs(&self) -> &Kwargs {
        self.inner.base_kwargs()
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        self.inner.chat(messages, tools, kwargs).await
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        if self.streams.fetch_add(1, Ordering::SeqCst) == self.hold_call {
            self.entered.store(true, Ordering::SeqCst);
            self.release.acquire().await.unwrap().forget();
        }
        self.inner.stream(messages, tools, kwargs).await
    }
}

/// A lead whose turn ended while its delegate still works is compacted once
/// the delay passes, and the delegate's report that arrives mid-compaction
/// is not lost: it runs a lead turn right after the compaction.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn idle_compaction_runs_while_a_delegate_works_and_its_report_follows() {
    let _serial = SERIAL.lock().await;
    let root = setup_env();
    let release = root.join("release");
    let build = common::wait_for_file(&release, "built");
    let build_args = serde_json::json!({ "command": build }).to_string();
    // A fork: its brief is the task after the copied rows, which the summary
    // keeps (with its fork header) so the copy still routes as the copy.
    let delegate_args = serde_json::json!({ "message": "run the build", "fork": true }).to_string();
    // The lead delegates and ends its turn (calls 0-1), summarises when idle
    // (call 2, held), then reads the member's report (call 3).
    let lead_mock = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("call_d", "team", &delegate_args),
        MockProvider::text("delegated"),
        MockProvider::text("the summary"),
        MockProvider::text("thanks"),
    ]));
    // Members compact too: the build call reports 15 prompt tokens, past the
    // 12-token trigger set below, so the member summarises before it answers.
    let worker_mock = Arc::new(MockProvider::new(vec![
        MockProvider::tool_call("call_w", "shell", &build_args),
        MockProvider::text("the worker's summary"),
        MockProvider::text("build finished"),
    ]));
    let gate = Arc::new(Gated { inner: lead_mock.clone(), hold_call: 2, streams: AtomicUsize::new(0), entered: AtomicBool::new(false), release: tokio::sync::Semaphore::new(0) });
    let factory: ProviderFactory = common::CopyRouter::factory(gate.clone(), worker_mock.clone());
    let pool = appv3_db::create_pool(root.join("oad_subagents.db")).await.unwrap();
    manager::init(pool.clone(), factory);
    // The lead's delegating call reports 15 tokens and its answer 10: under
    // the trigger mid-turn, and at half of it when idle.
    configure(true, 20, Some(50));

    let dir = root.join("project_subagents");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(id), workspace: ws.clone(), ..Default::default() }).await.unwrap();
    let lead = manager::get_or_start_agent_session(&ws, Some(&sid)).await.unwrap().expect("agent configured");
    lead.set_idle_compaction_delay(Duration::from_millis(150));
    lead.handle_user_message(UserMessage { content: "build it".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    // (`wait_turn_finished` would also wait out the compaction held below.)
    wait_until("the member's build to start", || !worker_mock.calls.lock().unwrap().is_empty()).await;
    assert!(delegation::has_waiting(&pool, &sid).await, "the member works for the lead");

    // The delay passes with the member still working: the compaction starts.
    wait_until("the idle compaction to start", || gate.entered.load(Ordering::SeqCst)).await;
    // Keep the report's own turn from arming another compaction.
    lead.set_idle_compaction_delay(Duration::from_secs(3600));
    assert_eq!(lead.state(), "working", "the compaction turn is running");
    assert!(delegation::has_waiting(&pool, &sid).await, "the member still works during the compaction");
    // Lists keep it at work (the spinner) while its member works, whatever
    // the summary in between is.
    assert!(appv3_agent::session_activity::current(&pool, &sid).await.is_active());
    assert_eq!(summaries(&pool, &sid).await, 0);

    // The member reports while the compaction is held: the report queues.
    configure(true, 12, None);
    std::fs::write(&release, "").unwrap();
    let reports = || async {
        let n: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM session_messages WHERE session_id = ? AND content LIKE '%build finished%'")
            .bind(appv3_db::codec::db_id(&sid))
            .fetch_one(&pool)
            .await
            .unwrap();
        n
    };
    tokio::time::timeout(Duration::from_secs(20), async {
        while reports().await == 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the member's report lands");
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(lead_mock.calls.lock().unwrap().len(), 2, "no lead turn runs over the compaction");
    assert_eq!(lead.state(), "working");
    assert_eq!(summaries(&pool, &sid).await, 0);

    // The compaction finishes, then the lead reads the report.
    gate.release.add_permits(1);
    wait_until("the lead to answer the report", || lead_mock.calls.lock().unwrap().len() >= 4).await;
    tokio::time::timeout(Duration::from_secs(20), lead.wait_turn_finished()).await.expect("lead turn on the report finishes");
    assert_eq!(summaries(&pool, &sid).await, 1, "the compaction completed");
    {
        let calls = lead_mock.calls.lock().unwrap();
        assert_eq!(calls.len(), 4, "delegate, delegated, summary, report turn");
        assert!(calls[3].0.iter().any(|m| m.content().is_some_and(|c| c.contains("<conversation_summary>\nthe summary\n"))), "the held call was not the idle summary");
        assert!(
            calls[3].0.iter().any(|m| matches!(m, ChatMessage::User { content: Some(c), .. } if c.contains("build finished"))),
            "the report turn did not read the member's report"
        );
    }
    assert_eq!(lead.state(), "idle");
    assert!(!delegation::sessions_with_pending_work(&pool).await.contains(&sid));
}
