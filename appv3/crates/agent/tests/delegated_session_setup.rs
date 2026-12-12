//! A delegated session is made in steps; one that fails part-way leaves no
//! half-made session in its sender's list.

use crate::common;

use appv3_agent::delegation::engine::{self, Job};

#[tokio::test]
async fn a_delegated_session_that_cannot_be_linked_is_not_left_behind() {
    let tmp = tempfile::tempdir().unwrap();
    common::setup_roots(tmp.path());
    let project = tmp.path().join("project");
    std::fs::create_dir_all(&project).unwrap();
    let workspace = appv3_agent::manager::validate_workspace(&project.display().to_string(), true).unwrap();
    let pool = appv3_db::create_pool(tmp.path().join("oad.db")).await.unwrap();
    let lead = uuid::Uuid::now_v7();
    appv3_db::create_session(&pool, appv3_db::NewSession { id: Some(lead), workspace: workspace.clone(), ..Default::default() }).await.unwrap();
    let lead = lead.to_string();

    // The last step is the link; without its table it fails after the row exists.
    sqlx::query("DROP TABLE delegations").execute(&pool).await.unwrap();
    assert!(engine::create_session(&pool, &lead, &workspace, false, false, Job::Full).await.is_err());

    let tree = appv3_db::session_descendants(&pool, &lead).await.unwrap();
    assert_eq!(tree.len(), 1, "a session was left behind: {tree:?}");
}
