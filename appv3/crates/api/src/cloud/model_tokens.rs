//! The hosted model's tokens (`appv3_providers::hosted_model`) from this
//! server's account: one client per connection, set when the connection
//! starts and removed when it stops or the account goes, so a signed-out
//! server gives none. The token stays in that client's memory.

use std::sync::Arc;

use appv3_providers::hosted_model::{self, ModelToken, ModelTokens, TokenRefusal};
use openagentd_cloud::account_state::AccountProblem;
use openagentd_cloud::api::{ApiError, Cloud, Secret};
use openagentd_cloud::tokens::{HOSTED_MODEL_OFF, MODEL_ACCESS_REQUIRED};

struct AccountTokens(Cloud);

#[async_trait::async_trait]
impl ModelTokens for AccountTokens {
    async fn token(&self) -> Result<ModelToken, TokenRefusal> {
        match self.0.model_token().await {
            Ok(t) => Ok(ModelToken::new(t.token.expose())),
            Err(e) => {
                tracing::info!("hosted_model_token_refused status={} code={}", e.status, e.code);
                Err(refusal(&e))
            }
        }
    }

    fn forget(&self, used: &ModelToken) {
        self.0.forget_model_token_if(&Secret::new(used.expose()));
    }

    fn account(&self) -> Option<String> {
        self.0.account_id.clone()
    }
}

/// What a refused token request means for the hosted model.
fn refusal(e: &ApiError) -> TokenRefusal {
    if e.is(HOSTED_MODEL_OFF) {
        return TokenRefusal::Off;
    }
    if e.is(MODEL_ACCESS_REQUIRED) {
        return TokenRefusal::NoAccess;
    }
    match e.problem() {
        Some(AccountProblem::Revoked | AccountProblem::Deleted) => TokenRefusal::SignedOut,
        Some(_) => TokenRefusal::Unavailable,
        None if e.status == 401 => TokenRefusal::SignedOut,
        // Offline, rate limited or a 5xx: Cloud asks for a retry, so it is
        // not an answer about access.
        None if e.is_transient() => TokenRefusal::Unreachable(e.to_string()),
        None => TokenRefusal::Unavailable,
    }
}

/// Gives the hosted model tokens from `cloud`'s account, or (`None`) none.
pub(super) fn publish(cloud: Option<Cloud>) {
    crate::usage::forget_hosted_usage();
    hosted_model::set_model_tokens(cloud.map(|c| Arc::new(AccountTokens(c)) as Arc<dyn ModelTokens>));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn answer(status: u16, code: &str) -> ApiError {
        ApiError { status, code: code.into(), body: Some(json!({ "error": code })), retry_after: None }
    }

    #[test]
    fn refusals_become_the_states_the_hosted_model_shows() {
        assert_eq!(refusal(&answer(403, "hosted_model_off")), TokenRefusal::Off);
        assert_eq!(refusal(&answer(403, "model_access_required")), TokenRefusal::NoAccess);
        assert_eq!(refusal(&answer(403, "device_revoked")), TokenRefusal::SignedOut);
        assert_eq!(refusal(&answer(410, "account_deleted")), TokenRefusal::SignedOut);
        assert_eq!(refusal(&answer(401, "unauthorized")), TokenRefusal::SignedOut);
        assert_eq!(refusal(&answer(403, "account_closing")), TokenRefusal::Unavailable);
        assert_eq!(refusal(&answer(403, "account_unavailable")), TokenRefusal::Unavailable);
        // Cloud asks for a retry with backoff (rate limited, or its access read failed):
        // the turn retries and Settings says it cannot check, not "no access".
        assert!(matches!(refusal(&answer(429, "rate_limited")), TokenRefusal::Unreachable(_)));
        assert!(matches!(refusal(&answer(503, "temporarily_unavailable")), TokenRefusal::Unreachable(_)));
        assert_eq!(refusal(&answer(400, "bad_request")), TokenRefusal::Unavailable);
        let offline = ApiError { status: 0, code: "network".into(), body: None, retry_after: None };
        assert!(matches!(refusal(&offline), TokenRefusal::Unreachable(_)));
    }
}
