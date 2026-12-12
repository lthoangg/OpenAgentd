//! `/api/agents/registry` (models, skills and the built-in tools) and
//! `GET|PUT /api/agent/settings`: the agent's default model and thinking
//! level, kept in `settings.yaml` under `agent:`. The agent's prompt and
//! tools are built in; there is no agent file.

use crate::error::{ApiError, ApiResult};
use crate::providers::{self as prov, s};
use crate::routes::library::discover_runtime_skills;
use crate::util::*;
use crate::AppState;
use appv3_agent::hooks::summarization::threshold::resolve_prompt_token_threshold;
use appv3_agent::loader;
use appv3_core::runtime_settings as rs;
use axum::response::Response;
use axum::routing::get;
use axum::Router;
use bytes::Bytes;
use serde_json::{json, Value};
use std::collections::HashSet;

pub fn router() -> Router<AppState> {
    Router::new().route("/registry", get(get_registry))
}

/// Merged into `/api/agent`.
pub fn settings_router() -> Router<AppState> {
    Router::new().route("/settings", get(get_settings).put(put_settings))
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

/// Every built-in tool, sorted by name: all are always on, so the Tools page
/// only shows them. The tools a session adds (`team`, `plan`, `preview`, …)
/// and `mcp` are listed too. Each has a one-line `description` and the rest
/// of what the model is told about it (`details`).
fn tool_catalog() -> Vec<Value> {
    let registry = loader::default_tool_registry();
    let mut catalog: Vec<Value> = appv3_agent::tool_registry::TOOLS.iter().map(|e| catalog_entry(e.name, tool_definition(&registry, e.name))).collect();
    catalog.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    catalog
}

/// The definition the model gets for `name`. Tools built per session have no
/// instance here: theirs comes from the shared contract (`preview` and
/// `mcp` write their own; `mcp` without its list of servers).
fn tool_definition(registry: &std::collections::HashMap<String, appv3_tools::ToolRef>, name: &str) -> Option<Value> {
    use appv3_tools::Tool;
    if let Some(t) = registry.get(name) {
        return Some(t.definition());
    }
    match name {
        "preview" => Some(appv3_agent::tools::preview::PreviewTool.definition()),
        "mcp" => Some(appv3_mcp::hub::definition("")),
        _ => appv3_tools::contract_definition(name),
    }
}

/// A Tools page entry: the first sentence of the description (or the line
/// in `session_tool_summary`) and the rest of it.
fn catalog_entry(name: &str, def: Option<Value>) -> Value {
    let def = def.unwrap_or(Value::Null);
    let full = def["function"]["description"].as_str().unwrap_or("").trim().to_string();
    let (summary, details) = match session_tool_summary(name) {
        "" => match full.find(". ") {
            Some(i) => (full[..=i].to_string(), full[i + 1..].trim().to_string()),
            None => (full.clone(), String::new()),
        },
        line => (line.to_string(), full),
    };
    json!({"name": name, "description": summary, "details": details})
}

/// Hand-written lines for tools whose description opens with model-facing
/// wording; the full description becomes their details.
fn session_tool_summary(name: &str) -> &'static str {
    match name {
        "mcp" => "Use tools from your connectors.",
        "ask_human" => "Ask you questions and wait for the answers.",
        "team" => "Start copies of the agent that work in the background.",
        "plan" => "Write a plan for you to review and approve.",
        "update_goal" => "Report on the goal of an approved plan.",
        "preview" => "Use a page in the Preview tab.",
        _ => "",
    }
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

// ── agent settings ──────────────────────────────────────────────────────────

fn settings_json(a: &rs::AgentSettings) -> Value {
    json!({
        "model": a.model,
        "thinking_level": a.thinking_level,
        "agent_model": a.agent_model,
        "agent_thinking_level": a.agent_thinking_level,
        "explore_model": a.explore_model,
        "explore_thinking_level": a.explore_thinking_level,
    })
}

async fn get_settings() -> ApiResult<Response> {
    let a = blocking(rs::agent_settings).await.map_err(settings_err)?;
    Ok(json(settings_json(&a)))
}

/// A field of the body: `None` when absent, `Some(None)` when null or empty
/// (clears it), `Some(Some(text))` otherwise.
fn field(v: &Value, k: &str) -> ApiResult<Option<Option<String>>> {
    match v.get(k) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(Value::String(s)) => Ok(Some(Some(s.trim().to_string()).filter(|s| !s.is_empty()))),
        Some(_) => Err(ApiError::unprocessable(format!("{k} must be a string or null."))),
    }
}

/// Apply a `PUT` body (`model`, `agent_model`, `explore_model` and each one's
/// `*thinking_level`, all optional) to the saved settings. A model
/// must be `<provider>:<model>`; a thinking level must be one its model
/// lists (any level when the catalog lists none for it). A new model drops a
/// saved level it does not offer.
fn apply_settings(a: rs::AgentSettings, body: &Value) -> ApiResult<rs::AgentSettings> {
    apply_settings_with(a, body, appv3_providers::registry::get_model_thinking_levels)
}

/// [`apply_settings`] with the thinking levels each model offers.
fn apply_settings_with(mut a: rs::AgentSettings, body: &Value, levels_of: impl Fn(Option<&str>) -> Vec<String>) -> ApiResult<rs::AgentSettings> {
    let Some(obj) = body.as_object() else { return Err(ApiError::unprocessable("Body must be a JSON object.")) };
    const FIELDS: [&str; 6] = ["model", "thinking_level", "agent_model", "agent_thinking_level", "explore_model", "explore_thinking_level"];
    if let Some(k) = obj.keys().find(|k| !FIELDS.contains(&k.as_str())) {
        return Err(ApiError::unprocessable(format!("Unknown field '{k}'.")));
    }
    apply_model(&mut a.model, &mut a.thinking_level, field(body, "model")?, field(body, "thinking_level")?, &levels_of)?;
    apply_model(&mut a.agent_model, &mut a.agent_thinking_level, field(body, "agent_model")?, field(body, "agent_thinking_level")?, &levels_of)?;
    apply_model(&mut a.explore_model, &mut a.explore_thinking_level, field(body, "explore_model")?, field(body, "explore_thinking_level")?, &levels_of)?;
    Ok(a)
}

/// One model and its thinking level, from their `PUT` fields.
fn apply_model(
    saved_model: &mut Option<String>,
    saved_level: &mut Option<String>,
    model: Option<Option<String>>,
    level: Option<Option<String>>,
    levels_of: &impl Fn(Option<&str>) -> Vec<String>,
) -> ApiResult<()> {
    if let Some(m) = model {
        if let Some(id) = &m {
            if !id.split_once(':').is_some_and(|(p, n)| !p.is_empty() && !n.is_empty()) {
                return Err(ApiError::unprocessable(format!("Invalid model '{id}': expected '<provider>:<model>', e.g. 'openai:gpt-5'.")));
            }
        }
        if m != *saved_model {
            let offered = levels_of(m.as_deref());
            if m.is_none() || saved_level.as_ref().is_some_and(|l| !offered.contains(l)) {
                *saved_level = None;
            }
        }
        *saved_model = m;
    }
    if let Some(l) = level {
        if let Some(level) = &l {
            let offered = levels_of(saved_model.as_deref());
            if !offered.is_empty() && !offered.contains(level) {
                return Err(ApiError::unprocessable(format!(
                    "'{}' does not offer thinking level '{level}' (it offers: {}).",
                    saved_model.as_deref().unwrap_or("no model"),
                    offered.join(", ")
                )));
            }
        }
        *saved_level = l;
    }
    Ok(())
}

async fn put_settings(raw: Bytes) -> ApiResult<Response> {
    let body = body_value(&raw)?;
    let saved = blocking(move || -> ApiResult<rs::AgentSettings> {
        let next = apply_settings(rs::agent_settings().map_err(settings_err)?, &body)?;
        rs::save_agent_settings(&next).map_err(settings_err)?;
        Ok(next)
    })
    .await?;
    tracing::info!(
        "agent_settings_saved model={:?} thinking_level={:?} agent_model={:?} agent_thinking_level={:?} explore_model={:?} explore_thinking_level={:?}",
        saved.model,
        saved.thinking_level,
        saved.agent_model,
        saved.agent_thinking_level,
        saved.explore_model,
        saved.explore_thinking_level
    );
    Ok(json(settings_json(&saved)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tool_catalog_lists_every_built_in_tool_sorted_with_a_line_each() {
        let tools = tool_catalog();
        let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
        let mut sorted = names.clone();
        sorted.sort();
        assert_eq!(names, sorted);
        for e in appv3_agent::tool_registry::TOOLS {
            let t = tools.iter().find(|t| t["name"] == e.name).unwrap_or_else(|| panic!("{} missing: {names:?}", e.name));
            assert!(!t["description"].as_str().unwrap().is_empty(), "{} has no description", e.name);
            assert!(t["details"].is_string(), "{} has no details field", e.name);
            assert!(t.get("parameters").is_none(), "{} lists parameters", e.name);
        }
    }

    #[test]
    fn tool_catalog_gives_the_rest_of_the_description() {
        let tools = tool_catalog();
        let get = |n: &str| tools.iter().find(|t| t["name"] == n).unwrap().clone();

        // An agent tool: the first sentence, then the rest of it.
        let read = get("read");
        let summary = read["description"].as_str().unwrap();
        let details = read["details"].as_str().unwrap();
        assert!(summary.ends_with('.') && !summary.contains(". "), "{summary}");
        assert!(!details.is_empty() && !details.starts_with(summary), "{details}");

        // Session tools keep their hand-written line; the whole description is the detail.
        for name in ["team", "preview", "mcp", "ask_human"] {
            let t = get(name);
            assert_eq!(t["description"], session_tool_summary(name), "{name}");
            assert!(t["details"].as_str().unwrap().len() > 40, "{name}: {}", t["details"]);
        }
    }

    fn settings(model: Option<&str>, level: Option<&str>) -> rs::AgentSettings {
        rs::AgentSettings { model: model.map(String::from), thinking_level: level.map(String::from), ..Default::default() }
    }

    #[test]
    fn a_put_sets_each_agent_layer_apart_from_the_main_model() {
        let levels = |m: Option<&str>| if m == Some("p:thinks") { vec!["low".to_string(), "high".to_string()] } else { vec![] };
        let put = |a, body| apply_settings_with(a, &body, levels);
        let a = put(settings(Some("p:main"), None), json!({"explore_model": "p:thinks", "explore_thinking_level": "low", "agent_model": "p:mid"})).unwrap();
        assert_eq!((a.model.as_deref(), a.explore_model.as_deref(), a.explore_thinking_level.as_deref()), (Some("p:main"), Some("p:thinks"), Some("low")));
        assert_eq!(a.agent_model.as_deref(), Some("p:mid"));
        let e = put(a.clone(), json!({"explore_thinking_level": "max"})).unwrap_err();
        assert!(e.detail.as_str().unwrap().contains("does not offer thinking level 'max'"), "{e:?}");
        assert!(put(a.clone(), json!({"agent_model": "thinks"})).is_err(), "the id needs a provider");
        assert!(put(a.clone(), json!({"read_only_model": "p:x"})).is_err(), "the earlier field is gone from the API");
        let cleared = put(a, json!({"explore_model": null})).unwrap();
        assert_eq!((cleared.explore_model, cleared.explore_thinking_level), (None, None), "an empty layer clears its level too");
        assert_eq!(
            settings_json(&settings(None, None)),
            json!({"model": null, "thinking_level": null, "agent_model": null, "agent_thinking_level": null, "explore_model": null, "explore_thinking_level": null})
        );
    }

    #[test]
    fn a_put_validates_the_model_id_and_unknown_fields() {
        let e = apply_settings(settings(None, None), &json!({"model": "gpt-5"})).unwrap_err();
        assert!(e.detail.as_str().unwrap().contains("expected '<provider>:<model>'"), "{e:?}");
        assert!(apply_settings(settings(None, None), &json!({"tools": ["read"]})).is_err());
        assert!(apply_settings(settings(None, None), &json!({"model": 3})).is_err());
        let a = apply_settings(settings(Some("openai:gpt-5"), None), &json!({"model": "anthropic:claude"})).unwrap();
        assert_eq!(a.model.as_deref(), Some("anthropic:claude"));
        assert_eq!(apply_settings(a, &json!({"model": null})).unwrap().model, None, "null clears it");
    }

    #[test]
    fn a_put_keeps_the_thinking_level_to_what_the_model_offers() {
        let levels = |m: Option<&str>| if m == Some("p:thinks") { vec!["low".to_string(), "high".to_string()] } else { vec![] };
        let put = |a, body| apply_settings_with(a, &body, levels);
        let a = put(settings(None, None), json!({"model": "p:thinks", "thinking_level": "high"})).unwrap();
        assert_eq!(a.thinking_level.as_deref(), Some("high"));
        let e = put(a.clone(), json!({"thinking_level": "max"})).unwrap_err();
        assert!(e.detail.as_str().unwrap().contains("does not offer thinking level 'max'"), "{e:?}");
        let kept = put(a.clone(), json!({"model": "p:thinks"})).unwrap();
        assert_eq!(kept.thinking_level.as_deref(), Some("high"), "the same model keeps its level");
        let switched = put(a, json!({"model": "p:plain"})).unwrap();
        assert_eq!(switched.thinking_level, None, "a new model drops a level it does not offer");
        let any = put(switched, json!({"thinking_level": "medium"})).unwrap();
        assert_eq!(any.thinking_level.as_deref(), Some("medium"), "a model the catalog lists no levels for takes any");
    }
}
