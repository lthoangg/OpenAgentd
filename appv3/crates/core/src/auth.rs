//! Access-token policy (the HTTP middleware lives in the api crate).

use crate::server_yaml::load_server_settings;
use std::sync::OnceLock;

pub const DESKTOP_TOKEN_ENV: &str = "OPENAGENTD_DESKTOP_TOKEN";
pub const ACCESS_KEY_ENV: &str = "OPENAGENTD_ACCESS_KEY";
/// Windows desktop fallback: where `server serve --handshake` also writes
/// its handshake line.
pub const HANDSHAKE_FILE_ENV: &str = "OPENAGENTD_HANDSHAKE_FILE";
pub const QS_TOKEN_PARAM: &str = "_token";

/// Server-process variables no child process may inherit: any child holding
/// the token could call the API with full rights, and an agent's command
/// holding a web search key could spend the user's paid quota.
pub const CHILD_ENV_SECRETS: [&str; 6] = [DESKTOP_TOKEN_ENV, ACCESS_KEY_ENV, HANDSHAKE_FILE_ENV, "EXA_API_KEY", "FIRECRAWL_API_KEY", "TREG_API_KEY"];

/// The keyed web search providers' keys among [`CHILD_ENV_SECRETS`]. The
/// server keeps using an exported one as a pinned key (it is moved into
/// [`crate::env::keep_scrubbed`] before the variable is removed), while no
/// child process inherits it.
pub const PROVIDER_ENV_KEYS: [&str; 3] = ["EXA_API_KEY", "FIRECRAWL_API_KEY", "TREG_API_KEY"];

/// Set to `1` in every process an agent can drive: the server and
/// `agentd run` set it on themselves before any thread starts, so the
/// agent's shell commands, git hooks, plugins and package installs inherit
/// it, and the spawners that start from an empty environment (MCP servers,
/// language servers) add it back. The user's own terminal tabs drop it.
/// `agentd cloud approve` refuses to run under it: approving a device is for
/// the person, not for an agent (`tunnel-threats.md`, "Computer signers").
pub const AGENT_MARKER_ENV: &str = "AGENTD_AGENT";

/// The session whose agent runs a `shell` command, so `agentd sessions
/// rename` and `pin` act on it when none is named. It grants nothing.
pub const AGENT_SESSION_ENV: &str = "AGENTD_SESSION_ID";

/// Marks this process (and so its children) as agent-driven. Call before
/// the async runtime starts: environment mutation is not thread-safe.
pub fn mark_agent_process() {
    std::env::set_var(AGENT_MARKER_ENV, "1");
}

/// Whether an agent drives this process (see [`AGENT_MARKER_ENV`]).
pub fn is_agent_process() -> bool {
    std::env::var_os(AGENT_MARKER_ENV).is_some_and(|v| !v.is_empty())
}

static DESKTOP_SESSION: OnceLock<bool> = OnceLock::new();

/// Whether the desktop app started this process (it passes a token).
pub fn is_desktop_session() -> bool {
    *DESKTOP_SESSION.get_or_init(|| std::env::var(DESKTOP_TOKEN_ENV).is_ok_and(|v| !v.is_empty()))
}

/// Remove [`CHILD_ENV_SECRETS`] from the process environment once the
/// server has read them, so nothing it spawns (agent shell, terminal, git
/// hooks, package installs, MCP servers, plugins) inherits them. Call before
/// the async runtime starts: environment mutation is not thread-safe.
///
/// Exported provider keys ([`PROVIDER_ENV_KEYS`]) are kept in memory first:
/// the server still reads them as the pinned key, while its children do not.
pub fn scrub_child_env_secrets() {
    is_desktop_session();
    for k in CHILD_ENV_SECRETS {
        if PROVIDER_ENV_KEYS.contains(&k) {
            if let Some(v) = crate::env::os_environ(k) {
                crate::env::keep_scrubbed(k, v);
            }
        }
        std::env::remove_var(k);
    }
}

/// `configured_access_token()`: desktop token > access-key env > server.yaml.
pub fn configured_access_token() -> String {
    std::env::var(DESKTOP_TOKEN_ENV)
        .ok()
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var(ACCESS_KEY_ENV).ok().filter(|v| !v.is_empty()))
        .or_else(|| load_server_settings().ok().and_then(|s| s.access_key).filter(|v| !v.is_empty()))
        .unwrap_or_default()
}

const EXEMPT_EXACT: [&str; 9] = ["/api/health/live", "/api/health/ready", "/", "/index.html", "/favicon.ico", "/favicon.svg", "/vite.svg", "/robots.txt", "/manifest.json"];
const EXEMPT_PREFIXES: [&str; 3] = ["/api/health/", "/assets/", "/static/"];

pub fn path_is_api(path: &str) -> bool {
    path == "/api" || path.starts_with("/api/")
}

/// Paths reachable without a token (probes and the SPA shell).
pub fn path_is_exempt(path: &str) -> bool {
    EXEMPT_EXACT.contains(&path) || EXEMPT_PREFIXES.iter().any(|p| path.starts_with(p)) || !path_is_api(path)
}

/// Constant-time string comparison (`hmac.compare_digest`).
pub fn constant_time_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// Whether `host` names a loopback address: `localhost`, or a loopback IP
/// literal as a socket prints it. Exact on purpose (no brackets, padding or
/// zone): callers parse their own input first, as [`authority_host`] does.
pub fn is_loopback_host(host: &str) -> bool {
    host.eq_ignore_ascii_case("localhost") || host.parse::<std::net::IpAddr>().is_ok_and(|ip| ip.is_loopback())
}

/// Host part of a `Host` header or origin authority (`h`, `h:port`,
/// `[v6]:port`). `None` for anything with userinfo or a malformed port.
pub fn authority_host(authority: &str) -> Option<&str> {
    if authority.is_empty() || authority.contains(['@', '/', '?', '#']) {
        return None;
    }
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, tail) = rest.split_once(']')?;
        return (tail.is_empty() || tail.strip_prefix(':').is_some_and(|p| p.bytes().all(|b| b.is_ascii_digit()))).then_some(host);
    }
    match authority.split_once(':') {
        None => Some(authority),
        Some((host, port)) if !port.is_empty() && port.bytes().all(|b| b.is_ascii_digit()) => Some(host),
        _ => None,
    }
}

/// Whether a host name can only mean this machine. Browsers resolve
/// `*.localhost` to loopback themselves, so DNS rebinding cannot reach it.
pub fn is_local_host_name(host: &str) -> bool {
    let h = host.strip_suffix('.').unwrap_or(host);
    const SUFFIX: &[u8] = b".localhost";
    let b = h.as_bytes();
    is_loopback_host(h) || b.len() > SUFFIX.len() && b[b.len() - SUFFIX.len()..].eq_ignore_ascii_case(SUFFIX)
}

/// Whether a `Host` can be accepted on a server without an access key that
/// listens on the LAN: an IP address literal (any address — the machine's
/// own on the LAN), a mDNS `.local` name, or a name that can only mean
/// this machine, spelled exactly ([`is_local_host_name`] without its
/// trailing-dot leniency). Names that only look like these are refused:
/// `evil.local.example.com` and `192.168.1.10.nip.io` do not end in
/// `.local` and do not parse as an address; userinfo, a trailing dot and a
/// malformed port never reach here — [`authority_host`] refuses those
/// shapes — and `mybox.local.` is a different name from `mybox.local`.
pub fn is_lan_host_name(host: &str) -> bool {
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        // The unspecified address is no page's address; as elsewhere here,
        // a spelling no caller sends is not quietly accepted.
        return !ip.is_unspecified();
    }
    const SUFFIXES: [&[u8]; 2] = [b".local", b".localhost"];
    let b = host.as_bytes();
    SUFFIXES.iter().any(|s| b.len() > s.len() && b[b.len() - s.len()..].eq_ignore_ascii_case(s)) || host.eq_ignore_ascii_case("localhost")
}

/// Whether `origin` is the origin of a page served by a server that
/// received `host`, on a listener meant for the LAN: the same rule as
/// [`origin_matches_host`], with [`is_lan_host_name`] for the host part
/// (a LAN IP or a `.local` name is not a [`is_local_host_name`]).
pub fn origin_matches_host_lan(origin: &str, host: &str) -> bool {
    let Some(authority) = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://")) else { return false };
    authority.eq_ignore_ascii_case(host.trim()) && authority_host(authority).is_some_and(is_lan_host_name)
}

/// Whether an `Origin` is one of this app's Tauri webviews
/// (`tauri://localhost` on macOS/iOS/Linux, `http(s)://tauri.localhost` on
/// Windows/Android).
pub fn is_app_webview_origin(origin: &str) -> bool {
    matches!(origin, "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost")
}

/// Whether `origin` is the origin of a page served by the server that
/// received `host` (its `Host` header): same authority, and a name that can
/// only mean this machine. Ports must match, so a page on another loopback
/// listener (a workspace preview, any local dev server) is not same-origin.
pub fn origin_matches_host(origin: &str, host: &str) -> bool {
    let Some(authority) = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://")) else { return false };
    let host = host.trim();
    authority.eq_ignore_ascii_case(host) && authority_host(authority).is_some_and(is_local_host_name)
}

/// Whether an `Origin` belongs to a client on this machine: the Tauri
/// webviews and pages served from loopback on any port. Broad on purpose;
/// use it only where a key or a per-bridge secret is the real boundary. The
/// keyless API uses [`is_app_webview_origin`] and [`origin_matches_host`].
pub fn is_first_party_origin(origin: &str) -> bool {
    if is_app_webview_origin(origin) {
        return true;
    }
    let Some(authority) = origin.strip_prefix("http://").or_else(|| origin.strip_prefix("https://")) else { return false };
    authority_host(authority).is_some_and(is_local_host_name)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exemptions_match_v2() {
        assert!(path_is_exempt("/api/health/live"));
        assert!(path_is_exempt("/api/health/anything"));
        assert!(path_is_exempt("/assets/app.js"));
        assert!(path_is_exempt("/settings/providers"));
        assert!(!path_is_exempt("/api/health"));
        assert!(!path_is_exempt("/api/agent/chat"));
        assert!(!path_is_exempt("/api"));
    }

    #[test]
    fn compare() {
        assert!(constant_time_eq("abc", "abc"));
        assert!(!constant_time_eq("abc", "abd"));
        assert!(!constant_time_eq("abc", "abcd"));
        assert!(is_loopback_host("127.0.0.1"));
        assert!(is_loopback_host("::1"));
        assert!(is_loopback_host("localhost"));
        assert!(!is_loopback_host("192.168.1.2"));
    }

    /// The LAN `Host` screen: the machine's own addresses, `.local` names
    /// and local names — and nothing that only looks like them.
    #[test]
    fn lan_host_names_are_the_machine_and_nothing_else() {
        for h in ["localhost", "LocalHost", "127.0.0.1", "::1", "192.168.1.10", "2001:db8::1", "mybox.local", "MYBOX.LOCAL", "app.localhost"] {
            assert!(is_lan_host_name(h), "{h}");
        }
        for h in ["evil.local.example.com", "192.168.1.10.nip.io", "mybox.local.", "localhost.", ".local", "example.com", "notlocal", "local", ""] {
            assert!(!is_lan_host_name(h), "{h:?}");
        }
        for h in ["0.0.0.0", "::"] {
            assert!(!is_lan_host_name(h), "{h}");
        }
        // The page's own origin on the LAN, and a listed-style host with a
        // port; a different port is a different page.
        assert!(origin_matches_host_lan("http://192.168.1.10:8000", "192.168.1.10:8000"));
        assert!(origin_matches_host_lan("http://mybox.local:8000", "mybox.local:8000"));
        assert!(!origin_matches_host_lan("http://192.168.1.10:5173", "192.168.1.10:8000"));
        assert!(!origin_matches_host_lan("https://evil.example", "192.168.1.10:8000"));
        // Local mode's own rule stays: a LAN address is not a local name.
        assert!(!origin_matches_host("http://192.168.1.10:8000", "192.168.1.10:8000"));
    }

    /// The answer is for a host as a socket or `authority_host` gives it.
    /// Brackets, padding and zones are the caller's to take off, so a
    /// spelling no caller sends is not quietly accepted.
    #[test]
    fn a_loopback_host_is_spelled_exactly() {
        for h in ["127.0.0.1", "127.8.9.10", "::1", "localhost", "LocalHost"] {
            assert!(is_loopback_host(h), "{h}");
        }
        for h in ["[::1]", " 127.0.0.1 ", "localhost ", "::1%lo0", "192.168.1.2", "0.0.0.0", "::", ""] {
            assert!(!is_loopback_host(h), "{h:?}");
        }
        // A bracketed `Host` is still local: its brackets and port are gone by then.
        assert!(authority_host("[::1]:8000").is_some_and(is_local_host_name));
    }

    #[test]
    fn authority_host_parsing() {
        assert_eq!(authority_host("localhost:8000"), Some("localhost"));
        assert_eq!(authority_host("127.0.0.1"), Some("127.0.0.1"));
        assert_eq!(authority_host("[::1]:4082"), Some("::1"));
        assert_eq!(authority_host("[::1]"), Some("::1"));
        assert_eq!(authority_host("evil.example@localhost"), None);
        assert_eq!(authority_host("localhost:80x"), None);
        assert_eq!(authority_host("localhost:"), None);
        assert_eq!(authority_host("[::1]x"), None);
        assert_eq!(authority_host(""), None);
    }

    #[test]
    fn local_host_names() {
        for h in ["localhost", "LOCALHOST", "localhost.", "127.0.0.1", "127.8.9.10", "::1", "app.localhost", "a.b.LocalHost"] {
            assert!(is_local_host_name(h), "{h}");
        }
        for h in ["attacker.example", "localhost.evil.example", "127.0.0.1.nip.io", "192.168.1.100", ".localhost", "evillocalhost", "", "é.localhosté"] {
            assert!(!is_local_host_name(h), "{h}");
        }
    }

    #[test]
    fn first_party_origins() {
        for o in [
            "tauri://localhost",
            "http://tauri.localhost",
            "https://tauri.localhost",
            "http://localhost:5173",
            "http://127.0.0.1:5173",
            "http://[::1]:5173",
            "https://app.localhost",
        ] {
            assert!(is_first_party_origin(o), "{o}");
        }
        for o in [
            "null",
            "https://evil.example",
            "tauri://evil",
            "http://localhost.evil.example",
            "http://192.168.1.100:5173",
            "file://",
            "http://evil.example@localhost",
            "http://localhost:5173/path",
            "ws://localhost",
        ] {
            assert!(!is_first_party_origin(o), "{o}");
        }
    }

    #[test]
    fn app_webview_origins_are_exact() {
        for o in ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"] {
            assert!(is_app_webview_origin(o), "{o}");
        }
        for o in ["tauri://evil", "http://tauri.localhost:8080", "http://localhost:5173", "http://127.0.0.1:8000", "null"] {
            assert!(!is_app_webview_origin(o), "{o}");
        }
    }

    /// A page on another loopback port (a workspace preview, a dev server)
    /// is not the server's own page.
    #[test]
    fn same_origin_needs_the_same_port() {
        assert!(origin_matches_host("http://localhost:8000", "localhost:8000"));
        assert!(origin_matches_host("http://127.0.0.1:8000", "127.0.0.1:8000"));
        assert!(origin_matches_host("http://[::1]:8000", "[::1]:8000"));
        assert!(origin_matches_host("http://LocalHost:8000", "localhost:8000"));
        for (o, h) in [
            ("http://127.0.0.1:5999", "127.0.0.1:8000"),
            ("http://localhost:41234", "localhost:8000"),
            ("http://[::1]:7777", "[::1]:8000"),
            ("http://localhost:8000", "127.0.0.1:8000"),
            ("http://attacker.example:8000", "attacker.example:8000"),
            ("http://localhost:8000/x", "localhost:8000"),
            ("tauri://localhost", "localhost"),
            ("null", "localhost:8000"),
        ] {
            assert!(!origin_matches_host(o, h), "{o} vs {h}");
        }
    }
}
