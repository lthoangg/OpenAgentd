//! Helpers shared by this crate's integration tests. Each test file is its
//! own binary and uses only some of them.
#![allow(dead_code)]

pub mod lead;

use std::path::Path;
use std::time::{Duration, Instant};

/// Whether `row` is a `<current_date>` note (`appv3_agent::date_note`).
pub fn is_date_note(row: &appv3_db::SessionMessage) -> bool {
    row.extra_json().is_some_and(|e| e.get(appv3_db::DATE_NOTE_KEY).is_some())
}

/// Whether `row` is a note every turn's session gets before its first
/// prompt: a `<workspace>` note (`appv3_agent::workspace_note`), which
/// names its folder, or a `<current_date>` note.
pub fn is_context_note(row: &appv3_db::SessionMessage) -> bool {
    is_date_note(row) || row.extra_json().is_some_and(|e| e.get(appv3_db::WORKSPACE_NOTE_KEY).is_some())
}

/// `rows` without their `<workspace>` and `<current_date>` notes, for
/// tests about other rows.
pub fn without_context_notes(mut rows: Vec<appv3_db::SessionMessage>) -> Vec<appv3_db::SessionMessage> {
    rows.retain(|r| !is_context_note(r));
    rows
}

/// A user message's text after a leading `<workspace>` and
/// `<current_date>` note it was merged with (consecutive user messages go
/// out as one).
pub fn after_context_notes(text: &str) -> &str {
    let text = match text.strip_prefix("<workspace>\n") {
        Some(rest) => rest.split_once("</workspace>").map(|(_, after)| after.trim_start()).unwrap_or(text),
        None => text,
    };
    match text.strip_prefix("<current_date>") {
        Some(rest) => rest.split_once("</current_date>").map(|(_, after)| after.trim_start()).unwrap_or(text),
        None => text,
    }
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
    std::fs::write(root.join("config").join("settings.yaml"), "title_generation:\n  enabled: false\n").unwrap();
    appv3_core::settings::install(appv3_core::settings::Settings::from_env());
    appv3_core::runtime_settings::save_agent_settings(&appv3_core::runtime_settings::AgentSettings { model: Some(model.into()), thinking_level: None, ..Default::default() })
        .unwrap();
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
            appv3_providers::ChatMessage::User { content: Some(c), .. } => {
                c.contains("[You are a copy of the agent") || c.contains("[You are a fork of the conversation") || c.contains("[You are a read-only agent")
            }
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
