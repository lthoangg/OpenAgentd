//! `SummarizationHook` — context-window summarization.

use super::{AgentState, Hook, ModelRequest, RunContext, RunMode};
use crate::events::{self, UsageFrame};
use crate::plan;
use crate::prompts;
use crate::stream_store::store;
use crate::streaming::merge_consecutive_user_messages;
use appv3_providers::{registry::get_model_limits, ChatMessage, ContentBlock, LlmProvider, MessageMeta};
use async_trait::async_trait;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::otel::WORKSPACE_ATTR;
use appv3_core::otel::{self, Span, SpanKind};

/// Who a summarization span belongs to. The LLM-call span carries it too:
/// a compaction-only run's spend must stay attributable to its session
/// and workspace even if nothing else in the trace says so.
fn span_identity(ctx: &RunContext) -> Vec<(&'static str, Value)> {
    let mut attrs =
        vec![("gen_ai.agent.name", json!(ctx.agent_name)), ("gen_ai.conversation.id", json!(ctx.session_id.clone().unwrap_or_default())), ("run_id", json!(ctx.run_id))];
    if let Some(ws) = ctx.workspace.as_deref().filter(|w| !w.is_empty()) {
        attrs.push((WORKSPACE_ATTR, json!(ws)));
    }
    attrs
}

pub const DEFAULT_PROMPT_TOKEN_THRESHOLD: i64 = 250_000;
pub const CONTEXT_RATIO: f64 = 0.8;
pub const DEFAULT_MAX_TOKEN_LENGTH: i64 = 16_000;
/// Smallest summary budget worth asking for when the context is nearly full.
pub const MIN_SUMMARY_TOKENS: i64 = 1_024;
pub const DEFAULT_MIN_MESSAGES_SINCE_LAST_SUMMARY: usize = 4;
/// Ends the summary request when nothing was asked after the earlier note.
const NO_NEW_PROMPT_RULE: &str = "No new request has arrived since the earlier handoff note: keep its latest request, and who it came from, unchanged and update only its status.";
/// Ends a summary that was cut off twice and had to be used all the same.
const CUT_OFF_NOTE: &str =
    "\n\n[This note was cut off here by the output limit, so its later sections are missing. Check the files and the notes around this one before relying on what it leaves out.]";
/// Follows the `runtime_notes` prompt, which names the user-role messages
/// the user did not write. The summariser otherwise quoted a Code-mode note
/// or a goal reminder as the user's latest request.
const RUNTIME_NOTES_RULE: &str = "Never quote or record them as the human's words.";
/// Longest latest request repeated in the summary request; the full text is
/// in the conversation above it.
const MAX_LATEST_PROMPT_CHARS: usize = 4_000;

/// What the summariser is told about the latest request.
enum LatestPrompt {
    /// The newest request is a message the user wrote.
    Wrote(String),
    /// The newest request came from another agent, `from`; header removed.
    Assigned { from: String, text: String },
    /// A prior summary is newer than any request.
    NoneSinceSummary,
    /// Neither: nothing to point at.
    Unknown,
}

impl LatestPrompt {
    fn text(&self) -> Option<&str> {
        match self {
            Self::Wrote(text) | Self::Assigned { text, .. } => Some(text),
            Self::NoneSinceSummary | Self::Unknown => None,
        }
    }
}

/// The newest request among `ids`.
fn latest_prompt(messages: &[ChatMessage], ids: &[usize]) -> LatestPrompt {
    for &i in ids.iter().rev() {
        let m = &messages[i];
        if m.meta().is_summary() {
            return LatestPrompt::NoneSinceSummary;
        }
        if crate::history::is_user_prompt(m) {
            if let Some(text) = crate::history::prompt_text(m).map(str::trim).filter(|t| !t.is_empty()) {
                let text = text.to_string();
                return match crate::history::assigned_by(m) {
                    Some(from) => LatestPrompt::Assigned { from, text },
                    None => LatestPrompt::Wrote(text),
                };
            }
        }
    }
    LatestPrompt::Unknown
}

/// The part of the summary request that says what was asked last, and by whom.
fn latest_prompt_hint(latest: &LatestPrompt) -> String {
    const TAGS: [&str; 2] = ["latest_human_message", "latest_assignment"];
    let quote = |text: &str| {
        let head = crate::util::head_chars(text, MAX_LATEST_PROMPT_CHARS);
        let cut = if head.len() < text.len() { "\n[…cut; the full message is in the conversation above]" } else { "" };
        format!("{}{cut}", crate::goal::fence(head, &TAGS))
    };
    let notes = format!("{} {RUNTIME_NOTES_RULE}", prompts::s("runtime_notes"));
    match latest {
        LatestPrompt::Wrote(text) => {
            format!("{notes}\nThe human's most recent message, which is their latest request:\n<latest_human_message>\n{}\n</latest_human_message>", quote(text))
        }
        LatestPrompt::Assigned { from, text } => {
            let from = crate::goal::fence(from, &TAGS).replace('"', "'");
            format!("{notes}\nThe latest request is an assignment from {from}, not from the human. Quote it as the latest request and name that sender; never record it as the human's words, decision or approval:\n<latest_assignment from=\"{from}\">\n{}\n</latest_assignment>", quote(text))
        }
        LatestPrompt::NoneSinceSummary => format!("{notes}\n{NO_NEW_PROMPT_RULE}"),
        LatestPrompt::Unknown => notes,
    }
}

/// Chars per token assumed for text no reported usage covers. Low on
/// purpose: over-counting the prompt only makes the summary budget smaller.
const FALLBACK_CHARS_PER_TOKEN: usize = 3;
/// Chars an image counts as; its base64 size says nothing about its token
/// cost (~1-2k tokens on current providers).
const IMAGE_CHARS: usize = 6_000;

fn blocks_chars(parts: Option<&[ContentBlock]>) -> usize {
    parts
        .unwrap_or_default()
        .iter()
        .map(|p| match p {
            ContentBlock::Text { text } => text.len(),
            _ => IMAGE_CHARS,
        })
        .sum()
}

/// Prompt text a message contributes, for proportional token estimates.
fn message_chars(m: &ChatMessage) -> usize {
    let len = |s: &Option<String>| s.as_deref().map_or(0, str::len);
    match m {
        ChatMessage::System { content, .. } => len(content),
        ChatMessage::User { content, parts, .. } => len(content) + blocks_chars(parts.as_deref()),
        ChatMessage::Tool { content, parts, name, .. } => len(content) + len(name) + blocks_chars(parts.as_deref()),
        ChatMessage::Assistant(a) => {
            len(&a.content) + len(&a.reasoning_content) + a.tool_calls.iter().flatten().map(|tc| tc.function.name.len() + tc.function.arguments.len()).sum::<usize>()
        }
    }
}

fn estimated_tokens(chars: usize) -> i64 {
    chars.div_ceil(FALLBACK_CHARS_PER_TOKEN) as i64
}

/// By how many tokens the call after one of `last_prompt` tokens would be
/// longer than `longest` (0 when it fits): it sends that prompt again, the reply it got and everything
/// since, such as the files that reply read. The trigger alone misses this,
/// because it only sees sizes a call has reported.
fn tokens_over(last_prompt: i64, messages: &[ChatMessage], longest: Option<i64>) -> i64 {
    let (Some(longest), Some(reply)) = (longest, messages.iter().rposition(|m| m.role() == "assistant")) else { return 0 };
    if last_prompt <= 0 {
        return 0;
    }
    (last_prompt + estimated_tokens(messages[reply..].iter().map(message_chars).sum()) - longest).max(0)
}

/// Prompt tokens the provider reported for the call that produced `m`.
fn reported_prompt_tokens(m: &ChatMessage) -> Option<i64> {
    let ChatMessage::Assistant(a) = m else { return None };
    a.meta.extra.as_ref()?.get("usage")?.get("input")?.as_i64().filter(|n| *n > 0)
}

/// Estimated prompt tokens of the summariser `request`.
///
/// The newest reply with reported usage gives the token count of everything
/// visible before it; messages after it are estimated from their length.
/// The request is that context plus the summary instructions, so it scales by
/// its share of the context's text.
fn estimate_request_tokens(visible: &[ChatMessage], system_prompt: &str, tools_chars: usize, request: &[ChatMessage]) -> i64 {
    let request_chars = request.iter().map(message_chars).sum::<usize>() + tools_chars;
    let Some((anchor, reported)) = visible.iter().enumerate().rev().find_map(|(i, m)| reported_prompt_tokens(m).map(|t| (i, t))) else {
        return estimated_tokens(request_chars);
    };
    let seen_chars = system_prompt.len() + tools_chars + visible[..anchor].iter().map(message_chars).sum::<usize>();
    let tail_chars: usize = visible[anchor..].iter().map(message_chars).sum();
    let context_tokens = reported + estimated_tokens(tail_chars);
    let context_chars = (seen_chars + tail_chars).max(1);
    (context_tokens as f64 * request_chars as f64 / context_chars as f64).ceil() as i64
}

/// Output budget for a summary whose request is `prompt_tokens` long: `cap`,
/// shrunk to what the context window leaves (minus a margin for estimate
/// error), but never below [`MIN_SUMMARY_TOKENS`]. `None` sends no limit:
/// with an unknown context window a fixed cap may not fit, while the
/// provider's default does.
fn summary_max_tokens(cap: i64, context_window: Option<i64>, prompt_tokens: i64) -> Option<i64> {
    if cap <= 0 {
        return None;
    }
    let window = context_window?;
    let margin = (prompt_tokens / 50).max(512);
    Some((window - prompt_tokens - margin).clamp(MIN_SUMMARY_TOKENS.min(cap), cap))
}

/// Called with `(session_id, summary)` after each successful compaction of a
/// session, and the newest message the user wrote that it covered (`None`
/// when it covered none); see [`crate::hooks::title::build_summary_retitle`].
pub type OnSummary = Arc<dyn Fn(&str, &str, Option<&str>) + Send + Sync>;

/// Counts the summaries a session is writing. A summary is not stoppable: a
/// Stop that lands while one runs takes effect once it is saved, so the
/// force-stop grace period and Stop's settle wait start only after
/// [`Self::wait_idle`] (see `AgentSession::force_stop_due`).
#[derive(Default)]
pub struct CompactionGuard {
    active: std::sync::atomic::AtomicUsize,
    idle: tokio::sync::Notify,
}

impl CompactionGuard {
    /// Mark a summary as running until the returned pass drops.
    pub fn enter(self: &Arc<Self>) -> CompactionPass {
        self.active.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        CompactionPass(self.clone())
    }

    pub fn is_active(&self) -> bool {
        self.active.load(std::sync::atomic::Ordering::SeqCst) > 0
    }

    /// Resolves once no summary is running.
    pub async fn wait_idle(&self) {
        loop {
            let notified = self.idle.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            if !self.is_active() {
                return;
            }
            notified.await;
        }
    }
}

/// A running summary; see [`CompactionGuard::enter`].
pub struct CompactionPass(Arc<CompactionGuard>);

impl Drop for CompactionPass {
    fn drop(&mut self) {
        if self.0.active.fetch_sub(1, std::sync::atomic::Ordering::SeqCst) == 1 {
            self.0.idle.notify_waiters();
        }
    }
}

pub struct SummarizationHook {
    /// What summarises outside a run; in one, the model the turn is on does.
    summariser: Summariser,
    /// Read on every model call so a settings change applies mid-turn.
    custom_threshold: CustomThreshold,
    summary_prompt: String,
    min_since_last: usize,
    at_last_summary: Mutex<usize>,
    pending: Mutex<bool>,
    /// Session artifacts directory holding `plan.md`; see [`crate::plan`].
    plan_dir: Option<PathBuf>,
    /// Where the session's goal is read, for a session that can have one.
    goals: Option<appv3_db::DbPool>,
    on_summary: Option<OnSummary>,
    /// A delegated session keeps its task brief verbatim.
    keep_brief: bool,
    /// The session's guard, held while a summary runs.
    guard: Option<Arc<CompactionGuard>>,
    /// When the last automatic summary failed: no new one is tried for
    /// [`RETRY_AFTER_FAILURE`], since the history is still as long.
    failed_at: Mutex<Option<std::time::Instant>>,
}

/// After a summary fails, automatic compaction waits this long. `/compact`
/// and idle compaction are the user's or the timer's own request and still run.
const RETRY_AFTER_FAILURE: Duration = Duration::from_secs(120);

/// `build_summarization_hook`.
pub fn build_summarization_hook(provider: Arc<dyn LlmProvider>, mode: &str, model_id: Option<&str>) -> Option<SummarizationHook> {
    let summariser = Summariser::new(provider, model_id);
    let threshold = resolve_prompt_token_threshold(model_id, custom_threshold_from_settings());
    tracing::info!(
        "summarization_config model={:?} context_window={:?} longest_prompt={:?} effective_threshold={}",
        model_id,
        summariser.context_window,
        summariser.longest_prompt,
        threshold
    );
    let coding = mode == "coding";
    Some(SummarizationHook {
        summariser,
        custom_threshold: Arc::new(custom_threshold_from_settings),
        summary_prompt: prompts::s(if coding { "summary_coding" } else { "summary_chat" }).to_string(),
        min_since_last: DEFAULT_MIN_MESSAGES_SINCE_LAST_SUMMARY,
        at_last_summary: Mutex::new(0),
        pending: Mutex::new(false),
        plan_dir: None,
        goals: None,
        on_summary: None,
        keep_brief: false,
        guard: None,
        failed_at: Mutex::new(None),
    })
}

fn extra_truthy(m: &ChatMessage, key: &str) -> bool {
    m.meta().extra.as_ref().and_then(|e| e.get(key)).map(crate::util::truthy).unwrap_or(false)
}

/// Expand tool call/result pair ids over state indices.
fn expand_tool_pairs(messages: &[ChatMessage], pool: &[usize], seed: HashSet<usize>) -> HashSet<usize> {
    if seed.is_empty() {
        return seed;
    }
    let mut a_by: HashMap<String, HashSet<usize>> = HashMap::new();
    let mut t_by: HashMap<String, HashSet<usize>> = HashMap::new();
    for &i in pool {
        match &messages[i] {
            ChatMessage::Assistant(a) => {
                for tc in a.tool_calls.iter().flatten() {
                    if !tc.id.is_empty() {
                        a_by.entry(tc.id.clone()).or_default().insert(i);
                    }
                }
            }
            ChatMessage::Tool { tool_call_id, .. } if !tool_call_id.is_empty() => {
                t_by.entry(tool_call_id.clone()).or_default().insert(i);
            }
            _ => {}
        }
    }
    let mut expanded = seed;
    loop {
        let mut changed = false;
        for &i in pool {
            if !expanded.contains(&i) {
                continue;
            }
            let mut related = HashSet::new();
            match &messages[i] {
                ChatMessage::Assistant(a) => {
                    for tc in a.tool_calls.iter().flatten() {
                        related.extend(t_by.get(&tc.id).cloned().unwrap_or_default());
                    }
                }
                ChatMessage::Tool { tool_call_id, .. } if !tool_call_id.is_empty() => {
                    related.extend(a_by.get(tool_call_id).cloned().unwrap_or_default());
                }
                _ => {}
            }
            for r in related {
                if expanded.insert(r) {
                    changed = true;
                }
            }
        }
        if !changed {
            return expanded;
        }
    }
}

/// Tool call/result pair ids of `skill` calls, and the hidden messages of
/// skills the user ran with `/name` (the first load of each skill).
fn skill_tool_pairs(messages: &[ChatMessage], pool: &[usize]) -> HashSet<usize> {
    let mut call_ids = HashSet::new();
    let mut ids = HashSet::new();
    let mut seen = HashSet::new();
    for &i in pool {
        if let ChatMessage::User { meta, .. } = &messages[i] {
            if let Some(name) = meta.extra.as_ref().and_then(|e| e.get(crate::skills::invocation::SKILL_LOAD_EXTRA)).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                if seen.insert(name.to_string()) {
                    ids.insert(i);
                }
            }
        }
        if let ChatMessage::Assistant(a) = &messages[i] {
            for tc in a.tool_calls.iter().flatten() {
                if tc.id.is_empty() || tc.function.name != "skill" {
                    continue;
                }
                let args: Value = serde_json::from_str(if tc.function.arguments.is_empty() { "{}" } else { &tc.function.arguments }).unwrap_or(Value::Null);
                let Some(name) = args.get("skill_name").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) else {
                    continue;
                };
                if !seen.insert(name.to_string()) {
                    continue;
                }
                call_ids.insert(tc.id.clone());
                ids.insert(i);
            }
        }
    }
    if call_ids.is_empty() {
        return ids;
    }
    for &i in pool {
        if let ChatMessage::Tool { tool_call_id, .. } = &messages[i] {
            if call_ids.contains(tool_call_id) {
                ids.insert(i);
            }
        }
    }
    expand_tool_pairs(messages, pool, ids)
}

/// The newest note of each of [`appv3_db::KEPT_NOTE_KEYS`] in `pool`: the
/// `<workspace>` and `<project_instructions>` notes (`crate::workspace_note`),
/// `<workspace_files>` (`crate::workspace_files`),
/// `<global_instructions>` (`crate::global_note`), `<openagentd_memory>`
/// (`crate::memory_note`) and `<current_date>` (`crate::date_note`). The
/// skills and agents notes are [`skills_list`]'s and [`agents_list`]'s.
///
/// Each is written once, and again only when the workspace moves, so
/// compacting them away would leave the agent without its root, its
/// project's `AGENTS.md` or its memory for the rest of the session. Kept in place, they
/// also keep the opening of every later request (system prompt, then these
/// notes) the same bytes, so that part of the prompt cache still hits.
/// Older ones are superseded and compact like anything else.
fn workspace_notes(messages: &[ChatMessage], pool: &[usize]) -> impl Iterator<Item = usize> {
    let newest =
        |key: &str| pool.iter().rev().copied().find(|&i| messages[i].meta().kind == appv3_db::kind::NOTE && messages[i].meta().extra.as_ref().is_some_and(|e| e.contains_key(key)));
    appv3_db::KEPT_NOTE_KEYS.into_iter().filter(|k| *k != appv3_db::SKILLS_NOTE_KEY && *k != appv3_db::AGENTS_NOTE_KEY).filter_map(newest).collect::<Vec<_>>().into_iter()
}

/// What compaction keeps of a kind of list note (`<available_skills>`,
/// `<agents>`) it folds away: the newest of them when it lists everything
/// (`Ok`, kept in place), or the list as of it, for a full note in its
/// place (`Err`). Notes after it stay as they are. `None` when none is
/// folded. `record` reads a note's `(full, list)`.
fn folded_list<T>(messages: &[ChatMessage], to_summarise: &[usize], record: impl Fn(Option<&Map<String, Value>>) -> Option<(bool, T)>) -> Option<Result<usize, T>> {
    let (i, (full, list)) = to_summarise.iter().rev().find_map(|&i| {
        let m = &messages[i];
        (m.meta().kind == appv3_db::kind::NOTE).then(|| record(m.meta().extra.as_ref())).flatten().map(|r| (i, r))
    })?;
    Some(if full { Ok(i) } else { Err(list) })
}

/// The skills notes compaction folds away (`crate::skills_note`).
fn skills_list(messages: &[ChatMessage], to_summarise: &[usize]) -> Option<Result<usize, crate::skills_note::Skills>> {
    folded_list(messages, to_summarise, |e| crate::skills_note::Record::of(e).map(|r| (r.full, r.skills)))
}

/// The agents notes compaction folds away (`crate::agents_note`).
fn agents_list(messages: &[ChatMessage], to_summarise: &[usize]) -> Option<Result<usize, crate::agents_note::Agents>> {
    folded_list(messages, to_summarise, |e| crate::agents_note::Record::of(e).map(|r| (r.full, r.agents)))
}

/// Restate a list in a full note just before the summary at `summary_at`, in
/// place of the change notes folded away.
fn carry_list(state: &mut AgentState, summary_at: usize, key: &str, text: String, record: Value) {
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert("hidden_from_summary".into(), json!(true));
    extra.insert(key.into(), record);
    let meta = MessageMeta { kind: appv3_db::kind::NOTE.into(), pinned: true, extra: Some(extra), ..Default::default() };
    state.messages.insert(summary_at, ChatMessage::User { content: Some(text), parts: None, meta });
}

fn carry_skills(state: &mut AgentState, summary_at: usize, skills: crate::skills_note::Skills) {
    let record = crate::skills_note::Record { full: true, skills };
    let text = crate::skills_note::full_text(&record.skills);
    carry_list(state, summary_at, appv3_db::SKILLS_NOTE_KEY, text, serde_json::to_value(&record).unwrap_or(Value::Null));
}

fn carry_agents(state: &mut AgentState, summary_at: usize, agents: crate::agents_note::Agents) {
    let record = crate::agents_note::Record { full: true, agents };
    let text = crate::agents_note::full_text(&record.agents);
    carry_list(state, summary_at, appv3_db::AGENTS_NOTE_KEY, text, serde_json::to_value(&record).unwrap_or(Value::Null));
}

/// Restate the session plan in a pinned note just before the summary at
/// `summary_at`, so the summary (latest progress and request) is still read
/// last and the plan survives the reload window like the mode note does.
/// An earlier plan note is already excluded and unpinned like any other
/// message.
fn carry_plan(state: &mut AgentState, summary_at: usize, note: Option<String>) -> bool {
    let Some(note) = note else {
        return false;
    };
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert(plan::SESSION_PLAN_KEY.into(), json!(true));
    let meta = MessageMeta { kind: "note".into(), pinned: true, extra: Some(extra), ..Default::default() };
    state.messages.insert(summary_at, ChatMessage::User { content: Some(note), parts: None, meta });
    true
}

/// `extra` key of the note about background commands still running.
pub const BACKGROUND_COMMANDS_KEY: &str = "background_commands";

/// Place `note` (what only the runtime knows is still under way: background
/// commands, delegated work, a live goal) right after the newest summary, marked with
/// `key`. It is not pinned: the next compaction summarises it and writes a
/// fresh one for what is still under way then.
fn carry_after_summary(state: &mut AgentState, note: Option<String>, key: &str) -> bool {
    let (Some(note), Some(summary_at)) = (note, state.messages.iter().rposition(|m| m.meta().is_summary())) else {
        return false;
    };
    let mut extra = Map::new();
    extra.insert("hidden_from_user".into(), json!(true));
    extra.insert(key.into(), json!(true));
    let meta = MessageMeta { kind: "note".into(), extra: Some(extra), ..Default::default() };
    state.messages.insert(summary_at + 1, ChatMessage::User { content: Some(note), parts: None, meta });
    true
}

impl SummarizationHook {
    /// The model the next call goes to. A steer may have switched it since
    /// this hook was built, and a summary goes to the same model and account.
    fn summariser(&self, state: &AgentState) -> Summariser {
        match &state.active {
            Some(a) => Summariser::new(a.provider.clone(), a.named()),
            None => self.summariser.clone(),
        }
    }

    /// The prompt size that starts a summary before a call to `next`.
    fn threshold(&self, next: &Summariser) -> i64 {
        resolve_prompt_token_threshold(next.model_id.as_deref(), (self.custom_threshold)())
    }

    pub fn with_plan_dir(mut self, dir: PathBuf) -> Self {
        self.plan_dir = Some(dir);
        self
    }

    /// Restate the rules of the session's live goal after each summary.
    pub fn with_goals(mut self, pool: appv3_db::DbPool) -> Self {
        self.goals = Some(pool);
        self
    }

    pub fn with_on_summary(mut self, f: OnSummary) -> Self {
        self.on_summary = Some(f);
        self
    }

    /// For a delegated session: the task its sender gave it stays in
    /// context, verbatim, through every summary.
    pub fn keeping_brief(mut self) -> Self {
        self.keep_brief = true;
        self
    }

    /// Hold `guard` while a summary runs, so a Stop lets it finish.
    pub fn with_guard(mut self, guard: Arc<CompactionGuard>) -> Self {
        self.guard = Some(guard);
        self
    }

    fn at_user_turn_boundary(state: &AgentState) -> bool {
        let visible = state.messages_for_llm();
        let Some(last) = visible.last() else {
            return true;
        };
        if !matches!(last, ChatMessage::User { .. }) || last.meta().is_summary() {
            return false;
        }
        if extra_truthy(last, "hidden_from_summary") {
            return false;
        }
        match last.meta().extra.as_ref().and_then(|e| e.get("from_agent")) {
            None | Some(Value::Null) => true,
            Some(Value::String(s)) => s == "user",
            _ => false,
        }
    }

    fn note_failure(&self, forced: bool) {
        if !forced {
            *self.failed_at.lock().unwrap() = Some(std::time::Instant::now());
        }
    }

    fn emit_end(&self, ctx: &RunContext, summary: &str, error: bool, forced: bool) {
        if let Some(sid) = &ctx.session_id {
            let mut meta = json!({});
            if error {
                meta["error"] = json!(true);
            }
            if forced {
                meta["forced"] = json!(true);
            }
            store().push_event(sid, &events::summarization_end(&ctx.agent_name, summary, Some(meta)), false);
        }
    }

    async fn summarise(&self, ctx: &RunContext, state: &mut AgentState, system_prompt: &str) -> bool {
        let _pass = self.guard.as_ref().map(|g| g.enter());
        tracing::info!("summarization_started session_id={:?} agent={}", ctx.session_id, ctx.agent_name);
        let mut attrs = span_identity(ctx);
        attrs.push(("summarization.prompt_tokens", json!(state.last_prompt_tokens)));
        attrs.push(("summarization.threshold", json!(self.threshold(&self.summariser(state)))));
        let span = Span::start("summarization", SpanKind::Internal, attrs);
        let (done, cancelled) = otel::scope(Some(span.ctx()), self.summarise_inner(ctx, state, system_prompt, &span)).await;
        if cancelled {
            span.exit_with_exception(crate::errors::CANCELLED, "");
        } else {
            span.end();
        }
        done
    }

    /// Returns `(summarised, cancelled)`.
    async fn summarise_inner(&self, ctx: &RunContext, state: &mut AgentState, system_prompt: &str, span: &Span) -> (bool, bool) {
        // `/compact` and idle compaction run alone, not inside an agent run.
        let forced = state.mode == RunMode::Compaction;
        // Every visible message, runtime notes included: the request must
        // match the main turn's history to read its prompt cache, and a
        // reply left out of the summary could alone be too long to send.
        let to_summarise: Vec<usize> =
            (0..state.messages.len()).filter(|&i| !state.messages[i].meta().exclude_from_context && !matches!(state.messages[i], ChatMessage::System { .. })).collect();
        if to_summarise.is_empty() {
            tracing::debug!("summarization_skipped_no_messages session_id={:?}", ctx.session_id);
            span.set_attr("summarization.skipped", "no_messages");
            span.set_ok();
            return (false, false);
        }
        let mut retained = skill_tool_pairs(&state.messages, &to_summarise);
        if self.keep_brief {
            // The sender's task: the first chat message the session got
            // itself. A fork's copied rows come before it and are not it.
            let brief = to_summarise.iter().copied().find(|&i| {
                let m = &state.messages[i];
                matches!(m, ChatMessage::User { meta, .. } if meta.kind == appv3_db::kind::CHAT)
                    && !extra_truthy(m, "hidden_from_user")
                    && m.meta().extra.as_ref().is_none_or(|e| !e.contains_key(crate::delegation::engine::FORKED_FROM))
            });
            retained.extend(brief);
        }
        retained.extend(workspace_notes(&state.messages, &to_summarise));
        let skills_restated = match skills_list(&state.messages, &to_summarise) {
            Some(Ok(i)) => {
                retained.insert(i);
                None
            }
            Some(Err(skills)) => Some(skills),
            None => None,
        };
        let agents_restated = match agents_list(&state.messages, &to_summarise) {
            Some(Ok(i)) => {
                retained.insert(i);
                None
            }
            Some(Err(agents)) => Some(agents),
            None => None,
        };
        let has_prior = to_summarise.iter().any(|&i| state.messages[i].meta().is_summary());
        let log = ledger::of_summarised(&state.messages, &to_summarise);
        let request_line = prompts::s(if has_prior { "summary_merge" } else { "summary_request" });
        let plan_note = self.plan_dir.as_deref().and_then(plan::carry_note);
        let mut prefix = Vec::new();
        if !system_prompt.is_empty() {
            prefix.push(ChatMessage::system(system_prompt));
        }
        // Exactly what the main turn sent (an earlier plan note included;
        // `for_model` keeps a prior summary as the turn framed it), so the
        // request shares that turn's prompt-cache prefix.
        prefix.extend(for_model(to_summarise.iter().map(|&i| &state.messages[i])));
        let mut msgs = merge_consecutive_user_messages(prefix);
        // The hint goes in the final instruction, never into the
        // conversation above it, which shares the main turn's prompt cache.
        let latest = latest_prompt(&state.messages, &to_summarise);
        let mut request = format!("{request_line}\n\n{}\n\n{}", self.summary_prompt, latest_prompt_hint(&latest));
        if plan_note.is_some() {
            request.push_str("\n\n");
            request.push_str(plan::PLAN_SUMMARY_RULE);
        }
        msgs.push(ChatMessage::user(request));
        // The final instruction is text-only. Every image here is historical,
        // including attachments in the last user message before compaction.
        if let Err(error) = appv3_providers::plugin_json::bound_plugin_images(&mut msgs) {
            tracing::error!("summarization_image_budget_failed error={error}");
            span.set_error();
            return (false, false);
        }
        span.set_attr("summarization.messages_to_summarise", to_summarise.len());
        span.set_attr("summarization.has_prior_summary", has_prior);

        if let Some(sid) = &ctx.session_id {
            store().push_event(sid, &events::summarization_start(&ctx.agent_name, forced), false);
        }
        let tools = if state.tool_defs.is_empty() { None } else { Some(state.tool_defs.as_slice()) };
        let tools_chars = tools.map_or(0, |t| serde_json::to_string(t).map_or(0, |s| s.len()));
        let visible = state.messages_for_llm();
        let mut by = self.summariser(state);
        let history_fits = tokens_over(state.last_prompt_tokens, &visible, by.longest_prompt) == 0;
        let mut estimated_prompt = estimate_request_tokens(&visible, system_prompt, tools_chars, &msgs);
        // The turn moved to a model this history is too long for. The one it
        // came from still takes it, so that one writes the summary.
        if let Some(before) = state.previous.as_ref().filter(|_| !history_fits).map(|p| Summariser::new(p.provider.clone(), p.named())) {
            if before.tokens_over(estimated_prompt) < by.tokens_over(estimated_prompt) {
                tracing::info!("summarization_by_previous_model session_id={:?} model={:?} next={:?}", ctx.session_id, before.model_id, by.model_id);
                by = before;
            }
        }
        if by.tokens_over(estimated_prompt) > 0 {
            let mut cut = llm::cut_newest_results(&mut msgs);
            cut += llm::cut_results(&mut msgs, by.tokens_over(estimated_prompt - estimated_tokens(cut)), llm::LEFT_OUT_OF_SUMMARY);
            tracing::info!("summarization_results_cut session_id={:?} estimated_prompt={} chars={}", ctx.session_id, estimated_prompt, cut);
            estimated_prompt -= estimated_tokens(cut);
        }
        let max_tokens = summary_max_tokens(by.max_token_length, by.context_window, estimated_prompt);
        span.set_attr("summarization.estimated_prompt_tokens", estimated_prompt);
        let llm::Summary { mut text, usage, fault } = match by.call_llm(ctx, msgs, tools, max_tokens).await {
            Ok(r) => r,
            Err(e) if e.cancelled => return (false, true),
            Err(e) => {
                tracing::error!("summarization_llm_failed session_id={:?} error={}", ctx.session_id, e.message);
                span.set_attr("error.type", e.name.as_str());
                span.set_error();
                self.note_failure(forced);
                self.emit_end(ctx, "", true, forced);
                return (false, false);
            }
        };
        if let Some(fault) = fault {
            // A history that no longer fits cannot be sent as it is, so most
            // of a summary is better than a session that cannot go on. The
            // goal, the plan and the session log are restated apart from it.
            if fault != llm::Fault::CutOff || history_fits || text.is_empty() {
                tracing::warn!("summarization_not_installed session_id={:?} agent={} reason={}", ctx.session_id, ctx.agent_name, fault.as_str());
                span.set_attr("summarization.skipped", fault.as_str());
                span.set_ok();
                self.note_failure(forced);
                self.emit_end(ctx, "", true, forced);
                return (false, false);
            }
            tracing::warn!("summarization_cut_off_kept session_id={:?} agent={}", ctx.session_id, ctx.agent_name);
            text.push_str(CUT_OFF_NOTE);
        }
        for &i in &to_summarise {
            let keep = retained.contains(&i);
            let meta = state.messages[i].meta_mut();
            meta.exclude_from_context = !keep;
            meta.pinned = keep;
        }
        let summary_at = state.messages.len();
        // Every turn still sent was answered before this summary existed, so
        // its signed thinking is bound to a conversation the model no longer
        // sees (Anthropic rejects it). History loading does the same for the
        // saved rows (`history::get_messages_for_llm`).
        for m in state.messages.iter_mut() {
            if let ChatMessage::Assistant(a) = m {
                a.drop_signed_thinking();
            }
        }
        let mut meta = MessageMeta { kind: "summary".into(), ..Default::default() };
        let mut e = Map::new();
        if let Some(u) = &usage {
            e.insert("usage".into(), u.clone());
        }
        if forced {
            e.insert("forced".into(), json!(true));
        }
        if !e.is_empty() {
            meta.extra = Some(e);
        }
        state.messages.push(ChatMessage::User { content: Some(text.clone()), parts: None, meta });
        ledger::carry(state, summary_at, log);
        let plan_carried = carry_plan(state, summary_at, plan_note);
        if let Some(skills) = skills_restated {
            carry_skills(state, summary_at, skills);
        }
        if let Some(agents) = agents_restated {
            carry_agents(state, summary_at, agents);
        }
        let delegated = match ctx.session_id.as_deref() {
            Some(sid) => crate::delegation::carry::note(sid).await,
            None => None,
        };
        carry_after_summary(state, delegated, crate::delegation::carry::KEY);
        carry_after_summary(state, ctx.session_id.as_deref().and_then(crate::background_commands::carry_note), BACKGROUND_COMMANDS_KEY);
        let goal = match (&self.goals, ctx.session_id.as_deref()) {
            (Some(pool), Some(sid)) => crate::goal::carry_note(pool, sid).await,
            _ => None,
        };
        carry_after_summary(state, goal, crate::goal::GOAL_CARRY_KEY);
        *self.at_last_summary.lock().unwrap() = state.messages.len();
        span.set_attr("summarization.summary_length", text.chars().count());
        span.set_attr("summarization.plan_carried", plan_carried);
        span.set_ok();

        if let Some(sid) = &ctx.session_id {
            if let Some(u) = &usage {
                let int = |k: &str| u.get(k).and_then(|v| v.as_i64());
                let mut md = json!({"agent": ctx.agent_name, "summarization": true});
                if let Some(m) = by.billed_model() {
                    md["model"] = json!(m);
                }
                let p = int("input").unwrap_or(0);
                let c = int("output").unwrap_or(0);
                store().push_event(
                    sid,
                    &events::usage(
                        &UsageFrame {
                            prompt_tokens: p,
                            completion_tokens: c,
                            total_tokens: p + c,
                            cached_tokens: int("cache"),
                            thoughts_tokens: int("thoughts"),
                            tool_use_tokens: None,
                            estimated_cost_usd: u.get("cost").and_then(|c| c.get("estimated_usd")).cloned(),
                        },
                        md,
                    ),
                    false,
                );
            }
            self.emit_end(ctx, &text, false, forced);
            if let Some(f) = &self.on_summary {
                f(sid, &text, latest.text());
            }
        }
        *self.failed_at.lock().unwrap() = None;
        tracing::info!("summarization_complete session_id={:?} summarised={}", ctx.session_id, to_summarise.len());
        (true, false)
    }
}

#[async_trait]
impl Hook for SummarizationHook {
    async fn before_model(&self, ctx: &RunContext, state: &mut AgentState, req: &ModelRequest) -> Option<ModelRequest> {
        let force = state.mode == RunMode::Compaction;
        let next = self.summariser(state);
        let threshold = self.threshold(&next);
        if threshold <= 0 && !force {
            return None;
        }
        if state.last_prompt_tokens < threshold && !force && tokens_over(state.last_prompt_tokens, &req.messages, next.longest_prompt) == 0 {
            return None;
        }
        // A switch is often the answer to what failed, so it is tried again.
        if !force && state.previous.is_none() && self.failed_at.lock().unwrap().is_some_and(|at| at.elapsed() < RETRY_AFTER_FAILURE) {
            return None;
        }
        if self.min_since_last > 0 && !force {
            let at = *self.at_last_summary.lock().unwrap();
            if at > 0 && state.messages.len().saturating_sub(at) < self.min_since_last {
                return None;
            }
        }
        if !next.provider.support_interrupt() && !force && !Self::at_user_turn_boundary(state) {
            return None;
        }
        tracing::info!("summarization_triggered agent={} last_prompt_tokens={}", ctx.agent_name, state.last_prompt_tokens);
        *self.pending.lock().unwrap() = true;
        None
    }

    async fn before_model_call(&self, ctx: &RunContext, state: &mut AgentState, system_prompt: &str) -> bool {
        let pending = std::mem::replace(&mut *self.pending.lock().unwrap(), false);
        if !pending {
            return false;
        }
        self.summarise(ctx, state, system_prompt).await
    }
}

pub mod ledger;
mod llm;
pub mod model_view;
pub mod threshold;
pub use llm::shorten_to_fit;
use llm::Summariser;
use model_view::for_model;
use threshold::{custom_threshold_from_settings, resolve_prompt_token_threshold, CustomThreshold};

#[cfg(test)]
mod tests;
