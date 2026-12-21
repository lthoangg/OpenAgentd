//! The hosted model on a signed-in server, end to end against the fake cloud
//! of `native/cloud/tests/fake_cloud` and a fake model endpoint:
//!
//! 1. with the cloud refusing (`hosted_model_off`) nothing reaches the endpoint;
//! 2. a request carries the account's model token, reused while fresh;
//! 3. a 401 drops that token, and the retry carries a new one;
//! 4. signed out, no token and no request;
//! 5. no token reaches the logs;
//! 6. the models and the allowance are the signed-in account's: another
//!    account, or none, is never shown the first one's, and nothing of them
//!    is saved to the settings file;
//! 7. nothing is offered or built before the notice is accepted.

use crate::cloud_host;

use std::sync::{Arc, Mutex};

use appv3_providers::factory::build_provider;
use appv3_providers::hosted_model::{self, BASE_URL_ENV, FLAG_ENV, PROVIDER_ID};
use appv3_providers::{ChatMessage, Kwargs, LlmProvider, ProviderError};
use cloud_host::{local, wait_for, Logs, Server};
use futures::StreamExt;
use openagentd_cloud::recovery;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// The bearer token of each request the endpoint got.
type Seen = Arc<Mutex<Vec<String>>>;

/// An OpenAI-compatible endpoint: 401 while `refuse` is above zero (counting
/// down), else a one-word streamed answer.
async fn endpoint(refuse: Arc<Mutex<u32>>) -> (String, Seen) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let seen: Seen = Default::default();
    let log = seen.clone();
    tokio::spawn(async move {
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 1 << 20];
            let mut got = 0;
            let head = loop {
                let k = s.read(&mut buf[got..]).await.unwrap();
                got += k;
                let text = String::from_utf8_lossy(&buf[..got]).to_string();
                if let Some(h) = text.find("\r\n\r\n") {
                    let cl: usize = text[..h].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                    if got >= h + 4 + cl || k == 0 {
                        break text[..h].to_string();
                    }
                }
            };
            log.lock().unwrap().push(head.lines().find_map(|l| l.strip_prefix("authorization: Bearer ")).unwrap_or_default().to_string());
            let refused = {
                let mut n = refuse.lock().unwrap();
                let r = *n > 0;
                *n = n.saturating_sub(1);
                r
            };
            let resp = if refused {
                let body = r#"{"error":"unauthorized"}"#;
                format!("HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
            } else {
                let body = "data: {\"id\":\"c\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"m\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hello\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n";
                format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len())
            };
            s.write_all(resp.as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
        }
    });
    (format!("http://{addr}/v1"), seen)
}

async fn ask() -> Result<String, ProviderError> {
    let p: Arc<dyn LlmProvider> = build_provider(Some(&format!("{PROVIDER_ID}:hosted-model")), Kwargs::new())?;
    let mut s = p.stream(&[ChatMessage::user("hi")], None, &Kwargs::new()).await?;
    let mut out = String::new();
    while let Some(c) = s.next().await {
        out.extend(c?.choices.iter().filter_map(|ch| ch.delta.content.clone()));
    }
    Ok(out)
}

fn auth_message(r: Result<String, ProviderError>) -> String {
    match r {
        Err(ProviderError::Auth(m)) => m,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

/// This server signs in as `account`: the fake cloud approves the code.
async fn sign_in(app: &axum::Router, fake: &cloud_host::fake_cloud::Fake, account: &str) {
    let (s, _) = local(app, "POST", "/api/cloud/login", Some(json!({ "server": true, "client": true }))).await;
    assert!(s.is_success());
    let v = wait_for(app, "the user code", |v| v["state"] == "signing_in").await;
    fake.approve(v["user_code"].as_str().unwrap(), account);
    let v = wait_for(app, "the recovery step", |v| v["state"] == "recovery").await;
    let code = v["code"].as_str().unwrap().to_string();
    let check: Vec<usize> = v["check"].as_array().unwrap().iter().map(|n| n.as_u64().unwrap() as usize).collect();
    let group = |n: usize| recovery::group(&code, n).unwrap().to_string();
    let (s, v) = local(app, "POST", "/api/cloud/recovery", Some(json!({ "first": group(check[0]), "second": group(check[1]) }))).await;
    assert!(s.is_success(), "{v}");
    wait_for(app, "connected", |v| v["state"] == "connected").await;
}

/// The user read the notice and chose the hosted model.
async fn accept_notice(app: &axum::Router) {
    let (s, v) = local(app, "PUT", "/api/settings/providers/agentd/hosted-notice", Some(json!({ "accepted": true }))).await;
    assert!(s.is_success(), "{v}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_signed_in_server_uses_its_accounts_model_token_and_only_while_signed_in() {
    let logs = Logs::capture();
    let Server { temp: _temp, fake, base: _, app } = cloud_host::start().await;
    appv3_providers::http::skip_system_roots_for_tests();
    let refuse = Arc::new(Mutex::new(0));
    let (url, seen) = endpoint(refuse.clone()).await;
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, &url);
    accept_notice(&app).await;
    assert_eq!(auth_message(ask().await), hosted_model::SIGN_IN, "a guest server has no token");

    let account = fake.new_account();
    sign_in(&app, &fake, &account).await;

    // 1. The cloud issues no model tokens: nothing reaches the endpoint, and
    //    the refusal keeps the cloud's code for the turn to end with.
    fake.0.lock().unwrap().hosted_model_off = true;
    match ask().await {
        Err(ProviderError::Http { status: 403, body, .. }) => assert!(body.contains(hosted_model::OFF), "{body}"),
        other => panic!("expected the cloud's refusal, got {other:?}"),
    }
    assert!(seen.lock().unwrap().is_empty());
    fake.0.lock().unwrap().hosted_model_off = false;

    // 2. The account's token, reused while fresh.
    assert_eq!(ask().await.unwrap(), "hello");
    assert_eq!(ask().await.unwrap(), "hello");
    let issued = fake.0.lock().unwrap().model_tokens.clone();
    assert_eq!(issued.len(), 1);
    assert_eq!(*seen.lock().unwrap(), [issued[0].clone(), issued[0].clone()]);

    // 3. Refused once: the next request fetches a new token and succeeds.
    *refuse.lock().unwrap() = 1;
    assert_eq!(ask().await.unwrap(), "hello");
    let issued = fake.0.lock().unwrap().model_tokens.clone();
    assert_eq!(issued.len(), 2);
    assert_eq!(seen.lock().unwrap()[2..], [issued[0].clone(), issued[1].clone()]);

    // 4. Signed out: no token, no request.
    let (s, _) = local(&app, "POST", "/api/cloud/logout", None).await;
    assert!(s.is_success());
    assert_eq!(auth_message(ask().await), hosted_model::SIGN_IN);
    assert_eq!(seen.lock().unwrap().len(), 4);
    assert_eq!(fake.0.lock().unwrap().model_tokens.len(), 2);

    // 5. No token in the logs.
    let text = logs.text();
    assert!(text.contains("hosted_model_token_refused"), "the capture works");
    for t in &issued {
        assert!(!text.contains(t.as_str()), "a model token was logged");
    }
}

/// What the fake endpoint lists and reports now; the test changes it between steps.
#[derive(Clone)]
struct Serving {
    models: Vec<&'static str>,
    used_percent: f64,
    /// `GET /v1/models` answers 503.
    down: bool,
}

/// An endpoint answering `GET /v1/models` and `GET /v1/usage` from `serving`
/// and every other request as a chat; each request's bearer token is logged.
async fn reading_endpoint(serving: Arc<Mutex<Serving>>) -> (String, Seen) {
    let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = l.local_addr().unwrap();
    let seen: Seen = Default::default();
    let log = seen.clone();
    tokio::spawn(async move {
        loop {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0u8; 1 << 16];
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
            log.lock().unwrap().push(head.lines().find_map(|l| l.strip_prefix("authorization: Bearer ")).unwrap_or_default().to_string());
            let now = serving.lock().unwrap().clone();
            let body = if head.starts_with("GET /v1/models ") && now.down {
                String::new()
            } else if head.starts_with("GET /v1/models ") {
                json!({"object": "list", "data": now.models.iter().map(|id| json!({"id": id, "object": "model"})).collect::<Vec<_>>()}).to_string()
            } else {
                json!({"limits": [{"limit_id": "hosted", "limit_name": "Hosted model", "primary": {"used_percent": now.used_percent, "window_minutes": 300, "resets_at": 1_700_000_000}}]}).to_string()
            };
            let status = if body.is_empty() { "503 Service Unavailable" } else { "200 OK" };
            let resp = format!("HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            s.write_all(resp.as_bytes()).await.unwrap();
            let _ = s.shutdown().await;
        }
    });
    (format!("http://{addr}/v1"), seen)
}

fn the_provider(list: &Value) -> Value {
    list["providers"].as_array().unwrap().iter().find(|p| p["id"] == PROVIDER_ID).expect("the hosted model is listed while it is on").clone()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_models_and_the_allowance_belong_to_the_signed_in_account() {
    let Server { temp, fake, base: _, app } = cloud_host::start().await;
    appv3_providers::http::skip_system_roots_for_tests();
    let serving = Arc::new(Mutex::new(Serving { models: vec!["fixture-a", "fixture-b"], used_percent: 12.5, down: false }));
    let (url, seen) = reading_endpoint(serving.clone()).await;
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, &url);
    let providers = || async { the_provider(&local(&app, "GET", "/api/settings/providers", None).await.1) };
    let models = || async { local(&app, "POST", "/api/settings/providers/agentd/models", Some(json!({}))).await.1 };
    let usage = || async { local(&app, "GET", "/api/settings/providers/agentd/usage?force_refresh=true", None).await };
    // The tray's summary: the providers listed, and the hosted model's item.
    let summary = || async {
        let (st, v) = local(&app, "GET", "/api/settings/providers/usage-summary?force_refresh=true", None).await;
        assert!(st.is_success(), "{v}");
        v["items"].as_array().unwrap().iter().find(|i| i["provider"] == PROVIDER_ID).cloned()
    };

    // Signed out: listed, not connected, nothing to read.
    let p = providers().await;
    assert_eq!((p["kind"].clone(), p["is_configured"].clone(), p["cached_models"].clone()), (json!("account"), json!(false), json!([])));
    assert_eq!(models().await["state"], "signed_out");
    assert_eq!(usage().await.0, 404);

    // Account A: the endpoint's models, and its allowance, under A's token.
    let a = fake.new_account();
    sign_in(&app, &fake, &a).await;
    let found = models().await;
    assert_eq!((found["state"].clone(), found["models"].clone()), (json!("ready"), json!(["fixture-a", "fixture-b"])));
    let (st, u) = usage().await;
    assert!(st.is_success(), "{u}");
    assert_eq!(u["limits"][0]["primary"]["used_percent"], 12.5);
    assert_eq!(u["limits"][0]["primary"]["resets_at"], 1_700_000_000);
    let issued = fake.0.lock().unwrap().model_tokens.clone();
    assert_eq!(*seen.lock().unwrap(), [issued[0].clone(), issued[0].clone()], "both reads carry the account's token");

    // 7. Read, but not offered: the notice is not accepted.
    let p = providers().await;
    assert_eq!((p["is_configured"].clone(), p["cached_models"].clone(), p["hosted_notice_accepted"].clone()), (json!(true), json!([]), json!(false)));
    assert!(matches!(ask().await, Err(ProviderError::Unconfigured(m)) if m == hosted_model::NOTICE_NEEDED));
    assert_eq!(summary().await, None, "the tray shows the hosted model only once it is offered");
    accept_notice(&app).await;
    let p = providers().await;
    assert_eq!((p["cached_models"].clone(), p["hosted_notice_accepted"].clone()), (json!(["fixture-a", "fixture-b"]), json!(true)));
    let item = summary().await.expect("the tray lists the hosted model once it is offered");
    assert_eq!((item["status"].clone(), item["usage"]["limits"][0]["primary"]["used_percent"].clone()), (json!("ok"), json!(12.5)));

    // Nothing of the account is saved: the ids are in memory only.
    assert!(!written(temp.path(), "fixture-"), "a model id reached the disk");

    // The endpoint changes its ids: the new list replaces the old.
    serving.lock().unwrap().models = vec!["fixture-c"];
    assert_eq!(models().await["models"], json!(["fixture-c"]));
    assert_eq!(providers().await["cached_models"], json!(["fixture-c"]));

    // The scope names the account without naming it; a read asked for it succeeds.
    let scope = providers().await["hosted_account"].as_str().unwrap().to_string();
    assert!(!scope.contains(&a) && scope.len() == 16);
    let (st, _) = local(&app, "GET", &format!("/api/settings/providers/agentd/usage?credential_id={scope}"), None).await;
    assert!(st.is_success());

    // Signed out: none of it is shown.
    let (s, _) = local(&app, "POST", "/api/cloud/logout", None).await;
    assert!(s.is_success());
    let p = providers().await;
    assert_eq!((p["is_configured"].clone(), p["cached_models"].clone()), (json!(false), json!([])));
    assert_eq!(models().await["state"], "signed_out");
    assert_eq!(usage().await.0, 404, "A's allowance is not served without A");
    assert_eq!(summary().await, None, "the tray shows no hosted model while signed out");

    // Account B signs in: nothing of A's, and its own allowance, read with its own token.
    let b = fake.new_account();
    sign_in(&app, &fake, &b).await;
    assert_eq!(providers().await["cached_models"], json!([]), "A's models are not B's");
    assert_ne!(providers().await["hosted_account"], json!(scope));
    let (st, _) = local(&app, "GET", &format!("/api/settings/providers/agentd/usage?credential_id={scope}"), None).await;
    assert_eq!(st, 404, "a client still holding A's scope is not served B's allowance");
    serving.lock().unwrap().used_percent = 80.0;
    let (st, u) = usage().await;
    assert!(st.is_success(), "{u}");
    assert_eq!(u["limits"][0]["primary"]["used_percent"], 80.0, "not A's 12.5");
    let issued = fake.0.lock().unwrap().model_tokens.clone();
    assert_eq!(seen.lock().unwrap().last(), issued.last());
    assert_ne!(issued.first(), issued.last(), "B has its own token");
    // Not forced: still B's, never A's cached value.
    let (_, cached) = local(&app, "GET", "/api/settings/providers/agentd/usage", None).await;
    assert_eq!(cached["limits"][0]["primary"]["used_percent"], 80.0);
}

/// Whether any file under `dir` contains `needle`.
fn written(dir: &std::path::Path, needle: &str) -> bool {
    std::fs::read_dir(dir).into_iter().flatten().flatten().any(|e| {
        let path = e.path();
        if path.is_dir() {
            written(&path, needle)
        } else {
            std::fs::read(&path).is_ok_and(|b| b.windows(needle.len()).any(|w| w == needle.as_bytes()))
        }
    })
}

/// The registry read (`GET /api/agents/registry`) warms the model lists of the
/// connected providers. It never asks the hosted model's endpoint before the
/// person accepted the notice; after, it asks once when the server holds no
/// list (a restart), and not again for a while after a failure. Their own
/// check (`POST …/models`) is never held back.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_registry_probes_the_hosted_model_only_after_the_notice_and_backs_off_after_a_failure() {
    let Server { temp: _temp, fake, base: _, app } = cloud_host::start().await;
    appv3_providers::http::skip_system_roots_for_tests();
    let serving = Arc::new(Mutex::new(Serving { models: vec!["fixture-a"], used_percent: 1.0, down: true }));
    let (url, seen) = reading_endpoint(serving.clone()).await;
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, &url);
    let registry = || async { local(&app, "GET", "/api/agents/registry", None).await.0 };
    let asked = || seen.lock().unwrap().len();
    let a = fake.new_account();
    sign_in(&app, &fake, &a).await;

    // Signed in, notice not accepted: no registry read reaches the endpoint.
    assert!(registry().await.is_success());
    assert!(registry().await.is_success());
    assert_eq!(asked(), 0, "a registry read is not an eligibility check");
    // The first-run check is the explicit one, and sends no prompt.
    let (_, found) = local(&app, "POST", "/api/settings/providers/agentd/models", Some(json!({}))).await;
    assert_eq!(found["state"], "unreachable");
    assert_eq!(asked(), 1);

    // Accepted, the endpoint down: one implicit probe, then none while it cools.
    accept_notice(&app).await;
    assert!(registry().await.is_success());
    assert_eq!(asked(), 1, "its own failed read, just now, holds the implicit probe back");
    // A person's own check is immediate, and a good answer ends the back-off.
    serving.lock().unwrap().down = false;
    let (_, found) = local(&app, "POST", "/api/settings/providers/agentd/models", Some(json!({}))).await;
    assert_eq!(found["state"], "ready");
    assert_eq!(asked(), 2);
    assert!(registry().await.is_success());
    assert_eq!(asked(), 2, "the list is held: nothing to probe");

    // A restart (here: a new sign-in, which holds no list): the accepted
    // account's list is read by the next registry read, once.
    let (s, _) = local(&app, "POST", "/api/cloud/logout", None).await;
    assert!(s.is_success());
    let b = fake.new_account();
    sign_in(&app, &fake, &b).await;
    assert!(registry().await.is_success());
    assert_eq!(asked(), 3);
    let (_, list) = local(&app, "GET", "/api/settings/providers", None).await;
    assert_eq!(the_provider(&list)["cached_models"], json!(["fixture-a"]));
    assert!(registry().await.is_success());
    assert_eq!(asked(), 3);
}

/// The hosted model's catalog is the endpoint's: an id that contains a marker the
/// generic filter drops for other providers (here `image` and `embed`) is still
/// a model of this account, in every place the list is used.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_id_the_endpoint_returns_is_kept_whatever_it_contains() {
    let Server { temp: _temp, fake, base: _, app } = cloud_host::start().await;
    appv3_providers::http::skip_system_roots_for_tests();
    let serving = Arc::new(Mutex::new(Serving { models: vec!["fixture-image-coder", "fixture-embed-coder"], used_percent: 1.0, down: false }));
    let (url, _) = reading_endpoint(serving.clone()).await;
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, &url);
    sign_in(&app, &fake, &fake.new_account()).await;
    accept_notice(&app).await;
    let ids = json!(["fixture-image-coder", "fixture-embed-coder"]);

    let (_, found) = local(&app, "POST", "/api/settings/providers/agentd/models", Some(json!({}))).await;
    assert_eq!((found["state"].clone(), found["models"].clone()), (json!("ready"), ids.clone()), "the check keeps them");
    let (_, list) = local(&app, "GET", "/api/settings/providers", None).await;
    assert_eq!(the_provider(&list)["cached_models"], ids, "the pickers' list keeps them");
    // The local registry describes models the endpoint never returned (an overlay
    // here: output image and video). Those are not offered; what it says of a
    // returned model is kept.
    let overlay = "\"agentd:fixture-unlisted-image\":\n  capabilities:\n    output:\n      image: true\n\"agentd:fixture-unlisted-video\":\n  capabilities:\n    output:\n      video: true\n\"agentd:fixture-image-coder\":\n  capabilities:\n    output:\n      image: true\n  cost:\n    input: 1.0\n    output: 2.0\n";
    std::fs::write(appv3_core::settings().config_dir.join("model_registry.yaml"), overlay).unwrap();
    appv3_providers::registry::clear_model_registry_caches();
    // A price the registry knows for one of its ids is not shown: the beta's
    // allowance is not billed per token.
    assert_eq!(appv3_providers::registry::get_model_cost(Some("agentd:fixture-image-coder")).input, Some(1.0), "the overlay prices it");
    let (_, list) = local(&app, "GET", "/api/settings/providers", None).await;
    assert_eq!(the_provider(&list)["model_costs"], json!({}));
    let (_, registry) = local(&app, "GET", "/api/agents/registry", None).await;
    let returned = registry["models"].as_array().unwrap().iter().find(|m| m["id"] == "agentd:fixture-image-coder").expect("a returned model stays");
    assert_eq!(returned["output_image"], true, "its metadata is kept");
    let offered: Vec<&str> = registry["models"].as_array().unwrap().iter().filter_map(|m| m["id"].as_str()).filter(|id| id.starts_with("agentd:")).collect();
    assert_eq!(offered, ["agentd:fixture-embed-coder", "agentd:fixture-image-coder"], "the registry offers them");
    let (_, chosen) = local(&app, "POST", "/api/settings/default-model", Some(json!({ "provider": "agentd" }))).await;
    assert!(chosen["provider_model"].as_str().is_some_and(|m| m.starts_with("agentd:fixture-")), "{chosen}");
    assert!(appv3_api::providers::is_registered_model_id("agentd:fixture-image-coder"), "a session may run on it");
}

/// A read names the account it is for (`credential_id`, the scope the web was
/// given): another account's read is refused, never answered with this one's
/// catalog to be kept under that name. A client that names none is served.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_catalog_read_for_another_account_is_refused() {
    let Server { temp: _temp, fake, base: _, app } = cloud_host::start().await;
    appv3_providers::http::skip_system_roots_for_tests();
    let serving = Arc::new(Mutex::new(Serving { models: vec!["fixture-a"], used_percent: 1.0, down: false }));
    let (url, seen) = reading_endpoint(serving.clone()).await;
    std::env::set_var(FLAG_ENV, "on");
    std::env::set_var(BASE_URL_ENV, &url);
    let models = |credential: Option<&str>| {
        let app = app.clone();
        let body = credential.map_or(json!({}), |c| json!({ "credential_id": c }));
        async move { local(&app, "POST", "/api/settings/providers/agentd/models", Some(body)).await }
    };
    sign_in(&app, &fake, &fake.new_account()).await;
    let (_, list) = local(&app, "GET", "/api/settings/providers", None).await;
    let scope = the_provider(&list)["hosted_account"].as_str().unwrap().to_string();

    accept_notice(&app).await;
    let (st, refused) = models(Some("0000000000000000")).await;
    assert_eq!(st, 409, "{refused}");
    assert_eq!(seen.lock().unwrap().len(), 0, "another account's read never reaches the endpoint");
    assert_eq!(the_provider(&local(&app, "GET", "/api/settings/providers", None).await.1)["cached_models"], json!([]), "nothing of it is kept");

    let (st, found) = models(Some(&scope)).await;
    assert!(st.is_success() && found["state"] == "ready", "{found}");
    let (st, found) = models(None).await;
    assert!(st.is_success() && found["state"] == "ready", "a client naming no account is served: {found}");

    // Account B is now the server's: A's scope is refused, and B's answer is never A's.
    let (s, _) = local(&app, "POST", "/api/cloud/logout", None).await;
    assert!(s.is_success());
    serving.lock().unwrap().models = vec!["fixture-b"];
    sign_in(&app, &fake, &fake.new_account()).await;
    let (st, refused) = models(Some(&scope)).await;
    assert_eq!(st, 409, "{refused}");
    assert!(refused.to_string().contains("account"), "{refused}");
}
