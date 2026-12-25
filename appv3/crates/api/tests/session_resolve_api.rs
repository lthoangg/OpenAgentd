//! `POST /api/agent/sessions/resolve` pins a new session to an account
//! through the same run-settings rules as `PATCH`: an account that is not
//! there is refused before anything is registered.

use crate::local_app;
use appv3_api::{create_app, AppState, Policy};
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn resolving_with_a_missing_account_is_refused() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &[]);
    let pool = local_app::migrated_pool().await;
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let ws = root.path().join("resolve-ws");
    std::fs::create_dir_all(&ws).unwrap();
    let ws = appv3_db::resolve_path(&ws.display().to_string());

    let (st, v) = local_app::call(&app, "POST", "/api/agent/sessions/resolve", Some(json!({"workspace": ws, "credential_id": "cred_missing"}))).await;
    assert_eq!((st.as_u16(), v.clone()), (422, json!({"detail": "That account or key no longer exists."})), "{v}");
}
