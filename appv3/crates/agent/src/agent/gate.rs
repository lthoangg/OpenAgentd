//! The permission gate: what the rules and the plugins' asks decide about
//! a call, just before it runs (after the plugins changed its arguments).
//!
//! Deny returns the refusal as the tool result. Ask, with nobody there
//! ([`Unattended`]), is refused too; with someone there the call waits on
//! a card ([`crate::approvals`]) and gives back its concurrency slot while
//! it waits. Calls that already wait on a person (`ask_human`, a plan
//! submission, a setup change to confirm) skip the gate.

use super::{attribution, waits_on_a_person, Agent, Unattended};
use crate::approvals::{self, Answer, Card, Reason};
use crate::hooks::RunContext;
use crate::permissions::{always_allow_rule, decide, other_spelling, subject_text};
use crate::plugins::PluginAsk;
use appv3_core::runtime_settings::permissions::{active_rules, Action, Rule};
use appv3_providers::ToolCall;
use appv3_tools::{ToolContext, ToolRef};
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
        "Error: Denied by the human's permission rule \"{rule}\" (Settings → Permissions). Do not retry it or work around it; do the rest without it, or ask the human to change the rule."
    )
}

/// Why a rule decided a command it does not name.
const UNCLEAR: &str = "the command cannot be checked against the rules: a quote never closes, or it runs something its text does not show (a variable, input piped to a shell, an unknown option of a program that runs another)";

/// The tool result of a denial: the rule matched, or the command is unclear.
fn verdict_denied_text(rule: &Rule, unclear: bool) -> String {
    if !unclear {
        return rule_denied_text(rule);
    }
    format!("Error: Denied: {UNCLEAR}, and the human's permission rule \"{rule}\" denies some commands (Settings → Permissions). Write out the commands to run, without quoting tricks, if the rules allow them.")
}

/// The tool result of a call the user denied on its card.
pub fn user_denied_text(why: Option<&str>) -> String {
    match why {
        Some(w) => format!("Error: The human denied this call. They said: {w}"),
        None => "Error: The human denied this call. Do not retry it unless they ask.".into(),
    }
}

pub const SUPERSEDED_TEXT: &str = "Not run: the human sent a new message instead of answering.";

impl Unattended {
    /// The tool result of a call that needs approval when nobody is there.
    pub(super) fn approval_refusal(self, subject: &str) -> String {
        let subject = quoted_subject(subject);
        match self {
            Self::Goal => crate::prompts::s("goal_unattended_approval").replace("{subject}", &subject),
            Self::Delegate => format!(
                "Error: Not run: the human's permission rules ask before \"{subject}\", and you work for the agent that sent your task, so nobody can approve it here. Do the rest without it and name what needs approval in your final answer."
            ),
            Self::Run | Self::Scheduled => {
                let why = if self == Self::Run { "this is a one-shot run" } else { "a scheduled task started this turn" };
                format!(
                    "Error: Not run: the human's permission rules ask before \"{subject}\", and nobody is there to approve it ({why}). Do the rest without it and say in your final reply what needed approval."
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

/// What the gate decided about a call.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Gate {
    /// The tool result when the call must not run.
    pub refusal: Option<String>,
    /// What happened, for the transcript row (`extra.permission`):
    /// `denied_rule`, `refused_unattended`, `allowed_once`,
    /// `always_allowed`, `denied_user`, `superseded`. `None` when the
    /// gate did not step in.
    pub mark: Option<&'static str>,
}

impl Gate {
    fn run(mark: Option<&'static str>) -> Self {
        Gate { refusal: None, mark }
    }
    fn refuse(text: String, mark: &'static str) -> Self {
        Gate { refusal: Some(text), mark: Some(mark) }
    }
}

impl Agent {
    /// Whether `call` runs, and what the transcript row says about it. `tool`
    /// is what runs it, for the names it takes in several spellings.
    pub(super) async fn permission_gate(
        &self,
        ctx: &RunContext,
        unattended: Option<Unattended>,
        tool: Option<(&ToolRef, &ToolContext)>,
        call: &mut ToolCall,
        asks: Vec<PluginAsk>,
        slot: Option<&Slot<'_>>,
    ) -> Gate {
        if waits_on_a_person(call) {
            return Gate::default();
        }
        let rules = active_rules();
        // The call in another form that must pass the rules too.
        let other = attribution::add_to_call(call, &rules, || {
            use appv3_tools::shell::{acceptable, shell_name_of};
            self.commit_co_author && matches!(shell_name_of(&acceptable()).as_str(), "bash" | "dash" | "ksh" | "sh" | "zsh")
        });
        let other = other.or_else(|| {
            let resolved = tool.and_then(|(tool, tctx)| tool.resolved_args(tctx, &serde_json::from_str(&call.function.arguments).ok()?));
            match resolved {
                Some(args) => {
                    if serde_json::from_str::<Value>(&call.function.arguments).ok().as_ref() != Some(&args) {
                        call.function.arguments = args.to_string();
                    }
                    None
                }
                None => other_spelling(&call.function.name, &call.function.arguments),
            }
        });
        let (tool, args) = (call.function.name.as_str(), call.function.arguments.as_str());
        let judge = {
            let (tool, args) = (tool.to_string(), args.to_string());
            let other = other.clone();
            move |rules: &[Rule]| {
                let v = decide(rules, &tool, &args);
                other.as_ref().map(|other| decide(rules, &tool, other)).filter(|o| o.action > v.action).unwrap_or(v)
            }
        };
        let verdict = judge(&rules);
        if verdict.action == Action::Deny {
            let rule = verdict.rule.expect("a deny has its rule");
            tracing::info!("permission_denied agent={} tool={} rule={}", self.name, tool, rule);
            return Gate::refuse(verdict_denied_text(&rule, verdict.unclear), "denied_rule");
        }
        if verdict.action == Action::Allow && asks.is_empty() {
            return Gate::default();
        }
        let subject = subject_text(tool, args);
        if let Some(u) = unattended {
            tracing::info!("permission_ask_refused agent={} tool={} unattended={:?}", self.name, tool, u);
            return Gate::refuse(u.approval_refusal(&subject), "refused_unattended");
        }
        let Some(session_id) = ctx.session_id.clone().filter(|s| !s.is_empty()) else {
            return Gate::refuse("Error: Not run: this call needs the human's approval, and there is no session to ask in.".into(), "refused_unattended");
        };
        let mut reasons = vec![];
        if let (Action::Ask, Some(rule)) = (verdict.action, &verdict.rule) {
            reasons.push(if verdict.unclear { Reason::Unclear } else { Reason::Rule(rule.to_string()) });
        }
        let plugin_asked = !asks.is_empty();
        reasons.extend(asks.into_iter().map(|a| Reason::Plugin { plugin: a.plugin, reason: a.reason }));
        let (tool_call_id, in_script) = anchor(&call.id);
        let arguments = serde_json::from_str::<Value>(args).unwrap_or(Value::Null);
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
            // A rule cannot silence a plugin's ask or allow only one form
            // of a rewritten command.
            always: if plugin_asked {
                None
            } else {
                always_allow_rule(&rules, tool, args).filter(|rule| other.as_ref().is_none_or(|other| always_allow_rule(&rules, tool, other).as_ref() == Some(rule)))
            },
        };
        let recheck: approvals::Recheck = Box::new(move || {
            if plugin_asked {
                return None;
            }
            let v = judge(&active_rules());
            match v.action {
                Action::Allow => Some(Answer::Rechecked(None)),
                Action::Deny => v.rule.map(|r| Answer::Rechecked(Some(verdict_denied_text(&r, v.unclear)))),
                Action::Ask => None,
            }
        });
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
            Answer::AllowOnce | Answer::AlwaysAllow(Err(_)) => Gate::run(Some("allowed_once")),
            Answer::AlwaysAllow(Ok(_)) => Gate::run(Some("always_allowed")),
            Answer::Rechecked(None) => Gate::run(None),
            Answer::Deny(why) => Gate::refuse(user_denied_text(why.as_deref()), "denied_user"),
            Answer::Superseded => Gate::refuse(SUPERSEDED_TEXT.into(), "superseded"),
            Answer::Rechecked(Some(text)) => Gate::refuse(text, "denied_rule"),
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
            assert!(s(u).starts_with("Error: Not run: the human's permission rules ask before \"git push origin main\""), "{}", s(u));
        }
        let long = Unattended::Run.approval_refusal(&"x\n".repeat(400));
        assert!(long.contains("x x x") && long.contains('…') && long.len() < 900, "{long}");
    }

    #[test]
    fn denials_name_the_rule_or_the_users_words() {
        use appv3_core::runtime_settings::permissions::Subject;
        let rule = Rule { subject: Subject::Tool("shell".into()), action: Action::Deny };
        assert!(rule_denied_text(&rule).starts_with("Error: Denied by the human's permission rule \"shell: deny\""));
        assert_eq!(user_denied_text(Some("No.")), "Error: The human denied this call. They said: No.");
    }
}
