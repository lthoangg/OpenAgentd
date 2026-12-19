//! `/api/settings/web-search`: the ordered sources, Exa / Firecrawl / treg
//! keys that go in and never come back out, the test search, and the `web`
//! tool's search routing through what was saved. One test: settings are process-global.

use crate::local_app;

use appv3_api::{create_app, AppState, Policy};
use appv3_core::runtime_settings as rs;
use appv3_tools::web_search::{search, Query};
use axum::http::StatusCode;
use local_app::call;
use serde_json::{json, Value};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const KEY: &str = "exa-secret-123456";
const TREG_KEY: &str = "treg-secret-123456";

/// A stand-in for Exa: results for [`KEY`], 401 for any other key, and 429
/// once `quota` is set in the query.
async fn fake_exa() -> String {
    fake(|req| {
        if !req.contains(&format!("x-api-key: {KEY}")) {
            (401, json!({"error": "bad key"}))
        } else if req.contains("quota") {
            (429, json!({"error": "quota"}))
        } else {
            (200, json!({"results": [{"title": "Exa one", "url": "https://one.example", "highlights": ["from exa"]}, {"title": "Exa two", "url": "https://two.example", "highlights": ["also"]}]}))
        }
    })
    .await
}

/// A stand-in for treg's routed web search: the routed answer for
/// [`TREG_KEY`], 401 for any other token.
async fn fake_treg() -> String {
    fake(|req| {
        if !req.contains(&format!("x-treg-token: {TREG_KEY}")) {
            (401, json!({"detail": "invalid token"}))
        } else {
            (200, json!({"output": {"results": [{"title": "treg one", "url": "https://one.example", "snippet": "from treg"}], "count": 1}, "raw": {}, "_treg": {"served_by": "exa.web.search"}}))
        }
    })
    .await
}

/// A stand-in for Anthropic's Messages API with its search tool: 429 when
/// the prompt says "busy", else an answer citing one page.
async fn fake_anthropic() -> String {
    fake(|req| {
        if req.contains("busy") {
            (429, json!({"type": "error", "error": {"type": "rate_limit_error"}}))
        } else {
            (200, json!({"content": [{"type": "text", "text": "Claude found it.", "citations": [{"type": "web_search_result_location", "url": "https://claude.example", "title": "C", "cited_text": "c"}]}]}))
        }
    })
    .await
}

/// A local HTTP stand-in answering each request with `answer(lowercased request)`.
async fn fake(answer: fn(&str) -> (u16, Value)) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else { return };
            let mut buf = vec![];
            let mut chunk = [0u8; 8192];
            loop {
                let n = sock.read(&mut chunk).await.unwrap_or(0);
                if n == 0 {
                    break;
                }
                buf.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&buf).to_string();
                if let Some(end) = text.find("\r\n\r\n") {
                    let len = text.lines().find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0))).unwrap_or(0);
                    if buf.len() >= end + 4 + len {
                        break;
                    }
                }
            }
            let req = String::from_utf8_lossy(&buf).to_ascii_lowercase();
            let (status, body) = answer(&req);
            let b = body.to_string();
            let resp = format!("HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{b}", b.len());
            let _ = sock.write_all(resp.as_bytes()).await;
        }
    });
    base
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn web_search_settings_keys_test_and_tool() {
    let root = tempfile::tempdir().unwrap();
    local_app::isolated_home(root.path(), &["EXA_API_KEY", "FIRECRAWL_API_KEY", "TREG_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY"]);
    std::env::set_var("OPENAGENTD_SNAPSHOT_MAINTENANCE_ENABLED", "false");
    std::env::set_var("EXA_BASE_URL", fake_exa().await);
    std::env::set_var("TREG_BASE_URL", fake_treg().await);
    std::env::set_var("ANTHROPIC_BASE_URL", fake_anthropic().await);
    let pool = local_app::migrated_pool().await;
    let s = appv3_core::settings();
    appv3_api::startup::startup(&pool).await.unwrap();
    let app = create_app(AppState { pool: pool.clone() }, Policy::from_env());
    let uri = "/api/settings/web-search";
    let source = |v: &Value, id: &str| v["sources"].as_array().unwrap().iter().find(|s| s["id"] == id).cloned().unwrap_or(Value::Null);

    // ── no setup: only the free search ──────────────────────────────────
    let (st, v) = call(&app, "GET", uri, None).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v["order"], json!(["free"]));
    assert_eq!((source(&v, "free")["available"].as_bool(), source(&v, "free")["enabled"].as_bool()), (Some(true), Some(true)));
    assert_eq!(source(&v, "exa")["available"], false);
    assert_eq!(source(&v, "codex")["label"], "ChatGPT search");
    assert_eq!(source(&v, "codex")["available"], false, "no ChatGPT login");
    let settings_yaml = || std::fs::read_to_string(s.runtime_settings_path()).unwrap_or_default();
    assert!(!settings_yaml().contains("web_search"), "defaults are not written");

    // ── refused values ──────────────────────────────────────────────────
    let (st, _) = call(&app, "PUT", uri, Some(json!({"source": "exa", "fallback": true}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY, "the old body shape is refused");
    let (st, v) = call(&app, "PUT", uri, Some(json!({"order": ["bing"]}))).await;
    assert_eq!((st, v["detail"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("'bing' is not a web search source")));
    let (st, v) = call(&app, "PUT", uri, Some(json!({"order": ["exa", "free"]}))).await;
    assert_eq!((st, v["detail"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("Exa is not set up yet.")));
    let (st, v) = call(&app, "PUT", uri, Some(json!({"order": ["codex"]}))).await;
    assert_eq!((st, v["detail"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("ChatGPT search is not set up yet.")));
    let (st, v) = call(&app, "PUT", uri, Some(json!({"order": []}))).await;
    assert_eq!((st, v["detail"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("Keep at least one search source.")));

    // ── a key goes in, comes back masked, and joins the order above free ─
    let (st, v) = call(&app, "PUT", &format!("{uri}/keys/exa"), Some(json!({"api_key": format!(" {KEY}\n")}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v, json!({"saved": true, "hint": "…3456", "env_pinned": false}));
    let (_, v) = call(&app, "GET", uri, None).await;
    assert!(!v.to_string().contains(KEY), "the key never comes back out: {v}");
    assert_eq!(v["order"], json!(["exa", "free"]));
    assert_eq!((source(&v, "exa")["available"].as_bool(), source(&v, "exa")["enabled"].as_bool()), (Some(true), Some(true)));
    assert_eq!(v["sources"][0]["id"], "exa", "enabled sources come first, in order");
    assert_eq!(appv3_core::credentials::snapshot().provider("exa")[0].value("EXA_API_KEY"), Some(KEY));
    let (st, _) = call(&app, "PUT", &format!("{uri}/keys/bing"), Some(json!({"api_key": "x"}))).await;
    assert_eq!(st, StatusCode::NOT_FOUND);

    // ── Test: the saved key, a typed key, a provider without a model ────
    let (_, v) = call(&app, "POST", &format!("{uri}/test"), Some(json!({"source": "exa"}))).await;
    assert_eq!((v["ok"].as_bool(), v["count"].as_i64()), (Some(true), Some(2)), "{v}");
    assert_eq!(v["results"][0]["href"], "https://one.example");
    let (_, v) = call(&app, "POST", &format!("{uri}/test"), Some(json!({"source": "exa", "api_key": "wrong-key-000000"}))).await;
    assert_eq!((v["ok"].as_bool(), v["error"].as_str()), (Some(false), Some("Exa rejected the API key (HTTP 401)")));
    let (_, v) = call(&app, "POST", &format!("{uri}/test"), Some(json!({"source": "openai"}))).await;
    assert_eq!(v["error"], "no model is chosen for OpenAI search");
    let (st, _) = call(&app, "POST", &format!("{uri}/test"), Some(json!({"source": "bing"}))).await;
    assert_eq!(st, StatusCode::UNPROCESSABLE_ENTITY);

    // ── a connected provider: needs a model, then searches ──────────────
    std::env::set_var("ANTHROPIC_API_KEY", "sk-ant-test");
    let (_, v) = call(&app, "GET", uri, None).await;
    assert_eq!((source(&v, "anthropic")["available"].as_bool(), source(&v, "anthropic")["enabled"].as_bool()), (Some(true), Some(false)));
    let (st, v) = call(&app, "PUT", uri, Some(json!({"order": ["anthropic", "exa", "free"]}))).await;
    assert_eq!((st, v["detail"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("Choose a model for Claude search.")));
    let (st, v) = call(&app, "PUT", uri, Some(json!({"order": ["anthropic", "exa", "free"], "models": {"anthropic": "anthropic:claude-haiku-4-5"}}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!((v["order"].clone(), v["models"].clone()), (json!(["anthropic", "exa", "free"]), json!({"anthropic": "claude-haiku-4-5"})));
    assert_eq!(source(&v, "anthropic")["model"], "claude-haiku-4-5");
    assert!(settings_yaml().contains("order:"), "{}", settings_yaml());
    let (_, v) = call(&app, "POST", &format!("{uri}/test"), Some(json!({"source": "anthropic"}))).await;
    assert_eq!((v["ok"].as_bool(), v["answer"].as_str()), (Some(true), Some("Claude found it.")), "{v}");

    // ── the tool routes: Claude answers; when it fails, Exa does, and the model is told ─
    let cfg = rs::web_search_settings();
    let out = search(&cfg, &Query::new("rust", 5)).await;
    let hit: Value = serde_json::from_str(&out).unwrap_or_else(|_| panic!("results, not {out}"));
    assert_eq!(hit["answer"], "Claude found it.");
    let out = search(&cfg, &Query::new("busy rust", 5)).await;
    let (note, rest) = out.split_once('\n').unwrap_or_else(|| panic!("a note, then results: {out}"));
    assert_eq!(note, "Note: Claude search rate or usage limit reached (HTTP 429); used Exa instead.");
    assert_eq!(serde_json::from_str::<Value>(rest).unwrap()[0]["title"], "Exa one");
    // Claude is now cooling: the next search goes straight to Exa.
    let out = search(&cfg, &Query::new("rust", 5)).await;
    assert!(out.starts_with("Note: Claude search rate or usage limit reached (HTTP 429) (skipped for 10 more min); used Exa instead.\n"), "{out}");
    let (_, v) = call(&app, "GET", uri, None).await;
    assert_eq!(source(&v, "anthropic")["cooling"]["reason"], "Claude search rate or usage limit reached (HTTP 429)");
    assert!(source(&v, "anthropic")["cooling"]["retry_in_s"].as_u64().unwrap() > 500);

    // ── Exa alone, out of quota ─────────────────────────────────────────
    let (st, _) = call(&app, "PUT", uri, Some(json!({"order": ["exa"]}))).await;
    assert_eq!(st, StatusCode::OK);
    let out = search(&rs::web_search_settings(), &Query::new("quota please", 5)).await;
    assert_eq!(out, "Web search failed: Exa rate limit or quota reached (HTTP 429).");

    // ── clearing the key takes Exa out of the order ─────────────────────
    let (_, v) = call(&app, "PUT", &format!("{uri}/keys/exa"), Some(json!({"api_key": ""}))).await;
    assert_eq!(v["saved"], false);
    assert!(appv3_core::credentials::snapshot().provider("exa").is_empty());
    assert_eq!(rs::web_search_settings().order, ["free"]);

    // ── treg: one key routed across its own search providers ────────────
    let (_, v) = call(&app, "GET", uri, None).await;
    assert_eq!((source(&v, "treg")["label"].as_str(), source(&v, "treg")["available"].as_bool()), (Some("treg"), Some(false)));
    assert_eq!(v["keys"]["treg"], json!({"saved": false, "hint": null, "env_pinned": false}));
    let (st, v) = call(&app, "PUT", &format!("{uri}/keys/treg"), Some(json!({"api_key": TREG_KEY}))).await;
    assert_eq!(st, StatusCode::OK, "{v}");
    assert_eq!(v, json!({"saved": true, "hint": "…3456", "env_pinned": false}));
    assert_eq!(rs::web_search_settings().order, ["treg", "free"]);
    let (_, v) = call(&app, "POST", &format!("{uri}/test"), Some(json!({"source": "treg"}))).await;
    assert_eq!((v["ok"].as_bool(), v["count"].as_i64()), (Some(true), Some(1)), "{v}");
    assert_eq!(v["results"][0]["href"], "https://one.example");
    let out = search(&rs::web_search_settings(), &Query::new("rust", 5)).await;
    assert_eq!(serde_json::from_str::<Value>(&out).unwrap()[0]["title"], "treg one");
    let (_, v) = call(&app, "PUT", &format!("{uri}/keys/treg"), Some(json!({"api_key": ""}))).await;
    assert_eq!(v["saved"], false);
    assert_eq!(rs::web_search_settings().order, ["free"]);
}
