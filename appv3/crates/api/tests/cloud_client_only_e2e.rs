//! A computer that signs in with only "Use as client" runs no connector
//! (spec 3.4): it is connected, its relay state is `off`, and no session
//! reaches it. Against the fake cloud of `native/cloud/tests/fake_cloud`.

use crate::cloud_host;

use std::time::Duration;

use axum::http::StatusCode;
use cloud_host::{cloud, local, wait_for, Server, FAST};
use openagentd_cloud::flows::{self, Member};
use openagentd_cloud::keys::Roles;
use openagentd_cloud::relay::{self, Join};
use serde_json::json;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_client_only_computer_runs_no_connector() {
    let Server { temp: _temp, fake, base, app } = cloud_host::start().await;

    // A phone creates the account.
    let account = fake.new_account();
    let mut phone = Member::new(cloud(&base, Roles::CLIENT), None);
    let code = phone.cloud.device_code().await.unwrap();
    fake.approve(&code.user_code, &account);
    let session = flows::wait_for_session(&phone.cloud, &code, None).await.unwrap();
    flows::genesis(&mut phone, &session, flows::GenesisDraft::new()).await.unwrap();

    // This computer signs in as a client only; the phone approves it.
    let (s, _) = local(&app, "POST", "/api/cloud/login", Some(json!({ "server": false, "client": true }))).await;
    assert_eq!(s, StatusCode::OK);
    let v = wait_for(&app, "the user code", |v| v["state"] == "signing_in").await;
    fake.approve(v["user_code"].as_str().unwrap(), &account);
    wait_for(&app, "the join request", |v| v["state"] == "joining").await;
    let pending = phone.cloud.pending_list().await.unwrap().remove(0);
    let mut approval = flows::begin_approval(&mut phone, pending).await.unwrap();
    let shown = flows::await_reveal(&mut phone, &mut approval, FAST).await.unwrap();
    assert_eq!(shown.roles, Roles::CLIENT);
    flows::confirm_approval(&mut phone, approval, flows::Grant { signer: true, roles: Roles::CLIENT }).await.unwrap();
    let v = wait_for(&app, "connected without a connector", |v| v["state"] == "connected" && v["relay"]["state"] == "off").await;
    assert_eq!((v["server"].as_bool(), v["client"].as_bool(), v["signer"].as_bool()), (Some(false), Some(true), Some(true)));

    // Nothing reaches it through the relay: it has no presence, and the
    // phone does not list it as a computer.
    let me = phone.roster.as_ref().unwrap().body.devices.iter().find(|d| d.id != phone.cloud.device_id()).unwrap().clone();
    assert!(!me.server);
    assert_eq!(phone.roster.as_ref().unwrap().body.servers().count(), 0);
    tokio::time::sleep(Duration::from_millis(500)).await;
    let r = relay::connect(&phone.cloud, &cloud_host::http1(), &me.id, &me.box_key(), Join::default()).await;
    assert!(r.is_err(), "no connector answers");
    phone.cloud.leave().await.ok();
}
