//! Metadata for models on a self-hosted server (`local:<served id>`).
//!
//! A server names a model whatever it likes (`Qwen/Qwen4-35B-A3B-FP8`,
//! `qwen4:35b-a3b`, `qwen4-35b-a3b-q4_k_m.gguf`), so a `local:` model with
//! no registry entry of its own takes the entry of the same model elsewhere
//! in the registry: thinking levels, limits, tool support and list prices.
//! Only the cached registry is read; nothing is fetched.
//!
//! Matching: both names go through [`normalize`] and must then be equal.
//! Only entries from models.dev count, never another provider's entry in
//! the user overlay. Among the entries that match, the maker's own (by name prefix,
//! [`MAKERS`]) wins, then Hugging Face's (open-weight models listed under
//! their repository names), then OpenRouter's, then the first key in sort
//! order, so the choice is stable across runs.
//!
//! The user overlay (`model_registry.yaml`) still decides:
//! - `local:<id>: {same_as: "<provider>:<model>"}` pins the source and skips
//!   the automatic match (resolved in `build_registry_with`);
//! - `same_as` set to anything else (`null`, `""`) turns the match off;
//! - other fields of a `local:<id>` entry apply on top of the match.
//!
//! An inherited entry never carries `transport`: that says how to reach a
//! hosted provider, not this server.
//!
//! The context limit the server itself reports in its model list wins over
//! the inherited one (a server is often started with less context than the
//! model supports): [`remember_reported_limits`] keeps it from the list the
//! app fetches, and [`reported_overlay`] puts it in the registry as the
//! model's own entry, under the user overlay.

use super::{deep_merge, pos_int, provider_id_aliases, Registry};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

/// The provider whose models take metadata from a matching entry.
pub(super) const PROVIDER: &str = "local";

/// Model-name prefix → the models.dev id of the lab that makes it.
const MAKERS: &[(&str, &str)] = &[
    ("qwen", "alibaba"),
    ("qwq", "alibaba"),
    ("deepseek", "deepseek"),
    ("gpt-oss", "openai"),
    ("gemma", "google"),
    ("llama", "meta"),
    ("mistral", "mistral"),
    ("ministral", "mistral"),
    ("devstral", "mistral"),
    ("magistral", "mistral"),
    ("kimi", "moonshotai"),
    ("glm", "zai"),
    ("minimax", "minimax"),
    ("nemotron", "nvidia"),
];

/// Catalogs tried after the maker, in order.
const FALLBACKS: &[&str] = &["huggingface", "openrouter"];

/// Name segments that say how a model is served, not which model it is.
fn is_serving_suffix(seg: &str) -> bool {
    if matches!(seg, "fp8" | "fp16" | "bf16" | "awq" | "gptq" | "int4" | "int8" | "nvfp4" | "mxfp4" | "gguf" | "mlx" | "4bit" | "8bit") {
        return true;
    }
    // llama.cpp quantizations: q4_k_m, q8_0, iq4_xs.
    let q = seg.strip_prefix('i').unwrap_or(seg);
    q.strip_prefix('q').is_some_and(|r| r.starts_with(|c: char| c.is_ascii_digit()) && r.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
}

/// The bare model name: lowercase, without an `org/` prefix or path, a
/// `.gguf` extension, an Ollama `:latest` tag (another tag becomes part of
/// the name: `gpt-oss:20b` is `gpt-oss-20b`), or trailing serving suffixes
/// ([`is_serving_suffix`]). `-instruct` stays: it names a different model.
pub(super) fn normalize(id: &str) -> String {
    let mut s = id.trim().to_lowercase();
    if let Some(i) = s.rfind('/') {
        s = s[i + 1..].to_string();
    }
    if let Some(stem) = s.strip_suffix(".gguf") {
        s = stem.to_string();
    }
    if let Some((name, tag)) = s.split_once(':') {
        s = if tag == "latest" { name.to_string() } else { format!("{name}-{}", tag.replace(':', "-")) };
    }
    while let Some((stem, seg)) = s.rsplit_once('-') {
        if stem.is_empty() || !is_serving_suffix(seg) {
            break;
        }
        s = stem.to_string();
    }
    s
}

/// The registry key whose model is `served`, by the rules in the module doc,
/// among `matchable` keys (models.dev's) or, without it, all of them.
pub(super) fn best_match(reg: &Registry, matchable: Option<&HashSet<String>>, served: &str) -> Option<String> {
    let name = normalize(served);
    if name.is_empty() {
        return None;
    }
    let mut found: Vec<(&str, &str)> = reg
        .keys()
        .filter(|k| matchable.is_none_or(|m| m.contains(*k)))
        .filter_map(|k| k.split_once(':').map(|(p, m)| (k.as_str(), p, m)))
        .filter(|(_, p, m)| *p != PROVIDER && normalize(m) == name)
        .map(|(k, p, _)| (k, p))
        .collect();
    found.sort_unstable();
    let aliases = provider_id_aliases();
    let ours = |id: &str| aliases.get(id).cloned().unwrap_or_else(|| id.to_string());
    let maker = MAKERS.iter().find(|(prefix, _)| name.starts_with(prefix)).map(|(_, p)| ours(p));
    maker.into_iter().chain(FALLBACKS.iter().map(|p| ours(p))).find_map(|want| found.iter().find(|(_, p)| *p == want)).or(found.first()).map(|(k, _)| k.to_string())
}

/// The entry of `local:<served>` (`key`): its own entry over the matched
/// one's, or its own alone when it sets `same_as`. `matched` runs only when
/// a match is wanted.
pub(super) fn entry(reg: &Registry, key: &str, matched: impl FnOnce() -> Option<String>) -> Option<Value> {
    let own = reg.get(key);
    if own.is_some_and(|v| v.get("same_as").is_some()) {
        return own.cloned();
    }
    let base = matched().and_then(|k| reg.get(&k)).map(inheritable);
    match (base, own) {
        (Some(b), Some(o)) => Some(deep_merge(&b, o)),
        (b, o) => b.or_else(|| o.cloned()),
    }
}

/// `v` without what is not passed on to another provider's model.
pub(super) fn inheritable(v: &Value) -> Value {
    let mut v = v.clone();
    if let Some(o) = v.as_object_mut() {
        o.remove("transport");
        o.remove("same_as");
    }
    v
}

/// What one registry build may match, and the matches found in it so far.
#[derive(Default)]
struct Matching {
    /// The address of the registry these are for.
    registry: usize,
    matchable: Option<HashSet<String>>,
    /// Served id → matched key.
    found: HashMap<String, Option<String>>,
}

static MATCHING: Mutex<Option<Matching>> = Mutex::new(None);

/// Record the models.dev keys of a new registry build: a self-hosted model
/// matches only those, never another provider's entry in the user overlay.
pub(super) fn set_matchable(reg: &Arc<Registry>, keys: HashSet<String>) {
    *MATCHING.lock().unwrap() = Some(Matching { registry: Arc::as_ptr(reg) as usize, matchable: Some(keys), ..Default::default() });
}

/// [`best_match`], remembered per registry build: the registry has
/// thousands of keys and the same few models are looked up on every turn.
pub(super) fn cached_match(reg: &Arc<Registry>, served: &str) -> Option<String> {
    let id = Arc::as_ptr(reg) as usize;
    let mut guard = MATCHING.lock().unwrap();
    let m = guard.get_or_insert_with(Default::default);
    if m.registry != id {
        // Another build (two built at once, or a caller still holding the
        // one before): its matches differ, but models.dev's keys are the
        // same, and dropping them would match overlay entries from now on.
        *m = Matching { registry: id, matchable: m.matchable.take(), ..Default::default() };
    }
    if let Some(hit) = m.found.get(served) {
        return hit.clone();
    }
    let found = best_match(reg, m.matchable.as_ref(), served);
    m.found.insert(served.to_string(), found.clone());
    found
}

/// The context limit each model of an OpenAI-compatible `/models` answer
/// reports, by served id: `max_model_len` (vLLM, SGLang), else `meta.n_ctx`
/// (llama.cpp: the context it was started with). llama.cpp's
/// `meta.n_ctx_train` and top-level `context_length` can be the trained
/// maximum rather than what the server allocated, so they are not read.
/// Ollama and LM Studio report none in this list.
pub(super) fn reported_context_lengths(list: &Value) -> Map<String, Value> {
    let items = list.get("data").and_then(|d| d.as_array()).into_iter().flatten();
    items
        .filter_map(|m| {
            let id = m.get("id")?.as_str()?;
            let n = pos_int(m.get("max_model_len")).or_else(|| pos_int(m.get("meta").and_then(|x| x.get("n_ctx"))))?;
            Some((id.to_string(), json!(n)))
        })
        .collect()
}

fn reported_path() -> PathBuf {
    appv3_core::settings().cache_dir.join("self-hosted-models.json")
}

/// Keep the limits a fresh model list reports (replacing the last list's).
pub(super) fn remember_reported_limits(list: &Value) {
    let path = reported_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Err(e) = std::fs::write(&path, Value::Object(reported_context_lengths(list)).to_string()) {
        tracing::warn!("failed to keep the self-hosted model limits ({e})");
    }
}

/// The kept limits as registry entries (`local:<id>: {limits: …}`).
pub(super) fn reported_overlay() -> Registry {
    let kept: Map<String, Value> = std::fs::read_to_string(reported_path()).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    overlay_of(&kept)
}

fn overlay_of(kept: &Map<String, Value>) -> Registry {
    kept.iter().filter_map(|(id, n)| Some((format!("{PROVIDER}:{}", id.to_lowercase()), json!({"limits": {"context_length": pos_int(Some(n))?}})))).collect()
}

#[cfg(test)]
mod tests {
    use super::super::{build_registry, build_registry_parts, build_registry_with};
    use super::*;

    #[test]
    fn normalize_drops_org_tags_and_serving_suffixes() {
        for (served, name) in [
            ("Qwen/Qwen4-35B-A3B-FP8", "qwen4-35b-a3b"),
            ("qwen4-35b-a3b", "qwen4-35b-a3b"),
            ("Qwen4-35B-A3B-AWQ", "qwen4-35b-a3b"),
            ("qwen4-35b-a3b-gptq-int4", "qwen4-35b-a3b"),
            ("qwen4-35b-a3b:latest", "qwen4-35b-a3b"),
            ("gpt-oss:20b", "gpt-oss-20b"),
            ("qwen4:35b-a3b-q4_K_M", "qwen4-35b-a3b"),
            ("/models/Qwen4-35B-A3B-Q8_0.gguf", "qwen4-35b-a3b"),
            ("hf.co/unsloth/Qwen4-35B-A3B-GGUF:IQ4_XS", "qwen4-35b-a3b"),
            ("mlx-community/Qwen4-35B-A3B-4bit", "qwen4-35b-a3b"),
            ("Qwen4-35B-A3B-Instruct", "qwen4-35b-a3b-instruct"),
            ("fp8", "fp8"),
        ] {
            assert_eq!(normalize(served), name, "{served}");
        }
    }

    fn qwen(input: f64) -> Value {
        json!({"id": "x", "cost": {"input": input, "output": 1.0}, "limit": {"context": 1000, "output": 100}, "tool_call": true,
               "reasoning_options": [{"type": "effort", "values": ["low", "high"]}]})
    }

    fn models_dev(lists: &[(&str, &str, Value)]) -> Value {
        let mut md = serde_json::Map::new();
        for (p, m, v) in lists {
            let mut v = v.clone();
            v["id"] = json!(m);
            md.entry(p.to_string()).or_insert_with(|| json!({"id": p, "models": {}}))["models"][m] = v;
        }
        Value::Object(md)
    }

    #[test]
    fn the_makers_entry_wins_then_hugging_face_then_openrouter() {
        let all = models_dev(&[
            ("aaa-gateway", "qwen4-35b-a3b", qwen(9.0)),
            ("openrouter", "qwen/qwen4-35b-a3b", qwen(3.0)),
            ("huggingface", "Qwen/Qwen4-35B-A3B", qwen(2.0)),
            ("alibaba", "qwen4-35b-a3b", qwen(1.0)),
            ("openrouter", "qwen/qwen4-35b-a3b:free", qwen(0.0)),
        ]);
        let reg = build_registry(Some(&all), &Registry::new());
        assert_eq!(best_match(&reg, None, "Qwen/Qwen4-35B-A3B-FP8").as_deref(), Some("alibaba:qwen4-35b-a3b"));
        let mut reg = reg;
        reg.remove("alibaba:qwen4-35b-a3b");
        assert_eq!(best_match(&reg, None, "qwen4-35b-a3b").as_deref(), Some("huggingface:qwen/qwen4-35b-a3b"));
        reg.remove("huggingface:qwen/qwen4-35b-a3b");
        assert_eq!(best_match(&reg, None, "qwen4-35b-a3b").as_deref(), Some("openrouter:qwen/qwen4-35b-a3b"));
        reg.remove("openrouter:qwen/qwen4-35b-a3b");
        assert_eq!(best_match(&reg, None, "qwen4-35b-a3b").as_deref(), Some("aaa-gateway:qwen4-35b-a3b"), "then the first key");
    }

    #[test]
    fn a_matched_model_inherits_thinking_limits_tools_and_cost() {
        let reg = build_registry(Some(&models_dev(&[("alibaba", "qwen4-35b-a3b", qwen(1.0))])), &Registry::new());
        let e = entry(&reg, "local:qwen/qwen4-35b-a3b-fp8", || best_match(&reg, None, "Qwen/Qwen4-35B-A3B-FP8")).unwrap();
        assert_eq!(e["thinking"]["levels"], json!(["low", "high"]));
        assert_eq!(e["limits"]["context_length"], 1000);
        assert_eq!(e["features"]["tool_call"], true);
        assert_eq!(e["cost"]["input"], 1.0);
    }

    #[test]
    fn an_unknown_model_stays_unknown() {
        let reg = build_registry(Some(&models_dev(&[("alibaba", "qwen4-35b-a3b", qwen(1.0))])), &Registry::new());
        assert_eq!(best_match(&reg, None, "my-finetune"), None);
        assert_eq!(best_match(&reg, None, "qwen4-35b-a3b-instruct"), None);
        assert_eq!(entry(&reg, "local:my-finetune", || best_match(&reg, None, "my-finetune")), None);
    }

    #[test]
    fn only_models_dev_entries_are_matched_not_another_providers_overlay() {
        let md = models_dev(&[("alibaba", "qwen4-35b-a3b", qwen(1.0))]);
        let overlay: Registry = serde_json::from_value(json!({"anthropic:stub": {"thinking": {"levels": ["low"]}}})).unwrap();
        let (reg, matchable) = build_registry_parts(Some(&md), &Registry::new(), &overlay);
        assert_eq!(best_match(&reg, Some(&matchable), "stub"), None);
        assert_eq!(best_match(&reg, Some(&matchable), "qwen4-35b-a3b").as_deref(), Some("alibaba:qwen4-35b-a3b"));
    }

    #[test]
    fn a_lookup_in_another_build_keeps_matching_only_models_dev_entries() {
        let md = models_dev(&[("alibaba", "qwen4-35b-a3b", qwen(1.0))]);
        let overlay: Registry = serde_json::from_value(json!({"anthropic:stub": {"thinking": {"levels": ["low"]}}})).unwrap();
        let (newer, matchable) = build_registry_parts(Some(&md), &Registry::new(), &overlay);
        let older = Arc::new(build_registry_parts(Some(&md), &Registry::new(), &overlay).0);
        set_matchable(&Arc::new(newer), matchable);
        assert_eq!(cached_match(&older, "stub"), None);
        assert_eq!(cached_match(&older, "qwen4-35b-a3b").as_deref(), Some("alibaba:qwen4-35b-a3b"));
    }

    #[test]
    fn the_overlay_pins_turns_off_or_adjusts_the_match() {
        let md = models_dev(&[("alibaba", "qwen4-35b-a3b", qwen(1.0)), ("huggingface", "Qwen/Qwen4-35B-A3B", qwen(2.0))]);
        let overlay: Registry = serde_json::from_value(json!({
            "local:pinned": {"same_as": "huggingface:qwen/qwen4-35b-a3b"},
            "local:qwen4-35b-a3b-awq": {"same_as": null},
            "local:qwen4-35b-a3b": {"limits": {"context_length": 32768}},
        }))
        .unwrap();
        let reg = build_registry(Some(&md), &overlay);
        let pinned = entry(&reg, "local:pinned", || panic!("a pin skips the automatic match")).unwrap();
        assert_eq!(pinned["cost"]["input"], 2.0);
        assert!(pinned.get("same_as").is_some(), "the pin itself stays");
        let off = entry(&reg, "local:qwen4-35b-a3b-awq", || best_match(&reg, None, "qwen4-35b-a3b-awq")).unwrap();
        assert_eq!(off.get("cost"), None);
        let adjusted = entry(&reg, "local:qwen4-35b-a3b", || best_match(&reg, None, "qwen4-35b-a3b")).unwrap();
        assert_eq!((adjusted["limits"]["context_length"].clone(), adjusted["cost"]["input"].clone()), (json!(32768), json!(1.0)));
    }

    #[test]
    fn the_model_list_reports_context_as_vllm_sglang_and_llama_cpp_do() {
        let list = json!({"object": "list", "data": [
            {"id": "Qwen/Qwen4-35B-A3B-FP8", "max_model_len": 65536},
            {"id": "model.gguf", "meta": {"n_ctx": 8192, "n_ctx_train": 262144}},
            {"id": "trained-only", "context_length": 262144, "meta": {"n_ctx_train": 262144}},
            {"id": "qwen4:35b-a3b"},
            {"id": "zero", "max_model_len": 0},
        ]});
        let got = reported_context_lengths(&list);
        assert_eq!(Value::Object(got), json!({"Qwen/Qwen4-35B-A3B-FP8": 65536, "model.gguf": 8192}));
    }

    #[test]
    fn the_servers_context_beats_the_match_and_the_users_beats_both() {
        let md = models_dev(&[("alibaba", "qwen4-35b-a3b", qwen(1.0))]);
        let served = overlay_of(&reported_context_lengths(&json!({"data": [
            {"id": "Qwen/Qwen4-35B-A3B-FP8", "max_model_len": 65536},
            {"id": "qwen4-35b-a3b", "max_model_len": 65536},
        ]})));
        let user: Registry = serde_json::from_value(json!({"local:qwen4-35b-a3b": {"limits": {"context_length": 32768}}})).unwrap();
        let reg = build_registry_with(Some(&md), &served, &user);
        let fp8 = entry(&reg, "local:qwen/qwen4-35b-a3b-fp8", || best_match(&reg, None, "qwen/qwen4-35b-a3b-fp8")).unwrap();
        assert_eq!((fp8["limits"]["context_length"].clone(), fp8["limits"]["max_completion_tokens"].clone()), (json!(65536), json!(100)));
        assert_eq!(fp8["cost"]["input"], 1.0, "the rest still comes from the match");
        let pinned = entry(&reg, "local:qwen4-35b-a3b", || best_match(&reg, None, "qwen4-35b-a3b")).unwrap();
        assert_eq!(pinned["limits"]["context_length"], 32768);
    }
}
