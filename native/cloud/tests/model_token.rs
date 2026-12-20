//! Model tokens against the fake cloud: a signed request, kept in memory
//! until a minute before it expires, refusals that are states, and a token
//! that rides on no other request.

mod fake_cloud;

use std::time::Duration;

use fake_cloud::accounts::account;
use fake_cloud::Fake;
use openagentd_cloud::account_state::AccountProblem;
use openagentd_cloud::api::Secret;
use openagentd_cloud::tokens::HOSTED_MODEL_OFF;
use serde_json::json;

#[tokio::test]
async fn the_token_route_is_signed_and_one_token_serves_many_requests() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    let before = fake.0.lock().unwrap().signed_requests;
    let t = server.cloud.model_token().await.unwrap();
    assert_eq!(fake.0.lock().unwrap().model_tokens, vec![t.token.expose().to_string()], "the fake checked the signature before issuing it");
    assert_eq!(t.expires_in, 900);
    assert_eq!(fake.0.lock().unwrap().signed_requests - before, 1);
    // Reused while fresh, by this client and the ones that share its state.
    assert_eq!(server.cloud.model_token().await.unwrap().token, t.token);
    assert_eq!(server.cloud.sharing_nonce().model_token().await.unwrap().token, t.token);
    assert_eq!(fake.0.lock().unwrap().model_tokens.len(), 1);
    assert!(!format!("{t:?}").contains(t.token.expose()), "Debug never shows the token");
    // Unsigned, the route issues nothing.
    let unsigned = reqwest::Client::new().post(format!("{base}/v1/model/token")).json(&json!({})).send().await.unwrap();
    assert_eq!(unsigned.status(), 401);
    assert_eq!(fake.0.lock().unwrap().model_tokens.len(), 1);
}

#[tokio::test]
async fn a_token_near_expiry_is_replaced_before_it_is_used() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    // 61 s of life: reused for 1 s, then a minute from expiry.
    fake.0.lock().unwrap().model_token_life = Some(61);
    let first = server.cloud.model_token().await.unwrap();
    assert_eq!(server.cloud.model_token().await.unwrap().token, first.token);
    tokio::time::sleep(Duration::from_millis(1100)).await;
    let next = server.cloud.model_token().await.unwrap();
    assert_ne!(next.token, first.token, "fetched ahead of expiry, not after a failure");
    // A token with a minute or less to live is never kept.
    fake.0.lock().unwrap().model_token_life = Some(60);
    server.cloud.forget_model_token();
    let short = server.cloud.model_token().await.unwrap();
    assert_ne!(server.cloud.model_token().await.unwrap().token, short.token);
    assert_eq!(fake.0.lock().unwrap().model_tokens.len(), 4);
}

#[tokio::test]
async fn a_refused_endpoint_token_is_dropped_and_only_that_one() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    let first = server.cloud.model_token().await.unwrap();
    server.cloud.forget_model_token_if(&Secret::new("oadm1.other.token"));
    assert_eq!(server.cloud.model_token().await.unwrap().token, first.token, "another token's refusal keeps this one");
    server.cloud.forget_model_token_if(&first.token);
    assert_ne!(server.cloud.model_token().await.unwrap().token, first.token);
}

#[tokio::test]
async fn refusals_are_states_and_are_not_asked_again() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (mut phone, server) = account(&fake, &base).await;
    let account_id = server.cloud.account_id.clone().unwrap();

    fake.0.lock().unwrap().hosted_model_off = true;
    let before = fake.0.lock().unwrap().signed_requests;
    let e = server.cloud.model_token().await.unwrap_err();
    assert_eq!((e.status, e.code.as_str(), e.is_transient()), (403, HOSTED_MODEL_OFF, false));
    assert_eq!(fake.0.lock().unwrap().signed_requests - before, 1, "a refusal is not retried");
    fake.0.lock().unwrap().hosted_model_off = false;

    fake.set_problem(&account_id, Some((403, json!({"error": "account_closing"}))));
    let e = server.cloud.model_token().await.unwrap_err();
    assert_eq!(e.problem(), Some(AccountProblem::Closing { deletes_at: None }));
    fake.set_problem(&account_id, None);

    phone.remove(&server.cloud.device_id()).await.unwrap();
    let e = server.cloud.model_token().await.unwrap_err();
    assert_eq!((e.status, e.problem()), (403, Some(AccountProblem::Revoked)));
    assert!(fake.0.lock().unwrap().model_tokens.is_empty(), "no token for any refused state");
}

#[tokio::test]
async fn the_model_token_rides_on_no_other_cloud_request() {
    let fake = Fake::new();
    let base = fake.serve().await;
    let (_phone, server) = account(&fake, &base).await;
    let t = server.cloud.model_token().await.unwrap();
    server.cloud.relay_token().await.unwrap();
    server.cloud.devices().await.unwrap();
    server.cloud.roster().await.unwrap();
    server.cloud.model_token().await.unwrap();
    let headers = fake.0.lock().unwrap().signed_headers.clone();
    assert!(headers.len() > 20, "{} header values seen", headers.len());
    assert!(headers.iter().all(|v| !v.contains(t.token.expose())));
}
