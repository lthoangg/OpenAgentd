//! The api crate's integration tests, one module per file beside this one.
//!
//! They build as one test binary instead of one per file: each binary links
//! separately, and on macOS the first run of every newly linked binary can
//! wait for a malware scan, so one binary pays those costs once instead of
//! once per file. nextest still runs every test in
//! its own process, so tests that set environment variables stay isolated.
//! Run one file's tests with `cargo nextest run -p appv3-api <file_stem>::`.

mod agent_profiles;
mod approval_open_history;
mod cloud_approval_key_stdin;
mod cloud_client_only_e2e;
mod cloud_controller_e2e;
mod cloud_e2e;
mod cloud_host;
mod cloud_hosted_model_e2e;
mod cloud_invite_e2e;
mod cloud_names_e2e;
mod cloud_recover_e2e;
mod cloud_routes;
mod cloud_scan_e2e;
mod cloud_signer_e2e;
mod default_model_on_save;
mod files_listing_api;
mod git_actions_api;
mod http_api;
mod local_app;
mod mcp_gallery;
mod mcp_secrets;
mod mcp_sign_in;
mod mcp_startup;
mod memory_routes;
mod network_guard;
mod plugin_bundle_provider;
mod plugin_bundles;
mod plugin_host;
mod plugin_marketplace;
mod plugin_ui;
mod provider_credentials;
mod provider_key_check;
mod provider_test_rejected_key;
mod question_answer_api;
mod scheduler_runs;
mod session_activity_list;
mod session_agents_list;
mod session_delete_api;
mod session_resolve_api;
mod terminal_ws;
mod usage_rate_limit;
mod web_search_api;

/// A file under `tests/` that is not a module above would never compile or run.
#[test]
fn every_test_file_is_a_module_of_this_binary() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests");
    let main = std::fs::read_to_string(dir.join("main.rs")).unwrap();
    let mut missing: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            let stem = path.file_stem()?.to_string_lossy().into_owned();
            (path.extension()? == "rs" && stem != "main" && !main.contains(&format!("\nmod {stem};"))).then_some(stem)
        })
        .collect();
    missing.sort();
    assert!(missing.is_empty(), "add `mod <name>;` to tests/main.rs for {missing:?}");
}
