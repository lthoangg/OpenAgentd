//! Server lifespan and workspace initialisation.

use appv3_agent::loader;
use appv3_core::settings;
use appv3_db::DbPool;

/// `ensure_workspace_initialized`.
pub fn ensure_workspace_initialized() -> anyhow::Result<()> {
    let s = settings();
    s.ensure_dirs()?;
    for d in &s.plugins_dirs {
        std::fs::create_dir_all(d)?;
    }
    let mem = s.memory_dir();
    std::fs::create_dir_all(&mem)?;
    let pref = mem.join("preferences.md");
    if !pref.exists() {
        std::fs::write(&pref, appv3_memory::PREFERENCES_TEMPLATE)?;
    }
    appv3_core::runtime_settings::ensure_runtime_settings(&s.runtime_settings_path(), appv3_core::runtime_settings::PROVIDER_MODEL_PLACEHOLDER)?;
    // An older install's `agents/code.md` gives its model and thinking level
    // to `settings.yaml` once; the folder's other files are agent profiles.
    match loader::migrate_legacy_agent_file(&s.agents_dir, &s.runtime_settings_path()) {
        Ok(true) => tracing::info!("workspace_agent_settings_migrated from={}", s.agents_dir.display()),
        Ok(false) => {}
        Err(e) => tracing::warn!("workspace_agent_settings_migration_failed error={}", e),
    }
    // The default agent's profile, once: deleting it later is respected.
    match appv3_agent::profiles::ensure_default_file(&s.agents_dir, &s.runtime_settings_path()) {
        Ok(true) => tracing::info!("default_agent_profile_created path={}", s.agents_dir.join("openagentd.md").display()),
        Ok(false) => {}
        Err(e) => tracing::warn!("default_agent_profile_failed error={}", e),
    }
    Ok(())
}

/// Lifespan startup: starts the built-in modules (`crate::modules`) on the
/// global kernel, then one module per plugin folder (`crate::plugins`).
/// Returns the error of a critical module that cannot start, e.g. an
/// unreadable `settings.yaml`.
pub async fn startup(pool: &DbPool) -> anyhow::Result<()> {
    tracing::info!("server_starting version={} app_env={}", appv3_core::VERSION, settings().app_env);
    if let Err(e) = appv3_agent::question::close_removed_cards(pool).await {
        tracing::warn!("removed_cards_close_failed error={}", e);
    }
    if let Err(e) = appv3_agent::question::close_legacy_plan_reviews(pool).await {
        tracing::warn!("legacy_plan_reviews_close_failed error={}", e);
    }
    let k = appv3_kernel::global();
    for m in crate::modules::builtin(pool) {
        k.add(m)?;
    }
    k.start_all().await?;
    crate::plugins::reload().await;
    crate::gallery::install_agent_view();
    // MCP app pages no tool result names any more (results reverted, a
    // server that stopped between storing a page and saving its result).
    let pool = pool.clone();
    tokio::spawn(async move { appv3_agent::mcp_apps::remove_unused_pages(&pool, None).await });
    Ok(())
}

/// End every open SSE stream (global feed and per-session turn streams).
/// Called as soon as the shutdown signal arrives: the streams never finish
/// on their own, and the graceful drain waits for every open response.
pub fn close_event_streams() {
    appv3_agent::broadcaster::broadcaster().close();
    appv3_agent::stream_store::store().close_all();
}

/// Lifespan shutdown: stops the modules in reverse start order.
pub async fn shutdown() {
    appv3_kernel::global().stop_all().await;
    tracing::info!("server_shutdown");
}
