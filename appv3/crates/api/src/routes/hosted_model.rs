//! The hosted model's settings route: its models as the signed-in account's
//! endpoint lists them. The rest of the provider is the generic one in `settings` (`crate::providers`
//! says where its models and account come from).

use crate::error::{ApiError, ApiResult};
use crate::util::*;
use axum::response::Response;
use serde_json::json;

/// The hosted model's models, as the signed-in account's endpoint lists them
/// now, kept as it answered. `state` says why there are none: `signed_out`,
/// `unavailable` (the account has no access), `unreachable` (try again),
/// `malformed` or `empty`.
///
/// A client that names the account it is asking for (`credential_id`, the
/// scope it was given) is refused when the server is signed in as another, or
/// when the account changes while the endpoint is asked: its answer is stored
/// under that name. One that names none is served.
pub(super) async fn models(id: &str, account: Option<&str>) -> ApiResult<Response> {
    let changed = || ApiError::conflict("The account changed. Read the models again.");
    if account.is_some_and(|a| appv3_providers::hosted_model::account_scope().as_deref() != Some(a)) {
        return Err(changed());
    }
    let found = appv3_providers::hosted_model::refresh_models().await;
    if account.is_some_and(|a| appv3_providers::hosted_model::account_scope().as_deref() != Some(a)) {
        return Err(changed());
    }
    Ok(match found {
        Ok(models) if !models.is_empty() => json(json!({"provider": id, "models": models, "source": "provider", "model_costs": {}, "state": "ready"})),
        Ok(_) => json(
            json!({"provider": id, "models": [], "source": "provider", "model_costs": {}, "state": "empty", "reason": appv3_providers::hosted_model::HostedError::NoModels.to_string()}),
        ),
        Err(e) => json(json!({"provider": id, "models": [], "source": "provider", "model_costs": {}, "state": e.code(), "reason": e.to_string()})),
    })
}
