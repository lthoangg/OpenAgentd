//! A computer is the account's first device and approves the others, end
//! to end against the fake cloud of `native/cloud/tests/fake_cloud`:
//!
//! 1. this server signs in on an empty account (`POST /api/cloud/login`
//!    with both roles), shows the recovery code to this computer only, and
//!    creates the account once two groups are typed back
//!    (`POST /api/cloud/recovery`);
//! 2. a phone signs in; the server lists it as pending with the roles it
//!    asked for, both screens show the same code, a confirm that adds a role
//!    is refused, and the confirm with the asked roles adds it as a signer;
//! 3. the phone (a client) reaches the server through the relay;
//! 4. a server-only device joins the same way and cannot open a session to
//!    the server; then the server removes it (`POST /api/cloud/devices/remove`).
//!
//! Confirming and removing need the desktop app's proof
//! (`X-Agentd-Approval`); the test installs a key as the app would and
//! checks that every other proof, or none, is refused with nothing written.

use crate::cloud_host;

use axum::http::StatusCode;
use cloud_host::fake_cloud::Fake;
use cloud_host::{approve_proof, call, call_with, cloud, eventually, local, wait_for, Server, FAST, LAN, LOCAL};
use openagentd_cloud::api::Cloud;
use openagentd_cloud::approval::{self, Action};
use openagentd_cloud::flows::{self, Member};
use openagentd_cloud::keys::Roles;
use openagentd_cloud::recovery;
use openagentd_cloud::relay::{self, Join, RelayError};
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// The key the desktop app would hand its server.
const KEY: [u8; approval::KEY_LEN] = [42; approval::KEY_LEN];

/// A local call carrying `proof`.
async fn proved(app: &axum::Router, uri: &str, body: Value, proof: Option<String>) -> (StatusCode, Value) {
    call_with(app, "POST", uri, Some(body), LOCAL, proof).await
}

/// Signs `c` in and posts its request to join; returns it with the request.
async fn ask_to_join(fake: &Fake, c: Cloud, account: &str) -> (Member, flows::JoinRequest) {
    let code = c.device_code().await.unwrap();
    fake.approve(&code.user_code, account);
    let session = flows::wait_for_session(&c, &code, None).await.unwrap();
    let mut m = Member::new(c, None);
    let req = flows::request_to_join(&mut m, &session).await.unwrap();
    (m, req)
}

/// The server's row for the request `id`, once it lists it.
async fn listed(app: &axum::Router, id: &str) -> Value {
    eventually("the request is listed", || async {
        let (s, rows) = local(app, "GET", "/api/cloud/pending", None).await;
        assert_eq!(s, StatusCode::OK, "{rows}");
        rows.as_array().unwrap().iter().find(|r| r["enrollment_id"] == id).cloned()
    })
    .await
}

/// The server approves `m` through its routes with `grant`; `m` waits.
async fn approve_on_server(app: &axum::Router, m: &mut Member, req: &flows::JoinRequest, grant: Value) -> Value {
    let row = listed(app, &req.enrollment_id).await;
    let begin = tokio::spawn({
        let app = app.clone();
        let id = req.enrollment_id.clone();
        async move { local(&app, "POST", "/api/cloud/approve/begin", Some(json!({ "enrollment_id": id }))).await }
    });
    let joined = flows::await_signer(m, req, FAST).await.unwrap();
    let (s, view) = begin.await.unwrap();
    assert_eq!(s, StatusCode::OK, "{view}");
    assert_eq!(view["code"].as_str().unwrap(), joined.code, "both screens show the same code");
    assert_eq!((view["server"].clone(), view["client"].clone()), (row["server"].clone(), row["client"].clone()));
    let mut body = grant;
    body["enrollment_id"] = json!(req.enrollment_id);
    let confirm = tokio::spawn({
        let app = app.clone();
        async move {
            let proof = approve_proof(&KEY, &body);
            proved(&app, "/api/cloud/approve/confirm", body, Some(proof)).await
        }
    });
    let added = flows::await_added(m, joined, req, FAST).await.unwrap();
    let (s, v) = confirm.await.unwrap();
    assert_eq!(s, StatusCode::OK, "{v}");
    assert!(added.body.device(&m.cloud.device_id()).is_some());
    row
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_computer_creates_the_account_and_approves_the_others() {
    let Server { temp: _temp, fake, base, app } = cloud_host::start().await;
    // A server the desktop app did not start has no key: nothing it is sent proves an approval.
    appv3_api::cloud::approval::clear_key();
    let anything = json!({ "enrollment_id": "enr_0123456789abcdef", "signer": false, "server": false, "client": true });
    let (s, v) = proved(&app, "/api/cloud/approve/confirm", anything.clone(), Some(approve_proof(&KEY, &anything))).await;
    assert_eq!((s, v["detail"].as_str()), (StatusCode::FORBIDDEN, Some(appv3_api::cloud::approval::APPROVE_ELSEWHERE)));
    appv3_api::cloud::approval::install_key(zeroize::Zeroizing::new(KEY));

    // 1. This server signs in first, on an empty account.
    let account = fake.new_account();
    let (s, _) = local(&app, "POST", "/api/cloud/login", Some(json!({ "server": false, "client": false }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "a device needs a role");
    let (s, _) = local(&app, "POST", "/api/cloud/login", Some(json!({ "server": true, "client": true }))).await;
    assert_eq!(s, StatusCode::OK);
    let v = wait_for(&app, "the user code", |v| v["state"] == "signing_in").await;
    assert!(v.get("return_url").is_none(), "only the desktop app's browser is known to be on this computer");
    let (s, _) = local(&app, "POST", "/api/cloud/login/cancel", None).await;
    assert_eq!(s, StatusCode::OK);
    // The desktop app opens the browser here: signing in there is enough.
    let (s, _) = local(&app, "POST", "/api/cloud/login", Some(json!({ "server": true, "client": true, "back": true }))).await;
    assert_eq!(s, StatusCode::OK);
    let v = wait_for(&app, "the user code", |v| v["state"] == "signing_in").await;
    let (page, port) = v["return_url"].as_str().unwrap().rsplit_once("&back=").unwrap();
    assert_eq!(page, v["url"].as_str().unwrap());
    let (_, remote) = call(&app, "GET", "/api/cloud/status", None, LAN).await;
    assert!(remote.get("return_url").is_none(), "{remote}");
    let pass = fake.hand_back(v["user_code"].as_str().unwrap(), &account);
    let mut browser = tokio::net::TcpStream::connect(format!("127.0.0.1:{port}")).await.unwrap();
    browser.write_all(format!("GET /signed-in?pass={pass} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes()).await.unwrap();
    let mut answer = String::new();
    browser.read_to_string(&mut answer).await.unwrap();
    assert!(answer.contains("Go back to OpenAgentd"));
    let v = wait_for(&app, "the recovery step", |v| v["state"] == "recovery").await;
    let code = v["code"].as_str().unwrap().to_string();
    let check: Vec<usize> = v["check"].as_array().unwrap().iter().map(|n| n.as_u64().unwrap() as usize).collect();
    // Another device asking this server never sees the code.
    let (_, remote) = call(&app, "GET", "/api/cloud/status", None, LAN).await;
    assert_eq!(remote, json!({ "state": "recovery" }));
    let (s, _) = local(&app, "POST", "/api/cloud/recovery", Some(json!({ "first": "AAAA", "second": "BBBB" }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "wrong groups keep the step open");
    let group = |n: usize| recovery::group(&code, n).unwrap().to_string();
    let (s, v) = local(&app, "POST", "/api/cloud/recovery", Some(json!({ "first": group(check[0]), "second": group(check[1]) }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let v = wait_for(&app, "online", |v| v["state"] == "connected" && v["relay"]["state"] == "online").await;
    assert_eq!((v["signer"].as_bool(), v["server"].as_bool(), v["client"].as_bool()), (Some(true), Some(true), Some(true)));
    assert_eq!(fake.account(&account).version, 1);

    // With presence open and nothing waiting, the page asking again and
    // again does not reach the cloud.
    let signed = || fake.0.lock().unwrap().signed_requests;
    local(&app, "GET", "/api/cloud/pending", None).await;
    let before = signed();
    for _ in 0..20 {
        assert_eq!(local(&app, "GET", "/api/cloud/pending", None).await, (StatusCode::OK, json!([])));
    }
    assert!(signed() - before <= 2, "{} signed requests for 20 asks", signed() - before);

    // 2. A phone signs in; the cloud says so, and this server approves it.
    let (mut phone, req) = ask_to_join(&fake, cloud(&base, Roles::CLIENT), &account).await;
    let (s, rows) = call(&app, "GET", "/api/cloud/pending", None, LAN).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "only this computer sees requests: {rows}");
    let row = listed(&app, &req.enrollment_id).await;
    assert_eq!((row["server"].as_bool(), row["client"].as_bool()), (Some(false), Some(true)));
    let begin = tokio::spawn({
        let app = app.clone();
        let id = req.enrollment_id.clone();
        async move { local(&app, "POST", "/api/cloud/approve/begin", Some(json!({ "enrollment_id": id }))).await }
    });
    let joined = flows::await_signer(&mut phone, &req, FAST).await.unwrap();
    let (_, view) = begin.await.unwrap();
    assert_eq!(view["code"].as_str().unwrap(), joined.code);
    // The approver cannot add a role the phone did not ask for, even with the app's proof.
    let more = json!({ "enrollment_id": req.enrollment_id, "signer": true, "server": true, "client": true });
    let (s, v) = proved(&app, "/api/cloud/approve/confirm", more.clone(), Some(approve_proof(&KEY, &more))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    assert_eq!(fake.account(&account).version, 1, "nothing was written");
    let asked = json!({ "enrollment_id": req.enrollment_id, "signer": true, "server": false, "client": true });
    // A loopback caller without the app's proof (an agent's shell, say) cannot approve.
    let other_enrollment = approve_proof(&KEY, &json!({ "enrollment_id": "enr_0123456789abcdef", "signer": true, "server": false, "client": true }));
    let other_roles = approve_proof(&KEY, &json!({ "enrollment_id": req.enrollment_id, "signer": false, "server": false, "client": true }));
    let other_action = approval::proof(&KEY, Action::Remove, &req.enrollment_id);
    let other_key = approve_proof(&[1; approval::KEY_LEN], &asked);
    for (why, proof) in [
        ("no proof", None),
        ("garbage", Some("not-a-proof".to_string())),
        ("another enrollment", Some(other_enrollment)),
        ("other roles", Some(other_roles)),
        ("another action", Some(other_action)),
        ("another key", Some(other_key)),
    ] {
        let (s, v) = proved(&app, "/api/cloud/approve/confirm", asked.clone(), proof).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{why}: {v}");
        assert_eq!(v["detail"].as_str(), Some(appv3_api::cloud::approval::APPROVE_ELSEWHERE), "{why}");
    }
    assert_eq!(fake.account(&account).version, 1, "nothing was written");
    let confirm = tokio::spawn({
        let app = app.clone();
        async move {
            let proof = approve_proof(&KEY, &asked);
            proved(&app, "/api/cloud/approve/confirm", asked, Some(proof)).await
        }
    });
    flows::await_added(&mut phone, joined, &req, FAST).await.unwrap();
    assert_eq!(confirm.await.unwrap().0, StatusCode::OK);
    assert!(phone.is_signer() && phone.is_client() && !phone.is_server());
    let (_, devices) = local(&app, "GET", "/api/cloud/devices", None).await;
    let devices = devices.as_array().unwrap().clone();
    assert_eq!(devices.len(), 2);
    let mine = devices.iter().find(|d| d["me"] == true).unwrap();
    assert_eq!((mine["signer"].as_bool(), mine["server"].as_bool()), (Some(true), Some(true)));

    // Approved: no longer listed, at once.
    assert_eq!(local(&app, "GET", "/api/cloud/pending", None).await.1, json!([]));

    // Signed calls one after another cost the nonce fetches of at most one:
    // each answer brings the nonce the next call signs with.
    let counts = || {
        let f = fake.0.lock().unwrap();
        (f.signed_requests, f.nonce_fetches)
    };
    let (before, nonces) = counts();
    for _ in 0..5 {
        let (s, _) = local(&app, "POST", "/api/cloud/approve/reject", Some(json!({ "enrollment_id": "enr_0123456789abcdef" }))).await;
        assert_eq!(s, StatusCode::OK);
    }
    let (asked, fetched) = (counts().0 - before, counts().1 - nonces);
    assert!(asked >= 5 && fetched <= 2, "{asked} signed requests, {fetched} nonce fetches");

    // 3. The phone reaches this server through the relay.
    let server_id = mine["device_id"].as_str().unwrap().to_string();
    let hosts: Vec<_> = phone.roster.as_ref().unwrap().body.servers().map(|d| d.id.clone()).collect();
    assert_eq!(hosts, vec![server_id.clone()], "the phone lists only servers");
    let host_box = phone.box_of(&server_id).unwrap();
    let tunnel = relay::connect(&phone.cloud, &cloud_host::http1(), &server_id, &host_box, Join::default()).await;
    assert!(tunnel.is_ok(), "{:?}", tunnel.err());

    // 4. A server-only device joins, and cannot open sessions here.
    let (mut ci, req) = ask_to_join(&fake, cloud(&base, Roles::SERVER), &account).await;
    approve_on_server(&app, &mut ci, &req, json!({ "signer": false, "server": true, "client": false })).await;
    assert!(ci.is_server() && !ci.is_client());
    let r = relay::connect(&ci.cloud, &cloud_host::http1(), &server_id, &host_box, Join::default()).await;
    assert!(matches!(r, Err(RelayError::Handshake) | Err(RelayError::Closed(4002))), "{:?}", r.err());
    let ci_id = ci.cloud.device_id();
    // 4b. Letting it approve too needs the app's proof for exactly that device.
    let version = fake.account(&account).version;
    let promote_proof = approval::proof(&KEY, Action::Promote, &ci_id);
    let for_remove = approval::proof(&KEY, Action::Remove, &ci_id);
    let for_other = approval::proof(&KEY, Action::Promote, &server_id);
    for (why, proof) in [("no proof", None), ("a remove proof", Some(for_remove)), ("another device", Some(for_other))] {
        let (s, v) = proved(&app, "/api/cloud/devices/approver", json!({ "device_id": ci_id }), proof).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{why}: {v}");
        assert_eq!(v["detail"].as_str(), Some(appv3_api::cloud::approval::PROMOTE_ELSEWHERE), "{why}");
    }
    let (s, _) = call_with(&app, "POST", "/api/cloud/devices/approver", Some(json!({ "device_id": ci_id })), LAN, Some(promote_proof.clone())).await;
    assert_eq!(s, StatusCode::FORBIDDEN, "only this computer, proof or not");
    ci.sync().await.unwrap();
    assert!(!ci.is_signer() && fake.account(&account).version == version, "nothing was written");
    let (s, v) = proved(&app, "/api/cloud/devices/approver", json!({ "device_id": ci_id }), Some(promote_proof)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    ci.sync().await.unwrap();
    assert!(ci.is_signer() && ci.is_server() && !ci.is_client(), "a signer now, roles unchanged");
    assert_eq!(fake.account(&account).version, version + 1);
    let (s, _) = proved(&app, "/api/cloud/devices/approver", json!({ "device_id": "not a device id" }), Some(approval::proof(&KEY, Action::Promote, "not a device id"))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    // A device id the account does not have: a stable code, and plain words.
    let gone = "AAAAAAAAAAAAAAAAAAAAAA";
    let (s, v) = proved(&app, "/api/cloud/devices/approver", json!({ "device_id": gone }), Some(approval::proof(&KEY, Action::Promote, gone))).await;
    assert_eq!(s, StatusCode::CONFLICT, "{v}");
    assert_eq!(v["detail"]["code"], "device_not_in_account");
    assert_eq!(v["detail"]["message"], "That device is no longer in your account.");
    let version = fake.account(&account).version;
    let approve_mac = approval::proof(&KEY, Action::Approve { signer: false, server: false, client: false }, &ci_id);
    let other_device = approval::proof(&KEY, Action::Remove, &server_id);
    for (why, proof) in [("no proof", None), ("an approve proof", Some(approve_mac)), ("another device", Some(other_device))] {
        let (s, v) = proved(&app, "/api/cloud/devices/remove", json!({ "device_id": ci_id }), proof).await;
        assert_eq!(s, StatusCode::FORBIDDEN, "{why}: {v}");
        assert_eq!(v["detail"].as_str(), Some(appv3_api::cloud::approval::REMOVE_ELSEWHERE), "{why}");
    }
    assert_eq!(fake.account(&account).version, version, "nothing was written");
    let (s, v) = proved(&app, "/api/cloud/devices/remove", json!({ "device_id": ci_id }), Some(approval::proof(&KEY, Action::Remove, &ci_id))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, devices) = local(&app, "GET", "/api/cloud/devices", None).await;
    assert_eq!(s, StatusCode::OK, "{devices}");
    assert_eq!(devices.as_array().unwrap().len(), 2);
    phone.cloud.leave().await.ok();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn cancelling_while_the_account_is_created_leaves_this_computer_signed_out() {
    let Server { temp: _temp, fake, app, .. } = cloud_host::start().await;
    let account = fake.new_account();
    let (seen, release) = (std::sync::Arc::new(tokio::sync::Notify::new()), std::sync::Arc::new(tokio::sync::Notify::new()));
    fake.0.lock().unwrap().genesis_barrier = Some((seen.clone(), release.clone()));

    let (s, _) = local(&app, "POST", "/api/cloud/login", Some(json!({ "server": true, "client": true }))).await;
    assert_eq!(s, StatusCode::OK);
    let v = wait_for(&app, "the user code", |v| v["state"] == "signing_in").await;
    fake.approve(v["user_code"].as_str().unwrap(), &account);
    let v = wait_for(&app, "the recovery step", |v| v["state"] == "recovery").await;
    let code = v["code"].as_str().unwrap().to_string();
    let check: Vec<usize> = v["check"].as_array().unwrap().iter().map(|n| n.as_u64().unwrap() as usize).collect();
    let group = |n: usize| recovery::group(&code, n).unwrap().to_string();

    let typed = tokio::spawn({
        let app = app.clone();
        let body = json!({ "first": group(check[0]), "second": group(check[1]) });
        async move { local(&app, "POST", "/api/cloud/recovery", Some(body)).await }
    });
    seen.notified().await;
    let (s, v) = local(&app, "POST", "/api/cloud/login/cancel", None).await;
    assert_eq!((s, v["state"].as_str()), (StatusCode::OK, Some("guest")), "{v}");
    release.notify_one();

    let (s, _) = typed.await.unwrap();
    assert_eq!(s, StatusCode::CONFLICT, "the cancelled step is not completed");
    let (_, v) = local(&app, "GET", "/api/cloud/status", None).await;
    assert_eq!(v["state"], "guest", "a cancel is final: {v}");
    assert!(!appv3_api::cloud::identity_store().path().exists(), "no identity is kept");
}
