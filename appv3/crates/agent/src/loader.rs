//! The agent: built from the built-in prompt, every built-in tool, and the
//! model and thinking level in `settings.yaml` (`agent:`); plus drift
//! detection for that file and the one-time move from `agents/code.md`.

use crate::agent::Agent;
use crate::prompts;
use appv3_core::runtime_settings as rs;
use appv3_core::settings::settings;
use appv3_providers::factory::{build_provider, RetryingProvider, UNCONFIGURED_TOKEN};
use appv3_providers::{Kwargs, LlmProvider, ProviderError};
use appv3_tools::ToolRef;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};

pub const DEFAULT_NEW_USER_MODEL: &str = UNCONFIGURED_TOKEN;

/// Provider factory (`ProviderFactory`): `(model, model_kwargs)`.
pub type ProviderFactory = Arc<dyn Fn(Option<&str>, Kwargs) -> Result<Arc<dyn LlmProvider>, ProviderError> + Send + Sync>;

pub fn default_provider_factory() -> ProviderFactory {
    Arc::new(build_provider)
}

// ── MCP bridge ───────────────────────────────────────────────────────────────

/// Globally configured MCP servers, installed by the MCP crate.
pub trait McpSource: Send + Sync {
    fn server_names(&self) -> Vec<String>;
    fn tools_for_server(&self, name: &str) -> Vec<ToolRef>;
    /// The `mcp` tool the lead uses to search and call every server's tools.
    fn hub_tool(&self) -> ToolRef;
}

fn mcp_slot() -> &'static RwLock<Option<Arc<dyn McpSource>>> {
    static S: OnceLock<RwLock<Option<Arc<dyn McpSource>>>> = OnceLock::new();
    S.get_or_init(|| RwLock::new(None))
}

pub fn set_mcp_source(src: Arc<dyn McpSource>) {
    *mcp_slot().write().unwrap() = Some(src);
}

pub fn mcp_source() -> Option<Arc<dyn McpSource>> {
    mcp_slot().read().unwrap().clone()
}

// ── Agent settings ───────────────────────────────────────────────────────────

/// The one agent's name in events, sessions and the database. A `team` call
/// starts a copy of it.
pub const AGENT_NAME: &str = "code";

fn fm_regex() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r"(?s)\A\s*---\r?\n(.*?)\r?\n---\r?\n?").unwrap())
}

/// Split `(frontmatter, body, frontmatter range)`.
pub fn split_frontmatter(text: &str) -> Option<(String, String, std::ops::Range<usize>)> {
    let c = fm_regex().captures(text)?;
    let m1 = c.get(1).unwrap();
    Some((m1.as_str().to_string(), text[c.get(0).unwrap().end()..].to_string(), m1.range()))
}

/// Models that mean "not chosen yet": the placeholder and the free OpenCode
/// models older installs seeded. Only these are ever replaced automatically.
const UNCONFIGURED_MODELS: [&str; 4] = [DEFAULT_NEW_USER_MODEL, "__PROVIDER_MODEL__", "opencode:big-pickle", "opencode:deepseek-v4-flash-free"];

/// Whether `model` still waits to be chosen (unset or a placeholder).
pub fn is_unconfigured_model(model: Option<&str>) -> bool {
    model.is_none_or(|m| m.trim().is_empty() || UNCONFIGURED_MODELS.contains(&m.trim()))
}

/// Whether the agent still waits for a model (see [`UNCONFIGURED_MODELS`]).
pub fn has_unconfigured_agent_model(settings_path: &Path) -> bool {
    rs::agent_settings_from(settings_path).map(|a| is_unconfigured_model(a.model.as_deref())).unwrap_or(false)
}

/// Set `provider_model` as the agent's model when it has none chosen yet.
/// A model the user picked is never touched. Returns whether it changed.
pub fn configure_unconfigured_agent_model(settings_path: &Path, provider_model: &str) -> bool {
    let Ok(mut agent) = rs::agent_settings_from(settings_path) else { return false };
    if !is_unconfigured_model(agent.model.as_deref()) || agent.model.as_deref() == Some(provider_model) {
        return false;
    }
    agent.model = Some(provider_model.to_string());
    match rs::save_agent_settings_to(settings_path, &agent) {
        Ok(()) => true,
        Err(e) => {
            tracing::warn!("agent_model_save_failed error={}", e);
            false
        }
    }
}

/// Move the model and thinking level of the former agent file
/// (`<agents_dir>/code.md`) into `settings.yaml`, once: only while the file
/// has no `agent:` block. The old file stays where it is. A custom prompt or
/// `tools:` list in it no longer applies, which is logged. Returns whether
/// an `agent:` block was written.
pub fn migrate_legacy_agent_file(agents_dir: &Path, settings_path: &Path) -> anyhow::Result<bool> {
    let file = agents_dir.join("code.md");
    if !file.is_file() || rs::load_runtime_settings_from(settings_path)?.agent.is_some() {
        return Ok(false);
    }
    let text = std::fs::read_to_string(&file)?;
    let Some((block, body, _)) = split_frontmatter(&text) else {
        tracing::warn!("legacy_agent_file_unreadable path={} error=no frontmatter", file.display());
        return Ok(false);
    };
    let meta = match appv3_core::pyyaml::safe_load(&block) {
        Ok(Value::Object(m)) => m,
        _ => {
            tracing::warn!("legacy_agent_file_unreadable path={} error=frontmatter is not a mapping", file.display());
            return Ok(false);
        }
    };
    let text_of = |k: &str| meta.get(k).and_then(Value::as_str).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let model = text_of("model").filter(|m| !is_unconfigured_model(Some(m)));
    let agent = rs::AgentSettings { thinking_level: model.as_ref().and(text_of("thinking_level")), model, ..Default::default() };
    rs::save_agent_settings_to(settings_path, &agent)?;
    let listed_tools = meta.get("tools").and_then(Value::as_array).is_some_and(|a| !a.is_empty());
    if !body.trim().is_empty() || listed_tools {
        tracing::warn!("agent_file_overrides_dropped path={} prompt={} tools={}", file.display(), !body.trim().is_empty(), listed_tools);
    }
    tracing::info!("legacy_agent_file_migrated path={} model={:?} thinking_level={:?}", file.display(), agent.model, agent.thinking_level);
    Ok(true)
}

fn mtime_ns(path: &Path) -> Option<i128> {
    let m = std::fs::metadata(path).ok()?.modified().ok()?;
    let d = m.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(d.as_nanos() as i128)
}

// ── Drift ────────────────────────────────────────────────────────────────────

pub type ConfigStamp = Vec<(PathBuf, Option<i128>)>;

pub fn stamp_agent_files(settings_path: &Path, mcp_config: &Path) -> ConfigStamp {
    vec![(settings_path.to_path_buf(), mtime_ns(settings_path)), (mcp_config.to_path_buf(), mtime_ns(mcp_config))]
}

pub fn detect_drift(stamp: &ConfigStamp) -> Vec<PathBuf> {
    stamp.iter().filter(|(p, rec)| mtime_ns(p) != *rec).map(|(p, _)| p.clone()).collect()
}

// ── Build ────────────────────────────────────────────────────────────────────

/// Every built-in tool the agent holds, by name (`tool_registry::TOOLS`).
/// MCP tools are reached through the `mcp` tool, which `build_agent` adds.
pub fn default_tool_registry() -> HashMap<String, ToolRef> {
    crate::tool_registry::agent_tools().map(|(n, t)| (n.to_string(), t)).collect()
}

/// Build the agent: the built-in prompt (`data/agentd.md`), every built-in
/// tool, and the model and thinking level from `settings.yaml`.
/// `settings_path` is the file it reloads from when that changes.
pub fn build_agent(agent_settings: &rs::AgentSettings, factory: &ProviderFactory, settings_path: Option<&Path>) -> Agent {
    let mut tools: Vec<ToolRef> = crate::tool_registry::agent_tools().map(|(_, t)| t).collect();
    let mut mcp_names = vec![];
    if let Some(mcp) = mcp_source() {
        for s in mcp.server_names() {
            if !mcp_names.contains(&s) {
                mcp_names.push(s);
            }
        }
        // One `mcp` tool for every server: it resolves the live servers on
        // each call, so a server still starting now is usable once ready.
        // Listed even with no server, so the agent can add one from chat and
        // the tools block does not change when the first server is added.
        tools.push(mcp.hub_tool());
    }
    let model = Some(agent_settings.model.clone().unwrap_or_else(|| UNCONFIGURED_TOKEN.to_string()));
    let thinking_level = agent_settings.thinking_level.clone().filter(|s| !s.is_empty());
    let mut kw = Kwargs::new();
    if let Some(tl) = &thinking_level {
        kw.insert("thinking_level".into(), json!(tl));
    }
    let provider: Arc<dyn LlmProvider> = match factory(model.as_deref(), kw.clone()) {
        Ok(p) => p,
        Err(e) => {
            // Normal at startup: a plugin's provider registers after the agent
            // loads. The agent retries on each call, so it recovers by itself
            // (`provider_build_recovered`), and a provider that stays missing
            // fails the first call with an error the user sees.
            tracing::info!("agent_provider_pending agent={} model={:?} error={}", AGENT_NAME, model, e);
            // Retry on each call so a re-login or a new key works without a restart.
            let (factory, retry_model) = (factory.clone(), model.clone());
            let builder = Arc::new(move || factory(retry_model.as_deref(), kw.clone()));
            Arc::new(RetryingProvider::new(builder, appv3_providers::factory::unconfigured_message(Some(AGENT_NAME))))
        }
    };
    let mut agent = Agent::new(provider, AGENT_NAME, prompts::coding_prompt(), tools, model);
    agent.description = Some(prompts::coding_description().to_string());
    agent.thinking_level = thinking_level;
    agent.mcp_servers = mcp_names;
    if let Some(sp) = settings_path {
        agent.source_path = Some(sp.to_path_buf());
        agent.config_stamp = stamp_agent_files(sp, &settings().mcp_config_path());
    }
    agent
}

/// Load the agent from `settings_path` (`settings.yaml`); an unreadable file
/// is an error.
pub fn rebuild_agent_from_disk(settings_path: &Path, factory: &ProviderFactory) -> Result<Agent, String> {
    let agent_settings = rs::agent_settings_from(settings_path).map_err(|e| e.to_string())?;
    let agent = build_agent(&agent_settings, factory, Some(settings_path));
    Ok(agent)
}

/// [`rebuild_agent_from_disk`] from the process's `settings.yaml`.
pub fn load_agent(factory: &ProviderFactory) -> Result<Agent, String> {
    let agent = rebuild_agent_from_disk(&settings().runtime_settings_path(), factory)?;
    tracing::info!("agent_loaded name={} model={:?}", agent.name, agent.model_id);
    Ok(agent)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_factory() -> ProviderFactory {
        Arc::new(|_, _| Ok(Arc::new(appv3_providers::mock::MockProvider::new(vec![])) as Arc<dyn LlmProvider>))
    }

    fn settings_file(dir: &Path, text: &str) -> PathBuf {
        let p = dir.join("settings.yaml");
        std::fs::write(&p, text).unwrap();
        p
    }

    #[test]
    fn split_frontmatter_matches_v2_regex() {
        let oracle = regex::Regex::new(r"(?s)\A\s*---\r?\n(.*?)\r?\n---\r?\n?(.*)").unwrap();
        let big = format!("---\nname: a\n---\n{}", "body\n".repeat(50_000));
        for text in crate::skills::frontmatter::tests::FRONTMATTER_CASES.iter().copied().chain([big.as_str()]) {
            let want = oracle.captures(text).map(|c| (c[1].to_string(), c[2].to_string(), c.get(1).unwrap().range()));
            assert_eq!(split_frontmatter(text), want, "{text:?}");
        }
    }

    /// The agent runs on the built-in prompt with every built-in tool; the
    /// settings file gives only its model and thinking level.
    #[test]
    fn the_agent_is_built_from_the_built_in_prompt_and_every_tool() {
        let d = tempfile::tempdir().unwrap();
        let p = settings_file(d.path(), "agent:\n  model: openai:gpt-5\n  thinking_level: high\n");
        let agent = rebuild_agent_from_disk(&p, &mock_factory()).unwrap();
        assert_eq!(agent.name, "code");
        assert_eq!(agent.system_prompt, prompts::coding_prompt());
        assert_eq!(agent.description.as_deref(), Some(prompts::coding_description()));
        assert_eq!(agent.model_id.as_deref(), Some("openai:gpt-5"));
        assert_eq!(agent.thinking_level.as_deref(), Some("high"));
        let names = agent.tools.names();
        for want in crate::tool_registry::own_tool_names() {
            assert!(names.iter().any(|n| n == want), "{want} missing from {names:?}");
        }
    }

    /// With no model chosen the agent still loads, on the placeholder that
    /// makes a turn report "no model configured".
    #[test]
    fn a_fresh_settings_file_loads_an_agent_waiting_for_a_model() {
        let d = tempfile::tempdir().unwrap();
        let p = settings_file(d.path(), "title_generation:\n  enabled: true\n");
        let agent = rebuild_agent_from_disk(&p, &mock_factory()).unwrap();
        assert_eq!(agent.model_id.as_deref(), Some(UNCONFIGURED_TOKEN));
        assert_eq!(agent.thinking_level, None);
        assert!(has_unconfigured_agent_model(&p));
    }

    #[test]
    fn choosing_a_model_fills_only_an_unset_one() {
        let d = tempfile::tempdir().unwrap();
        let p = settings_file(d.path(), "goals:\n  max_turns: 20\n");
        assert!(configure_unconfigured_agent_model(&p, "openai:gpt-5"));
        assert!(!has_unconfigured_agent_model(&p));
        assert!(!configure_unconfigured_agent_model(&p, "anthropic:claude"), "a chosen model is kept");
        assert_eq!(rs::agent_settings_from(&p).unwrap().model.as_deref(), Some("openai:gpt-5"));
        assert_eq!(rs::load_runtime_settings_from(&p).unwrap().goals.max_turns(), 20, "the rest of the file is kept");
        std::fs::write(&p, "agent:\n  model: opencode:big-pickle\n").unwrap();
        assert!(configure_unconfigured_agent_model(&p, "openai:gpt-5"), "an old free placeholder counts as unset");
    }

    /// An older install keeps its model and thinking level; the file stays.
    #[test]
    fn the_former_agent_file_moves_its_model_into_settings_once() {
        let d = tempfile::tempdir().unwrap();
        let agents = d.path().join("agents");
        std::fs::create_dir_all(&agents).unwrap();
        let old = "---\nname: code\nmodel: openai:gpt-5\nthinking_level: high\ntools: [read, browser]\n---\n\nMy prompt.\n";
        std::fs::write(agents.join("code.md"), old).unwrap();
        let p = settings_file(d.path(), "goals:\n  max_turns: 20\n");

        assert!(migrate_legacy_agent_file(&agents, &p).unwrap());

        let a = rs::agent_settings_from(&p).unwrap();
        assert_eq!((a.model.as_deref(), a.thinking_level.as_deref()), (Some("openai:gpt-5"), Some("high")));
        assert_eq!(std::fs::read_to_string(agents.join("code.md")).unwrap(), old, "the old file is left alone");
        rs::save_agent_settings_to(&p, &rs::AgentSettings { model: Some("anthropic:claude".into()), thinking_level: None, ..Default::default() }).unwrap();
        assert!(!migrate_legacy_agent_file(&agents, &p).unwrap(), "runs only while settings.yaml has no agent block");
        assert_eq!(rs::agent_settings_from(&p).unwrap().model.as_deref(), Some("anthropic:claude"));
    }

    #[test]
    fn a_placeholder_model_in_the_former_file_is_not_carried_over() {
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("code.md"), "---\nname: code\nmodel: __PROVIDER_MODEL__\nthinking_level: high\n---\n").unwrap();
        let p = settings_file(d.path(), "");
        assert!(migrate_legacy_agent_file(d.path(), &p).unwrap());
        assert_eq!(rs::agent_settings_from(&p).unwrap(), rs::AgentSettings::default());
        assert!(rs::load_runtime_settings_from(&p).unwrap().agent.is_some(), "the block is written, so it runs once");
        assert!(!migrate_legacy_agent_file(&d.path().join("missing"), &p).unwrap(), "no former file, nothing to move");
    }

    #[tokio::test]
    async fn provider_that_failed_to_build_recovers_after_login() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        let d = tempfile::tempdir().unwrap();
        let p = settings_file(d.path(), "agent:\n  model: oauth-plugin:some-model\n");
        let logged_in = Arc::new(AtomicBool::new(false));
        let builds = Arc::new(AtomicUsize::new(0));
        let factory: ProviderFactory = {
            let (logged_in, builds) = (logged_in.clone(), builds.clone());
            Arc::new(move |_, _| {
                builds.fetch_add(1, Ordering::SeqCst);
                if logged_in.load(Ordering::SeqCst) {
                    Ok(Arc::new(appv3_providers::mock::MockProvider::new(vec![])) as Arc<dyn LlmProvider>)
                } else {
                    Err(ProviderError::Auth("OAuth token refresh failed 400: invalid_grant".into()))
                }
            })
        };
        let agent = rebuild_agent_from_disk(&p, &factory).unwrap();
        let e = agent.provider.stream(&[], None, &Kwargs::new()).await.err().unwrap();
        assert!(matches!(&e, ProviderError::Unconfigured(m) if m.contains("invalid_grant")), "{e:?}");

        logged_in.store(true, Ordering::SeqCst);
        assert!(agent.provider.stream(&[], None, &Kwargs::new()).await.is_ok());
        assert_eq!(agent.provider.model(), "mock");
        let after_recovery = builds.load(Ordering::SeqCst);
        assert!(agent.provider.chat(&[], None, &Kwargs::new()).await.is_ok());
        assert_eq!(builds.load(Ordering::SeqCst), after_recovery, "a recovered provider is reused, not rebuilt per call");
    }
}
