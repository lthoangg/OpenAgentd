//! A provider with several stored credentials: conversations take turns and
//! stay on their key, a quota failure moves one to the next, the backup
//! serves last, and edits to `credentials.yaml` take effect without
//! rebuilding the provider.

use appv3_core::credentials as store;
use appv3_providers::pool::{CREDENTIAL_HEADER, SESSION_KWARG};
use appv3_providers::{build_provider, Kwargs, LlmProvider};
use std::sync::Arc;

mod common;
use common::{add, ask, fake_server, setup};

async fn build() -> Arc<dyn LlmProvider> {
    tokio::task::spawn_blocking(|| build_provider(Some("router9:m"), Kwargs::new())).await.unwrap().unwrap()
}

/// A provider built for the conversation `root`, as a session's turn does.
async fn session(root: &str) -> Arc<dyn LlmProvider> {
    let p = build().await;
    p.bind_session(root);
    p
}

/// Each turn builds its provider anew, and a sub-agent has one of its own:
/// the conversation, not the provider, is what stays on a key.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn conversations_take_turns_and_stay_on_their_key() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let (base, _) = fake_server().await;
    for key in ["k1", "k2", "k3", "k4", "spare"] {
        add(key, key, &base);
    }
    let backup = store::update(|f| {
        let c = f.provider_mut("router9").last_mut().unwrap();
        c.backup = true;
        c.id.clone()
    })
    .unwrap();

    let mut used = vec![];
    for s in ["s1", "s2", "s3", "s4", "s5"] {
        used.push(ask(&session(s).await).await.unwrap());
    }
    assert_eq!(used, ["k1", "k2", "k3", "k4", "k1"]);
    assert_eq!(ask(&session("s2").await).await.unwrap(), "k2", "the next turn, and a sub-agent, stay on it");
    // Built for a conversation, its first member is already that one's: the
    // key next in turn is not built (its login not refreshed) for nothing.
    let kw = Kwargs::from_iter([(SESSION_KWARG.to_string(), serde_json::json!("s3"))]);
    let p = tokio::task::spawn_blocking(|| build_provider(Some("router9:m"), kw)).await.unwrap().unwrap();
    assert_eq!(p.served_credential().map(|(_, label)| label).as_deref(), Some("k3"));
    assert_eq!(ask(&p).await.unwrap(), "k3");
    let probe = build().await;
    assert_eq!([ask(&probe).await.unwrap(), ask(&probe).await.unwrap()], ["k2", "k2"], "a request outside a session takes no turn");
    assert_eq!(ask(&session("s6").await).await.unwrap(), "k2");

    // All four limited: the backup, until one of them is ready again.
    let ids: Vec<String> = store::snapshot().provider("router9").iter().map(|c| c.id.clone()).filter(|id| *id != backup).collect();
    for id in &ids {
        store::set_cooldown("router9", id, store::now_s() + 300.0, "quota");
    }
    let s1 = session("s1").await;
    assert_eq!(ask(&s1).await.unwrap(), "spare");
    store::clear_cooldown("router9", &ids[2]);
    assert_eq!(ask(&s1).await.unwrap(), "k3", "back in the rotation within the same turn");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quota_on_one_key_moves_the_conversation_to_the_next_and_it_stays() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let (base, keys) = fake_server().await;
    let personal = add("Personal", "limited", &base);
    add("Work", "work-key", &base);

    let p = session("s1").await;
    let err = ask(&p).await.unwrap_err();
    assert_eq!(err.status(), Some(429));
    assert_eq!(err.header(CREDENTIAL_HEADER), Some(personal.as_str()), "the error names the credential that served it");

    assert_eq!(p.rotate_credential(&err, "quota", 120.0).as_deref(), Some("Work"));
    assert_eq!(ask(&p).await.unwrap(), "work-key");
    assert_eq!(ask(&p).await.unwrap(), "work-key", "stays on the working key");
    assert_eq!(*keys.lock().unwrap(), ["limited", "work-key", "work-key"]);
    assert_eq!(store::cooldown("router9", &personal).map(|c| c.reason).as_deref(), Some("quota"));

    // With nothing else ready, there is nowhere to go.
    store::clear_cooldown("router9", &personal);
    let only = store::update(|f| {
        f.provider_mut("router9").retain(|c| c.label == "Personal");
        f.provider("router9")[0].id.clone()
    })
    .unwrap();
    let err = ask(&p).await.unwrap_err();
    assert_eq!(err.header(CREDENTIAL_HEADER), Some(only.as_str()), "a removed key stops serving at once");
    assert_eq!(p.rotate_credential(&err, "quota", 120.0), None);

    // A key added while the provider is live joins the pool.
    store::clear_cooldown("router9", &only);
    add("Backup", "backup-key", &base);
    let err = ask(&p).await.unwrap_err();
    assert_eq!(p.rotate_credential(&err, "quota", 120.0).as_deref(), Some("Backup"));
    assert_eq!(ask(&p).await.unwrap(), "backup-key");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_pooled_provider_passes_on_what_its_credentials_provider_says() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let (base, _) = fake_server().await;
    add("Personal", "key", &base);

    let p = build().await;
    assert!(p.reports_response_id());
    ask(&p).await.unwrap();
    assert!(p.reports_response_id(), "still, once it served a request");
}
