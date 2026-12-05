//! Agent configuration loader and config-drift detection.

use crate::agent::Agent;
use crate::prompts;
use appv3_core::settings::settings;
use appv3_providers::factory::{build_provider, RetryingProvider, UNCONFIGURED_TOKEN};
use appv3_providers::{Kwargs, LlmProvider, ProviderError};
use appv3_tools::ToolRef;
use serde_json::{json, Map, Value};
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

// ── AgentConfig ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct AgentConfig {
    pub name: String,
    pub description: Option<String>,
    pub system_prompt: String,
    pub tools: Vec<String>,
    pub model: Option<String>,
    pub thinking_level: Option<String>,
}

fn fm_regex() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    // v2's frontmatter regex without its always-matching `(.*)` body group; the
    // body is the rest of the text (see `skills::split_frontmatter`).
    RE.get_or_init(|| regex::Regex::new(r"(?s)\A\s*---\r?\n(.*?)\r?\n---\r?\n?").unwrap())
}

/// Split `(frontmatter, body)` the way v2 did.
pub fn split_frontmatter(text: &str) -> Option<(String, String, std::ops::Range<usize>)> {
    let c = fm_regex().captures(text)?;
    let m1 = c.get(1).unwrap();
    Some((m1.as_str().to_string(), text[c.get(0).unwrap().end()..].to_string(), m1.range()))
}

type Errs = Vec<(String, String)>;

fn str_list(v: Option<&Value>, field: &str, errs: &mut Errs) -> Vec<String> {
    match v {
        None => vec![],
        Some(Value::Array(a)) => a
            .iter()
            .enumerate()
            .filter_map(|(i, x)| match x {
                Value::String(s) => Some(s.clone()),
                _ => {
                    errs.push((format!("{field}.{i}"), "Input should be a valid string".into()));
                    None
                }
            })
            .collect(),
        _ => {
            errs.push((field.into(), "Input should be a valid list".into()));
            vec![]
        }
    }
}

fn opt_string(v: Option<&Value>, field: &str, errs: &mut Errs) -> Option<String> {
    match v {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(_) => {
            errs.push((field.into(), "Input should be a valid string".into()));
            None
        }
    }
}

/// `AgentConfig.model_validate(raw_meta)`.
pub fn config_from_meta(meta: &Map<String, Value>) -> Result<AgentConfig, String> {
    config_from_meta_errors(meta).map_err(|errs| {
        let body: Vec<String> = errs.iter().map(|(l, m)| if l.is_empty() { format!("  {m}") } else { format!("{l}\n  {m}") }).collect();
        format!("{} validation error{} for AgentConfig\n{}", errs.len(), if errs.len() == 1 { "" } else { "s" }, body.join("\n"))
    })
}

/// `AgentConfig.model_validate` returning pydantic `(loc, msg)` error pairs
/// (the error detail joins the msgs with `"; "`).
pub fn config_from_meta_errors(meta: &Map<String, Value>) -> Result<AgentConfig, Vec<(String, String)>> {
    let mut errs = Vec::new();
    let name = match meta.get("name") {
        Some(Value::String(s)) => s.clone(),
        Some(v) => {
            errs.push(("name".into(), "Input should be a valid string".into()));
            crate::pystr::py_str(v)
        }
        None => {
            errs.push(("name".into(), "Field required".into()));
            String::new()
        }
    };
    // `role:` from earlier releases is ignored.
    let system_prompt = match meta.get("system_prompt") {
        None => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(_) => {
            errs.push(("system_prompt".into(), "Input should be a valid string".into()));
            String::new()
        }
    };
    let cfg = AgentConfig {
        name,
        description: opt_string(meta.get("description"), "description", &mut errs),
        system_prompt,
        tools: str_list(meta.get("tools"), "tools", &mut errs),
        model: opt_string(meta.get("model"), "model", &mut errs),
        thinking_level: opt_string(meta.get("thinking_level"), "thinking_level", &mut errs),
    };
    if !errs.is_empty() {
        return Err(errs);
    }
    if let Some(m) = &cfg.model {
        if !m.is_empty() && m != UNCONFIGURED_TOKEN && !m.contains(':') {
            return Err(vec![(
                String::new(),
                format!("Value error, Agent '{}': invalid model '{}' (expected format: 'provider:model', e.g. 'googlegenai:gemini-3.1-flash')", cfg.name, m),
            )]);
        }
    }
    Ok(cfg)
}

impl AgentConfig {
    /// `model_dump(exclude_none=True)` (field order of the pydantic model).
    pub fn dump_exclude_none(&self) -> Value {
        let mut m = Map::new();
        m.insert("name".into(), json!(self.name));
        if let Some(d) = &self.description {
            m.insert("description".into(), json!(d));
        }
        m.insert("system_prompt".into(), json!(self.system_prompt));
        m.insert("tools".into(), json!(self.tools));
        if let Some(v) = &self.model {
            m.insert("model".into(), json!(v));
        }
        if let Some(v) = &self.thinking_level {
            m.insert("thinking_level".into(), json!(v));
        }
        Value::Object(m)
    }
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

/// Parse raw frontmatter as a mapping (errors use v2 texts).
pub fn parse_meta(path: &Path, text: &str) -> Result<(Map<String, Value>, String), String> {
    let Some((block, body, _)) = split_frontmatter(text) else {
        return Err(format!("Agent file '{}' is missing frontmatter block (---\\n...\\n---)", file_name(path)));
    };
    match appv3_core::pyyaml::safe_load(&block).map_err(|e| e.to_string())? {
        Value::Object(m) => Ok((m, body)),
        _ => Err(format!("Agent file '{}' frontmatter must be a YAML mapping", file_name(path))),
    }
}

/// `parse_agent_md`.
pub fn parse_agent_md(path: &Path) -> Result<AgentConfig, String> {
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let (mut meta, body) = parse_meta(path, &text)?;
    let blank = match meta.get("name") {
        None => true,
        Some(v) => crate::pystr::py_str(v).trim().is_empty(),
    };
    if blank {
        let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
        meta.insert("name".into(), json!(stem));
    }
    let mut cfg = config_from_meta(&meta)?;
    cfg.system_prompt = body.trim().to_string();
    Ok(cfg)
}

/// `validate_canonical_code_profile`.
pub fn validate_canonical_code_profile(path: &Path) -> Result<AgentConfig, String> {
    let cfg = parse_agent_md(path)?;
    let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let explicit = parse_meta(path, &text).ok().and_then(|(m, _)| m.get("name").cloned());
    if explicit != Some(json!("code")) || cfg.name != "code" {
        return Err("Canonical agent profile 'code.md' must declare name 'code'".into());
    }
    Ok(cfg)
}

/// `ensure_builtin_code_agent` — restore `code.md` only when missing.
pub fn ensure_builtin_code_agent(agents_dir: &Path) -> std::io::Result<bool> {
    let target = agents_dir.join("code.md");
    if target.exists() {
        return Ok(false);
    }
    appv3_core::secret_files::write_atomic(&target, prompts::s("code_md"))?;
    tracing::info!("builtin_code_agent_materialized mode=coding path={}", target.display());
    Ok(true)
}

/// Models that mean "not chosen yet": the placeholder and the free OpenCode
/// models older installs seeded. Only these are ever replaced automatically.
const UNCONFIGURED_MODELS: [&str; 4] = [DEFAULT_NEW_USER_MODEL, "__PROVIDER_MODEL__", "opencode:big-pickle", "opencode:deepseek-v4-flash-free"];

fn mtime_ns(path: &Path) -> Option<i128> {
    let m = std::fs::metadata(path).ok()?.modified().ok()?;
    let d = m.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(d.as_nanos() as i128)
}

/// The agent file (`code.md`) when its model is still unconfigured, with
/// its text and that model. Other files in `agents_dir` are former agent
/// profiles nothing reads any more, so they are left as they are.
fn unconfigured_agent_files(agents_dir: &Path) -> Vec<(PathBuf, String, String)> {
    [agents_dir.join("code.md")]
        .into_iter()
        .filter_map(|path| {
            let text = std::fs::read_to_string(&path).ok()?;
            let model = parse_agent_md(&path).ok()?.model?;
            UNCONFIGURED_MODELS.contains(&model.as_str()).then_some((path, text, model))
        })
        .collect()
}

/// Whether any agent still waits for a model (see [`UNCONFIGURED_MODELS`]).
pub fn has_unconfigured_agent_models(agents_dir: &Path) -> bool {
    !unconfigured_agent_files(agents_dir).is_empty()
}

/// `configure_unconfigured_agent_models`: set `provider_model` on every agent
/// that has no model chosen yet. Models the user picked are never touched.
pub fn configure_unconfigured_agent_models(agents_dir: &Path, provider_model: &str) -> Vec<String> {
    let mut updated = vec![];
    for (path, text, model) in unconfigured_agent_files(agents_dir) {
        if model == provider_model {
            continue;
        }
        let Some((_, _, range)) = split_frontmatter(&text) else {
            continue;
        };
        let fm = text[range.clone()].replacen(&model, provider_model, 1);
        let new = format!("{}{}{}", &text[..range.start], fm, &text[range.end..]);
        if std::fs::write(&path, new).is_ok() {
            updated.push(path.strip_prefix(agents_dir).unwrap_or(&path).display().to_string());
        }
    }
    updated
}

// ── Drift ────────────────────────────────────────────────────────────────────

pub type ConfigStamp = Vec<(PathBuf, Option<i128>)>;

pub fn stamp_agent_files(agent_md: &Path, mcp_config: &Path) -> ConfigStamp {
    vec![(agent_md.to_path_buf(), mtime_ns(agent_md)), (mcp_config.to_path_buf(), mtime_ns(mcp_config))]
}

pub fn detect_drift(stamp: &ConfigStamp) -> Vec<PathBuf> {
    stamp.iter().filter(|(p, rec)| mtime_ns(p) != *rec).map(|(p, _)| p.clone()).collect()
}

// ── Build ────────────────────────────────────────────────────────────────────

/// Former names of injected tools, and `lsp`, `ask_lead`, `generate_image`
/// and `generate_video` (now the `openagentd-media` plugin), which no agent
/// gets any more.
/// Agent files written before the renames still list them; they are skipped
/// like the injected tools, never pruned from the user's file.
pub(crate) const FORMER_TOOL_NAMES: &[&str] =
    &["todo_manage", "schedule_task", "send_to_workspace", "workspace", "delegate", "submit_plan", "preview", "lsp", "ask_lead", "generate_image", "generate_video"];

/// Default tool registry: the tools an agent file can name
/// (`tool_registry::TOOLS`). MCP tools are reached through the `mcp` tool,
/// which `build_agent` adds.
pub fn default_tool_registry() -> HashMap<String, ToolRef> {
    crate::tool_registry::agent_tools().map(|(n, t)| (n.to_string(), t)).collect()
}

/// Drop tool names the registry does not
/// know from the file's `tools:` list and rewrite it with `yaml.safe_dump`.
/// Failures are logged, never raised.
pub fn prune_unknown_tools_from_file(path: &Path, unknown: &[String]) {
    use appv3_core::pyyaml::{safe_dump_py, safe_load_py, Py};
    let run = || -> Result<(), String> {
        // `Path.read_text` applies universal newlines.
        let text = std::fs::read_to_string(path).map_err(|e| e.to_string())?.replace("\r\n", "\n").replace('\r', "\n");
        let Some((block, body, _)) = split_frontmatter(&text) else { return Ok(()) };
        let meta = safe_load_py(&block).map_err(|e| e.to_string())?;
        let meta = if meta.truthy() { meta } else { Py::Dict(vec![]) };
        let Py::Dict(mut items) = meta else { return Err(format!("'{}' object has no attribute 'get'", meta.type_name())) };
        let Some(idx) = items.iter().position(|(k, _)| matches!(k, Py::Str(s) if s == "tools")) else { return Ok(()) };
        let Py::List(listed) = &items[idx].1 else { return Ok(()) };
        let mut kept = vec![];
        for t in listed {
            match t {
                Py::List(_) | Py::Dict(_) | Py::Set(_) => return Err(format!("unhashable type: '{}'", t.type_name())),
                Py::Str(s) if unknown.contains(s) => {}
                other => kept.push(other.clone()),
            }
        }
        if kept == *listed {
            return Ok(());
        }
        if kept.is_empty() {
            items.remove(idx);
        } else {
            items[idx].1 = Py::List(kept);
        }
        appv3_core::secret_files::write_atomic(path, &format!("---\n{}---\n\n{body}", safe_dump_py(&Py::Dict(items)))).map_err(|e| e.to_string())
    };
    if let Err(e) = run() {
        tracing::warn!("agent_tools_prune_failed file={} error={}", path.display(), e);
    }
}

/// What `code` brings beyond its file: the coding agent's tools before the
/// ones the file lists (once each), and its prompt and description when the
/// file has none. A lead and a delegated `code` get the same.
fn apply_code_defaults(cfg: &mut AgentConfig) {
    if cfg.description.as_deref().map(|d| d.is_empty()).unwrap_or(true) {
        cfg.description = Some(prompts::coding_description().to_string());
    }
    let mut tools = prompts::coding_tools();
    for t in std::mem::take(&mut cfg.tools) {
        if !tools.contains(&t) {
            tools.push(t);
        }
    }
    cfg.tools = tools;
    if cfg.system_prompt.trim().is_empty() {
        cfg.system_prompt = prompts::coding_prompt().to_string();
    }
}

/// Build an `Agent` from its config.
pub fn build_agent(mut cfg: AgentConfig, registry: &HashMap<String, ToolRef>, factory: &ProviderFactory, source_path: Option<&Path>) -> Agent {
    if cfg.name == "code" {
        apply_code_defaults(&mut cfg);
    }
    let system_prompt = if cfg.system_prompt.trim().is_empty() { prompts::coding_prompt().to_string() } else { cfg.system_prompt.trim().to_string() };
    let pick = |n: &str| -> ToolRef { registry.get(n).cloned().unwrap_or_else(|| default_tool_registry()[n].clone()) };
    let mut tools: Vec<ToolRef> = crate::tool_registry::base_tools().map(pick).collect();
    let mut seen: std::collections::HashSet<String> = tools.iter().map(|t| t.name().to_string()).collect();
    let mut dedup = vec![];
    for t in &cfg.tools {
        if !dedup.contains(t) {
            dedup.push(t.clone());
        }
    }
    cfg.tools = dedup;
    let mut unknown_tools: Vec<String> = vec![];
    for name in &cfg.tools {
        if crate::tool_registry::given_without_listing(name) || FORMER_TOOL_NAMES.contains(&name.as_str()) {
            continue;
        }
        let Some(t) = registry.get(name) else {
            unknown_tools.push(name.clone());
            continue;
        };
        if seen.insert(name.clone()) {
            tools.push(t.clone());
        }
    }
    if let (false, Some(path)) = (unknown_tools.is_empty(), source_path) {
        prune_unknown_tools_from_file(path, &unknown_tools);
    }
    let mut mcp_names = vec![];
    if let Some(mcp) = mcp_source() {
        for s in mcp.server_names() {
            if !mcp_names.contains(&s) {
                mcp_names.push(s);
            }
        }
        // One `mcp` tool for every server: it resolves the live servers on
        // each call, so a server still starting now is usable once ready.
        // Listed even with no server, so the lead can add one from chat and
        // the tools block does not change when the first server is added.
        let hub = mcp.hub_tool();
        if seen.insert(hub.name().to_string()) {
            tools.push(hub);
        }
    }
    let mut kw = Kwargs::new();
    if let Some(tl) = cfg.thinking_level.as_deref().filter(|s| !s.is_empty()) {
        kw.insert("thinking_level".into(), json!(tl));
    }
    let provider: Arc<dyn LlmProvider> = match factory(cfg.model.as_deref(), kw.clone()) {
        Ok(p) => p,
        Err(e) => {
            tracing::warn!("agent_provider_unavailable agent={} model={:?} error={}", cfg.name, cfg.model, e);
            // Retry on each call so a re-login or a new key works without a restart.
            let (factory, model) = (factory.clone(), cfg.model.clone());
            let builder = Arc::new(move || factory(model.as_deref(), kw.clone()));
            Arc::new(RetryingProvider::new(builder, appv3_providers::factory::unconfigured_message(Some(&cfg.name))))
        }
    };
    let mut agent = Agent::new(provider, &cfg.name, &system_prompt, tools, cfg.model.clone());
    agent.description = cfg.description.clone();
    agent.thinking_level = cfg.thinking_level.clone().filter(|s| !s.is_empty());
    agent.mcp_servers = mcp_names;
    if let Some(sp) = source_path {
        agent.source_path = Some(sp.to_path_buf());
        agent.config_stamp = stamp_agent_files(sp, &settings().mcp_config_path());
    }
    agent
}

/// Load the canonical `code.md` agent (without a session wrapper).
/// `Ok(None)` when the dir or `code.md` is missing.
pub fn load_code_agent(agents_dir: &Path, factory: &ProviderFactory) -> Result<Option<Agent>, String> {
    let dir = appv3_tools::denied::resolve(agents_dir);
    if !dir.exists() {
        return Ok(None);
    }
    let target = dir.join("code.md");
    if !target.is_file() {
        return Ok(None);
    }
    let cfg = validate_canonical_code_profile(&target)?;
    let registry = default_tool_registry();
    let agent = build_agent(cfg, &registry, factory, Some(&target));
    tracing::info!("agent_loaded name={} model={:?}", agent.name, agent.model_id);
    Ok(Some(agent))
}

/// `rebuild_agent_from_disk`.
pub fn rebuild_agent_from_disk(source: &Path, factory: &ProviderFactory) -> Result<Agent, String> {
    let cfg = parse_agent_md(source)?;
    Ok(build_agent(cfg, &default_tool_registry(), factory, Some(source)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_frontmatter_matches_v2_regex() {
        let oracle = regex::Regex::new(r"(?s)\A\s*---\r?\n(.*?)\r?\n---\r?\n?(.*)").unwrap();
        let big = format!("---\nname: a\n---\n{}", "body\n".repeat(50_000));
        for text in crate::skills::frontmatter::tests::FRONTMATTER_CASES.iter().copied().chain([big.as_str()]) {
            let want = oracle.captures(text).map(|c| (c[1].to_string(), c[2].to_string(), c.get(1).unwrap().range()));
            assert_eq!(split_frontmatter(text), want, "{text:?}");
        }
    }

    #[test]
    fn parse_and_validate() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("code.md");
        std::fs::write(&p, "---\nname: code\nmodel: openai:gpt-5\ntools: [read, read, shell]\n---\n\nHello\n").unwrap();
        let c = validate_canonical_code_profile(&p).unwrap();
        assert_eq!(c.system_prompt, "Hello");
        assert_eq!(c.tools, vec!["read", "read", "shell"]);
        std::fs::write(&p, "---\nmodel: gpt\n---\n").unwrap();
        let e = parse_agent_md(&p).unwrap_err();
        assert!(e.contains("invalid model 'gpt'"), "{e}");
        std::fs::write(&p, "no fm").unwrap();
        assert_eq!(parse_agent_md(&p).unwrap_err(), "Agent file 'code.md' is missing frontmatter block (---\\n...\\n---)");
        std::fs::write(&p, "---\nmodel: openai:x\n---\n").unwrap();
        assert!(validate_canonical_code_profile(&p).is_err());
    }

    /// The seeded `code.md` lists no tools and has no body: `code` gets the
    /// coding agent's tools and prompt, as a delegate exactly as a lead.
    #[test]
    fn the_code_profile_comes_with_the_coding_tools_and_prompt() {
        fn code_config(dir: &Path) -> AgentConfig {
            let mut cfg = validate_canonical_code_profile(&dir.join("code.md")).unwrap();
            apply_code_defaults(&mut cfg);
            cfg
        }
        let d = tempfile::tempdir().unwrap();
        std::fs::write(d.path().join("code.md"), "---\nname: code\nmodel: openai:gpt-5\n---\n").unwrap();
        let cfg = code_config(d.path());
        for want in ["read", "shell", "patch"] {
            assert!(cfg.tools.iter().any(|t| t == want), "{want} missing from {:?}", cfg.tools);
        }
        assert_eq!(cfg.system_prompt, prompts::coding_prompt());
        assert_eq!(cfg.description.as_deref(), Some(prompts::coding_description()));
        // Tools the file adds come on top, once.
        std::fs::write(d.path().join("code.md"), "---\nname: code\nmodel: openai:gpt-5\ntools: [read, browser]\n---\n\nMine.\n").unwrap();
        let cfg = code_config(d.path());
        assert_eq!(cfg.tools.iter().filter(|t| *t == "read").count(), 1, "{:?}", cfg.tools);
        assert!(cfg.tools.iter().any(|t| t == "browser") && cfg.system_prompt == "Mine.", "{cfg:?}");
    }

    #[test]
    fn built_agent_knows_its_thinking_level() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("code.md");
        let factory: ProviderFactory = Arc::new(|_, _| Ok(Arc::new(appv3_providers::mock::MockProvider::new(vec![])) as Arc<dyn LlmProvider>));
        std::fs::write(&p, "---\nname: code\nmodel: openai:gpt-5\nthinking_level: high\n---\n\nHi\n").unwrap();
        assert_eq!(rebuild_agent_from_disk(&p, &factory).unwrap().thinking_level.as_deref(), Some("high"));
        std::fs::write(&p, "---\nname: code\nmodel: openai:gpt-5\n---\n\nHi\n").unwrap();
        assert_eq!(rebuild_agent_from_disk(&p, &factory).unwrap().thinking_level, None);
    }

    /// `script` needs no `tools:` entry: every lead gets it, whatever it lists.
    #[test]
    fn every_lead_gets_script_without_listing_it() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("writer.md");
        let factory: ProviderFactory = Arc::new(|_, _| Ok(Arc::new(appv3_providers::mock::MockProvider::new(vec![])) as Arc<dyn LlmProvider>));
        std::fs::write(&p, "---\nname: writer\nmodel: openai:gpt-5\ntools: [read]\n---\n\nHi\n").unwrap();
        let agent = rebuild_agent_from_disk(&p, &factory).unwrap();
        assert!(agent.tools.get("script").is_some(), "{:?}", agent.tools.names());
    }

    /// An agent file written before the renames lists the former names. They
    /// are ignored, not pruned: the file is the user's, and the tools they
    /// named are given to every lead under their new names anyway.
    #[test]
    fn former_tool_names_in_an_agent_file_are_left_alone() {
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("code.md");
        let factory: ProviderFactory = Arc::new(|_, _| Ok(Arc::new(appv3_providers::mock::MockProvider::new(vec![])) as Arc<dyn LlmProvider>));
        let text = "---\nname: code\nmodel: openai:gpt-5\ntools:\n- read\n- todo_manage\n- schedule_task\n- send_to_workspace\n- delegate\n---\n\nHi\n";
        std::fs::write(&p, text).unwrap();

        let agent = rebuild_agent_from_disk(&p, &factory).unwrap();

        assert_eq!(std::fs::read_to_string(&p).unwrap(), text, "the agent file was rewritten");
        let names: Vec<String> = agent.tools.names();
        for want in ["read", "todo", "schedule"] {
            assert!(names.iter().any(|n| n == want), "{want} missing from {names:?}");
        }
        for gone in ["todo_manage", "schedule_task", "send_to_workspace", "delegate"] {
            assert!(!names.iter().any(|n| n == gone), "{gone} in {names:?}");
        }
    }

    #[test]
    fn materialize_builtins() {
        let d = tempfile::tempdir().unwrap();
        assert!(ensure_builtin_code_agent(d.path()).unwrap());
        assert!(!ensure_builtin_code_agent(d.path()).unwrap());
        let c = validate_canonical_code_profile(&d.path().join("code.md")).unwrap();
        assert_eq!(c.model.as_deref(), Some("__PROVIDER_MODEL__"));
        assert_eq!(std::fs::read_dir(d.path()).unwrap().count(), 1, "only code.md is written");
    }

    /// Files left from agent profiles are not the agent's: choosing a model
    /// configures `code.md` only.
    #[test]
    fn choosing_a_model_configures_only_the_agent_file() {
        let d = tempfile::tempdir().unwrap();
        ensure_builtin_code_agent(d.path()).unwrap();
        let old = "---\nname: explorer\nmodel: __PROVIDER_MODEL__\n---\n";
        std::fs::write(d.path().join("explorer.md"), old).unwrap();
        assert_eq!(configure_unconfigured_agent_models(d.path(), "openai:gpt-5"), vec!["code.md"]);
        assert_eq!(std::fs::read_to_string(d.path().join("explorer.md")).unwrap(), old);
        assert!(!has_unconfigured_agent_models(d.path()));
    }

    #[tokio::test]
    async fn provider_that_failed_to_build_recovers_after_login() {
        use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
        let d = tempfile::tempdir().unwrap();
        let p = d.path().join("code.md");
        std::fs::write(&p, "---\nname: code\nmodel: oauth-plugin:some-model\n---\n\nHi\n").unwrap();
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
