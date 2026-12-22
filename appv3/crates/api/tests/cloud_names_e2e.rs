//! Device names and departed devices on a host, end to end against the fake
//! cloud of `native/cloud/tests/fake_cloud`:
//!
//! 1. a phone creates the account; this server joins as a member (the
//!    phone approves it);
//! 2. a computer that joins names itself in the account (its cloud name is
//!    empty, so the contact pushes its server name);
//! 3. a rename made in the account reaches the computer's server name, and
//!    one made here (`PUT /api/server/name`) reaches the account;
//! 4. another device joins and leaves: the device list hides it and shows
//!    the names;
//! 5. `POST /api/cloud/devices/name`: a member cannot rename another
//!    device (403, in words); renaming this computer names it in both
//!    places, and clearing it gives it the host name again.

use crate::cloud_host;

use std::collections::HashMap;
use std::time::Duration;

use axum::http::StatusCode;
use cloud_host::{add_by_invite, call, cloud, eventually, local, nudge, wait_for, Server, ACCOUNT_PAGES, FAST};
use openagentd_cloud::api::Cloud;
use openagentd_cloud::endpoints::Endpoints;
use openagentd_cloud::flows::{self, GenesisDraft, Member};
use openagentd_cloud::keys::Roles;
use serde_json::{json, Value};

/// The names the account keeps, by device id.
async fn names_in_account(phone: &Member) -> HashMap<String, Option<String>> {
    phone.cloud.devices().await.unwrap().into_iter().map(|d| (d.device_id, d.name)).collect()
}

/// The name of this server, and whether someone chose it.
async fn server_name(app: &axum::Router) -> (String, bool) {
    let (s, v) = local(app, "GET", "/api/server/name", None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    (v["name"].as_str().unwrap_or_default().to_string(), v["custom"].as_bool().unwrap())
}

fn stored_identity() -> openagentd_cloud::store::Identity {
    openagentd_cloud::store::load(&appv3_api::cloud::identity_store()).unwrap().expect("an identity")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn names_follow_the_account_and_departed_devices_are_hidden() {
    // Check in with the cloud every moment, not every minute.
    appv3_api::cloud::set_contact_every(Duration::from_millis(300));
    let Server { temp: _temp, fake, base, app } = cloud_host::start().await;
    let (hostname, custom) = server_name(&app).await;
    assert!(!hostname.is_empty() && !custom, "a host name to start with");

    // 1. The phone creates the account; this server joins as a member.
    let account = fake.new_account();
    let mut phone = Member::new(cloud(&base, Roles::CLIENT), None);
    let code = phone.cloud.device_code().await.unwrap();
    fake.approve(&code.user_code, &account);
    let session = flows::wait_for_session(&phone.cloud, &code, None).await.unwrap();
    assert!(matches!(flows::request_to_join(&mut phone, &session).await, Err(flows::FlowError::EmptyAccount)));
    flows::genesis(&mut phone, &session, GenesisDraft::new()).await.unwrap();
    let phone_id = phone.cloud.device_id();
    phone.cloud.set_device_name(&phone_id, Some("Hoang's iPhone")).await.unwrap();

    let (s, _) = local(&app, "POST", "/api/cloud/login", None).await;
    assert_eq!(s, StatusCode::OK);
    let v = wait_for(&app, "the user code", |v| v["state"] == "signing_in").await;
    assert!(v.get("recovering").is_none(), "a plain sign-in is not a recovery: {v}");
    fake.approve(v["user_code"].as_str().unwrap(), &account);
    wait_for(&app, "the join request", |v| v["state"] == "joining").await;
    let pending = eventually("the request", || async { phone.cloud.pending_list().await.unwrap().into_iter().next() }).await;
    let mut approval = flows::begin_approval(&mut phone, pending).await.unwrap();
    flows::await_reveal(&mut phone, &mut approval, FAST).await.unwrap();
    flows::confirm_approval(&mut phone, approval, flows::Grant { signer: false, roles: Roles::BOTH }).await.unwrap();
    let v = wait_for(&app, "online", |v| v["state"] == "connected" && v["relay"]["state"] == "online").await;
    assert_eq!(v["signer"], false, "a member");
    let (_, rows) = local(&app, "GET", "/api/cloud/devices", None).await;
    let host_id = rows.as_array().unwrap().iter().find(|d| d["me"] == true).unwrap()["device_id"].as_str().unwrap().to_string();

    // 2. A computer that joined names itself: the account had no name for it.
    let named = eventually("the computer's own name in the account", || async {
        nudge(&fake, &account);
        names_in_account(&phone).await[&host_id].clone()
    })
    .await;
    assert_eq!(named, hostname);
    // The push lands in the account just before it is remembered here.
    eventually("what both agree on is remembered", || async { (stored_identity().name_synced.as_deref() == Some(hostname.as_str())).then_some(()) }).await;

    // 3. A rename in the account reaches this computer, and one here reaches the account.
    phone.cloud.set_device_name(&host_id, Some("Work Mac")).await.unwrap();
    // The name is taken first and remembered as agreed right after: wait for both.
    eventually("the account's name here", || async {
        nudge(&fake, &account);
        (server_name(&app).await == ("Work Mac".to_string(), true) && stored_identity().name_synced.as_deref() == Some("Work Mac")).then_some(())
    })
    .await;
    let (s, v) = local(&app, "PUT", "/api/server/name", Some(json!({ "name": "Studio B" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    eventually("the new server name in the account", || async { (names_in_account(&phone).await[&host_id].as_deref() == Some("Studio B")).then_some(()) }).await;
    eventually("what both agree on", || async { (stored_identity().name_synced.as_deref() == Some("Studio B")).then_some(()) }).await;
    // Back to the name the account gave, for the next steps.
    phone.cloud.set_device_name(&host_id, Some("Work Mac")).await.unwrap();
    eventually("the account's name here again", || async {
        nudge(&fake, &account);
        (server_name(&app).await.0 == "Work Mac").then_some(())
    })
    .await;

    // 4. Another device joins and leaves: the list hides it and shows names.
    let other = add_by_invite(&mut phone, &base).await;
    let other_id = other.keys().unwrap().id();
    let (_, rows) = local(&app, "GET", "/api/cloud/devices", None).await;
    assert!(rows.as_array().unwrap().iter().any(|d| d["device_id"] == other_id.as_str()), "{rows}");
    Cloud::new(cloud_host::client(), Endpoints::custom(&base, ACCOUNT_PAGES), other.keys().unwrap(), other.account_id.clone()).leave().await.unwrap();
    let (s, rows) = local(&app, "GET", "/api/cloud/devices", None).await;
    assert_eq!(s, StatusCode::OK, "{rows}");
    let rows = rows.as_array().unwrap();
    assert!(!rows.iter().any(|d| d["device_id"] == other_id.as_str()), "a device that left is not listed: {rows:?}");
    let name_of = |id: &str| rows.iter().find(|d| d["device_id"] == id).map(|d| d["name"].clone());
    assert_eq!(name_of(&phone_id), Some(json!("Hoang's iPhone")));
    assert_eq!(name_of(&host_id), Some(json!("Work Mac")));
    // A member writes no roster, so it is still listed there.
    let r = openagentd_cloud::roster::parse(&fake.account(&account).roster.unwrap()).unwrap();
    assert!(r.body.device(&other_id).is_some(), "only a device that approves drops it");

    // 5. Renaming through the route.
    let rename = |id: &str, name: Value| {
        let app = app.clone();
        let id = id.to_string();
        async move { local(&app, "POST", "/api/cloud/devices/name", Some(json!({ "device_id": id, "name": name }))).await }
    };
    let (s, v) = rename(&phone_id, json!("Mine now")).await;
    assert_eq!((s, v["detail"].as_str()), (StatusCode::FORBIDDEN, Some("Only a device that approves others can rename this device.")));
    assert_eq!(names_in_account(&phone).await[&phone_id].as_deref(), Some("Hoang's iPhone"), "nothing changed");
    let (s, _) = rename("not a device id", json!("x")).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&app, "POST", "/api/cloud/devices/name", Some(json!({ "device_id": host_id, "name": "x" })), "192.168.1.20:5000").await;
    assert_eq!(s, StatusCode::FORBIDDEN, "only this computer renames");
    let version = fake.account(&account).version;
    let (s, v) = rename(&host_id, json!("  Desk\n  Mac ")).await;
    assert_eq!((s, v.clone()), (StatusCode::OK, json!({ "device_id": host_id, "name": "Desk Mac" })));
    assert_eq!(fake.account(&account).version, version, "no roster was written");
    assert_eq!(server_name(&app).await, ("Desk Mac".to_string(), true), "the server name follows");
    assert_eq!(names_in_account(&phone).await[&host_id].as_deref(), Some("Desk Mac"));
    assert_eq!(stored_identity().name_synced.as_deref(), Some("Desk Mac"));
    // Clearing it gives the computer its host name back, here and then in the account.
    let (s, v) = rename(&host_id, Value::Null).await;
    assert_eq!((s, v), (StatusCode::OK, json!({ "device_id": host_id, "name": null })));
    assert_eq!(server_name(&app).await, (hostname.clone(), false));
    eventually("the host name in the account", || async {
        nudge(&fake, &account);
        (names_in_account(&phone).await[&host_id].as_deref() == Some(hostname.as_str())).then_some(())
    })
    .await;
    let (s, v) = rename(&host_id, json!(" ")).await;
    assert_eq!((s, v["name"].clone()), (StatusCode::OK, Value::Null), "an empty name clears it too");
    phone.cloud.leave().await.ok();
}
