//! Which refusals say that a key itself is no good.

use crate::types::ProviderError;
use regex::Regex;
use std::sync::OnceLock;

/// Whether an error text is about the model, not the account.
pub fn blames_the_model(detail: Option<&str>) -> bool {
    static R: OnceLock<Regex> = OnceLock::new();
    let re = R.get_or_init(|| {
        Regex::new(r"(?is)\bmodel\b.*\b(not supported|unsupported|unavailable|not available|does not exist|not found|no access|decommissioned|deprecated|retired)\b").unwrap()
    });
    detail.map(|d| !d.is_empty() && re.is_match(d)).unwrap_or(false)
}

/// Whether the provider refused the key: it is wrong, expired or revoked.
/// A 401 says so, unless its text is about the model or about what the key
/// may do; Google answers a bad key with a 400 that names it. A 403 is about
/// permissions, and a limit or an outage says nothing about the key.
pub fn key_rejected(e: &ProviderError) -> bool {
    static PERMISSION: OnceLock<Regex> = OnceLock::new();
    let permission = PERMISSION.get_or_init(|| Regex::new(r"(?i)insufficient permission|missing scope|not a member|must be a member").unwrap());
    let body = e.body();
    match e.status() {
        Some(401) => !permission.is_match(body) && !blames_the_model(Some(body)),
        Some(400) => body.contains("API_KEY_INVALID"),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn http(status: u16, body: &str) -> ProviderError {
        ProviderError::http(status, "u", body.into(), vec![])
    }

    #[test]
    fn only_a_refusal_of_the_key_itself_counts() {
        for (status, body) in [
            (401, ""),
            (401, r#"{"error":{"code":"invalid_api_key","message":"Incorrect API key provided."}}"#),
            (401, r#"{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}"#),
            (400, r#"{"error":{"code":400,"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}"#),
        ] {
            assert!(key_rejected(&http(status, body)), "{status} {body}");
        }
        for (status, body) in [
            (400, r#"{"error":{"message":"bad request"}}"#),
            (401, r#"{"error":{"message":"You have insufficient permissions for this operation. Missing scopes: model.request"}}"#),
            (401, r#"{"error":{"message":"The requested model is not supported"}}"#),
            (402, ""),
            (403, r#"{"error":{"message":"forbidden"}}"#),
            (429, ""),
            (500, ""),
            (503, ""),
        ] {
            assert!(!key_rejected(&http(status, body)), "{status} {body}");
        }
    }
}
