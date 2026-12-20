//! Provider catalog (`data/provider_catalog.json`).

use serde_json::Value;
use std::sync::OnceLock;

const CATALOG_JSON: &str = include_str!("../data/provider_catalog.json");

pub fn builtin_providers() -> &'static Vec<Value> {
    static C: OnceLock<Vec<Value>> = OnceLock::new();
    C.get_or_init(|| serde_json::from_str(CATALOG_JSON).expect("provider catalog json"))
}

/// Whether `id` is a built-in provider's id (the hosted model's included, on or off), ignoring ASCII case: a
/// plugin bundle may not take it. Ids that differ in case only are one id to the file system
/// (`provider-plugins/<id>` is the same folder on a case-insensitive one), so they are one here.
pub(crate) fn is_builtin_id(id: &str) -> bool {
    id.eq_ignore_ascii_case(crate::hosted_model::PROVIDER_ID) || builtin_providers().iter().any(|e| e["id"].as_str().is_some_and(|b| b.eq_ignore_ascii_case(id)))
}

/// The catalog entry of `provider_id`: a builtin or the provider of a running
/// plugin bundle.
pub fn find(provider_id: &str) -> Option<Value> {
    if let Some(e) = builtin_providers().iter().find(|e| e["id"] == provider_id) {
        return Some(e.clone());
    }
    if provider_id == crate::hosted_model::PROVIDER_ID && crate::hosted_model::enabled() {
        return Some(crate::hosted_model::catalog_entry());
    }
    crate::plugin::provider_plugins().into_iter().find(|p| p.info().id == provider_id).map(|p| crate::plugin::catalog_entry(p.info()))
}

/// Builtins, the hosted model while it is on, then the provider of each running
/// plugin bundle (display order).
/// Owned: a bundle's entry comes and goes with its module.
pub fn all_providers() -> Vec<Value> {
    let mut entries = builtin_providers().clone();
    if crate::hosted_model::enabled() {
        entries.push(crate::hosted_model::catalog_entry());
    }
    for p in crate::plugin::provider_plugins() {
        let info = p.info();
        if entries.iter().any(|e| e["id"] == info.id.as_str()) {
            continue;
        }
        entries.push(crate::plugin::catalog_entry(info));
    }
    entries
}

/// `PROVIDER_KEY_VAR`: provider id → primary env var.
pub fn provider_key_var(provider_id: &str) -> Option<&'static str> {
    builtin_providers().iter().find(|e| e["id"] == provider_id).and_then(|e| e.get("env_var")).and_then(|v| v.as_str()).filter(|s| !s.is_empty())
}

/// Supported provider ids, sorted, for the "Unsupported provider" error
/// text. Read from the catalogue, so a provider is listed once.
pub fn supported_providers() -> Vec<&'static str> {
    let mut ids: Vec<&'static str> = builtin_providers().iter().filter_map(|e| e["id"].as_str()).collect();
    ids.sort_unstable();
    ids
}
