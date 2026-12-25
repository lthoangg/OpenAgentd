//! Helpers shared by this crate's integration tests. Each test file is its
//! own binary and uses only some of them.
#![allow(dead_code)]

pub mod lead;

use std::path::Path;
use std::time::{Duration, Instant};

/// Whether `row` is a note every session gets before its first prompt: a
/// `<workspace>` note (`appv3_agent::workspace_note`), which names its
/// folder, a `<workspace_files>` note, an `<available_skills>` note, a
/// `<current_date>` note or an `<attribution>` note.
pub fn is_context_note(row: &appv3_db::SessionMessage) -> bool {
    row.extra_json().is_some_and(|e| {
        [appv3_db::WORKSPACE_NOTE_KEY, appv3_db::WORKSPACE_FILES_KEY, appv3_db::SKILLS_NOTE_KEY, appv3_db::DATE_NOTE_KEY, appv3_db::ATTRIBUTION_NOTE_KEY]
            .iter()
            .any(|k| e.get(*k).is_some())
    })
}

/// `rows` without their context notes ([`is_context_note`]), for tests
/// about other rows.
pub fn without_context_notes(mut rows: Vec<appv3_db::SessionMessage>) -> Vec<appv3_db::SessionMessage> {
    rows.retain(|r| !is_context_note(r));
    rows
}

/// A user message's text after the leading context notes it was merged
/// with (consecutive user messages go out as one).
pub fn after_context_notes(mut text: &str) -> &str {
    for tag in ["workspace", "workspace_files", "available_skills", "current_date", "attribution"] {
        if let Some(rest) = text.strip_prefix(&format!("<{tag}>")) {
            text = rest.split_once(&format!("</{tag}>")).map(|(_, after)| after.trim_start()).unwrap_or(text);
        }
    }
    text
}

/// A shell command that waits until `file` exists, then prints `then`. The
/// shell tool runs PowerShell on Windows, where the POSIX loop is a syntax
/// error that ends at once, so the command differs there.
pub fn wait_for_file(file: &Path, then: &str) -> String {
    if cfg!(windows) {
        format!("while (-not (Test-Path '{}')) {{ Start-Sleep -Milliseconds 50 }}; '{then}'", file.display())
    } else {
        format!("while [ ! -f '{}' ]; do sleep 0.05; done; echo {then}", file.display())
    }
}

/// Point every settings root and `HOME` at `root`, with title generation
/// off and the agent on the mock model. Settings are
/// process-wide, so call it once per test binary.
pub fn setup_roots(root: &std::path::Path) {
    setup_roots_on(root, "mock:mock");
}

/// [`setup_roots`] with the agent on `model`.
pub fn setup_roots_on(root: &std::path::Path, model: &str) {
    setup_roots_with(root, model, "");
}

/// [`setup_roots_on`] with `extra` appended to the `settings.yaml` it
/// writes, after the title-generation switch-off. Root directories a test
/// adds beyond the five below (e.g. `OPENAGENTD_WORKTREES_DIR`) are set by
/// the caller before this, so the installed settings see them.
pub fn setup_roots_with(root: &std::path::Path, model: &str, extra: &str) {
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
    ] {
        std::env::set_var(k, root.join(d));
    }
    std::env::set_var("HOME", root.join("home"));
    std::env::set_var("USERPROFILE", root.join("home"));
    std::env::remove_var("CHAT_WORKSPACE_DIR");
    std::env::set_var("OPENAGENTD_SHELL_SNAPSHOT", "false");
    std::fs::create_dir_all(root.join("home")).unwrap();
    std::fs::create_dir_all(root.join("config")).unwrap();
    std::fs::write(root.join("config").join("settings.yaml"), format!("title_generation:\n  enabled: false\n{extra}")).unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    set_default_model(model);
}

/// Give the default agent `model`: an `openagentd.md` with that model and
/// no instructions, in the installed settings' agents folder.
pub fn set_default_model(model: &str) {
    let dir = &appv3_core::settings().agents_dir;
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(dir.join("openagentd.md"), format!("---\nname: openagentd\ndescription: The default agent.\nmodel: {model}\n---\n")).unwrap();
}

/// Incompressible bytes, so pack sizes follow file sizes.
pub fn noise(len: usize, seed: u64) -> Vec<u8> {
    let mut x = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
    (0..len)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            (x >> 24) as u8
        })
        .collect()
}

/// How long a test waits for something the runtime does in the background.
/// Far longer than it takes, so a loaded machine does not fail the test.
const LIMIT: Duration = Duration::from_secs(20);
const POLL: Duration = Duration::from_millis(20);

/// Returns once `done` is true; panics, naming `what`, if that takes 20 s.
/// Use it instead of sleeping for a time the work is expected to fit in.
pub async fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + LIMIT;
    while !done() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(POLL).await;
    }
}

/// [`wait_until`] for a condition that has to await (a database read).
pub async fn wait_until_async(what: &str, mut done: impl AsyncFnMut() -> bool) {
    let deadline = Instant::now() + LIMIT;
    while !done().await {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        tokio::time::sleep(POLL).await;
    }
}

/// A provider that answers a delegated session (a copy of its sender, which
/// runs the sender's model) from `copy`, and every other session from
/// `lead`. A delegated session is the one whose history holds a request
/// that started it (`sent_from.start`, rendered as "[You are a copy ..." or
/// "[You are a fork ..."), so tests need not know its id. The header may
/// follow a note in the same message, so it is looked for anywhere in a
/// user message.
pub struct CopyRouter {
    pub lead: std::sync::Arc<dyn appv3_providers::LlmProvider>,
    pub copy: std::sync::Arc<dyn appv3_providers::LlmProvider>,
}

impl CopyRouter {
    pub fn is_copy(messages: &[appv3_providers::ChatMessage]) -> bool {
        messages.iter().any(|m| match m {
            appv3_providers::ChatMessage::User { content: Some(c), .. } => c.contains("[You are a copy of the agent") || c.contains("[You are a fork of the conversation"),
            _ => false,
        })
    }
    fn pick(&self, messages: &[appv3_providers::ChatMessage]) -> &dyn appv3_providers::LlmProvider {
        if Self::is_copy(messages) {
            self.copy.as_ref()
        } else {
            self.lead.as_ref()
        }
    }
    /// A factory that hands this router out for every model.
    pub fn factory<L: appv3_providers::LlmProvider + 'static, C: appv3_providers::LlmProvider + 'static>(
        lead: std::sync::Arc<L>,
        copy: std::sync::Arc<C>,
    ) -> appv3_agent::loader::ProviderFactory {
        let router: std::sync::Arc<dyn appv3_providers::LlmProvider> = std::sync::Arc::new(CopyRouter { lead, copy });
        std::sync::Arc::new(move |_, _| Ok(router.clone()))
    }
}

#[async_trait::async_trait]
impl appv3_providers::LlmProvider for CopyRouter {
    fn model(&self) -> &str {
        "mock"
    }
    fn provider_name(&self) -> Option<&str> {
        Some("mock")
    }
    fn base_kwargs(&self) -> &appv3_providers::Kwargs {
        self.lead.base_kwargs()
    }
    async fn chat(
        &self,
        messages: &[appv3_providers::ChatMessage],
        tools: Option<&[appv3_providers::ToolSpec]>,
        kwargs: &appv3_providers::Kwargs,
    ) -> appv3_providers::ProviderResult<appv3_providers::AssistantMessage> {
        self.pick(messages).chat(messages, tools, kwargs).await
    }
    async fn stream(
        &self,
        messages: &[appv3_providers::ChatMessage],
        tools: Option<&[appv3_providers::ToolSpec]>,
        kwargs: &appv3_providers::Kwargs,
    ) -> appv3_providers::ProviderResult<appv3_providers::ChunkStream> {
        self.pick(messages).stream(messages, tools, kwargs).await
    }
}
