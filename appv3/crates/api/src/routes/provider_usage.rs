//! The provider usage routes of `/api/settings/providers`: the connected
//! providers' summary, one provider's (or one account's) usage, and a reset.
//! `crate::usage` reads and caches them.

use crate::error::{ApiError, ApiResult};
use crate::usage::{self, UsageError};
use crate::util::*;
use axum::extract::Path as AxPath;
use axum::response::Response;
use serde_json::json;

pub(super) async fn summary(q: Qs) -> ApiResult<Response> {
    let force = q.bool("force_refresh", false)?;
    Ok(json(usage::usage_summary(force).await))
}

pub(super) async fn usage(AxPath(id): AxPath<String>, q: Qs) -> ApiResult<Response> {
    let credential_id = q.opt("credential_id").filter(|c| !c.is_empty());
    let force = q.bool("force_refresh", false)?;
    match usage::get_usage(&id, credential_id.as_deref(), force).await {
        Ok(v) => Ok(json(v)),
        Err(error) => Err(usage_error(error)),
    }
}

fn usage_error(error: UsageError) -> ApiError {
    match error {
        UsageError::RateLimited { retry_after, retry_at, last_good } => ApiError::with_detail(
            429,
            json!({
                "code": "usage_rate_limited", "message": "Usage is rate-limited.", "retry_after": retry_after,
                "retry_at": retry_at, "last_good": last_good,
            }),
        )
        .header("retry-after", &retry_after.unwrap_or(60).to_string()),
        UsageError::Unsupported(_) => ApiError::with_detail(404, json!({"code":"usage_unsupported", "message":"Usage monitoring is not supported for this provider."})),
        UsageError::Credentials(_) => ApiError::with_detail(404, json!({"code":"usage_credentials", "message":"Reconnect this account to check usage."})),
        UsageError::Rejected(_) => ApiError::with_detail(422, json!({"code":"usage_rejected", "message":"Usage is not available for this account."})),
        UsageError::Unavailable(_) => ApiError::with_detail(502, json!({"code":"usage_unavailable", "message":"Provider usage is unavailable right now."})),
        UsageError::UnavailableWithData(last_good) => {
            ApiError::with_detail(502, json!({"code":"usage_unavailable", "message":"Provider usage is unavailable right now.", "last_good":last_good}))
        }
    }
}

pub(super) async fn reset(AxPath(id): AxPath<String>, q: Qs) -> ApiResult<Response> {
    let credential_id = q.opt("credential_id").filter(|c| !c.is_empty());
    match usage::consume_provider_reset(&id, credential_id.as_deref()).await {
        Ok(v) => Ok(json(v)),
        Err(error) => Err(usage_error(error)),
    }
}
