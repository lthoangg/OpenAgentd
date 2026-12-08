//! Scan to add (spec 4.3.1) on a computer, end to end against the fake
//! cloud of `native/cloud/tests/fake_cloud`:
//!
//! 1. `POST /api/cloud/login` shows a scan code next to the browser way,
//!    to this computer's own callers only;
//! 2. a phone that approves scans it and adds the computer; the computer
//!    asks for the number (`confirming`) with the phone's number among
//!    three, and stores nothing until it is picked;
//! 3. a wrong pick makes it leave the account: back to guest with
//!    `wrong_number`, nothing stored;
//! 4. the right pick joins: `connected`, identity stored;
//! 5. the scan code never reaches the logs.

use crate::cloud_host;

use std::time::Duration;

use axum::http::StatusCode;
use cloud_host::{call, local, phone_with_account, wait_for, Logs, Server, LAN};
use openagentd_cloud::flows::{self, Candidates, Grant, Member};
use openagentd_cloud::keys::Roles;
use serde_json::json;

/// The phone scans `link`, waits for the computer's claim and adds it;
/// returns the number it shows and the computer's device id.
async fn phone_adds(phone: &mut Member, link: &str) -> (String, String) {
    let invite = flows::offer_scanned(phone, link).await.unwrap();
    let id = invite.scanned().unwrap().to_string();
    let mut candidate = None;
    for _ in 0..400 {
        if let Candidates::One(c) = flows::check_candidates(phone, &invite).await.unwrap() {
            candidate = Some(c);
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let c = candidate.expect("the computer claimed");
    let (_, number) = flows::add_scanned(phone, invite, &c.enrollment_id, Grant { signer: false, roles: Roles::BOTH }).await.unwrap();
    (number, id)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_phone_adds_this_computer_by_scanning_and_the_person_picks_the_number() {
    let logs = Logs::capture();
    let Server { temp: _temp, fake, base, app } = cloud_host::start().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let stored = || appv3_api::cloud::identity_store().path().exists();

    // 1. The sign-in step shows a scan code, to this computer only.
    let (s, _) = local(&app, "POST", "/api/cloud/number", Some(json!({ "number": "12" }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "no number is asked for yet");
    let (s, _) = local(&app, "POST", "/api/cloud/login", Some(json!({ "server": true, "client": true }))).await;
    assert_eq!(s, StatusCode::OK);
    let v = wait_for(&app, "the scan code", |v| v["state"] == "signing_in").await;
    let link = v["add_link"].as_str().expect("a scan code").to_string();
    assert!(link.starts_with("agentd://add?"), "{link}");
    assert!(v["url"].as_str().is_some(), "the browser way is still there");
    let (_, lan) = call(&app, "GET", "/api/cloud/status", None, LAN).await;
    assert!(lan.get("add_link").is_none(), "{lan}");

    // 2. The phone scans and adds it; the computer asks for the number.
    let (number, id) = phone_adds(&mut phone, &link).await;
    let v = wait_for(&app, "the number step", |v| v["state"] == "confirming").await;
    let choices: Vec<String> = v["choices"].as_array().unwrap().iter().map(|c| c.as_str().unwrap().to_string()).collect();
    assert_eq!(choices.iter().filter(|c| **c == number).count(), 1, "{choices:?} has {number}");
    assert!(!stored(), "nothing is stored before the pick");
    let (_, lan) = call(&app, "GET", "/api/cloud/status", None, LAN).await;
    assert!(lan.get("choices").is_none(), "{lan}");

    // 3. A wrong pick leaves the account.
    let wrong = choices.iter().find(|c| **c != number).unwrap().clone();
    let (s, v) = local(&app, "POST", "/api/cloud/number", Some(json!({ "number": wrong }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let v = wait_for(&app, "guest again", |v| v["state"] == "guest").await;
    assert_eq!(v["notice"], "wrong_number");
    assert!(!stored());
    assert!(!fake.account(&account).devices[&id].1, "the computer left");

    // Cancel on the number step also leaves, then a fresh sign-in works.
    local(&app, "POST", "/api/cloud/login", Some(json!({ "server": true, "client": true }))).await;
    let v = wait_for(&app, "a code to cancel", |v| v["state"] == "signing_in").await;
    let (_, cancelled_id) = phone_adds(&mut phone, v["add_link"].as_str().unwrap()).await;
    wait_for(&app, "the number step to cancel", |v| v["state"] == "confirming").await;
    local(&app, "POST", "/api/cloud/login/cancel", None).await;
    flows::settle_withdrawals(Duration::from_secs(5)).await;
    assert_eq!(local(&app, "GET", "/api/cloud/status", None).await.1["state"], "guest");
    assert!(!fake.account(&account).devices[&cancelled_id].1);
    assert!(!stored());

    // 4. Again, and this time the right pick joins.
    local(&app, "POST", "/api/cloud/login", Some(json!({ "server": true, "client": true }))).await;
    let v = wait_for(&app, "a new scan code", |v| v["state"] == "signing_in").await;
    let link2 = v["add_link"].as_str().unwrap().to_string();
    assert_ne!(link2, link, "a new code and secret");
    let (number, id) = phone_adds(&mut phone, &link2).await;
    wait_for(&app, "the number step", |v| v["state"] == "confirming").await;
    let (s, v) = local(&app, "POST", "/api/cloud/number", Some(json!({ "number": number }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    wait_for(&app, "connected", |v| v["state"] == "connected").await;
    assert!(stored());
    assert!(fake.account(&account).devices[&id].1, "in the account");
    let (s, _) = local(&app, "POST", "/api/cloud/number", Some(json!({ "number": number }))).await;
    assert_eq!(s, StatusCode::CONFLICT, "one answer only");

    // 5. The scan codes' secrets never reach the logs.
    let text = logs.text();
    for l in [&link, &link2] {
        let k = l.split("&k=").nth(1).unwrap();
        assert!(!text.contains(k), "the secret was logged");
    }
}
