#![allow(dead_code)] // `common`'s other helpers are unused in this binary.

//! The hosted model's catalog and allowance, read from the serving endpoint
//! with the account's model token: the models are whatever the endpoint
//! lists (the ids below are arbitrary), nothing is invented when it lists
//! none or answers badly, and what was read belongs to one account.
//! Synthetic tokens only.

use appv3_providers::hosted_model::{self, HostedError, ModelToken, ModelTokens, TokenRefusal, BASE_URL_ENV, FLAG_ENV};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

mod common;

/// One request as the endpoint saw it.
#[derive(Clone, Debug)]
struct Seen {
    head: String,
}

impl Seen {
    fn path(&self) -> String {
        self.head.split_whitespace().nth(1).unwrap_or_default().to_string()
    }
    fn bearer(&self) -> String {
        self.head.lines().find_map(|l| l.strip_prefix("authorization: Bearer ").map(str::to_string)).unwrap_or_default()
    }
}

/// What the endpoint answers: a status and a body.
type Reply = (u16, String);

/// An endpoint that answers each request with the next of `replies` (the
/// last one repeats), and records what it was asked.
async fn endpoint(replies: Vec<Reply>) -> (String, Arc<Mutex<Vec<Seen>>>) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let log: Arc<Mutex<Vec<Seen>>> = Default::default();
    let seen = log.clone();
    tokio::spawn(async move {
        let mut n = 0;
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 65536];
            let mut got = 0;
            let head = loop {
                let k = s.read(&mut buf[got..]).await.unwrap();
                got += k;
                let text = String::from_utf8_lossy(&buf[..got]).to_string();
                if let Some(h) = text.find("\r\n\r\n") {
                    break text[..h].to_string();
                }
                if k == 0 {
                    break text;
                }
            };
            seen.lock().unwrap().push(Seen { head });
            let (status, body) = replies[n.min(replies.len() - 1)].clone();
            n += 1;
            let resp = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            s.write_all(resp.as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
        }
    });
    (format!("http://{addr}/v1"), log)
}

/// [`endpoint`], but every answer waits for a permit on the returned semaphore:
/// a read the test holds in flight.
async fn gated_endpoint(replies: Vec<Reply>) -> (String, Arc<Mutex<Vec<Seen>>>, Arc<tokio::sync::Semaphore>) {
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let log: Arc<Mutex<Vec<Seen>>> = Default::default();
    let (seen, held) = (log.clone(), gate.clone());
    tokio::spawn(async move {
        let mut n = 0;
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 65536];
            let mut got = 0;
            let head = loop {
                let k = s.read(&mut buf[got..]).await.unwrap();
                got += k;
                let text = String::from_utf8_lossy(&buf[..got]).to_string();
                if let Some(h) = text.find("\r\n\r\n") {
                    break text[..h].to_string();
                }
                if k == 0 {
                    break text;
                }
            };
            seen.lock().unwrap().push(Seen { head });
            let (status, body) = replies[n.min(replies.len() - 1)].clone();
            n += 1;
            let held = held.clone();
            tokio::spawn(async move {
                held.acquire().await.unwrap().forget();
                let resp = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                s.write_all(resp.as_bytes()).await.unwrap();
                let _ = s.shutdown().await;
            });
        }
    });
    (format!("http://{addr}/v1"), log, gate)
}

fn ok(body: Value) -> Reply {
    (200, body.to_string())
}

fn list(ids: &[&str]) -> Reply {
    ok(json!({"object": "list", "data": ids.iter().map(|id| json!({"id": id, "object": "model"})).collect::<Vec<_>>()}))
}

/// A token source for one account.
struct Tokens {
    account: Option<String>,
    refuse: Option<TokenRefusal>,
    issued: Mutex<u32>,
    forgotten: Mutex<Vec<String>>,
}

impl Tokens {
    fn of(account: &str) -> Arc<Tokens> {
        Arc::new(Tokens { account: Some(account.into()), refuse: None, issued: Mutex::new(0), forgotten: Mutex::new(vec![]) })
    }
    fn refusing(account: &str, why: TokenRefusal) -> Arc<Tokens> {
        Arc::new(Tokens { account: Some(account.into()), refuse: Some(why), issued: Mutex::new(0), forgotten: Mutex::new(vec![]) })
    }
}

#[async_trait::async_trait]
impl ModelTokens for Tokens {
    async fn token(&self) -> Result<ModelToken, TokenRefusal> {
        if let Some(r) = &self.refuse {
            return Err(r.clone());
        }
        let mut n = self.issued.lock().unwrap();
        *n += 1;
        Ok(ModelToken::new(format!("oadm1.{}.{}", self.account.clone().unwrap_or_default(), *n)))
    }
    fn forget(&self, used: &ModelToken) {
        self.forgotten.lock().unwrap().push(used.expose().to_string());
    }
    fn account(&self) -> Option<String> {
        self.account.clone()
    }
}

/// An isolated home with the hosted model on at `url`, signed in as `tokens`.
fn signed_in(root: &std::path::Path, url: &str, tokens: Arc<Tokens>) {
    common::setup(root);
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, url);
    hosted_model::set_model_tokens(Some(tokens));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_catalog_is_what_the_endpoint_lists_with_the_accounts_token() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![list(&["fixture-a", "fixture:b", " fixture-a "])]).await;
    signed_in(root.path(), &url, Tokens::of("acct-1"));
    assert!(hosted_model::cached_models().is_empty(), "nothing is known before the endpoint is asked");
    assert_eq!(hosted_model::refresh_models().await.unwrap(), ["fixture-a", "fixture:b"], "one entry per id, in the endpoint's order");
    assert_eq!(hosted_model::cached_models(), ["fixture-a", "fixture:b"]);
    let seen = seen.lock().unwrap().clone();
    assert_eq!(seen.len(), 1);
    assert_eq!((seen[0].path(), seen[0].bearer()), ("/v1/models".to_string(), "oadm1.acct-1.1".to_string()));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_changed_catalog_replaces_the_old_one() {
    let root = tempfile::tempdir().unwrap();
    let (url, _) = endpoint(vec![list(&["old-1", "old-2"]), list(&["new-1"])]).await;
    signed_in(root.path(), &url, Tokens::of("acct-1"));
    hosted_model::refresh_models().await.unwrap();
    assert_eq!(hosted_model::refresh_models().await.unwrap(), ["new-1"]);
    assert_eq!(hosted_model::cached_models(), ["new-1"], "an id the endpoint dropped is gone");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_empty_or_malformed_catalog_names_no_model() {
    let root = tempfile::tempdir().unwrap();
    let cases: Vec<(Reply, HostedError)> = vec![
        (list(&[]), HostedError::NoModels),
        (ok(json!({"object": "list", "data": [{"object": "model"}, {"id": 7}, {"id": ""}, {"id": "bad\nid"}]})), HostedError::NoModels),
        (ok(json!({})), HostedError::Malformed),
        (ok(json!({"data": "alpha"})), HostedError::Malformed),
        (ok(json!(["alpha"])), HostedError::Malformed),
        ((200, "not json".into()), HostedError::Malformed),
        ((200, String::new()), HostedError::Malformed),
    ];
    let (url, _) = endpoint(vec![list(&["fixture-a"])]).await;
    signed_in(root.path(), &url, Tokens::of("acct-1"));
    for (reply, want) in cases {
        let (bad, _) = endpoint(vec![reply.clone()]).await;
        std::env::set_var(BASE_URL_ENV, &url);
        hosted_model::refresh_models().await.unwrap();
        assert_eq!(hosted_model::cached_models(), ["fixture-a"]);
        std::env::set_var(BASE_URL_ENV, &bad);
        assert_eq!(hosted_model::refresh_models().await.unwrap_err(), want, "{reply:?}");
        assert!(hosted_model::cached_models().is_empty(), "{reply:?}: the old catalog is not kept");
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unreachable_service_keeps_the_catalog_and_a_refusal_drops_it() {
    let root = tempfile::tempdir().unwrap();
    let (url, _) = endpoint(vec![list(&["fixture-a"]), (503, r#"{"error":{"code":"hosted_model_busy"}}"#.into())]).await;
    signed_in(root.path(), &url, Tokens::of("acct-1"));
    hosted_model::refresh_models().await.unwrap();
    assert!(matches!(hosted_model::refresh_models().await, Err(HostedError::Unreachable(_))), "a 503 is a service that cannot answer, not a refusal");
    assert_eq!(hosted_model::cached_models(), ["fixture-a"]);
    // Nothing listens: the same.
    std::env::set_var(BASE_URL_ENV, "http://127.0.0.1:9/v1");
    assert!(matches!(hosted_model::refresh_models().await, Err(HostedError::Unreachable(_))));
    assert_eq!(hosted_model::cached_models(), ["fixture-a"]);
    // The cloud issues no token now: the account no longer has the model.
    hosted_model::set_model_tokens(Some(Tokens::refusing("acct-1", TokenRefusal::Unavailable)));
    assert_eq!(hosted_model::refresh_models().await.unwrap_err(), HostedError::NotAvailable);
    assert!(hosted_model::cached_models().is_empty());
    assert_eq!(hosted_model::refresh_models().await.unwrap_err(), HostedError::NotAvailable);
    hosted_model::set_model_tokens(Some(Tokens::refusing("acct-1", TokenRefusal::Unreachable("cloud down".into()))));
    assert!(matches!(hosted_model::refresh_models().await, Err(HostedError::Unreachable(_))));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_refused_token_is_replaced_once() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![(401, r#"{"error":{"code":"token_expired"}}"#.into()), list(&["fixture-a"]), (401, "{}".into())]).await;
    let tokens = Tokens::of("acct-1");
    signed_in(root.path(), &url, tokens.clone());
    assert_eq!(hosted_model::refresh_models().await.unwrap(), ["fixture-a"]);
    let bearers: Vec<String> = seen.lock().unwrap().iter().map(Seen::bearer).collect();
    assert_eq!(bearers, ["oadm1.acct-1.1", "oadm1.acct-1.2"]);
    assert_eq!(*tokens.forgotten.lock().unwrap(), ["oadm1.acct-1.1"]);
    // Refused twice: an error and the catalog is dropped, not a loop.
    let (url, seen) = endpoint(vec![(401, "{}".into())]).await;
    std::env::set_var(BASE_URL_ENV, &url);
    assert_eq!(hosted_model::refresh_models().await.unwrap_err(), HostedError::NotAvailable);
    assert_eq!(seen.lock().unwrap().len(), 2);
    assert!(hosted_model::cached_models().is_empty());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn what_was_read_belongs_to_one_account() {
    let root = tempfile::tempdir().unwrap();
    let (url, _) = endpoint(vec![list(&["fixture-a"])]).await;
    signed_in(root.path(), &url, Tokens::of("acct-1"));
    hosted_model::refresh_models().await.unwrap();
    assert_eq!(hosted_model::cached_models(), ["fixture-a"]);
    assert_eq!(hosted_model::account().as_deref(), Some("acct-1"));
    // Another account signs in on this server: nothing of the first one's.
    hosted_model::set_model_tokens(Some(Tokens::of("acct-2")));
    assert!(hosted_model::cached_models().is_empty());
    assert_eq!(hosted_model::account().as_deref(), Some("acct-2"));
    hosted_model::refresh_models().await.unwrap();
    assert_eq!(hosted_model::cached_models(), ["fixture-a"]);
    // Signed out.
    hosted_model::set_model_tokens(None);
    assert!(hosted_model::cached_models().is_empty());
    assert_eq!(hosted_model::account(), None);
    assert_eq!(hosted_model::refresh_models().await.unwrap_err(), HostedError::SignedOut);
}

fn usage_body() -> Value {
    json!({
        "provider": "openagentd",
        "limits": [{
            "limit_id": "hosted", "limit_name": "Hosted model",
            "primary": {"used_percent": 12.5, "window_minutes": 300, "resets_at": 1700000000},
            "secondary": {"used_percent": 40, "window_minutes": 10080, "resets_at": null}
        }],
        "concurrency": {"limit": 2, "in_use": 1}
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_allowance_is_what_the_endpoint_reports() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![ok(usage_body())]).await;
    signed_in(root.path(), &url, Tokens::of("acct-1"));
    let usage = hosted_model::usage().await.unwrap();
    let seen = seen.lock().unwrap().clone();
    assert_eq!((seen[0].path(), seen[0].bearer()), ("/v1/usage".to_string(), "oadm1.acct-1.1".to_string()));
    assert_eq!(usage["provider"], hosted_model::PROVIDER_ID);
    let limit = &usage["limits"][0];
    assert_eq!((limit["limit_id"].clone(), limit["limit_name"].clone()), (json!("hosted"), json!("Hosted model")));
    assert_eq!(limit["primary"], json!({"used_percent": 12.5, "window_minutes": 300, "resets_at": 1700000000}));
    assert_eq!(limit["secondary"], json!({"used_percent": 40.0, "window_minutes": 10080, "resets_at": null}), "no reset is reported as none, not guessed");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_allowance_that_cannot_be_read_is_not_made_up() {
    let root = tempfile::tempdir().unwrap();
    let bad = |limits: Value| ok(json!({"limits": limits}));
    let cases = vec![
        bad(json!([])),
        bad(json!("free")),
        bad(json!([{"limit_id": "hosted", "primary": {"window_minutes": 300}}])),
        bad(json!([{"limit_id": "hosted", "primary": {"used_percent": "12"}}])),
        bad(json!([{"limit_id": "hosted", "primary": {"used_percent": 12, "resets_at": "soon"}}])),
        bad(json!([{"primary": {"used_percent": 12}}])),
        ok(json!({})),
        (200, "nope".into()),
    ];
    for reply in cases {
        let (url, _) = endpoint(vec![reply.clone()]).await;
        signed_in(root.path(), &url, Tokens::of("acct-1"));
        assert_eq!(hosted_model::usage().await.unwrap_err(), HostedError::Malformed, "{reply:?}");
    }
    // One good limit among bad ones is shown; the bad ones are left out.
    let mixed = bad(json!([{"limit_id": "x"}, {"limit_id": "hosted", "primary": {"used_percent": 3}}]));
    let (url, _) = endpoint(vec![mixed]).await;
    std::env::set_var(BASE_URL_ENV, &url);
    let usage = hosted_model::usage().await.unwrap();
    assert_eq!(usage["limits"].as_array().unwrap().len(), 1);
    assert_eq!(usage["limits"][0]["primary"], json!({"used_percent": 3.0, "window_minutes": null, "resets_at": null}));
    // Signed out, or an unreachable service.
    std::env::set_var(BASE_URL_ENV, "http://127.0.0.1:9/v1");
    assert!(matches!(hosted_model::usage().await, Err(HostedError::Unreachable(_))));
    hosted_model::set_model_tokens(None);
    assert_eq!(hosted_model::usage().await.unwrap_err(), HostedError::SignedOut);
}

/// A read still on its way when the account changes belongs to no one now: it
/// is not returned as the new account's, and nothing of it is kept under the
/// new scope.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_read_in_flight_across_an_account_switch_is_neither_returned_nor_kept() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen, gate) = gated_endpoint(vec![list(&["model-of-a"]), ok(usage_body())]).await;
    signed_in(root.path(), &url, Tokens::of("acct-a"));

    // The catalog: A asks; B signs in before the answer.
    let reading = tokio::spawn(hosted_model::refresh_models());
    while seen.lock().unwrap().is_empty() {
        tokio::task::yield_now().await;
    }
    hosted_model::set_model_tokens(Some(Tokens::of("acct-b")));
    gate.add_permits(1);
    assert!(matches!(reading.await.unwrap(), Err(HostedError::Unreachable(_))), "A's answer is not B's");
    assert!(hosted_model::cached_models().is_empty(), "nothing of A's is kept under B");

    // The allowance: the same, and signed out in between.
    let reading = tokio::spawn(hosted_model::usage());
    while seen.lock().unwrap().len() < 2 {
        tokio::task::yield_now().await;
    }
    hosted_model::set_model_tokens(None);
    gate.add_permits(1);
    assert!(matches!(reading.await.unwrap(), Err(HostedError::Unreachable(_))));
    assert!(hosted_model::cached_models().is_empty());
}

/// A gate with no quota object answers 404 to /usage: no limits to show, not
/// an error and not a guessed value. For /models a 404 is no access.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_gate_without_limits_reports_none() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![(404, r#"{"error":"not_found"}"#.into())]).await;
    signed_in(root.path(), &url, Tokens::of("acct-1"));
    let usage = hosted_model::usage().await.unwrap();
    assert_eq!(usage["limits"], json!([]));
    assert_eq!(usage["provider"], hosted_model::PROVIDER_ID);
    assert_eq!(seen.lock().unwrap()[0].path(), "/v1/usage");
    assert_eq!(hosted_model::refresh_models().await.unwrap_err(), HostedError::NotAvailable);
}

/// Implicit probes (a registry read, a restart) back off for a while after the
/// service failed, for that account only; a person's own read is never held
/// back, and a good answer ends the back-off.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_probe_cools_the_implicit_ones_only() {
    let root = tempfile::tempdir().unwrap();
    let (url, seen) = endpoint(vec![(503, "{}".into()), list(&["fixture-a"])]).await;
    signed_in(root.path(), &url, Tokens::of("acct-1"));
    assert!(hosted_model::implicit_probe_allowed(), "nothing failed yet");
    assert!(hosted_model::refresh_models().await.is_err());
    assert!(!hosted_model::implicit_probe_allowed(), "a probe now would meet the same failure");
    // Asked for by a person: not held back, and its answer ends the back-off.
    assert_eq!(hosted_model::refresh_models().await.unwrap(), ["fixture-a"]);
    assert_eq!(seen.lock().unwrap().len(), 2);
    assert!(hosted_model::implicit_probe_allowed());
    // Another account has its own record.
    let (bad, _) = endpoint(vec![(503, "{}".into())]).await;
    std::env::set_var(BASE_URL_ENV, &bad);
    assert!(hosted_model::refresh_models().await.is_err());
    assert!(!hosted_model::implicit_probe_allowed());
    hosted_model::set_model_tokens(Some(Tokens::of("acct-2")));
    assert!(hosted_model::implicit_probe_allowed());
    hosted_model::set_model_tokens(None);
    assert!(!hosted_model::implicit_probe_allowed(), "signed out: nothing to probe");
}
