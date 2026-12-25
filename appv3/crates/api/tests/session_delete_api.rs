//! `DELETE /api/agent/sessions/{id}` through the router: a session that
//! exists is deleted with everything it left (204), one that does not is
//! refused (404), and an id that is not a UUID never reaches the runtime.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use serde_json::json;
use std::sync::Arc;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn deleting_a_session_answers_gone_or_missing() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    // The delete stops anything the session left running; the manager is
    // process-wide state the router expects to exist. A factory with no
    // provider starts nothing.
    let factory: appv3_agent::loader::ProviderFactory = Arc::new(|_, _| Err(appv3_providers::ProviderError::Unconfigured("no provider in this test".into())));
    appv3_agent::manager::init(pool.clone(), factory);
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());

    // An id that is not a UUID is a transport refusal.
    let (st, _) = local_app::call(&app, "DELETE", "/api/agent/sessions/not-a-uuid", None).await;
    assert_eq!(st, 422);

    // A session that is not there: 404 with the detail the web shows.
    let (st, v) = local_app::call(&app, "DELETE", &format!("/api/agent/sessions/{}", uuid::Uuid::now_v7()), None).await;
    assert_eq!((st.as_u16(), v.clone()), (404, json!({"detail": "Session not found."})), "{v}");

    // A session that is there: 204, its row gone, and a second delete is
    // the 404 above.
    let s = appv3_db::create_session(&pool, appv3_db::NewSession { workspace: "/r/deleted".into(), ..Default::default() }).await.unwrap();
    let id = appv3_db::codec::api_uuid(&s.id);
    let (st, v) = local_app::call(&app, "DELETE", &format!("/api/agent/sessions/{id}"), None).await;
    assert_eq!(st, 204, "{v}");
    assert!(appv3_db::get_session(&pool, &id).await.unwrap().is_none(), "the session row outlived the delete");
    let (st, _) = local_app::call(&app, "DELETE", &format!("/api/agent/sessions/{id}"), None).await;
    assert_eq!(st, 404);
}
