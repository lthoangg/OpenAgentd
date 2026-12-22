//! Every account transition of the plan's state machine, against the fake
//! cloud in `fake_cloud/`.

mod fake_cloud;

use std::time::Duration;

use fake_cloud::accounts::{cloud, FAST};
use fake_cloud::{CodeStatus, Fake};
use openagentd_cloud::account_state::AccountProblem;
use openagentd_cloud::api::Cloud;
use openagentd_cloud::endpoints::Endpoints;
use openagentd_cloud::flows::{self, FlowError, GenesisDraft, Member, Pace};
use openagentd_cloud::keys::{DeviceKeys, Roles};
use openagentd_cloud::roster::{self, Body, Device};
use openagentd_cloud::signed_in::{Passes, SCHEME};
use openagentd_cloud::{letter, recovery};
use serde_json::json;

/// Signs in a device: the person approves its code for `account`.
async fn sign_in(fake: &Fake, c: &Cloud, account: &str) -> flows::Session {
    let code = c.device_code().await.unwrap();
    // The URL comes from the pinned host, never from the response.
    assert_eq!(code.url, format!("https://account.openagentd.dev/device?code={}", code.user_code));
    assert_eq!(code.fingerprint, c.keys.fingerprint());
    fake.approve(&code.user_code, account);
    flows::wait_for_session(c, &code, None).await.unwrap()
}

/// A phone that created `account`.
async fn phone_with_account(fake: &Fake, base: &str) -> (Member, String) {
    let account = fake.new_account();
    let mut phone = cloud(base);
    phone.roles = Roles::CLIENT;
    let session = sign_in(fake, &phone, &account).await;
    let mut member = Member::new(phone, None);
    // An empty account: joining is refused and the session stays unspent.
    assert!(matches!(flows::request_to_join(&mut member, &session).await, Err(FlowError::EmptyAccount)));
    let draft = GenesisDraft::new();
    let (g1, g2) = draft.check_groups();
    assert!(g1 < g2 && g2 <= recovery::GROUPS);
    assert!(recovery::group_matches(&draft.code, g1, recovery::group(&draft.code, g1).unwrap()));
    let r = flows::genesis(&mut member, &session, draft).await.unwrap();
    assert_eq!(r.version(), 1);
    assert!(member.is_signer());
    assert_eq!(member.me().unwrap().roles(), Roles::CLIENT, "genesis keeps the roles it chose");
    (member, account)
}

/// A server that joined through the phone; returns both codes it saw.
async fn join(fake: &Fake, base: &str, phone: &mut Member, account: &str) -> Member {
    let mut server = cloud(base);
    server.roles = Roles::SERVER;
    let session = sign_in(fake, &server, account).await;
    let mut server = Member::new(server, None);
    let req = flows::request_to_join(&mut server, &session).await.unwrap();
    let pending = phone.cloud.pending_list().await.unwrap();
    assert_eq!(pending.len(), 1);
    let mut approval = flows::begin_approval(phone, pending[0].clone()).await.unwrap();
    let join_code = flows::await_signer(&mut server, &req, FAST).await.unwrap();
    let shown = flows::await_reveal(phone, &mut approval, FAST).await.unwrap();
    assert_eq!(shown.code, join_code.code, "both screens show the same code");
    assert_eq!(shown.fingerprint, server.cloud.keys.fingerprint());
    assert_eq!(shown.roles, Roles::SERVER, "the approver sees the roles it asked for");
    let grant = flows::Grant { signer: false, roles: Roles::SERVER };
    let (added, ours) = tokio::join!(flows::confirm_approval(phone, approval, grant), flows::await_added(&mut server, join_code, &req, FAST));
    assert_eq!(added.unwrap().version(), ours.unwrap().version());
    assert!(!server.is_signer());
    assert!(server.is_server() && !server.is_client());
    server
}

/// Signs `c` in and takes it as far as both codes, approved by `signer`.
async fn ask(fake: &Fake, signer: &mut Member, c: Cloud, account: &str) -> (Member, flows::JoinRequest, flows::JoinCode, flows::Approval) {
    let session = sign_in(fake, &c, account).await;
    let mut n = Member::new(c, None);
    let req = flows::request_to_join(&mut n, &session).await.unwrap();
    let pending = signer.cloud.pending_list().await.unwrap().into_iter().find(|p| p.enrollment_id == req.enrollment_id).unwrap();
    let mut approval = flows::begin_approval(signer, pending).await.unwrap();
    let jc = flows::await_signer(&mut n, &req, FAST).await.unwrap();
    let shown = flows::await_reveal(signer, &mut approval, FAST).await.unwrap();
    assert_eq!(shown.code, jc.code);
    (n, req, jc, approval)
}

#[tokio::test]
async fn a_computer_signs_in_first_and_approves_a_phone() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let account = fake.new_account();
    let mut mac = cloud(&base);
    mac.roles = Roles::BOTH;
    let session = sign_in(&fake, &mac, &account).await;
    let mut mac = Member::new(mac, None);
    assert!(matches!(flows::request_to_join(&mut mac, &session).await, Err(FlowError::EmptyAccount)));
    flows::genesis(&mut mac, &session, GenesisDraft::new()).await.unwrap();
    assert!(mac.is_signer() && mac.is_server() && mac.is_client());
    let mut phone = cloud(&base);
    phone.roles = Roles::CLIENT;
    let (mut phone, req, jc, approval) = ask(&fake, &mut mac, phone, &account).await;
    assert_eq!(approval.requested(), Roles::CLIENT);
    let grant = flows::Grant { signer: true, roles: Roles::CLIENT };
    let (a, b) = tokio::join!(flows::confirm_approval(&mut mac, approval, grant), flows::await_added(&mut phone, jc, &req, FAST));
    assert_eq!(a.unwrap().blob, b.unwrap().blob);
    assert!(phone.is_signer() && phone.is_client() && !phone.is_server());
    // The Mac hosts sessions for the phone; the phone is no host.
    assert_eq!(mac.controller_box(&phone.cloud.device_id()), Some(phone.cloud.keys.r#box.public()));
    let hosts: Vec<_> = phone.roster.as_ref().unwrap().body.servers().map(|d| d.id.clone()).collect();
    assert_eq!(hosts, vec![mac.cloud.device_id()]);
}

#[tokio::test]
async fn the_approver_cannot_add_a_role() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    for roles in [Roles::BOTH, Roles::CLIENT, Roles { server: false, client: false }] {
        let mut box_ = cloud(&base);
        box_.roles = Roles::SERVER;
        let (_n, _req, _jc, approval) = ask(&fake, &mut phone, box_, &account).await;
        let r = flows::confirm_approval(&mut phone, approval, flows::Grant { signer: false, roles }).await;
        assert!(matches!(r, Err(FlowError::Roles)), "{roles:?}: {r:?}");
    }
    assert_eq!(fake.account(&account).version, 1, "nothing was written");
    // A signer that writes the roster itself is refused by the cloud too.
    let mut box_ = cloud(&base);
    box_.roles = Roles::SERVER;
    let (n, _req, _jc, _approval) = ask(&fake, &mut phone, box_, &account).await;
    let mut devices = phone.roster.as_ref().unwrap().body.devices.clone();
    devices.push(Device::of(&n.cloud.keys, false, Roles::BOTH));
    match phone.write(devices).await {
        Err(FlowError::Api(e)) => assert!(e.is("invalid_roster"), "{e:?}"),
        other => panic!("expected invalid_roster, got {other:?}"),
    }
}

#[tokio::test]
async fn the_approver_may_turn_a_role_off() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let mut mac = cloud(&base);
    mac.roles = Roles::BOTH;
    let (mut mac, req, jc, approval) = ask(&fake, &mut phone, mac, &account).await;
    let grant = flows::Grant { signer: true, roles: Roles::SERVER };
    let (a, b) = tokio::join!(flows::confirm_approval(&mut phone, approval, grant), flows::await_added(&mut mac, jc, &req, FAST));
    a.unwrap();
    b.unwrap();
    assert!(mac.is_server() && !mac.is_client() && mac.is_signer());
}

#[tokio::test]
async fn a_cloud_that_raises_the_requested_roles_is_caught_by_the_commitment() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let mut server = cloud(&base);
    server.roles = Roles::SERVER;
    let session = sign_in(&fake, &server, &account).await;
    let mut server = Member::new(server, None);
    let req = flows::request_to_join(&mut server, &session).await.unwrap();
    fake.0.lock().unwrap().tamper_pending = Some(fake_cloud::tamper_raise_roles);
    let pending = phone.cloud.pending_list().await.unwrap();
    let mut approval = flows::begin_approval(&mut phone, pending[0].clone()).await.unwrap();
    assert_eq!(approval.requested(), Roles::BOTH, "the tampered request");
    let _ = flows::await_signer(&mut server, &req, FAST).await.unwrap();
    let result = flows::await_reveal(&mut phone, &mut approval, FAST).await;
    assert!(matches!(result, Err(FlowError::CommitMismatch)), "{result:?}");
}

#[tokio::test]
async fn genesis_then_a_server_joins_with_the_six_digit_code() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let server = join(&fake, &base, &mut phone, &account).await;
    let stored = fake.account(&account);
    assert_eq!(stored.version, 2);
    assert!(stored.devices[&server.cloud.device_id()].1, "the server is active");
    // Kinds are labels the cloud passes along (pending and device list).
    let kinds: Vec<_> = phone.cloud.devices().await.unwrap().into_iter().map(|d| (d.device_id, d.kind)).collect();
    assert!(kinds.contains(&(server.cloud.device_id(), openagentd_cloud::api::this_kind().map(String::from))), "{kinds:?}");
    // Both hold the same verified roster.
    assert_eq!(phone.roster.as_ref().unwrap().blob, server.roster.as_ref().unwrap().blob);
    assert_eq!(server.box_of(&phone.cloud.device_id()), Some(phone.cloud.keys.r#box.public()));
}

#[tokio::test]
async fn a_cloud_that_swaps_the_joining_keys_is_caught_by_the_commitment() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let server = cloud(&base);
    let session = sign_in(&fake, &server, &account).await;
    let mut server = Member::new(server, None);
    let req = flows::request_to_join(&mut server, &session).await.unwrap();
    fake.0.lock().unwrap().tamper_pending = Some(fake_cloud::tamper_swap_pubs);
    let pending = phone.cloud.pending_list().await.unwrap();
    let mut approval = flows::begin_approval(&mut phone, pending[0].clone()).await.unwrap();
    let _ = flows::await_signer(&mut server, &req, FAST).await.unwrap();
    let result = flows::await_reveal(&mut phone, &mut approval, FAST).await;
    assert!(matches!(result, Err(FlowError::CommitMismatch)), "{result:?}");
    assert!(fake.account(&account).pending.is_empty(), "the request was cancelled");
}

#[tokio::test]
async fn a_rejected_request_ends_the_join() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let server = cloud(&base);
    let session = sign_in(&fake, &server, &account).await;
    let mut server = Member::new(server, None);
    let req = flows::request_to_join(&mut server, &session).await.unwrap();
    let pending = phone.cloud.pending_list().await.unwrap();
    let mut approval = flows::begin_approval(&mut phone, pending[0].clone()).await.unwrap();
    let join_code = flows::await_signer(&mut server, &req, FAST).await.unwrap();
    flows::await_reveal(&mut phone, &mut approval, FAST).await.unwrap();
    flows::reject_approval(&phone, approval).await.unwrap();
    let ended = flows::await_added(&mut server, join_code, &req, FAST).await;
    assert!(matches!(ended, Err(FlowError::JoinEnded)), "{ended:?}");
}

#[tokio::test]
async fn denied_and_expired_codes() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let c = cloud(&base);
    let code = c.device_code().await.unwrap();
    fake.set_code(&code.user_code, CodeStatus::Denied);
    assert!(matches!(flows::wait_for_session(&c, &code, None).await, Err(FlowError::Denied)));
    // A waiting account cannot approve: the code just expires.
    let code = c.device_code().await.unwrap();
    fake.set_code(&code.user_code, CodeStatus::Expired);
    assert!(matches!(flows::wait_for_session(&c, &code, None).await, Err(FlowError::Expired)));
}

/// The browser at `target` on the app's listener.
async fn browse(port: u16, target: &str) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    s.write_all(format!("GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").as_bytes()).await.unwrap();
    let mut page = Vec::new();
    s.read_to_end(&mut page).await.unwrap();
}

#[tokio::test]
async fn the_browser_brings_the_sign_in_back_without_an_approval() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let account = fake.new_account();
    let c = cloud(&base);
    let mut code = c.device_code().await.unwrap();
    // A poll interval no one waits out: only the pass can end this early.
    code.interval = 60;
    let (port, back) = Passes::listen().await.unwrap();
    let waiting = async { flows::wait_for_session(&c, &code, Some(back)).await };
    let browser = async {
        // A page that guesses changes nothing, and a failed try is repeated.
        browse(port, &format!("/signed-in?pass={}", "A".repeat(43))).await;
        let pass = fake.hand_back(&code.user_code, &account);
        browse(port, &format!("/signed-in?pass={pass}")).await;
    };
    let (session, ()) = tokio::time::timeout(Duration::from_secs(10), async { tokio::join!(waiting, browser) }).await.expect("the pass is presented at once");
    assert_eq!(session.unwrap().account_id, account);
}

#[tokio::test]
async fn a_phone_window_brings_the_sign_in_back() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let account = fake.new_account();
    let c = cloud(&base);
    let mut code = c.device_code().await.unwrap();
    code.interval = 60;
    let (window, back) = Passes::handed();
    let pass = fake.hand_back(&code.user_code, &account);
    assert!(window.bring(&format!("{SCHEME}://signed-in?pass={pass}")));
    let session = tokio::time::timeout(Duration::from_secs(10), flows::wait_for_session(&c, &code, Some(back))).await.expect("the pass is presented at once");
    assert_eq!(session.unwrap().account_id, account);
}

#[tokio::test]
async fn a_pass_outlives_a_server_error() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let account = fake.new_account();
    let c = cloud(&base);
    let code = c.device_code().await.unwrap();
    let (port, back) = Passes::listen().await.unwrap();
    let pass = fake.hand_back(&code.user_code, &account);
    fake.0.lock().unwrap().token_failures.extend([(503, "unknown", None), (503, "unknown", None)]);
    let target = format!("/signed-in?pass={pass}");
    let (session, ()) = tokio::join!(flows::wait_for_session(&c, &code, Some(back)), browse(port, &target));
    assert_eq!(session.unwrap().account_id, account);
}

#[tokio::test]
async fn a_code_can_still_be_approved_while_the_app_listens() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let account = fake.new_account();
    let c = cloud(&base);
    let code = c.device_code().await.unwrap();
    let (_port, back) = Passes::listen().await.unwrap();
    fake.approve(&code.user_code, &account);
    assert_eq!(flows::wait_for_session(&c, &code, Some(back)).await.unwrap().account_id, account);
}

#[tokio::test]
async fn the_code_poll_rides_out_rate_limits_and_server_errors() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let account = fake.new_account();
    let c = cloud(&base);
    let code = c.device_code().await.unwrap();
    fake.approve(&code.user_code, &account);
    fake.0.lock().unwrap().token_failures.extend([(429, "rate_limited", Some(2)), (503, "unknown", None), (502, "unknown", None)]);
    let started = std::time::Instant::now();
    let session = flows::wait_for_session(&c, &code, None).await.unwrap();
    assert_eq!(session.account_id, account);
    // Retry-After (2 s) is longer than the 1 s interval: it was honoured.
    assert!(started.elapsed() >= Duration::from_secs(4), "{:?}", started.elapsed());
    assert!(fake.0.lock().unwrap().token_failures.is_empty());
}

#[tokio::test]
async fn the_code_poll_still_stops_on_a_refusal_that_will_not_change() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let c = cloud(&base);
    let code = c.device_code().await.unwrap();
    fake.0.lock().unwrap().token_failures.push_back((401, "invalid_client", None));
    match flows::wait_for_session(&c, &code, None).await {
        Err(FlowError::Api(e)) => assert!(e.is("invalid_client"), "{e:?}"),
        other => panic!("expected invalid_client, got {other:?}"),
    }
}

/// A joining device whose request no signer answers within `pace`.
async fn abandoned_join(fake: &Fake, base: &str, account: &str, pace: Pace) -> Result<roster::Roster, FlowError> {
    let mut c = cloud(base);
    c.roles = Roles::SERVER;
    let session = sign_in(fake, &c, account).await;
    let mut n = Member::new(c, None);
    flows::join_with_code(&mut n, &session, pace, |_| {}).await
}

#[tokio::test]
async fn a_failed_join_cancels_its_request_so_joins_never_lock_up() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    fake.0.lock().unwrap().pending_cap = Some(3);
    let nobody_answers = Pace { every: Duration::from_millis(20), timeout: Duration::from_millis(100) };
    // Four joins nobody approves: each times out and withdraws its request.
    for _ in 0..4 {
        let r = abandoned_join(&fake, &base, &account, nobody_answers).await;
        assert!(matches!(r, Err(FlowError::TimedOut)), "{r:?}");
        assert!(fake.account(&account).pending.is_empty(), "the request was cancelled");
    }
    // The next one still gets in.
    let mut c = cloud(&base);
    c.roles = Roles::SERVER;
    let session = sign_in(&fake, &c, &account).await;
    let mut n = Member::new(c, None);
    let mut steps = Vec::new();
    let joining = flows::join_with_code(&mut n, &session, FAST, |s| {
        steps.push(match s {
            flows::JoinStep::Requested => "requested".to_string(),
            flows::JoinStep::Code(c) => c.to_string(),
        })
    });
    let approving = async {
        let pending = loop {
            if let Some(p) = phone.cloud.pending_list().await.unwrap().pop() {
                break p;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        };
        let mut approval = flows::begin_approval(&mut phone, pending).await.unwrap();
        let shown = flows::await_reveal(&mut phone, &mut approval, FAST).await.unwrap();
        flows::confirm_approval(&mut phone, approval, flows::Grant { signer: false, roles: Roles::SERVER }).await.unwrap();
        shown.code
    };
    let (joined, code) = tokio::join!(joining, approving);
    joined.unwrap();
    assert!(n.is_server());
    assert_eq!(steps, vec!["requested".to_string(), code]);
}

#[tokio::test]
async fn a_join_dropped_midway_cancels_its_request() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, account) = phone_with_account(&fake, &base).await;
    let task = {
        let (fake, base, account) = (fake.clone(), base.clone(), account.clone());
        tokio::spawn(async move { abandoned_join(&fake, &base, &account, FAST).await })
    };
    while fake.account(&account).pending.is_empty() {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    // The person closes the sheet: the task is aborted mid-wait.
    task.abort();
    let _ = task.await;
    flows::settle_withdrawals(Duration::from_secs(5)).await;
    assert!(fake.account(&account).pending.is_empty(), "the request was cancelled");
}

#[tokio::test]
async fn a_full_account_says_why() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, account) = phone_with_account(&fake, &base).await;
    fake.0.lock().unwrap().pending_cap = Some(0);
    let mut c = cloud(&base);
    c.roles = Roles::SERVER;
    let session = sign_in(&fake, &c, &account).await;
    let mut n = Member::new(c, None);
    match flows::join_with_code(&mut n, &session, FAST, |_| {}).await {
        Err(FlowError::Api(e)) => assert_eq!(e.refusal(), Some(openagentd_cloud::api::Refusal::TooManyPending)),
        other => panic!("expected too_many_pending, got {other:?}"),
    }
}

#[tokio::test]
async fn account_problems_map_to_states() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let cases = [
        ((403, json!({"error": "account_closing", "deletes_at": 1_900_000_000_000u64})), AccountProblem::Closing { deletes_at: Some(1_900_000_000_000) }),
        ((403, json!({"error": "account_unavailable"})), AccountProblem::Unavailable),
        ((410, json!({"error": "account_deleted"})), AccountProblem::Deleted),
    ];
    for (answer, expected) in cases {
        fake.set_problem(&account, Some(answer));
        match phone.sync().await {
            Err(FlowError::Problem(p)) => assert_eq!(p, expected),
            other => panic!("expected {expected:?}, got {other:?}"),
        }
    }
    // Keep account: everything works again with the same keys and roster.
    fake.set_problem(&account, None);
    assert!(phone.sync().await.is_ok());
}

#[tokio::test]
async fn a_removed_device_learns_it_and_the_phone_can_remove() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let mut server = join(&fake, &base, &mut phone, &account).await;
    let r = phone.remove(&server.cloud.device_id()).await.unwrap();
    assert_eq!(r.version(), 3);
    // Its next signed request gets `403 device_revoked`: terminal, and
    // never retried as a stale nonce (one request, not two).
    let before = fake.0.lock().unwrap().signed_requests;
    match server.sync().await {
        Err(FlowError::Problem(p)) => assert_eq!(p, AccountProblem::Revoked),
        other => panic!("expected Revoked, got {other:?}"),
    }
    assert_eq!(fake.0.lock().unwrap().signed_requests - before, 1, "device_revoked is not retried");
    // Even while the account is locked, removal wins.
    fake.set_problem(&account, Some((403, json!({"error": "account_unavailable"}))));
    let e = server.cloud.devices().await.unwrap_err();
    assert_eq!((e.status, e.problem()), (403, Some(AccountProblem::Revoked)));
    fake.set_problem(&account, None);
    assert!(!fake.account(&account).devices[&server.cloud.device_id()].1);
}

#[tokio::test]
async fn only_the_removed_key_learns_of_removal() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let server = join(&fake, &base, &mut phone, &account).await;
    phone.remove(&server.cloud.device_id()).await.unwrap();
    // Any other key gets 401 and no account problem: only the key the
    // removed device registered with is told `device_revoked`.
    let impostor = Cloud::new(reqwest::Client::new(), Endpoints::custom(&base, "https://account.openagentd.dev"), DeviceKeys::generate(), Some(account.clone()));
    let e = impostor.devices().await.unwrap_err();
    assert_eq!((e.status, e.problem()), (401, None));
}

#[tokio::test]
async fn a_forged_roster_is_refused() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    // The cloud adds its own device, signed by a key the roster does not trust.
    let intruder = DeviceKeys::generate();
    let known = phone.roster.clone().unwrap();
    let forged = roster::sign(&known.next_body(vec![Device::of(&phone.cloud.keys, true, Roles::CLIENT), Device::of(&intruder, true, Roles::BOTH)]), &intruder.id(), &intruder.sign);
    fake.force_roster(&account, forged.blob, 2);
    assert!(matches!(phone.sync().await, Err(FlowError::Roster(roster::Rule::UntrustedSigner))));
    assert_eq!(phone.roster.as_ref().unwrap().version(), 1, "K is unchanged");
    let _ = Body::genesis;
}

#[tokio::test]
async fn sign_out_leaves_and_the_last_signer_is_told() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let server = join(&fake, &base, &mut phone, &account).await;
    server.cloud.leave().await.unwrap();
    assert!(!fake.account(&account).devices[&server.cloud.device_id()].1);
    // A device that left is told the same way as a removed one.
    assert_eq!(server.cloud.devices().await.unwrap_err().problem(), Some(AccountProblem::Revoked));
    let last = phone.cloud.leave().await.unwrap_err();
    assert!(last.is("last_signer"));
}

#[tokio::test]
async fn letters_through_the_mailbox_open_only_with_the_roster_key() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let server = join(&fake, &base, &mut phone, &account).await;
    let to = phone.cloud.device_id();
    let ctx = letter::Context { account_id: &account, sender_id: &server.cloud.device_id(), recipient_id: &to, kind: letter::Kind::Done };
    let text = letter::Text { v: 1, title: "Done".into(), body: "Tests pass.".into(), session: Some("s1".into()), at: 1, ask: None };
    let sealed = letter::seal(&server.cloud.keys.r#box, &server.box_of(&to).unwrap(), &ctx, &text).unwrap();
    server.cloud.send_letter(&to, letter::Kind::Done, &sealed, Some("s1")).await.unwrap();
    let got = phone.cloud.letters().await.unwrap();
    assert_eq!(got.len(), 1);
    let sender_box = phone.box_of(&got[0].from).unwrap();
    let opened = letter::open(&phone.cloud.keys.r#box, &sender_box, &ctx, &fake_cloud::decoded(&got[0].sealed)).unwrap();
    assert_eq!(opened, text);
}

#[tokio::test]
async fn credentials_never_show_in_debug_output() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let account = fake.new_account();
    let c = cloud(&base);
    let code = c.device_code().await.unwrap();
    fake.approve(&code.user_code, &account);
    let session = flows::wait_for_session(&c, &code, None).await.unwrap();
    let shown = format!("{code:?} {session:?} {c:?}");
    assert!(!shown.contains(code.device_code.expose()));
    assert!(!shown.contains(session.session.expose()));
    assert!(!shown.contains("e1."));
    let draft = GenesisDraft::new();
    assert!(!format!("{draft:?}").contains(draft.code.as_str()));
}

#[tokio::test]
async fn a_signing_key_kept_apart_is_needed_to_write() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account) = phone_with_account(&fake, &base).await;
    let server = join(&fake, &base, &mut phone, &account).await;
    // The phone's signing key is locked away (behind Face ID): a stand-in
    // key signs nothing the roster rules accept, so nothing is sent.
    let stand_in = openagentd_cloud::keys::Ed25519::from_seed(openagentd_cloud::keys::Seed::random());
    let real = phone.set_sign_key(stand_in);
    let refused = phone.remove(&server.cloud.device_id()).await;
    assert!(matches!(refused, Err(FlowError::Roster(_))), "{refused:?}");
    assert_eq!(fake.account(&account).version, 2, "nothing was written");
    // Unlocked: the write goes through.
    phone.set_sign_key(real);
    assert_eq!(phone.remove(&server.cloud.device_id()).await.unwrap().version(), 3);
}

/// A phone that created `account`, and the recovery code it showed.
async fn phone_with_code(fake: &Fake, base: &str) -> (Member, String, String) {
    let account = fake.new_account();
    let mut phone = cloud(base);
    phone.roles = Roles::CLIENT;
    let session = sign_in(fake, &phone, &account).await;
    let mut member = Member::new(phone, None);
    let draft = GenesisDraft::new();
    let code = draft.code.to_string();
    flows::genesis(&mut member, &session, draft).await.unwrap();
    (member, account, code)
}

#[tokio::test]
async fn the_recovery_code_brings_back_an_account_whose_only_approver_is_lost() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account, code) = phone_with_code(&fake, &base).await;
    let server = join(&fake, &base, &mut phone, &account).await;
    // The phone is lost. A new computer signs in and types the code
    // (spaced and lower case, as people type it).
    let mut laptop = cloud(&base);
    laptop.roles = Roles::BOTH;
    let session = sign_in(&fake, &laptop, &account).await;
    let mut laptop = Member::new(laptop, None);
    let typed = code.to_lowercase().replace('-', " ");
    let r = flows::recover(&mut laptop, &session, &typed).await.unwrap();
    assert_eq!(r.by, roster::RECOVERY);
    assert_eq!(r.body.devices.len(), 1, "every other device is out");
    assert!(laptop.is_signer() && laptop.is_server() && laptop.is_client());
    // It approves from now on: it writes the roster with its own key.
    let devices = laptop.cloud.devices().await.unwrap();
    let lost = devices.iter().find(|d| d.device_id == phone.cloud.device_id()).unwrap();
    assert!(lost.departed(), "the lost phone is revoked");
    assert!(devices.iter().find(|d| d.device_id == server.cloud.device_id()).unwrap().departed());
    assert!(matches!(phone.sync().await, Err(FlowError::Problem(AccountProblem::Revoked))));
    // The code still works for the next recovery: the key cannot change.
    let other = cloud(&base);
    let session = sign_in(&fake, &other, &account).await;
    let mut other = Member::new(other, None);
    flows::recover(&mut other, &session, &code).await.unwrap();
}

#[tokio::test]
async fn a_wrong_recovery_code_changes_nothing_and_keeps_the_session() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account, _) = phone_with_code(&fake, &base).await;
    let laptop = cloud(&base);
    let session = sign_in(&fake, &laptop, &account).await;
    let mut laptop = Member::new(laptop, None);
    // Not a code at all, and another account's code.
    assert!(matches!(flows::recover(&mut laptop, &session, "ABCD").await, Err(FlowError::WrongRecoveryCode)));
    let stranger = GenesisDraft::new().code.to_string();
    assert!(matches!(flows::recover(&mut laptop, &session, &stranger).await, Err(FlowError::WrongRecoveryCode)));
    assert_eq!(fake.account(&account).version, 1, "nothing was written");
    phone.sync().await.unwrap();
    // The session is unspent: the device can still ask to join.
    flows::request_to_join(&mut laptop, &session).await.unwrap();
}

#[tokio::test]
async fn recovering_an_empty_account_leaves_the_session_for_genesis() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let account = fake.new_account();
    let c = cloud(&base);
    let session = sign_in(&fake, &c, &account).await;
    let mut m = Member::new(c, None);
    let code = GenesisDraft::new().code.to_string();
    assert!(matches!(flows::recover(&mut m, &session, &code).await, Err(FlowError::EmptyAccount)));
    flows::genesis(&mut m, &session, GenesisDraft::new()).await.unwrap();
}

#[tokio::test]
async fn names_live_in_the_account_and_only_a_signer_names_another_device() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account, _) = phone_with_code(&fake, &base).await;
    let server = join(&fake, &base, &mut phone, &account).await;
    // A device names itself; a signer names any device.
    assert_eq!(server.cloud.set_device_name(&server.cloud.device_id(), Some("  studio ")).await.unwrap().as_deref(), Some("studio"));
    phone.cloud.set_device_name(&phone.cloud.device_id(), Some("Hoang's iPhone")).await.unwrap();
    let e = server.cloud.set_device_name(&phone.cloud.device_id(), Some("x")).await.unwrap_err();
    assert!(e.is("not_signer"), "{e:?}");
    phone.cloud.set_device_name(&server.cloud.device_id(), Some("Work Mac")).await.unwrap();
    let names: std::collections::HashMap<String, Option<String>> = server.cloud.devices().await.unwrap().into_iter().map(|d| (d.device_id, d.name)).collect();
    assert_eq!(names[&server.cloud.device_id()].as_deref(), Some("Work Mac"));
    assert_eq!(names[&phone.cloud.device_id()].as_deref(), Some("Hoang's iPhone"));
    // Clearing it.
    assert_eq!(phone.cloud.set_device_name(&server.cloud.device_id(), None).await.unwrap(), None);
    assert!(phone.cloud.set_device_name("not a device id", Some("x")).await.is_err());
}

#[tokio::test]
async fn a_signer_drops_departed_devices_from_the_roster_and_lists_hide_them() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account, _) = phone_with_code(&fake, &base).await;
    let server = join(&fake, &base, &mut phone, &account).await;
    let other = join(&fake, &base, &mut phone, &account).await;
    server.cloud.leave().await.unwrap();
    let devices = phone.cloud.devices().await.unwrap();
    let r = phone.roster.clone().unwrap();
    // The roster still lists it; the cloud says it left.
    assert!(r.body.device(&server.cloud.device_id()).is_some());
    assert_eq!(flows::departed_ids(&r, &phone.cloud.device_id(), &devices), vec![server.cloud.device_id()]);
    let shown: Vec<String> = flows::active_devices(&r, &devices).iter().map(|d| d.id.clone()).collect();
    assert!(!shown.contains(&server.cloud.device_id()) && shown.contains(&other.cloud.device_id()));
    phone.note_departed(&devices);
    let written = phone.drop_departed().await.unwrap().expect("a write");
    assert!(written.body.device(&server.cloud.device_id()).is_none());
    assert!(written.body.device(&other.cloud.device_id()).is_some());
    // Nothing left to drop: no write.
    let v = fake.account(&account).version;
    phone.note_departed(&phone.cloud.devices().await.unwrap());
    assert!(phone.drop_departed().await.unwrap().is_none());
    assert_eq!(fake.account(&account).version, v);
}

#[tokio::test]
async fn a_departed_signer_does_not_count_as_an_approver() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account, _) = phone_with_code(&fake, &base).await;
    // A second phone that approves too, then leaves.
    let mut second = cloud(&base);
    second.roles = Roles::CLIENT;
    let session = sign_in(&fake, &second, &account).await;
    let mut second = Member::new(second, None);
    let req = flows::request_to_join(&mut second, &session).await.unwrap();
    let pending = phone.cloud.pending_list().await.unwrap();
    let mut approval = flows::begin_approval(&mut phone, pending[0].clone()).await.unwrap();
    let jc = flows::await_signer(&mut second, &req, FAST).await.unwrap();
    flows::await_reveal(&mut phone, &mut approval, FAST).await.unwrap();
    let grant = flows::Grant { signer: true, roles: Roles::CLIENT };
    let (a, b) = tokio::join!(flows::confirm_approval(&mut phone, approval, grant), flows::await_added(&mut second, jc, &req, FAST));
    a.unwrap();
    b.unwrap();
    let r = phone.roster.clone().unwrap();
    assert_eq!(flows::active_signers(&r, &phone.cloud.devices().await.unwrap()), 2);
    second.cloud.leave().await.unwrap();
    assert_eq!(flows::active_signers(&r, &phone.cloud.devices().await.unwrap()), 1);
}

#[tokio::test]
async fn an_approver_can_let_another_device_approve_too() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account, _) = phone_with_code(&fake, &base).await;
    let mut server = join(&fake, &base, &mut phone, &account).await;
    assert!(!server.is_signer());
    let r = phone.make_approver(&server.cloud.device_id()).await.unwrap();
    assert!(r.body.signer(&server.cloud.device_id()).is_some());
    assert_eq!(r.body.device(&server.cloud.device_id()).unwrap().roles(), Roles::SERVER, "roles unchanged");
    server.sync().await.unwrap();
    assert!(server.is_signer());
    // A member cannot.
    let other = join(&fake, &base, &mut phone, &account).await;
    let mut other = other;
    assert!(matches!(other.make_approver(&other.cloud.device_id()).await, Err(FlowError::NotSigner)));
    assert!(matches!(phone.make_approver("AAAAAAAAAAAAAAAAAAAAAA").await, Err(FlowError::NotInAccount)));
}

#[tokio::test]
async fn a_device_that_left_cannot_be_made_an_approver() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, account, _) = phone_with_code(&fake, &base).await;
    let server = join(&fake, &base, &mut phone, &account).await;
    server.cloud.leave().await.unwrap();
    // The roster still lists it; the cloud says it left.
    assert!(phone.roster.as_ref().unwrap().body.device(&server.cloud.device_id()).is_some());
    let v = fake.account(&account).version;
    assert!(matches!(phone.make_approver(&server.cloud.device_id()).await, Err(FlowError::NotInAccount)));
    assert_eq!(fake.account(&account).version, v, "nothing written");
}
