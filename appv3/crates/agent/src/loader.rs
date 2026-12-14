//! The agent: built from the built-in prompt, every built-in tool, and the
//! model and thinking level of the default agent's profile (`openagentd.md`,
//! `profiles::default`); plus drift detection for that file.

use crate::agent::Agent;
use crate::prompts;
use appv3_core::runtime_settings as rs;
use appv3_core::settings::settings;
use appv3_providers::factory::{build_provider, RetryingProvider, UNCONFIGURED_TOKEN};
use appv3_providers::{Kwargs, LlmProvider, ProviderError};
use appv3_tools::ToolRef;
use serde_json::json;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock, RwLock};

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

fn mtime_ns(path: &Path) -> Option<i128> {
    let m = std::fs::metadata(path).ok()?.modified().ok()?;
    let d = m.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(d.as_nanos() as i128)
}

// ── Drift ────────────────────────────────────────────────────────────────────

pub type ConfigStamp = Vec<(PathBuf, Option<i128>)>;

pub fn stamp_agent_files(default_profile: &Path, mcp_config: &Path) -> ConfigStamp {
    vec![(default_profile.to_path_buf(), mtime_ns(default_profile)), (mcp_config.to_path_buf(), mtime_ns(mcp_config))]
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

/// Build the agent: every built-in tool, and the default agent's model and
/// thinking level. It has no instructions of its own: a session adds its
/// agent profile's (`session_profile::apply`).
/// `default_profile` is the file it reloads from when that changes.
pub fn build_agent(agent_settings: &rs::AgentSettings, factory: &ProviderFactory, default_profile: Option<&Path>) -> Agent {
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
    // Without a model the provider is built for the placeholder, whose calls
    // report that no model is chosen; the agent itself names none.
    let model = agent_settings.model.clone();
    let provider_model = Some(model.clone().unwrap_or_else(|| UNCONFIGURED_TOKEN.to_string()));
    let thinking_level = agent_settings.thinking_level.clone().filter(|s| !s.is_empty());
    let mut kw = Kwargs::new();
    if let Some(tl) = &thinking_level {
        kw.insert("thinking_level".into(), json!(tl));
    }
    let provider: Arc<dyn LlmProvider> = match factory(provider_model.as_deref(), kw.clone()) {
        Ok(p) => p,
        Err(e) => {
            // Normal at startup: a plugin's provider registers after the agent
            // loads. The agent retries on each call, so it recovers by itself
            // (`provider_build_recovered`), and a provider that stays missing
            // fails the first call with an error the user sees.
            tracing::info!("agent_provider_pending agent={} model={:?} error={}", AGENT_NAME, provider_model, e);
            // Retry on each call so a re-login or a new key works without a restart.
            let (factory, retry_model) = (factory.clone(), provider_model.clone());
            let builder = Arc::new(move || factory(retry_model.as_deref(), kw.clone()));
            Arc::new(RetryingProvider::new(builder, appv3_providers::factory::unconfigured_message(Some(AGENT_NAME))))
        }
    };
    let mut agent = Agent::new(provider, AGENT_NAME, "", tools, model);
    agent.description = Some(prompts::coding_description().to_string());
    agent.thinking_level = thinking_level;
    agent.mcp_servers = mcp_names;
    if let Some(sp) = default_profile {
        agent.source_path = Some(sp.to_path_buf());
        agent.config_stamp = stamp_agent_files(sp, &settings().mcp_config_path());
    }
    agent
}

/// Load the agent with the model of the default profile at `default_profile`
/// (`openagentd.md`); without one it waits for a model.
pub fn rebuild_agent_from_disk(default_profile: &Path, factory: &ProviderFactory) -> Result<Agent, String> {
    let agent_settings = crate::profiles::default::settings_of(default_profile);
    Ok(build_agent(&agent_settings, factory, Some(default_profile)))
}

/// [`rebuild_agent_from_disk`] from the global `openagentd.md`.
pub fn load_agent(factory: &ProviderFactory) -> Result<Agent, String> {
    let agent = rebuild_agent_from_disk(&crate::profiles::default::default_file(&crate::profiles::global_dir()), factory)?;
    tracing::info!("agent_loaded name={} model={:?}", agent.name, agent.model_id);
    Ok(agent)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mock_factory() -> ProviderFactory {
        Arc::new(|_, _| Ok(Arc::new(appv3_providers::mock::MockProvider::new(vec![])) as Arc<dyn LlmProvider>))
    }

    /// A default profile file with `header` lines.
    fn profile_file(dir: &Path, header: &str) -> PathBuf {
        let p = dir.join("openagentd.md");
        std::fs::write(&p, format!("---\nname: openagentd\ndescription: The default agent.\n{header}---\nBody.\n")).unwrap();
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

    /// The agent holds every built-in tool and no instructions; the default
    /// profile gives only its model and thinking level.
    #[test]
    fn the_agent_is_built_with_every_tool_and_no_instructions() {
        let d = tempfile::tempdir().unwrap();
        let p = profile_file(d.path(), "model: openai:gpt-5\nthinking_level: high\n");
        let agent = rebuild_agent_from_disk(&p, &mock_factory()).unwrap();
        assert_eq!(agent.name, "code");
        assert_eq!(agent.system_prompt, "");
        assert_eq!(agent.description.as_deref(), Some(prompts::coding_description()));
        assert_eq!(agent.model_id.as_deref(), Some("openai:gpt-5"));
        assert_eq!(agent.thinking_level.as_deref(), Some("high"));
        assert_eq!(agent.source_path.as_deref(), Some(p.as_path()), "an edit of the file reloads it");
        let names = agent.tools.names();
        for want in crate::tool_registry::own_tool_names() {
            assert!(names.iter().any(|n| n == want), "{want} missing from {names:?}");
        }
    }

    /// With no model chosen (no file, or one without a model) the agent
    /// still loads and names no model; its provider reports "no model
    /// configured" on a turn.
    #[test]
    fn without_a_default_model_the_agent_waits_for_one() {
        let d = tempfile::tempdir().unwrap();
        for p in [d.path().join("missing.md"), profile_file(d.path(), "")] {
            let agent = rebuild_agent_from_disk(&p, &mock_factory()).unwrap();
            assert_eq!((agent.model_id.as_deref(), agent.thinking_level.as_deref()), (None, None), "{}", p.display());
        }
    }

    #[tokio::test]
    async fn provider_that_failed_to_build_recovers_after_login() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        let d = tempfile::tempdir().unwrap();
        let p = profile_file(d.path(), "model: oauth-plugin:some-model\n");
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
