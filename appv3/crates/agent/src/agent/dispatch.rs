//! Running tool calls: the order a step's calls run in, and for one call
//! its hooks, unattended refusals, plugin wrappers, OTEL spans, and the
//! nested calls of `script`.

use super::{opens_confirm, round3, Agent, ToolRunResult, Unattended, ASK_HUMAN, SCRIPT};
use crate::hooks::{AgentState, HookRef, RunContext, SharedMeta, ToolCallScope};
use appv3_providers::{ChatMessage, ContentBlock, MessageMeta, ToolCall};
use appv3_tools::{Suspension, ToolContext, ToolEffect, ToolSet};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

/// The order a step's calls run in, as groups of indexes into `calls`: a
/// group's calls run together, and each group starts once the one before
/// it has finished.
///
/// A step that edits no files runs every call at once. A step that edits
/// runs in the order written, so a model can put several edits and the
/// command that tests them in one step: adjacent read-only calls run
/// together, and every other call runs alone. A tool not known here
/// counts as neither reading nor editing.
pub(super) fn run_order(tools: &ToolSet, calls: &[ToolCall]) -> Vec<Vec<usize>> {
    let effects: Vec<ToolEffect> = calls.iter().map(|tc| tools.get(&tc.function.name).map_or(ToolEffect::Acts, |t| t.effect())).collect();
    if !effects.contains(&ToolEffect::Edits) {
        return vec![(0..calls.len()).collect()];
    }
    let mut groups: Vec<Vec<usize>> = Vec::new();
    for (i, effect) in effects.iter().enumerate() {
        let joins_reads = *effect == ToolEffect::Reads && i > 0 && effects[i - 1] == ToolEffect::Reads;
        match groups.last_mut() {
            Some(group) if joins_reads => group.push(i),
            _ => groups.push(vec![i]),
        }
    }
    groups
}

/// What a call gave besides its text. The default is a call that did not run
/// (a refusal, a plugin that stopped it): nothing more, and failed.
struct Ran {
    parts: Option<Vec<ContentBlock>>,
    mcp_app: Option<Value>,
    failed: bool,
}

impl Default for Ran {
    fn default() -> Self {
        Self { parts: None, mcp_app: None, failed: true }
    }
}

/// The tool row of a call that finished.
pub(super) fn result_msg(tc: &ToolCall, r: ToolRunResult) -> ChatMessage {
    let mut e = Map::new();
    if let Some(d) = r.duration_ms {
        e.insert("duration_ms".into(), json!(d));
    }
    if let Some(p) = r.permission {
        e.insert("permission".into(), json!(p));
    }
    if let Some(app) = r.mcp_app {
        e.insert("mcp_app".into(), app);
    }
    e.insert(appv3_providers::TOOL_FAILED_KEY.into(), json!(r.failed));
    if !r.ran.is_empty() {
        e.insert(crate::tools::script::RAN_KEY.into(), json!(r.ran));
    }
    let meta = MessageMeta { extra: Some(e), ..MessageMeta::default() };
    ChatMessage::Tool { content: Some(r.text), tool_call_id: tc.id.clone(), name: Some(tc.function.name.clone()), parts: r.parts, meta }
}

/// Push a call's result row, after appending the workspace's nested
/// `AGENTS.md` rules a successful `read` or `patch` has not shown yet, and
/// recording on the row which rules it carries.
pub(super) fn push_result(state: &mut AgentState, tc: &ToolCall, mut r: ToolRunResult, base: &ToolContext) {
    let coding = !crate::workspace_note::is_chat(&base.paths.workspace_root.display().to_string());
    let mut appended: Vec<String> = Vec::new();
    let mut appended_bytes = 0usize;
    if coding && !r.failed {
        let (rules, rels) = nested_rules(state, tc, base);
        if !rules.is_empty() {
            let suffix = format!("\n\n{rules}");
            appended_bytes = suffix.len();
            r.text.push_str(&suffix);
            appended = rels;
            // The parts stay in step with the text, as the hooks leave them.
            if let Some(parts) = r.parts.as_mut() {
                parts.retain(|b| !matches!(b, ContentBlock::Text { .. }));
                parts.insert(0, ContentBlock::text(r.text.clone()));
            }
        }
    }
    let mut msg = result_msg(tc, r);
    if !appended.is_empty() {
        // The row's own record of the rules it carries: the conversation's
        // "shown" decision reads the rows, not the result text, and the API
        // shows a result without the rules it names.
        let ChatMessage::Tool { meta, .. } = &mut msg else { unreachable!("a result row") };
        let extra = meta.extra.get_or_insert_with(Map::new);
        extra.insert(crate::workspace_note::NESTED_RULES_EXTRA.into(), json!(appended));
        extra.insert(crate::workspace_note::NESTED_RULES_BYTES_EXTRA.into(), json!(appended_bytes));
    }
    state.messages.push(msg);
}

/// The most folder rules one result carries (separators included): a long
/// chain of `AGENTS.md` files must not become a wall of text. The first rule
/// that does not fit, and every one below it, is left out — and the result
/// says which files those were.
const NESTED_RULES_MAX_BYTES: usize = 64 * 1024;

/// The `AGENTS.md` files between the workspace root and a successful
/// `read` or `patch` target that the conversation has not been shown yet,
/// outermost first, as `<project_instructions>` blocks, with the appended
/// rules' workspace-relative paths for the row's meta. "Shown" is decided
/// from the live messages ([`shown_rules`]): a compaction that dropped a
/// rule lets it come back. Nested `script` calls do not go through here, so
/// the script's string never carries the rules.
fn nested_rules(state: &AgentState, tc: &ToolCall, base: &ToolContext) -> (String, Vec<String>) {
    let name = tc.function.name.to_ascii_lowercase();
    let targets: Vec<PathBuf> = if name == "read" {
        read_target(&tc.function.arguments).and_then(|p| base.paths.resolve_input(&p).ok()).into_iter().collect()
    } else if name == "patch" {
        patch_targets(&tc.function.arguments, base)
    } else {
        return (String::new(), Vec::new());
    };
    if targets.is_empty() {
        return (String::new(), Vec::new());
    }
    let root = base.paths.workspace_root.clone();
    let shown = shown_rules(state, base);
    let mut blocks: Vec<String> = Vec::new();
    let mut appended: Vec<String> = Vec::new();
    let mut omitted: Vec<String> = Vec::new();
    let mut total = 0usize;
    let mut full = false;
    let mut considered: Vec<String> = Vec::new();
    for target in targets {
        // A symlink that leaves the workspace gets no rules: only files
        // inside the workspace root, and only real files.
        if !target.is_file() || !target.starts_with(&root) {
            continue;
        }
        // The file's own folder and its parents up to, not including, the root.
        let mut chain: Vec<&Path> = Vec::new();
        let mut cur = target.parent();
        while let Some(d) = cur {
            if d == root.as_path() {
                break;
            }
            chain.push(d);
            cur = d.parent();
        }
        chain.reverse();
        for dir in chain {
            let Ok(rel_dir) = dir.strip_prefix(&root) else { continue };
            let rel = format!("{}/AGENTS.md", rel_dir.display()).replace('\\', "/");
            if considered.contains(&rel) || shown.contains(&rel) {
                continue;
            }
            considered.push(rel.clone());
            // A dependency's, vendor's or build folder's rules, and a nested
            // repository's, are a third party's text, not the project's.
            if third_party_folder(dir, &root) {
                continue;
            }
            let path = dir.join("AGENTS.md");
            // The rules file must itself be inside the workspace: a symlink
            // pointing out is a third party's text.
            if !appv3_tools::paths::resolve(&path).starts_with(&root) {
                continue;
            }
            let body = crate::hooks::basic::read_instructions_file(&path);
            if body.is_empty() {
                continue;
            }
            let block = crate::workspace_note::instructions_note(&rel, &body, false);
            if full || total + block.len() + 2 > NESTED_RULES_MAX_BYTES {
                full = true;
                omitted.push(rel);
                continue;
            }
            total += block.len() + 2;
            blocks.push(block);
            appended.push(rel);
        }
    }
    if !omitted.is_empty() {
        blocks.push(format!("Some folder rules were left out of this result ({} KiB cap): {}.", NESTED_RULES_MAX_BYTES / 1024, omitted.join(", ")));
    }
    (blocks.join("\n\n"), appended)
}

/// Whether a folder's `AGENTS.md` is a third party's text: the folder or one
/// above it (up to, not including, the workspace root) is a dependency,
/// vendor or build folder, or it sits inside a nested repository (a folder
/// under the root with its own `.git`).
fn third_party_folder(dir: &Path, root: &Path) -> bool {
    let mut cur = Some(dir);
    while let Some(d) = cur {
        if d == root {
            return false;
        }
        if let Some(name) = d.file_name().and_then(|n| n.to_str()) {
            if appv3_tools::ignores::NOISE_DIR_NAMES.contains(&name) || matches!(name, "vendor" | "third_party" | "site-packages" | "target") {
                return true;
            }
        }
        if d.join(".git").exists() {
            return true;
        }
        cur = d.parent();
    }
    false
}

/// The folder rules the conversation has been shown already: the ones a
/// previous result's own record says it carried, and the `AGENTS.md` a
/// successful direct `read` opened. The live messages decide it, so a
/// compaction that dropped a rule lets it come back and a restart or a fork
/// keeps what the conversation carries; marker text inside a file's content
/// is neither a rule nor a shown one. Only `read` calls whose arguments
/// name an `AGENTS.md` are resolved, so a long session does not canonicalize
/// every path on every read.
fn shown_rules(state: &AgentState, base: &ToolContext) -> HashSet<String> {
    let mut shown: HashSet<String> = HashSet::new();
    // The `read` calls whose arguments mention an `AGENTS.md`, by call id.
    let mut agents_reads: Vec<(String, String)> = Vec::new();
    for m in &state.messages {
        if let ChatMessage::Assistant(a) = m {
            for t in a.tool_calls.iter().flatten().filter(|t| t.function.name.eq_ignore_ascii_case("read")) {
                if t.function.arguments.contains("AGENTS.md") {
                    if let Some(p) = read_target(&t.function.arguments) {
                        agents_reads.push((t.id.clone(), p));
                    }
                }
            }
        }
    }
    let visible: Vec<&ChatMessage> = state.messages.iter().filter(|m| !m.meta().exclude_from_context).collect();
    let folded = crate::hooks::summarization::model_view::folded(&visible);
    for (m, folded) in visible.into_iter().zip(folded) {
        if folded {
            continue;
        }
        let ChatMessage::Tool { tool_call_id, name, content, meta, .. } = m else { continue };
        // A previous result's own record: the rules it carried.
        if let Some(paths) = meta.extra.as_ref().and_then(|e| e.get(crate::workspace_note::NESTED_RULES_EXTRA)).and_then(Value::as_array) {
            for p in paths.iter().filter_map(Value::as_str) {
                shown.insert(p.to_string());
            }
        }
        // A successful direct `read` of an `AGENTS.md` shows it; a failed or
        // cancelled one showed no file content.
        if !name.as_deref().is_some_and(|n| n.eq_ignore_ascii_case("read")) {
            continue;
        }
        let Some(result) = content else { continue };
        if crate::hooks::lsp::is_failed_row(m) || cancelled_result(result) {
            continue;
        }
        let Some((_, path)) = agents_reads.iter().find(|(id, _)| id == tool_call_id) else { continue };
        if Path::new(path).file_name().and_then(|n| n.to_str()) != Some("AGENTS.md") {
            continue;
        }
        let Ok(resolved) = base.paths.resolve_input(path) else { continue };
        if let Ok(rel) = resolved.strip_prefix(&base.paths.workspace_root) {
            shown.insert(rel.display().to_string().replace('\\', "/"));
        }
    }
    shown
}

/// A stop left this row's result: the note [`ToolProgress::cancelled`] writes,
/// which said "user" in older rows.
fn cancelled_result(content: &str) -> bool {
    content.lines().last().is_some_and(|l| l.starts_with("Cancelled by the human") || l.starts_with("Cancelled by user"))
}

/// The path a `read` call's arguments name, whichever key it used.
fn read_target(arguments: &str) -> Option<String> {
    let Ok(Value::Object(args)) = serde_json::from_str::<Value>(arguments) else { return None };
    ["path", "file_path", "filename", "filepath"].iter().find_map(|k| args.get(*k).and_then(Value::as_str)).map(String::from)
}

/// The files a `patch` call adds or updates (a move's destination when it
/// moves), resolved; an unparseable patch has none.
fn patch_targets(arguments: &str, base: &ToolContext) -> Vec<PathBuf> {
    let Ok(Value::Object(args)) = serde_json::from_str::<Value>(arguments) else { return Vec::new() };
    let Some(Value::String(text)) = args.get("patch_text") else { return Vec::new() };
    let Ok(patches) = appv3_tools::patch::parse_patch(text) else { return Vec::new() };
    let mut out = Vec::new();
    for p in patches {
        if matches!(p.kind, appv3_tools::patch::Kind::Add | appv3_tools::patch::Kind::Update) {
            let target = p.move_to.filter(|m| !m.is_empty()).unwrap_or(p.path);
            if let Ok(resolved) = base.paths.resolve_input(&target) {
                out.push(resolved);
            }
        }
    }
    out
}

/// The tool row of a call a stop dropped: what it had streamed, then the
/// cancellation note (see [`ToolProgress::cancelled`]).
pub(super) fn cancelled_msg(tc: &ToolCall, text: &str, duration_ms: Option<f64>) -> ChatMessage {
    let extra = duration_ms.map(|d| Map::from_iter([("duration_ms".to_string(), json!(d))]));
    ChatMessage::Tool {
        content: Some(text.to_string()),
        tool_call_id: tc.id.clone(),
        name: Some(tc.function.name.clone()),
        parts: None,
        meta: MessageMeta { extra, ..MessageMeta::default() },
    }
}

/// Most streamed output a cancelled call keeps (its tail), well under the
/// tool-result offload threshold.
const CANCELLED_OUTPUT_MAX_BYTES: usize = 16_384;

/// A dispatched call's progress, kept outside its future: when the user
/// stops the turn the future is dropped, and this is what is left of it.
#[derive(Default)]
pub(super) struct ToolProgress {
    started: Mutex<Option<Instant>>,
    /// Tail of the streamed output, and how many bytes fell off its front.
    output: Mutex<(String, usize)>,
}

impl ToolProgress {
    fn start(&self) {
        *self.started.lock().unwrap() = Some(Instant::now());
    }

    fn record(&self, text: &str) {
        let mut out = self.output.lock().unwrap();
        out.0.push_str(text);
        // Trim in batches; `cancelled` cuts to the exact size.
        if out.0.len() > 2 * CANCELLED_OUTPUT_MAX_BYTES {
            let cut = tail_start(&out.0, CANCELLED_OUTPUT_MAX_BYTES);
            out.0.drain(..cut);
            out.1 += cut;
        }
    }

    /// `(duration_ms, tool message)` for a call dropped by a stop: the
    /// output it streamed, then how long it ran. A call that never started
    /// (still queued for a slot) is just "Cancelled by the human."
    pub(super) fn cancelled(&self) -> (Option<f64>, String) {
        let Some(started) = *self.started.lock().unwrap() else {
            return (None, "Cancelled by the human.".into());
        };
        let elapsed = started.elapsed().as_secs_f64();
        let note = format!("Cancelled by the human after {elapsed:.1} seconds.");
        let out = self.output.lock().unwrap();
        let cut = tail_start(&out.0, CANCELLED_OUTPUT_MAX_BYTES);
        let tail = out.0[cut..].trim_end();
        let omitted = out.1 + cut;
        let text = if tail.trim().is_empty() {
            note
        } else if omitted > 0 {
            format!("...output truncated ({omitted} bytes omitted)...\n{tail}\n\n{note}")
        } else {
            format!("{tail}\n\n{note}")
        };
        (Some(round3(elapsed * 1000.0)), text)
    }
}

/// Byte offset where the last `max` bytes of `s` start (on a char boundary).
pub(super) fn tail_start(s: &str, max: usize) -> usize {
    let mut cut = s.len().saturating_sub(max);
    while !s.is_char_boundary(cut) {
        cut += 1;
    }
    cut
}

impl Agent {
    #[allow(clippy::too_many_arguments)]
    pub(super) async fn run_tool(
        &self,
        ctx: &RunContext,
        meta: &SharedMeta,
        hooks: &[HookRef],
        tools: &ToolSet,
        base: &ToolContext,
        tc: &ToolCall,
        sem: &tokio::sync::Semaphore,
        progress: Option<&Arc<ToolProgress>>,
    ) -> Result<ToolRunResult, Suspension> {
        let slot = super::gate::Slot::take(sem).await;
        let Some(o) = hooks.iter().find_map(|h| h.as_otel()) else {
            return self.run_tool_inner(ctx, meta, hooks, tools, base, tc, progress, &slot).await;
        };
        let span = o.start_tool_span(ctx, tc);
        let r = appv3_core::otel::scope(Some(span.ctx()), self.run_tool_inner(ctx, meta, hooks, tools, base, tc, progress, &slot)).await;
        use crate::hooks::otel::ToolOutcome;
        match &r {
            Ok(res) => o.end_tool_span(&span, ToolOutcome::Ok(&res.text)),
            Err(Suspension::Question { question_id, .. }) => {
                o.end_tool_span(&span, ToolOutcome::QuestionSuspended(&format!("Turn suspended awaiting user answer ({question_id})")))
            }
        }
        r
    }

    #[allow(clippy::too_many_arguments)]
    async fn run_tool_inner(
        &self,
        ctx: &RunContext,
        meta: &SharedMeta,
        hooks: &[HookRef],
        tools: &ToolSet,
        base: &ToolContext,
        tc: &ToolCall,
        progress: Option<&Arc<ToolProgress>>,
        slot: &super::gate::Slot<'_>,
    ) -> Result<ToolRunResult, Suspension> {
        let mut scope = ToolCallScope { ui_id: tc.id.clone(), started: Instant::now(), output: None, duration_ms: None, mcp_app: None, permission: None };
        for h in hooks {
            if let Err(text) = h.before_tool(ctx, meta, tc, &mut scope).await {
                return Ok(ToolRunResult { text: format!("Error: {text}"), parts: None, mcp_app: None, duration_ms: None, permission: None, failed: true, ran: vec![] });
            }
        }
        // Tee streamed output into the progress record, so a stop mid-call
        // still reports what the tool printed.
        if let Some(p) = progress.cloned() {
            let sink = scope.output.take();
            scope.output = Some(Arc::new(move |text: String| {
                p.record(&text);
                if let Some(sink) = &sink {
                    sink(text);
                }
            }));
        }
        let unattended = Unattended::of(&meta.lock().unwrap());
        // When the call passed the permission gate: its run time starts there.
        let ran_at: Mutex<Option<Instant>> = Mutex::new(None);
        // What the permission gate did, for the transcript row.
        let permission: Mutex<Option<&'static str>> = Mutex::new(None);
        let ran: Arc<Mutex<Vec<Value>>> = Arc::default();
        let exec = |mut call: ToolCall, asks: Vec<crate::plugins::PluginAsk>| {
            let mut tctx = base.clone();
            tctx.tool_call_id = call.id.clone();
            tctx.output = scope.output.clone();
            // `plan` handles its own unattended submit (it still saves).
            let refusal = unattended.filter(|_| call.function.name == ASK_HUMAN || opens_confirm(&call)).map(|u| u.refusal(&call.function.name));
            let (ran_at, permission, ran) = (&ran_at, &permission, &ran);
            async move {
                if let Some(refusal) = refusal {
                    return Ok((refusal, Ran::default()));
                }
                let gate = self.permission_gate(ctx, unattended, tools.get(&call.function.name).map(|t| (t, &tctx)), &mut call, asks, Some(slot)).await;
                *permission.lock().unwrap() = gate.mark;
                if let Some(refusal) = gate.refusal {
                    return Ok((refusal, Ran::default()));
                }
                if let Some(p) = progress {
                    p.start();
                }
                *ran_at.lock().unwrap() = Some(Instant::now());
                let out = if call.function.name == SCRIPT {
                    // The script's nested calls come back through this loop.
                    let runner = self.nested_runner(ctx, meta, hooks, tools, &tctx, &call.id, ran.clone());
                    crate::tools::script::NESTED.scope(runner, appv3_tools::execute(tools, &tctx, &call.function.name, &call.function.arguments)).await?
                } else {
                    appv3_tools::execute(tools, &tctx, &call.function.name, &call.function.arguments).await?
                };
                Ok::<_, Suspension>((out.text, Ran { parts: out.parts, mcp_app: out.mcp_app, failed: out.failed }))
            }
        };
        let plugins = crate::plugins::bundle_tool_hooks();
        let (mut text, Ran { mut parts, mut mcp_app, failed }) = if plugins.is_empty() {
            exec(tc.clone(), vec![]).await?
        } else {
            let pctx =
                crate::plugins::PluginCtx { tool: &tc.function.name, session_id: ctx.session_id.as_deref(), run_id: &ctx.run_id, agent_name: &ctx.agent_name, call_id: &tc.id };
            crate::plugins::wrap_tool_call(&plugins, pctx, tc, exec).await?
        };
        if let Some(at) = ran_at.into_inner().unwrap() {
            scope.started = scope.started.max(at);
        }
        scope.permission = permission.into_inner().unwrap();
        // The app's page is kept once on disk, not in every result and event.
        if let Some(app) = mcp_app.as_mut() {
            crate::mcp_apps::store_html(app).await;
        }
        scope.mcp_app = mcp_app.clone();
        let before_hooks = if parts.is_some() { Some(text.clone()) } else { None };
        for h in hooks.iter().rev() {
            h.after_tool(ctx, meta, tc, &mut scope, &mut text).await;
        }
        if let (Some(prev), Some(blocks)) = (before_hooks, parts.as_mut()) {
            if text != prev {
                blocks.retain(|b| !matches!(b, ContentBlock::Text { .. }));
                blocks.insert(0, ContentBlock::text(text.clone()));
            }
        }
        let ran = std::mem::take(&mut *ran.lock().unwrap());
        Ok(ToolRunResult { text, parts, mcp_app, duration_ms: scope.duration_ms, permission: scope.permission, failed, ran })
    }

    /// Runs the nested calls of `script` call `parent_id` like direct calls
    /// (unattended refusals, plugin hooks, OTEL spans), with the
    /// hooks that suit a nested call: no transcript rows, no offloading. What
    /// its commands and edits did is added to `ran`, for the script's own row.
    #[allow(clippy::too_many_arguments)]
    fn nested_runner(
        &self,
        ctx: &RunContext,
        meta: &SharedMeta,
        hooks: &[HookRef],
        tools: &ToolSet,
        base: &ToolContext,
        parent_id: &str,
        ran: Arc<Mutex<Vec<Value>>>,
    ) -> crate::tools::script::NestedCallFn {
        struct Env {
            agent: Agent,
            ctx: RunContext,
            meta: SharedMeta,
            hooks: Vec<HookRef>,
            /// Every hook, told when each nested call ends.
            all_hooks: Vec<HookRef>,
            tools: ToolSet,
            base: ToolContext,
            sem: tokio::sync::Semaphore,
            parent: String,
            ran: Arc<Mutex<Vec<Value>>>,
            seq: std::sync::atomic::AtomicUsize,
        }
        let mut base = base.clone();
        base.output = None;
        let env = Arc::new(Env {
            agent: self.clone(),
            ctx: ctx.clone(),
            meta: meta.clone(),
            hooks: hooks.iter().filter(|h| h.wraps_nested_calls()).cloned().collect(),
            all_hooks: hooks.to_vec(),
            tools: tools.clone(),
            base,
            sem: tokio::sync::Semaphore::new(super::MAX_CONCURRENT_TOOLS),
            parent: parent_id.to_string(),
            ran,
            seq: Default::default(),
        });
        Arc::new(move |name: String, args: Value| -> crate::tools::script::NestedFuture {
            let env = env.clone();
            Box::pin(async move {
                let n = env.seq.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
                let id = format!("{}.{n}", env.parent);
                let raw = args.to_string();
                // A plain alias (`Read` for `read`) runs that tool, as a direct
                // call does, before hooks or plugins see the name.
                let (name, raw) = match appv3_tools::repair_tool_call(&env.tools, &env.base.paths, &name, &raw) {
                    Some(fix) => {
                        tracing::info!(
                            "tool_alias_resolved agent={} from={} to={} id={} nested=true arguments_rewritten={}",
                            env.agent.name,
                            name,
                            fix.name,
                            id,
                            fix.arguments.is_some()
                        );
                        let raw = fix.arguments.unwrap_or(raw);
                        (fix.name, raw)
                    }
                    None => (name, raw),
                };
                let args: Value = serde_json::from_str(&raw).unwrap_or(args);
                // A tool the run does not hold (removed or made up) is
                // answered as unknown by `run_tool`, never refused by name.
                if env.tools.contains(&name) {
                    if let Some(why) = crate::tools::script::refused_in_script(&name, &args) {
                        return Err(format!("{name} cannot be called from a script: {why}"));
                    }
                }
                let is_shell = name == "shell";
                let tc = ToolCall::new(id, name, raw);
                let r = env.agent.run_tool(&env.ctx, &env.meta, &env.hooks, &env.tools, &env.base, &tc, &env.sem, None).await;
                if let Ok(r) = &r {
                    env.ran.lock().unwrap().extend(crate::tools::script::ran_record(&tc, &r.text, r.failed));
                    for h in &env.all_hooks {
                        h.after_nested_tool(&env.ctx, &tc).await;
                    }
                }
                match r {
                    Ok(r) if r.failed => Err(r.text.trim_start().strip_prefix("Error:").unwrap_or(&r.text).trim().to_string()),
                    // The script's own code parses a nested shell's output
                    // (the `script` description's example counts its lines),
                    // so the success status line is not part of what it sees.
                    Ok(r) if is_shell => Ok(crate::tools::script::NestedOutput { text: strip_nested_shell_status(&r.text).to_string(), parts: r.parts }),
                    Ok(r) => Ok(crate::tools::script::NestedOutput { text: r.text, parts: r.parts }),
                    Err(_) => Err("the call paused for an answer, which a script cannot give".to_string()),
                }
            })
        })
    }
}

/// The `[Succeeded]` status line a nested shell result starts with. Only
/// the status line goes: output that itself starts with the text survives,
/// and a failed result never reaches here (it throws above).
fn strip_nested_shell_status(text: &str) -> &str {
    match text.strip_prefix("[Succeeded]\n\n") {
        Some(rest) => rest,
        None if text == "[Succeeded]" => "",
        None => text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use appv3_providers::AssistantMessage;

    #[test]
    fn the_nested_shell_status_line_goes_once() {
        assert_eq!(strip_nested_shell_status("[Succeeded]\n\nhi\n"), "hi\n");
        assert_eq!(strip_nested_shell_status("[Succeeded]\n\n"), "");
        assert_eq!(strip_nested_shell_status("[Succeeded]"), "");
        // Output that itself starts with the text survives.
        assert_eq!(strip_nested_shell_status("[Succeeded]\n\n[Succeeded]\n\nx"), "[Succeeded]\n\nx");
        assert_eq!(strip_nested_shell_status("plain\n"), "plain\n");
    }

    fn ctx(ws: &Path) -> ToolContext {
        ToolContext {
            session_id: None,
            agent_name: "code".into(),
            tool_call_id: String::new(),
            paths: Arc::new(appv3_tools::WorkspacePaths::new(ws, None)),
            workspace: None,
            output: None,
            metadata: Arc::new(Mutex::new(Map::new())),
            messages: None,
        }
    }

    fn read_call(id: &str, path: &str) -> ToolCall {
        ToolCall::new(id, "read", json!({ "path": path }).to_string())
    }

    /// A tool row as `push_result` leaves it when rules were appended: the
    /// rules recorded on the row's meta.
    fn recorded_row(id: &str, text: &str, rules: &[&str]) -> ChatMessage {
        let extra = Map::from_iter([(crate::workspace_note::NESTED_RULES_EXTRA.to_string(), json!(rules))]);
        ChatMessage::Tool {
            content: Some(text.into()),
            tool_call_id: id.into(),
            name: Some("read".into()),
            parts: None,
            meta: MessageMeta { extra: Some(extra), ..MessageMeta::default() },
        }
    }

    /// A workspace with `crates/AGENTS.md`, `crates/one/AGENTS.md` and a file
    /// in the inner folder.
    fn nested_ws() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("crates/one")).unwrap();
        std::fs::write(dir.path().join("crates/AGENTS.md"), "Crates rule.").unwrap();
        std::fs::write(dir.path().join("crates/one/AGENTS.md"), "One rule.").unwrap();
        std::fs::write(dir.path().join("crates/one/x.txt"), "hello").unwrap();
        dir
    }

    /// `nested_ws` plus dependency, vendor and nested-repository folders that
    /// carry rules of their own, next to the project's.
    fn messy_ws() -> tempfile::TempDir {
        let dir = nested_ws();
        std::fs::create_dir_all(dir.path().join("crates/one/node_modules/pkg")).unwrap();
        std::fs::write(dir.path().join("crates/one/node_modules/AGENTS.md"), "Deps rule.").unwrap();
        std::fs::write(dir.path().join("crates/one/node_modules/pkg/AGENTS.md"), "Pkg rule.").unwrap();
        std::fs::write(dir.path().join("crates/one/node_modules/pkg/x.txt"), "hello pkg").unwrap();
        std::fs::create_dir_all(dir.path().join("vendor/lib")).unwrap();
        std::fs::write(dir.path().join("vendor/AGENTS.md"), "Vendor rule.").unwrap();
        std::fs::write(dir.path().join("vendor/lib/x.txt"), "hello vendor").unwrap();
        std::fs::create_dir_all(dir.path().join("subrepo/.git")).unwrap();
        std::fs::write(dir.path().join("subrepo/AGENTS.md"), "Subrepo rule.").unwrap();
        std::fs::write(dir.path().join("subrepo/x.txt"), "hello subrepo").unwrap();
        dir
    }

    /// A dependency folder's `AGENTS.md` is the dependency's text, not the
    /// project's: it carries no rules. The project's own rules above the
    /// dependency still come.
    #[test]
    fn a_dependency_folder_carries_no_rules() {
        let dir = messy_ws();
        let base = ctx(dir.path());
        let state = AgentState::new(vec![], String::new());
        let (rules, _) = nested_rules(&state, &read_call("t1", "crates/one/node_modules/pkg/x.txt"), &base);
        assert!(!rules.contains("Deps rule.") && !rules.contains("Pkg rule."), "{rules}");
        assert!(rules.contains("Crates rule."), "{rules}");
    }

    #[test]
    fn a_vendor_folder_carries_no_rules() {
        let dir = messy_ws();
        let base = ctx(dir.path());
        let state = AgentState::new(vec![], String::new());
        let (rules, _) = nested_rules(&state, &read_call("t1", "vendor/lib/x.txt"), &base);
        assert!(!rules.contains("Vendor rule."), "{rules}");
    }

    /// A folder under the root with its own `.git` is another repository: its
    /// rules are presented as the project's, and are not.
    #[test]
    fn a_nested_repository_carries_no_rules() {
        let dir = messy_ws();
        let base = ctx(dir.path());
        let state = AgentState::new(vec![], String::new());
        let (rules, _) = nested_rules(&state, &read_call("t1", "subrepo/x.txt"), &base);
        assert!(!rules.contains("Subrepo rule."), "{rules}");
        assert!(rules.is_empty(), "no project rules sit above the nested repo: {rules}");
    }

    /// The rules file must itself be inside the workspace: a symlink pointing
    /// out is a third party's text.
    #[cfg(unix)]
    #[test]
    fn an_agents_md_symlinked_out_of_the_workspace_is_skipped() {
        let dir = nested_ws();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("AGENTS.md"), "Out rule.").unwrap();
        std::fs::create_dir_all(dir.path().join("crates/two")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("AGENTS.md"), dir.path().join("crates/two/AGENTS.md")).unwrap();
        std::fs::write(dir.path().join("crates/two/x.txt"), "hello two").unwrap();
        let base = ctx(dir.path());
        let state = AgentState::new(vec![], String::new());
        let (rules, _) = nested_rules(&state, &read_call("t1", "crates/two/x.txt"), &base);
        assert!(!rules.contains("Out rule."), "{rules}");
        assert!(rules.contains("Crates rule."), "{rules}");
    }

    /// The rules appended to one result stay under 64 KiB, root down: the
    /// first that does not fit and everything below it are left out, and the
    /// result says which files those were.
    #[test]
    fn the_appended_rules_stop_at_the_cap_and_say_what_was_left_out() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("crates/one/deep")).unwrap();
        let big = |word: &str| format!("Rule {word}.\n{}", "x".repeat(30 * 1024));
        std::fs::write(dir.path().join("crates/AGENTS.md"), big("one")).unwrap();
        std::fs::write(dir.path().join("crates/one/AGENTS.md"), big("two")).unwrap();
        std::fs::write(dir.path().join("crates/one/deep/AGENTS.md"), big("three")).unwrap();
        std::fs::write(dir.path().join("crates/one/deep/x.txt"), "hello deep").unwrap();
        let base = ctx(dir.path());
        let state = AgentState::new(vec![], String::new());
        let (rules, appended) = nested_rules(&state, &read_call("t1", "crates/one/deep/x.txt"), &base);
        assert!(rules.contains("Rule one.") && rules.contains("Rule two."), "{rules}");
        assert!(!rules.contains("Rule three."), "the third rule is left out: {rules}");
        assert!(rules.contains("crates/one/deep/AGENTS.md"), "the result says what was left out: {rules}");
        assert_eq!(appended, vec!["crates/AGENTS.md".to_string(), "crates/one/AGENTS.md".to_string()]);
        assert!(rules.len() < 64 * 1024, "the cap holds: {}", rules.len());
    }

    #[test]
    fn a_reads_result_gains_the_folders_rules_outermost_first() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let state = AgentState::new(vec![], String::new());
        let (rules, _) = nested_rules(&state, &read_call("t1", "crates/one/x.txt"), &base);
        let crates = rules.find("<project_instructions source=\"crates/AGENTS.md\">").expect("the crates rule");
        let one = rules.find("<project_instructions source=\"crates/one/AGENTS.md\">").expect("the one rule");
        assert!(crates < one, "{rules}");
        assert!(rules.contains("Crates rule.") && rules.contains("One rule."), "{rules}");
    }

    #[test]
    fn a_rule_an_earlier_result_shown_is_not_added_again() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let shown = format!("hello\n\n{}", crate::workspace_note::instructions_note("crates/AGENTS.md", "Crates rule.", false));
        let state = AgentState::new(vec![recorded_row("t0", &shown, &["crates/AGENTS.md"])], String::new());
        let (rules, _) = nested_rules(&state, &read_call("t1", "crates/one/x.txt"), &base);
        assert!(!rules.contains("source=\"crates/AGENTS.md\""), "{rules}");
        assert!(rules.contains("source=\"crates/one/AGENTS.md\""), "{rules}");
    }

    #[test]
    fn a_compacted_row_does_not_count_as_shown() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let mut row = recorded_row("t0", "hello", &["crates/AGENTS.md"]);
        if let ChatMessage::Tool { meta, .. } = &mut row {
            meta.exclude_from_context = true;
        }
        let state = AgentState::new(vec![row], String::new());
        let (rules, _) = nested_rules(&state, &read_call("t1", "crates/one/x.txt"), &base);
        assert!(rules.contains("source=\"crates/AGENTS.md\""), "a dropped rule comes back: {rules}");
    }

    /// A read kept through a summary only because its reply loaded a skill
    /// is sent without its text, so the rule it showed is gone too.
    #[test]
    fn a_read_folded_into_a_summary_does_not_count_as_shown() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let calls = vec![ToolCall::new("s0", "skill", r#"{"skill_name":"deploy"}"#), read_call("t0", "crates/AGENTS.md")];
        let mut summary = ChatMessage::user("Summary.");
        summary.meta_mut().kind = "summary".into();
        let state = AgentState::new(
            vec![
                ChatMessage::Assistant(AssistantMessage { tool_calls: Some(calls), ..Default::default() }),
                ChatMessage::tool("s0", Some("skill".into()), "Skill body."),
                ChatMessage::tool("t0", Some("read".into()), "[1-1/1]\nCrates rule."),
                summary,
            ],
            String::new(),
        );
        let (rules, _) = nested_rules(&state, &read_call("t1", "crates/one/x.txt"), &base);
        assert!(rules.contains("source=\"crates/AGENTS.md\""), "a folded rule comes back: {rules}");
    }

    #[test]
    fn a_direct_read_of_the_file_counts_as_shown() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let state = AgentState::new(
            vec![
                ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![read_call("t0", "crates/AGENTS.md")]), ..Default::default() }),
                ChatMessage::tool("t0", Some("read".into()), "[1-1/1]\nCrates rule."),
            ],
            String::new(),
        );
        let (rules, _) = nested_rules(&state, &read_call("t1", "crates/one/x.txt"), &base);
        assert!(!rules.contains("source=\"crates/AGENTS.md\""), "{rules}");
        assert!(rules.contains("source=\"crates/one/AGENTS.md\""), "{rules}");
    }

    #[test]
    fn a_patch_result_gains_the_rules_of_its_targets() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let state = AgentState::new(vec![], String::new());
        let patch = json!({
            "patch_text": "*** Begin Patch\n*** Update File: crates/one/x.txt\n@@\n-hello\n+hello there\n*** End Patch\n"
        })
        .to_string();
        let (rules, _) = nested_rules(&state, &ToolCall::new("t1", "patch", patch), &base);
        assert!(rules.contains("source=\"crates/AGENTS.md\"") && rules.contains("source=\"crates/one/AGENTS.md\""), "{rules}");
    }

    #[cfg(unix)]
    #[test]
    fn a_symlink_out_of_the_workspace_gets_no_rules() {
        let dir = nested_ws();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("AGENTS.md"), "Out rule.").unwrap();
        std::fs::write(outside.path().join("x.txt"), "hello").unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("link")).unwrap();
        let base = ctx(dir.path());
        let state = AgentState::new(vec![], String::new());
        let (rules, _) = nested_rules(&state, &read_call("t1", "link/x.txt"), &base);
        assert!(rules.is_empty(), "{rules}");
    }

    #[test]
    fn push_result_keeps_earlier_messages_and_carries_the_rules() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let mut state = AgentState::new(vec![ChatMessage::user("go")], String::new());
        let r = ToolRunResult { text: "hello".into(), parts: None, mcp_app: None, duration_ms: None, permission: None, failed: false, ran: vec![] };
        push_result(&mut state, &read_call("t1", "crates/one/x.txt"), r, &base);
        assert_eq!(state.messages[0], ChatMessage::user("go"));
        let ChatMessage::Tool { content, .. } = &state.messages[1] else { panic!("a tool row") };
        let text = content.as_deref().unwrap();
        assert!(text.starts_with("hello\n\n<project_instructions source=\"crates/AGENTS.md\">"), "{text}");
        assert!(text.contains("Crates rule.") && text.contains("One rule."), "{text}");
    }

    /// The folders' rules a result carries, recorded on the row itself: the
    /// conversation's "shown" decision reads the records, not result text.
    #[test]
    fn push_result_records_the_rules_it_carries() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let mut state = AgentState::new(vec![ChatMessage::user("go")], String::new());
        let r = ToolRunResult { text: "hello".into(), parts: None, mcp_app: None, duration_ms: None, permission: None, failed: false, ran: vec![] };
        push_result(&mut state, &read_call("t1", "crates/one/x.txt"), r, &base);
        let ChatMessage::Tool { meta, .. } = &state.messages[1] else { panic!("a tool row") };
        let recorded = meta.extra.as_ref().and_then(|e| e.get("nested_rules")).cloned();
        assert_eq!(recorded, Some(json!(["crates/AGENTS.md", "crates/one/AGENTS.md"])));
        // The byte count says how much of the content the rules occupy, so
        // the API can show the result without them.
        let bytes = meta.extra.as_ref().and_then(|e| e.get("nested_rules_bytes")).and_then(Value::as_u64).expect("the byte count");
        let ChatMessage::Tool { content, .. } = &state.messages[1] else { panic!("a tool row") };
        let content = content.as_deref().unwrap();
        assert_eq!(content.len() - bytes as usize, "hello".len());
        assert!(content[content.len() - bytes as usize..].starts_with("\n\n<project_instructions"), "{content}");
    }

    /// Marker text inside a result's file content is not a result the rules
    /// were appended to: it neither suppresses the folders' rules nor counts
    /// as one being shown.
    #[test]
    fn marker_text_in_a_result_is_not_a_shown_rule() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let docs = "see <project_instructions source=\"crates/AGENTS.md\">docs</project_instructions> for details";
        let mut state = AgentState::new(vec![ChatMessage::user("go"), ChatMessage::tool("t0", Some("read".into()), docs)], String::new());
        let r = ToolRunResult { text: "hello".into(), parts: None, mcp_app: None, duration_ms: None, permission: None, failed: false, ran: vec![] };
        push_result(&mut state, &read_call("t1", "crates/one/x.txt"), r, &base);
        let ChatMessage::Tool { content, .. } = &state.messages[2] else { panic!("a tool row") };
        let text = content.as_deref().unwrap();
        assert!(text.contains("Crates rule."), "the marker text suppressed nothing: {text}");
        assert!(text.contains("One rule."), "{text}");
    }

    /// A stop dropped the read of the rules file: it showed nothing, so the
    /// rules still come.
    #[test]
    fn a_cancelled_read_does_not_count_as_shown() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let mut state = AgentState::new(vec![ChatMessage::user("go")], String::new());
        state.messages.push(ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![read_call("t0", "crates/AGENTS.md")]), ..Default::default() }));
        state.messages.push(ChatMessage::tool("t0", Some("read".into()), "Cancelled by the human."));
        let r = ToolRunResult { text: "hello".into(), parts: None, mcp_app: None, duration_ms: None, permission: None, failed: false, ran: vec![] };
        push_result(&mut state, &read_call("t1", "crates/one/x.txt"), r, &base);
        let ChatMessage::Tool { content, .. } = &state.messages[3] else { panic!("a tool row") };
        let text = content.as_deref().unwrap();
        assert!(text.contains("Crates rule."), "a cancelled read shows nothing: {text}");
    }

    /// A read that failed showed no file content: the rules still come.
    #[test]
    fn a_failed_read_does_not_count_as_shown() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let mut state = AgentState::new(vec![ChatMessage::user("go")], String::new());
        state.messages.push(ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![read_call("t0", "crates/AGENTS.md")]), ..Default::default() }));
        state.messages.push(ChatMessage::tool("t0", Some("read".into()), "Error: no such file"));
        let r = ToolRunResult { text: "hello".into(), parts: None, mcp_app: None, duration_ms: None, permission: None, failed: false, ran: vec![] };
        push_result(&mut state, &read_call("t1", "crates/one/x.txt"), r, &base);
        let ChatMessage::Tool { content, .. } = &state.messages[3] else { panic!("a tool row") };
        let text = content.as_deref().unwrap();
        assert!(text.contains("Crates rule."), "a failed read shows nothing: {text}");
    }

    /// A read that succeeded showed the file: the rules do not come again.
    #[test]
    fn a_successful_read_of_the_rules_file_counts_as_shown() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let mut state = AgentState::new(vec![ChatMessage::user("go")], String::new());
        state.messages.push(ChatMessage::Assistant(AssistantMessage { tool_calls: Some(vec![read_call("t0", "crates/AGENTS.md")]), ..Default::default() }));
        state.messages.push(ChatMessage::tool("t0", Some("read".into()), "[1-1/1]\nCrates rule."));
        let r = ToolRunResult { text: "hello".into(), parts: None, mcp_app: None, duration_ms: None, permission: None, failed: false, ran: vec![] };
        push_result(&mut state, &read_call("t1", "crates/one/x.txt"), r, &base);
        let ChatMessage::Tool { content, .. } = &state.messages[3] else { panic!("a tool row") };
        let text = content.as_deref().unwrap();
        assert!(!text.contains("source=\"crates/AGENTS.md\""), "the read showed it already: {text}");
        assert!(text.contains("source=\"crates/one/AGENTS.md\""), "{text}");
    }

    /// The record rides a row through the database: what persistence writes
    /// and a restart reads back keep it, so the rules are not added again
    /// after a restart.
    #[test]
    fn the_record_rides_a_row_through_the_database() {
        let dir = nested_ws();
        let base = ctx(dir.path());
        let mut state = AgentState::new(vec![], String::new());
        let r = ToolRunResult { text: "hello".into(), parts: None, mcp_app: None, duration_ms: None, permission: None, failed: false, ran: vec![] };
        push_result(&mut state, &read_call("t1", "crates/one/x.txt"), r, &base);
        let nm = crate::history::to_new_message(&state.messages[0]);
        let extra = nm.extra.expect("the record is written");
        assert!(extra.contains_key("nested_rules"), "{extra:?}");
        let stored = appv3_db::SessionMessage {
            id: "01800000-0000-0000-0000-000000000000".into(),
            session_id: "01800000-0000-0000-0000-000000000000".into(),
            role: "tool".into(),
            content: state.messages[0].content().map(String::from),
            reasoning_content: None,
            tool_calls: None,
            tool_call_id: Some("t1".into()),
            name: Some("read".into()),
            extra: Some(serde_json::to_string(&extra).unwrap()),
            created_at: String::new(),
            seq: 1,
            kind: "chat".into(),
            pinned: false,
        };
        let back = crate::history::message_from_row(stored).expect("a tool row");
        let recorded = back.meta().extra.as_ref().and_then(|e| e.get("nested_rules")).cloned();
        assert_eq!(recorded, Some(json!(["crates/AGENTS.md", "crates/one/AGENTS.md"])));
    }
}
