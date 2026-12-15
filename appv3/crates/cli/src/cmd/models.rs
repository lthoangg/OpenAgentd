//! `agentd models`: the models of the connected providers, as the IDs
//! `agentd run --model` takes. Works without a server: it reads the same
//! saved lists the app does, and asks a provider whose list is missing.

use crate::cli::manage::ModelsArgs;
use crate::client::block_on;
use crate::ui::{dim, hinted};
use anyhow::Result;
use appv3_api::providers as prov;
use appv3_core::runtime_settings as rs;
use serde_json::{json, Value};
use std::process::ExitCode;

/// One connected provider and its models.
struct Listed {
    id: String,
    label: String,
    models: Vec<String>,
    /// Why the list could not be fetched.
    problem: Option<String>,
}

async fn models_of(entry: &Value, refresh: bool) -> Listed {
    let id = prov::s(entry, "id").to_string();
    let label = prov::s(entry, "label").to_string();
    let mut problem = None;
    if refresh {
        let found = prov::filter_agent_model_ids(prov::discover_provider_models(entry, &prov::saved_overrides(entry)).await);
        if found.is_empty() {
            problem = Some("the provider named no model".to_string());
        } else {
            let _ = rs::set_provider_cached_models(&id, &found);
        }
    } else if let Err(why) = prov::list_models_if_none(&id).await {
        problem = Some(why);
    }
    let cfg = rs::load_runtime_settings().unwrap_or_default();
    let cached = prov::ui(&cfg, &id).cached_models;
    let models = prov::filter_opencode_models_for_access(&id, &cached, true);
    Listed { id, label, models, problem }
}

pub fn models(a: &ModelsArgs) -> Result<ExitCode> {
    appv3_core::env::init_env();
    appv3_core::env::load_config_env(&appv3_core::settings().config_dir);
    crate::logging::setup("ERROR", "DEBUG", true);
    appv3_providers::credentials_migration::migrate_active();
    let entries: Vec<Value> = match a.provider.as_deref() {
        Some(id) => {
            let Some(entry) = prov::find(id) else {
                let known: Vec<String> = prov::all_providers().iter().map(|e| prov::s(e, "id").to_string()).collect();
                return Err(hinted(format!("unknown provider {id:?}"), format!("known providers: {}", known.join(", "))));
            };
            if !prov::provider_is_configured(&entry) || rs::provider_is_disconnected(id) {
                return Err(hinted(format!("{id} is not connected"), "connect it in the app (Settings → Model providers), or with `agentd auth` / `agentd credentials import`"));
            }
            vec![entry]
        }
        None => prov::all_providers().into_iter().filter(|e| prov::provider_is_configured(e) && !rs::provider_is_disconnected(prov::s(e, "id"))).collect(),
    };
    let listed = block_on(async { futures::future::join_all(entries.iter().map(|e| models_of(e, a.refresh))).await });
    if a.json {
        let rows: Vec<Value> = listed.iter().flat_map(|l| l.models.iter().map(move |m| json!({"id": format!("{}:{m}", l.id), "provider": l.id, "model": m}))).collect();
        println!("{}", serde_json::to_string_pretty(&rows)?);
        return Ok(ExitCode::SUCCESS);
    }
    if listed.is_empty() {
        println!("\n  {}\n", dim("No provider is connected. Connect one in the app (Settings → Model providers), or with `agentd auth` / `agentd credentials import`."));
        return Ok(ExitCode::SUCCESS);
    }
    for l in &listed {
        crate::ui::section(&format!("{}  {}", l.label, dim(&l.id)));
        if let Some(p) = &l.problem {
            println!("  {} {}", crate::ui::warn_mark(), dim(&format!("could not get the list: {p}")));
        }
        for m in &l.models {
            println!("  {}:{m}", l.id);
        }
    }
    println!("\n  {}\n", dim("Use one with: agentd run --model <id> \"…\""));
    Ok(ExitCode::SUCCESS)
}
