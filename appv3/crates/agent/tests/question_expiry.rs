//! A plain `ask_human` question nobody answers expires after the reply
//! window, and the turn goes on as `questions.on_no_reply` says: "stop" (do
//! what does not need the answer, then ask again) or "recommend". Answers,
//! dismissals and other kinds of card are left as they were, and a restart
//! keeps the deadline of a question asked inside the window.

use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::session::{AgentSession, UserMessage};
use appv3_agent::Agent;
use appv3_providers::mock::{MockProvider, MockTurn};
use appv3_providers::{ChatMessage, LlmProvider};
use serde_json::json;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

const WINDOW: Duration = Duration::from_millis(300);

/// Roots for this test's process, with `settings` as its `settings.yaml`.
fn setup(root: &Path, settings: &str) {
    for (key, directory) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(key, root.join(directory));
    }
    std::env::set_var("HOME", root.join("home"));
    std::env::set_var("USERPROFILE", root.join("home"));
    std::env::set_var("OPENAGENTD_SHELL_SNAPSHOT", "false");
    std::fs::create_dir_all(root.join("home")).unwrap();
    std::fs::create_dir_all(root.join("config")).unwrap();
    std::fs::write(root.join("config").join("settings.yaml"), format!("title_generation:\n  enabled: false\n{settings}")).unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
}

fn ask(id: &str) -> MockTurn {
    MockProvider::tool_call(id, "ask_human", r#"{"questions":[{"question":"Which file?","header":"File","options":[{"label":"a.rs","recommended":true},{"label":"b.rs"}]}]}"#)
}

struct Harness {
    _root: tempfile::TempDir,
    session: Arc<AgentSession>,
    pool: appv3_db::DbPool,
    provider: Arc<MockProvider>,
    sid: String,
}

impl Harness {
    /// A session whose first turn asks, paused on the question.
    async fn new(settings: &str, turns: Vec<MockTurn>) -> Self {
        let root = tempfile::tempdir().unwrap();
        setup(root.path(), settings);
        let pool = appv3_db::create_pool(root.path().join("oad.db")).await.unwrap();
        let workspace = root.path().join("project");
        std::fs::create_dir_all(&workspace).unwrap();
        let provider = Arc::new(MockProvider::new(turns));
        let llm: Arc<dyn LlmProvider> = provider.clone();
        let shared = llm.clone();
        let factory: ProviderFactory = Arc::new(move |_, _| Ok(shared.clone()));
        let agent = Agent::new(llm, "lead", "You are a test agent.", vec![], Some("mock:mock".into()));
        let session = AgentSession::new(agent, None, Some(workspace.display().to_string()), pool.clone(), factory, None);
        session.set_question_reply_window(WINDOW);
        let sid = uuid::Uuid::now_v7().to_string();
        session.handle_user_message(UserMessage { content: "pick one".into(), session_id: sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
        let h = Self { _root: root, session, pool, provider, sid };
        h.finished().await;
        assert_eq!(h.session.state(), "waiting_input");
        h
    }

    async fn finished(&self) {
        tokio::time::timeout(Duration::from_secs(10), self.session.wait_turn_finished()).await.expect("the turn finishes or suspends");
    }

    fn calls(&self) -> usize {
        self.provider.calls.lock().unwrap().len()
    }

    /// Wait until the model has been called `n` times, then for the turn to end.
    async fn wait_calls(&self, n: usize) {
        tokio::time::timeout(Duration::from_secs(10), async {
            while self.calls() < n {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("the model was called {} times, not {n}", self.calls()));
        self.finished().await;
    }

    /// The question's tool result in the model's `call`-th request.
    fn tool_result(&self, call: usize) -> String {
        let calls = self.provider.calls.lock().unwrap();
        calls[call]
            .0
            .iter()
            .find_map(|m| match m {
                ChatMessage::Tool { content, .. } => content.clone(),
                _ => None,
            })
            .expect("the request holds the question's tool result")
    }
}

/// The `question_asked` frame a client that attaches to `sid` now gets.
async fn question_frame(sid: &str) -> serde_json::Value {
    let mut sub = appv3_agent::store().attach(sid).expect("the question holds the turn open");
    tokio::time::timeout(Duration::from_secs(10), async {
        while let Some(ev) = sub.next().await {
            if ev.event == "question_asked" {
                return serde_json::from_str(&ev.data).unwrap();
            }
        }
        panic!("the stream ended without the question");
    })
    .await
    .expect("the question is replayed")
}

/// The card counts down to the time the server expires the question at, so a
/// client that opens it late, or after a restart, is told the same time.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_question_deadline_is_the_same_for_a_late_client_and_after_a_restart() {
    let h = Harness::new("", vec![ask("ask_1"), MockProvider::text("ok")]).await;
    let row = appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().expect("open");
    let asked = appv3_db::codec::parse_dt(&row.created_at).unwrap();
    let deadline = appv3_db::codec::py_isoformat(&(asked + appv3_agent::question_expiry::REPLY_WINDOW));

    assert_eq!(question_frame(&h.sid).await["expires_at"], deadline);

    // The next server process has only the row.
    appv3_agent::store().clear(&h.sid);
    appv3_agent::store().ensure_parked_turn(&h.sid, &row);
    assert_eq!(question_frame(&h.sid).await["expires_at"], deadline);

    // A card that waits for the person has no deadline.
    let review = json!({"kind": "confirm_change", "questions": [{"question": "Add it?", "header": "Add", "options": [{"label": "Add"}, {"label": "Keep"}]}]});
    let other = uuid::Uuid::now_v7().to_string();
    let row = appv3_db::PendingQuestion { payload: review.to_string(), session_id: appv3_db::codec::db_id(&other), ..row };
    appv3_agent::store().ensure_parked_turn(&other, &row);
    assert!(question_frame(&other).await.get("expires_at").is_none());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unanswered_question_expires_and_the_agent_stops_where_it_blocks() {
    let h = Harness::new("", vec![ask("ask_1"), MockProvider::text("Done what I could. Which file?")]).await;
    let question = appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().expect("open");

    h.wait_calls(2).await;

    let row = appv3_db::get_question(&h.pool, &question.id).await.unwrap().unwrap();
    assert_eq!(row.status, "expired");
    let result = h.tool_result(1);
    assert!(result.starts_with("No reply in 1 minute; the question expired."), "{result}");
    assert!(result.contains("does not depend on the answer") && result.contains("ask the question again"), "{result}");
    assert_eq!(h.session.state(), "idle", "the session waits for a message, not on a card");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_recommend_the_agent_goes_on_with_its_recommendation() {
    let h = Harness::new("questions:\n  on_no_reply: recommend\n", vec![ask("ask_1"), MockProvider::text("Went with a.rs.")]).await;

    h.wait_calls(2).await;

    let result = h.tool_result(1);
    assert!(result.contains("options you recommended") && result.contains("assumptions"), "{result}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_answer_in_time_is_kept_and_nothing_expires_later() {
    let h = Harness::new("", vec![ask("ask_1"), MockProvider::text("Done."), MockProvider::text("unexpected")]).await;
    let question = appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().expect("open");

    h.session.handle_question_answer(&question.id, &json!([["b.rs"]])).await.unwrap();
    h.wait_calls(2).await;
    tokio::time::sleep(WINDOW * 2).await;

    assert_eq!(h.calls(), 2, "the expiry started another turn");
    assert_eq!(appv3_db::get_question(&h.pool, &question.id).await.unwrap().unwrap().status, "answered");
    assert!(h.tool_result(1).contains("\"Which file?\"=\"b.rs\""), "{}", h.tool_result(1));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_dismissed_question_does_not_expire() {
    let h = Harness::new("", vec![ask("ask_1"), MockProvider::text("unexpected")]).await;
    let question = appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().expect("open");

    h.session.handle_question_dismiss(&question.id, "dismissed").await.unwrap();
    tokio::time::sleep(WINDOW * 2).await;

    assert_eq!(h.calls(), 1);
    assert_eq!(appv3_db::get_question(&h.pool, &question.id).await.unwrap().unwrap().status, "dismissed");
    assert_eq!(h.session.state(), "idle");
}

/// A message sent instead of an answer supersedes the question; the turn it
/// starts is the only one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_new_message_supersedes_the_question_before_it_expires() {
    let h = Harness::new("", vec![ask("ask_1"), MockProvider::text("On it."), MockProvider::text("unexpected")]).await;
    let question = appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().expect("open");

    h.session.dismiss_pending_question("superseded", Some(&h.sid)).await;
    h.session.handle_user_message(UserMessage { content: "use c.rs".into(), session_id: h.sid.clone(), origin: "user".into(), ..Default::default() }).await.unwrap();
    h.wait_calls(2).await;
    tokio::time::sleep(WINDOW * 2).await;

    assert_eq!(h.calls(), 2);
    assert_eq!(appv3_db::get_question(&h.pool, &question.id).await.unwrap().unwrap().status, "superseded");
}

/// An answer arriving as the window runs out: one of the two wins, and the
/// turn continues exactly once.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_answer_racing_the_expiry_resumes_the_turn_once() {
    let h = Harness::new("", vec![ask("ask_1"), MockProvider::text("Done."), MockProvider::text("unexpected")]).await;
    let question = appv3_db::get_pending_question(&h.pool, &h.sid).await.unwrap().expect("open");
    let asked = appv3_db::codec::parse_dt(&question.created_at).unwrap();
    let until_deadline = (asked + chrono::Duration::from_std(WINDOW).unwrap() - chrono::Utc::now()).to_std().unwrap_or_default();
    tokio::time::sleep(until_deadline).await;

    h.session.handle_question_answer(&question.id, &json!([["b.rs"]])).await.unwrap();
    h.wait_calls(2).await;
    tokio::time::sleep(WINDOW).await;

    assert_eq!(h.calls(), 2, "the turn continued twice");
    let status = appv3_db::get_question(&h.pool, &question.id).await.unwrap().unwrap().status;
    assert!(status == "answered" || status == "expired", "{status}");
}

/// A session left by an earlier server process, paused on a question asked
/// `millis_ago` ms ago (`kind` set: another card than a plain question).
async fn past_question(pool: &appv3_db::DbPool, ws: &str, millis_ago: i64, kind: Option<&str>) -> (String, String) {
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    let call = format!("c-{id}");
    appv3_db::create_session(pool, appv3_db::NewSession { id: Some(id), workspace: ws.into(), ..Default::default() }).await.unwrap();
    appv3_db::save_message(pool, &sid, appv3_db::NewMessage::user("pick one")).await.unwrap();
    let mut a = appv3_db::NewMessage::assistant(None);
    a.tool_calls = Some(json!([{"id": call, "type": "function", "function": {"name": "ask_human", "arguments": "{}"}}]));
    appv3_db::save_message(pool, &sid, a).await.unwrap();
    let mut payload = json!({"questions": [{"question": "Which file?", "header": "File"}]});
    if let Some(kind) = kind {
        payload["kind"] = json!(kind);
    }
    let q = appv3_db::create_pending_question_with(pool, &sid, &call, "ask_human", &payload).await.unwrap();
    let asked = appv3_db::codec::dt_db(&(chrono::Utc::now() - chrono::Duration::milliseconds(millis_ago)));
    sqlx::query("UPDATE pending_questions SET created_at = ? WHERE id = ?").bind(asked).bind(&q.id).execute(pool).await.unwrap();
    (sid, q.id)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn after_a_restart_a_question_inside_the_window_still_expires_on_time() {
    let tmp = tempfile::tempdir().unwrap();
    setup(tmp.path(), "");
    crate::common::set_default_model("mock:mock");
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let provider = Arc::new(MockProvider::new(vec![MockProvider::text("Done what I could. Which file?")]));
    let llm: Arc<dyn LlmProvider> = provider.clone();
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(llm.clone()));
    manager::init(pool.clone(), factory);
    let dir = tmp.path().join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let window = Duration::from_secs(2);

    // Asked 1.5 s before: 0.5 s left of its window, not a fresh 2 s.
    let (fresh, fresh_q) = past_question(&pool, &ws, 1_500, None).await;
    // Asked before the window: its cache is cold, so it waits for an answer.
    let (_, stale_q) = past_question(&pool, &ws, 10_000, None).await;
    // A plan review never expires.
    let (_, review_q) = past_question(&pool, &ws, 1_500, Some("plan_review")).await;

    let started = Instant::now();
    assert_eq!(appv3_agent::question_expiry::resume_after_restart(&pool, window).await, 1);

    tokio::time::timeout(Duration::from_secs(10), async {
        while appv3_db::get_question(&pool, &fresh_q).await.unwrap().unwrap().status != "expired" {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the restored deadline expired the question");
    assert!(started.elapsed() < Duration::from_millis(1_500), "it waited a fresh window: {:?}", started.elapsed());
    // The row closes first, then the turn starts on it.
    tokio::time::timeout(Duration::from_secs(10), async {
        while provider.calls.lock().unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the turn continued on the expiry");
    manager::find_live_session(&ws, Some(&fresh)).expect("live").wait_turn_finished().await;
    assert_eq!(provider.calls.lock().unwrap().len(), 1);
    for (name, q) in [("stale", &stale_q), ("review", &review_q)] {
        assert_eq!(appv3_db::get_question(&pool, q).await.unwrap().unwrap().status, "pending", "{name} question");
    }
}
