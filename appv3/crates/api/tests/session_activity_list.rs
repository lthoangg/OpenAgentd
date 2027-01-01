//! A session's `activity` reads the same on the sidebar list as on its
//! detail (and its events): every reader derives it in `session_activity`.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use serde_json::{json, Value};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lead_reads_the_same_on_the_list_and_its_detail() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = "/r/activity";
    let new = |parent: Option<String>| appv3_db::NewSession { workspace: ws.into(), parent_session_id: parent, ..Default::default() };
    let lead = appv3_db::create_session(&pool, new(None)).await.unwrap();
    let child = appv3_db::create_session(&pool, new(Some(lead.id.clone()))).await.unwrap();
    let lead_id = appv3_db::codec::api_uuid(&lead.id);
    let child_id = appv3_db::codec::api_uuid(&child.id);
    let read = || async {
        let (_, list) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}"), None).await;
        let row = list["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(lead_id)).cloned().unwrap_or(Value::Null);
        let (_, detail) = local_app::call(&app, "GET", &format!("/api/agent/sessions/{lead_id}"), None).await;
        (row["activity"].clone(), detail["activity"].clone())
    };

    // The child runs a turn that has asked the user something: it needs
    // input, so it is not at work for its lead.
    appv3_agent::store().init_turn(&child_id, false);
    let question = appv3_db::create_pending_question(&pool, &child.id, "t1", &[json!({"question": "Which table?"})]).await.unwrap();
    assert_eq!(read().await, (json!("idle"), json!("idle")), "list and detail disagree, or count a child that waits on the user");

    // Answered, the child is at work again, and its lead waits for it.
    appv3_db::resolve_pending_question(&pool, &question.id, "answered", Some(&json!({}))).await.unwrap();
    assert_eq!(read().await, (json!("waiting"), json!("waiting")));

    appv3_agent::store().mark_done(&child_id);
    assert_eq!(read().await, (json!("idle"), json!("idle")));

    // The delegated session is a row of the same list, not nested in its lead's.
    let (_, list) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}"), None).await;
    let rows = list["data"].as_array().unwrap();
    let child_row = rows.iter().find(|r| r["id"] == json!(child_id)).expect("the delegated session is listed");
    assert_eq!(child_row["parent_session_id"], json!(lead_id));
    assert!(rows.iter().all(|r| r.get("subagents").is_none()), "{list}");
}

/// The dashboard's clock: the active list carries when the person wrote what
/// each session works on. Later steps and runtime rows do not move it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_active_list_times_each_session_from_the_persons_message() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = "/r/clock";
    let new = |parent: Option<String>| appv3_db::NewSession { workspace: ws.into(), parent_session_id: parent, ..Default::default() };
    let lead = appv3_db::create_session(&pool, new(None)).await.unwrap();
    let agent = appv3_db::create_session(&pool, new(Some(lead.id.clone()))).await.unwrap();
    let at = |minute: u8| Some(format!("2026-12-14T10:{minute:02}:00Z"));
    let from_lead = || Some(serde_json::Map::from_iter([("from_agent".to_string(), json!("lead"))]));
    let save = |sid: String, msg: appv3_db::NewMessage| {
        let pool = pool.clone();
        async move { appv3_db::save_message(&pool, &sid, msg).await.unwrap() }
    };
    save(lead.id.clone(), appv3_db::NewMessage { created_at: at(1), ..appv3_db::NewMessage::user("Fix the bug") }).await;
    save(lead.id.clone(), appv3_db::NewMessage { role: "assistant".into(), created_at: at(2), ..appv3_db::NewMessage::user("Looking") }).await;
    save(lead.id.clone(), appv3_db::NewMessage { created_at: at(3), extra: from_lead(), ..appv3_db::NewMessage::user("agent report") }).await;
    // A `team` task: the lead's words, sent with `sent_from`, not the person's.
    let task = serde_json::Map::from_iter([("sent_from".to_string(), json!({"session_id": appv3_db::codec::api_uuid(&lead.id), "reply": true}))]);
    save(agent.id.clone(), appv3_db::NewMessage { created_at: at(4), extra: Some(task), ..appv3_db::NewMessage::user("Map the flow") }).await;
    // Written to the lead afterwards: the agent never took it up.
    save(lead.id.clone(), appv3_db::NewMessage { created_at: at(5), ..appv3_db::NewMessage::user("Also the docs") }).await;
    for id in [&lead.id, &agent.id] {
        appv3_agent::store().init_turn(&appv3_db::codec::api_uuid(id), false);
    }

    let (_, list) = local_app::call(&app, "GET", &format!("/api/agent/sessions?active=true&workspaces={ws}"), None).await;
    for (id, minute) in [(&lead.id, "05"), (&agent.id, "01")] {
        let id = appv3_db::codec::api_uuid(id);
        let row = list["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(id)).unwrap_or_else(|| panic!("{list}"));
        assert!(row["prompted_at"].as_str().is_some_and(|t| t.starts_with(&format!("2026-12-14T10:{minute}:00"))), "{list}");
        appv3_agent::store().mark_done(&id);
    }
}

/// The active list says what each session does now: the running call, the
/// question it asks, nothing for an idle one (the dashboard's second line).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_active_list_says_what_each_session_does_now() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = "/r/now";
    let new = || appv3_db::NewSession { workspace: ws.into(), ..Default::default() };
    let busy = appv3_db::create_session(&pool, new()).await.unwrap();
    let asking = appv3_db::create_session(&pool, new()).await.unwrap();
    let busy_id = appv3_db::codec::api_uuid(&busy.id);
    let asking_id = appv3_db::codec::api_uuid(&asking.id);
    let store = appv3_agent::store();
    store.init_turn(&busy_id, false);
    store.push_event(&busy_id, &appv3_agent::events::tool_call("a", Some("t1"), "shell", None), false);
    store.push_event(&busy_id, &appv3_agent::events::tool_start("a", Some("t1"), "shell", Some("{\"command\":\"make verify-backend\"}")), false);
    store.push_event(&busy_id, &appv3_agent::events::tool_output_delta("a", Some("t1"), "shell", "test a ... ok\n", 1), false);
    appv3_db::create_pending_question(&pool, &asking.id, "t2", &[json!({"question": "Which dates work for you?"})]).await.unwrap();

    let (_, list) = local_app::call(&app, "GET", &format!("/api/agent/sessions?active=true&workspaces={ws}"), None).await;
    let now_of = |id: &str| list["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(id)).map(|r| r["now"].clone()).unwrap_or(Value::Null);
    let mut busy_now = now_of(&busy_id);
    let since = busy_now.as_object_mut().and_then(|n| n.remove("since"));
    assert!(since.is_some_and(|s| s.is_u64()), "when the call started: {list}");
    assert_eq!(busy_now, json!({"kind": "tool", "label": "shell make verify-backend", "tail": "test a ... ok"}), "{list}");
    assert_eq!(now_of(&asking_id), json!({"kind": "question", "label": "Asks: Which dates work for you?"}), "{list}");

    // An agent with no call running is thinking.
    let lead = appv3_db::create_session(&pool, new()).await.unwrap();
    let agent = appv3_db::create_session(&pool, appv3_db::NewSession { parent_session_id: Some(lead.id.clone()), ..new() }).await.unwrap();
    let agent_id = appv3_db::codec::api_uuid(&agent.id);
    store.init_turn(&agent_id, false);
    let (_, list2) = local_app::call(&app, "GET", &format!("/api/agent/sessions?active=true&workspaces={ws}"), None).await;
    let now2 = |id: &str| list2["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(id)).map(|r| r["now"].clone()).unwrap_or(Value::Null);
    assert_eq!(now2(&agent_id), json!({"kind": "tool", "label": "Thinking"}), "{list2}");
    store.mark_done(&agent_id);

    // A plain page carries no `now`: only the dashboard's list reads it.
    let (_, page) = local_app::call(&app, "GET", &format!("/api/agent/sessions?workspace={ws}"), None).await;
    assert!(page["data"].as_array().unwrap().iter().all(|r| r.get("now").is_none()), "{page}");
    store.mark_done(&busy_id);
}

/// Every session that works, waits on the user or waits on work it started
/// is on the Dashboard's list (`active=true`): leads and agents, whichever
/// way they came to wait.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_active_list_has_every_session_that_works_or_waits() {
    use appv3_agent::approvals::{self, Card, Reason};
    use appv3_agent::plan::{self, PlanChange, PlanTarget};
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = root.path().join("active");
    std::fs::create_dir_all(&ws).unwrap();
    let ws_str = ws.display().to_string();
    let new = |parent: Option<&str>| appv3_db::NewSession { workspace: ws_str.clone(), parent_session_id: parent.map(String::from), ..Default::default() };
    let make = |parent: Option<String>| {
        let (pool, new) = (pool.clone(), new(parent.as_deref()));
        async move { appv3_db::create_session(&pool, new).await.unwrap().id }
    };
    let api = |id: &str| appv3_db::codec::api_uuid(id);
    let store = appv3_agent::store();

    // A lead whose submitted plan waits for review, and one with a question.
    let planned = make(None).await;
    let dir = appv3_tools::paths::session_artifacts_dir(Some(&api(&planned)));
    plan::save_agent(&dir, PlanTarget::Workspace { root: &ws, session_id: &api(&planned) }, PlanChange::Write("# Plan")).unwrap();
    plan::submit(&dir, 1);
    let asking = make(None).await;
    appv3_db::create_pending_question(&pool, &asking, "t1", &[json!({"question": "Which?"})]).await.unwrap();
    // A lead with a tool approval card open.
    let approving = make(None).await;
    let card = Card {
        id: uuid::Uuid::new_v4().to_string(),
        session_id: api(&approving),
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
    let _card = tokio::spawn(approvals::request(card, Box::new(|| None)));
    // A lead that handed work out without asking for a report (`reply=false`)
    // waits on no link; its agent works, and the lead is waiting on it.
    let handed = make(None).await;
    let handed_agent = make(Some(api(&handed))).await;
    appv3_agent::delegation::link(&pool, &handed, &handed_agent, false).await.unwrap();
    store.init_turn(&api(&handed_agent), false);
    // A chain: a lead waits on an agent, which waits on its own agent at work.
    let top = make(None).await;
    let middle = make(Some(api(&top))).await;
    let bottom = make(Some(api(&middle))).await;
    appv3_agent::delegation::link(&pool, &top, &middle, true).await.unwrap();
    appv3_agent::delegation::link(&pool, &middle, &bottom, true).await.unwrap();
    store.init_turn(&api(&bottom), false);
    for _ in 0..5 {
        tokio::task::yield_now().await;
    }

    let (_, list) = local_app::call(&app, "GET", "/api/agent/sessions?active=true", None).await;
    let rows = list["data"].as_array().unwrap();
    let activity_of = |id: &str| rows.iter().find(|r| r["id"] == json!(api(id))).map(|r| r["activity"].clone());
    let want = [
        ("a lead whose plan is in review", &planned, "needs_input"),
        ("a lead that asks a question", &asking, "needs_input"),
        ("a lead with an approval card open", &approving, "needs_input"),
        ("an agent at work for a lead that wants no report", &handed_agent, "working"),
        ("the lead that wants no report, waiting on its agent at work", &handed, "waiting"),
        ("an agent's agent at work", &bottom, "working"),
        ("an agent that waits on its own agent", &middle, "waiting"),
        ("the lead that waits on that agent", &top, "waiting"),
    ];
    let wrong: Vec<String> =
        want.iter().filter(|(_, id, a)| activity_of(id) != Some(json!(a))).map(|(what, id, a)| format!("{what}: want {a}, listed {:?}", activity_of(id))).collect();
    assert!(wrong.is_empty(), "missing or wrong on the active list:\n{}", wrong.join("\n"));
    store.mark_done(&api(&handed_agent));
    store.mark_done(&api(&bottom));
}

/// A lead says it waits on its agents only while one of them works or is
/// owed something; a link whose agent does nothing reads as a report it
/// still waits for, never as agents at work.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_lead_waits_on_its_agents_only_while_one_works() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = "/r/waits";
    let new = |parent: Option<String>| appv3_db::NewSession { workspace: ws.into(), parent_session_id: parent, ..Default::default() };
    let lead = appv3_db::create_session(&pool, new(None)).await.unwrap();
    let agent = appv3_db::create_session(&pool, new(Some(lead.id.clone()))).await.unwrap();
    let (lead_id, agent_id) = (appv3_db::codec::api_uuid(&lead.id), appv3_db::codec::api_uuid(&agent.id));
    appv3_agent::delegation::link(&pool, &lead.id, &agent.id, true).await.unwrap();
    let label = || async {
        let (_, list) = local_app::call(&app, "GET", &format!("/api/agent/sessions?active=true&workspaces={ws}"), None).await;
        list["data"].as_array().unwrap().iter().find(|r| r["id"] == json!(lead_id)).map(|r| r["now"]["label"].clone())
    };
    assert_eq!(label().await, Some(json!("Waiting for a report")), "the agent does nothing");
    appv3_agent::store().init_turn(&agent_id, false);
    assert_eq!(label().await, Some(json!("Waiting for its agents")));
    appv3_agent::store().mark_done(&agent_id);
}
