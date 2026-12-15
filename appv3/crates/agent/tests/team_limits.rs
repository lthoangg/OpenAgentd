//! `team` limits that hold across a whole conversation: every session a
//! conversation's agents started counts toward one cap on working agents,
//! however deep in the chain it was started.

use appv3_agent::delegation;
use appv3_agent::workspace_messages::{self as wm, SendRequest};
use std::path::Path;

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
    std::fs::create_dir_all(root.join("home")).unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
}

async fn session(pool: &appv3_db::DbPool, ws: &str, parent: Option<&str>) -> String {
    let id = uuid::Uuid::now_v7();
    appv3_db::create_session(pool, appv3_db::NewSession { id: Some(id), workspace: ws.into(), parent_session_id: parent.map(String::from), ..Default::default() }).await.unwrap();
    id.to_string()
}

/// A delegate of `sender` that is working on a request.
async fn working(pool: &appv3_db::DbPool, ws: &str, sender: &str) -> String {
    let sid = session(pool, ws, Some(sender)).await;
    delegation::link(pool, sender, &sid, true).await.unwrap();
    sid
}

/// Send a delegated request: one under the cap starts its agent (whose
/// provider fails only once it is called), one at the cap is refused.
async fn try_start(pool: &appv3_db::DbPool, ws: &str, from: &str) -> Result<(), String> {
    let req = SendRequest { source_session_id: from.into(), source_workspace: ws.into(), message: "Check it.".into(), reply: true, ..Default::default() };
    wm::send(pool, req).await.map(|_| ())
}

#[tokio::test]
async fn twenty_working_agents_cap_a_whole_conversation_at_any_depth() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    setup_roots(root);
    let pool = appv3_db::create_pool(root.join("oad.db")).await.unwrap();
    appv3_agent::manager::init(pool.clone(), std::sync::Arc::new(|_, _| Err(appv3_providers::ProviderError::Unconfigured("no provider".into()))));
    let dir = root.join("project");
    std::fs::create_dir_all(&dir).unwrap();
    let ws = dir.display().to_string();

    // Another conversation at its cap does not count against this one.
    let other = session(&pool, &ws, None).await;
    for _ in 0..wm::MAX_WORKING_DELEGATES {
        working(&pool, &ws, &other).await;
    }

    // lead → a → b, and 17 more agents of the lead: 19 working in all.
    let lead = session(&pool, &ws, None).await;
    let a = working(&pool, &ws, &lead).await;
    let b = working(&pool, &ws, &a).await;
    let mut last = String::new();
    for _ in 0..17 {
        last = working(&pool, &ws, &lead).await;
    }
    try_start(&pool, &ws, &b).await.expect("19 working agents leave room for one more");

    // The 20th, started deep in the chain (its session is linked before the
    // agent starts, so it holds the slot), fills the conversation for all.
    for from in [&lead, &a, &b] {
        let e = try_start(&pool, &ws, from).await.unwrap_err();
        assert!(e.contains("20 agents already work in this conversation (at most 20)"), "{e}");
    }

    // A stopped agent no longer counts.
    assert!(delegation::stop_link(&pool, &lead, &last).await);
    try_start(&pool, &ws, &lead).await.expect("a stopped agent frees its slot");
}
