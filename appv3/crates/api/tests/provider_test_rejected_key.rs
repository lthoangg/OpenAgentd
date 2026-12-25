//! Settings' Test button on a stored key also says whether the provider
//! still takes it: a refusal marks the key, an answer clears the mark, and a
//! key only typed into the form says nothing about the stored one.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use axum::http::{HeaderMap, StatusCode};
use axum::response::IntoResponse;
use axum::routing::post;
use axum::Router;
use serde_json::{json, Value};

/// An OpenAI-compatible server that refuses every key holding `bad`.
async fn fake_provider() -> String {
    async fn chat(headers: HeaderMap) -> axum::response::Response {
        let refused = headers.get("authorization").and_then(|v| v.to_str().ok()).is_some_and(|v| v.contains("bad"));
        if refused {
            return (StatusCode::UNAUTHORIZED, axum::Json(json!({"error": {"code": "invalid_api_key", "message": "Incorrect API key provided."}}))).into_response();
        }
        let done = json!({"id": "c", "object": "chat.completion", "created": 1, "model": "m", "choices": [{"index": 0, "message": {"role": "assistant", "content": "pong"}, "finish_reason": "stop"}]});
        axum::Json(done).into_response()
    }
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", l.local_addr().unwrap());
    let app = Router::new().route("/v1/chat/completions", post(chat));
    tokio::spawn(async move { axum::serve(l, app).await.unwrap() });
    base
}

/// The stored credential's status, as Settings lists it.
async fn status(app: &Router) -> Value {
    let (st, v) = local_app::call(app, "GET", "/api/settings/providers/router9/credentials", None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    v["credentials"][0]["status"].clone()
}

/// Presses Test on the stored credential, with `typed` in the key field.
async fn press_test(app: &Router, credential: &str, typed: &str) -> Value {
    let body = json!({"model": "m", "credential_id": credential, "api_key": typed});
    let (st, v) = local_app::call(app, "POST", "/api/settings/providers/router9/test", Some(body)).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    v["ok"].clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn testing_a_stored_key_marks_it_rejected_or_clears_the_mark() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &["ROUTER9_API_KEY", "ROUTER9_BASE_URL"]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool }, Policy::from_env());
    let base = fake_provider().await;
    let credentials = "/api/settings/providers/router9/credentials";
    let (st, v) = local_app::call(&app, "POST", credentials, Some(json!({"api_key": "good-key", "extra": {"ROUTER9_BASE_URL": base}}))).await;
    assert!(st.is_success(), "{st} {v}");
    let (_, listed) = local_app::call(&app, "GET", credentials, None).await;
    let id = listed["credentials"][0]["id"].as_str().expect("a stored credential").to_string();

    // A refused key that is only typed says nothing about the stored one.
    assert_eq!(press_test(&app, &id, "bad-typed").await, json!(false));
    assert_ne!(status(&app).await, json!("rejected"));

    // The provider stops taking the stored key.
    appv3_core::credentials::update(|f| f.find_mut("router9", &id).unwrap().values.insert("ROUTER9_API_KEY".into(), "bad-stored".into())).unwrap();
    assert_eq!(press_test(&app, &id, "").await, json!(false));
    assert_eq!(status(&app).await, json!("rejected"));

    // A good key that is only typed does not clear the stored one's mark.
    assert_eq!(press_test(&app, &id, "good-typed").await, json!(true));
    assert_eq!(status(&app).await, json!("rejected"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stored_key_that_answers_a_test_again_is_no_longer_marked_rejected() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &["ROUTER9_API_KEY", "ROUTER9_BASE_URL"]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool }, Policy::from_env());
    let base = fake_provider().await;
    let credentials = "/api/settings/providers/router9/credentials";
    let (st, v) = local_app::call(&app, "POST", credentials, Some(json!({"api_key": "good-key", "extra": {"ROUTER9_BASE_URL": base}}))).await;
    assert!(st.is_success(), "{st} {v}");
    let c = appv3_core::credentials::snapshot().provider("router9")[0].clone();
    appv3_core::credentials::set_rejected("router9", &c.id, &c.values, true);
    assert_eq!(status(&app).await, json!("rejected"));

    assert_eq!(press_test(&app, &c.id, "").await, json!(true));
    assert_ne!(status(&app).await, json!("rejected"));
}
