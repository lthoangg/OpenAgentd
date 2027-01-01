//! `update_goal`: a completion claim and the check that judges it, and a
//! blocked report.
//!
//! A `complete` claim is checked by one extra model request over the
//! session's own history and request frame, plus a hidden `<goal_check>`
//! message with the objective, the claimed evidence and the [`runtime_log`] of
//! what actually ran, read from the saved rows. The verdict goes on the goal row;
//! nothing of the check is saved to the transcript.

use super::state::{CheckEvent, GoalEvent};
use super::{end, fence, pause, publish, reason, save, spent, GOAL_NOTE_KEY, GOAL_TURN_KEY, MAX_CHECK_FAILURES, MAX_REJECTED_CLAIMS};
use crate::hooks::otel::{set_usage_span_attributes, GOAL_ID_ATTR, WORKSPACE_ATTR};
use crate::session::AgentSession;
use crate::streaming::{fit_request_images, merge_consecutive_user_messages, ModelError, RetryItem, RetryStream};
use crate::tools::script::{patched_files, RAN_KEY};
use anyhow::{anyhow, Result};
use appv3_core::otel::{self, Span, SpanCtx, SpanKind};
use appv3_db::codec::db_id;
use appv3_db::{self as db, SessionGoal, GOAL_ACTIVE};
use appv3_providers::usage::usage_to_dict;
use appv3_providers::{AssistantMessage, ChatMessage, Kwargs, MessageMeta, ToolCall, Usage};
use appv3_tools::ToolContext;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::time::Duration;

/// Longest a completion check may take.
const CHECK_TIMEOUT: Duration = Duration::from_secs(300);
/// Times the check is asked when it answers without a verdict (sampling can
/// slip back into the agent's role); a second miss is a failed check.
const CHECK_ATTEMPTS: usize = 2;
/// The hidden message that asks the completion check for a verdict.
/// `log` is the [`runtime_log`], fenced already.
pub(super) fn check_text(objective: &str, evidence: &str, log: &str) -> String {
    let (objective, evidence) = (fence(objective.trim(), &CHECK_TAGS), fence(evidence.trim(), &CHECK_TAGS));
    let notes = crate::prompts::s("runtime_notes");
    fill(crate::prompts::s("goal_check"), &[("objective", &objective), ("evidence", &evidence), ("log", log), ("runtime_notes", notes)])
}

/// `template` with each `{key}` of `values` filled in one pass, so text put
/// in (an objective, evidence, a command) is never filled in turn.
fn fill(template: &str, values: &[(&str, &str)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(i) = rest.find('{') {
        out.push_str(&rest[..i]);
        let tail = &rest[i + 1..];
        match values.iter().find(|(k, _)| tail.strip_prefix(k).is_some_and(|t| t.starts_with('}'))) {
            Some((k, v)) => {
                out.push_str(v);
                rest = &tail[k.len() + 1..];
            }
            None => {
                out.push('{');
                rest = tail;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Tags of the check message that text inserted into it must not open or close.
const CHECK_TAGS: [&str; 4] = ["goal_check", "claimed_evidence", "objective", "runtime_log"];
/// [`spent`] from a provider reply's usage (the completion check).
fn call_tokens(u: &Usage) -> i64 {
    spent(u.prompt_tokens, u.cached_tokens.unwrap_or(0), u.completion_tokens)
}

// ── Verdict ──────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct Verdict {
    pub met: bool,
    pub reason: String,
}

/// The check's JSON verdict, if its reply has one.
pub(super) fn read_verdict(text: &str) -> Option<Verdict> {
    let t = text.trim();
    let (s, e) = (t.find('{')?, t.rfind('}')?);
    let v = serde_json::from_str::<Value>(t.get(s..=e)?).ok()?;
    let met = match v.get("met") {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => s.trim().parse::<bool>().ok()?,
        _ => return None,
    };
    let reason =
        v.get("reason").and_then(Value::as_str).map(str::trim).filter(|r| !r.is_empty()).unwrap_or(if met { "The check found the goal met." } else { "The check gave no reason." });
    Some(Verdict { met, reason: crate::util::head_chars(reason, 1000).to_string() })
}

/// Why a check reply without a verdict failed, for the agent and the user.
const NO_VERDICT: &str = "The check replied without a verdict.";
/// Starts the `update_goal` result of a check that gave no verdict (clients
/// read it to show the card).
const CHECK_FAILED_PREFIX: &str = "The completion check failed:";
/// Starts the `update_goal` result of a rejected claim (clients read it too,
/// and [`nothing_ran_since_rejection`] finds the last rejection by it).
const REJECTED_PREFIX: &str = "The check did not accept the claim:";

/// The check request: the system prompt, the history the claim was made
/// from (the prompt-cache prefix of the call that produced the claim), the
/// claim's words without its tool call or thinking, then the hidden check
/// message. Ending on the claim's words keeps the check a request of its
/// own: merged into the user's last message, a model can read it as more of
/// the task and answer that instead.
pub(super) fn check_messages(system_prompt: &str, history: &[ChatMessage], objective: &str, evidence: &str, log: &str) -> Vec<ChatMessage> {
    let cut = history.iter().rposition(|m| matches!(m, ChatMessage::Assistant(_))).unwrap_or(history.len());
    let claim_text = match history.get(cut) {
        Some(ChatMessage::Assistant(AssistantMessage { content: Some(c), .. })) if !c.trim().is_empty() => Some(c.trim().to_string()),
        _ => None,
    };
    let mut msgs = Vec::with_capacity(cut + 3);
    msgs.push(ChatMessage::system(system_prompt));
    msgs.extend(history[..cut].iter().filter(|m| !matches!(m, ChatMessage::System { .. })).cloned());
    // A claim without words, after a user row (a goal reminder), gets a
    // stand-in line so the check does not merge into that row.
    let after_user = matches!(msgs.last(), Some(ChatMessage::User { .. }));
    match claim_text {
        Some(said) => msgs.push(ChatMessage::assistant(said)),
        None if after_user => msgs.push(ChatMessage::assistant(CLAIM_STAND_IN)),
        None => {}
    }
    msgs.push(ChatMessage::user(check_text(objective, evidence, log)));
    merge_consecutive_user_messages(msgs)
}

/// The claim's words in the check when the claiming reply had none.
const CLAIM_STAND_IN: &str = "I called `update_goal` with status \"complete\".";

// ── What ran ─────────────────────────────────────────────────────────────────

/// Most steps the runtime log lists in full. Of older ones it lists as many
/// commands and as many files, each once (see [`older_lines`]).
pub(super) const LOG_STEPS: usize = 40;
/// Longest command the runtime log quotes, in characters.
const LOG_COMMAND_CHARS: usize = 200;

/// The part of `history` after `goal_id`'s rules note: the goal's own work.
/// All of it when the note is not there.
fn goal_part<'a>(history: &'a [ChatMessage], goal_id: &str) -> &'a [ChatMessage] {
    let id = db_id(goal_id);
    let is_note = |m: &ChatMessage| {
        matches!(m, ChatMessage::User { .. })
            && m.meta().extra.as_ref().is_some_and(|e| e.contains_key(GOAL_NOTE_KEY) && e.get("goal_id").and_then(Value::as_str).is_some_and(|g| db_id(g) == id))
    };
    history.iter().rposition(is_note).map_or(history, |i| &history[i + 1..])
}

/// Each tool call in `part`, in call order.
fn tool_calls(part: &[ChatMessage]) -> impl Iterator<Item = &ToolCall> {
    part.iter()
        .filter_map(|m| match m {
            ChatMessage::Assistant(a) => a.tool_calls.as_deref(),
            _ => None,
        })
        .flatten()
}

/// One line of the runtime log.
struct Step {
    line: String,
    /// The command it is about, as the log quotes it.
    command: Option<String>,
    /// A command that ran to an end (its output was seen).
    finished: bool,
    changed: Vec<String>,
}

/// A shell call's outcome from its result, and whether it ran to an end. A
/// background call only started its command; how that ended is a later
/// step ([`command_exit_step`]).
fn shell_outcome(result: Option<&str>, failed: Option<bool>, background: bool) -> (String, bool) {
    let Some(r) = result else { return ("no result yet".into(), false) };
    let first = r.lines().next().unwrap_or("").trim();
    if first.starts_with("Error") {
        return (format!("did not run ({})", crate::util::head_chars(first, 160)), false);
    }
    if background {
        let number =
            first.strip_prefix("[Started in the background: command ").and_then(|s| s.strip_suffix(']')).filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        return (number.map_or("started in the background".into(), |n| format!("started in the background as command {n}")), false);
    }
    let bracketed = |prefix: &str| first.strip_prefix(prefix).and_then(|s| s.strip_suffix(']')).map(str::to_string);
    if let Some((after, number)) = bracketed("[Moved to the background after ").as_deref().and_then(|s| s.split_once(": command ")) {
        (format!("still running after {after}, as background command {number}"), false)
    } else if first == "[Succeeded]" {
        ("succeeded".into(), true)
    } else if let Some(code) = bracketed("[Failed — exit code ") {
        (format!("failed, exit code {code}"), true)
    } else if let Some(t) = bracketed("[Timed out after ") {
        (format!("timed out after {t}"), true)
    } else {
        // A long result was moved to a file: only its row says how it ended.
        // A Stop leaves a row that says neither, and so did older releases.
        match failed {
            Some(true) => ("failed".into(), true),
            Some(false) => ("succeeded".into(), true),
            None => ("no outcome recorded (it was stopped, or ran before outcomes were kept)".into(), false),
        }
    }
}

/// The log step for a `shell` call and its `(result, recorded failure)`.
/// `place` says where it ran, when not as a call of its own.
fn shell_step(args: &Value, result: Option<(&str, Option<bool>)>, place: &str) -> Step {
    if let Some(stop) = args.get("stop").filter(|v| !v.is_null()) {
        // Ends a background command; the call's result says how.
        let number = stop.as_u64().map_or("?".to_string(), |n| n.to_string());
        let outcome = match result {
            None => "no result yet".to_string(),
            Some((r, _)) => crate::util::head_chars(r.lines().next().unwrap_or("").trim(), 160).to_string(),
        };
        return Step { line: format!("stopped background command {number}{place}: {outcome}"), command: None, finished: false, changed: vec![] };
    }
    let command = quoted_command(args.get("command").and_then(Value::as_str).unwrap_or(""));
    let background = args.get("background").is_some_and(crate::util::truthy);
    let (outcome, finished) = shell_outcome(result.map(|r| r.0), result.and_then(|r| r.1), background);
    Step { line: format!("ran `{command}`{place}: {outcome}"), command: Some(command), finished, changed: vec![] }
}

/// The log step for one thing a script ran ([`crate::tools::script::ran_record`]).
fn script_step(ran: &Value) -> Option<Step> {
    const PLACE: &str = " in a script";
    if let Some(shell) = ran.get("shell") {
        let result = ran.get("result").and_then(Value::as_str).unwrap_or("");
        return Some(shell_step(shell, Some((result, ran.get("failed").and_then(Value::as_bool))), PLACE));
    }
    let changed: Vec<String> = ran.get("changed")?.as_array()?.iter().filter_map(|f| f.as_str().map(String::from)).collect();
    Some(Step { line: format!("changed {}{PLACE}", changed.join(", ")), command: None, finished: false, changed })
}

/// `command` as the log quotes it: one line, cut to a length, and no
/// backtick to end its quote, so a command cannot pose as another step.
fn quoted_command(command: &str) -> String {
    let command = command.split_whitespace().collect::<Vec<_>>().join(" ").replace('`', "'");
    let cut = crate::util::head_chars(&command, LOG_COMMAND_CHARS);
    if cut.len() < command.len() {
        format!("{cut}…")
    } else {
        command
    }
}

/// One entry of the goal's part the runtime log reads.
enum Ran<'a> {
    Call(&'a ToolCall),
    /// The `command_exit` of a background command's end report.
    CommandExit(&'a Value),
}

/// The log step for a background command's end report (the `command_exit`
/// of its row): how it ended, as the runtime recorded it.
fn command_exit_step(exit: &Value) -> Step {
    let number = exit.get("number").and_then(Value::as_u64).unwrap_or(0);
    let command = quoted_command(exit.get("command").and_then(Value::as_str).unwrap_or(""));
    let code = |k: &str| exit.get(k).and_then(Value::as_i64).map(|c| c as i32);
    let (outcome, finished) = match exit.get("end").and_then(Value::as_str).unwrap_or("") {
        "timed_out" => ("timed out at its limit".to_string(), true),
        "stopped_by_user" => ("stopped by the human".to_string(), false),
        _ if exit.get("succeeded").and_then(Value::as_bool).unwrap_or(false) => ("succeeded".to_string(), true),
        _ => (format!("failed, exit code {}", appv3_tools::shell::format_exit_code(code("exit_code"), code("signal"))), true),
    };
    Step { line: format!("background command {number} (`{command}`) ended: {outcome}"), command: Some(command), finished, changed: vec![] }
}

/// The steps before the ones listed in full, cut to what still counts: the
/// latest outcome of each command that no step in `recent` ran again, and the
/// latest change of each file, so a check still shows and so does an edit
/// made after it. Oldest first, with how many steps are left out.
fn older_lines(older: &[Step], recent: &[Step]) -> (Vec<String>, usize) {
    let mut commands: HashSet<&str> = recent.iter().filter(|s| s.finished).filter_map(|s| s.command.as_deref()).collect();
    let mut files: HashSet<&str> = recent.iter().flat_map(|s| s.changed.iter().map(String::as_str)).collect();
    let (mut commands_left, mut files_left) = (LOG_STEPS, LOG_STEPS);
    let mut lines = vec![];
    for (i, step) in older.iter().enumerate().rev() {
        if let Some(command) = step.command.as_deref().filter(|_| step.finished) {
            if commands_left > 0 && commands.insert(command) {
                commands_left -= 1;
                lines.push(format!("{}. {}", i + 1, step.line));
            }
        }
        let changed: Vec<&str> = step.changed.iter().map(String::as_str).filter(|f| files.insert(f)).take(files_left).collect();
        if !changed.is_empty() {
            files_left -= changed.len();
            lines.push(format!("{}. changed {}", i + 1, changed.join(", ")));
        }
    }
    lines.reverse();
    let left_out = older.len() - lines.len();
    (lines, left_out)
}

/// What the runtime saw the goal's work do, oldest first: each `shell`
/// command with its outcome, each background command's end, and each applied
/// `patch`, a script's own included, then the files patched after the last command that ran to an
/// end. Files a command changed are not known, and the last line says so.
/// The check reads it beside the agent's claimed evidence, so a claim
/// cannot cite a run that failed, never happened, or came before later
/// edits. Fenced for the check message.
pub(super) fn runtime_log(history: &[ChatMessage], goal_id: &str) -> String {
    let part = goal_part(history, goal_id);
    let results: HashMap<&str, (&str, &MessageMeta)> = part
        .iter()
        .filter_map(|m| match m {
            ChatMessage::Tool { tool_call_id, content, meta, .. } => Some((tool_call_id.as_str(), (content.as_deref().unwrap_or(""), meta))),
            _ => None,
        })
        .collect();
    let mut steps = Vec::new();
    let ran = part.iter().flat_map(|m| -> Vec<Ran> {
        match m {
            ChatMessage::Assistant(a) => a.tool_calls.iter().flatten().map(Ran::Call).collect(),
            ChatMessage::User { .. } => m.meta().extra.as_ref().and_then(|e| e.get(crate::background_commands::EXIT_KEY)).map(Ran::CommandExit).into_iter().collect(),
            _ => vec![],
        }
    });
    for entry in ran {
        let call = match entry {
            Ran::Call(call) => call,
            Ran::CommandExit(exit) => {
                steps.push(command_exit_step(exit));
                continue;
            }
        };
        let args: Value = serde_json::from_str(&call.function.arguments).unwrap_or(Value::Null);
        let (result, in_script) = match results.get(call.id.as_str()) {
            Some((r, meta)) => (Some((*r, meta.tool_failed())), meta.extra.as_ref().and_then(|e| e.get(RAN_KEY))),
            None => (None, None),
        };
        match call.function.name.as_str() {
            "shell" => steps.push(shell_step(&args, result, "")),
            "patch" if !result.is_some_and(|(r, failed)| failed.unwrap_or_else(|| r.starts_with("Error"))) => {
                let changed = patched_files(&args);
                if changed.is_empty() {
                    continue;
                }
                let line = if result.is_some() { format!("changed {}", changed.join(", ")) } else { format!("patching {}: no result yet", changed.join(", ")) };
                steps.push(Step { line, command: None, finished: false, changed });
            }
            _ => steps.extend(in_script.and_then(Value::as_array).into_iter().flatten().filter_map(script_step)),
        }
    }
    if steps.is_empty() {
        return "Nothing ran: there are no shell or patch calls since the goal was set.".into();
    }
    let mut out = vec!["The runtime's record of this goal's shell and patch calls, oldest first (other tools are not listed):".to_string()];
    let skip = steps.len().saturating_sub(LOG_STEPS);
    let (older, left_out) = older_lines(&steps[..skip], &steps[skip..]);
    if left_out > 0 {
        out.push(format!("({left_out} earlier {} not shown)", if left_out == 1 { "step" } else { "steps" }));
    }
    out.extend(older);
    out.extend(steps.iter().enumerate().skip(skip).map(|(i, s)| format!("{}. {}", i + 1, s.line)));
    let after = steps.iter().rposition(|s| s.finished).map_or(0, |i| i + 1);
    let mut changed: Vec<&str> = Vec::new();
    for path in steps[after..].iter().flat_map(|s| &s.changed) {
        if !changed.contains(&path.as_str()) {
            changed.push(path);
        }
    }
    let patched = if changed.is_empty() { "none".to_string() } else { changed.join(", ") };
    out.push(format!(
        "Patched after the last finished command: {patched}. Only patch calls are listed by file: a command above, or a tool not listed, may have changed files too."
    ));
    fence(&out.join("\n"), &CHECK_TAGS)
}

/// Whether nothing new came in since the check last rejected a claim for
/// `goal_id`: no tool call other than `update_goal` has a result after the
/// rejection, and no message arrived (the user's, a subagent's report; a goal
/// reminder does not count). A claim then rests on what the check turned down.
pub(super) fn nothing_ran_since_rejection(history: &[ChatMessage], goal_id: &str) -> bool {
    let part = goal_part(history, goal_id);
    let names: HashMap<&str, &str> = tool_calls(part).map(|c| (c.id.as_str(), c.function.name.as_str())).collect();
    let is_claim = |id: &str| names.get(id).is_some_and(|n| *n == crate::tools::goal::UPDATE_GOAL_TOOL);
    let rejection = part.iter().rposition(|m| matches!(m, ChatMessage::Tool { tool_call_id, content: Some(c), .. } if c.starts_with(REJECTED_PREFIX) && is_claim(tool_call_id)));
    let Some(i) = rejection else { return false };
    !part[i + 1..].iter().any(|m| match m {
        ChatMessage::Tool { tool_call_id, .. } => !is_claim(tool_call_id),
        ChatMessage::User { meta, .. } => !meta.extra.as_ref().is_some_and(|e| e.contains_key(GOAL_TURN_KEY)),
        _ => false,
    })
}

// ── Telemetry ────────────────────────────────────────────────────────────────

/// `goal_check` span attribute: which ask of one claim's check this request
/// is (a reply without a verdict is asked again).
pub(super) const CHECK_ATTEMPT_ATTR: &str = "goal_check.attempt";
/// `goal_check` span attribute: the verdict, absent when the reply had none.
pub(super) const CHECK_MET_ATTR: &str = "goal_check.met";
/// `goal_check` span attribute: the request was dropped unfinished.
pub(super) const CHECK_STOPPED_ATTR: &str = "goal_check.stopped";

/// Whose completion check a request is, for its span (API ids).
pub(super) struct CheckSpanTarget<'a> {
    pub(super) session_id: &'a str,
    pub(super) goal_id: &'a str,
    pub(super) agent: &'a str,
    pub(super) workspace: &'a str,
    pub(super) provider: Option<&'a str>,
    /// `provider:model`.
    pub(super) model_id: Option<&'a str>,
}

/// One completion-check request's `goal_check` span. The check is not an
/// agent run, so no `chat` span covers its request: this span carries its
/// spend, as `/btw` and compaction spans do, so the check counts in
/// telemetry and the spend totals. Dropped unfinished (the user stopped the
/// turn while it ran), it still ends.
pub(super) struct CheckSpan(pub(super) Span);

impl CheckSpan {
    pub(super) fn start(t: &CheckSpanTarget<'_>, attempt: usize) -> Self {
        let split = t.model_id.and_then(|m| m.split_once(':'));
        let mut attrs = vec![
            ("gen_ai.operation.name", json!("goal_check")),
            ("gen_ai.conversation.id", json!(t.session_id)),
            ("gen_ai.agent.name", json!(t.agent)),
            (GOAL_ID_ATTR, json!(t.goal_id)),
            (CHECK_ATTEMPT_ATTR, json!(attempt)),
        ];
        if let Some(p) = t.provider.or(split.map(|(p, _)| p)).filter(|p| !p.is_empty()) {
            attrs.push(("gen_ai.provider.name", json!(p)));
        }
        if let Some(m) = split.map(|(_, m)| m).or(t.model_id).filter(|m| !m.is_empty()) {
            attrs.push(("gen_ai.request.model", json!(m)));
        }
        if !t.workspace.is_empty() {
            attrs.push((WORKSPACE_ATTR, json!(t.workspace)));
        }
        Self(Span::start("goal_check", SpanKind::Client, attrs))
    }

    pub(super) fn ctx(&self) -> SpanCtx {
        self.0.ctx()
    }

    /// The request finished: `usage` as `usage_to_dict` gives it, `met` the
    /// verdict (`None` when the reply had none).
    pub(super) fn finish(self, usage: Option<&Value>, met: Option<bool>) {
        if let Some(u) = usage {
            set_usage_span_attributes(&self.0, u);
        }
        if let Some(met) = met {
            self.0.set_attr(CHECK_MET_ATTR, met);
        }
        self.0.set_ok();
        self.0.end();
    }

    pub(super) fn fail(self, why: &str) {
        self.0.set_attr("error.type", "GoalCheckError");
        self.0.exit_with_exception("GoalCheckError", why);
    }
}

impl Drop for CheckSpan {
    fn drop(&mut self) {
        if self.0.is_recording() {
            self.0.set_attr(CHECK_STOPPED_ATTR, true);
            self.0.set_ok();
            self.0.end();
        }
    }
}

// ── Claims ───────────────────────────────────────────────────────────────────

impl AgentSession {
    /// `update_goal` with `complete`: run the completion check on the claim.
    pub(crate) async fn goal_claim_complete(&self, ctx: &ToolContext, evidence: &str) -> Result<String, String> {
        let sid = ctx.session_id.clone().unwrap_or_else(|| self.session_id());
        let err = |e: anyhow::Error| e.to_string();
        let Some(mut goal) = db::live_session_goal(&self.pool, &sid).await.map_err(err)? else {
            return Err(NO_GOAL.into());
        };
        // A paused goal waits for the user: no check runs (and no spend) until
        // they resume it, even if the agent keeps claiming in the same turn.
        if !goal.is_active() {
            return Err(PAUSED_GOAL.into());
        }
        if evidence.trim().is_empty() {
            return Err("List the evidence: the commands you ran with their results, and the files you changed.".into());
        }
        let history: Vec<ChatMessage> = ctx.messages.as_ref().map(|m| m.as_ref().clone()).unwrap_or_default();
        // The same claim again, with nothing new to show: the check would see
        // what it rejected, so it is not asked (and not paid for) again.
        if goal.rejected_claims > 0 && nothing_ran_since_rejection(&history, &goal.id) {
            let _local = self.goal_lock().lock().await;
            match db::get_session_goal(&self.pool, &sid, &goal.id).await.map_err(err)? {
                Some(fresh) if fresh.is_active() => goal = fresh,
                Some(fresh) if fresh.is_live() => return Err(PAUSED_GOAL.into()),
                _ => return Ok(GOAL_GONE.into()),
            }
            let last = goal.detail.clone().unwrap_or_default();
            let why = format!("Nothing ran since the last rejected claim, so the check was not asked again. Its last reason: {last}");
            tracing::info!("goal_claim_repeated session_id={} goal_id={} rejected={}", sid, goal.id, goal.rejected_claims + 1);
            let text = reject(&mut goal, why.trim());
            let goal = save(&self.pool, &goal).await.map_err(err)?;
            publish(&sid, Some(&goal));
            return Ok(text);
        }
        // One check at a time: a claim made while another is being judged is
        // refused here, before it spends a request on the same history.
        if !self.goal_lock().lock().await.check.try_apply(CheckEvent::Begin) {
            return Err(CHECK_RUNNING.into());
        }
        let result = self.judge_claim(&sid, goal, evidence, &history).await;
        // However it ended, the check is over: an early return must not leave
        // the goal checking for ever.
        self.goal_lock().lock().await.check.try_apply(CheckEvent::Abort);
        result
    }

    /// Run the check on the claim and apply its verdict to the goal row.
    async fn judge_claim(&self, sid: &str, mut goal: SessionGoal, evidence: &str, history: &[ChatMessage]) -> Result<String, String> {
        let err = |e: anyhow::Error| e.to_string();
        // `Err` is why the check failed: it neither accepts nor rejects.
        let (checked, tokens) = match self.run_goal_check(sid, &goal, history, evidence).await {
            Ok((Some(v), tokens)) => (Ok(v), tokens),
            Ok((None, tokens)) => (Err(NO_VERDICT.to_string()), tokens),
            Err(e) => {
                tracing::warn!("goal_check_failed session_id={} goal_id={} error={}", sid, goal.id, e);
                (Err(format!("The check could not run: {e}.")), 0)
            }
        };
        // Build on the stored row: the user may have paused or cleared it
        // while the check ran.
        let mut local = self.goal_lock().lock().await;
        match db::get_session_goal(&self.pool, sid, &goal.id).await.map_err(err)? {
            Some(fresh) if fresh.is_live() => goal = fresh,
            _ => return Ok(GOAL_GONE.into()),
        }
        goal.tokens_used += tokens;
        // The user paused it while the check ran: the pause stands, whatever
        // the verdict, and the verdict is kept for them to read.
        if !goal.is_active() {
            if let Ok(v) = &checked {
                let found = if v.met { "met" } else { "not met yet" };
                goal.detail = Some(format!("The check finished after the pause and found the goal {found}: {}", v.reason));
            }
            let goal = save(&self.pool, &goal).await.map_err(err)?;
            publish(sid, Some(&goal));
            return Ok(PAUSED_DURING_CHECK.into());
        }
        let verdict = match checked {
            Ok(v) => {
                local.check.try_apply(CheckEvent::Verdict);
                v
            }
            Err(why) => {
                local.check.try_apply(CheckEvent::Failed);
                tracing::info!("goal_check_no_result session_id={} goal_id={} failures={}", sid, goal.id, local.check.failures());
                let text = if local.check.failures() >= MAX_CHECK_FAILURES {
                    local.check.try_apply(CheckEvent::Reset);
                    pause(&mut goal, reason::CHECK_FAILED, Some(why.clone()));
                    format!(
                        "{CHECK_FAILED_PREFIX} {why}\nThe check failed {MAX_CHECK_FAILURES} times in a row, so the goal is paused until the human resumes it. Summarize what is done and what remains."
                    )
                } else {
                    format!("{CHECK_FAILED_PREFIX} {why}\nThe claim was neither accepted nor rejected, and the goal stays active. Make sure the evidence shows in this conversation, then claim completion again.")
                };
                let goal = save(&self.pool, &goal).await.map_err(err)?;
                publish(sid, Some(&goal));
                return Ok(text);
            }
        };
        goal.detail = Some(verdict.reason.clone());
        tracing::info!("goal_check session_id={} goal_id={} met={}", sid, goal.id, verdict.met);
        let text = if verdict.met {
            end(&mut goal, GoalEvent::Achieve);
            format!(
                "The check confirmed the goal is met: {}\nThe goal is achieved. Stop goal work and give the human a short summary of what was done and how it was verified.",
                verdict.reason
            )
        } else {
            reject(&mut goal, &verdict.reason)
        };
        // Only over the active goal re-read above: a writer outside this
        // session's goal lock (an undo clearing it) may have moved it.
        let Some(goal) = db::save_session_goal_if(&self.pool, &goal, GOAL_ACTIVE).await.map_err(err)? else {
            return Ok(GOAL_GONE.into());
        };
        publish(sid, Some(&goal));
        Ok(text)
    }

    /// `update_goal` with `blocked`: pause the goal with the agent's reason.
    pub(crate) async fn goal_claim_blocked(&self, ctx: &ToolContext, why: &str) -> Result<String, String> {
        let sid = ctx.session_id.clone().unwrap_or_else(|| self.session_id());
        let err = |e: anyhow::Error| e.to_string();
        let _lock = self.goal_lock().lock().await;
        let Some(mut goal) = db::live_session_goal(&self.pool, &sid).await.map_err(err)? else {
            return Err(NO_GOAL.into());
        };
        let why = why.trim();
        if why.is_empty() {
            return Err("Give the reason: what blocks you and what you need.".into());
        }
        pause(&mut goal, reason::BLOCKED, Some(why.to_string()));
        let goal = save(&self.pool, &goal).await.map_err(err)?;
        tracing::info!("goal_blocked session_id={} goal_id={}", sid, goal.id);
        publish(&sid, Some(&goal));
        Ok("The goal is paused as blocked until the human resumes it. Tell the human what blocks you and what you need.".into())
    }

    /// One check request; returns the verdict (`None` when the reply had
    /// none) and the tokens it spent. It runs on the session's own model and
    /// thinking level, like the turn the claim came from, so the provider's
    /// prompt cache covers it.
    async fn run_goal_check(&self, sid: &str, goal: &SessionGoal, history: &[ChatMessage], evidence: &str) -> Result<(Option<Verdict>, i64)> {
        let row = db::get_session(&self.pool, sid).await?.ok_or_else(|| anyhow!("session not found"))?;
        let agent = self.agent();
        let pin = self.pinned_credential(&row).await;
        let root = crate::delegation::root_session(&self.pool, sid).await;
        let rp = self.resolve_runtime_provider(&agent, &root, row.model.as_deref(), row.thinking_level.as_deref(), pin.as_deref()).map_err(|e| anyhow!(e.to_string()))?;
        let (provider, model) = (rp.provider(&agent), rp.effective_model.clone());
        let recorded = self.request_frame().lock().unwrap().clone().filter(|f| f.session_id == sid && !f.system_prompt.is_empty());
        let frame = match recorded {
            Some(f) => f,
            None => crate::side_question::rebuild_frame(self, &agent, sid, &row.workspace).await,
        };
        let label = model.clone().unwrap_or_else(|| "goal_check".into());
        // The saved rows, not the model's view: a summary takes the calls it
        // covers out of that view, and with them the proof.
        let work = db::goal_work_rows(&self.pool, sid, &goal.id).await?;
        let work = crate::history::deserialize_messages(work, false);
        let log = runtime_log(if work.is_empty() { history } else { &work }, &goal.id);
        let messages = fit_request_images(check_messages(&frame.system_prompt, history, &goal.objective, evidence, &log), &label).await;
        let tools = if frame.tool_defs.is_empty() { None } else { Some(frame.tool_defs.as_slice()) };
        let mut kwargs = Kwargs::new();
        if crate::streaming::routes_by_session(provider.provider_name()) {
            kwargs.insert("session_id".into(), json!(sid));
        }
        let model_id = model.clone().or_else(|| provider.cost_model_id()).filter(|m| !m.is_empty());
        let (api_sid, api_goal) = (db::codec::api_uuid(&db_id(sid)), db::codec::api_uuid(&goal.id));
        let target = CheckSpanTarget {
            session_id: &api_sid,
            goal_id: &api_goal,
            agent: &agent.name,
            workspace: &row.workspace,
            provider: provider.provider_name(),
            model_id: model_id.as_deref(),
        };
        // The same request each time, so a second ask is cached too.
        let ask = || async {
            let mut rs = RetryStream::new(provider.clone(), label.clone(), &messages, tools, kwargs.clone(), None, None);
            let (mut text, mut usage, mut calls) = (String::new(), None, Vec::<String>::new());
            loop {
                match rs.next().await {
                    Ok(None) => break,
                    Ok(Some(RetryItem::Restart)) => {
                        text.clear();
                        calls.clear();
                    }
                    Ok(Some(RetryItem::Chunk(c))) => {
                        if c.usage.is_some() {
                            usage = c.usage.clone();
                        }
                        let Some(delta) = c.choices.first().map(|ch| &ch.delta) else { continue };
                        if let Some(t) = delta.content.as_deref() {
                            text.push_str(t);
                        }
                        // A tool call in the reply is dropped; its name is logged.
                        calls.extend(delta.tool_calls.iter().flatten().filter_map(|t| t.function.as_ref()?.name.clone()));
                    }
                    Err(ModelError::Agent(e)) => return Err(anyhow!(e.to_string())),
                    Err(ModelError::Transient { message, .. }) => return Err(anyhow!(message)),
                }
            }
            Ok((text, usage, calls))
        };
        let mut tokens = 0;
        for attempt in 1..=CHECK_ATTEMPTS {
            let span = CheckSpan::start(&target, attempt);
            let (text, usage, calls) = match otel::scope(Some(span.ctx()), tokio::time::timeout(CHECK_TIMEOUT, ask())).await {
                Ok(Ok(reply)) => reply,
                Ok(Err(e)) => {
                    span.fail(&e.to_string());
                    return Err(e);
                }
                Err(_) => {
                    span.fail("timed out");
                    return Err(anyhow!("timed out"));
                }
            };
            tokens += usage.as_ref().map_or(0, call_tokens);
            let verdict = read_verdict(&text);
            span.finish(usage.as_ref().map(|u| usage_to_dict(u, model_id.as_deref())).as_ref(), verdict.as_ref().map(|v| v.met));
            if let Some(v) = verdict {
                return Ok((Some(v), tokens));
            }
            tracing::warn!("goal_check_no_verdict session_id={} goal_id={} attempt={} reply_chars={} tool_calls={:?}", sid, goal.id, attempt, text.chars().count(), calls);
        }
        Ok((None, tokens))
    }
}

const NO_GOAL: &str = "There is no goal. update_goal only works while a goal runs a plan the human approved with \"Approve and keep going\".";
const PAUSED_GOAL: &str = "The goal is paused, so no completion check runs until the human resumes it. Stop goal work and summarize what is done and what remains.";
const PAUSED_DURING_CHECK: &str = "The human paused the goal while the check ran, so it stays paused. Stop goal work and summarize what is done and what remains.";
const CHECK_RUNNING: &str = "A completion check is already running for this goal. Wait for its verdict instead of claiming again.";
const GOAL_GONE: &str = "The goal was cleared while the check ran. Stop goal work.";

/// Count a rejected claim on `goal`, pausing it at [`MAX_REJECTED_CLAIMS`];
/// returns the `update_goal` result.
fn reject(goal: &mut SessionGoal, why: &str) -> String {
    goal.rejected_claims += 1;
    if goal.rejected_claims >= MAX_REJECTED_CLAIMS {
        pause(goal, reason::UNVERIFIED, None);
        format!(
            "{REJECTED_PREFIX} {why}\nIt rejected {} claims in a row, so the goal is paused until the human resumes it. Summarize what is done and what remains.",
            goal.rejected_claims
        )
    } else {
        format!("{REJECTED_PREFIX} {why}\nThe goal stays active. Keep working on what the check names, show the evidence, then claim completion again.")
    }
}
