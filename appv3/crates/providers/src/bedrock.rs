//! AWS Bedrock: Mantle and the runtime.
//!
//! Mantle exposes Bedrock models through Anthropic Messages or
//! OpenAI-compatible surfaces under plain IDs (`anthropic.claude-haiku-4-5`).
//! Cross-region inference profiles (`global.…`, `us.…`) and versioned IDs
//! (`…-v1:0`) exist only on Bedrock Runtime ([`runtime`]); the model ID picks
//! the endpoint. Bearer tokens are supplied directly or
//! generated (SigV4 presign) from the AWS credential chain per request. The
//! credential's profile picks both the token and the region: a cached
//! `aws login` session belongs to one account, so only the profile's own
//! entry is used. One past its expiry is never signed with: the AWS CLI is
//! asked to renew it (only the CLI can), and when that fails the user is told
//! to sign in again.
//! An optional Mantle project ID (`AWS_BEDROCK_PROJECT`) tags each request
//! for cost tracking and access control; without it AWS uses the account's
//! default project. The runtime has no projects.

mod runtime;

use crate::anthropic::AnthropicProvider;
use crate::openai::{CompletionsDialect, OpenAiProvider};
use crate::registry::{get_model_limits, get_model_transport_full};
use crate::types::*;
use appv3_core::env::os_environ;
use async_trait::async_trait;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

fn home() -> PathBuf {
    appv3_core::home::home_dir_opt().unwrap_or_default()
}

fn env(name: &str) -> Option<String> {
    os_environ(name).filter(|v| !v.is_empty())
}

// ── configparser subset ─────────────────────────────────────────────────────

type Ini = HashMap<String, HashMap<String, String>>;

/// Minimal `configparser.ConfigParser.read`: sections, `key = value` /
/// `key: value`, lower-cased keys, `#`/`;` comment lines, continuation lines,
/// `[DEFAULT]` inheritance. Duplicate sections/keys fail like configparser.
fn parse_ini(text: &str) -> Option<Ini> {
    let mut ini: Ini = HashMap::new();
    let mut defaults: HashMap<String, String> = HashMap::new();
    let mut cur: Option<String> = None;
    let mut last_key: Option<String> = None;
    for raw in text.lines() {
        let line = raw.trim_end();
        let stripped = line.trim_start();
        if stripped.is_empty() || stripped.starts_with('#') || stripped.starts_with(';') {
            continue;
        }
        let indented = line.len() != stripped.len();
        if indented {
            if let (Some(sec), Some(k)) = (&cur, &last_key) {
                let map = if sec == "DEFAULT" { &mut defaults } else { ini.get_mut(sec)? };
                if let Some(v) = map.get_mut(k) {
                    v.push('\n');
                    v.push_str(stripped);
                }
                continue;
            }
        }
        if stripped.starts_with('[') && stripped.ends_with(']') {
            let name = stripped[1..stripped.len() - 1].to_string();
            if name != "DEFAULT" {
                if ini.contains_key(&name) {
                    return None;
                }
                ini.insert(name.clone(), HashMap::new());
            }
            cur = Some(name);
            last_key = None;
            continue;
        }
        let sec = cur.clone()?;
        let pos = stripped.find(['=', ':'])?;
        let key = stripped[..pos].trim().to_lowercase();
        let val = stripped[pos + 1..].trim().to_string();
        let map = if sec == "DEFAULT" { &mut defaults } else { ini.get_mut(&sec)? };
        if map.contains_key(&key) {
            return None;
        }
        map.insert(key.clone(), val);
        last_key = Some(key);
    }
    for sec in ini.values_mut() {
        for (k, v) in &defaults {
            sec.entry(k.clone()).or_insert_with(|| v.clone());
        }
    }
    Some(ini)
}

fn read_ini(path: &Path) -> Option<Ini> {
    if !path.is_file() {
        return None;
    }
    parse_ini(&std::fs::read_to_string(path).ok()?)
}

type Creds = (String, String, Option<String>);

fn from_section(sec: &HashMap<String, String>) -> Option<Creds> {
    let get = |a: &str, b: &str| sec.get(a).filter(|v| !v.is_empty()).or_else(|| sec.get(b)).filter(|v| !v.is_empty()).cloned();
    let ak = get("aws_access_key_id", "aws_access_key")?;
    let sk = get("aws_secret_access_key", "aws_secret_key")?;
    Some((ak, sk, get("aws_session_token", "aws_security_token")))
}

fn env_creds() -> Option<Creds> {
    Some((env("AWS_ACCESS_KEY_ID")?, env("AWS_SECRET_ACCESS_KEY")?, env("AWS_SESSION_TOKEN")))
}

fn creds_from_json(v: &Value) -> Option<Creds> {
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(String::from);
    Some((s("accessKeyId")?, s("secretAccessKey")?, s("sessionToken")))
}

/// The ARN a profile's `aws login` session belongs to, as `~/.aws/config`
/// records it. The CLI names a login-cache file the sha256 of this string,
/// so it is the only way to tell whose cached token a file holds.
fn login_session_arn(ini: &Ini, profile: &str) -> Option<String> {
    [format!("profile {profile}"), profile.to_string()].iter().find_map(|name| ini.get(name)?.get("login_session").cloned())
}

/// Whether a cached `expiresAt` is still in the future. A missing or
/// unparseable stamp counts as valid: the CLI writes one, and guessing wrong
/// only costs a 401 the caller can act on.
fn cache_token_fresh(expires_at: Option<&Value>) -> bool {
    let Some(Value::String(s)) = expires_at else { return true };
    match chrono::DateTime::parse_from_rfc3339(s) {
        Ok(t) => t > chrono::Utc::now(),
        Err(_) => true,
    }
}

/// `resolve_aws_credentials(profile_name)`.
pub fn resolve_aws_credentials(profile_name: Option<&str>) -> Result<Creds, String> {
    resolve_aws_credentials_in(&home(), profile_name, &cli_export_credentials)
}

/// Credentials from the `AccessKeyId` / `SecretAccessKey` / `SessionToken`
/// object `aws configure export-credentials --format process` prints.
fn creds_from_cli_export(out: &str) -> Option<Creds> {
    let v: Value = serde_json::from_str(out).ok()?;
    let s = |k: &str| v.get(k).and_then(|x| x.as_str()).filter(|x| !x.is_empty()).map(String::from);
    Some((s("AccessKeyId")?, s("SecretAccessKey")?, s("SessionToken")))
}

/// Asks the AWS CLI for a profile's credentials. An `aws login` access token
/// lives 15 minutes and only the CLI can renew it (with the session's refresh
/// token, for up to 12 hours), so an expired cache entry is renewed by running
/// it. `None` when the CLI is missing, fails or is too slow: the session is
/// then past its 12 hours and the user signs in again.
fn cli_export_credentials(profile: &str) -> Option<Creds> {
    use std::process::{Command, Stdio};
    let known = ["/opt/homebrew/bin/aws", "/usr/local/bin/aws", "/usr/local/aws-cli/aws"];
    let aws = appv3_core::which::which("aws").or_else(|| known.iter().map(PathBuf::from).find(|p| appv3_core::which::is_executable(p)))?;
    let mut cmd = Command::new(aws);
    cmd.args(["configure", "export-credentials", "--format", "process", "--profile", profile]);
    let mut child = appv3_core::proctree::hide_window_std(&mut cmd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
    loop {
        if child.try_wait().ok()?.is_some() {
            break;
        }
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let out = child.wait_with_output().ok().filter(|o| o.status.success())?;
    creds_from_cli_export(&String::from_utf8_lossy(&out.stdout))
}

/// [`resolve_aws_credentials`] under an explicit `~` and a way to renew an
/// expired login session, so a test can use a throw-away home and no CLI.
fn resolve_aws_credentials_in(base: &Path, profile_name: Option<&str>, renew: &dyn Fn(&str) -> Option<Creds>) -> Result<Creds, String> {
    let profile_name = profile_name.filter(|p| !p.is_empty());
    let profile = profile_name.map(String::from).or_else(|| env("AWS_PROFILE")).unwrap_or_else(|| "default".into());
    if profile == "default" || profile_name.is_none() {
        if let Some(c) = env_creds() {
            return Ok(c);
        }
    }
    let aws = base.join(".aws");
    if let Some(ini) = read_ini(&aws.join("credentials")) {
        for name in [profile.clone(), format!("profile {profile}")] {
            if let Some(c) = ini.get(&name).and_then(from_section) {
                return Ok(c);
            }
        }
    }
    if let Some(ini) = read_ini(&aws.join("config")) {
        for name in [format!("profile {profile}"), profile.clone()] {
            if let Some(c) = ini.get(&name).and_then(from_section) {
                return Ok(c);
            }
        }
    }
    // A login-cache file holds one session's token and says whose only by the
    // sha256 of its ARN in the filename. Reading whichever file sorts first
    // would answer as another account, or as an expired session, so this
    // profile's own file is the only one tried.
    let own = login_session_arn(&read_ini(&aws.join("config")).unwrap_or_default(), &profile).map(|arn| format!("{}.json", appv3_core::digest::sha256_hex(arn.as_bytes())));
    if let Some(name) = own.as_deref() {
        for dir in [aws.join("login").join("cache"), aws.join("sso").join("cache"), aws.join("cli").join("cache")] {
            let Ok(data) = std::fs::read(dir.join(name)).map(|b| serde_json::from_slice::<Value>(&b)) else { continue };
            let Ok(data) = data else { continue };
            let token: Option<Value> = match data.get("accessToken") {
                Some(v @ Value::Object(_)) => Some(v.clone()),
                Some(Value::String(s)) => serde_json::from_str::<Value>(s).ok().filter(|p| p.is_object()),
                _ => None,
            };
            let Some(token) = token else { continue };
            if !cache_token_fresh(token.get("expiresAt")) {
                if let Some(c) = renew(&profile) {
                    return Ok(c);
                }
                break;
            }
            if let Some(c) = creds_from_json(&token) {
                return Ok(c);
            }
        }
    }
    if let Some(c) = env_creds() {
        return Ok(c);
    }
    Err(format!(
        "AWS credentials for profile {} not found in environment, ~/.aws/config, ~/.aws/credentials, or the login cache; run `aws login --profile {}` to sign in again",
        crate::plugin::py_repr_str(&profile),
        profile
    ))
}

/// `resolve_aws_region(region_name, profile_name)`.
pub fn resolve_aws_region(region_name: Option<&str>, profile_name: Option<&str>) -> String {
    resolve_aws_region_in(&home(), region_name, profile_name)
}

/// [`resolve_aws_region`] under an explicit `~`, so a test can point it at a
/// throw-away home instead of the real one.
fn resolve_aws_region_in(base: &Path, region_name: Option<&str>, profile_name: Option<&str>) -> String {
    if let Some(r) = region_name.filter(|r| !r.is_empty()) {
        return r.to_string();
    }
    if let Some(r) = env("AWS_BEDROCK_REGION").or_else(|| env("AWS_REGION")).or_else(|| env("AWS_DEFAULT_REGION")) {
        return r;
    }
    let profile = profile_name.filter(|p| !p.is_empty()).map(String::from).or_else(|| env("AWS_PROFILE")).unwrap_or_else(|| "default".into());
    if let Some(ini) = read_ini(&base.join(".aws").join("config")) {
        for name in [format!("profile {profile}"), profile.clone(), "default".into(), "profile default".into()] {
            if let Some(r) = ini.get(&name).and_then(|s| s.get("region")) {
                let r = r.trim();
                if !r.is_empty() {
                    return r.to_string();
                }
            }
        }
    }
    "us-east-1".into()
}

/// `resolve_bedrock_region` — validated so it can build the Mantle host. The
/// profile decides the region when none is set, so a profile that lives in
/// another region does not get another region's host.
pub fn resolve_bedrock_region(region_name: Option<&str>, profile_name: Option<&str>) -> Result<String, String> {
    let region = resolve_aws_region(region_name, profile_name);
    static RE: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let re = RE.get_or_init(|| regex::Regex::new(r"^[a-z]{2}(?:-[a-z0-9]+)+-\d$").unwrap());
    if !re.is_match(&region) {
        return Err(format!("Invalid AWS Bedrock region: {}", crate::plugin::py_repr_str(&region)));
    }
    Ok(region)
}

// ── SigV4 bearer token ──────────────────────────────────────────────────────

fn hmac_sha256(key: &[u8], msg: &[u8]) -> Vec<u8> {
    const B: usize = 64;
    let mut k = if key.len() > B { Sha256::digest(key).to_vec() } else { key.to_vec() };
    k.resize(B, 0);
    let ipad: Vec<u8> = k.iter().map(|b| b ^ 0x36).collect();
    let opad: Vec<u8> = k.iter().map(|b| b ^ 0x5c).collect();
    let inner = Sha256::new().chain_update(&ipad).chain_update(msg).finalize();
    Sha256::new().chain_update(&opad).chain_update(inner).finalize().to_vec()
}

/// `urllib.parse.quote(s, safe='')`.
fn quote(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_' | b'.' | b'-' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// The host a bearer token is presigned for. AWS's token generators sign the
/// global `bedrock.amazonaws.com` whatever the region (the region is in the
/// credential scope); a token signed for a regional host is refused outside
/// us-east-1 as "Invalid bearer token".
const TOKEN_HOST: &str = "bedrock.amazonaws.com";

/// Presigned token body for fixed inputs (split out for tests).
pub fn sign_bearer_token(creds: &Creds, region: &str, now: chrono::DateTime<chrono::Utc>, expires: u64) -> String {
    let (ak, sk, st) = creds;
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date = now.format("%Y%m%d").to_string();
    let service = "bedrock";
    let host = TOKEN_HOST;
    let scope = format!("{date}/{region}/{service}/aws4_request");
    let mut params: Vec<(String, String)> = vec![
        ("Action".into(), "CallWithBearerToken".into()),
        ("X-Amz-Algorithm".into(), "AWS4-HMAC-SHA256".into()),
        ("X-Amz-Credential".into(), format!("{ak}/{scope}")),
        ("X-Amz-Date".into(), amz_date.clone()),
        ("X-Amz-Expires".into(), expires.to_string()),
        ("X-Amz-SignedHeaders".into(), "host".into()),
    ];
    if let Some(t) = st.as_ref().filter(|t| !t.is_empty()) {
        params.push(("X-Amz-Security-Token".into(), t.clone()));
    }
    params.sort();
    let cq = params.iter().map(|(k, v)| format!("{}={}", quote(k), quote(v))).collect::<Vec<_>>().join("&");
    let payload_hash = appv3_core::digest::sha256_hex(b"");
    let canonical = format!("POST\n/\n{cq}\nhost:{host}\n\nhost\n{payload_hash}");
    let sts = format!("AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}", appv3_core::digest::sha256_hex(canonical.as_bytes()));
    let k_date = hmac_sha256(format!("AWS4{sk}").as_bytes(), date.as_bytes());
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, service.as_bytes());
    let k_sign = hmac_sha256(&k_service, b"aws4_request");
    let sig = hex::encode(hmac_sha256(&k_sign, sts.as_bytes()));
    let url = format!("{host}/?{cq}&X-Amz-Signature={sig}&Version=1");
    use base64::Engine;
    format!("bedrock-api-key-{}", base64::engine::general_purpose::STANDARD.encode(url.as_bytes()))
}

/// `generate_bedrock_bearer_token(region, profile_name)`.
pub fn generate_bearer_token(region: &str, profile_name: Option<&str>) -> Result<String, String> {
    let creds = resolve_aws_credentials(profile_name)?;
    Ok(sign_bearer_token(&creds, region, chrono::Utc::now(), 43200))
}

// ── provider ────────────────────────────────────────────────────────────────

pub struct BedrockProvider {
    model: String,
    region: String,
    /// Mantle origin, `https://bedrock-mantle.<region>.api.aws`.
    base: String,
    profile: Option<String>,
    bearer: Option<String>,
    project: Option<String>,
    kw: Kwargs,
    pub provider_name: Option<String>,
}

fn is_anthropic_model(m: &str) -> bool {
    m.starts_with("anthropic.") || m.contains(".anthropic.")
}

fn mantle_base(region: &str) -> String {
    format!("https://bedrock-mantle.{region}.api.aws")
}

/// The OpenAI-compatible APIs name the project in `OpenAI-Project`.
fn openai_project_header(project: Option<&str>) -> Option<(String, String)> {
    project.map(|p| ("OpenAI-Project".to_string(), p.to_string()))
}

/// Factory entry: token → named profile → default chain; region from
/// settings / env.
pub fn build(model: &str, model_kwargs: Kwargs, creds: &crate::creds::CredentialStore) -> ProviderResult<Arc<dyn LlmProvider>> {
    let setting = |n: &str| Some(creds.get(n)).filter(|v| !v.is_empty());
    let profile = setting("AWS_BEDROCK_PROFILE");
    let region = resolve_bedrock_region(setting("AWS_BEDROCK_REGION").as_deref(), profile.as_deref()).map_err(ProviderError::Invalid)?;
    let project = setting("AWS_BEDROCK_PROJECT").map(|p| p.trim().to_string()).filter(|p| !p.is_empty());
    Ok(Arc::new(BedrockProvider {
        model: model.into(),
        base: mantle_base(&region),
        region,
        profile,
        bearer: setting("AWS_BEARER_TOKEN_BEDROCK"),
        project,
        kw: model_kwargs,
        provider_name: Some("bedrock".into()),
    }))
}

impl BedrockProvider {
    async fn fresh_token(&self) -> ProviderResult<String> {
        if let Some(t) = self.bearer.as_ref().filter(|t| !t.is_empty()) {
            return Ok(t.clone());
        }
        // Renewing a login session runs the AWS CLI, so keep it off the executor.
        let (region, profile) = (self.region.clone(), self.profile.clone());
        let token = tokio::task::spawn_blocking(move || generate_bearer_token(&region, profile.as_deref())).await.map_err(|e| e.to_string());
        token.and_then(|t| t).map_err(|_| {
            ProviderError::Other(
                "Bedrock bearer token generation failed. Reauthenticate the configured AWS profile with `aws login` or `aws sso login`, or configure AWS_BEARER_TOKEN_BEDROCK."
                    .into(),
            )
        })
    }

    async fn delegate(&self) -> ProviderResult<Arc<dyn LlmProvider>> {
        let token = self.fresh_token().await?;
        let model_id = format!("bedrock:{}", self.model);
        let anthropic = is_anthropic_model(&self.model);
        let mut kw = self.kw.clone();
        if anthropic && !kw.contains_key("max_tokens") {
            if let Some(m) = get_model_limits(Some(&model_id)).max_completion_tokens {
                kw.insert("max_tokens".into(), json!(m));
            }
        }
        if runtime::is_runtime_model(&self.model) {
            return runtime::provider(&token, &self.model, &runtime::runtime_base(&self.region), anthropic, kw);
        }
        if anthropic {
            // Messages names the project a workspace.
            let workspace: Vec<(String, String)> = self.project.iter().map(|p| ("anthropic-workspace-id".to_string(), p.clone())).collect();
            let p =
                AnthropicProvider::with_options(&token, &self.model, &format!("{}/anthropic", self.base), kw, &workspace, true, false, Some(std::time::Duration::from_secs(120)))?;
            return Ok(Arc::new(p));
        }
        let transport = get_model_transport_full(Some(&model_id));
        let suffix = if transport.as_ref().map(|t| t.0.as_str()) == Some("openai") { "/openai/v1" } else { "/v1" };
        // Mantle serves Responses for OpenAI's models only; any other model
        // models.dev does not describe stays on Chat Completions even with
        // thinking on (which would otherwise pick Responses and get a 400).
        if !kw.contains_key("responses_api") {
            match &transport {
                Some((_, family)) => {
                    kw.insert("responses_api".into(), json!(family == "responses"));
                }
                None if !self.model.starts_with("openai.") => {
                    kw.insert("responses_api".into(), json!(false));
                }
                None => {}
            }
        }
        let mut p = OpenAiProvider::new(&token, &self.model, &format!("{}{suffix}", self.base), kw, CompletionsDialect::OpenAi, true)?;
        if let Some(h) = openai_project_header(self.project.as_deref()) {
            p.completions.headers.push(h.clone());
            p.responses.headers.push(h);
        }
        p.responses.preserve_stateless_reasoning = true;
        Ok(Arc::new(p))
    }
}

#[async_trait]
impl LlmProvider for BedrockProvider {
    fn model(&self) -> &str {
        &self.model
    }
    fn provider_name(&self) -> Option<&str> {
        self.provider_name.as_deref()
    }
    fn base_kwargs(&self) -> &Kwargs {
        &self.kw
    }
    /// `delegate` streams every model but Anthropic's through an
    /// [`OpenAiProvider`], and Anthropic's through ones that make their own ids.
    fn reports_response_id(&self) -> bool {
        !is_anthropic_model(&self.model)
    }
    async fn chat(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<AssistantMessage> {
        self.delegate().await?.chat(messages, tools, kwargs).await
    }
    async fn stream(&self, messages: &[ChatMessage], tools: Option<&[ToolSpec]>, kwargs: &Kwargs) -> ProviderResult<ChunkStream> {
        self.delegate().await?.stream(messages, tools, kwargs).await
    }
}

/// The models Mantle lists plus the account's inference profiles on the
/// runtime.
pub async fn discover_models(overrides: &HashMap<String, String>) -> Result<Vec<String>, String> {
    let creds = crate::creds::CredentialStore::for_provider("bedrock", overrides.clone());
    let resolve = |n: &str| Some(creds.get(n)).filter(|v| !v.is_empty());
    let profile = resolve("AWS_BEDROCK_PROFILE");
    let region = resolve_bedrock_region(resolve("AWS_BEDROCK_REGION").or_else(|| env("AWS_DEFAULT_REGION")).as_deref(), profile.as_deref())?;
    let token = match resolve("AWS_BEARER_TOKEN_BEDROCK") {
        Some(t) => t,
        None => {
            let (region, profile) = (region.clone(), profile.clone());
            tokio::task::spawn_blocking(move || generate_bearer_token(&region, profile.as_deref())).await.map_err(|e| e.to_string())??
        }
    };
    let project = resolve("AWS_BEDROCK_PROJECT");
    let (mantle, profiles) = tokio::join!(mantle_models(&region, &token, project.as_deref()), runtime::inference_profiles(&region, &token));
    merge_lists(mantle, profiles)
}

/// Why one of Bedrock's two model lists is missing.
pub(crate) enum ListError {
    /// The endpoint answered with an error: it lists nothing for this account.
    Refused(String),
    /// It did not answer (timeout, network): its models exist but are unknown now.
    NoAnswer(String),
}

/// A list's HTTP error status. Throttling (429, common when many runs start
/// at once) and server errors say nothing about what the account lists.
pub(crate) fn list_status_error(status: u16, url: &str) -> ListError {
    let message = crate::plugin::http_status_message(status, url);
    if status == 408 || status == 429 || status >= 500 {
        ListError::NoAnswer(message)
    } else {
        ListError::Refused(message)
    }
}

/// One list refused still lists the other's models. One list unanswered is
/// an error: saved, the other list alone would hide its models (a run then
/// calls them unknown) until the next refresh.
fn merge_lists(mantle: Result<Vec<String>, ListError>, profiles: Result<Vec<String>, ListError>) -> Result<Vec<String>, String> {
    let mut out = vec![];
    let mut refused = vec![];
    for list in [mantle, profiles] {
        match list {
            Ok(ids) => out.extend(ids),
            Err(ListError::NoAnswer(e)) => return Err(e),
            Err(ListError::Refused(e)) => refused.push(e),
        }
    }
    match refused.len() {
        0 => {}
        1 => tracing::warn!("bedrock_models_partial error={}", refused[0]),
        _ => return Err(refused.swap_remove(0)),
    }
    out.sort();
    out.dedup();
    Ok(out)
}

async fn mantle_models(region: &str, token: &str, project: Option<&str>) -> Result<Vec<String>, ListError> {
    let url = format!("{}/v1/models", mantle_base(region));
    let mut req = crate::openai::shared_client().get(&url).header("Authorization", format!("Bearer {token}")).timeout(std::time::Duration::from_secs(3));
    if let Some((k, v)) = openai_project_header(project.map(str::trim).filter(|p| !p.is_empty())) {
        req = req.header(k, v);
    }
    let r = req.send().await.map_err(|e| ListError::NoAnswer(e.to_string()))?;
    let st = r.status().as_u16();
    if st >= 400 {
        return Err(list_status_error(st, &url));
    }
    let data: Value = r.json().await.map_err(|e| ListError::NoAnswer(e.to_string()))?;
    Ok(data.get("data").and_then(|d| d.as_array()).into_iter().flatten().filter_map(|i| i.get("id").and_then(|x| x.as_str()).map(String::from)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_list_that_did_not_answer_fails_the_whole_listing() {
        let ids = |v: &[&str]| Ok(v.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        let refused = || Err(ListError::Refused("HTTP 403".into()));
        let silent = || Err(ListError::NoAnswer("timed out".into()));
        assert_eq!(merge_lists(ids(&["b", "a"]), ids(&["global.c", "a"])).unwrap(), ["a", "b", "global.c"]);
        assert_eq!(merge_lists(ids(&["a"]), refused()).unwrap(), ["a"], "a list the account does not get");
        assert_eq!(merge_lists(ids(&["a"]), silent()).unwrap_err(), "timed out", "saved, [a] would hide every inference profile");
        assert_eq!(merge_lists(silent(), ids(&["global.c"])).unwrap_err(), "timed out");
        assert_eq!(merge_lists(refused(), refused()).unwrap_err(), "HTTP 403");
    }

    /// A throttled or failing list did not answer: saved, the other list
    /// alone would hide its models. Only an answer about the account refuses.
    #[test]
    fn a_throttled_or_failing_list_did_not_answer() {
        for st in [408, 429, 500, 502, 503, 504] {
            assert!(matches!(list_status_error(st, "https://bedrock.test/x"), ListError::NoAnswer(_)), "{st}");
        }
        for st in [400, 401, 403, 404] {
            assert!(matches!(list_status_error(st, "https://bedrock.test/x"), ListError::Refused(_)), "{st}");
        }
    }

    #[test]
    fn hmac_known_vector() {
        // RFC 4231 test case 2.
        assert_eq!(hex::encode(hmac_sha256(b"Jefe", b"what do ya want for nothing?")), "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    }

    #[test]
    fn ini_parsing() {
        let ini = parse_ini("[default]\naws_access_key_id = AK\nAWS_SECRET_ACCESS_KEY: SK\n\n[profile dev]\nregion = eu-west-1\n").unwrap();
        assert_eq!(from_section(&ini["default"]).unwrap(), ("AK".into(), "SK".into(), None));
        assert_eq!(ini["profile dev"]["region"], "eu-west-1");
        assert!(parse_ini("[a]\nx=1\n[a]\n").is_none());
    }

    #[test]
    fn region_validation() {
        assert!(resolve_bedrock_region(Some("us-west-2"), None).is_ok());
        assert_eq!(resolve_bedrock_region(Some("bad"), None).unwrap_err(), "Invalid AWS Bedrock region: 'bad'");
    }

    #[test]
    fn the_profile_region_beats_the_default_profile_region() {
        // Without a profile the region falls back to [default]; with one,
        // that profile's region decides the Mantle host.
        let root = aws_home("[default]\nregion = us-east-1\n\n[profile oad-hoang]\nregion = us-west-2\n", &[]);
        assert_eq!(resolve_aws_region_in(root.path(), None, Some("oad-hoang")), "us-west-2");
        assert_eq!(resolve_aws_region_in(root.path(), None, None), "us-east-1");
    }

    /// Writes a `~/.aws` tree: `config` sections, and optional login-cache
    /// entries keyed by the sha256 of the `login_session` ARN (how the AWS
    /// CLI names its cache files).
    fn aws_home(config: &str, cache: &[(&str, &str, &str)]) -> tempfile::TempDir {
        let root = tempfile::tempdir().unwrap();
        let aws = root.path().join(".aws");
        std::fs::create_dir_all(&aws).unwrap();
        std::fs::write(aws.join("config"), config).unwrap();
        for (arn, expires_at, key_id) in cache {
            let dir = aws.join("login").join("cache");
            std::fs::create_dir_all(&dir).unwrap();
            let name = format!("{}{}", appv3_core::digest::sha256_hex(arn.as_bytes()), ".json");
            std::fs::write(
                dir.join(name),
                json!({"accessToken": {"accessKeyId": key_id, "secretAccessKey": format!("sk-{key_id}"), "sessionToken": "st", "expiresAt": expires_at, "accountId": "1"}})
                    .to_string(),
            )
            .unwrap();
        }
        root
    }

    #[test]
    fn credentials_come_from_the_configured_profile_not_another_cache_entry() {
        // Two `aws login` sessions cached: the one whose ARN sorts first
        // belongs to another account, and it is the only valid token. The
        // configured profile's own (expired) entry must still win: signing
        // with another account's token would answer as the wrong identity.
        let root = aws_home(
            "[profile oad-hoang]\nlogin_session = arn:aws:iam::324009945991:user/hoang\nregion = us-west-2\n",
            &[("arn:aws:iam::953305873291:user/hoang", "2099-01-01T00:00:00Z", "ASIAOTHER"), ("arn:aws:iam::324009945991:user/hoang", "2020-01-01T00:00:00Z", "ASIAMINE")],
        );
        let err = resolve_aws_credentials_in(root.path(), Some("oad-hoang"), &|_| None).unwrap_err();
        assert!(err.contains("aws login"), "the fix is to re-login this profile, got: {err}");
    }

    /// `[default]` has no `profile ` prefix, and a config may name any other
    /// profile the same way.
    #[test]
    fn a_login_session_is_found_under_a_section_without_the_profile_prefix() {
        for profile in ["default", "work"] {
            let root = aws_home(
                &format!("[{profile}]\nlogin_session = arn:aws:iam::222222222222:user/mine\n"),
                &[("arn:aws:iam::111111111111:user/other", "2099-01-01T00:00:00Z", "ASIAOTHER"), ("arn:aws:iam::222222222222:user/mine", "2099-01-01T00:00:00Z", "ASIAMINE")],
            );
            let creds = resolve_aws_credentials_in(root.path(), Some(profile), &|_| None).unwrap();
            assert_eq!(creds.0, "ASIAMINE", "[{profile}] signs with its own session");
        }
    }

    #[test]
    fn an_expired_cached_token_is_not_used_while_a_valid_one_exists() {
        let root = aws_home(
            "[profile oad-hoang]\nlogin_session = arn:aws:iam::324009945991:user/hoang\nregion = us-west-2\n",
            &[
                // Sorted first by filename, and expired.
                ("arn:aws:iam::111111111111:user/expired", "2020-01-01T00:00:00Z", "ASIAEXPIRED"),
                ("arn:aws:iam::324009945991:user/hoang", "2099-01-01T00:00:00Z", "ASIALIVE"),
            ],
        );
        let creds = resolve_aws_credentials_in(root.path(), Some("oad-hoang"), &|_| None).unwrap();
        assert_eq!(creds.0, "ASIALIVE", "an expired token must not be signed with");
    }

    #[test]
    fn an_expired_login_token_is_renewed_through_the_cli() {
        let root = aws_home(
            "[profile oad-hoang]\nlogin_session = arn:aws:iam::324009945991:user/hoang\nregion = us-west-2\n",
            &[("arn:aws:iam::324009945991:user/hoang", "2020-01-01T00:00:00Z", "ASIAEXPIRED")],
        );
        let asked = std::cell::RefCell::new(Vec::new());
        let renew = |profile: &str| {
            asked.borrow_mut().push(profile.to_string());
            Some(("ASIARENEWED".to_string(), "sk".to_string(), Some("st".to_string())))
        };
        let creds = resolve_aws_credentials_in(root.path(), Some("oad-hoang"), &renew).unwrap();
        assert_eq!(creds.0, "ASIARENEWED");
        assert_eq!(*asked.borrow(), ["oad-hoang"], "the CLI renews the profile the app is configured with");
    }

    #[test]
    fn a_live_login_token_does_not_start_the_cli() {
        let root = aws_home(
            "[profile oad-hoang]\nlogin_session = arn:aws:iam::324009945991:user/hoang\nregion = us-west-2\n",
            &[("arn:aws:iam::324009945991:user/hoang", "2099-01-01T00:00:00Z", "ASIALIVE")],
        );
        let creds = resolve_aws_credentials_in(root.path(), Some("oad-hoang"), &|_| panic!("a live token needs no renewal")).unwrap();
        assert_eq!(creds.0, "ASIALIVE");
    }

    #[test]
    fn cli_export_output_is_read_as_credentials() {
        let out = r#"{"Version": 1, "AccessKeyId": "ASIAX", "SecretAccessKey": "sk", "SessionToken": "st", "Expiration": "2026-12-17T19:08:31+00:00"}"#;
        assert_eq!(creds_from_cli_export(out), Some(("ASIAX".into(), "sk".into(), Some("st".into()))));
        assert_eq!(creds_from_cli_export("not json"), None);
        assert_eq!(creds_from_cli_export(r#"{"Version": 1}"#), None);
    }

    #[test]
    fn an_expired_only_cache_says_what_to_do_instead_of_signing_with_it() {
        let root = aws_home(
            "[profile oad-hoang]\nlogin_session = arn:aws:iam::324009945991:user/hoang\nregion = us-west-2\n",
            &[("arn:aws:iam::324009945991:user/hoang", "2020-01-01T00:00:00Z", "ASIAEXPIRED")],
        );
        let err = resolve_aws_credentials_in(root.path(), Some("oad-hoang"), &|_| None).unwrap_err();
        assert!(err.contains("aws login"), "the error must name the fix, got: {err}");
    }

    #[test]
    fn the_configured_profile_decides_the_region() {
        let root = aws_home("[default]\nregion = us-east-1\n\n[profile oad-hoang]\nregion = us-west-2\n", &[]);
        let region = resolve_aws_region_in(root.path(), None, Some("oad-hoang"));
        assert_eq!(region, "us-west-2", "another profile's region must not decide this one's host");
    }

    #[test]
    fn bearer_token_is_signed_for_the_global_host_in_every_region() {
        use chrono::TimeZone;
        let now = chrono::Utc.with_ymd_and_hms(2026, 1, 2, 3, 4, 5).unwrap();
        // A token presigned for `bedrock.eu-west-1.amazonaws.com` is refused;
        // AWS's generator signs the global host and keeps the region in the scope.
        let a = sign_bearer_token(&("AKIDEXAMPLE".into(), "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY".into(), Some("tok/en+=".into())), "eu-west-1", now, 43200);
        use base64::Engine;
        let url = String::from_utf8(base64::engine::general_purpose::STANDARD.decode(a.strip_prefix("bedrock-api-key-").unwrap()).unwrap()).unwrap();
        assert!(url.starts_with("bedrock.amazonaws.com/?Action=CallWithBearerToken&"), "{url}");
        assert!(url.contains("X-Amz-Credential=AKIDEXAMPLE%2F20260102%2Feu-west-1%2Fbedrock%2Faws4_request"), "{url}");
        assert!(url.ends_with("&Version=1"), "{url}");
        // us-east-1, checked against a reference generator with the same inputs.
        let b = sign_bearer_token(&("AKID".into(), "SK".into(), None), "us-east-1", now, 900);
        assert_eq!(b, "bedrock-api-key-YmVkcm9jay5hbWF6b25hd3MuY29tLz9BY3Rpb249Q2FsbFdpdGhCZWFyZXJUb2tlbiZYLUFtei1BbGdvcml0aG09QVdTNC1ITUFDLVNIQTI1NiZYLUFtei1DcmVkZW50aWFsPUFLSUQlMkYyMDI2MDEwMiUyRnVzLWVhc3QtMSUyRmJlZHJvY2slMkZhd3M0X3JlcXVlc3QmWC1BbXotRGF0ZT0yMDI2MDEwMlQwMzA0MDVaJlgtQW16LUV4cGlyZXM9OTAwJlgtQW16LVNpZ25lZEhlYWRlcnM9aG9zdCZYLUFtei1TaWduYXR1cmU9MGVlNDFkZjQ0ZTU0MDk3MTgwNTVmZGIzYmJiNDNmMjZiOGEzYmZjMjVlMTgzMjVhZTViZjIyOTEyNDQ3NTFlNCZWZXJzaW9uPTE=");
    }

    /// A Mantle stand-in that records each request head and refuses it, so a
    /// test sees exactly the headers a provider sent.
    async fn recording_mantle() -> (String, Arc<std::sync::Mutex<Vec<String>>>) {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        let seen: Arc<std::sync::Mutex<Vec<String>>> = Default::default();
        let seen2 = seen.clone();
        tokio::spawn(async move {
            loop {
                let (mut s, _) = l.accept().await.unwrap();
                let mut buf = vec![0u8; 65536];
                let mut got = 0;
                loop {
                    let k = s.read(&mut buf[got..]).await.unwrap();
                    got += k;
                    let text = String::from_utf8_lossy(&buf[..got]).to_string();
                    if let Some(h) = text.find("\r\n\r\n") {
                        let cl: usize = text[..h].lines().find_map(|l| l.to_lowercase().strip_prefix("content-length: ").map(|v| v.trim().parse().unwrap())).unwrap_or(0);
                        if got >= h + 4 + cl || k == 0 {
                            seen2.lock().unwrap().push(text[..h].to_lowercase());
                            break;
                        }
                    }
                }
                let body = r#"{"error":{"type":"invalid_request_error","message":"stop"}}"#;
                let resp = format!("HTTP/1.1 400 Bad Request\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
                s.write_all(resp.as_bytes()).await.unwrap();
                let _ = s.shutdown().await;
            }
        });
        (format!("http://{addr}"), seen)
    }

    fn mantle_at(base: &str, model: &str, project: Option<&str>) -> BedrockProvider {
        let mut kw = Kwargs::new();
        kw.insert("max_tokens".into(), json!(16));
        BedrockProvider {
            model: model.into(),
            region: "us-east-1".into(),
            base: base.into(),
            profile: None,
            bearer: Some("t".into()),
            project: project.map(String::from),
            kw,
            provider_name: None,
        }
    }

    /// A project ID reaches Mantle in the header each surface reads:
    /// `OpenAI-Project` for the OpenAI-compatible APIs, `anthropic-workspace-id`
    /// for Messages. Without one, neither is sent and AWS uses the account's
    /// default project.
    #[tokio::test]
    async fn the_project_id_is_sent_in_each_surfaces_header() {
        let (base, seen) = recording_mantle().await;
        let ask = [ChatMessage::user("hi")];
        for (model, project) in [("anthropic.claude-x", Some("proj_abc")), ("openai.gpt-oss-120b", Some("proj_abc")), ("anthropic.claude-x", None), ("openai.gpt-oss-120b", None)] {
            let _ = mantle_at(&base, model, project).chat(&ask, None, &Kwargs::new()).await;
        }
        let heads = seen.lock().unwrap().clone();
        assert_eq!(heads.len(), 4, "one request per call, no retries: {heads:?}");
        assert!(heads[0].contains("anthropic-workspace-id: proj_abc") && !heads[0].contains("openai-project"));
        assert!(heads[1].contains("openai-project: proj_abc") && !heads[1].contains("anthropic-workspace-id"));
        assert!(heads[2..].iter().all(|h| !h.contains("openai-project") && !h.contains("anthropic-workspace-id")));
    }

    /// Thinking on picks Responses by default, which Mantle serves only for
    /// OpenAI's models: another model it does not describe stays on Chat Completions.
    #[tokio::test]
    async fn thinking_keeps_non_openai_mantle_models_on_chat_completions() {
        let (base, seen) = recording_mantle().await;
        for model in ["qwen.qwen3-next-80b-a3b-instruct", "openai.gpt-oss-120b"] {
            // The agent puts the level in the provider's own kwargs.
            let mut p = mantle_at(&base, model, None);
            p.kw.insert("thinking_level".into(), json!("high"));
            let _ = p.chat(&[ChatMessage::user("hi")], None, &Kwargs::new()).await;
        }
        let heads = seen.lock().unwrap().clone();
        assert!(heads[0].starts_with("post /v1/chat/completions "), "{}", heads[0]);
        assert!(heads[1].starts_with("post /v1/responses "), "{}", heads[1]);
    }

    /// Only Anthropic's models go to a provider that makes its own ids.
    #[test]
    fn bedrock_reports_the_response_id_for_every_model_but_anthropics() {
        let provider = |model: &str| BedrockProvider {
            model: model.into(),
            region: "us-east-1".into(),
            base: mantle_base("us-east-1"),
            profile: None,
            bearer: Some("token".into()),
            project: None,
            kw: Kwargs::new(),
            provider_name: Some("bedrock".into()),
        };
        assert!(provider("openai.gpt-oss-120b").reports_response_id());
        assert!(!provider("anthropic.claude-haiku-4-5").reports_response_id());
        assert!(!provider("us.anthropic.claude-haiku-4-5-v1:0").reports_response_id());
    }
}
