//! A computer that approves keeps the roster tidy, and brings an account
//! back with its recovery code, end to end against the fake cloud of
//! `native/cloud/tests/fake_cloud`:
//!
//! 1. a phone creates the account and keeps its recovery code; this server
//!    joins and is approved as a device that approves others;
//! 2. another device joins and leaves: within one contact this server, a
//!    signer, writes the roster without it (no prompt);
//! 3. the phone is "lost": this server signs out, and as a fresh computer
//!    recovers the account (`POST /api/cloud/recover`): a mistyped code is
//!    refused at once, another account's code ends in a notice with nothing
//!    changed, and the real one (typed as people type it) makes this
//!    computer the account's only device, one that approves, with the
//!    phone signed out and the status saying the account was recovered
//!    until `POST /api/cloud/recovered/ack`;
//! 4. recovering an account with no devices goes on to create it.

use crate::cloud_host;

use std::time::Duration;

use axum::http::StatusCode;
use cloud_host::fake_cloud::Fake;
use cloud_host::{add_by_invite, call, cloud, eventually, local, nudge, wait_for, Server, ACCOUNT_PAGES, FAST, LAN as REMOTE};
use openagentd_cloud::account_state::AccountProblem;
use openagentd_cloud::api::Cloud;
use openagentd_cloud::endpoints::Endpoints;
use openagentd_cloud::flows::{self, FlowError, GenesisDraft, Member};
use openagentd_cloud::keys::Roles;
use serde_json::json;

/// The devices the account's stored roster lists.
fn roster_ids(fake: &Fake, account: &str) -> Vec<String> {
    let r = openagentd_cloud::roster::parse(&fake.account(account).roster.expect("a roster")).unwrap();
    r.body.devices.iter().map(|d| d.id.clone()).collect()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_signer_drops_departed_devices_and_the_recovery_code_brings_the_account_back() {
    // Check in with the cloud every moment, not every minute.
    appv3_api::cloud::set_contact_every(Duration::from_millis(300));
    let Server { temp: _temp, fake, base, app } = cloud_host::start().await;

    // 1. The phone creates the account, keeping the recovery code it showed.
    let account = fake.new_account();
    let mut phone = Member::new(cloud(&base, Roles::CLIENT), None);
    let code = phone.cloud.device_code().await.unwrap();
    fake.approve(&code.user_code, &account);
    let session = flows::wait_for_session(&phone.cloud, &code, None).await.unwrap();
    assert!(matches!(flows::request_to_join(&mut phone, &session).await, Err(FlowError::EmptyAccount)));
    let draft = GenesisDraft::new();
    let recovery_code = draft.code.to_string();
    flows::genesis(&mut phone, &session, draft).await.unwrap();
    let phone_id = phone.cloud.device_id();

    // This server joins and the phone approves it as a device that approves.
    let (s, _) = local(&app, "POST", "/api/cloud/login", None).await;
    assert_eq!(s, StatusCode::OK);
    let v = wait_for(&app, "the user code", |v| v["state"] == "signing_in").await;
    fake.approve(v["user_code"].as_str().unwrap(), &account);
    wait_for(&app, "the join request", |v| v["state"] == "joining").await;
    let pending = eventually("the request", || async { phone.cloud.pending_list().await.unwrap().into_iter().next() }).await;
    let mut approval = flows::begin_approval(&mut phone, pending).await.unwrap();
    flows::await_reveal(&mut phone, &mut approval, FAST).await.unwrap();
    flows::confirm_approval(&mut phone, approval, flows::Grant { signer: true, roles: Roles::BOTH }).await.unwrap();
    let v = wait_for(&app, "online", |v| v["state"] == "connected" && v["relay"]["state"] == "online").await;
    assert_eq!(v["signer"], true);
    assert!(v.get("recovered").is_none(), "joining is not recovering: {v}");

    // 2. A device joins and leaves: this server, a signer, drops it within one contact.
    let other = add_by_invite(&mut phone, &base).await;
    let other_id = other.keys().unwrap().id();
    assert!(roster_ids(&fake, &account).contains(&other_id));
    Cloud::new(cloud_host::client(), Endpoints::custom(&base, ACCOUNT_PAGES), other.keys().unwrap(), other.account_id.clone()).leave().await.unwrap();
    let version = fake.account(&account).version;
    eventually("the roster without the device that left", || async {
        nudge(&fake, &account);
        (!roster_ids(&fake, &account).contains(&other_id)).then_some(())
    })
    .await;
    assert_eq!(fake.account(&account).version, version + 1, "one roster, written once");
    let ids = roster_ids(&fake, &account);
    assert!(ids.contains(&phone_id) && ids.len() == 2, "the others stay: {ids:?}");
    phone.sync().await.unwrap();
    assert!(phone.roster.as_ref().unwrap().body.device(&other_id).is_none(), "the phone reads the tidy roster");
    let (_, rows) = local(&app, "GET", "/api/cloud/devices", None).await;
    assert_eq!(rows.as_array().unwrap().len(), 2, "{rows}");
    wait_for(&app, "online after the write", |v| v["state"] == "connected").await;

    // 3. The phone is lost. This server signs out and recovers as a fresh computer.
    let (_, v) = local(&app, "POST", "/api/cloud/logout", None).await;
    assert_eq!((v["state"].as_str(), v["notice"].as_str()), (Some("guest"), Some("signed_out")));
    let recover = |code: &str| {
        let app = app.clone();
        let body = json!({ "code": code });
        async move { local(&app, "POST", "/api/cloud/recover", Some(body)).await }
    };
    // A mistyped code is refused before any sign-in.
    let (s, v) = recover("ABCD-EFGH").await;
    assert_eq!((s, v["detail"].as_str()), (StatusCode::BAD_REQUEST, Some("That is not a recovery code. Check it and type it again.")));
    assert_eq!(local(&app, "GET", "/api/cloud/status", None).await.1["state"], "guest");
    let (s, _) = call(&app, "POST", "/api/cloud/recover", Some(json!({ "code": recovery_code })), REMOTE).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "only this computer recovers the account");
    let (s, _) = local(&app, "POST", "/api/cloud/recover", Some(json!({ "code": recovery_code, "server": false, "client": false }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "a device needs a role");

    // Another account's code: a notice, nothing changed.
    let version = fake.account(&account).version;
    let (s, v) = recover(&GenesisDraft::new().code).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let v = if v["state"] == "signing_in" { v } else { wait_for(&app, "the user code", |v| v["state"] == "signing_in").await };
    assert_eq!(v["recovering"], true);
    assert!(v.get("add_link").is_none(), "no scan code when recovering: {v}");
    assert_eq!(call(&app, "GET", "/api/cloud/status", None, REMOTE).await.1, json!({ "state": "signing_in", "fingerprint": v["fingerprint"] }), "another device sees no code");
    fake.approve(v["user_code"].as_str().unwrap(), &account);
    let v = wait_for(&app, "the wrong code's notice", |v| v["state"] == "guest").await;
    assert_eq!(v["notice"], "wrong_recovery_code");
    assert_eq!(fake.account(&account).version, version, "nothing was written");

    // The real code, typed as people type it.
    let typed = format!("  {}  ", recovery_code.to_lowercase().replace('-', " "));
    let (s, v) = recover(&typed).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let v = if v["state"] == "signing_in" { v } else { wait_for(&app, "the user code", |v| v["state"] == "signing_in").await };
    assert_eq!(v["recovering"], true);
    fake.approve(v["user_code"].as_str().unwrap(), &account);
    let v = wait_for(&app, "connected", |v| v["state"] == "connected" && v["relay"]["state"] == "online").await;
    assert_eq!((v["signer"].as_bool(), v["server"].as_bool(), v["client"].as_bool(), v["recovered"].as_bool()), (Some(true), Some(true), Some(true), Some(true)), "{v}");
    assert_eq!(fake.account(&account).version, version + 1);
    let (s, _) = call(&app, "POST", "/api/cloud/recovered/ack", None, REMOTE).await;
    assert_eq!(s, StatusCode::FORBIDDEN);
    assert_eq!(local(&app, "GET", "/api/cloud/status", None).await.1["recovered"], true, "still shown until acknowledged");
    let (s, v) = local(&app, "POST", "/api/cloud/recovered/ack", None).await;
    assert_eq!(s, StatusCode::OK);
    assert!(v["state"] == "connected" && v.get("recovered").is_none(), "{v}");

    // The phone is out; this computer is the account's only device and approves.
    assert!(matches!(phone.sync().await, Err(FlowError::Problem(AccountProblem::Revoked))));
    let (_, rows) = local(&app, "GET", "/api/cloud/devices", None).await;
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert_eq!((rows[0]["me"].as_bool(), rows[0]["signer"].as_bool()), (Some(true), Some(true)));
    let host_id = rows[0]["device_id"].as_str().unwrap().to_string();
    assert_eq!(roster_ids(&fake, &account), vec![host_id.clone()]);
    // It names itself in the account once it is in.
    let (_, name) = local(&app, "GET", "/api/server/name", None).await;
    eventually("the computer's name in the account", || async {
        nudge(&fake, &account);
        (fake.account(&account).names.get(&host_id).map(String::as_str) == name["name"].as_str()).then_some(())
    })
    .await;

    // 4. An account with no devices: recovering goes on to create it.
    local(&app, "POST", "/api/cloud/logout", None).await;
    let empty = fake.new_account();
    let (s, v) = recover(&GenesisDraft::new().code).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let v = if v["state"] == "signing_in" { v } else { wait_for(&app, "the user code", |v| v["state"] == "signing_in").await };
    fake.approve(v["user_code"].as_str().unwrap(), &empty);
    let v = wait_for(&app, "the recovery step", |v| v["state"] == "recovery").await;
    assert!(v["code"].is_string() && v["check"].is_array(), "{v}");
    let (_, v) = local(&app, "POST", "/api/cloud/login/cancel", None).await;
    assert_eq!(v["state"], "guest");
}
