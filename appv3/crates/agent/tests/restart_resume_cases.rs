//! What the next start does with each kind of turn a restart left behind:
//! one already continued once, one parked on a question, a delegated session's, an
//! active goal between turns, and a mark left by a turn that had already
//! answered. The manager is process-wide, so this file is its own test
//! binary.

use crate::common;

use appv3_agent::delegation::state::TurnOutcome;
use appv3_agent::loader::ProviderFactory;
use appv3_agent::manager;
use appv3_agent::restart_resume::{self, InflightEvent, NOTE_KEY, NOT_CONTINUED_NOTE, RESTART_TOOL_RESULT};
use appv3_db::NewMessage;
use appv3_providers::mock::MockProvider;
use appv3_providers::LlmProvider;
use serde_json::{json, Value};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use common::wait_until_async;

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
    std::env::set_var("OPENAGENTD_SHELL_SNAPSHOT", "false");
    std::fs::create_dir_all(root.join("home")).unwrap();
    std::fs::create_dir_all(root.join("config")).unwrap();
    std::fs::write(root.join("config").join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    crate::common::set_default_model("mock:mock");
}

/// A session an earlier process saved: a prompt, then a tool call with no
/// result (the process went down mid-tool).
async fn cut_off_session(pool: &appv3_db::DbPool, ws: &str, parent: Option<String>, name: Option<&str>) -> String {
    let id = uuid::Uuid::now_v7();
    let sid = id.to_string();
    appv3_db::create_session(
        pool,
        appv3_db::NewSession { id: Some(id), workspace: ws.into(), parent_session_id: parent, agent_name: name.map(String::from), ..Default::default() },
    )
    .await
    .unwrap();
    appv3_db::save_message(pool, &sid, NewMessage::user("do the thing")).await.unwrap();
    let mut a = NewMessage::assistant(None);
    a.tool_calls = Some(json!([{"id": "c1", "type": "function", "function": {"name": "shell", "arguments": "{}"}}]));
    appv3_db::save_message(pool, &sid, a).await.unwrap();
    sid
}

async fn mark(pool: &appv3_db::DbPool, sid: &str, event: InflightEvent) {
    restart_resume::transition(pool, sid, event).await.unwrap();
}

async fn rows(pool: &appv3_db::DbPool, sid: &str) -> Vec<appv3_db::SessionMessage> {
    appv3_db::llm_window_rows(pool, sid, false).await.unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn each_kind_of_cut_off_turn_gets_its_own_outcome() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![]));
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    manager::init(pool.clone(), factory);
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();

    // Continued once already, and cut off again: stays stopped, goal paused.
    let capped = cut_off_session(&pool, &ws, None, None).await;
    mark(&pool, &capped, InflightEvent::Start { resume: false }).await;
    mark(&pool, &capped, InflightEvent::Resume).await;
    appv3_db::insert_session_goal(&pool, &capped, "ship it", 5).await.unwrap();
    // Parked on a question: not running, its answer resumes it.
    let parked = cut_off_session(&pool, &ws, None, None).await;
    mark(&pool, &parked, InflightEvent::Start { resume: false }).await;
    appv3_db::create_pending_question(&pool, &parked, "q1", &[json!({"question": "Which?"})]).await.unwrap();
    // A delegated session cut off mid-task: continued like any other, then
    // its link reports to the idle lead.
    let lead = cut_off_session(&pool, &ws, None, None).await;
    appv3_db::save_message(&pool, &lead, NewMessage::tool("c1", "shell", "ok")).await.unwrap();
    appv3_db::save_message(&pool, &lead, NewMessage::assistant(Some("Delegated.".into()))).await.unwrap();
    let member = cut_off_session(&pool, &ws, Some(appv3_db::codec::db_id(&lead)), Some("agent#1")).await;
    mark(&pool, &member, InflightEvent::Start { resume: false }).await;
    appv3_agent::delegation::link(&pool, &lead, &member, true).await.unwrap();
    // An active goal between turns: it goes on.
    let between = cut_off_session(&pool, &ws, None, None).await;
    appv3_db::save_message(&pool, &between, NewMessage::tool("c1", "shell", "ok")).await.unwrap();
    appv3_db::save_message(&pool, &between, NewMessage::assistant(Some("Step one done.".into()))).await.unwrap();
    appv3_db::insert_session_goal(&pool, &between, "finish it", 2).await.unwrap();
    // Marked, and the mark says its turn ended: the server went down before
    // the mark was cleared. It is not run again.
    let answered = cut_off_session(&pool, &ws, None, None).await;
    appv3_db::save_message(&pool, &answered, NewMessage::tool("c1", "shell", "ok")).await.unwrap();
    appv3_db::save_message(&pool, &answered, NewMessage::assistant(Some("All cleaned up.".into()))).await.unwrap();
    mark(&pool, &answered, InflightEvent::Start { resume: false }).await;
    mark(&pool, &answered, InflightEvent::End(TurnOutcome::Completed)).await;
    // The same transcript, but its mark says the turn still ran: a restart
    // reads the mark, not the transcript, so this one is continued.
    let unfinished = cut_off_session(&pool, &ws, None, None).await;
    appv3_db::save_message(&pool, &unfinished, NewMessage::tool("c1", "shell", "ok")).await.unwrap();
    appv3_db::save_message(&pool, &unfinished, NewMessage::assistant(Some("All cleaned up.".into()))).await.unwrap();
    mark(&pool, &unfinished, InflightEvent::Start { resume: false }).await;

    // Five marked sessions: no need to space them out for a mock provider.
    restart_resume::set_resume_spacing(Duration::ZERO);
    let report = restart_resume::resume_after_restart(&pool).await;
    let mut continued = report.continued.clone();
    continued.sort();
    let mut expected = vec![member.clone(), unfinished.clone()];
    expected.sort();
    assert_eq!(continued, expected, "a delegated session is continued like a lead, and a turn whose transcript ends on an answer but whose mark still runs is continued too");
    assert_eq!(report.not_continued, std::slice::from_ref(&capped));
    // (The lead's, the member's and the goal's new turns may be running and marked now.)
    let marked: Vec<String> = appv3_db::list_inflight_turns(&pool).await.unwrap().into_iter().map(|r| appv3_db::codec::api_uuid(&r.session_id)).collect();
    for (name, sid) in [("capped", &capped), ("parked", &parked), ("answered", &answered)] {
        assert!(!marked.contains(sid), "{name} is still marked");
    }

    // Answered: left as it was, with no restart note and no new turn.
    let answered_rows = rows(&pool, &answered).await;
    assert_eq!(answered_rows.last().and_then(|r| r.content.as_deref()), Some("All cleaned up."));
    assert!(!answered_rows.iter().any(|r| r.extra_json().is_some_and(|e| e.get(NOTE_KEY).is_some())), "a restart note was added");
    assert!(manager::find_live_session(&ws, Some(&answered)).is_none(), "an agent was started for it");

    // Capped: its tool call says a restart cut it off, a note says it was not continued.
    let capped_rows = rows(&pool, &capped).await;
    let tool = capped_rows.iter().find(|r| r.role == "tool").expect("cut-off call healed");
    assert_eq!(tool.content.as_deref(), Some(RESTART_TOOL_RESULT));
    let note = capped_rows.last().unwrap();
    assert_eq!((note.role.as_str(), note.content.as_deref()), ("user", Some(NOT_CONTINUED_NOTE)));
    assert_eq!(note.extra_json().unwrap()[NOTE_KEY]["continued"], Value::Bool(false));
    let g = appv3_db::latest_session_goal(&pool, &capped).await.unwrap().unwrap();
    assert_eq!((g.status.as_str(), g.pause_reason.as_deref()), ("paused", Some("restart")));

    // Parked: left waiting for its answer.
    assert!(appv3_db::get_pending_question(&pool, &parked).await.unwrap().is_some());
    assert!(manager::find_live_session(&ws, Some(&parked)).is_none());

    // Member: its cut-off call says a restart stopped it, it was told to
    // continue, and its answer reached the lead, who took a turn on it.
    wait_until_async("the lead's turn on the report", async || rows(&pool, &lead).await.last().is_some_and(|r| r.role == "assistant" && r.content.as_deref() == Some("mock")))
        .await;
    let member_rows = rows(&pool, &member).await;
    let member_tool = member_rows.iter().find(|r| r.role == "tool").expect("member's cut-off call healed");
    assert_eq!(member_tool.content.as_deref(), Some(RESTART_TOOL_RESULT));
    assert!(member_rows.iter().any(|r| r.extra_json().is_some_and(|e| e[NOTE_KEY]["continued"] == Value::Bool(true))), "the member was not told to continue");
    let report_row = rows(&pool, &lead).await.into_iter().find(|r| r.extra_json().is_some_and(|e| e["from_agent"] == "agent#1")).expect("member report");
    assert_eq!(report_row.content.as_deref(), Some("mock"), "the member's answer");
    let reply = &report_row.extra_json().unwrap()["reply_from"];
    assert_eq!((reply["handle"].as_str(), reply["status"].as_str()), (Some("agent#1"), Some("completed")), "{reply}");
    assert_eq!(appv3_db::get_delegation_by_handle(&pool, &lead, "agent#1").await.unwrap().unwrap().status, "answered");

    // Between turns: the goal took its next turn instead of pausing.
    wait_until_async("the goal's next turn", async || appv3_db::latest_session_goal(&pool, &between).await.unwrap().unwrap().turns_used >= 1).await;
    let g = appv3_db::latest_session_goal(&pool, &between).await.unwrap().unwrap();
    assert_ne!(g.pause_reason.as_deref(), Some("restart"), "{g:?}");
    for sid in [&lead, &member, &between, &unfinished] {
        if let Some(s) = manager::find_live_session(&ws, Some(sid)) {
            tokio::time::timeout(Duration::from_secs(10), s.wait_turn_finished()).await.expect("turns finish");
        }
    }
}

/// A lead waits on an agent while its link is `working`. A restart that
/// leaves the agent's turn stopped (continued once already, a mark that says
/// the turn ended, or no mark at all) used to leave the link working for
/// good: the lead waited on a report nothing would send, and the Dashboard
/// showed it as "Waits on its agents" with no agent working.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lead_stops_waiting_on_an_agent_the_restart_left_stopped() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![]));
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    manager::init(pool.clone(), factory);
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();

    let lead = cut_off_session(&pool, &ws, None, None).await;
    appv3_db::save_message(&pool, &lead, NewMessage::tool("c1", "shell", "ok")).await.unwrap();
    appv3_db::save_message(&pool, &lead, NewMessage::assistant(Some("Delegated.".into()))).await.unwrap();
    let agent = |handle: &'static str| {
        let (pool, ws, lead) = (pool.clone(), ws.clone(), lead.clone());
        async move {
            let sid = cut_off_session(&pool, &ws, Some(appv3_db::codec::db_id(&lead)), Some(handle)).await;
            appv3_db::save_message(&pool, &sid, NewMessage::tool("c1", "shell", "ok")).await.unwrap();
            appv3_db::save_message(&pool, &sid, NewMessage::assistant(Some(format!("{handle} is done.")))).await.unwrap();
            appv3_agent::delegation::link(&pool, &lead, &sid, true).await.unwrap();
            sid
        }
    };
    // Continued once already, and cut off again: it stays stopped.
    let capped = agent("agent#1").await;
    mark(&pool, &capped, InflightEvent::Start { resume: false }).await;
    mark(&pool, &capped, InflightEvent::Resume).await;
    // Its mark says its turn ended well; the server went down before the report went out.
    let ended = agent("agent#2").await;
    mark(&pool, &ended, InflightEvent::Start { resume: false }).await;
    mark(&pool, &ended, InflightEvent::End(TurnOutcome::Completed)).await;
    // No mark at all (an earlier release left the link behind), and nothing queued.
    let unmarked = agent("agent#3").await;
    // Parked on a question: its answer resumes it, so the link still waits.
    let parked = agent("agent#4").await;
    mark(&pool, &parked, InflightEvent::Start { resume: false }).await;
    appv3_db::create_pending_question(&pool, &parked, "q1", &[json!({"question": "Which?"})]).await.unwrap();

    restart_resume::set_resume_spacing(Duration::ZERO);
    restart_resume::resume_after_restart(&pool).await;

    let status = |sid: &str| {
        let (pool, lead, sid) = (pool.clone(), lead.clone(), sid.to_string());
        async move { appv3_db::get_delegation(&pool, &lead, &sid).await.unwrap().unwrap().status }
    };
    assert_eq!(status(&capped).await, "notified", "a stopped agent owes its lead nothing");
    assert_eq!(status(&ended).await, "answered", "its answer goes out");
    assert_eq!(status(&unmarked).await, "notified", "a link nothing will run again is closed");
    assert_eq!(status(&parked).await, "working", "an agent parked on a question is still owed");

    // The lead hears of each: the stopped ones as notices, the finished one with its answer.
    wait_until_async("the lead's turn on the reports", async || {
        let heard = rows(&pool, &lead).await;
        let from = |handle: &str, status: &str| heard.iter().any(|r| r.extra_json().is_some_and(|e| e["from_agent"] == handle && e["reply_from"]["status"] == status));
        from("agent#1", "stopped") && from("agent#2", "completed") && from("agent#3", "stopped") && !from("agent#4", "stopped")
    })
    .await;
    let answer = rows(&pool, &lead).await.into_iter().find(|r| r.extra_json().is_some_and(|e| e["from_agent"] == "agent#2")).unwrap();
    assert_eq!(answer.content.as_deref(), Some("agent#2 is done."));
    if let Some(s) = manager::find_live_session(&ws, Some(&lead)) {
        tokio::time::timeout(Duration::from_secs(10), s.wait_turn_finished()).await.expect("turns finish");
    }
}

/// Two sessions that each wait on the other's report (an earlier release let
/// them ask each other) never answer: each turn ends with its own work still
/// out. The next start stops the newer link of the circle, so the session
/// that sent it answers the other.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_restart_breaks_two_sessions_waiting_on_each_other() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    let provider: Arc<dyn LlmProvider> = Arc::new(MockProvider::new(vec![]));
    let factory: ProviderFactory = Arc::new(move |_, _| Ok(provider.clone()));
    manager::init(pool.clone(), factory);
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = manager::validate_workspace(&dir.display().to_string(), true).unwrap();
    let session = |answer: &'static str| {
        let (pool, ws) = (pool.clone(), ws.clone());
        async move {
            let sid = cut_off_session(&pool, &ws, None, None).await;
            appv3_db::save_message(&pool, &sid, NewMessage::tool("c1", "shell", "ok")).await.unwrap();
            appv3_db::save_message(&pool, &sid, NewMessage::assistant(Some(answer.into()))).await.unwrap();
            sid
        }
    };
    let a = session("A asked B.").await;
    let b = session("B is done.").await;
    appv3_agent::delegation::link(&pool, &a, &b, true).await.unwrap();
    appv3_agent::delegation::link(&pool, &b, &a, true).await.unwrap();

    restart_resume::set_resume_spacing(Duration::ZERO);
    restart_resume::resume_after_restart(&pool).await;

    let status = |from: &str, to: &str| {
        let (pool, from, to) = (pool.clone(), from.to_string(), to.to_string());
        async move { appv3_db::get_delegation(&pool, &from, &to).await.unwrap().unwrap().status }
    };
    assert_eq!(status(&b, &a).await, "stopped", "the newer link of the circle is stopped");
    assert_eq!(status(&a, &b).await, "answered", "B, no longer waiting, answers A");
    wait_until_async("A to hear B's answer", async || {
        rows(&pool, &a).await.iter().any(|r| r.extra_json().is_some_and(|e| e["reply_from"]["status"] == "completed") && r.content.as_deref() == Some("B is done."))
    })
    .await;
    if let Some(s) = manager::find_live_session(&ws, Some(&a)) {
        tokio::time::timeout(Duration::from_secs(10), s.wait_turn_finished()).await.expect("turns finish");
    }
}
