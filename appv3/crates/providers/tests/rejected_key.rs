//! A stored key the provider refuses is marked in `credentials.yaml`, so the
//! app stops showing it as working; a limit, an outage or a permission is not
//! a refusal of the key, and an answer takes the mark away.

use appv3_core::credentials as store;
use appv3_providers::{build_provider, Kwargs};

mod common;
use common::{add, ask, fake_server, setup};

/// One question on the only stored key, `key`; whether it is marked after.
async fn rejected_after_asking_with(key: &str, base: &str) -> bool {
    store::update(|f| f.provider_mut("router9").clear()).unwrap();
    let id = add("Work", key, base);
    let p = tokio::task::spawn_blocking(|| build_provider(Some("router9:m"), Kwargs::new())).await.unwrap().unwrap();
    let _ = ask(&p).await;
    store::load().unwrap().find("router9", &id).unwrap().rejected
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_refused_key_is_marked_and_an_answer_clears_it() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let (base, _) = fake_server().await;
    for key in ["good", "limited", "narrow", "down"] {
        assert!(!rejected_after_asking_with(key, &base).await, "{key}");
    }
    assert!(rejected_after_asking_with("revoked", &base).await);

    // The provider takes a marked key again.
    store::update(|f| f.provider_mut("router9").clear()).unwrap();
    let id = add("Work", "good", &base);
    store::update(|f| f.find_mut("router9", &id).unwrap().rejected = true).unwrap();
    store::set_cooldown("router9", &id, store::now_s() + 600.0, "auth");
    let p = tokio::task::spawn_blocking(|| build_provider(Some("router9:m"), Kwargs::new())).await.unwrap().unwrap();
    assert_eq!(ask(&p).await.unwrap(), "good");
    assert!(!store::load().unwrap().find("router9", &id).unwrap().rejected);
    assert!(store::cooldown("router9", &id).is_none(), "it is ready again");
}

/// The answer to a request sent before the key was replaced says nothing
/// about the new one.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_late_refusal_of_the_old_key_leaves_the_new_one() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let id = add("Work", "old", "http://127.0.0.1:1/v1");
    let old = store::load().unwrap().find("router9", &id).unwrap().values.clone();
    store::update(|f| f.find_mut("router9", &id).unwrap().values.insert("ROUTER9_API_KEY".into(), "new".into())).unwrap();
    store::set_rejected("router9", &id, &old, true);
    assert!(!store::load().unwrap().find("router9", &id).unwrap().rejected);
}
