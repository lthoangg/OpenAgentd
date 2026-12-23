//! Helpers shared by this crate's integration tests.

// Some helpers serve only the `#![cfg(unix)]` test files, so a Windows build
// has no caller for them.
#![allow(dead_code)]

use std::net::TcpListener;
use std::path::Path;
use std::process::Command;

/// Point `cmd` at throw-away `HOME`/XDG roots under `root`, and drop every
/// variable that could aim it at real data or hand it a real secret. No
/// release lookups either (a closed port answers at once): `doctor` would
/// ask GitHub.
pub fn sandbox(cmd: &mut Command, root: &Path) {
    std::fs::create_dir_all(root.join("home")).unwrap();
    for (k, d) in [
        ("OPENAGENTD_DATA_DIR", "data"),
        ("OPENAGENTD_CONFIG_DIR", "config"),
        ("OPENAGENTD_STATE_DIR", "state"),
        ("OPENAGENTD_CACHE_DIR", "cache"),
        ("OPENAGENTD_WORKSPACE_DIR", "ws"),
        ("HOME", "home"),
    ] {
        cmd.env(k, root.join(d));
    }
    cmd.env("OPENAGENTD_ENV", "production")
        .env("OPENAGENTD_MODEL_REGISTRY_REFRESH", "false")
        .env("OPENAGENTD_SNAPSHOT_MAINTENANCE_ENABLED", "false")
        .env("NO_COLOR", "1")
        .env("OPENAGENTD_RELEASES_URL", "http://127.0.0.1:9");
    for k in [
        "OPENAGENTD_DESKTOP_TOKEN",
        "OPENAGENTD_ACCESS_KEY",
        "OPENAGENTD_HANDSHAKE_FILE",
        "DATABASE_URL",
        "OPENAGENTD_DATABASE_URL",
        "AGENTS_DIR",
        "OPENAGENTD_AGENTS_DIR",
        "SKILLS_DIR",
        "OPENAGENTD_SKILLS_DIR",
        "OPENAGENTD_PLUGINS_DIRS",
        "CHAT_WORKSPACE_DIR",
        "OPENAGENTD_CHAT_WORKSPACE_DIR",
        "APP_ENV",
        "RUST_LOG",
        "LOG_LEVEL",
        "OPENAGENTD_LOG_LEVEL",
        "OPENAI_API_KEY",
        // A test run from an agent's shell inherits the agent marker and its session.
        "AGENTD_AGENT",
        "AGENTD_SESSION_ID",
    ] {
        cmd.env_remove(k);
    }
    quick_tls_roots(cmd);
}

/// On macOS, TLS roots from the system's PEM bundle instead of the
/// keychain: reading the keychain costs every `agentd` process 0.1 to 3 s,
/// and these tests only reach local plain-HTTP servers. The roots stay real
/// (`rustls-native-certs` honours `SSL_CERT_FILE`), so HTTPS would still work.
fn quick_tls_roots(cmd: &mut Command) {
    const BUNDLE: &str = "/etc/ssl/cert.pem";
    if cfg!(target_os = "macos") && Path::new(BUNDLE).is_file() {
        cmd.env("SSL_CERT_FILE", BUNDLE);
    }
}

/// `sandbox`, plus Windows' home, for commands run the way a person runs them.
pub fn sandbox_cli(cmd: &mut Command, root: &Path) {
    sandbox(cmd, root);
    cmd.env("USERPROFILE", root.join("home"));
}

/// A port nothing listens on right now.
pub fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port()
}
pub mod mock;
