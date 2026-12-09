//! `questions` in `settings.yaml`: what an `ask_human` question nobody
//! answers does when it expires (Settings → Sessions → Questions).

use super::load_runtime_settings;
use serde::{Deserialize, Serialize};

/// How long an `ask_human` question waits for a reply before it expires: under
/// the ~5-minute idle expiry of the providers' prompt caches (Anthropic,
/// OpenAI/Codex), so the agent's next step still reuses the cached prompt.
pub const QUESTION_REPLY_WINDOW_SECONDS: u64 = 240;

/// What the agent does when an `ask_human` question expires unanswered.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NoReplyAction {
    /// Finish the work that does not need the answer, then end the turn with
    /// the question asked again; the user answers in a message later.
    #[default]
    Stop,
    /// Go on with the options it recommended, stating its assumptions.
    Recommend,
}

impl NoReplyAction {
    pub fn as_str(self) -> &'static str {
        match self {
            NoReplyAction::Stop => "stop",
            NoReplyAction::Recommend => "recommend",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "stop" => Some(NoReplyAction::Stop),
            "recommend" => Some(NoReplyAction::Recommend),
            _ => None,
        }
    }
}

/// `questions` — what happens to an `ask_human` question nobody answers in
/// [`QUESTION_REPLY_WINDOW_SECONDS`] (v3 only). Written only when it differs
/// from the default, so files stay unchanged. A hand-edited unknown value
/// reads as the default rather than failing the whole file.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct QuestionSettings {
    #[serde(deserialize_with = "lax_no_reply")]
    pub on_no_reply: NoReplyAction,
}

fn lax_no_reply<'de, D: serde::Deserializer<'de>>(d: D) -> std::result::Result<NoReplyAction, D::Error> {
    let v = serde_json::Value::deserialize(d)?;
    Ok(v.as_str().and_then(NoReplyAction::parse).unwrap_or_default())
}

impl QuestionSettings {
    pub(super) fn is_default(&self) -> bool {
        *self == Self::default()
    }
}

/// Question settings (defaults when the file is unreadable).
pub fn question_settings() -> QuestionSettings {
    load_runtime_settings().map(|c| c.questions).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime_settings::{load_runtime_settings_from, to_pyyaml, RuntimeSettings};

    /// "Stop where it blocks" is the default and is not written; the other
    /// choice is, and a hand-edited unknown value reads as the default.
    #[test]
    fn question_settings_written_only_when_set() {
        let mut cfg = RuntimeSettings::default();
        assert_eq!(cfg.questions.on_no_reply, NoReplyAction::Stop);
        assert!(!to_pyyaml(&cfg).unwrap().contains("questions"));
        cfg.questions.on_no_reply = NoReplyAction::Recommend;
        let text = to_pyyaml(&cfg).unwrap();
        assert!(text.contains("questions:\n  on_no_reply: recommend\n"), "{text}");
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("settings.yaml");
        std::fs::write(&p, &text).unwrap();
        assert_eq!(load_runtime_settings_from(&p).unwrap().questions.on_no_reply, NoReplyAction::Recommend);
        std::fs::write(&p, "questions:\n  on_no_reply: later\n").unwrap();
        assert_eq!(load_runtime_settings_from(&p).unwrap().questions.on_no_reply, NoReplyAction::Stop);
    }
}
