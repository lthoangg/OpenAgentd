//! A provider with several stored credentials: requests stick to one key,
//! a quota failure moves the provider to the next, and edits to
//! `credentials.yaml` take effect without rebuilding the provider.

use appv3_core::credentials as store;
use appv3_providers::pool::CREDENTIAL_HEADER;
use appv3_providers::{build_provider, Kwargs};

mod common;
use common::{add, ask, fake_server, setup};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quota_on_one_key_moves_the_provider_to_the_next_and_it_sticks() {
    let root = tempfile::tempdir().unwrap();
    setup(root.path());
    let (base, keys) = fake_server().await;
    let personal = add("Personal", "limited", &base);
    add("Work", "work-key", &base);

    let p = tokio::task::spawn_blocking(|| build_provider(Some("router9:m"), Kwargs::new())).await.unwrap().unwrap();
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

    let p = tokio::task::spawn_blocking(|| build_provider(Some("router9:m"), Kwargs::new())).await.unwrap().unwrap();
    assert!(p.reports_response_id());
    ask(&p).await.unwrap();
    assert!(p.reports_response_id(), "still, once it served a request");
}
