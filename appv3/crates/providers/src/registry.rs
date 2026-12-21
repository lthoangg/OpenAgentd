//! Model registry, model metadata and capabilities.
//!
//! Precedence: cached models.dev → provider aliases → user
//! `{config}/model_registry.yaml` overlay (final authority). An overlay
//! entry `{same_as: "<provider>:<model>"}` takes that model's metadata under
//! its own fields. Self-hosted models match by name: [`self_hosted`].

use crate::catalog;
use chrono::{DateTime, Datelike, Timelike, Utc, Weekday};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, RwLock};

mod self_hosted;

pub const MODELS_DEV_URL: &str = "https://models.dev/api.json";
pub const MODELS_DEV_CACHE_TTL_SECONDS: u64 = 24 * 60 * 60;

pub type Registry = Map<String, Value>;

/// The merged registry, with the fingerprint of the plugin-bundle providers it
/// was built for. `None`: installed explicitly (tests), so it is not rebuilt
/// when the providers change.
static REGISTRY: RwLock<Option<(Option<u64>, Arc<Registry>)>> = RwLock::new(None);

fn deep_merge(base: &Value, over: &Value) -> Value {
    match (base, over) {
        (Value::Object(b), Value::Object(o)) => {
            let mut r = b.clone();
            for (k, v) in o {
                let merged = match r.get(k) {
                    Some(cur) if cur.is_object() && v.is_object() => deep_merge(cur, v),
                    _ => v.clone(),
                };
                r.insert(k.clone(), merged);
            }
            Value::Object(r)
        }
        _ => over.clone(),
    }
}

fn merge_into(reg: &mut Registry, key: &str, value: &Value) {
    let cur = reg.get(key).cloned().unwrap_or_else(|| json!({}));
    reg.insert(key.to_string(), deep_merge(&cur, value));
}

fn provider_id_aliases() -> HashMap<String, String> {
    let mut m = HashMap::new();
    for e in catalog::all_providers() {
        let Some(id) = e["id"].as_str() else { continue };
        // `models_dev_provider_ids` lets one provider take its models from
        // several models.dev lists (Cloudflare: Workers AI and AI Gateway).
        let extra = e.get("models_dev_provider_ids").and_then(|v| v.as_array()).into_iter().flatten().filter_map(|v| v.as_str());
        for src in e.get("models_dev_provider_id").and_then(|v| v.as_str()).into_iter().chain(extra) {
            if !src.is_empty() {
                m.insert(src.to_lowercase(), id.to_lowercase());
            }
        }
    }
    m
}

fn apply_aliases(reg: &Registry, overwrite: bool) -> Registry {
    let mut provider_aliases: Vec<(String, String)> = vec![];
    let mut model_aliases: Vec<(String, String)> = vec![];
    for e in catalog::all_providers() {
        let Some(pid) = e["id"].as_str() else { continue };
        let target = pid.to_lowercase();
        if let Some(src) = e.get("metadata_source_provider").and_then(|v| v.as_str()) {
            if !src.is_empty() {
                provider_aliases.push((target.clone(), src.to_lowercase()));
            }
        }
        if let Some(Value::Object(al)) = e.get("model_registry_aliases") {
            for (tm, sk) in al {
                if let Some(sk) = sk.as_str() {
                    let tk = if tm.contains(':') { tm.clone() } else { format!("{target}:{tm}") };
                    model_aliases.push((tk.to_lowercase(), sk.to_lowercase()));
                }
            }
        }
    }
    let mut result = reg.clone();
    for (key, value) in reg {
        let Some((pid, mid)) = key.split_once(':') else { continue };
        for (tp, sp) in &provider_aliases {
            if pid != sp {
                continue;
            }
            let tk = format!("{tp}:{mid}");
            if overwrite {
                merge_into(&mut result, &tk, value);
            } else if !result.contains_key(&tk) {
                result.insert(tk, value.clone());
            }
        }
    }
    for (tk, sk) in model_aliases {
        if let Some(src) = result.get(&sk).cloned() {
            if overwrite {
                merge_into(&mut result, &tk, &src);
            } else if !result.contains_key(&tk) {
                result.insert(tk, src);
            }
        }
    }
    result
}

fn pos_int(v: Option<&Value>) -> Option<i64> {
    v.and_then(|v| if v.is_boolean() { None } else { v.as_i64() }).filter(|n| *n > 0)
}

/// The four per-million-token prices of a models.dev cost object.
fn price_fields(cost: &Map<String, Value>) -> Map<String, Value> {
    let mut c = Map::new();
    for k in ["input", "output", "cache_read", "cache_write"] {
        if let Some(v) = cost.get(k).filter(|v| v.is_number()).and_then(|v| v.as_f64()) {
            c.insert(k.into(), json!(v));
        }
    }
    c
}

fn normalize_models_dev(data: &Value) -> Registry {
    let mut reg = Registry::new();
    let Some(obj) = data.as_object() else { return reg };
    let aliases = provider_id_aliases();
    for (pkey, provider) in obj {
        let Some(p) = provider.as_object() else { continue };
        let src_pid = p.get("id").and_then(|v| v.as_str()).unwrap_or(pkey).to_lowercase();
        let pid = aliases.get(&src_pid).cloned().unwrap_or_else(|| src_pid.clone());
        let Some(models) = p.get("models").and_then(|v| v.as_object()) else { continue };
        for (mkey, model) in models {
            let Some(m) = model.as_object() else { continue };
            let mid = m.get("id").and_then(|v| v.as_str()).unwrap_or(mkey);
            let mut entry = Map::new();
            // capabilities
            if let Some(Value::Object(mods)) = m.get("modalities") {
                let inp: Vec<&str> = mods.get("input").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
                let out: Vec<&str> = mods.get("output").and_then(|v| v.as_array()).map(|a| a.iter().filter_map(|x| x.as_str()).collect()).unwrap_or_default();
                let mut caps = Map::new();
                let mut ic = Map::new();
                // Every flag is written, so a model listed as text-only is
                // told apart from one the registry knows nothing about.
                for (k, n) in [("vision", "image"), ("audio", "audio"), ("video", "video")] {
                    ic.insert(k.into(), Value::Bool(inp.contains(&n)));
                }
                caps.insert("input".into(), Value::Object(ic));
                let (oi, oa, ov) = (out.contains(&"image"), out.contains(&"audio"), out.contains(&"video"));
                if oi || oa || ov {
                    caps.insert("output".into(), json!({"text": out.contains(&"text"), "image": oi, "audio": oa, "video": ov}));
                }
                if !caps.is_empty() {
                    entry.insert("capabilities".into(), Value::Object(caps));
                }
            }
            if let Some(Value::Object(limit)) = m.get("limit") {
                let mut l = Map::new();
                if let Some(c) = pos_int(limit.get("context")) {
                    l.insert("context_length".into(), c.into());
                }
                if let Some(c) = pos_int(limit.get("input")) {
                    l.insert("max_input_tokens".into(), c.into());
                }
                if let Some(c) = pos_int(limit.get("output")) {
                    l.insert("max_completion_tokens".into(), c.into());
                }
                if !l.is_empty() {
                    entry.insert("limits".into(), Value::Object(l));
                }
            }
            if let Some(Value::Object(cost)) = m.get("cost") {
                let mut c = price_fields(cost);
                // Context tiers: a higher price once a request passes `size`
                // tokens. `context_over_200k` repeats the last tier for old
                // readers and is not read.
                let tiers: Vec<Value> = cost
                    .get("tiers")
                    .and_then(|v| v.as_array())
                    .into_iter()
                    .flatten()
                    .filter_map(|t| {
                        let tier = t.get("tier")?;
                        if tier.get("type").and_then(|v| v.as_str()).is_some_and(|ty| ty != "context") {
                            return None;
                        }
                        let size = tier.get("size")?.as_i64().filter(|n| *n >= 0)?;
                        let mut p = price_fields(t.as_object()?);
                        p.insert("above".into(), size.into());
                        Some(Value::Object(p))
                    })
                    .collect();
                if !tiers.is_empty() {
                    c.insert("tiers".into(), Value::Array(tiers));
                }
                if !c.is_empty() {
                    entry.insert("cost".into(), Value::Object(c));
                }
            }
            let mut f = Map::new();
            for k in ["tool_call", "attachment", "temperature", "reasoning"] {
                if let Some(b) = m.get(k).and_then(|v| v.as_bool()) {
                    f.insert(k.into(), Value::Bool(b));
                }
            }
            for k in ["status", "release_date"] {
                if let Some(s) = m.get(k).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    f.insert(k.into(), Value::String(s.into()));
                }
            }
            if !f.is_empty() {
                entry.insert("features".into(), Value::Object(f));
            }
            if let Some(Value::Array(opts)) = m.get("reasoning_options") {
                let mut levels: Vec<String> = vec![];
                let (mut budget, mut toggle) = (false, false);
                for o in opts {
                    match o.get("type").and_then(|v| v.as_str()) {
                        Some("budget_tokens") => budget = true,
                        Some("toggle") => toggle = true,
                        Some("effort") => {
                            if let Some(vals) = o.get("values").and_then(|v| v.as_array()) {
                                for v in vals.iter().filter_map(|v| v.as_str()) {
                                    if !v.is_empty() && !levels.iter().any(|l| l == v) {
                                        levels.push(v.into());
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
                // A budget with no effort values becomes the budget ladder.
                // A model that also toggles keeps Off alone unless it is
                // Claude: only the Messages adapter turns a level into a
                // token budget, and others send an effort word such a model
                // refuses (Gemini 2.5 rejects `thinkingLevel`).
                if levels.is_empty() && budget && (!toggle || mid.to_lowercase().contains("claude")) {
                    levels = ["none", "low", "medium", "high"].map(String::from).to_vec();
                }
                if toggle && !levels.iter().any(|l| l == "none") {
                    levels.insert(0, "none".into());
                }
                if !levels.is_empty() {
                    entry.insert("thinking".into(), json!({"levels": levels}));
                }
            }
            // transport
            if src_pid == "amazon-bedrock" {
                // `_mantle_transport(model["provider"])`.
                if let Some(mp) = m.get("provider").and_then(|v| v.as_object()) {
                    let variant = match mp.get("api").and_then(|v| v.as_str()) {
                        Some("https://bedrock-mantle.${AWS_REGION}.api.aws/v1") => Some("default"),
                        Some("https://bedrock-mantle.${AWS_REGION}.api.aws/openai/v1") => Some("openai"),
                        _ => None,
                    };
                    if let (Some(v), Some("responses")) = (variant, mp.get("shape").and_then(|s| s.as_str())) {
                        entry.insert("transport".into(), json!({"endpoint_variant": v, "api_family": "responses"}));
                    }
                }
            } else if src_pid == "opencode" || src_pid == "opencode-go" {
                let documented = match format!("{src_pid}:{mid}").as_str() {
                    "opencode:grok-build-0.1" => Some("responses"),
                    "opencode-go:grok-4.5" => Some("chat_completions"),
                    _ => None,
                };
                let family = documented.unwrap_or_else(|| {
                    let pkg = m
                        .get("provider")
                        .and_then(|mp| mp.get("npm"))
                        .and_then(|v| v.as_str())
                        .or_else(|| p.get("npm").and_then(|v| v.as_str()))
                        .unwrap_or("@ai-sdk/openai-compatible");
                    match pkg {
                        "@ai-sdk/anthropic" => "messages",
                        "@ai-sdk/google" => "generate_content",
                        "@ai-sdk/openai" => "responses",
                        _ => "chat_completions",
                    }
                });
                entry.insert("transport".into(), json!({"endpoint_variant": "default", "api_family": family}));
            }
            if !entry.is_empty() {
                reg.insert(format!("{pid}:{mid}").to_lowercase(), Value::Object(entry));
            }
        }
    }
    reg
}

fn cache_path() -> PathBuf {
    appv3_core::settings().cache_dir.join("models-dev.json")
}

fn overlay_path() -> PathBuf {
    appv3_core::settings().config_dir.join("model_registry.yaml")
}

fn read_models_dev() -> Option<Value> {
    let text = std::fs::read_to_string(cache_path()).ok()?;
    serde_json::from_str(&text).ok()
}

fn load_overlay() -> Registry {
    let Ok(text) = std::fs::read_to_string(overlay_path()) else { return Registry::new() };
    use appv3_core::pyyaml::Py;
    let parsed = match appv3_core::pyyaml::safe_load_py(&text) {
        Ok(p) if !p.truthy() => Py::Dict(vec![]),
        Ok(p) => p,
        Err(e) => {
            tracing::warn!("failed to read model registry overlay ({e})");
            return Registry::new();
        }
    };
    // `_coerce_registry`: keep `str` keys with mapping values.
    let mut reg = Registry::new();
    match parsed {
        Py::Dict(items) => {
            for (k, v) in items {
                match (k, &v) {
                    (Py::Str(k), Py::Dict(_)) => {
                        reg.insert(k.to_lowercase(), v.to_json());
                    }
                    (k, _) => tracing::warn!("model_registry.yaml: skipping malformed entry key={}", k.json_key()),
                }
            }
        }
        _ => tracing::warn!("model_registry.yaml did not parse to a mapping; ignoring"),
    }
    reg
}

/// Build the merged registry from explicit sources (testable).
pub fn build_registry(models_dev: Option<&Value>, overlay: &Registry) -> Registry {
    build_registry_with(models_dev, &Registry::new(), overlay)
}

/// `load_model_registry` with the provider-owned runtime overlay (Codex
/// context limits) applied after aliasing and before the user overlay.
pub fn build_registry_with(models_dev: Option<&Value>, provider_overlay: &Registry, overlay: &Registry) -> Registry {
    build_registry_parts(models_dev, provider_overlay, overlay).0
}

/// [`build_registry_with`], and the keys models.dev gave it (aliases
/// included): what a self-hosted model may match.
fn build_registry_parts(models_dev: Option<&Value>, provider_overlay: &Registry, overlay: &Registry) -> (Registry, HashSet<String>) {
    let md = models_dev.map(normalize_models_dev).unwrap_or_default();
    let mut reg = Registry::new();
    for (k, v) in &md {
        merge_into(&mut reg, k, v);
    }
    reg = apply_aliases(&reg, true);
    let from_models_dev = reg.keys().cloned().collect();
    for (k, v) in overlay {
        merge_into(&mut reg, k, v);
    }
    reg = apply_aliases(&reg, true);
    for (k, v) in overlay {
        merge_into(&mut reg, k, v);
    }
    for (k, v) in provider_overlay {
        merge_into(&mut reg, k, v);
    }
    for (k, v) in overlay {
        merge_into(&mut reg, k, v);
    }
    apply_same_as(&mut reg);
    (reg, from_models_dev)
}

/// Put each `same_as` source's entry under the entry that names it.
fn apply_same_as(reg: &mut Registry) {
    let pins: Vec<(String, String)> = reg.iter().filter_map(|(k, v)| Some((k.clone(), v.get("same_as")?.as_str()?.to_lowercase()))).filter(|(_, s)| !s.is_empty()).collect();
    for (key, source) in pins {
        let Some(src) = reg.get(&source).map(self_hosted::inheritable) else {
            tracing::warn!("model_registry.yaml: {key} is the same as {source}, which the registry does not list");
            continue;
        };
        let merged = deep_merge(&src, &reg[&key]);
        reg.insert(key, merged);
    }
}

pub fn load_model_registry() -> Arc<Registry> {
    // Plugin bundles add providers (and the model aliases they declare) and
    // remove them again: a registry built for another set is rebuilt.
    let providers = crate::plugin::bundle_registry_fingerprint();
    if let Some((built_for, reg)) = REGISTRY.read().unwrap().as_ref() {
        if built_for.is_none_or(|f| f == providers) {
            return reg.clone();
        }
    }
    let mut provider_overlay: Registry = crate::codex::model_registry_overlay(crate::codex::cached_catalog().as_ref()).into_iter().collect();
    provider_overlay.extend(crate::grok::model_registry_overlay(crate::grok::cached_catalog().as_ref()));
    provider_overlay.extend(self_hosted::reported_overlay());
    provider_overlay.extend(crate::hosted_model::model_registry_overlay());
    let (reg, matchable) = build_registry_parts(read_models_dev().as_ref(), &provider_overlay, &load_overlay());
    let reg = Arc::new(reg);
    self_hosted::set_matchable(&reg, matchable);
    *REGISTRY.write().unwrap() = Some((Some(providers), reg.clone()));
    reg
}

pub fn clear_model_registry_caches() {
    *REGISTRY.write().unwrap() = None;
}

/// Keep what a self-hosted server's model list (`GET {base}/models`)
/// reports about its models, such as each one's context limit, and rebuild
/// the registry with it.
pub fn remember_self_hosted_models(list: &Value) {
    self_hosted::remember_reported_limits(list);
    clear_model_registry_caches();
}

/// Load models.dev data and refresh the model registry.
pub async fn refresh_model_registry(force: bool) {
    let s = appv3_core::settings();
    if !s.model_registry_refresh {
        return;
    }
    let path = cache_path();
    let mut fresh = false;
    if !force {
        if let Ok(meta) = std::fs::metadata(&path) {
            if let Ok(age) = meta.modified().map(|m| m.elapsed().unwrap_or_default()) {
                fresh = age.as_secs() < MODELS_DEV_CACHE_TTL_SECONDS;
            }
        }
    }
    if fresh {
        let _ = crate::codex::load_catalog(force).await;
        let _ = crate::grok::load_catalog(force).await;
        clear_model_registry_caches();
        return;
    }
    let client = crate::http::client_builder().timeout(std::time::Duration::from_secs(5)).build();
    let fetched = match client {
        Ok(c) => match c.get(MODELS_DEV_URL).send().await.and_then(|r| r.error_for_status()) {
            Ok(r) => r.json::<Value>().await.ok(),
            Err(e) => {
                tracing::warn!("failed to fetch models.dev registry ({e})");
                None
            }
        },
        Err(_) => None,
    };
    if let Some(v) = fetched {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&path, serde_json::to_string(&v).unwrap_or_default());
    }
    // `refresh_runtime_model_metadata(force)`.
    let _ = crate::codex::load_catalog(force).await;
    let _ = crate::grok::load_catalog(force).await;
    clear_model_registry_caches();
}

// ── metadata resolution ─────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ModelLimits {
    pub context_length: Option<i64>,
    pub max_input_tokens: Option<i64>,
    pub max_completion_tokens: Option<i64>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ModelCost {
    pub input: Option<f64>,
    pub output: Option<f64>,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
    /// Prices for a long context: `(size, prices)`, used once a request's
    /// prompt passes `size` tokens. See [`ModelCost::for_context`].
    pub tiers: Vec<(i64, ModelCost)>,
}

impl ModelCost {
    fn priced(&self) -> bool {
        self.input.is_some() || self.output.is_some()
    }

    /// The prices for a request whose prompt (cached tokens included) is
    /// `context` tokens long: those of the largest tier it passes, falling
    /// back to the base price for any the tier does not list.
    pub fn for_context(&self, context: i64) -> ModelCost {
        let Some((_, t)) = self.tiers.iter().filter(|(size, _)| context > *size).max_by_key(|(size, _)| *size) else {
            return self.clone();
        };
        ModelCost {
            input: t.input.or(self.input),
            output: t.output.or(self.output),
            cache_read: t.cache_read.or(self.cache_read),
            cache_write: t.cache_write.or(self.cache_write),
            tiers: vec![],
        }
    }
}

const BARE_PREF: &[&str] = &["openai", "anthropic", "google", "googlegenai", "deepseek", "xai", "zai", "codex", "meta", "mistral", "groq"];

fn cost_of(v: &Value) -> ModelCost {
    let c = v.get("cost");
    let prices = |c: Option<&Value>| {
        let f = |k: &str| c.and_then(|c| c.get(k)).filter(|v| v.is_number()).and_then(|v| v.as_f64());
        ModelCost { input: f("input"), output: f("output"), cache_read: f("cache_read"), cache_write: f("cache_write"), tiers: vec![] }
    };
    let tiers = c.and_then(|c| c.get("tiers")).and_then(|t| t.as_array()).into_iter().flatten().filter_map(|t| Some((t.get("above")?.as_i64()?, prices(Some(t))))).collect();
    ModelCost { tiers, ..prices(c) }
}

/// The raw registry entry for a model.
pub fn get_model_entry(model_id: Option<&str>) -> Option<Value> {
    let id = model_id.filter(|s| !s.is_empty())?.to_lowercase();
    let reg = load_model_registry();
    if let Some(v) = self_hosted_entry(&reg, &id) {
        return v;
    }
    if let Some(v) = reg.get(&id) {
        return Some(v.clone());
    }
    if id.contains(':') {
        return None;
    }
    for p in BARE_PREF {
        if let Some(v) = reg.get(&format!("{p}:{id}")) {
            if cost_of(v).priced() {
                return Some(v.clone());
            }
        }
    }
    let suffix = format!(":{id}");
    for (k, v) in reg.iter() {
        if k.ends_with(&suffix) && cost_of(v).priced() {
            return Some(v.clone());
        }
    }
    reg.iter().find(|(k, _)| k.ends_with(&suffix)).map(|(_, v)| v.clone())
}

/// `Some(entry)` for a self-hosted model id (lowercase), `None` for others.
fn self_hosted_entry(reg: &Arc<Registry>, id: &str) -> Option<Option<Value>> {
    let served = id.strip_prefix(self_hosted::PROVIDER)?.strip_prefix(':')?;
    Some(self_hosted::entry(reg, id, || self_hosted::cached_match(reg, served)))
}

pub fn get_model_limits(model_id: Option<&str>) -> ModelLimits {
    let Some(v) = get_model_entry(model_id) else { return ModelLimits::default() };
    let l = v.get("limits");
    let g = |k: &str| pos_int(l.and_then(|l| l.get(k)));
    ModelLimits { context_length: g("context_length"), max_input_tokens: g("max_input_tokens"), max_completion_tokens: g("max_completion_tokens") }
}

pub fn get_model_cost(model_id: Option<&str>) -> ModelCost {
    if let Some(c) = deepseek_peak_cost(model_id) {
        return c;
    }
    if let Some(c) = model_id.and_then(|id| hosted_list_price(&load_model_registry(), &id.to_lowercase())) {
        return c;
    }
    get_model_entry(model_id).map(|v| cost_of(&v)).unwrap_or_default()
}

/// The list price of the hosted model (`agentd:<served id>`, lowercase): the
/// same model's models.dev entry, matched by name as a self-hosted model is,
/// so a session shows what it would cost through a provider's API. Only the
/// price is taken: the gate, not the match, decides context and thinking.
fn hosted_list_price(reg: &Arc<Registry>, id: &str) -> Option<ModelCost> {
    let served = id.strip_prefix(crate::hosted_model::PROVIDER_ID)?.strip_prefix(':')?;
    self_hosted::entry(reg, id, || self_hosted::cached_match(reg, served)).map(|v| cost_of(&v))
}

/// The price in effect at `at`: [`get_model_cost`], except that DeepSeek's
/// own models cost half outside its peak hours.
pub fn get_model_cost_at(model_id: Option<&str>, at: DateTime<Utc>) -> ModelCost {
    match deepseek_peak_cost(model_id) {
        Some(peak) if deepseek_off_peak(at) => ModelCost {
            input: peak.input.map(|p| p / 2.0),
            output: peak.output.map(|p| p / 2.0),
            cache_read: peak.cache_read.map(|p| p / 2.0),
            cache_write: peak.cache_write.map(|p| p / 2.0),
            tiers: vec![],
        },
        Some(peak) => peak,
        None => get_model_cost(model_id),
    }
}

/// DeepSeek's peak prices (USD per 1M tokens), from
/// <https://api-docs.deepseek.com/quick_start/pricing>. models.dev lists the
/// off-peak price as the base, so its DeepSeek entries are not used. The
/// retired `deepseek-v4-flash` names are served and billed as Flash.
fn deepseek_peak_cost(model_id: Option<&str>) -> Option<ModelCost> {
    let (p, m) = model_id?.split_once(':')?;
    if !p.eq_ignore_ascii_case("deepseek") {
        return None;
    }
    let (input, output, cache_read) = match m.to_lowercase().as_str() {
        "deepseek-flash" | "deepseek-v4-flash" | "deepseek-v4-flash-vision-exp" => (0.30, 1.20, 0.006),
        "deepseek-v4-pro" => (1.32, 3.96, 0.044),
        _ => return None,
    };
    Some(ModelCost { input: Some(input), output: Some(output), cache_read: Some(cache_read), ..Default::default() })
}

/// DeepSeek's peak hours are 01:00–04:00 and 06:00–10:00 UTC, Monday to
/// Friday; everything else costs half. Chinese public holidays are also
/// off-peak, but are not tracked here, so those days are priced as peak.
fn deepseek_off_peak(at: DateTime<Utc>) -> bool {
    let weekend = matches!(at.weekday(), Weekday::Sat | Weekday::Sun);
    weekend || !matches!(at.hour(), 1..=3 | 6..=9)
}

pub fn get_model_thinking_levels(model_id: Option<&str>) -> Vec<String> {
    get_model_entry(model_id)
        .and_then(|v| v.get("thinking").and_then(|t| t.get("levels")).and_then(|l| l.as_array()).cloned())
        .map(|a| a.into_iter().filter_map(|x| x.as_str().map(String::from)).collect())
        .unwrap_or_default()
}

/// Thinking levels from least to most, for fitting a saved level to a model.
const THINKING_LADDER: [&str; 7] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];

/// The level a request sends for `level` on a model with these `levels`
/// (the registry's list). A level the model lists is sent as is. Off
/// (`none`/`off`) on a model that cannot turn thinking off becomes its
/// lowest level; any other unlisted level becomes the nearest listed one at
/// or above it, else the highest. A model with no listed levels gets `level`
/// unchanged, so the provider's own default rule decides.
pub fn fit_thinking_level(levels: &[String], level: &str) -> String {
    let level = if level == "off" { "none" } else { level };
    let listed: Vec<&str> = levels.iter().map(String::as_str).filter(|l| *l != "__none__").collect();
    if listed.is_empty() || listed.contains(&level) {
        return level.to_string();
    }
    let rank = |l: &str| THINKING_LADDER.iter().position(|x| *x == l);
    let Some(wanted) = rank(level) else { return level.to_string() };
    let mut ranked: Vec<(usize, &str)> = listed.iter().filter_map(|l| rank(l).map(|r| (r, *l))).collect();
    ranked.sort();
    ranked.iter().find(|(r, _)| *r >= wanted).or(ranked.last()).map(|(_, l)| l.to_string()).unwrap_or_else(|| level.to_string())
}

/// Returns `api_family` when the catalog defines a transport.
pub fn get_model_transport(model_id: Option<&str>) -> Option<String> {
    get_model_entry(model_id)?.get("transport")?.get("api_family")?.as_str().map(String::from)
}

/// `(endpoint_variant, api_family)` when the catalog defines a valid transport.
pub fn get_model_transport_full(model_id: Option<&str>) -> Option<(String, String)> {
    let t = get_model_entry(model_id)?.get("transport")?.clone();
    let v = t.get("endpoint_variant")?.as_str()?.to_string();
    let f = t.get("api_family")?.as_str()?.to_string();
    (matches!(v.as_str(), "default" | "openai") && matches!(f.as_str(), "chat_completions" | "generate_content" | "messages" | "responses")).then_some((v, f))
}

/// Model capabilities as a JSON object: exact match only, except that a
/// self-hosted model takes its match's.
pub fn capabilities_dict(model_id: Option<&str>) -> Value {
    let caps = registry_capabilities(model_id);
    let i = caps.get("input").cloned().unwrap_or(json!({}));
    let o = caps.get("output").cloned().unwrap_or(json!({}));
    let b = |v: &Value, k: &str, d: bool| v.get(k).and_then(|x| x.as_bool()).unwrap_or(d);
    json!({
        "input": {"vision": b(&i, "vision", false), "document_text": b(&i, "document_text", true), "audio": b(&i, "audio", false), "video": b(&i, "video", false)},
        "output": {"text": b(&o, "text", true), "image": b(&o, "image", false), "audio": b(&o, "audio", false), "video": b(&o, "video", false)},
    })
}

fn registry_capabilities(model_id: Option<&str>) -> Value {
    let reg = load_model_registry();
    let id = model_id.map(str::to_lowercase).unwrap_or_default();
    let entry = self_hosted_entry(&reg, &id).unwrap_or_else(|| reg.get(&id).cloned());
    entry.and_then(|v| v.get("capabilities").cloned()).unwrap_or(json!({}))
}

/// Whether images may go to `model_id`: false only when the registry lists
/// its inputs without images, or its provider refused a request that carried
/// them ([`mark_text_only`]). A model the registry does not describe may take
/// them, and its provider says so if it does not.
pub fn may_take_images(model_id: Option<&str>) -> bool {
    if model_id.is_some_and(|id| TEXT_ONLY.read().unwrap().contains(&id.to_lowercase())) {
        return false;
    }
    takes_images(&registry_capabilities(model_id))
}

/// Models whose provider refused a request with images, while a request
/// without them went through. Kept in memory only: a provider that adds
/// image input is used again after a restart.
static TEXT_ONLY: std::sync::LazyLock<std::sync::RwLock<std::collections::HashSet<String>>> = std::sync::LazyLock::new(Default::default);

/// Sends no more images to `model_id` in this process.
pub fn mark_text_only(model_id: &str) {
    tracing::info!("model_marked_text_only model={model_id}");
    TEXT_ONLY.write().unwrap().insert(model_id.to_lowercase());
}

/// What a model that cannot view images reads in place of one. `label` names
/// the image, as `Image: chart.png`.
pub fn no_images_note(label: &str, model_id: Option<&str>) -> String {
    let model = model_id.unwrap_or("This model");
    format!("[{label}] {model} can't view images. Get what you need from it another way (OCR, image tools, or the data it was made from), or ask the user what it shows.")
}

fn takes_images(caps: &Value) -> bool {
    caps.pointer("/input/vision").and_then(Value::as_bool).unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_saved_level_fits_the_levels_the_model_lists() {
        let l = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let gpt6 = l(&["low", "medium", "high", "xhigh"]);
        assert_eq!(fit_thinking_level(&gpt6, "none"), "low", "a model that cannot turn thinking off runs at its lowest level");
        assert_eq!(fit_thinking_level(&gpt6, "off"), "low");
        assert_eq!(fit_thinking_level(&gpt6, "minimal"), "low");
        assert_eq!(fit_thinking_level(&gpt6, "high"), "high");
        assert_eq!(fit_thinking_level(&l(&["low", "medium", "high"]), "max"), "high", "above the top level: the top level");
        assert_eq!(fit_thinking_level(&l(&["none", "low", "high"]), "off"), "none");
        assert_eq!(fit_thinking_level(&[], "none"), "none", "an unlisted model keeps the level for the provider's own rule");
        assert_eq!(fit_thinking_level(&gpt6, "turbo"), "turbo", "an unknown word passes through");
    }

    #[test]
    fn normalizes_models_dev_with_aliases() {
        let md = json!({
            "google": {"id": "google", "models": {"gemini-x": {"id": "gemini-x", "limit": {"context": 1000, "output": 100},
              "cost": {"input": 1.0, "output": 2}, "modalities": {"input": ["text", "image"], "output": ["text"]},
              "reasoning_options": [{"type": "budget_tokens"}]}}},
            "openai": {"models": {"gpt-z": {"cost": {"input": 3}}}}
        });
        let reg = build_registry(Some(&md), &Registry::new());
        let g = &reg["googlegenai:gemini-x"];
        assert_eq!(g["limits"]["context_length"], 1000);
        assert_eq!(g["capabilities"]["input"]["vision"], true);
        assert_eq!(g["thinking"]["levels"], json!(["none", "low", "medium", "high"]));
        // codex inherits openai metadata via metadata_source_provider
        assert!(reg.contains_key("codex:gpt-z"));
    }

    #[test]
    fn images_stay_away_only_from_a_model_listed_as_text_only() {
        let md = json!({"amazon-bedrock": {"id": "amazon-bedrock", "models": {
            "text-only": {"modalities": {"input": ["text"], "output": ["text"]}},
            "sees": {"modalities": {"input": ["text", "image"], "output": ["text"]}},
            "undescribed": {"cost": {"input": 1}}
        }}});
        let reg = build_registry(Some(&md), &Registry::new());
        let caps = |id: &str| reg[id].get("capabilities").cloned().unwrap_or(json!({}));
        assert!(!takes_images(&caps("bedrock:text-only")));
        assert!(takes_images(&caps("bedrock:sees")));
        assert!(takes_images(&caps("bedrock:undescribed")), "no modalities listed: the provider decides");
        assert!(takes_images(&json!({})), "a model the registry does not list");
    }

    /// A Claude model that switches thinking on and off and takes a budget
    /// (Haiku 4.5) lists every budget level, not only Off: a saved High must
    /// not be fitted down to no thinking. Gemini 2.5 takes the same options
    /// but rejects the level the Gemini adapter sends, so it keeps Off alone.
    #[test]
    fn a_toggle_with_a_budget_lists_the_budget_levels() {
        let opts = json!([{"type": "toggle"}, {"type": "budget_tokens", "min": 1024}]);
        let md = json!({
            "anthropic": {"models": {"claude-haiku-4-5": {"reasoning_options": opts}}},
            "amazon-bedrock": {"models": {"global.anthropic.claude-haiku-4-5-20251001-v1:0": {"reasoning_options": opts}}},
            "google": {"models": {"gemini-2.5-flash": {"reasoning_options": opts}}}
        });
        let reg = build_registry(Some(&md), &Registry::new());
        assert_eq!(reg["anthropic:claude-haiku-4-5"]["thinking"]["levels"], json!(["none", "low", "medium", "high"]));
        assert_eq!(reg["bedrock:global.anthropic.claude-haiku-4-5-20251001-v1:0"]["thinking"]["levels"], json!(["none", "low", "medium", "high"]));
        assert_eq!(reg["googlegenai:gemini-2.5-flash"]["thinking"]["levels"], json!(["none"]));
    }

    #[test]
    fn both_cloudflare_models_dev_lists_map_onto_cf() {
        let md = json!({
            "cloudflare-workers-ai": {"id": "cloudflare-workers-ai", "models": {"@cf/deepseek-ai/deepseek-v4.1-flash-1017": {
                "id": "@cf/deepseek-ai/deepseek-v4.1-flash-1017", "tool_call": true, "limit": {"context": 1048576, "output": 1048576}, "cost": {"input": 0.1, "output": 0.4}}}},
            "cloudflare-ai-gateway": {"id": "cloudflare-ai-gateway", "models": {"openai/gpt-4.1": {"id": "openai/gpt-4.1", "limit": {"context": 1047576, "output": 32768}}}}
        });
        let reg = build_registry(Some(&md), &Registry::new());
        let w = &reg["cf:@cf/deepseek-ai/deepseek-v4.1-flash-1017"];
        assert_eq!(w["limits"]["context_length"], 1048576);
        assert_eq!(w["features"]["tool_call"], true);
        assert_eq!(w["cost"]["input"], 0.1);
        assert_eq!(reg["cf:openai/gpt-4.1"]["limits"]["context_length"], 1047576);
        assert!(!reg.keys().any(|k| k.starts_with("cloudflare-")), "no unaliased cloudflare keys");
    }

    fn utc(y: i32, m: u32, d: u32, h: u32, min: u32) -> DateTime<Utc> {
        use chrono::TimeZone;
        Utc.with_ymd_and_hms(y, m, d, h, min, 0).unwrap()
    }

    fn cost(input: f64, output: f64, cache_read: f64) -> ModelCost {
        ModelCost { input: Some(input), output: Some(output), cache_read: Some(cache_read), ..Default::default() }
    }

    fn tiered_registry() -> Registry {
        let md = json!({"anthropic": {"id": "anthropic", "models": {"small": {"id": "small", "cost": {
            "input": 0.1, "output": 0.5, "cache_read": 0.01, "cache_write": 0.125,
            "tiers": [
                {"input": 0.8, "output": 4.0, "cache_read": 0.08, "tier": {"type": "context", "size": 200000}},
                {"input": 0.5, "output": 2.5, "cache_read": 0.05, "cache_write": 0.625, "tier": {"type": "context", "size": 100000}}
            ],
            "context_over_200k": {"input": 9.0, "output": 9.0}
        }}}}});
        build_registry(Some(&md), &Registry::new())
    }

    #[test]
    fn a_long_context_pays_the_price_of_the_largest_tier_it_passes() {
        let base = cost_of(&tiered_registry()["anthropic:small"]);
        let at = |context| {
            let c = base.for_context(context);
            (c.input, c.output, c.cache_read, c.cache_write)
        };
        assert_eq!(at(0), (Some(0.1), Some(0.5), Some(0.01), Some(0.125)));
        assert_eq!(at(100_000), (Some(0.1), Some(0.5), Some(0.01), Some(0.125)), "a tier starts past its size");
        assert_eq!(at(100_001), (Some(0.5), Some(2.5), Some(0.05), Some(0.625)));
        // The 200k tier lists no cache_write price: the base price stands.
        assert_eq!(at(250_000), (Some(0.8), Some(4.0), Some(0.08), Some(0.125)));
    }

    #[test]
    fn a_model_without_tiers_costs_the_same_at_any_context() {
        let flat = cost(1.0, 2.0, 0.1);
        assert_eq!(flat.for_context(5_000_000), flat);
    }

    #[test]
    fn deepseek_peak_hours_are_weekday_mornings_utc() {
        // Monday 2026-10-26.
        for (h, min) in [(1, 0), (2, 0), (3, 59), (6, 0), (9, 59)] {
            assert!(!deepseek_off_peak(utc(2026, 10, 26, h, min)), "{h}:{min:02} is peak");
        }
        for (h, min) in [(0, 59), (4, 0), (5, 0), (10, 0), (12, 0), (23, 0)] {
            assert!(deepseek_off_peak(utc(2026, 10, 26, h, min)), "{h}:{min:02} is off-peak");
        }
        // Friday morning is peak; all of Saturday is off-peak.
        assert!(!deepseek_off_peak(utc(2026, 10, 23, 2, 0)));
        assert!(deepseek_off_peak(utc(2026, 10, 24, 2, 0)));
    }

    #[test]
    fn deepseek_uses_the_official_peak_prices_and_halves_them_off_peak() {
        let peak = utc(2026, 10, 26, 2, 0);
        let off = utc(2026, 10, 24, 2, 0);
        for m in ["deepseek:deepseek-flash", "deepseek:deepseek-v4-flash", "DeepSeek:deepseek-v4-flash-vision-exp"] {
            assert_eq!(get_model_cost_at(Some(m), peak), cost(0.30, 1.20, 0.006), "{m}");
            assert_eq!(get_model_cost_at(Some(m), off), cost(0.15, 0.60, 0.003), "{m}");
            assert_eq!(get_model_cost(Some(m)), cost(0.30, 1.20, 0.006), "{m} lists the peak price");
        }
        assert_eq!(get_model_cost_at(Some("deepseek:deepseek-v4-pro"), peak), cost(1.32, 3.96, 0.044));
        assert_eq!(get_model_cost_at(Some("deepseek:deepseek-v4-pro"), off), cost(0.66, 1.98, 0.022));
    }

    #[test]
    fn only_the_deepseek_table_gets_the_off_peak_discount() {
        let off = utc(2026, 10, 24, 2, 0);
        // Registry prices (a future DeepSeek model, another provider) are used as listed.
        for m in ["deepseek:deepseek-v9", "openrouter:deepseek/deepseek-v4-flash", "openai:gpt-5"] {
            assert_eq!(get_model_cost_at(Some(m), off), get_model_cost(Some(m)), "{m}");
        }
    }

    #[test]
    fn the_hosted_model_costs_the_list_price_of_the_same_model() {
        let md = json!({
            "alibaba": {"id": "alibaba", "models": {"qwen4-35b-a3b": {"id": "qwen4-35b-a3b", "cost": {"input": 0.06, "output": 0.36, "cache_read": 0.003}}}},
            "openrouter": {"id": "openrouter", "models": {"qwen/qwen4-35b-a3b": {"id": "qwen/qwen4-35b-a3b", "cost": {"input": 0.02, "output": 0.15}}}},
        });
        let reg = Arc::new(build_registry(Some(&md), &Registry::new()));
        assert_eq!(hosted_list_price(&reg, "agentd:qwen4-35b-a3b"), Some(cost(0.06, 0.36, 0.003)), "the maker's price");
        assert_eq!(hosted_list_price(&reg, "agentd:my-finetune"), None, "no match, no price");
        assert_eq!(hosted_list_price(&reg, "openrouter:qwen/qwen4-35b-a3b"), None, "only the hosted provider");

        // The user's own entry wins field by field; what it leaves out comes from the match.
        let mut overlay = Registry::new();
        overlay.insert("agentd:qwen4-35b-a3b".into(), json!({"cost": {"input": 1.0}}));
        let reg = Arc::new(build_registry(Some(&md), &overlay));
        assert_eq!(hosted_list_price(&reg, "agentd:qwen4-35b-a3b"), Some(cost(1.0, 0.36, 0.003)), "the user's input price over the maker's");
    }
}
