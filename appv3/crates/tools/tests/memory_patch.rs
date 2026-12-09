//! `patch` on memory pages checks what each session will be shown: a
//! pinned page past its limit is refused instead of being cut later.

use appv3_tools::patch::apply_patch;
use appv3_tools::WorkspacePaths;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The memory root of a throw-away config dir (never the user's).
fn memory_root() -> &'static Path {
    static ROOT: OnceLock<(tempfile::TempDir, PathBuf)> = OnceLock::new();
    &ROOT
        .get_or_init(|| {
            let root = tempfile::tempdir().unwrap();
            std::env::set_var("OPENAGENTD_CONFIG_DIR", root.path().join("config"));
            std::env::set_var("OPENAGENTD_DATA_DIR", root.path().join("data"));
            std::env::set_var("HOME", root.path().join("home"));
            appv3_core::settings::install(appv3_core::settings::Settings::from_env());
            let memory = appv3_memory::global_memory_root();
            std::fs::create_dir_all(memory.join("projects")).unwrap();
            (root, memory)
        })
        .1
}

fn patch(text: &str) -> Result<String, String> {
    let ws = tempfile::tempdir().unwrap();
    apply_patch(&WorkspacePaths::new(ws.path(), None), text).map(|(out, _)| out).map_err(|e| e.to_string())
}

#[test]
fn a_pinned_page_past_its_limit_is_refused_and_left_as_it_was() {
    let prefs = memory_root().join("preferences.md");
    std::fs::write(&prefs, "# User Preferences\n\n- Use Bun.\n").unwrap();
    let long = "x".repeat(1500);
    let err = patch(&format!("*** Begin Patch\n*** Update File: {}\n@@\n - Use Bun.\n+- {long}\n*** End Patch", prefs.display())).unwrap_err();
    assert!(err.starts_with(appv3_memory::REFUSAL_PREFIX), "{err}");
    assert!(err.contains("each session shows only the first 1,500"), "{err}");
    assert_eq!(std::fs::read_to_string(&prefs).unwrap(), "# User Preferences\n\n- Use Bun.\n", "nothing was written");

    let out = patch(&format!("*** Begin Patch\n*** Update File: {}\n@@\n - Use Bun.\n+- Commit verified work.\n*** End Patch", prefs.display())).unwrap();
    assert!(out.contains("Patch applied successfully"), "{out}");
}

#[test]
fn a_topic_page_grown_into_a_log_is_saved_with_a_note() {
    let page = memory_root().join("projects/bench.md");
    let body: String = (0..300).map(|i| format!("+- 2026-11-18: run {i} finished with a long line of detail\n")).collect();
    let out = patch(&format!("*** Begin Patch\n*** Add File: {}\n+# Bench\n{body}*** End Patch", page.display())).unwrap();
    assert!(out.contains("Patch applied successfully"), "{out}");
    assert!(out.contains("Memory pages hold current facts, not a log"), "{out}");
    assert!(page.is_file());
}

#[test]
fn files_outside_memory_have_no_limit() {
    let ws = tempfile::tempdir().unwrap();
    let long = "x".repeat(5000);
    let (out, _) = apply_patch(&WorkspacePaths::new(ws.path(), None), &format!("*** Begin Patch\n*** Add File: preferences.md\n+{long}\n*** End Patch")).unwrap();
    assert!(!out.contains("Memory"), "{out}");
}
