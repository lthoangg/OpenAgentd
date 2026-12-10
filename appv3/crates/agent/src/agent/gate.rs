//! The permission gate: what the rules and the plugins' asks decide about
//! a call, just before it runs (after the plugins changed its arguments).
//!
//! Deny returns the refusal as the tool result. Ask, with nobody there
//! ([`Unattended`]), is refused too; with someone there the call waits on
//! a card ([`crate::approvals`]) and gives back its concurrency slot while
//! it waits. Calls that already wait on a person (`ask_human`, a plan
//! submission, a setup change to confirm) skip the gate.

use super::{waits_on_a_person, Agent, Unattended};
use crate::approvals::{self, Answer, Card, Reason};
use crate::hooks::RunContext;
use crate::permissions::{always_allow_rule, decide, subject_text};
use crate::plugins::PluginAsk;
use appv3_core::runtime_settings::permissions::{active_rules, Action, Rule};
use appv3_providers::ToolCall;
use serde_json::Value;
use std::sync::Mutex;
use tokio::sync::{Semaphore, SemaphorePermit};

/// The concurrency slot a call holds, so a waiting call can give it back.
pub(super) struct Slot<'a> {
    pub sem: &'a Semaphore,
    pub permit: Mutex<Option<SemaphorePermit<'a>>>,
}

impl<'a> Slot<'a> {
    pub async fn take(sem: &'a Semaphore) -> Slot<'a> {
        let permit = sem.acquire().await.ok();
        Slot { sem, permit: Mutex::new(permit) }
    }
}

/// Most characters of a subject quoted in a refusal.
const SUBJECT_MAX: usize = 200;

fn quoted_subject(subject: &str) -> String {
    let one_line = subject.lines().collect::<Vec<_>>().join(" ");
    if one_line.chars().count() <= SUBJECT_MAX {
        one_line
    } else {
        format!("{}…", one_line.chars().take(SUBJECT_MAX).collect::<String>())
    }
}

/// The tool result of a call a rule denies.
pub fn rule_denied_text(rule: &Rule) -> String {
    format!(
        "Error: Denied by the user's permission rule \"{rule}\" (Settings → Permissions). Do not retry it or work around it; do the rest without it, or ask the user to change the rule."
    )
}

/// The tool result of a call the user denied on its card.
pub fn user_denied_text(why: Option<&str>) -> String {
    match why {
        Some(w) => format!("Error: The user denied this call. They said: {w}"),
        None => "Error: The user denied this call. Do not retry it unless they ask.".into(),
    }
}

pub const SUPERSEDED_TEXT: &str = "Not run: the user sent a new message instead of answering.";

impl Unattended {
    /// The tool result of a call that needs approval when nobody is there.
    pub(super) fn approval_refusal(self, subject: &str) -> String {
        let subject = quoted_subject(subject);
        match self {
            Self::Goal => crate::prompts::s("goal_unattended_approval").replace("{subject}", &subject),
            Self::Delegate => format!(
                "Error: Not run: the user's permission rules ask before \"{subject}\", and you work for the agent that sent your task, so nobody can approve it here. Do the rest without it and name what needs approval in your final answer."
            ),
            Self::Run | Self::Scheduled => {
                let why = if self == Self::Run { "this is a one-shot run" } else { "a scheduled task started this turn" };
                format!(
                    "Error: Not run: the user's permission rules ask before \"{subject}\", and nobody is there to approve it ({why}). Do the rest without it and say in your final reply what needed approval."
                )
            }
        }
    }
}

/// Where a call's card belongs: its own transcript row, or for a call
/// inside `script` (id `parent.n`), the script's row.
fn anchor(call_id: &str) -> (String, bool) {
    let nested = crate::tools::script::NESTED.try_with(|_| ()).is_ok();
    match call_id.rsplit_once('.') {
        Some((parent, n)) if nested && !parent.is_empty() && n.chars().all(|c| c.is_ascii_digit()) => (parent.to_string(), true),
        _ => (call_id.to_string(), false),
    }
}

impl Agent {
    /// `Some(result)` when `call` must not run; `None` to run it.
    pub(super) async fn permission_gate(&self, ctx: &RunContext, unattended: Option<Unattended>, call: &ToolCall, asks: Vec<PluginAsk>, slot: Option<&Slot<'_>>) -> Option<String> {
        if waits_on_a_person(call) {
            return None;
        }
        let (tool, args) = (call.function.name.as_str(), call.function.arguments.as_str());
        let rules = active_rules();
        let verdict = decide(&rules, tool, args);
        if verdict.action == Action::Deny {
            let rule = verdict.rule.expect("a deny has its rule");
            tracing::info!("permission_denied agent={} tool={} rule={}", self.name, tool, rule);
            return Some(rule_denied_text(&rule));
        }
        if verdict.action == Action::Allow && asks.is_empty() {
            return None;
        }
        let subject = subject_text(tool, args);
        if let Some(u) = unattended {
            tracing::info!("permission_ask_refused agent={} tool={} unattended={:?}", self.name, tool, u);
            return Some(u.approval_refusal(&subject));
        }
        let Some(session_id) = ctx.session_id.clone().filter(|s| !s.is_empty()) else {
            return Some("Error: Not run: this call needs the user's approval, and there is no session to ask in.".into());
        };
        let mut reasons = vec![];
        if let (Action::Ask, Some(rule)) = (verdict.action, &verdict.rule) {
            reasons.push(Reason::Rule(rule.to_string()));
        }
        let plugin_asked = !asks.is_empty();
        reasons.extend(asks.into_iter().map(|a| Reason::Plugin { plugin: a.plugin, reason: a.reason }));
        let (tool_call_id, in_script) = anchor(&call.id);
        let arguments = serde_json::from_str::<Value>(&crate::tool_mask::masked(args.to_string())).unwrap_or(Value::Null);
        let card = Card {
            id: uuid::Uuid::new_v4().to_string(),
            session_id,
            call_id: call.id.clone(),
            tool_call_id,
            in_script,
            agent_name: self.name.clone(),
            tool: tool.to_string(),
            subject,
            arguments,
            reasons,
            // A rule cannot silence a plugin's ask.
            always: if plugin_asked { None } else { always_allow_rule(&rules, tool, args) },
        };
        let recheck: approvals::Recheck = {
            let (tool, args) = (tool.to_string(), args.to_string());
            Box::new(move || {
                if plugin_asked {
                    return None;
                }
                let v = decide(&active_rules(), &tool, &args);
                match v.action {
                    Action::Allow => Some(Answer::Rechecked(None)),
                    Action::Deny => v.rule.map(|r| Answer::Rechecked(Some(rule_denied_text(&r)))),
                    Action::Ask => None,
                }
            })
        };
        // Waiting must not hold a slot other calls need.
        if let Some(s) = slot {
            s.permit.lock().unwrap().take();
        }
        let answer = approvals::request(card, recheck).await;
        if let Some(s) = slot {
            let permit = s.sem.acquire().await.ok();
            *s.permit.lock().unwrap() = permit;
        }
        tracing::info!("permission_answered agent={} tool={} answer={:?}", self.name, tool, std::mem::discriminant(&answer));
        match answer {
            Answer::AllowOnce | Answer::AlwaysAllow(_) | Answer::Rechecked(None) => None,
            Answer::Deny(why) => Some(user_denied_text(why.as_deref())),
            Answer::Superseded => Some(SUPERSEDED_TEXT.into()),
            Answer::Rechecked(Some(text)) => Some(text),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nobody_there_says_why_for_each_reason() {
        let s = |u: Unattended| u.approval_refusal("git push origin main");
        assert!(s(Unattended::Scheduled).contains("(a scheduled task started this turn)"));
        assert!(s(Unattended::Run).contains("(this is a one-shot run)"));
        assert!(s(Unattended::Delegate).contains("you work for the agent that sent your task"));
        assert!(s(Unattended::Goal).contains("nobody is watching this goal"));
        for u in [Unattended::Scheduled, Unattended::Run, Unattended::Delegate, Unattended::Goal] {
            assert!(s(u).starts_with("Error: Not run: the user's permission rules ask before \"git push origin main\""), "{}", s(u));
        }
        let long = Unattended::Run.approval_refusal(&"x\n".repeat(400));
        assert!(long.contains("x x x") && long.contains('…') && long.len() < 900, "{long}");
    }

    #[test]
    fn denials_name_the_rule_or_the_users_words() {
        use appv3_core::runtime_settings::permissions::Subject;
        let rule = Rule { subject: Subject::Tool("shell".into()), action: Action::Deny };
        assert!(rule_denied_text(&rule).starts_with("Error: Denied by the user's permission rule \"shell: deny\""));
        assert_eq!(user_denied_text(Some("No.")), "Error: The user denied this call. They said: No.");
    }
}
