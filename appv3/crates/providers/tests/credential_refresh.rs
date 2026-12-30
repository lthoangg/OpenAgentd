//! A pooled provider owns one built member per stored credential and keeps
//! it only while the stored values match: a key rewritten in
//! `credentials.yaml` (an edit, or a refresh writing new tokens) is used on
//! the next request, without rebuilding the provider. Synthetic keys only.

use appv3_core::credentials as store;
use appv3_providers::{build_provider, oauth::TokenSlot, Kwargs};
use serde_json::json;

mod common;
use common::{add, ask, fake_server, setup};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_rewritten_key_serves_the_next_request_without_rebuilding_the_provider() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let (base, keys) = fake_server().await;
    let work = add("Work", "synthetic-old", &base);

    let p = tokio::task::spawn_blocking(|| build_provider(Some("router9:m"), Kwargs::new())).await.unwrap().unwrap();
    assert_eq!(ask(&p).await.unwrap(), "synthetic-old");
    assert_eq!(ask(&p).await.unwrap(), "synthetic-old", "an unchanged credential keeps its member");
    assert_eq!(p.served_credential(), Some((work.clone(), "Work".to_string())));

    store::update(|f| {
        let c = f.provider_mut("router9").iter_mut().find(|c| c.id == work).unwrap();
        c.values.insert("ROUTER9_API_KEY".into(), "synthetic-new".into());
    })
    .unwrap();
    assert_eq!(ask(&p).await.unwrap(), "synthetic-new", "the member built from the old key was replaced");
    assert_eq!(*keys.lock().unwrap(), ["synthetic-old", "synthetic-old", "synthetic-new"]);
    assert_eq!(p.served_credential().map(|(id, _)| id), Some(work), "the same stored credential still owns the requests");
}

/// Another process (the CLI beside the server) may refresh a sign-in first:
/// the rejection of the old refresh token leaves what it stored.
#[test]
fn a_rejected_refresh_removes_the_sign_in_it_spent_and_no_newer_one() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let mut slot = TokenSlot::new_account("grok");
    slot.save(json!({"access_token": "synthetic-a2", "refresh_token": "synthetic-r2", "expires_at": 1.0}), None).unwrap();

    let newer = slot.revoke_spent("synthetic-r1").expect("the newer sign-in is returned");
    assert_eq!(newer["refresh_token"], "synthetic-r2");
    assert_eq!(slot.load(), Some(newer), "and stays");

    assert!(slot.revoke_spent("synthetic-r2").is_none());
    assert!(slot.load().is_none(), "a revoked sign-in is removed");
    assert!(slot.exists(), "the account stays in the list, to reconnect");
}
