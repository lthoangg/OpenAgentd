//! `/api/agent-profiles`: Settings → Agents reads and writes profile files
//! as text. A save over a file that changed meanwhile is refused, a file
//! that no longer loads is listed with its reason, and nothing outside the
//! agents folders can be named.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use axum::http::StatusCode;
use serde_json::{json, Value};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn profile_files_are_listed_read_saved_created_and_deleted() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool }, Policy::from_env());
    let agents = root.path().join("config/agents");
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("openagentd.md"), "---\nname: openagentd\ndescription: The default.\nmodel: openai:gpt-5\n---\nBe brief.\n").unwrap();
    std::fs::write(agents.join("reviewer.md"), "---\nname: reviewer\ndescription: Reviews.\nmodel: openai:gpt-5\ntools: [read]\nuser-invocable: false\n---\nReview.\n").unwrap();
    std::fs::write(agents.join("draft.md"), "---\nname: draft\ndescription: No model yet.\n---\n").unwrap();
    let call = |method: &'static str, uri: &str, body: Option<Value>| {
        let (app, uri) = (app.clone(), uri.to_string());
        async move { local_app::call(&app, method, &uri, body).await }
    };
    let send = |method: &'static str, uri: &str, body: Option<Value>, etag: &str| {
        let (app, uri, etag) = (app.clone(), uri.to_string(), etag.to_string());
        async move { local_app::send(&app, method, &uri, body, &[("if-match", &etag)]).await }
    };

    let (st, list) = call("GET", "/api/agent-profiles", None).await;
    assert_eq!(st, StatusCode::OK, "{list}");
    let names: Vec<&str> = list["profiles"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["openagentd", "reviewer"], "{list}");
    let reviewer = &list["profiles"][1];
    assert_eq!((reviewer["file"].as_str(), reviewer["place"].as_str(), reviewer["user_invocable"].as_bool()), (Some("reviewer.md"), Some("global"), Some(false)));
    assert!(reviewer["warnings"][0].as_str().unwrap().starts_with("`tools` is ignored"), "{reviewer}");
    assert_eq!((list["skipped"][0]["file"].as_str(), list["skipped"][0]["place"].as_str()), (Some("draft.md"), Some("global")));
    assert!(list["skipped"][0]["reason"].as_str().unwrap().starts_with("no model"), "{list}");

    // Read, then save with the etag it came with.
    let file = "/api/agent-profiles/file?place=global&file=reviewer.md";
    let (st, read) = call("GET", file, None).await;
    assert_eq!(st, StatusCode::OK, "{read}");
    assert!(read["content"].as_str().unwrap().contains("tools: [read]") && read["read_only"] == false, "{read}");
    let etag = read["etag"].as_str().unwrap().to_string();
    let edited = read["content"].as_str().unwrap().replace("tools: [read]\n", "");
    let (st, _, body) = send("PUT", file, Some(json!({"content": edited})), &etag).await;
    assert_eq!(st, StatusCode::OK, "{body}");
    assert_eq!(std::fs::read_to_string(agents.join("reviewer.md")).unwrap(), edited);

    // The old etag no longer matches: a second save from the stale text is refused.
    let (st, _, body) = send("PUT", file, Some(json!({"content": "---\n---\n"})), &etag).await;
    assert_eq!(st, StatusCode::PRECONDITION_FAILED, "{body}");
    assert_eq!(std::fs::read_to_string(agents.join("reviewer.md")).unwrap(), edited, "nothing written");

    // A save that breaks the file keeps it; the list then names why it does not load.
    let (_, read) = call("GET", file, None).await;
    let (st, _, _) = send("PUT", file, Some(json!({"content": "---\nname: reviewer\n---\n"})), read["etag"].as_str().unwrap()).await;
    assert_eq!(st, StatusCode::OK);
    let (_, list) = call("GET", "/api/agent-profiles", None).await;
    assert!(list["skipped"].as_array().unwrap().iter().any(|s| s["file"] == "reviewer.md" && s["reason"].as_str().unwrap().contains("no description")), "{list}");

    // New from the template, with the default agent's model; a taken name is refused.
    let (st, made) = call("POST", "/api/agent-profiles", Some(json!({"place": "global", "name": "media"}))).await;
    assert_eq!(st, StatusCode::OK, "{made}");
    assert!(made["content"].as_str().unwrap().contains("model: openai:gpt-5\n"), "{made}");
    let (_, list) = call("GET", "/api/agent-profiles", None).await;
    assert!(list["profiles"].as_array().unwrap().iter().any(|p| p["name"] == "media"), "the template loads: {list}");
    let (st, _) = call("POST", "/api/agent-profiles", Some(json!({"place": "global", "name": "media"}))).await;
    assert_eq!(st, StatusCode::CONFLICT);
    let (st, _) = call("POST", "/api/agent-profiles", Some(json!({"place": "global", "name": "../evil"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);

    // Only file names in the agents folders.
    for bad in ["../settings.yaml", "x/../../settings.yaml", ".hidden.md", "notes.txt"] {
        let (st, body) = call("GET", &format!("/api/agent-profiles/file?place=global&file={bad}"), None).await;
        assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {body}");
    }
    let (st, _) = call("GET", "/api/agent-profiles/file?place=project&file=media.md", None).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "a project file needs its workspace");
    let (st, _) = call("GET", "/api/agent-profiles/file?place=plugin&plugin=nope&file=media.md", None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // Delete with the etag it was read with.
    let media = "/api/agent-profiles/file?place=global&file=media.md";
    let (st, _, _) = send("DELETE", media, None, "\"stale\"").await;
    assert_eq!(st, StatusCode::PRECONDITION_FAILED);
    let (_, read) = call("GET", media, None).await;
    let (st, _, _) = send("DELETE", media, None, read["etag"].as_str().unwrap()).await;
    assert_eq!(st, StatusCode::OK);
    assert!(!agents.join("media.md").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_project_profile_is_written_in_its_workspace_and_hides_the_global_one() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool }, Policy::from_env());
    let agents = root.path().join("config/agents");
    std::fs::create_dir_all(&agents).unwrap();
    std::fs::write(agents.join("media.md"), "---\nname: media\ndescription: Global.\nmodel: openai:gpt-5\n---\n").unwrap();
    std::fs::write(agents.join("openagentd.md"), "---\nname: openagentd\ndescription: The default.\nmodel: openai:gpt-5\n---\n").unwrap();
    let ws = root.path().join("project");
    std::fs::create_dir_all(&ws).unwrap();
    let wss = ws.display().to_string();

    let (st, made) = local_app::call(&app, "POST", "/api/agent-profiles", Some(json!({"place": "project", "workspace": wss, "name": "media"}))).await;
    assert_eq!(st, StatusCode::OK, "{made}");
    assert!(ws.join(".agents/agents/media.md").is_file());

    let (_, list) = local_app::call(&app, "GET", &format!("/api/agent-profiles?workspace={wss}"), None).await;
    let media: Vec<(&str, bool)> =
        list["profiles"].as_array().unwrap().iter().filter(|p| p["name"] == "media").map(|p| (p["place"].as_str().unwrap(), p["in_use"].as_bool().unwrap())).collect();
    assert_eq!(media, [("project", true), ("global", false)], "{list}");
}

/// A project whose agents folder links outside it gets no file written there.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_project_agents_folder_that_leads_outside_is_refused() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool }, Policy::from_env());
    let (ws, outside) = (root.path().join("project"), root.path().join("outside"));
    std::fs::create_dir_all(ws.join(".agents")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, ws.join(".agents/agents")).unwrap();

    let body = json!({"place": "project", "workspace": ws.display().to_string(), "name": "media"});
    let (st, out) = local_app::call(&app, "POST", "/api/agent-profiles", Some(body)).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "{out}");
    assert!(!outside.join("media.md").exists());
}
