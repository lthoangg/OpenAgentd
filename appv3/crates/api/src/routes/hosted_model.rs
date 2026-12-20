//! The hosted model's two settings routes: its models as the signed-in
//! account's endpoint lists them, and the notice that it runs online. The
//! rest of the provider is the generic one in `settings` (`crate::providers`
//! says where its models and account come from).

use crate::error::{ApiError, ApiResult};
use crate::providers as prov;
use crate::schema::Body;
use crate::util::*;
use appv3_core::runtime_settings as rs;
use axum::extract::Path as AxPath;
use axum::response::Response;
use bytes::Bytes;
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

/// `PUT /providers/agentd/hosted-notice`: the user was told the hosted model
/// runs online and receives their prompts (`accepted: true`), or takes the
/// choice back. The model is neither offered nor built before.
pub(super) async fn notice(AxPath(id): AxPath<String>, raw: Bytes) -> ApiResult<Response> {
    let v = body_value(&raw)?;
    let mut b = Body::new(&v)?;
    let accepted = b.bool("accepted", None);
    b.finish(&["accepted"])?;
    if !prov::hosted(&id) {
        return Err(ApiError::not_found(format!("Provider '{id}' has no notice.")));
    }
    rs::set_hosted_notice_accepted(&id, accepted).map_err(ApiError::internal)?;
    Ok(json(json!({"provider": id, "accepted": accepted})))
}
