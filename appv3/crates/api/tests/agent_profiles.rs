//! `/api/agent-profiles` lists, saves and deletes profile files, and a
//! session started with `agent_profile` keeps a copy of the profile it began
//! with: editing the file afterwards changes only sessions made later.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use axum::http::StatusCode;
use serde_json::{json, Value};

fn names(body: &Value) -> Vec<(String, String)> {
    body["profiles"].as_array().unwrap().iter().map(|p| (p["name"].as_str().unwrap().to_string(), p["source"].as_str().unwrap().to_string())).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profiles_are_listed_saved_renamed_and_deleted_in_both_scopes() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool }, Policy::from_env());
    let ws = root.path().join("project");
    std::fs::create_dir_all(&ws).unwrap();
    let wss = ws.display().to_string();
    let call = |method: &'static str, uri: String, body: Option<Value>| {
        let app = app.clone();
        async move { local_app::call(&app, method, &uri, body).await }
    };

    // The shipped default is listed first, even before its file exists.
    let (st, body) = call("GET", "/api/agent-profiles".into(), None).await;
    assert_eq!(st, StatusCode::OK, "{body}");
    assert_eq!(body["profiles"][0]["name"], "openagentd", "{body}");
    assert_eq!(body["profiles"][0]["is_default"], true);

    let save = |scope: &str, name: &str, previous: Option<&str>| {
        let mut b = json!({"scope": scope, "name": name, "description": format!("The {name} agent."), "instructions": "Be brief.", "tools": ["read", "shell"], "model": null});
        if scope == "project" {
            b["workspace"] = json!(wss);
        }
        if let Some(p) = previous {
            b["previous_name"] = json!(p);
        }
        b
    };
    let (st, saved) = call("PUT", "/api/agent-profiles".into(), Some(save("global", "media", None))).await;
    assert_eq!(st, StatusCode::OK, "{saved}");
    assert_eq!((saved["name"].as_str(), saved["source"].as_str(), saved["instructions"].as_str()), (Some("media"), Some("global"), Some("Be brief.")), "{saved}");
    assert_eq!(saved["tools"], json!(["read", "shell"]));
    assert_eq!(saved["connectors"], Value::Null);
    let (st, _) = call("PUT", "/api/agent-profiles".into(), Some(save("project", "media", None))).await;
    assert_eq!(st, StatusCode::OK);

    // The project one wins and says what it overrides; the global one is listed too.
    let (_, body) = call("GET", format!("/api/agent-profiles?workspace={wss}"), None).await;
    let media: Vec<&Value> = body["profiles"].as_array().unwrap().iter().filter(|p| p["name"] == "media").collect();
    assert_eq!(media.len(), 2, "{body}");
    assert_eq!((media[0]["source"].as_str(), media[0]["overrides"].as_str()), (Some("project"), Some("global")), "{body}");
    assert_eq!(media[1]["source"], "global");
    let (_, body) = call("GET", "/api/agent-profiles".into(), None).await;
    assert!(names(&body).contains(&("media".into(), "global".into())) && !names(&body).contains(&("media".into(), "project".into())), "{body}");

    // A rename writes the new file and drops the old one, in the same scope.
    let (st, renamed) = call("PUT", "/api/agent-profiles".into(), Some(save("global", "pictures", Some("media")))).await;
    assert_eq!(st, StatusCode::OK, "{renamed}");
    let (_, body) = call("GET", "/api/agent-profiles".into(), None).await;
    assert!(names(&body).contains(&("pictures".into(), "global".into())) && !names(&body).contains(&("media".into(), "global".into())), "{body}");

    // Bad input is a 422 and changes nothing.
    for bad in [
        json!({"scope": "global", "name": "Not Valid", "description": "x"}),
        json!({"scope": "global", "name": "ok"}),
        json!({"scope": "nowhere", "name": "ok", "description": "x"}),
        json!({"scope": "project", "name": "ok", "description": "x"}),
    ] {
        let (st, body) = call("PUT", "/api/agent-profiles".into(), Some(bad.clone())).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {body}");
    }
    let (st, _) = call("GET", "/api/agent-profiles?workspace=/no/such/folder".into(), None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);

    let (st, body) = call("DELETE", format!("/api/agent-profiles?scope=project&workspace={wss}&name=media"), None).await;
    assert_eq!((st, &body["status"]), (StatusCode::OK, &json!("deleted")), "{body}");
    let (st, _) = call("DELETE", format!("/api/agent-profiles?scope=project&workspace={wss}&name=media"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    let (st, _) = call("DELETE", "/api/agent-profiles?scope=everywhere&name=media".into(), None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_session_keeps_the_profile_it_started_with_and_takes_its_model() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    // The chat route below dispatches to the agent manager.
    appv3_api::startup::startup(&pool).await.unwrap();
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = root.path().join("project");
    std::fs::create_dir_all(&ws).unwrap();
    let wss = ws.display().to_string();
    let profile = |instructions: &str| json!({"scope": "global", "name": "scribe", "description": "Writes notes.", "instructions": instructions, "thinking_level": "low"});
    let (st, body) = local_app::call(&app, "PUT", "/api/agent-profiles", Some(profile("Write notes."))).await;
    assert_eq!(st, StatusCode::OK, "{body}");

    let resolve = |name: Option<&str>| {
        let mut b = json!({"workspace": wss, "create": true});
        if let Some(n) = name {
            b["agent_profile"] = json!(n);
        }
        local_app::call(&app, "POST", "/api/agent/sessions/resolve", Some(b))
    };
    let (st, first) = resolve(Some("scribe")).await;
    assert_eq!(st, StatusCode::OK, "{first}");
    assert_eq!(first["agent_profile"], "scribe");
    assert_eq!(first["thinking_level"], "low", "the profile's level starts the session: {first}");
    let first_id = first["id"].as_str().unwrap().to_string();

    // Edit the file: the session made before keeps its copy, a new one gets the edit.
    let mut edit = profile("Write long notes.");
    edit["previous_name"] = json!("scribe");
    let (st, body) = local_app::call(&app, "PUT", "/api/agent-profiles", Some(edit)).await;
    assert_eq!(st, StatusCode::OK, "{body}");
    let (_, second) = resolve(Some("scribe")).await;
    let body_of = |id: String| {
        let pool = pool.clone();
        async move {
            let row = appv3_db::get_session(&pool, &appv3_db::codec::db_id(&id)).await.unwrap().unwrap();
            serde_json::from_str::<Value>(&row.agent_profile.unwrap()).unwrap()["body"].as_str().unwrap().to_string()
        }
    };
    assert!(body_of(first_id.clone()).await.contains("Write notes.") && !body_of(first_id.clone()).await.contains("long"));
    assert!(body_of(second["id"].as_str().unwrap().to_string()).await.contains("Write long notes."));

    // The history carries the profile name, and a session with none is the default.
    let (_, history) = local_app::call(&app, "GET", &format!("/api/agent/sessions/{first_id}"), None).await;
    assert_eq!(history["agent_profile"], "scribe", "{history}");
    let (_, plain) = resolve(None).await;
    assert_eq!(plain["agent_profile"], "openagentd");

    // A first message with no session (the web's new-session draft) starts the session as the profile.
    let (st, sent) = local_app::post_form(&app, "/api/agent/chat", &[("message", "hi"), ("workspace", &wss), ("agent_profile", "scribe")]).await;
    assert!(st.is_success(), "{st}: {sent}");
    let (_, row) = local_app::call(&app, "GET", &format!("/api/agent/sessions/{}", sent["session_id"].as_str().unwrap()), None).await;
    assert_eq!((&row["agent_profile"], &row["thinking_level"]), (&json!("scribe"), &json!("low")), "{row}");
    appv3_api::startup::shutdown().await;

    // Unknown names and profiles nobody may start are refused.
    let (st, body) = resolve(Some("nobody")).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    let hidden = json!({"scope": "global", "name": "agent-only", "description": "Not for people.", "user_invocable": false});
    local_app::call(&app, "PUT", "/api/agent-profiles", Some(hidden)).await;
    let (st, body) = resolve(Some("agent-only")).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
}
