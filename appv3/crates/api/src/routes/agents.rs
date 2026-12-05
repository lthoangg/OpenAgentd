//! `/api/agents` — the agent file (`code.md`): the prompt, model and
//! tools of the agent every session runs (delegated sessions are copies of
//! it). Other files in the agents folder are former agent profiles, which
//! nothing reads.

use crate::error::{ApiError, ApiResult};
use crate::providers::{self as prov, s};
use crate::routes::library::{discover_runtime_skills, py_strip, validate_name, write_body};
use crate::util::*;
use crate::AppState;
use appv3_agent::hooks::summarization::resolve_prompt_token_threshold;
use appv3_agent::loader::{self, AgentConfig};
use appv3_agent::prompts;
use appv3_core::runtime_settings as rs;
use appv3_core::settings;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use bytes::Bytes;
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::path::PathBuf;

pub fn router() -> Router<AppState> {
    Router::new().route("/", get(list_agents)).route("/registry", get(get_registry)).route("/code", get(get_code).put(update_code))
}

// ── agent_fs ────────────────────────────────────────────────────────────────

enum FsError {
    Path(String),
    NotFound(String),
}

impl FsError {
    fn msg(&self) -> String {
        match self {
            FsError::Path(m) | FsError::NotFound(m) => m.clone(),
        }
    }
    /// Standard mapping: path → 400, not found → 404.
    fn api(self) -> ApiError {
        match self {
            FsError::Path(m) => ApiError::bad_request(m),
            FsError::NotFound(m) => ApiError::not_found(m),
        }
    }
}

struct Record {
    name: String,
    path: String,
    content: String,
}

/// `Path(name).parts`.
fn path_parts(name: &str) -> Vec<String> {
    let mut parts = vec![];
    if name.starts_with('/') {
        parts.push("/".to_string());
    }
    parts.extend(name.split('/').filter(|p| !p.is_empty() && *p != ".").map(String::from));
    parts
}

/// `PurePath.with_suffix(".md")` on the last component.
fn with_md_suffix(last: &str) -> String {
    match last.rfind('.') {
        Some(i) if i > 0 && i < last.len() - 1 => format!("{}.md", &last[..i]),
        _ => format!("{last}.md"),
    }
}

pub fn agents_dir() -> PathBuf {
    resolve(&settings().agents_dir)
}

fn agent_file(name: &str) -> Result<PathBuf, FsError> {
    let parts = path_parts(name);
    if parts.is_empty() {
        return Err(FsError::Path("Agent name cannot be empty.".into()));
    }
    for p in &parts {
        validate_name(p).map_err(FsError::Path)?;
    }
    let root = agents_dir();
    let mut rel = PathBuf::new();
    for p in &parts[..parts.len() - 1] {
        rel.push(p);
    }
    rel.push(with_md_suffix(parts.last().unwrap()));
    let file = resolve(&root.join(rel));
    if !file.starts_with(&root) {
        return Err(FsError::Path(format!("Path escapes agents directory: '{name}'.")));
    }
    Ok(file)
}

fn read_agent(name: &str) -> Result<Record, FsError> {
    let file = agent_file(name)?;
    if !file.is_file() {
        return Err(FsError::NotFound(format!("Agent '{name}' not found.")));
    }
    let content = std::fs::read_to_string(&file).map_err(|e| FsError::NotFound(e.to_string()))?;
    Ok(Record { name: name.into(), path: pstr(&file), content })
}

fn write_agent(name: &str, content: &str) -> Result<Record, FsError> {
    let file = agent_file(name)?;
    appv3_core::secret_files::write_atomic(&file, content).map_err(|e| FsError::Path(e.to_string()))?;
    tracing::info!("agent_fs_write name={} bytes={}", name, content.chars().count());
    Ok(Record { name: name.into(), path: pstr(&file), content: content.into() })
}

// ── parsing & effective config ──────────────────────────────────────────────

/// A frontmatter exception `_parse_content` lets escape its callers'
/// `except ValueError` (`KeyError` from `!!bool maybe`, …) → v2 answers 500.
fn escaping_yaml_error(content: &str) -> Option<String> {
    let (block, _, _) = loader::split_frontmatter(content)?;
    match appv3_core::pyyaml::safe_load_py(&block) {
        Err(e) if !e.is_yaml_error() && e.kind != "ValueError" => Some(format!("{}: {}", e.kind, e)),
        _ => None,
    }
}

fn check_escaping(content: &str) -> ApiResult<()> {
    match escaping_yaml_error(content) {
        Some(e) => Err(ApiError::internal(e)),
        None => Ok(()),
    }
}

/// Parse the agent file's frontmatter and body into an `AgentConfig`.
fn parse_content(content: &str) -> Result<AgentConfig, String> {
    let Some((block, body, _)) = loader::split_frontmatter(content) else {
        return Err("Missing YAML frontmatter. Expected '---\\n<yaml>\\n---\\n<system prompt>'.".into());
    };
    let mut raw = match appv3_core::pyyaml::safe_load(&block) {
        Ok(v) => v,
        Err(e) if e.is_yaml_error() => return Err(format!("Invalid YAML frontmatter: {e}")),
        Err(e) => return Err(e.to_string()),
    };
    if !appv3_core::pyjson::truthy(&raw) {
        raw = Value::Object(Map::new());
    }
    let Value::Object(mut meta) = raw else { return Err("Frontmatter must be a YAML mapping.".into()) };
    if !meta.contains_key("name") {
        meta.insert("name".into(), json!("code"));
    }
    let body = py_strip(&body);
    meta.insert("system_prompt".into(), json!(if body.is_empty() { "You are a helpful assistant.".to_string() } else { body }));
    loader::config_from_meta_errors(&meta).map_err(|errs| errs.into_iter().map(|(_, m)| m).collect::<Vec<_>>().join("; "))
}

fn dedup(v: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    v.into_iter().filter(|x| seen.insert(x.clone())).collect()
}

fn or_empty(v: &Option<String>, fallback: &str) -> Option<String> {
    match v {
        Some(s) if !s.is_empty() => Some(s.clone()),
        _ => Some(fallback.to_string()),
    }
}

/// `_effective_config(cfg, mode="coding")`: the tools and prompt the agent
/// gets on top of what its file says.
fn effective_config(cfg: &AgentConfig) -> AgentConfig {
    let mut d = cfg.clone();
    let mut tools: Vec<String> = ["skill", "todo", "schedule", "note"].map(String::from).to_vec();
    tools.append(&mut d.tools);
    d.tools = tools;
    if d.name == "code" {
        d.description = or_empty(&d.description, prompts::coding_description());
        if d.system_prompt.is_empty() {
            d.system_prompt = prompts::coding_prompt().to_string();
        }
        let mut t = prompts::coding_tools();
        t.append(&mut d.tools);
        d.tools = t;
    }
    d.tools = dedup(std::mem::take(&mut d.tools));
    d
}

fn detail(r: &Record, config: Option<Value>, error: Option<String>) -> Value {
    json!({"name": r.name, "path": r.path, "content": r.content, "config": config, "error": error})
}

/// Read + parse into an `AgentDetail` (parse errors land in `error`).
fn read_detail(r: &Record) -> Value {
    match parse_content(&r.content) {
        Ok(cfg) => detail(r, Some(effective_config(&cfg).dump_exclude_none()), None),
        Err(e) => detail(r, None, Some(e)),
    }
}

/// Validate the written agent file, restoring `previous` on failure.
fn validate_or_restore(previous: &str) -> ApiResult<()> {
    let dir = agents_dir();
    let check = || -> Result<(), String> {
        let resolved = resolve(&dir);
        let target = resolved.join("code.md");
        if !resolved.exists() || !target.is_file() {
            return Err(format!("No agent file would remain in '{}'.", pstr(&dir)));
        }
        loader::validate_canonical_code_profile(&target).map(|_| ())
    };
    if let Err(e) = check() {
        if let Err(err) = write_agent("code", previous) {
            tracing::error!("agents_rollback_failed name=code error={}", err.msg());
        }
        return Err(ApiError::unprocessable(e));
    }
    Ok(())
}

// ── registry ────────────────────────────────────────────────────────────────

fn settings_err(e: impl std::fmt::Display) -> ApiError {
    ApiError::internal(e)
}

/// Warm the provider model cache.
async fn warm_provider_model_cache() -> ApiResult<()> {
    let rt = rs::load_runtime_settings().map_err(settings_err)?;
    let mut candidates: Vec<Value> = vec![];
    for entry in prov::all_providers() {
        let id = s(&entry, "id");
        let pui = prov::ui(&rt, id);
        if !prov::provider_is_configured(&entry) {
            if !pui.cached_models.is_empty() {
                let _ = rs::forget_provider_models(id);
            }
            continue;
        }
        if !pui.is_disconnected && pui.cached_models.is_empty() {
            candidates.push(entry);
        }
    }
    if candidates.is_empty() {
        return Ok(());
    }
    let reach = futures::future::join_all(candidates.iter().map(|e| async move {
        if prov::DAEMON_PROVIDER_IDS.contains(&s(e, "id")) {
            prov::provider_is_reachable(e).await
        } else {
            true
        }
    }))
    .await;
    let configured: Vec<Value> = candidates.into_iter().zip(reach).filter(|(_, ok)| *ok).map(|(e, _)| e).collect();
    let found = futures::future::join_all(configured.iter().map(|e| async move { prov::discover_provider_models(e, &prov::saved_overrides(e)).await })).await;
    for (entry, models) in configured.into_iter().zip(found) {
        let cleaned = prov::filter_agent_model_ids(models);
        if !cleaned.is_empty() {
            let _ = rs::set_provider_cached_models(s(&entry, "id"), &cleaned);
        }
    }
    Ok(())
}

/// Built-in and MCP tools agents can enable, sorted, minus the ones the
/// runtime injects on its own (`lead: false`: the agent has it without
/// listing it).
fn tool_catalog() -> Vec<Value> {
    use appv3_agent::tool_registry::given_without_listing;
    let mut catalog: Vec<(String, String)> = loader::default_tool_registry()
        .into_values()
        .map(|tool| {
            let desc = tool.definition()["function"]["description"].as_str().unwrap_or("").to_string();
            (tool.name().to_string(), desc)
        })
        // The tools the runtime gives an agent on its own are not offered.
        .filter(|(n, _)| !given_without_listing(n))
        .collect();
    catalog.sort_by(|a, b| a.0.cmp(&b.0));
    catalog.into_iter().map(|(n, d)| json!({"name": n, "description": d, "lead": !given_without_listing(&n)})).collect()
}

async fn get_registry() -> ApiResult<Response> {
    drop(crate::registry_refresh_gate().read().await);
    warm_provider_model_cache().await?;
    let rt = rs::load_runtime_settings().map_err(settings_err)?;
    let custom = rt.summarization.prompt_token_threshold;

    let tools = tool_catalog();

    let mut skills: Vec<(String, String)> = blocking(discover_runtime_skills).await.into_iter().map(|i| (i.name, i.description)).collect();
    skills.sort_by(|a, b| a.0.cmp(&b.0));
    let skills: Vec<Value> = skills.into_iter().map(|(n, d)| json!({"name": n, "description": d})).collect();

    let entries = prov::all_providers();
    let mut providers: Vec<String> = entries.iter().map(|e| s(e, "id").to_string()).collect();
    providers.sort();
    providers.dedup();
    let fast: HashSet<&str> = entries.iter().filter(|e| e.get("supports_fast_mode").and_then(|v| v.as_bool()).unwrap_or(false)).map(|e| s(e, "id")).collect();

    let mut seen = HashSet::new();
    let mut models: Vec<(String, String, Value)> = vec![];
    let mut append = |provider: &str, model: &str| {
        let id = format!("{provider}:{model}");
        if !seen.insert(id.clone()) {
            return;
        }
        let caps = appv3_providers::registry::capabilities_dict(Some(&id));
        let b = |a: &str, k: &str| caps[a][k].as_bool().unwrap_or(false);
        models.push((
            provider.to_string(),
            model.to_string(),
            json!({
                "id": id,
                "provider": provider,
                "model": model,
                "vision": b("input", "vision"),
                "output_image": b("output", "image"),
                "output_video": b("output", "video"),
                "thinking_levels": appv3_providers::registry::get_model_thinking_levels(Some(&id)),
                "summary_trigger_tokens": resolve_prompt_token_threshold(Some(&id), custom),
                "fast_mode": fast.contains(provider),
            }),
        ));
    };
    let registry = appv3_providers::registry::load_model_registry();
    for provider in &providers {
        let Some(entry) = prov::find(provider) else { continue };
        let pui = prov::ui(&rt, provider);
        if pui.is_disconnected {
            continue;
        }
        let configured = prov::provider_is_configured(&entry);
        if !configured {
            if !pui.cached_models.is_empty() {
                let _ = rs::forget_provider_models(provider);
            }
            if !prov::OPENCODE_PROVIDER_IDS.contains(&provider.as_str()) {
                continue;
            }
        }
        let visible: HashSet<String> = pui.effective_visible_models().into_iter().collect();
        for model in &pui.cached_models {
            if !prov::model_is_accessible(provider, model, configured) {
                continue;
            }
            if prov::is_agent_model_id(&format!("{provider}:{model}")) && (visible.is_empty() || visible.contains(model)) {
                append(provider, model);
            }
        }
        for key in registry.keys() {
            let Some((p, m)) = key.split_once(':') else { continue };
            if p.to_lowercase() != provider.to_lowercase() || !prov::model_is_accessible(provider, m, configured) {
                continue;
            }
            let caps = appv3_providers::registry::capabilities_dict(Some(key));
            if caps["output"]["image"].as_bool().unwrap_or(false) || caps["output"]["video"].as_bool().unwrap_or(false) {
                append(provider, m);
            }
        }
    }
    models.sort_by(|a, b| (&a.0, &a.1).cmp(&(&b.0, &b.1)));
    let models: Vec<Value> = models.into_iter().map(|(_, _, v)| v).collect();
    Ok(json(json!({"tools": tools, "skills": skills, "providers": providers, "models": models})))
}

// ── CRUD ────────────────────────────────────────────────────────────────────

async fn get_code() -> ApiResult<Response> {
    let r = read_agent("code").map_err(FsError::api)?;
    check_escaping(&r.content)?;
    Ok(json(read_detail(&r)))
}

async fn update_code(raw: Bytes) -> ApiResult<Response> {
    let (bname, content) = write_body(&raw)?;
    do_update_code(bname, content)
}

fn do_update_code(bname: String, content: String) -> ApiResult<Response> {
    let name = "code";
    if bname != name {
        return Err(ApiError::unprocessable(format!("URL name '{name}' does not match body name '{bname}'.")));
    }
    let previous = read_agent(name).map_err(FsError::api)?;
    check_escaping(&content)?;
    let cfg = parse_content(&content).map_err(ApiError::unprocessable)?;
    let record = write_agent(name, &content).map_err(FsError::api)?;
    validate_or_restore(&previous.content)?;
    Ok(json(detail(&record, Some(cfg.dump_exclude_none()), None)))
}

fn summary(name: &str) -> Value {
    match read_agent(name).map_err(|e| e.msg()).and_then(|r| parse_content(&r.content)) {
        Ok(cfg) => {
            let eff = effective_config(&cfg);
            json!({"name": name, "description": eff.description, "model": eff.model, "tools": eff.tools, "valid": true, "error": null})
        }
        Err(e) => json!({"name": name, "description": null, "model": null, "tools": [], "valid": false, "error": e}),
    }
}

/// The agent, as a one-item list (the shape the agents page reads).
async fn list_agents() -> ApiResult<Response> {
    let agents = blocking(|| -> Result<Vec<Value>, String> {
        let root = agents_dir();
        if root.exists() {
            loader::ensure_builtin_code_agent(&root).map_err(|e| e.to_string())?;
        }
        Ok(vec![summary("code")])
    })
    .await
    .map_err(ApiError::internal)?;
    Ok(json(json!({"agents": agents})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_catalog_lists_registry_tools_sorted_without_hidden_ones() {
        let tools = tool_catalog();
        let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(names, sorted);
        for n in ["generate_image", "generate_video", "read", "shell"] {
            let t = tools.iter().find(|t| t["name"] == n).unwrap_or_else(|| panic!("{n} missing: {names:?}"));
            assert!(!t["description"].as_str().unwrap().is_empty(), "{n}");
        }
        assert!(names.iter().all(|n| !["skill", "schedule", "script"].contains(n)), "{names:?}");
        assert!(!names.contains(&"todo"), "every agent has todo: {names:?}");
        assert!(tools.iter().all(|t| t["lead"] == true && t.get("member").is_none()), "{tools:?}");
    }

    #[test]
    fn parse_content_rules() {
        assert_eq!(parse_content("nope").unwrap_err(), "Missing YAML frontmatter. Expected '---\\n<yaml>\\n---\\n<system prompt>'.");
        let c = parse_content("---\nrole: member\n---\n").unwrap();
        assert_eq!(c.name, "code");
        assert_eq!(c.system_prompt, "You are a helpful assistant.");
        assert_eq!(parse_content("---\n- a\n---\n").unwrap_err(), "Frontmatter must be a YAML mapping.");
        let e = parse_content("---\nmodel: bad\ntools: 3\n---\n").unwrap_err();
        assert_eq!(e, "Input should be a valid list");
        let e = parse_content("---\nmodel: bad\n---\n").unwrap_err();
        assert!(e.starts_with("Value error, Agent 'code': invalid model 'bad'"), "{e}");
        let c = parse_content("---\n---\n");
        assert!(c.is_err() || c.unwrap().name == "code");
    }

    #[test]
    fn effective_lead_tools() {
        let c = parse_content("---\nname: code\ntools: [read, skill]\n---\nx").unwrap();
        let e = effective_config(&c);
        let keys: Vec<String> = e.dump_exclude_none().as_object().unwrap().keys().cloned().collect();
        assert!(!keys.contains(&"role".to_string()), "{keys:?}");
        assert!(["skill", "todo", "schedule", "note", "read"].iter().all(|t| e.tools.iter().any(|x| x == t)), "{:?}", e.tools);
    }

    /// `mcp` and `responses_api` were frontmatter fields nothing used. A file
    /// that still has them loads, whatever they hold, and they are not
    /// reported back.
    #[test]
    fn retired_frontmatter_fields_are_ignored() {
        let c = parse_content("---\nname: code\nmodel: openai:gpt-5\nmcp:\n  - docs\nresponses_api: true\n---\nx").unwrap();
        let dump = c.dump_exclude_none();
        assert_eq!(dump.get("mcp"), None);
        assert_eq!(dump.get("responses_api"), None);
        assert_eq!(dump["model"], "openai:gpt-5");
        assert!(parse_content("---\nname: code\nmodel: openai:gpt-5\nmcp: 3\nresponses_api: maybe\n---\nx").is_ok());
    }

    #[test]
    fn names() {
        assert_eq!(with_md_suffix("my.agent"), "my.md");
        assert_eq!(with_md_suffix("code"), "code.md");
        assert!(validate_name("bad name").is_err());
        assert_eq!(path_parts("a//./b"), vec!["a", "b"]);
    }

    /// A percent-encoded `%0A` reaches the name; the agent's file would be
    /// `code\n.md`. Skills use the same rule.
    #[test]
    fn a_name_may_not_end_in_a_newline() {
        assert!(matches!(agent_file("code\n"), Err(FsError::Path(m)) if m.starts_with("Invalid name")));
        assert!(matches!(agent_file("team/code\n"), Err(FsError::Path(_))));
        assert!(agent_file("team/code").is_ok());
    }
}
