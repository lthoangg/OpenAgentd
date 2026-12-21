//! How the hosted model's refusals are planned: final, bounded or retried.

use super::*;
use appv3_providers::hosted_model::TokenRefusal;

fn hosted_429(code: &str, extra: &str, retry_after: &str) -> ProviderError {
    http(429, &format!(r#"{{"error":{{"code":"{code}"{extra}}}}}"#), Some(retry_after))
}

fn unix_now() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() as i64
}

/// A final hosted refusal: its message, wire code and reset time.
fn hosted_end(p: Plan) -> (String, &'static str, Option<i64>) {
    match p.recovery {
        Recovery::Fail(ModelError::Agent(AgentError::Hosted { message, code, resets_at })) => (message, code, resets_at),
        other => panic!("not a final hosted refusal: {other:?}"),
    }
}

/// The hosted model's used-up allowance is final: no wait, no retry. The
/// reset time goes with the error as the gate sent it, for a countdown that
/// stays right; the sentence names no time, so a reloaded card is never
/// stale. The same body from another provider is not read this way.
#[test]
fn a_used_up_hosted_allowance_ends_the_turn_with_its_reset_time() {
    let hosted = "agentd:fixture-model";
    let at = unix_now() + 7500;
    let limit = hosted_429("usage_limit_reached", &format!(r#","resets_at":{at}"#), "7500");
    let p = plan_recovery(&limit, Spent::default(), None, || None, hosted);
    assert_eq!(p.rate_limit, None, "no rate-limit countdown is announced");
    let (said, code, resets_at) = hosted_end(p);
    assert_eq!((code, resets_at), ("usage_limit_reached", Some(at)));
    assert!(said.contains("hosted model's allowance is used up") && !said.contains("resets in"), "{said}");
    // However short or absent the advertised wait, it is still final.
    let (_, code, resets_at) = hosted_end(plan_recovery(&hosted_429("usage_limit_reached", "", "1"), Spent::default(), None, || None, hosted));
    assert_eq!((code, resets_at), ("usage_limit_reached", None), "no reset is invented");
    // Another provider's usage_limit_reached keeps its own handling (a quota wait).
    let other = plan_recovery(&limit, Spent::default(), None, || None, "mock:mock");
    assert!(matches!(other.recovery, Recovery::Wait(Wait::Quota { .. })), "{other:?}");
}

/// An ended allowance ends the turn for good, under the name the gate gave
/// it, and says the other ways to keep going. A name that is blank or not
/// plain text gives way to a generic one, and no reset is counted down.
#[test]
fn an_ended_hosted_allowance_ends_the_turn_under_its_name() {
    let hosted = "agentd:fixture-model";
    let ended = |name: &str| http(403, &format!(r#"{{"error":{{"code":"allowance_ended","name":{name},"ended_at":1767000000}}}}"#), None);
    let (said, code, resets_at) = hosted_end(plan_recovery(&ended(r#""Free month""#), Spent::default(), None, || None, hosted));
    assert_eq!((code, resets_at), ("allowance_ended", None));
    assert!(said.starts_with("Free month ended."), "{said}");
    assert!(said.contains("your own API key") && said.contains("sign in to a provider") && said.contains("local model"), "{said}");
    for bad in [r#""  ""#, r#""line\nbreak""#, "null", &format!("\"{}\"", "x".repeat(81))] {
        let (said, _, _) = hosted_end(plan_recovery(&ended(bad), Spent::default(), None, || None, hosted));
        assert!(said.starts_with("The hosted model's free allowance ended."), "{bad}: {said}");
    }
    // A tier the gate does not know is no access, said the same way.
    let unknown = http(403, r#"{"error":{"code":"tier_unknown"}}"#, None);
    let (_, code, _) = hosted_end(plan_recovery(&unknown, Spent::default(), None, || None, hosted));
    assert_eq!(code, "model_access_required");
}

/// A token the cloud refuses ends the turn at once and says why: the account
/// has no access, or the hosted model is off for now. Neither is retried.
#[test]
fn a_refused_hosted_token_ends_the_turn_and_says_why() {
    let hosted = "agentd:fixture-model";
    let (said, code, resets_at) = hosted_end(plan_recovery(&TokenRefusal::NoAccess.into(), Spent::default(), None, || None, hosted));
    assert_eq!((code, resets_at), ("model_access_required", None));
    assert!(said.contains("doesn't have access to the hosted model"), "{said}");
    let (said, code, _) = hosted_end(plan_recovery(&TokenRefusal::Off.into(), Spent::default(), None, || None, hosted));
    assert_eq!(code, "hosted_model_off");
    assert!(said.contains("hosted model is off for now"), "{said}");
    // The card's title names the hosted model, and the reset time goes with it.
    let info = crate::errors::format_agent_error(&AgentError::Hosted { message: said, code: "usage_limit_reached", resets_at: Some(42) }, None);
    assert_eq!((info["title"].as_str(), info["code"].as_str(), info["category"].as_str()), (Some("Hosted model"), Some("usage_limit_reached"), Some("provider")));
    assert_eq!(info["resets_at"], 42);
}

/// A busy hosted model is retried a few times on a short wait, never as a
/// quota wait, however long its Retry-After.
#[test]
fn a_busy_hosted_model_is_a_short_bounded_retry() {
    let hosted = "agentd:fixture-model";
    for retry_after in ["2", "3600"] {
        let p = plan_recovery(&hosted_429("hosted_model_busy", "", retry_after), Spent::default(), None, || None, hosted);
        let Recovery::Wait(Wait::Http { delay, .. }) = p.recovery else { panic!("{p:?}") };
        assert!(delay <= crate::retry::MAX_DELAY, "{delay}");
    }
    let spent = Spent { http: MAX_RETRIES - 1, ..Spent::default() };
    let p = plan_recovery(&hosted_429("hosted_model_busy", "", "2"), spent, None, || None, hosted);
    assert!(matches!(p.recovery, Recovery::Exhausted { .. }), "the budget ends it: {p:?}");
}

fn gate_503(reason: &str, extra: &str) -> ProviderError {
    http(503, &format!(r#"{{"error":{{"code":"hosted_model_unavailable","reason":"{reason}"{extra}}}}}"#), Some("45"))
}

/// The gate's spend brake is final for the turn (no retry loop, whatever its
/// Retry-After), says it is high usage, and carries the lift time when the
/// gate sends one. An ordinary 503 and other providers' 503 are retried as before.
#[test]
fn the_hosted_spend_brake_ends_the_turn_and_says_high_usage() {
    let hosted = "agentd:fixture-model";
    let at = unix_now() + 5400;
    let (said, code, resets_at) = hosted_end(plan_recovery(&gate_503("high_usage", &format!(r#","resets_at":{at}"#)), Spent::default(), None, || None, hosted));
    assert_eq!((code, resets_at), ("hosted_model_unavailable", Some(at)));
    assert!(said.contains("unavailable due to high usage"), "{said}");
    let (_, _, resets_at) = hosted_end(plan_recovery(&gate_503("high_usage", ""), Spent::default(), None, || None, hosted));
    assert_eq!(resets_at, None, "no time is invented");
    // Also when the budget is nearly spent: final, not exhausted.
    let spent = Spent { http: MAX_RETRIES - 1, ..Spent::default() };
    hosted_end(plan_recovery(&gate_503("high_usage", ""), spent, None, || None, hosted));
    // Not final: a 503 with another reason, a bare 503, and the same body from another provider.
    for err in [gate_503("no_capacity", ""), http(503, "{}", Some("45")), http(503, "", None)] {
        let p = plan_recovery(&err, Spent::default(), None, || None, hosted);
        assert!(matches!(p.recovery, Recovery::Wait(Wait::Http { .. })), "{err:?} {p:?}");
    }
    let other = plan_recovery(&gate_503("high_usage", ""), Spent::default(), None, || None, "mock:mock");
    assert!(matches!(other.recovery, Recovery::Wait(Wait::Http { .. })), "{other:?}");
}

/// A concurrency or room refusal is a short bounded retry, whatever its
/// Retry-After, and when the budget is spent it says the model is busy:
/// not that a quota ran out.
#[test]
fn a_hosted_concurrency_refusal_is_bounded_and_ends_as_busy_not_quota() {
    let hosted = "agentd:fixture-model";
    let refusals = [
        http(429, r#"{"error":{"code":"too_many_concurrent","reason":"account_cap","limit":4,"in_use":4}}"#, Some("3600")),
        http(429, r#"{"error":{"code":"too_many_concurrent","reason":"fleet_busy"}}"#, Some("2")),
        hosted_429("hosted_model_busy", "", "3600"),
    ];
    for err in &refusals {
        let p = plan_recovery(err, Spent::default(), None, || None, hosted);
        let Recovery::Wait(Wait::Http { delay, .. }) = p.recovery else { panic!("{err:?} {p:?}") };
        assert!(delay <= crate::retry::MAX_DELAY, "{delay}");
        let spent = Spent { http: MAX_RETRIES - 1, ..Spent::default() };
        let Recovery::Exhausted { error: ModelError::Agent(AgentError::Unavailable { message, .. }), .. } = plan_recovery(err, spent, None, || None, hosted).recovery else {
            panic!("{err:?}")
        };
        assert!(message.contains("busy") && !message.to_lowercase().contains("quota"), "{message}");
    }
    // The same body from another provider is an ordinary 429.
    let other = plan_recovery(&refusals[0], Spent::default(), None, || None, "mock:mock");
    assert!(!matches!(other.recovery, Recovery::Exhausted { .. }));
    // An ordinary hosted 429 that is none of these keeps the quota wording.
    let spent = Spent { http: MAX_RETRIES - 1, ..Spent::default() };
    let Recovery::Exhausted { error: ModelError::Agent(AgentError::RateLimit(_)), .. } = plan_recovery(&http(429, "{}", Some("2")), spent, None, || None, hosted).recovery else {
        panic!("an unknown 429 is unchanged")
    };
}
