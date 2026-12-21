//! Turn-level error types and `format_agent_error`.

use serde_json::{json, Value};

#[derive(Debug, Clone, thiserror::Error)]
pub enum AgentError {
    #[error("{0}")]
    RateLimit(String),
    #[error("{message}")]
    Connection { message: String, error_type: Option<String>, provider: Option<String> },
    #[error("{message}")]
    Auth { message: String, status: Option<u16>, provider: Option<String> },
    #[error("{message}")]
    Request { message: String, status: Option<u16>, provider: Option<String> },
    /// The provider kept failing, or the request could never be completed.
    /// `details` is the transport's own text (URL, status line, the
    /// provider's message): for Copy details, never the card's sentence.
    #[error("{message}")]
    Unavailable { message: String, details: String, status: Option<u16>, provider: Option<String> },
    /// The model's safety classifier declined (`stop_reason: "refusal"`).
    #[error("{message}")]
    Refusal { message: String, provider: Option<String> },
    /// The hosted model refused the turn for a reason a retry now will not
    /// fix. `code` is its wire code (`usage_limit_reached`,
    /// `hosted_model_unavailable`, `model_access_required`,
    /// `hosted_model_off`, `allowance_ended`); `resets_at` (unix seconds) when the gate gave one,
    /// for a countdown the client keeps right. The message names no time.
    #[error("{message}")]
    Hosted { message: String, code: &'static str, resets_at: Option<i64> },
    #[error("{0}")]
    Unconfigured(String),
    /// Plain `RuntimeError` / generic exception text.
    #[error("{0}")]
    Other(String),
    /// Hard cancellation — not an error state.
    #[error("cancelled")]
    Cancelled,
}

/// The error's `error.type` / `exception.type` on a span. The names stay
/// the ones older traces hold, so the trace views group them together.
pub fn error_type(e: &AgentError) -> &'static str {
    match e {
        AgentError::RateLimit(_) => "ProviderRateLimitError",
        AgentError::Connection { .. } => "ProviderConnectionError",
        AgentError::Auth { .. } => "ProviderAuthenticationError",
        AgentError::Request { .. } => "ProviderRequestError",
        AgentError::Unavailable { .. } => "ProviderUnavailableError",
        AgentError::Refusal { .. } => "ModelRefusalError",
        AgentError::Hosted { .. } => "HostedModelRefusedError",
        AgentError::Unconfigured(_) => "UnconfiguredProviderError",
        AgentError::Other(_) => "RuntimeError",
        AgentError::Cancelled => CANCELLED,
    }
}

/// `exception.type` of work the user stopped.
pub const CANCELLED: &str = "Cancelled";

impl AgentError {
    pub fn is_logged_as_warning(&self) -> bool {
        !matches!(self, AgentError::Other(_))
    }
}

/// Format an agent error as `{message, title, code, category[, details][, agent]}`.
pub fn format_agent_error(e: &AgentError, agent: Option<&str>) -> Value {
    let (title, code, category) = match e {
        AgentError::Auth { .. } => ("Provider Authentication Failed".to_string(), "provider_auth_failed", "provider"),
        AgentError::RateLimit(_) => ("Rate Limit Exceeded".to_string(), "provider_rate_limit", "provider"),
        AgentError::Connection { provider, .. } => (
            match provider {
                Some(p) if !p.is_empty() => format!("{p} Connection Failed"),
                _ => "Provider Connection Failed".to_string(),
            },
            "provider_connection_failed",
            "network",
        ),
        AgentError::Request { .. } => ("Provider Request Error".to_string(), "provider_request_failed", "provider"),
        AgentError::Unavailable { provider, .. } => (
            match provider {
                Some(p) if !p.is_empty() => format!("{p} is unavailable"),
                _ => "The provider is unavailable".to_string(),
            },
            "provider_unavailable",
            "provider",
        ),
        AgentError::Refusal { .. } => ("Model Declined to Continue".to_string(), "model_refusal", "provider"),
        AgentError::Hosted { code, .. } => ("Hosted model".to_string(), *code, "provider"),
        AgentError::Unconfigured(_) => ("Agent Not Configured".to_string(), "agent_not_configured", "provider"),
        AgentError::Other(_) | AgentError::Cancelled => ("Agent Execution Error".to_string(), "agent_execution_failed", "system"),
    };
    let mut v = json!({"message": e.to_string(), "title": title, "code": code, "category": category});
    if let AgentError::Unavailable { details, .. } = e {
        if !details.is_empty() {
            v["details"] = json!(details);
        }
    }
    if let AgentError::Hosted { resets_at: Some(at), .. } = e {
        v["resets_at"] = json!(at);
    }
    if let Some(a) = agent.filter(|a| !a.is_empty()) {
        v["agent"] = json!(a);
    }
    v
}
