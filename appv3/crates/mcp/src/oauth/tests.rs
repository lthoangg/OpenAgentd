use super::*;

#[test]
fn cache_files_keep_the_names_v2_stored_and_flatten_a_plugins_servers() {
    assert_eq!(cache_file_name("docs"), "docs.json");
    assert_eq!(cache_file_name("my_server-2"), "my_server-2.json");
    assert_eq!(cache_file_name("changelog-tools/github"), "changelog-tools%2Fgithub.json");
    assert_eq!(cache_file_name("lint/git.hub"), "lint%2Fgit.hub.json");
    for hostile in ["../escape", "a/../../b", "a\\b", "/abs"] {
        let file = cache_file_name(hostile);
        assert!(!file.contains('/') && !file.contains('\\'), "{file}");
    }
    assert_ne!(cache_file_name("a/b"), cache_file_name("a_b"));
}

#[test]
fn url_helpers() {
    assert_eq!(norm_http("https://Ex.COM").as_deref(), Some("https://ex.com"));
    assert_eq!(norm_http("https://ex.com/").as_deref(), Some("https://ex.com/"));
    assert_eq!(norm_http("https://ex.com:443/a/").as_deref(), Some("https://ex.com/a/"));
    assert_eq!(norm_http("HTTPS://ex.com:8443/x?y=1").as_deref(), Some("https://ex.com:8443/x?y=1"));
    assert_eq!(norm_http("https://ex.com?y=1").as_deref(), Some("https://ex.com?y=1"));
    assert_eq!(norm_http("https://ex.com/a b").as_deref(), Some("https://ex.com/a%20b"));
    assert_eq!(norm_http("ftp://ex.com"), None);
    assert_eq!(resource_url_from_server_url("HTTP://Ex.com/MCP#frag"), "http://ex.com/MCP");
    assert!(check_resource_allowed("https://a.com/mcp", "https://a.com"));
    assert!(check_resource_allowed("https://a.com/mcp", "https://a.com/mcp/"));
    assert!(!check_resource_allowed("https://a.com/api123", "https://a.com/api"));
    assert!(root_slash_variant("https://a.com/", "https://a.com"));
    assert!(!root_slash_variant("https://a.com/x", "https://a.com"));
    assert!(issuers_match("https://a.com", "https://a.com/"));
    assert!(!issuers_match("https://a.com/x", "https://a.com/x/"));
    assert_eq!(origin_issuer("https://A.com:443/mcp"), "https://a.com");
    assert_eq!(www_auth_field(Some(r#"Bearer error="insufficient_scope", scope="a b", resource_metadata=https://x/y"#), "scope").as_deref(), Some("a b"));
    assert_eq!(www_auth_field(Some(r#"Bearer resource_metadata=https://x/y, x=1"#), "resource_metadata").as_deref(), Some("https://x/y"));
}

/// The token endpoint receives the refresh token and the authorization
/// endpoint opens in the browser; a server's metadata must not send either to
/// a plain-http address that is not this machine.
#[test]
fn authorization_server_metadata_names_https_or_loopback_endpoints_only() {
    let meta =
        |endpoint: &str| AsMeta::validate_value(&json!({"issuer": "https://a.example", "authorization_endpoint": "https://a.example/authorize", "token_endpoint": endpoint}));
    assert!(meta("https://a.example/token").is_some());
    assert!(meta("http://localhost:8080/token").is_some());
    assert!(meta("http://127.0.0.1:8080/token").is_some());
    assert!(meta("http://192.168.1.5/token").is_none());
    assert!(meta("http://a.example/token").is_none());
    let prm = |servers: Value| Prm::validate(json!({"resource": "http://192.168.1.5/mcp", "authorization_servers": servers}).to_string().as_bytes());
    assert!(prm(json!(["https://a.example"])).is_some(), "the MCP server itself may be on the local network");
    assert!(prm(json!(["http://a.example"])).is_none());
}

#[test]
fn scopes() {
    let asm = AsMeta {
        issuer: "https://a".into(),
        authorization_endpoint: "https://a/auth".into(),
        token_endpoint: "https://a/tok".into(),
        registration_endpoint: None,
        scopes_supported: Some(vec!["read".into(), "offline_access".into()]),
        authorization_response_iss_parameter_supported: None,
    };
    assert_eq!(select_scopes(Some("x".into()), None, Some(&asm), &GRANT_TYPES).as_deref(), Some("x offline_access"));
    assert_eq!(select_scopes(None, None, Some(&asm), &GRANT_TYPES).as_deref(), Some("read offline_access"));
    assert_eq!(select_scopes(None, None, None, &GRANT_TYPES), None);
    assert_eq!(union_scopes(Some("a b".into()), Some("b c".into())).as_deref(), Some("a b c"));
}

#[test]
fn models() {
    let t = Token::validate(&json!({"access_token": "a", "token_type": "bearer", "expires_in": "3600"})).unwrap();
    assert_eq!(t.dump().to_string(), r#"{"access_token":"a","token_type":"Bearer","expires_in":3600,"scope":null,"refresh_token":null}"#);
    assert!(Token::validate(&json!({"access_token": "a", "token_type": "mac"})).is_err());
    let ci = validate_client_info(
        &json!({"client_id": "x", "redirect_uris": ["http://localhost:5/callback"], "client_uri": "https://Ex.com", "scope": "a b", "client_id_issued_at": "12", "logo_uri": ""}),
    )
    .unwrap();
    assert_eq!(
        Value::Object(ci).to_string(),
        r#"{"response_types":["code"],"scope":"a b","client_name":null,"client_uri":"https://ex.com","logo_uri":null,"contacts":null,"tos_uri":null,"policy_uri":null,"jwks_uri":null,"jwks":null,"software_id":null,"software_version":null,"redirect_uris":["http://localhost:5/callback"],"token_endpoint_auth_method":null,"grant_types":["authorization_code","refresh_token"],"application_type":null,"client_id":"x","client_secret":null,"client_id_issued_at":12,"client_secret_expires_at":null,"issuer":null}"#
    );
}

/// The client learns the sign-in page as soon as it is announced: a code or a
/// Cancel it sends before the flow starts waiting must still reach the flow.
#[tokio::test]
async fn a_client_code_or_cancel_that_beats_the_wait_still_reaches_it() {
    let (_gate, _) = allow_client_oauth("early-finish", None);
    let waiting = expect_client_for("early-finish", "state-early-finish");
    assert_eq!(finish_client_oauth("state-early-finish", "the-code", None), Ok("early-finish".to_string()));
    assert_eq!(waiting.wait().await.unwrap().code, "the-code");
    assert_eq!(finish_client_oauth("state-early-finish", "the-code", None), Err(FinishError::Unknown), "single use");

    let (_gate, _) = allow_client_oauth("early-cancel", None);
    let waiting = expect_client_for("early-cancel", "state-early-cancel");
    cancel_client_oauth("early-cancel");
    let err = waiting.wait().await.err().expect("a cancelled sign-in fails");
    assert!(err.to_string().contains("was cancelled"), "{err}");
}

/// Register a code wait for the client sign-in that holds `server`'s gate.
fn expect_client_for(server: &str, state: &str) -> callback::ClientWait {
    let mode = callback::mode(server).expect("a gate is open");
    let Mode::Client(c) = &*mode else { panic!("not a client sign-in") };
    callback::expect_client(server, c, state)
}

/// A request that opened the gate and was dropped mid-sign-in (the client
/// went away) must not leave it open: a background restart would then sign
/// in interactively and open a browser on this machine.
#[test]
fn dropping_a_flows_guard_closes_its_gate() {
    let gate = allow_interactive_oauth("dropped-flow");
    assert!(interactive_oauth_allowed("dropped-flow"));
    drop(gate);
    assert!(!interactive_oauth_allowed("dropped-flow"));
}

/// A flow that ends after a newer one replaced it (a desktop Connect that
/// finishes while a phone's sign-in is open) leaves the newer flow's gate
/// open and its code waiting.
#[tokio::test]
async fn an_older_flow_ending_leaves_a_newer_flow_alone() {
    let older = allow_interactive_oauth("two-flows");
    let (newer, _announced) = allow_client_oauth("two-flows", None);
    assert!(!older.is_current() && newer.is_current());
    let waiting = expect_client_for("two-flows", "state-two-flows");
    drop(older);
    assert!(interactive_oauth_allowed("two-flows"), "the older flow closed the newer one's gate");
    assert_eq!(finish_client_oauth("state-two-flows", "the-code", None), Ok("two-flows".to_string()));
    assert_eq!(waiting.wait().await.unwrap().code, "the-code");
    drop(newer);
    assert!(!interactive_oauth_allowed("two-flows"));
}

/// A flow replaced before it registered its code wait gets nothing: its
/// wait fails as cancelled instead of holding a code slot.
#[tokio::test]
async fn a_replaced_flow_waits_for_nothing() {
    let (_older, _) = allow_client_oauth("replaced-flow", None);
    let older_mode = callback::mode("replaced-flow").unwrap();
    let (_newer, _) = allow_client_oauth("replaced-flow", None);
    let Mode::Client(c) = &*older_mode else { panic!("not a client sign-in") };
    let waiting = callback::expect_client("replaced-flow", c, "state-replaced");
    assert_eq!(finish_client_oauth("state-replaced", "the-code", None), Err(FinishError::Unknown));
    assert!(waiting.wait().await.err().expect("cancelled").to_string().contains("was cancelled"));
}

/// Send the browser's redirect to a loopback listener.
async fn browser_returns(redirect_uri: &str, query: &str) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let addr = redirect_uri.trim_start_matches("http://").split('/').next().unwrap().replace("localhost", "127.0.0.1");
    let mut sock = tokio::net::TcpStream::connect(addr).await.unwrap();
    sock.write_all(format!("GET {CALLBACK_PATH}?{query} HTTP/1.1\r\nHost: localhost\r\n\r\n").as_bytes()).await.unwrap();
    let mut answer = Vec::new();
    let _ = sock.read_to_end(&mut answer).await;
}

/// A pasted address can win the race with the browser (`authorize`); the
/// loopback wait it beat is dropped, and the listener must still answer
/// the next authorization on that connection.
#[tokio::test]
async fn a_loopback_wait_that_lost_a_race_keeps_listening() {
    let callback = Loopback::bind().unwrap();
    tokio::select! {
        _ = callback.wait("s1") => panic!("nothing came back yet"),
        _ = std::future::ready(()) => {}
    }
    let (got, ()) = tokio::join!(tokio::time::timeout(std::time::Duration::from_secs(5), callback.wait("s1")), browser_returns(&callback.redirect_uri, "code=the-code&state=s1"),);
    let got = got.expect("the listener answered").expect("a code");
    assert_eq!((got.code.as_str(), got.state.as_deref()), ("the-code", Some("s1")));
    // A second authorization on the connection reads the same result.
    assert_eq!(callback.wait("s1").await.unwrap().code, "the-code");
}

/// Any page in the browser can send a request to the loopback port. One that
/// does not carry this sign-in's `state` is neither a code nor a denial, and
/// must not decide the outcome.
#[tokio::test]
async fn a_loopback_request_without_the_signins_state_is_ignored() {
    let callback = Loopback::bind().unwrap();
    let forged = async {
        browser_returns(&callback.redirect_uri, "code=forged").await;
        browser_returns(&callback.redirect_uri, "code=forged&state=other").await;
        browser_returns(&callback.redirect_uri, "error=access_denied").await;
        browser_returns(&callback.redirect_uri, "code=the-code&state=s1").await;
    };
    let (got, ()) = tokio::join!(tokio::time::timeout(std::time::Duration::from_secs(5), callback.wait("s1")), forged);
    assert_eq!(got.expect("the listener answered").expect("a code").code, "the-code");
}

/// The provider echoes `state` on a denial, so a denial still ends the sign-in.
#[tokio::test]
async fn a_denial_that_carries_the_state_ends_the_loopback_sign_in() {
    let callback = Loopback::bind().unwrap();
    let (got, ()) =
        tokio::join!(tokio::time::timeout(std::time::Duration::from_secs(5), callback.wait("s1")), browser_returns(&callback.redirect_uri, "error=access_denied&state=s1"));
    let err = got.expect("the listener answered").err().expect("a denial fails the sign-in");
    assert!(err.to_string().contains("access_denied"), "{err}");
}
