//! The sign-in cache file: the tokens, the registered client, and what
//! renewing the tokens needs, in one file the owner alone can read.
//!
//! A file an older build wrote holds `tokens` and `client_info` and no
//! `renewal` block; it loads as before (no known expiry, renewal at the
//! server's own `/token`), and an older build reading a newer file ignores
//! the extra key.

use super::{norm_http, norm_secure_http, quote_all, validate_client_info, Token};
use crate::client::McpError;
use crate::config::{resolve_secret_refs_with, OAuthConfig};
use serde_json::{json, Map, Value};
use std::path::PathBuf;

// ── cache file ──────────────────────────────────────────────────────────────

/// The cache file's name for server `name`. A name from `mcp.json` (letters,
/// digits, `_`, `-`) is the file's stem, as earlier releases stored it. A byte outside
/// `[A-Za-z0-9._~-]` is written as `%XX`: a plugin's server is
/// `<plugin>/<server>`, and encoded (`<plugin>%2F<server>`) that stays one
/// file in `mcp-oauth/` that no name from `mcp.json` can reach (it has
/// neither a `/` nor a `%`), whatever the plugin calls itself.
fn cache_file_name(name: &str) -> String {
    format!("{}.json", quote_all(name))
}

pub(super) fn cache_path(name: &str) -> PathBuf {
    appv3_core::settings().cache_dir.join("mcp-oauth").join(cache_file_name(name))
}

pub fn has_cached_oauth_tokens(name: &str) -> bool {
    let path = cache_path(name);
    let Ok(text) = std::fs::read_to_string(&path) else { return false };
    let Ok(data) = serde_json::from_str::<Value>(&text) else { return false };
    data.get("tokens").map(appv3_core::pyjson::truthy).unwrap_or(false)
}

/// Remove cached OAuth state (tokens + dynamically registered client).
pub fn clear_cached_oauth(name: &str) {
    let _ = std::fs::remove_file(cache_path(name));
}

pub(super) fn unresolved_secret_ref(raw: &str, resolved: &str) -> bool {
    raw.starts_with('$') && raw == resolved
}

/// What renewing the stored tokens needs, saved with them in the same
/// write: the absolute expiry, the token endpoint discovery named, and the
/// resource the tokens were issued for. Without it a restarted client would
/// take the stored tokens as valid for ever and renew at a guessed address.
#[derive(Debug, Clone, Default, PartialEq)]
pub(super) struct Renewal {
    /// Absolute unix time (seconds) the access token expires. `None`: unknown.
    pub expires_at: Option<f64>,
    /// The token endpoint discovery named. `None`: renew at the server's own
    /// `/token`, as a file from an older build does.
    pub token_endpoint: Option<String>,
    /// The `resource` the tokens were issued for, when discovery named one.
    pub resource: Option<String>,
}

// ── token storage ───────────────────────────────────────────────────────────

pub(super) struct FileTokenStorage {
    path: PathBuf,
    oauth: OAuthConfig,
    /// Whether `${NAME}`s may resolve to stored model provider keys (not for a project's server).
    providers: bool,
}

impl FileTokenStorage {
    pub(super) fn at(name: &str, oauth: OAuthConfig, providers: bool) -> Self {
        FileTokenStorage { path: cache_path(name), oauth, providers }
    }

    pub(super) fn read(&self) -> Result<Map<String, Value>, McpError> {
        if !self.path.is_file() {
            return Ok(Map::new());
        }
        let text = std::fs::read_to_string(&self.path).map_err(|e| McpError::Transport("OSError", e.to_string()))?;
        match serde_json::from_str::<Value>(&text) {
            Ok(Value::Object(m)) => Ok(m),
            Ok(other) => Err(McpError::Transport("AttributeError", format!("'{}' object has no attribute 'get'", appv3_core::pyjson::py_type_name(&other)))),
            Err(e) => Err(McpError::Transport("JSONDecodeError", e.to_string())),
        }
    }

    fn write(&self, data: &Map<String, Value>) -> Result<(), McpError> {
        let text = appv3_core::pyjson::dumps_indent(&Value::Object(data.clone()), 2) + "\n";
        appv3_core::secret_files::write_secret_file(&self.path, &text).map_err(|e| McpError::Transport("OSError", e.to_string()))
    }

    pub(super) fn get_tokens(&self) -> Result<Option<Token>, McpError> {
        let data = self.read()?;
        match data.get("tokens") {
            Some(raw) if appv3_core::pyjson::truthy(raw) => Token::validate(raw).map(Some).map_err(|e| McpError::Transport("ValidationError", e)),
            _ => Ok(None),
        }
    }

    /// The tokens and what renewing them needs, in one write.
    pub(super) fn set_tokens(&self, t: &Token, renewal: &Renewal) -> Result<(), McpError> {
        let mut data = self.read()?;
        data.insert("tokens".into(), t.dump());
        data.insert("renewal".into(), json!({"expires_at": renewal.expires_at, "token_endpoint": renewal.token_endpoint, "resource": renewal.resource}));
        self.write(&data)
    }

    /// What renewing the stored tokens needs. The endpoint gets the checks a
    /// freshly discovered one gets (https, or http on this machine); one that
    /// fails them is not used, and renewal falls back to the server's own
    /// `/token`, as a file without the key does.
    pub(super) fn get_renewal(&self) -> Result<Renewal, McpError> {
        let data = self.read()?;
        let Some(Value::Object(o)) = data.get("renewal") else { return Ok(Renewal::default()) };
        let token_endpoint = o.get("token_endpoint").and_then(Value::as_str).and_then(norm_secure_http);
        let resource = o.get("resource").and_then(Value::as_str).and_then(norm_http);
        Ok(Renewal { expires_at: o.get("expires_at").and_then(Value::as_f64), token_endpoint, resource })
    }

    /// Forget the tokens (and what renews them) only while the file still
    /// holds `spent` as its refresh token: refresh tokens rotate, and a
    /// writer that renewed since stored tokens this renewal did not spend —
    /// they are not its to delete. `Ok(None)`: cleared, or nothing was
    /// stored. `Ok(Some(t))`: a different sign-in is stored; take it. `Err`:
    /// nothing was cleared and the failure is retryable.
    pub(super) fn clear_spent(&self, spent: Option<&str>) -> Result<Option<Token>, McpError> {
        let mut data = self.read()?;
        let stored = data.get("tokens").filter(|r| appv3_core::pyjson::truthy(r)).and_then(|raw| Token::validate(raw).ok());
        let same = match (&stored, spent) {
            (Some(t), Some(s)) => t.refresh_token.as_deref().is_some_and(|r| appv3_core::auth::constant_time_eq(r, s)),
            (None, None) => true,
            _ => false,
        };
        if !same {
            return match stored {
                Some(t) => Ok(Some(t)),
                None => Err(McpError::Transport("OAuthTokenError", "Token renewal was rejected and the stored sign-in changed under it; the sign-in is kept".into())),
            };
        }
        if stored.is_some() {
            data.insert("tokens".into(), Value::Null);
            data.insert("renewal".into(), Value::Null);
            self.write(&data)?;
        }
        Ok(None)
    }

    pub(super) fn get_client_info(&self) -> Result<Option<Map<String, Value>>, McpError> {
        let data = self.read()?;
        if let Some(raw) = data.get("client_info").filter(|r| appv3_core::pyjson::truthy(r)) {
            return validate_client_info(raw).map(Some).map_err(|e| McpError::Transport("ValidationError", e));
        }
        let Some(raw_id) = self.oauth.client_id.as_deref().filter(|s| !s.is_empty()) else { return Ok(None) };
        let client_id = resolve_secret_refs_with(raw_id, self.providers);
        let raw_secret = self.oauth.client_secret.as_deref().filter(|s| !s.is_empty());
        let mut secret = raw_secret.map(|s| resolve_secret_refs_with(s, self.providers));
        if client_id.is_empty() || unresolved_secret_ref(raw_id, &client_id) {
            return Ok(None);
        }
        if let (Some(raw), Some(s)) = (raw_secret, secret.as_deref()) {
            if !s.is_empty() && unresolved_secret_ref(raw, s) {
                secret = None;
            }
        }
        let method = if secret.as_deref().map(|s| !s.is_empty()).unwrap_or(false) { "client_secret_post" } else { "none" };
        validate_client_info(&json!({"client_id": client_id, "client_secret": secret, "redirect_uris": null, "token_endpoint_auth_method": method}))
            .map(Some)
            .map_err(|e| McpError::Transport("ValidationError", e))
    }

    pub(super) fn set_client_info(&self, ci: &Map<String, Value>) -> Result<(), McpError> {
        let mut data = self.read()?;
        data.insert("client_info".into(), Value::Object(ci.clone()));
        self.write(&data)
    }
}

#[cfg(test)]
mod tests {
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
}
