//! Tool calls waiting for the user's approval (`appv3_agent::approvals`):
//! the open card of a session, and the user's choice on it.

use crate::error::{ApiError, ApiResult};
use crate::schema::Body;
use crate::util::*;
use crate::AppState;
use appv3_agent::approvals::{self, Answer, AnswerError, Choice};
use axum::extract::Path as AxPath;
use axum::response::Response;
use axum::routing::{get, post};
use axum::Router;
use bytes::Bytes;
use serde_json::json;

/// Longest reason the user may type when denying.
pub const MAX_REASON_CHARS: usize = 2000;

pub fn router() -> Router<AppState> {
    Router::new().route("/{session_id}/approval", get(get_open)).route("/{session_id}/approval/{approval_id}", post(answer))
}

/// The open card (`null` when none), as `approval_requested` carries it.
async fn get_open(AxPath(raw): AxPath<String>) -> ApiResult<Response> {
    let sid = path_uuid("session_id", &raw)?;
    let card = approvals::open(&sid).map(|(card, waiting)| card.to_json(waiting));
    Ok(json(json!({ "approval": card })))
}

/// `{"decision": "allow_once" | "always_allow" | "deny", "reason"?: string}`.
async fn answer(AxPath((raw, raw_id)): AxPath<(String, String)>, body: Bytes) -> ApiResult<Response> {
    let sid = path_uuid("session_id", &raw)?;
    let id = path_uuid("approval_id", &raw_id)?;
    let v = body_value(&body)?;
    let mut b = Body::new(&v)?;
    let decision = b.str("decision", None);
    let reason = b.opt_str("reason");
    b.finish(&["decision", "reason"])?;
    if reason.as_ref().is_some_and(|r| r.chars().count() > MAX_REASON_CHARS) {
        return Err(ApiError::unprocessable(format!("reason exceeds {MAX_REASON_CHARS} characters.")));
    }
    let choice = match decision.as_str() {
        "allow_once" => Choice::AllowOnce,
        "always_allow" => Choice::AlwaysAllow,
        "deny" => Choice::Deny(reason),
        _ => return Err(ApiError::unprocessable("decision must be \"allow_once\", \"always_allow\" or \"deny\"")),
    };
    match approvals::answer_saving_rule(&sid, &id, choice) {
        Ok(ans) => {
            let (outcome, rule, rule_error) = match &ans {
                Answer::AlwaysAllow(Ok(r)) => ("always_allowed", Some(r.subject.to_string()), None),
                Answer::AlwaysAllow(Err(e)) => ("allowed", None, Some(e.clone())),
                Answer::Deny(_) => ("denied", None, None),
                _ => ("allowed", None, None),
            };
            Ok(json(json!({ "outcome": outcome, "rule": rule, "rule_error": rule_error })))
        }
        Err(AnswerError::NotOpen) => Err(ApiError::new(409, "Already answered, or no longer waiting.")),
    }
}
