//! The history page carries the server's word on a tool call waiting for
//! the user's approval (``approval_open``), so a client's row verdict can
//! leave the sidebar row in "Needs you" while one waits: the page lands
//! before the stream replays the open card.

use crate::local_app;

use appv3_agent::approvals::{self, Card, Choice, Reason};
use appv3_api::{create_app, AppState, Policy};
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn history_says_when_a_call_waits_for_the_user() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    // The history page asks the agent whether its folder is ready, so the
    // manager has to exist before the first request.
    appv3_agent::manager::init(pool.clone(), appv3_agent::loader::default_provider_factory());
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = root.path().join("hist");
    std::fs::create_dir_all(&ws).unwrap();
    let sid = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: ws.display().to_string(), ..Default::default() }).await.unwrap().id;
    let api_sid = appv3_db::codec::api_uuid(&sid);

    // No card yet: the page says nothing waits on the user.
    let (_, page) = local_app::call(&app, "GET", &format!("/api/agent/{api_sid}/history"), None).await;
    assert_eq!(page["approval_open"], json!(false));

    // A card opens: the page says so.
    let approval_id = uuid::Uuid::new_v4().to_string();
    let card = Card {
        id: approval_id.clone(),
        session_id: api_sid.clone(),
        call_id: "c1".into(),
        tool_call_id: "c1".into(),
        in_script: false,
        agent_name: "code".into(),
        tool: "shell".into(),
        subject: "echo hi".into(),
        arguments: json!({}),
        reasons: vec![Reason::Rule("shell: ask".into())],
        always: None,
    };
    let answerer = tokio::spawn(approvals::request(card, Box::new(|| None)));
    // The request task queues the card before it waits for the answer, but
    // it runs on another worker: poll until the page sees it.
    let mut open = false;
    for _ in 0..50 {
        let (_, page) = local_app::call(&app, "GET", &format!("/api/agent/{api_sid}/history"), None).await;
        if page["approval_open"] == json!(true) {
            open = true;
            break;
        }
        tokio::task::yield_now().await;
    }
    assert!(open, "the open card never reached the history page");

    // Answered: the page stops saying so.
    approvals::answer_saving_rule(&api_sid, &approval_id, Choice::Deny(None)).unwrap();
    let (_, page) = local_app::call(&app, "GET", &format!("/api/agent/{api_sid}/history"), None).await;
    assert_eq!(page["approval_open"], json!(false));
    let _ = answerer.await;
}
