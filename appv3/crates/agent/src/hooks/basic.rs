//! Small hooks: workspace instructions, the system prompt, memory context,
//! tool-result offload, queued-message injection. The date is a note in the
//! history (`crate::date_note`), not a hook.

use super::{AgentState, Hook, ModelRequest, RunContext, SharedMeta, ToolCallScope};
use crate::events::Envelope;
use crate::prompts;
use crate::stream_store::store;
use crate::util::{head_chars, tail_chars};
use appv3_core::pystr::thousands;
use appv3_db::DbPool;
use appv3_providers::ToolCall;
use async_trait::async_trait;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

// ── WorkspaceInstructionsHook ────────────────────────────────────────────────

pub const MAX_AGENTS_MD_BYTES: u64 = 128 * 1024;

/// The global instructions file: `~/.agents/AGENTS.md`, shared by every
/// workspace. `{config dir}/AGENTS.md` is the older location, read only
/// when the home file does not exist.
pub fn global_instructions_path() -> PathBuf {
    if let Some(home) = appv3_core::home::home_dir_opt() {
        let u = home.join(".agents").join("AGENTS.md");
        if u.is_file() {
            return u;
        }
    }
    appv3_core::settings().config_dir.join("AGENTS.md")
}

/// An instructions file's text, trimmed; empty when it is missing, not a
/// file, unreadable, or over [`MAX_AGENTS_MD_BYTES`].
pub fn read_instructions_file(path: &Path) -> String {
    let Ok(md) = std::fs::metadata(path) else { return String::new() };
    if !md.is_file() {
        return String::new();
    }
    if md.len() > MAX_AGENTS_MD_BYTES {
        tracing::warn!("workspace_instructions_file_too_large path={} bytes={} limit={}", path.display(), md.len(), MAX_AGENTS_MD_BYTES);
        return String::new();
    }
    match std::fs::read_to_string(path) {
        Ok(t) => t.trim().to_string(),
        Err(e) => {
            tracing::warn!("workspace_instructions_file_read_failed path={} error={}", path.display(), e);
            String::new()
        }
    }
}

/// The system prompt's `## Workspace` citation rule, for a session with a
/// workspace. The global and the project's `AGENTS.md` are not here: they
/// are hidden notes in the conversation (`crate::global_note`,
/// `crate::workspace_note`), so every user's sessions share one prompt.
pub struct WorkspaceInstructionsHook {
    has_workspace: bool,
}

impl WorkspaceInstructionsHook {
    pub fn new(workspace: Option<&str>) -> Self {
        Self { has_workspace: workspace.is_some_and(|w| !w.is_empty()) }
    }
}

/// Here rather than in a built-in prompt: those are written once and then
/// user-owned, so a change there never reaches existing installs. The UI
/// links code spans holding a path. The path itself is a `<workspace>` note
/// (`crate::workspace_note`), so this prompt stays the same bytes wherever
/// the session works.
const WORKSPACE_BLOCK: &str = "## Workspace\nCite a path from the `<workspace>` root in backticks: `:line` or `:start-end` (`web/src/app.ts:42-58`).";

#[async_trait]
impl Hook for WorkspaceInstructionsHook {
    async fn wrap_system_prompt(&self, _ctx: &RunContext, _state: &AgentState, mut prompt: String) -> String {
        if self.has_workspace {
            append_block(&mut prompt, WORKSPACE_BLOCK);
        }
        prompt
    }
}

fn append_block(prompt: &mut String, block: &str) {
    if block.is_empty() {
        return;
    }
    if !prompt.is_empty() {
        prompt.push_str("\n\n");
    }
    prompt.push_str(block);
}

pub(crate) fn same_file(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

// ── SystemPromptHook ─────────────────────────────────────────────────────────

/// Builds the system prompt of every agent: the built-in rules
/// (`prompts::core`), then the agent's own instructions (its profile's
/// body, which the session set as the agent's prompt), then the app guide
/// and the memory rules: unconditional, since with no pages yet the agent
/// still has to learn it may save the first one (the pages themselves are in
/// a note, `crate::memory_note`). The rules come first and are added here,
/// not in the profile, so no profile can leave them out. A delegated session
/// gets the same text as its sender (it is a copy of it), which keeps the
/// cached prompt prefix shared.
/// The memory rules go with the `memory` tool: a run without it
/// (`tool_registry::Held`) gets none.
pub struct SystemPromptHook;

/// The whole system prompt around the agent's `own` instructions for a run
/// holding `tools`.
fn system_prompt(own: &str, tools: &[String]) -> String {
    let mut prompt = String::new();
    append_block(&mut prompt, prompts::core());
    append_block(&mut prompt, own);
    append_block(&mut prompt, prompts::app_guide());
    if tools.iter().any(|t| t == "memory") {
        append_block(&mut prompt, prompts::memory_protocol());
    }
    prompt
}

#[async_trait]
impl Hook for SystemPromptHook {
    async fn before_agent(&self, _ctx: &RunContext, state: &mut AgentState) {
        state.system_prompt = system_prompt(&state.system_prompt, &state.tool_names);
    }
}

// ── ToolResultOffloadHook ────────────────────────────────────────────────────

pub const DEFAULT_CHAR_THRESHOLD: usize = 40_000;
pub const DEFAULT_PREVIEW_CHARS: usize = 1000;
/// How an offloaded result starts; the saved file's path follows it.
const OFFLOAD_HEADER: &str = "[Tool result offloaded — content saved to session artifacts]\nFile: ";

/// The file an offloaded result's header names.
pub fn offloaded_path(result: &str) -> Option<&str> {
    result.strip_prefix(OFFLOAD_HEADER)?.lines().next().filter(|p| !p.is_empty())
}

pub struct ToolResultOffloadHook {
    pub char_threshold: usize,
    pub preview_chars: usize,
}

impl Default for ToolResultOffloadHook {
    fn default() -> Self {
        Self { char_threshold: DEFAULT_CHAR_THRESHOLD, preview_chars: DEFAULT_PREVIEW_CHARS }
    }
}

#[async_trait]
impl Hook for ToolResultOffloadHook {
    /// A script needs a nested call's whole result, not a file pointer.
    fn wraps_nested_calls(&self) -> bool {
        false
    }
    async fn after_tool(&self, ctx: &RunContext, _meta: &SharedMeta, tc: &ToolCall, _scope: &mut ToolCallScope, result: &mut String) {
        let chars = result.chars().count();
        let name = tc.function.name.as_str();
        if self.char_threshold == 0 || chars <= self.char_threshold || name == "read" || name == "skill" {
            return;
        }
        let dir = appv3_tools::paths::session_artifacts_dir(ctx.session_id.as_deref()).join(".tool_results").join(&ctx.agent_name);
        match self.offload(&dir, name, &tc.id, result) {
            Ok(compact) => {
                tracing::info!(
                    "tool_result_offloaded agent={} tool={} tool_call_id={} chars={} path={}",
                    ctx.agent_name,
                    name,
                    tc.id,
                    chars,
                    offloaded_path(&compact).unwrap_or("")
                );
                *result = compact;
            }
            Err(e) => tracing::warn!("tool_result_offload_write_failed agent={} tool={} tool_call_id={} error={}", ctx.agent_name, name, tc.id, e),
        }
    }
}

impl ToolResultOffloadHook {
    /// `result` as a header and previews, its full text saved under `dir`.
    /// Shell has already saved a cut result's full output, so that file is
    /// the one named and nothing is written.
    fn offload(&self, dir: &Path, name: &str, tc_id: &str, result: &str) -> std::io::Result<String> {
        let chars = result.chars().count();
        let lines = result.matches('\n').count() + 1;
        let (path, size) = match appv3_tools::shell::spill_path(result).filter(|_| name == "shell") {
            Some(spilled) => {
                let bytes = std::fs::metadata(spilled).map(|m| m.len()).unwrap_or(0);
                (spilled.to_string(), format!("{} bytes (full output)", thousands(bytes as usize)))
            }
            None => {
                // A call with no id is named by its text, so two of them never share a file.
                let digest = if tc_id.is_empty() { Sha256::digest(format!("{name}\0{result}").as_bytes()) } else { Sha256::digest(tc_id.as_bytes()) };
                let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
                let dest = dir.join(format!("{hex}.txt"));
                std::fs::create_dir_all(dir).and_then(|_| appv3_core::secret_files::write_secret_file(&dest, result))?;
                (dest.display().to_string(), format!("{} lines · {} chars", thousands(lines), thousands(chars)))
            }
        };
        let p = self.preview_chars;
        let head = head_chars(result, p).trim_end().to_string();
        let tail = if chars > p * 2 { tail_chars(result, p).trim_start().to_string() } else { String::new() };
        let omitted = if !tail.is_empty() { chars - p * 2 } else { chars.saturating_sub(p) };
        let mut compact = format!("{OFFLOAD_HEADER}{path}\nSize: {size}\n\nPreview (first):\n{head}");
        if !tail.is_empty() {
            compact.push_str(&format!("\n… ({} chars omitted)\n\nPreview (last):\n{tail}", thousands(omitted)));
        } else if chars > p {
            compact.push_str(&format!("\n… ({} more chars — use read to load full output)", thousands(omitted)));
        }
        Ok(compact)
    }
}

// ── QueuedMessageInjectionHook ───────────────────────────────────────────────

pub struct QueuedInjectionHook {
    pub session_id: String,
    /// A member's lead, whose lock the member's calls follow.
    pub lead_session_id: Option<String>,
    pub agent_name: String,
    pub pool: DbPool,
    pub support_interrupt: bool,
    /// Switches the turn when a steer carries other model/thinking settings.
    pub switch: Option<SteerSwitch>,
}

/// Builds the provider for a session's `(model, thinking_level, credential)`
/// settings.
pub type ResolveModel = Arc<dyn Fn(Option<&str>, Option<&str>, Option<&str>) -> Result<super::ModelSwitch, String> + Send + Sync>;

/// A session's run settings as its row holds them.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct RunChoice {
    pub model: Option<String>,
    pub thinking_level: Option<String>,
    /// The account the session is pinned to (`chat_sessions.credential_id`).
    pub credential: Option<String>,
}

/// The overrides the turn runs with now, and how to build another provider.
pub struct SteerSwitch {
    pub resolve: ResolveModel,
    pub current: Mutex<RunChoice>,
}

impl QueuedInjectionHook {
    async fn session_choice(&self) -> Option<RunChoice> {
        let norm = |v: Option<String>| v.filter(|s| !s.is_empty());
        match appv3_db::get_session(&self.pool, &self.session_id).await {
            Ok(Some(row)) => {
                // A member's own row holds no lock: it runs on its lead's.
                let credential = norm(crate::session::provider::pinned_credential_of(&self.pool, self.lead_session_id.as_deref(), &row).await);
                Some(RunChoice { model: norm(row.model), thinking_level: norm(row.thinking_level), credential })
            }
            Ok(None) => None,
            Err(e) => {
                tracing::warn!("steer_model_switch_failed session_id={} error={}", self.session_id, e);
                None
            }
        }
    }

    /// Move the turn to `wanted` from its next model call.
    fn switch_to(&self, sw: &SteerSwitch, state: &mut AgentState, wanted: RunChoice) {
        match (sw.resolve)(wanted.model.as_deref(), wanted.thinking_level.as_deref(), wanted.credential.as_deref()) {
            Ok(next) => {
                tracing::info!(
                    "steer_model_switched session_id={} from={} to={} thinking={} credential={}",
                    self.session_id,
                    state.meta_str("effective_model").unwrap_or_default(),
                    next.model_id.as_deref().unwrap_or_default(),
                    next.thinking_level.as_deref().unwrap_or("default"),
                    wanted.credential.as_deref().unwrap_or("auto")
                );
                *sw.current.lock().unwrap() = wanted;
                state.model_switch = Some(next);
            }
            Err(e) => tracing::warn!("steer_model_switch_failed session_id={} error={}", self.session_id, e),
        }
    }

    /// An account picked while the turn runs (the composer saves it on the
    /// session row, no message needed) serves the next model call.
    async fn follow_pin(&self, state: &mut AgentState) {
        let Some(sw) = &self.switch else { return };
        let Some(row) = self.session_choice().await else { return };
        let current = sw.current.lock().unwrap().clone();
        if row.credential == current.credential {
            return;
        }
        // Only the account moves; a model or level change waits for a steer.
        self.switch_to(sw, state, RunChoice { credential: row.credential, ..current });
    }

    /// A steer the user sent (its row records the settings it was sent
    /// with; a member's report records none) moves the turn to the
    /// session's settings, which the send already saved.
    async fn switch_for(&self, state: &mut AgentState, rows: &[&appv3_db::SessionMessage]) {
        let Some(sw) = &self.switch else { return };
        if !rows.iter().any(|r| r.extra_json().is_some_and(|e| e.get("model").is_some())) {
            return;
        }
        let Some(wanted) = self.session_choice().await else { return };
        if *sw.current.lock().unwrap() == wanted {
            return;
        }
        self.switch_to(sw, state, wanted);
    }
}

#[async_trait]
impl Hook for QueuedInjectionHook {
    async fn before_model(&self, _ctx: &RunContext, state: &mut AgentState, _req: &ModelRequest) -> Option<ModelRequest> {
        appv3_db::codec::parse_uuid(&self.session_id)?;
        self.follow_pin(state).await;
        if !self.support_interrupt {
            return None;
        }
        // Rows held until the turn ends stay queued: they start a turn of their own.
        let queued = match crate::snapshot::release_queued_steers(&self.pool, &self.session_id).await {
            Ok(q) if !q.is_empty() => q,
            Ok(_) => return None,
            Err(e) => {
                tracing::warn!("queued_injection_failed error={}", e);
                return None;
            }
        };
        // Every released row, so each steer arrives with its @-mention context.
        state.messages.extend(crate::history::steer_messages(&self.pool, queued.clone()).await);
        state.meta_pop("question_resume");
        // The UI shows only what the user wrote.
        let visible: Vec<&appv3_db::SessionMessage> = queued.iter().filter(|r| !appv3_db::is_attached_row(r)).collect();
        self.switch_for(state, &visible).await;
        // A steer of yours, or a request another agent sent, moves the
        // Dashboard's clock; no turn starts to say so.
        let sent = |r: &appv3_db::SessionMessage| r.extra_json().is_some_and(|e| e.get("sent_from").is_some_and(|v| !v.is_null()));
        if let Some(row) = visible.iter().rev().find(|r| r.is_from_user() || sent(r)) {
            crate::broadcaster::publish_session_activity(&self.session_id, &row.created_at);
        }
        let ids: Vec<String> = visible.iter().map(|r| appv3_db::codec::api_uuid(&r.id)).collect();
        let data: Vec<Value> =
            visible.iter().map(|r| json!({"id": appv3_db::codec::api_uuid(&r.id), "content": r.content.clone().unwrap_or_default(), "extra": r.extra_json()})).collect();
        store().push_event(
            &self.session_id,
            &Envelope::from_parts("queued_turn_start", json!({"type": "queued_turn_start", "agent": self.agent_name, "message_ids": ids, "messages": data})),
            false,
        );
        tracing::info!("queued_messages_injected session_id={} count={}", self.session_id, ids.len());
        Some(ModelRequest { messages: state.messages_for_llm(), system_prompt: _req.system_prompt.clone() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn big(text: &str) -> String {
        text.repeat(DEFAULT_CHAR_THRESHOLD / text.len() + 10)
    }

    fn saved_files(dir: &Path) -> usize {
        std::fs::read_dir(dir).map(|d| d.count()).unwrap_or(0)
    }

    #[test]
    fn an_offloaded_result_names_its_file_and_keeps_the_whole_text_there() {
        let d = tempfile::tempdir().unwrap();
        let result = big("line\n");
        let compact = ToolResultOffloadHook::default().offload(d.path(), "web", "call_1", &result).unwrap();
        let path = offloaded_path(&compact).expect("header names the file");
        assert_eq!(std::fs::read_to_string(path).unwrap(), result);
        assert!(compact.len() < 3 * DEFAULT_PREVIEW_CHARS, "{} chars inline", compact.len());
        assert_eq!(offloaded_path("plain result"), None);
    }

    #[test]
    fn calls_with_no_id_get_a_file_each() {
        let d = tempfile::tempdir().unwrap();
        let hook = ToolResultOffloadHook::default();
        let a = hook.offload(d.path(), "web", "", &big("a")).unwrap();
        let b = hook.offload(d.path(), "web", "", &big("b")).unwrap();
        assert_ne!(offloaded_path(&a), offloaded_path(&b));
        assert_eq!(saved_files(d.path()), 2);
    }

    #[test]
    fn a_cut_shell_result_points_at_the_file_shell_saved() {
        let d = tempfile::tempdir().unwrap();
        let spill = d.path().join("shell.txt");
        std::fs::write(&spill, "full output").unwrap();
        let result = format!("[Failed — exit code 1]\n\n...output truncated — full output saved to {}\n\n{}", spill.display(), big("x"));
        let own = d.path().join("own");
        let compact = ToolResultOffloadHook::default().offload(&own, "shell", "call_1", &result).unwrap();
        assert_eq!(offloaded_path(&compact), Some(spill.to_str().unwrap()));
        assert!(compact.contains("Size: 11 bytes (full output)"), "{compact}");
        assert_eq!(saved_files(&own), 0, "no second, cut copy");
    }

    /// A request taken up in the middle of a turn starts none, so this is all
    /// that tells the Dashboard to read the session's clock again.
    #[tokio::test]
    async fn taking_up_a_queued_message_announces_it_unless_it_is_a_report() {
        let dir = tempfile::tempdir().unwrap();
        let pool = appv3_db::create_pool(dir.path().join("t.db")).await.unwrap();
        let sid = appv3_db::codec::api_uuid(&appv3_db::create_session(&pool, Default::default()).await.unwrap().id);
        let hook = QueuedInjectionHook { session_id: sid.clone(), lead_session_id: None, agent_name: "a".into(), pool: pool.clone(), support_interrupt: true, switch: None };
        let ctx = RunContext { session_id: Some(sid.clone()), run_id: "run".into(), agent_name: "a".into(), workspace: None };
        let mut heard = crate::broadcaster::broadcaster().tap("session_activity");
        for (extra, announced) in [(None, true), (Some(json!({"sent_from": {"session_id": sid}})), true), (Some(json!({"from_agent": "explorer"})), false)] {
            let extra = extra.map(|e| e.as_object().unwrap().clone());
            appv3_db::save_queued_user_message(&pool, &sid, "next", extra.clone()).await.unwrap();
            let mut state = AgentState::new(Vec::new(), String::new());
            hook.before_model(&ctx, &mut state, &ModelRequest { messages: Vec::new(), system_prompt: String::new() }).await.expect("taken up");
            let mine = std::iter::from_fn(|| heard.try_recv().ok()).filter(|e| e["session_id"] == json!(sid)).count();
            assert_eq!(mine, usize::from(announced), "{extra:?}");
        }
    }

    /// The UI links a cited file only when it can find it; a path from the
    /// root is the one form it never has to guess at. The root itself is a
    /// `<workspace>` note, never the prompt.
    #[tokio::test]
    async fn workspace_block_asks_for_file_paths_from_the_root_without_naming_it() {
        let hook = WorkspaceInstructionsHook { has_workspace: true };
        let ctx = RunContext { session_id: None, run_id: "run".into(), agent_name: "test".into(), workspace: None };
        let state = AgentState::new(Vec::new(), String::new());

        let prompt = hook.wrap_system_prompt(&ctx, &state, "Base.".into()).await;

        assert!(prompt.starts_with("Base.\n\n## Workspace\n"), "{prompt}");
        assert!(!prompt.contains("/repo"), "{prompt}");
        assert!(prompt.contains("path from the `<workspace>` root"), "{prompt}");
        assert!(prompt.contains("`:line` or `:start-end`"), "{prompt}");
        assert!(prompt.contains("`web/src/app.ts:42-58`"), "{prompt}");
    }

    /// Neither a project's own nor the global `AGENTS.md` reaches the system
    /// prompt: they are notes in the conversation, so every user shares one
    /// prompt (`tests/global_note.rs`).
    #[tokio::test]
    async fn the_system_prompt_holds_no_project_agents_md() {
        let ws = tempfile::tempdir().unwrap();
        std::fs::write(ws.path().join("AGENTS.md"), "Project rule.").unwrap();
        let hook = WorkspaceInstructionsHook::new(Some(&ws.path().display().to_string()));
        let ctx = RunContext { session_id: None, run_id: "run".into(), agent_name: "test".into(), workspace: None };
        let state = AgentState::new(Vec::new(), String::new());

        let prompt = hook.wrap_system_prompt(&ctx, &state, "Base.".into()).await;

        assert!(prompt.contains("## Workspace\n") && !prompt.contains("Project rule."), "{prompt}");
    }

    #[test]
    fn the_memory_rules_go_with_the_memory_tool() {
        assert!(system_prompt("Own.", &["read".into(), "memory".into()]).contains(prompts::memory_protocol()));
        assert!(!system_prompt("Own.", &["read".into()]).contains(prompts::memory_protocol()));
    }
}
