//! The tests of `sidecar.rs`, in a sibling file: its pure decision and
//! formatting functions, which run on every platform.

use super::{
    dev_identity_env, redact_handshake_token, rotate_backend_log, strip_unc_prefix, DEV_DATA_ROOT,
    MAX_BACKEND_LOG_BYTES,
};
use std::path::{Path, PathBuf};

#[test]
fn the_dev_app_runs_its_sidecar_on_the_repos_dev_state() {
    let env = dev_identity_env("com.openagentd.desktop.dev", |_| false);
    let get = |key: &str| env.iter().find(|(k, _)| *k == key).map(|(_, v)| v.clone());
    assert_eq!(get("OPENAGENTD_ENV").as_deref(), Some("development"));
    assert_eq!(get("OPENAGENTD_DATA_DIR"), Some(format!("{DEV_DATA_ROOT}/data")));
    assert_eq!(get("OPENAGENTD_WORKSPACE_DIR"), Some(format!("{DEV_DATA_ROOT}/workspace")));
    assert_eq!(env.len(), 6);
    // What the caller set (make dev-bundled, or a hand-picked dir) wins.
    let set = dev_identity_env("com.openagentd.desktop.dev", |key| key == "OPENAGENTD_DATA_DIR");
    assert!(set.iter().all(|(k, _)| *k != "OPENAGENTD_DATA_DIR"));
    // The production app keeps production state.
    assert!(dev_identity_env("com.openagentd.desktop", |_| false).is_empty());
}

// ``strip_unc_prefix`` is pure string manipulation, so these run on
// every platform — the v1.22.6 regression (verbatim ``\\?\`` path
// handed to the sidecar .exe, which mis-parsed it and died silently)
// is guarded even by macOS/Linux CI.

#[test]
fn strip_local_path_verbatim_prefix() {
    let stripped = strip_unc_prefix(Path::new(r"\\?\C:\Program Files\OpenAgentd\openagentd.exe"));
    assert_eq!(
        stripped,
        PathBuf::from(r"C:\Program Files\OpenAgentd\openagentd.exe")
    );
}

#[test]
fn strip_unc_share_verbatim_prefix() {
    let stripped = strip_unc_prefix(Path::new(r"\\?\UNC\server\share\openagentd.exe"));
    assert_eq!(stripped, PathBuf::from(r"\\server\share\openagentd.exe"));
}

#[test]
fn unprefixed_local_path_is_unchanged() {
    let p = Path::new(r"C:\Program Files\OpenAgentd\openagentd.exe");
    assert_eq!(strip_unc_prefix(p), p.to_path_buf());
}

#[test]
fn unprefixed_unc_path_is_unchanged() {
    let p = Path::new(r"\\server\share\openagentd.exe");
    assert_eq!(strip_unc_prefix(p), p.to_path_buf());
}

// ``redact_handshake_token`` guards a live secret leak: the handshake
// line is logged verbatim for delivery diagnostics, and it carries the
// desktop session bearer token.

#[test]
fn handshake_line_token_is_replaced_with_a_length_marker() {
    let line = r#"OPENAGENTD_HANDSHAKE {"port": 58255, "pid": 87612, "version": "1.133.0", "token": "oKffFTEMoFrCAdyNwZYnThXkVdzMKmI9lMpsR2nfB4o"}"#;

    let redacted = redact_handshake_token(line);

    assert!(!redacted.contains("oKffFTEMoFrCAdyNwZYnThXkVdzMKmI9lMpsR2nfB4o"));
    assert!(redacted.contains("<redacted 43 chars>"));
    // Everything else stays intact — the diagnostic value is the port,
    // pid and version, not the secret.
    assert!(redacted.contains("\"port\": 58255"));
    assert!(redacted.contains("\"version\": \"1.133.0\""));
}

#[test]
fn handshake_without_space_after_the_colon_is_redacted() {
    let redacted = redact_handshake_token(r#"{"token":"abc123"}"#);

    assert_eq!(redacted, r#"{"token":"<redacted 6 chars>"}"#);
}

#[test]
fn ordinary_stdout_lines_are_left_alone() {
    let line = "INFO server listening on http://127.0.0.1:58255";

    assert_eq!(redact_handshake_token(line), line);
}

#[test]
fn truncated_handshake_line_is_left_alone() {
    // A partially-written line must not panic on slicing.
    assert_eq!(
        redact_handshake_token(r#"{"port": 1, "token"#),
        r#"{"port": 1, "token"#
    );
    assert_eq!(
        redact_handshake_token(r#"{"token": "unterminated"#),
        r#"{"token": "unterminated"#
    );
}

// ``rotate_backend_log`` bounds a file the sidecar appends to directly.
// A production ``backend.log`` reached 12.6 MB with no rotation at all.

#[test]
fn an_oversized_backend_log_is_rolled_to_one_previous_generation() {
    let dir = tempfile::tempdir().expect("create log dir");
    let log = dir.path().join("backend.log");
    std::fs::write(&log, vec![b'x'; MAX_BACKEND_LOG_BYTES as usize + 1])
        .expect("write oversized log");

    rotate_backend_log(&log);

    assert!(!log.exists(), "the oversized log is moved aside");
    assert!(dir.path().join("backend.log.1").exists());
}

#[test]
fn a_small_backend_log_is_left_in_place() {
    let dir = tempfile::tempdir().expect("create log dir");
    let log = dir.path().join("backend.log");
    std::fs::write(&log, b"recent traceback").expect("write small log");

    rotate_backend_log(&log);

    assert_eq!(std::fs::read(&log).expect("log still readable"), b"recent traceback");
    assert!(!dir.path().join("backend.log.1").exists());
}

#[test]
fn a_missing_backend_log_is_not_an_error() {
    let dir = tempfile::tempdir().expect("create log dir");

    rotate_backend_log(&dir.path().join("backend.log"));
}
