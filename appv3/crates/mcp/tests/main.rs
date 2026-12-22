//! The mcp crate's integration tests, one module per file beside this one.
//!
//! They build as one test binary instead of one per file: each binary links
//! separately, and on macOS the first run of every newly linked binary can
//! wait for a malware scan, so one binary pays those costs once instead of
//! once per file. nextest still runs every test in its own process.
//! Run one file's tests with `cargo nextest run -p appv3-mcp <file_stem>::`.

mod admin_from_chat;
mod client_sign_in;
mod http_transports;
mod plugin_servers;
mod plugin_tools;
mod project_servers;
mod token_renewal;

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
