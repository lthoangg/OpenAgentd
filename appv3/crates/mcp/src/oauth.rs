//! MCP OAuth, plus the subset of the
//! `mcp` SDK (2.2) `OAuthClientProvider` auth flow it drives: PRM / AS
//! metadata discovery, dynamic client registration, PKCE authorization-code
//! grant over a loopback callback, token exchange and refresh.

use crate::client::{transport_err, McpError};
use crate::config::{resolve_secret_refs, url_for_log, OAuthConfig};
use appv3_providers::plugin::{b64url, pkce_challenge, random_bytes, urlencode};
use serde_json::{json, Map, Value};
use std::time::Duration;

mod callback;
pub use callback::{
    allow_client_oauth, allow_interactive_oauth, cancel_client_oauth, disallow_interactive_oauth, finish_client_oauth, interactive_oauth_allowed, FinishError, Relay, SignInGuard,
    CLIENT_SIGN_IN_TIMEOUT,
};
use callback::{open_browser, Loopback, Mode};
mod storage;
pub use storage::{clear_cached_oauth, has_cached_oauth_tokens};
use storage::{unresolved_secret_ref, FileTokenStorage, Renewal};

/// URL-encoded form body as ordered (name, value) pairs.
type FormPairs = Vec<(String, String)>;
/// Extra request headers for a token call.
type AuthHeaders = Vec<(&'static str, String)>;

const LATEST_PROTOCOL_VERSION: &str = "2026-07-28";
const KNOWN_PROTOCOL_VERSIONS: [&str; 5] = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25", "2026-07-28"];
const AUTH_REDIRECT_LIMIT: usize = 5;
const CALLBACK_PATH: &str = "/callback";

pub fn needs_oauth_message(name: &str) -> String {
    format!("MCP server '{name}' needs OAuth. Use Settings -> MCP -> Sign in.")
}

fn required(m: String) -> McpError {
    McpError::Transport("OAuthRequiredError", m)
}
fn flow_err(m: String) -> McpError {
    McpError::Transport("OAuthFlowError", m)
}
fn token_err(m: String) -> McpError {
    McpError::Transport("OAuthTokenError", m)
}
/// The OAuth `error` of an answer body, when the body is an OAuth error.
fn oauth_error(body: &[u8]) -> Option<String> {
    serde_json::from_slice::<Value>(body).ok()?.get("error")?.as_str().map(String::from)
}
fn reg_err(m: String) -> McpError {
    McpError::Transport("OAuthRegistrationError", m)
}

pub fn has_resolved_client_id(oauth: Option<&OAuthConfig>) -> bool {
    let Some(raw) = oauth.and_then(|o| o.client_id.as_deref()).filter(|s| !s.is_empty()) else { return false };
    let id = resolve_secret_refs(raw);
    !id.is_empty() && !unresolved_secret_ref(raw, &id)
}

// ── URL helpers (urllib.parse / pydantic AnyHttpUrl semantics) ──────────────

#[derive(Debug, Clone, Default, PartialEq)]
struct Split {
    scheme: String,
    netloc: String,
    path: String,
    query: String,
    fragment: String,
}

/// `urllib.parse.urlsplit`.
fn urlsplit(url: &str) -> Split {
    let mut s = Split::default();
    let mut rest = url;
    if let Some(i) = rest.find(':') {
        let cand = &rest[..i];
        if !cand.is_empty() && cand.chars().next().unwrap().is_ascii_alphabetic() && cand.chars().all(|c| c.is_ascii_alphanumeric() || "+-.".contains(c)) {
            s.scheme = cand.to_ascii_lowercase();
            rest = &rest[i + 1..];
        }
    }
    if let Some(r) = rest.strip_prefix("//") {
        let end = r.find(['/', '?', '#']).unwrap_or(r.len());
        s.netloc = r[..end].to_string();
        rest = &r[end..];
    }
    if let Some((a, f)) = rest.split_once('#') {
        s.fragment = f.to_string();
        rest = a;
    }
    if let Some((a, q)) = rest.split_once('?') {
        s.query = q.to_string();
        rest = a;
    }
    s.path = rest.to_string();
    s
}

/// `f"{parsed.scheme}://{parsed.netloc}"`.
fn base_url(url: &str) -> String {
    let p = urlsplit(url);
    format!("{}://{}", p.scheme, p.netloc)
}

/// `str(AnyHttpUrl(url))` with `url_preserve_empty_path=True`; `None` when invalid.
fn norm_url(raw: &str, http_only: bool) -> Option<String> {
    let raw = raw.trim();
    let u = url::Url::parse(raw).ok()?;
    if http_only && !matches!(u.scheme(), "http" | "https") {
        return None;
    }
    if http_only && u.host_str().map(|h| h.is_empty()).unwrap_or(true) {
        return None;
    }
    let empty_path = u.has_authority() && urlsplit(raw).path.is_empty();
    let head = &u[..url::Position::BeforePath];
    let tail = &u[url::Position::AfterPath..];
    Some(format!("{head}{}{tail}", if empty_path { "" } else { u.path() }))
}

fn norm_http(raw: &str) -> Option<String> {
    norm_url(raw, true)
}

/// [`norm_http`] for an address the sign-in sends secrets to or opens: plain `http` only for this machine.
fn norm_secure_http(raw: &str) -> Option<String> {
    let url = norm_http(raw)?;
    let parsed = url::Url::parse(&url).ok()?;
    (parsed.scheme() == "https" || parsed.host_str().is_some_and(|h| appv3_core::auth::is_loopback_host(h.trim_start_matches('[').trim_end_matches(']')))).then_some(url)
}

/// `resource_url_from_server_url`.
fn resource_url_from_server_url(url: &str) -> String {
    let p = urlsplit(url);
    let mut out = String::new();
    if !p.scheme.is_empty() {
        out.push_str(&p.scheme.to_lowercase());
        out.push(':');
    }
    if !p.netloc.is_empty() || p.scheme.is_empty() && p.path.starts_with("//") || matches!(p.scheme.as_str(), "http" | "https") {
        out.push_str("//");
        out.push_str(&p.netloc.to_lowercase());
    }
    out.push_str(&p.path);
    if !p.query.is_empty() {
        out.push('?');
        out.push_str(&p.query);
    }
    out
}

/// `check_resource_allowed`.
fn check_resource_allowed(requested: &str, configured: &str) -> bool {
    let (r, c) = (urlsplit(requested), urlsplit(configured));
    if r.scheme.to_lowercase() != c.scheme.to_lowercase() || r.netloc.to_lowercase() != c.netloc.to_lowercase() {
        return false;
    }
    let slash = |p: &str| if p.ends_with('/') { p.to_string() } else { format!("{p}/") };
    slash(&r.path).starts_with(&slash(&c.path))
}

/// Whether `left` and `right` are root-slash variants of each other.
fn root_slash_variant(left: &str, right: &str) -> bool {
    let (l, r) = (urlsplit(left), urlsplit(right));
    left != right
        && matches!(l.path.as_str(), "" | "/")
        && matches!(r.path.as_str(), "" | "/")
        && l.query.is_empty()
        && l.fragment.is_empty()
        && r.query.is_empty()
        && r.fragment.is_empty()
        && l.scheme == r.scheme
        && l.netloc == r.netloc
}

/// `issuers_match`.
fn issuers_match(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    let (shorter, longer) = if a.len() <= b.len() { (a, b) } else { (b, a) };
    longer == format!("{shorter}/") && shorter == base_url(shorter)
}

/// Origin-only issuer URL for a server URL.
fn origin_issuer(server_url: &str) -> String {
    let b = base_url(server_url);
    norm_http(&b).unwrap_or(b)
}

/// `extract_field_from_www_auth`.
fn www_auth_field(header: Option<&str>, field: &str) -> Option<String> {
    let h = header.filter(|h| !h.is_empty())?;
    let re = regex::Regex::new(&format!(r#"{}=(?:"([^"]+)"|([^\s,]+))"#, regex::escape(field))).ok()?;
    let c = re.captures(h)?;
    c.get(1).or_else(|| c.get(2)).map(|m| m.as_str().to_string())
}

/// `urllib.parse.quote(s, safe="")`.
fn quote_all(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'.' | b'-' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Python `repr()` of an optional string.
fn repr_opt(s: Option<&str>) -> String {
    s.map(crate::config::py_repr_str).unwrap_or_else(|| "None".into())
}

fn is_version_at_least(version: Option<&str>, minimum: &str) -> bool {
    let Some(v) = version else { return false };
    let (Some(a), Some(b)) = (KNOWN_PROTOCOL_VERSIONS.iter().position(|x| *x == v), KNOWN_PROTOCOL_VERSIONS.iter().position(|x| *x == minimum)) else { return false };
    a >= b
}

// ── models (pydantic validation + `model_dump(mode="json")`) ────────────────

fn verr(model: &str, field: &str, msg: &str) -> String {
    format!("1 validation error for {model}\n{field}\n  {msg}")
}

/// Lax pydantic `int`.
fn lax_int(v: &Value) -> Option<i64> {
    match v {
        Value::Bool(b) => Some(*b as i64),
        Value::Number(n) => n.as_i64().or_else(|| n.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64)),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

fn lax_bool(v: &Value) -> Option<bool> {
    match v {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => match n.as_f64() {
            Some(0.0) => Some(false),
            Some(1.0) => Some(true),
            _ => None,
        },
        Value::String(s) => match s.to_lowercase().as_str() {
            "0" | "off" | "f" | "false" | "n" | "no" => Some(false),
            "1" | "on" | "t" | "true" | "y" | "yes" => Some(true),
            _ => None,
        },
        _ => None,
    }
}

fn str_list(v: &Value) -> Option<Vec<String>> {
    v.as_array()?.iter().map(|x| x.as_str().map(String::from)).collect()
}

#[derive(Debug, Clone, PartialEq)]
struct Token {
    access_token: String,
    expires_in: Option<i64>,
    scope: Option<String>,
    refresh_token: Option<String>,
}

impl Token {
    fn validate(v: &Value) -> Result<Token, String> {
        const M: &str = "OAuthToken";
        let Some(o) = v.as_object() else { return Err(verr(M, "", "Input should be a valid dictionary or instance of OAuthToken")) };
        let opt_str = |k: &str| -> Result<Option<String>, String> {
            match o.get(k) {
                None | Some(Value::Null) => Ok(None),
                Some(Value::String(s)) => Ok(Some(s.clone())),
                Some(_) => Err(verr(M, k, "Input should be a valid string")),
            }
        };
        let access_token = match o.get("access_token") {
            Some(Value::String(s)) => s.clone(),
            None => return Err(verr(M, "access_token", "Field required")),
            Some(_) => return Err(verr(M, "access_token", "Input should be a valid string")),
        };
        match o.get("token_type") {
            None => {}
            Some(Value::String(s)) if s.to_lowercase() == "bearer" => {}
            Some(_) => return Err(verr(M, "token_type", "Input should be 'Bearer'")),
        }
        let expires_in = match o.get("expires_in") {
            None | Some(Value::Null) => None,
            Some(x) => Some(lax_int(x).ok_or_else(|| verr(M, "expires_in", "Input should be a valid integer"))?),
        };
        Ok(Token { access_token, expires_in, scope: opt_str("scope")?, refresh_token: opt_str("refresh_token")? })
    }

    fn dump(&self) -> Value {
        json!({"access_token": self.access_token, "token_type": "Bearer", "expires_in": self.expires_in, "scope": self.scope, "refresh_token": self.refresh_token})
    }
}

/// `OAuthClientInformationFull.model_validate(raw).model_dump(mode="json")`.
fn validate_client_info(v: &Value) -> Result<Map<String, Value>, String> {
    const M: &str = "OAuthClientInformationFull";
    let Some(src) = v.as_object() else { return Err(verr(M, "", "Input should be a valid dictionary or instance of OAuthClientInformationFull")) };
    // Placeholder members (null / "") read as omitted.
    let o: Map<String, Value> = src.iter().filter(|(_, v)| !v.is_null() && v.as_str() != Some("")).map(|(k, v)| (k.clone(), v.clone())).collect();
    let mut out = Map::new();
    let s = |k: &str| -> Result<Value, String> {
        match o.get(k) {
            None => Ok(Value::Null),
            Some(Value::String(s)) => Ok(json!(s)),
            Some(_) => Err(verr(M, k, "Input should be a valid string")),
        }
    };
    let url = |k: &str| -> Result<Value, String> {
        match o.get(k) {
            None => Ok(Value::Null),
            Some(Value::String(s)) => norm_http(s).map(Value::String).ok_or_else(|| verr(M, k, "Input should be a valid URL")),
            Some(_) => Err(verr(M, k, "URL input should be a string or URL")),
        }
    };
    let list = |k: &str, default: Value| -> Result<Value, String> {
        match o.get(k) {
            None => Ok(default),
            Some(x) => str_list(x).map(|l| json!(l)).ok_or_else(|| verr(M, k, "Input should be a valid list")),
        }
    };
    let int = |k: &str| -> Result<Value, String> {
        match o.get(k) {
            None => Ok(Value::Null),
            Some(x) => lax_int(x).map(|i| json!(i)).ok_or_else(|| verr(M, k, "Input should be a valid integer")),
        }
    };
    out.insert("response_types".into(), list("response_types", json!(["code"]))?);
    out.insert("scope".into(), s("scope")?);
    out.insert("client_name".into(), s("client_name")?);
    out.insert("client_uri".into(), url("client_uri")?);
    out.insert("logo_uri".into(), url("logo_uri")?);
    out.insert("contacts".into(), list("contacts", Value::Null)?);
    out.insert("tos_uri".into(), url("tos_uri")?);
    out.insert("policy_uri".into(), url("policy_uri")?);
    out.insert("jwks_uri".into(), url("jwks_uri")?);
    out.insert("jwks".into(), o.get("jwks").cloned().unwrap_or(Value::Null));
    out.insert("software_id".into(), s("software_id")?);
    out.insert("software_version".into(), s("software_version")?);
    let redirect = match o.get("redirect_uris") {
        None => Value::Null,
        Some(x) => {
            let l = str_list(x).ok_or_else(|| verr(M, "redirect_uris", "Input should be a valid list"))?;
            json!(l.iter().map(|u| norm_url(u, false).ok_or_else(|| verr(M, "redirect_uris", "Input should be a valid URL"))).collect::<Result<Vec<_>, _>>()?)
        }
    };
    out.insert("redirect_uris".into(), redirect);
    out.insert("token_endpoint_auth_method".into(), s("token_endpoint_auth_method")?);
    out.insert("grant_types".into(), list("grant_types", json!(["authorization_code", "refresh_token"]))?);
    out.insert("application_type".into(), s("application_type")?);
    let cid = s("client_id")?;
    if cid.is_null() {
        return Err(verr(M, "client_id", "Field required"));
    }
    out.insert("client_id".into(), cid);
    out.insert("client_secret".into(), s("client_secret")?);
    out.insert("client_id_issued_at".into(), int("client_id_issued_at")?);
    out.insert("client_secret_expires_at".into(), int("client_secret_expires_at")?);
    out.insert("issuer".into(), s("issuer")?);
    Ok(out)
}

fn ci_str<'a>(ci: &'a Map<String, Value>, k: &str) -> Option<&'a str> {
    ci.get(k).and_then(|v| v.as_str())
}

#[derive(Debug, Clone)]
struct AsMeta {
    issuer: String,
    authorization_endpoint: String,
    token_endpoint: String,
    registration_endpoint: Option<String>,
    scopes_supported: Option<Vec<String>>,
    authorization_response_iss_parameter_supported: Option<bool>,
}

fn opt_url(o: &Map<String, Value>, k: &str) -> Result<Option<String>, ()> {
    opt_with(o, k, norm_http)
}

/// [`opt_url`] for an endpoint of the authorization server.
fn opt_endpoint(o: &Map<String, Value>, k: &str) -> Result<Option<String>, ()> {
    opt_with(o, k, norm_secure_http)
}

fn opt_with(o: &Map<String, Value>, k: &str, norm: fn(&str) -> Option<String>) -> Result<Option<String>, ()> {
    match o.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => norm(s).map(Some).ok_or(()),
        Some(_) => Err(()),
    }
}

fn opt_list(o: &Map<String, Value>, k: &str) -> Result<Option<Vec<String>>, ()> {
    match o.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(x) => str_list(x).map(Some).ok_or(()),
    }
}

fn opt_bool(o: &Map<String, Value>, k: &str) -> Result<Option<bool>, ()> {
    match o.get(k) {
        None | Some(Value::Null) => Ok(None),
        Some(x) => lax_bool(x).map(Some).ok_or(()),
    }
}

impl AsMeta {
    /// `OAuthMetadata.model_validate`; `None` on a validation error.
    fn validate_value(v: &Value) -> Option<AsMeta> {
        let o = v.as_object()?;
        let req = |k: &str| opt_endpoint(o, k).ok().flatten();
        for k in ["service_documentation", "op_policy_uri", "op_tos_uri", "revocation_endpoint", "introspection_endpoint"] {
            opt_url(o, k).ok()?;
        }
        for k in [
            "response_modes_supported",
            "grant_types_supported",
            "token_endpoint_auth_methods_supported",
            "token_endpoint_auth_signing_alg_values_supported",
            "ui_locales_supported",
            "revocation_endpoint_auth_methods_supported",
            "revocation_endpoint_auth_signing_alg_values_supported",
            "introspection_endpoint_auth_methods_supported",
            "introspection_endpoint_auth_signing_alg_values_supported",
            "code_challenge_methods_supported",
            "authorization_grant_profiles_supported",
        ] {
            opt_list(o, k).ok()?;
        }
        opt_bool(o, "client_id_metadata_document_supported").ok()?;
        if o.get("response_types_supported").is_some() {
            str_list(&o["response_types_supported"])?;
        }
        Some(AsMeta {
            issuer: req("issuer")?,
            authorization_endpoint: req("authorization_endpoint")?,
            token_endpoint: req("token_endpoint")?,
            registration_endpoint: opt_endpoint(o, "registration_endpoint").ok()?,
            scopes_supported: opt_list(o, "scopes_supported").ok()?,
            authorization_response_iss_parameter_supported: opt_bool(o, "authorization_response_iss_parameter_supported").ok()?,
        })
    }
}

#[derive(Debug, Clone)]
struct Prm {
    resource: String,
    authorization_servers: Vec<String>,
    scopes_supported: Option<Vec<String>>,
}

impl Prm {
    fn validate(body: &[u8]) -> Option<Prm> {
        let v: Value = serde_json::from_slice(body).ok()?;
        let o = v.as_object()?;
        for k in ["jwks_uri", "resource_documentation", "resource_policy_uri", "resource_tos_uri"] {
            opt_url(o, k).ok()?;
        }
        for k in ["bearer_methods_supported", "resource_signing_alg_values_supported", "authorization_details_types_supported", "dpop_signing_alg_values_supported"] {
            opt_list(o, k).ok()?;
        }
        for k in ["tls_client_certificate_bound_access_tokens", "dpop_bound_access_tokens_required"] {
            opt_bool(o, k).ok()?;
        }
        match o.get("resource_name") {
            None | Some(Value::Null) | Some(Value::String(_)) => {}
            _ => return None,
        }
        let servers = o.get("authorization_servers")?.as_array()?;
        if servers.is_empty() {
            return None;
        }
        let authorization_servers = servers.iter().map(|s| s.as_str().and_then(norm_secure_http)).collect::<Option<Vec<_>>>()?;
        Some(Prm { resource: opt_url(o, "resource").ok().flatten()?, authorization_servers, scopes_supported: opt_list(o, "scopes_supported").ok()? })
    }
}

// ── auth-flow HTTP ──────────────────────────────────────────────────────────

struct AuthReq {
    method: reqwest::Method,
    url: String,
    headers: Vec<(&'static str, String)>,
    body: Option<Vec<u8>>,
}

impl AuthReq {
    fn metadata(url: String) -> AuthReq {
        AuthReq { method: reqwest::Method::GET, url, headers: vec![("mcp-protocol-version", LATEST_PROTOCOL_VERSION.into())], body: None }
    }
    fn form(url: String, data: &[(String, String)], extra: Vec<(&'static str, String)>) -> AuthReq {
        let pairs: Vec<(&str, &str)> = data.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        let mut headers = vec![("content-type", "application/x-www-form-urlencoded".to_string())];
        headers.extend(extra);
        AuthReq { method: reqwest::Method::POST, url, headers, body: Some(urlencode(&pairs).into_bytes()) }
    }
}

struct Resp {
    status: u16,
    headers: reqwest::header::HeaderMap,
    body: Vec<u8>,
    url: url::Url,
}

impl Resp {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }
    fn location(&self) -> Option<url::Url> {
        if !matches!(self.status, 301 | 302 | 303 | 307 | 308) {
            return None;
        }
        let loc = self.headers.get("location")?.to_str().ok()?;
        self.url.join(loc).ok()
    }
}

/// `redirect_note`.
fn redirect_note(r: &Resp) -> String {
    let Some(mut loc) = r.location() else { return String::new() };
    let _ = loc.set_username("");
    let _ = loc.set_password(None);
    loc.set_query(None);
    loc.set_fragment(None);
    format!(" (redirected to {loc}; not followed)")
}

/// `next_request_within_origin`.
fn next_within_origin(method: &reqwest::Method, r: &Resp) -> Option<url::Url> {
    let next = r.location()?;
    let next_method = match r.status {
        303 if method != reqwest::Method::HEAD => reqwest::Method::GET,
        301 | 302 if method == reqwest::Method::POST => reqwest::Method::GET,
        _ => method.clone(),
    };
    if next_method != *method {
        return None;
    }
    let sent = &r.url;
    let userinfo = |u: &url::Url| (u.username().to_string(), u.password().map(String::from));
    if (!next.username().is_empty() || next.password().is_some()) && userinfo(&next) != userinfo(sent) {
        return None;
    }
    let same = sent.scheme() == next.scheme() && sent.host_str() == next.host_str() && sent.port() == next.port();
    let upgrade = sent.host_str() == next.host_str() && sent.scheme() == "http" && sent.port().is_none() && next.scheme() == "https" && next.port().is_none();
    (same || upgrade).then_some(next)
}

// ── provider ────────────────────────────────────────────────────────────────

struct Ctx {
    scope: Option<String>,
    prm: Option<Prm>,
    oauth_metadata: Option<AsMeta>,
    auth_server_url: Option<String>,
    protocol_version: Option<String>,
    client_info: Option<Map<String, Value>>,
    tokens: Option<Token>,
    expiry: Option<f64>,
    /// What the stored tokens need to renew, as the cache file held it.
    stored: Renewal,
    initialized: bool,
}

fn now_f() -> f64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs_f64()).unwrap_or(0.0)
}

impl Ctx {
    fn token_valid(&self) -> bool {
        self.tokens.as_ref().map(|t| !t.access_token.is_empty()).unwrap_or(false) && self.expiry.map(|e| now_f() <= e).unwrap_or(true)
    }
    fn access_token(&self) -> Option<String> {
        self.tokens.as_ref().map(|t| t.access_token.clone()).filter(|t| !t.is_empty())
    }
    fn can_refresh(&self) -> bool {
        self.tokens.as_ref().and_then(|t| t.refresh_token.as_deref()).map(|r| !r.is_empty()).unwrap_or(false) && self.client_info.is_some()
    }
    fn clear_tokens(&mut self) {
        self.tokens = None;
        self.expiry = None;
    }
    fn include_resource(&self) -> bool {
        self.prm.is_some() || is_version_at_least(self.protocol_version.as_deref(), "2025-06-18")
    }
    fn resource_url(&self, server_url: &str) -> String {
        let resource = resource_url_from_server_url(server_url);
        let mut named = self.prm.as_ref().map(|p| p.resource.as_str()).into_iter().chain(self.stored.resource.as_deref());
        named.find(|r| check_resource_allowed(&resource, r)).map(str::to_string).unwrap_or(resource)
    }
    fn expected_issuer(&self, server_url: &str) -> String {
        self.auth_server_url.clone().unwrap_or_else(|| origin_issuer(server_url))
    }
    fn token_endpoint(&self, server_url: &str) -> String {
        match &self.oauth_metadata {
            Some(m) => m.token_endpoint.clone(),
            // A stored endpoint passed the same checks a discovered one gets.
            None => match &self.stored.token_endpoint {
                Some(e) => e.clone(),
                None => format!("{}/token", base_url(server_url)),
            },
        }
    }
    /// `prepare_token_auth`.
    fn prepare_token_auth(&self, mut data: FormPairs) -> Result<(FormPairs, AuthHeaders), McpError> {
        let mut headers = vec![];
        let Some(ci) = &self.client_info else { return Ok((data, headers)) };
        let method = ci_str(ci, "token_endpoint_auth_method");
        let secret = ci_str(ci, "client_secret").filter(|s| !s.is_empty());
        let client_id = ci_str(ci, "client_id").unwrap_or("");
        match (method, secret) {
            (Some("client_secret_basic"), Some(sec)) => {
                let creds = format!("{}:{}", quote_all(client_id), quote_all(sec));
                use base64::Engine;
                headers.push(("authorization", format!("Basic {}", base64::engine::general_purpose::STANDARD.encode(creds))));
                data.retain(|(k, _)| k != "client_secret");
            }
            (Some("client_secret_post"), Some(sec)) => {
                set_pair(&mut data, "client_id", client_id);
                set_pair(&mut data, "client_secret", sec);
            }
            (m, _) if !matches!(m, None | Some("none" | "client_secret_post" | "client_secret_basic" | "private_key_jwt")) => {
                return Err(token_err(format!("Registered client uses unsupported token_endpoint_auth_method {}", repr_opt(m))));
            }
            _ => {}
        }
        Ok((data, headers))
    }
}

fn set_pair(data: &mut Vec<(String, String)>, k: &str, v: &str) {
    match data.iter_mut().find(|(n, _)| n == k) {
        Some(p) => p.1 = v.to_string(),
        None => data.push((k.to_string(), v.to_string())),
    }
}

/// `get_client_metadata_scopes`.
fn select_scopes(www_scope: Option<String>, prm: Option<&Prm>, asm: Option<&AsMeta>, grant_types: &[&str]) -> Option<String> {
    let mut selected =
        www_scope.or_else(|| prm.and_then(|p| p.scopes_supported.as_ref()).map(|s| s.join(" "))).or_else(|| asm.and_then(|a| a.scopes_supported.as_ref()).map(|s| s.join(" ")))?;
    if asm.and_then(|a| a.scopes_supported.as_ref()).map(|s| s.iter().any(|x| x == "offline_access")).unwrap_or(false)
        && grant_types.contains(&"refresh_token")
        && !selected.split_whitespace().any(|s| s == "offline_access")
    {
        selected.push_str(" offline_access");
    }
    Some(selected)
}

/// `union_scopes`.
fn union_scopes(prev: Option<String>, new: Option<String>) -> Option<String> {
    let Some(p) = prev.filter(|s| !s.is_empty()) else { return new };
    let Some(n) = new.filter(|s| !s.is_empty()) else { return Some(p) };
    let mut merged: Vec<String> = p.split_whitespace().map(String::from).collect();
    for s in n.split_whitespace() {
        if !merged.iter().any(|m| m == s) {
            merged.push(s.to_string());
        }
    }
    Some(merged.join(" "))
}

const GRANT_TYPES: [&str; 2] = ["authorization_code", "refresh_token"];

/// What one renewal attempt concluded.
enum Renewed {
    /// New tokens are in place; the request may go again.
    Done,
    /// The server rejected the renewal: the sign-in is gone.
    Rejected,
    /// The endpoint is unreachable or unwell: the tokens stay; retryable, no sign-in.
    Unavailable(McpError),
}

/// One server's renewals run one at a time in this process: two would spend the same rotating refresh token twice.
fn renew_lock(name: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    static LOCKS: std::sync::OnceLock<std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<tokio::sync::Mutex<()>>>>> = std::sync::OnceLock::new();
    let map = LOCKS.get_or_init(Default::default);
    let mut guard = map.lock().unwrap();
    guard.entry(name.to_string()).or_default().clone()
}

pub struct OAuthProvider {
    name: String,
    server_url: String,
    auth_method: &'static str,
    storage: FileTokenStorage,
    callback: Loopback,
    http: reqwest::Client,
    ctx: tokio::sync::Mutex<Ctx>,
}

/// `build_oauth_provider` — `None` when the server has no `oauth` block.
pub fn build_oauth_provider(name: &str, url: &str, oauth: Option<&OAuthConfig>) -> Result<Option<OAuthProvider>, McpError> {
    let Some(oauth) = oauth else { return Ok(None) };
    let callback = Loopback::bind()?;
    let http = crate::client_builder()
        .connect_timeout(Duration::from_secs(30))
        .read_timeout(Duration::from_secs(300))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(transport_err)?;
    let auth_method = if oauth.client_secret.as_deref().map(|s| !s.is_empty()).unwrap_or(false) { "client_secret_post" } else { "none" };
    Ok(Some(OAuthProvider {
        name: name.to_string(),
        server_url: url.to_string(),
        auth_method,
        storage: FileTokenStorage::at(name, oauth.clone(), !crate::project::is_project_key(name)),
        callback,
        http,
        ctx: tokio::sync::Mutex::new(Ctx {
            scope: None,
            prm: None,
            oauth_metadata: None,
            auth_server_url: None,
            protocol_version: None,
            client_info: None,
            tokens: None,
            expiry: None,
            stored: Renewal::default(),
            initialized: false,
        }),
    }))
}

fn add_auth(token: Option<&str>, req: &mut reqwest::Request) {
    if let Some(v) = token.and_then(|t| reqwest::header::HeaderValue::from_str(&format!("Bearer {t}")).ok()) {
        req.headers_mut().insert(reqwest::header::AUTHORIZATION, v);
    }
}

impl OAuthProvider {
    pub fn redirect_uri(&self) -> &str {
        &self.callback.redirect_uri
    }

    /// The `redirect_uri` this sign-in uses: the relay page for another device, else the loopback listener.
    fn flow_redirect(&self) -> (String, Option<Relay>) {
        let relay = match callback::mode(&self.name).as_deref() {
            Some(Mode::Client(c)) => c.relay.clone(),
            _ => None,
        };
        let uri = relay.as_ref().map(|r| r.redirect_uri.clone()).unwrap_or_else(|| self.callback.redirect_uri.clone());
        (uri, relay)
    }

    async fn exec(&self, r: &AuthReq, url: &url::Url) -> Result<Resp, McpError> {
        let mut b = self.http.request(r.method.clone(), url.clone());
        for (k, v) in &r.headers {
            b = b.header(*k, v);
        }
        if let Some(body) = &r.body {
            b = b.body(body.clone());
        }
        let resp = b.send().await.map_err(transport_err)?;
        let status = resp.status().as_u16();
        let headers = resp.headers().clone();
        let final_url = resp.url().clone();
        let body = resp.bytes().await.map_err(transport_err)?.to_vec();
        Ok(Resp { status, headers, body, url: final_url })
    }

    /// Send one auth-flow request, following in-origin redirects (`RedirectAwareAuth`).
    async fn send_auth(&self, r: AuthReq) -> Result<Resp, McpError> {
        let url = url::Url::parse(&r.url).map_err(|e| McpError::Transport("UnsupportedProtocol", format!("{e}: {}", r.url)))?;
        let mut resp = self.exec(&r, &url).await?;
        for _ in 0..AUTH_REDIRECT_LIMIT {
            let Some(next) = next_within_origin(&r.method, &resp) else { break };
            resp = self.exec(&r, &next).await?;
        }
        Ok(resp)
    }

    fn initialize(&self, ctx: &mut Ctx) -> Result<(), McpError> {
        ctx.tokens = self.storage.get_tokens()?;
        ctx.client_info = self.storage.get_client_info()?;
        ctx.stored = self.storage.get_renewal()?;
        ctx.expiry = ctx.stored.expires_at;
        ctx.initialized = true;
        Ok(())
    }

    /// Store the tokens with what renewing them needs, in one write.
    fn save_tokens(&self, ctx: &mut Ctx, t: Token) -> Result<(), McpError> {
        let expires_at = t.expires_in.map(|s| now_f() + s as f64);
        let renewal = Renewal {
            expires_at,
            token_endpoint: ctx.oauth_metadata.as_ref().map(|m| m.token_endpoint.clone()).or_else(|| ctx.stored.token_endpoint.clone()),
            resource: ctx.prm.as_ref().map(|p| p.resource.clone()).or_else(|| ctx.stored.resource.clone()),
        };
        self.storage.set_tokens(&t, &renewal)?;
        ctx.stored = renewal;
        ctx.expiry = expires_at;
        ctx.tokens = Some(t);
        Ok(())
    }

    /// Renew once; storage is re-read under the lock, so a rotated refresh token is not spent twice.
    async fn renew(&self, ctx: &mut Ctx) -> Renewed {
        let lock = renew_lock(&self.name);
        let _guard = lock.lock().await;
        match self.storage.get_tokens() {
            Ok(Some(stored)) => {
                let replaced = match (ctx.tokens.as_ref().and_then(|t| t.refresh_token.as_deref()), stored.refresh_token.as_deref()) {
                    (Some(mine), Some(theirs)) => !appv3_core::auth::constant_time_eq(mine, theirs),
                    _ => false,
                };
                if replaced {
                    ctx.tokens = Some(stored);
                    if let Ok(renewal) = self.storage.get_renewal() {
                        ctx.expiry = renewal.expires_at;
                        ctx.stored = renewal;
                    }
                }
            }
            Ok(None) => {}
            // A re-read that fails leaves this process's tokens in place; no value is logged.
            Err(_) => tracing::debug!("mcp_oauth_storage_reread_failed"),
        }
        if !ctx.can_refresh() {
            return Renewed::Rejected;
        }
        let req = match self.refresh_request(ctx) {
            Ok(r) => r,
            Err(e) => return Renewed::Unavailable(e),
        };
        let resp = match self.send_auth(req).await {
            Ok(r) => r,
            // The endpoint could not be reached: the tokens stay.
            Err(e) => return Renewed::Unavailable(e),
        };
        match self.handle_refresh_response(ctx, &resp) {
            Ok(true) => Renewed::Done,
            Ok(false) => Renewed::Rejected,
            Err(e) => Renewed::Unavailable(e),
        }
    }

    /// `async_auth_flow` for one transport request. The flow lock is held only
    /// while the sign-in is read or changed, never while the server answers:
    /// it may take minutes over one call, and the others must not wait for
    /// it. `started` fires at the first answer, for a caller that wants its
    /// next request to arrive after this one; the protocol does not need it.
    pub async fn send(&self, client: &reqwest::Client, req: reqwest::Request, mut started: Option<tokio::sync::oneshot::Sender<()>>) -> Result<reqwest::Response, McpError> {
        let mut token = {
            let mut ctx = self.ctx.lock().await;
            if !ctx.initialized {
                self.initialize(&mut ctx)?;
            }
            ctx.protocol_version = req.headers().get("mcp-protocol-version").and_then(|v| v.to_str().ok()).map(String::from);
            if !ctx.token_valid() && ctx.can_refresh() {
                match self.renew(&mut ctx).await {
                    Renewed::Done => {}
                    Renewed::Rejected => ctx.initialized = false,
                    Renewed::Unavailable(e) => return Err(e),
                }
            }
            ctx.token_valid().then(|| ctx.access_token()).flatten()
        };
        // Each way to a new token is tried once, in this order.
        let (mut took_newer, mut renewed, mut signed_in) = (false, false, false);
        loop {
            let mut attempt = req.try_clone().ok_or_else(|| McpError::Transport("RuntimeError", "request body is not replayable".into()))?;
            add_auth(token.as_deref(), &mut attempt);
            let resp = client.execute(attempt).await.map_err(transport_err)?;
            if let Some(tx) = started.take() {
                let _ = tx.send(());
            }
            let status = resp.status().as_u16();
            let www = resp.headers().get("www-authenticate").and_then(|v| v.to_str().ok()).map(String::from);
            let step_up = status == 403 && www_auth_field(www.as_deref(), "error").as_deref() == Some("insufficient_scope");
            if signed_in || (status != 401 && !step_up) {
                return Ok(resp);
            }
            drop(resp);
            let mut ctx = self.ctx.lock().await;
            // Another request got a new token while this one was away.
            let newer = ctx.token_valid() && ctx.access_token().is_some_and(|now| !token.as_deref().is_some_and(|sent| appv3_core::auth::constant_time_eq(sent, &now)));
            let mut sign_in = true;
            if newer && !took_newer {
                took_newer = true;
                sign_in = false;
            } else if status == 401 && !renewed && ctx.can_refresh() {
                // A 401 the stored sign-in may still answer. An outage at the
                // token endpoint keeps the tokens and fails retryably.
                renewed = true;
                match self.renew(&mut ctx).await {
                    Renewed::Done => sign_in = false,
                    Renewed::Rejected => ctx.initialized = false,
                    Renewed::Unavailable(e) => return Err(e),
                }
            }
            if sign_in {
                if let Err(e) = self.full_flow(&mut ctx, status, www.as_deref(), step_up).await {
                    tracing::error!("OAuth flow error: {}", e.formatted());
                    return Err(e);
                }
                signed_in = true;
            }
            token = ctx.access_token();
        }
    }

    fn refresh_request(&self, ctx: &Ctx) -> Result<AuthReq, McpError> {
        let rt = ctx.tokens.as_ref().and_then(|t| t.refresh_token.clone()).ok_or_else(|| token_err("No refresh token available".into()))?;
        let cid = ctx.client_info.as_ref().and_then(|c| ci_str(c, "client_id")).filter(|s| !s.is_empty()).ok_or_else(|| token_err("No client info available".into()))?;
        let mut data = vec![("grant_type".to_string(), "refresh_token".to_string()), ("refresh_token".into(), rt), ("client_id".into(), cid.to_string())];
        if ctx.include_resource() {
            data.push(("resource".into(), ctx.resource_url(&self.server_url)));
        }
        let (data, headers) = ctx.prepare_token_auth(data)?;
        Ok(AuthReq::form(ctx.token_endpoint(&self.server_url), &data, headers))
    }

    fn handle_refresh_response(&self, ctx: &mut Ctx, resp: &Resp) -> Result<bool, McpError> {
        if resp.status == 200 {
            let parsed = serde_json::from_slice::<Value>(&resp.body).map_err(|e| e.to_string()).and_then(|v| Token::validate(&v));
            let mut t = match parsed {
                Ok(t) => t,
                // A malformed answer is not a verdict: the tokens stay, and the next try renews again.
                Err(_) => {
                    tracing::error!("Invalid refresh response");
                    return Err(token_err("Token renewal answer was not a valid token".into()));
                }
            };
            if let Some(prior) = &ctx.tokens {
                if t.scope.is_none() {
                    t.scope = prior.scope.clone();
                }
                if t.refresh_token.is_none() {
                    t.refresh_token = prior.refresh_token.clone();
                }
            }
            self.save_tokens(ctx, t)?;
            return Ok(true);
        }
        // A verdict on the sign-in comes from the endpoint itself: 400, 401, or another 4xx whose body is `invalid_grant`.
        if resp.status == 400 || resp.status == 401 || (matches!(resp.status, 400..=499) && oauth_error(&resp.body).as_deref() == Some("invalid_grant")) {
            // The server turned the sign-in down. Only what this renewal spent
            // is cleared: another writer may have stored rotated tokens since.
            tracing::warn!("Token refresh rejected: {}{}", resp.status, redirect_note(resp));
            let spent = ctx.tokens.as_ref().and_then(|t| t.refresh_token.clone());
            let Some(stored) = self.storage.clear_spent(spent.as_deref())? else {
                ctx.clear_tokens();
                return Ok(false);
            };
            // Another writer renewed since: what is stored now is the sign-in.
            tracing::debug!("Renewal was rejected, but the stored sign-in changed; taking what is stored");
            ctx.tokens = Some(stored);
            ctx.stored = self.storage.get_renewal().unwrap_or_default();
            ctx.expiry = ctx.stored.expires_at;
            return Ok(true);
        }
        // An outage, not a verdict: 5xx, 429 or an answer we cannot place; the tokens stay, retryably.
        tracing::warn!("Token refresh failed: {}{}", resp.status, redirect_note(resp));
        Err(token_err(format!("Token renewal failed (HTTP {}); the sign-in is kept", resp.status)))
    }

    async fn full_flow(&self, ctx: &mut Ctx, status: u16, www: Option<&str>, step_up: bool) -> Result<(), McpError> {
        // Every HTTP server may answer 401, so a background start must not
        // discover or register a client: that waits for the user's Connect.
        if !interactive_oauth_allowed(&self.name) {
            return Err(required(needs_oauth_message(&self.name)));
        }
        let granted_scope = ctx.tokens.as_ref().and_then(|t| t.scope.clone());
        let (redirect, relay) = self.flow_redirect();
        if status == 401 || ctx.oauth_metadata.is_none() {
            // Step 1: protected resource metadata (SEP-985).
            let www_rm = if matches!(status, 401 | 403) { www_auth_field(www, "resource_metadata") } else { None };
            let mut urls: Vec<String> = www_rm.into_iter().collect();
            let p = urlsplit(&self.server_url);
            let base = format!("{}://{}", p.scheme, p.netloc);
            if !p.path.is_empty() && p.path != "/" {
                urls.push(format!("{base}/.well-known/oauth-protected-resource{}", p.path));
            }
            urls.push(format!("{base}/.well-known/oauth-protected-resource"));
            let mut prm_failed = None;
            let mut found = false;
            for u in urls {
                let r = self.send_auth(AuthReq::metadata(u.clone())).await?;
                if r.status >= 500 || r.status == 429 {
                    prm_failed = Some(r.status);
                }
                if let Some(prm) = (r.status == 200).then(|| Prm::validate(&r.body)).flatten() {
                    let default = resource_url_from_server_url(&self.server_url);
                    if !check_resource_allowed(&default, &prm.resource) {
                        return Err(flow_err(format!("Protected resource {} does not match expected {default}", prm.resource)));
                    }
                    ctx.auth_server_url = Some(prm.authorization_servers[0].clone());
                    ctx.prm = Some(prm);
                    found = true;
                    break;
                }
                tracing::debug!("Protected resource metadata discovery failed: {u}");
            }
            if !found {
                if let Some(code) = prm_failed {
                    return Err(flow_err(format!("Protected resource metadata request failed: HTTP {code}")));
                }
            }
            let mut expected = ctx.expected_issuer(&self.server_url);
            // SEP-2352: credentials bound to another issuer are dropped.
            if let Some(ci) = &ctx.client_info {
                if let Some(bound) = ci_str(ci, "issuer") {
                    if !issuers_match(bound, &expected) {
                        tracing::debug!("Authorization server changed; discarding bound credentials and re-registering");
                        ctx.client_info = None;
                        ctx.clear_tokens();
                        ctx.oauth_metadata = None;
                    }
                }
            }
            // Step 2: authorization server metadata.
            let asm_urls: Vec<String> = match &ctx.auth_server_url {
                None => vec![format!("{base}/.well-known/oauth-authorization-server")],
                Some(a) => {
                    let ap = urlsplit(a);
                    let abase = format!("{}://{}", ap.scheme, ap.netloc);
                    if !ap.path.is_empty() && ap.path != "/" {
                        let path = ap.path.trim_end_matches('/');
                        vec![
                            format!("{abase}/.well-known/oauth-authorization-server{path}"),
                            format!("{abase}/.well-known/openid-configuration{path}"),
                            format!("{abase}{path}/.well-known/openid-configuration"),
                        ]
                    } else {
                        vec![format!("{abase}/.well-known/oauth-authorization-server"), format!("{abase}/.well-known/openid-configuration")]
                    }
                }
            };
            for u in asm_urls {
                let r = self.send_auth(AuthReq::metadata(u.clone())).await?;
                let asm = match r.status {
                    200 => self.parse_asm(ctx, &r),
                    300..=499 => None,
                    _ => break,
                };
                if let Some(asm) = asm {
                    if ctx.auth_server_url.is_none() && issuers_match(&asm.issuer, &expected) {
                        expected = asm.issuer.clone();
                    }
                    if asm.issuer != expected {
                        return Err(flow_err(format!("Authorization server metadata issuer mismatch: {} != {expected}", asm.issuer)));
                    }
                    ctx.oauth_metadata = Some(asm);
                    break;
                }
                tracing::debug!("OAuth metadata discovery failed: {u}");
            }
        }
        // Step 3: scope selection.
        let challenged = select_scopes(www_auth_field(www, "scope"), ctx.prm.as_ref(), ctx.oauth_metadata.as_ref(), &GRANT_TYPES);
        ctx.scope = if step_up { union_scopes(union_scopes(ctx.scope.clone(), granted_scope), challenged) } else { challenged };
        // Step 4: dynamic client registration.
        // A client registered for another return address cannot use this one.
        if ctx.client_info.as_ref().is_some_and(|ci| !redirect_fits(ci, &redirect)) {
            tracing::debug!("mcp_oauth_reregister name={} reason=redirect_changed", self.name);
            ctx.client_info = None;
        }
        if ctx.client_info.is_none() {
            let discovered = ctx.oauth_metadata.is_some().then(|| ctx.expected_issuer(&self.server_url));
            let fallback = base_url(&self.server_url);
            let reg_url = ctx.oauth_metadata.as_ref().and_then(|m| m.registration_endpoint.clone()).unwrap_or_else(|| format!("{fallback}/register"));
            let mut md = Map::new();
            md.insert("response_types".into(), json!(["code"]));
            if let Some(s) = &ctx.scope {
                md.insert("scope".into(), json!(s));
            }
            md.insert("client_name".into(), json!("OpenAgentd"));
            md.insert("redirect_uris".into(), json!([redirect]));
            md.insert("token_endpoint_auth_method".into(), json!(self.auth_method));
            md.insert("grant_types".into(), json!(GRANT_TYPES));
            md.insert("application_type".into(), json!("native"));
            let req = AuthReq {
                method: reqwest::Method::POST,
                url: reg_url,
                headers: vec![("content-type", "application/json".into())],
                body: Some(serde_json::to_vec(&Value::Object(md)).unwrap_or_default()),
            };
            let r = self.send_auth(req).await?;
            if !matches!(r.status, 200 | 201) {
                return Err(reg_err(format!("Registration failed: {}{} {}", r.status, redirect_note(&r), r.text())));
            }
            let mut body: Value = serde_json::from_slice(&r.body).map_err(|e| reg_err(format!("Invalid registration response: {e}")))?;
            if let Some(o) = body.as_object_mut() {
                o.shift_remove("issuer");
            }
            let mut ci = validate_client_info(&body).map_err(|e| reg_err(format!("Invalid registration response: {e}")))?;
            let method = ci_str(&ci, "token_endpoint_auth_method").map(String::from);
            if !matches!(method.as_deref(), None | Some("none" | "client_secret_post" | "client_secret_basic")) {
                return Err(reg_err(format!("Authorization server registered the client with unsupported token_endpoint_auth_method {}", repr_opt(method.as_deref()))));
            }
            if matches!(method.as_deref(), Some("client_secret_post" | "client_secret_basic")) && ci.get("client_secret").map(|v| v.is_null()).unwrap_or(true) {
                return Err(reg_err(format!("Authorization server registered the client for {} but issued no client_secret", repr_opt(method.as_deref()))));
            }
            if let (Some(m), Some(iss)) = (&ctx.oauth_metadata, discovered) {
                if m.registration_endpoint.is_some() || base_url(&iss) == fallback {
                    ci.insert("issuer".into(), json!(iss));
                }
            }
            self.storage.set_client_info(&ci)?;
            ctx.client_info = Some(ci);
        }
        // Step 5: authorization + token exchange.
        let (code, verifier) = self.authorization_code_grant(ctx, &redirect, relay.as_ref()).await?;
        let ci = ctx.client_info.as_ref().ok_or_else(|| flow_err("Missing client info".into()))?;
        let mut data = vec![
            ("grant_type".to_string(), "authorization_code".to_string()),
            ("code".into(), code),
            ("redirect_uri".into(), redirect.clone()),
            ("client_id".into(), ci_str(ci, "client_id").unwrap_or("").to_string()),
            ("code_verifier".into(), verifier),
        ];
        if ctx.include_resource() {
            data.push(("resource".into(), ctx.resource_url(&self.server_url)));
        }
        let (data, headers) = ctx.prepare_token_auth(data)?;
        let r = self.send_auth(AuthReq::form(ctx.token_endpoint(&self.server_url), &data, headers)).await?;
        if !matches!(r.status, 200 | 201) {
            return Err(token_err(format!("Token exchange failed ({}){}: {}", r.status, redirect_note(&r), r.text())));
        }
        let mut t = serde_json::from_slice::<Value>(&r.body)
            .map_err(|e| format!("1 validation error for OAuthToken\n  Invalid JSON: {e}"))
            .and_then(|v| Token::validate(&v))
            .map_err(|e| token_err(format!("Invalid token response: {e}")))?;
        if t.scope.is_none() {
            t.scope = ctx.scope.clone();
        }
        self.save_tokens(ctx, t)?;
        Ok(())
    }

    /// AS metadata parse with root-slash issuer normalization.
    fn parse_asm(&self, ctx: &Ctx, r: &Resp) -> Option<AsMeta> {
        let mut v: Value = serde_json::from_slice(&r.body).ok()?;
        let path = r.url.path();
        if let Some(expected) = &ctx.auth_server_url {
            if path.contains("/.well-known/oauth-authorization-server") || path.contains("/.well-known/openid-configuration") {
                if let Some(actual) = v.get("issuer").and_then(|i| i.as_str()).map(String::from) {
                    if root_slash_variant(&actual, expected) {
                        tracing::debug!("mcp_oauth_normalized_root_issuer actual={} expected={}", actual, expected);
                        v["issuer"] = json!(expected);
                    }
                }
            }
        }
        AsMeta::validate_value(&v)
    }

    async fn authorization_code_grant(&self, ctx: &Ctx, redirect: &str, relay: Option<&Relay>) -> Result<(String, String), McpError> {
        let auth_endpoint = match &ctx.oauth_metadata {
            Some(m) => m.authorization_endpoint.clone(),
            None => format!("{}/authorize", base_url(&self.server_url)),
        };
        let ci = ctx.client_info.as_ref().ok_or_else(|| flow_err("No client info available for authorization".into()))?;
        const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
        let verifier: String = random_bytes(128).iter().map(|b| CHARS[*b as usize % CHARS.len()] as char).collect();
        let challenge = pkce_challenge(&verifier);
        let state = flow_state(&b64url(&random_bytes(32)), &self.name, relay);
        let mut params: Vec<(String, String)> = vec![
            ("response_type".into(), "code".into()),
            ("client_id".into(), ci_str(ci, "client_id").unwrap_or("").into()),
            ("redirect_uri".into(), redirect.to_string()),
            ("state".into(), state.clone()),
            ("code_challenge".into(), challenge),
            ("code_challenge_method".into(), "S256".into()),
        ];
        if ctx.include_resource() {
            params.push(("resource".into(), ctx.resource_url(&self.server_url)));
        }
        if let Some(scope) = ctx.scope.as_deref().filter(|s| !s.is_empty()) {
            params.push(("scope".into(), scope.into()));
            if scope.split_whitespace().any(|s| s == "offline_access") {
                params.push(("prompt".into(), "consent".into()));
            }
        }
        let pairs: Vec<(&str, &str)> = params.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        let url = format!("{auth_endpoint}?{}", urlencode(&pairs));
        let Some(mode) = callback::mode(&self.name) else { return Err(required(needs_oauth_message(&self.name))) };
        tracing::info!("mcp_oauth_authorize name={} url={}", self.name, url_for_log(url.as_ref()));
        let result = match &*mode {
            Mode::ServerBrowser => {
                if let Err(e) = open_browser(&url) {
                    tracing::warn!("mcp_oauth_browser_open_failed name={} error={}", self.name, e);
                }
                self.callback.wait(&state).await?
            }
            Mode::Client(c) if c.relay.is_none() => {
                let from_client = callback::expect_client(&self.name, c, &state);
                c.announce(&url);
                // The browser reaches the loopback listener; a pasted address or Cancel, the client.
                tokio::select! {
                    r = self.callback.wait(&state) => r?,
                    r = from_client.wait() => r?,
                }
            }
            Mode::Client(c) => {
                let from_client = callback::expect_client(&self.name, c, &state);
                c.announce(&url);
                from_client.wait().await?
            }
        };
        let state_ok = result.state.as_deref().map(|s| constant_eq(s.as_bytes(), state.as_bytes())).unwrap_or(false);
        if !state_ok {
            return Err(flow_err(format!("State parameter mismatch: {} != {state}", result.state.as_deref().unwrap_or("None"))));
        }
        // RFC 9207
        let expected = ctx.oauth_metadata.as_ref().map(|m| m.issuer.clone());
        match &result.iss {
            Some(iss) => {
                if Some(iss) != expected.as_ref() {
                    return Err(flow_err(format!("Authorization response iss mismatch: {iss} != {}", expected.as_deref().unwrap_or("None"))));
                }
            }
            None => {
                if ctx.oauth_metadata.as_ref().and_then(|m| m.authorization_response_iss_parameter_supported).unwrap_or(false) {
                    return Err(flow_err("Authorization response missing iss parameter advertised by the authorization server".into()));
                }
            }
        }
        if result.code.is_empty() {
            return Err(flow_err("No authorization code received".into()));
        }
        Ok((result.code, verifier))
    }
}

fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn is_loopback_redirect(uri: &str) -> bool {
    uri.starts_with("http://localhost:") || uri.starts_with("http://127.0.0.1:")
}

/// Whether a stored client registration may send a code to `redirect`. A loopback registration takes
/// any loopback port (RFC 8252 §7.3); any other address must be registered exactly. A client the user
/// configured has no registered list and is trusted as-is.
fn redirect_fits(ci: &Map<String, Value>, redirect: &str) -> bool {
    let Some(registered) = ci.get("redirect_uris").and_then(Value::as_array) else { return true };
    let registered: Vec<&str> = registered.iter().filter_map(Value::as_str).collect();
    if is_loopback_redirect(redirect) {
        !registered.is_empty() && registered.iter().all(|u| is_loopback_redirect(u))
    } else {
        registered.contains(&redirect)
    }
}

/// The authorization `state`. A relayed sign-in appends what the relay page shows and where it sends
/// the code (`<random>.<base64url JSON>`); the random part keeps the value unguessable, and the
/// server accepts a code only for the exact `state` it is waiting on.
fn flow_state(random: &str, server: &str, relay: Option<&Relay>) -> String {
    match relay {
        None => random.to_string(),
        Some(r) => {
            let info = json!({"v": 1, "server": server, "return_to": r.return_to});
            format!("{random}.{}", b64url(info.to_string().as_bytes()))
        }
    }
}

#[cfg(test)]
mod tests;
