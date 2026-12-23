//! The environment of the commands the agent runs: the scrub of server and
//! provider secrets, and `PATH`.

use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::sync::OnceLock;

/// Drops server auth, provider keys and other saved values from a command's
/// environment, and marks the command as the agent's, run by `session_id`.
pub(crate) fn scrubbed_env(cmd: &mut tokio::process::Command, session_id: Option<&str>) {
    scrub(cmd);
    // Whoever embeds this tool, its commands are the agent's.
    cmd.env(appv3_core::auth::AGENT_MARKER_ENV, "1");
    // A server started from an agent's shell inherits that agent's session.
    match session_id {
        Some(id) => cmd.env(appv3_core::auth::AGENT_SESSION_ENV, id),
        None => cmd.env_remove(appv3_core::auth::AGENT_SESSION_ENV),
    };
}

/// Drops server auth, provider keys and other saved values from a command's
/// environment. For helper processes the server starts on its own (package
/// installs), which are not the agent's commands.
pub(crate) fn scrub(cmd: &mut tokio::process::Command) {
    for k in appv3_core::env::child_env_blocklist() {
        cmd.env_remove(k);
    }
}

/// `vars` without the values a child process must not inherit, for a process
/// that starts from an explicit environment (language servers).
pub(crate) fn without_server_secrets(vars: impl IntoIterator<Item = (String, String)>, blocked: &[String]) -> Vec<(String, String)> {
    // Windows variable names are case-insensitive.
    vars.into_iter().filter(|(k, _)| !blocked.iter().any(|b| b.eq_ignore_ascii_case(k))).collect()
}

/// `PATH` for the commands the agent runs, when it needs a change: `path`
/// plus, at the end, the folder of the running `exe` when no `agentd` is
/// reachable through `path`.
///
/// The desktop app keeps `agentd` inside its bundle and puts nothing on
/// `PATH`, so without this the `agentd plugin` commands the self-healing
/// skill points to would not exist for the agent. Appended, so an `agentd`
/// the user installed still wins. Nothing when `exe` is not `agentd` (tests,
/// embedders), or when `PATH` is unset: setting it would drop the shell's
/// default.
pub(crate) fn path_with_cli(path: Option<&OsStr>, exe: Option<&Path>) -> Option<OsString> {
    let (path, exe) = (path?, exe?);
    let dir = exe.parent()?;
    if exe.file_stem() != Some(OsStr::new("agentd")) || appv3_core::which::which_in("agentd", path).is_some() {
        return None;
    }
    std::env::join_paths(std::env::split_paths(path).chain([dir.to_path_buf()])).ok()
}

/// [`path_with_cli`] for this process, worked out once: the server's own
/// `PATH` does not change while it runs.
pub(crate) fn command_path() -> Option<&'static OsStr> {
    static P: OnceLock<Option<OsString>> = OnceLock::new();
    P.get_or_init(|| {
        let exe = std::env::current_exe().ok().and_then(|p| dunce::canonicalize(p).ok());
        path_with_cli(std::env::var_os("PATH").as_deref(), exe.as_deref())
    })
    .as_deref()
}

#[cfg(test)]
mod tests {
    use super::{path_with_cli, scrub, without_server_secrets};
    use std::path::Path;

    #[test]
    fn language_servers_keep_the_users_environment_but_not_the_servers_secrets() {
        let vars = ["HOME", "GOPATH", "OPENAGENTD_DATA_DIR", "PROVIDER_KEY"].map(|k| (k.to_string(), "v".to_string()));
        let blocked = ["OPENAGENTD_DATA_DIR".to_string(), "PROVIDER_KEY".to_string()];
        let kept: Vec<String> = without_server_secrets(vars, &blocked).into_iter().map(|(k, _)| k).collect();
        assert_eq!(kept, ["HOME", "GOPATH"]);
    }

    #[test]
    fn a_helper_process_does_not_inherit_the_servers_saved_secrets() {
        appv3_core::env::mark_server_set("OAD_TEST_SAVED_SECRET");
        let mut cmd = tokio::process::Command::new("true");
        scrub(&mut cmd);
        let removed = cmd.as_std().get_envs().any(|(k, v)| k == "OAD_TEST_SAVED_SECRET" && v.is_none());
        assert!(removed, "the saved secret is still inherited");
    }

    #[test]
    fn commands_reach_the_running_agentd_when_path_has_none() {
        let make_exe = |dir: &Path, stem: &str| {
            std::fs::create_dir_all(dir).unwrap();
            let p = dir.join(if cfg!(windows) { format!("{stem}.exe") } else { stem.to_string() });
            std::fs::write(&p, b"").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
            p
        };
        let d = tempfile::tempdir().unwrap();
        let (app, user, usr) = (d.path().join("App/sidecar/bin"), d.path().join("user/bin"), d.path().join("usr/bin"));
        let exe = make_exe(&app, "agentd");
        make_exe(&usr, "ls");
        let path = std::env::join_paths([&usr]).unwrap();

        // The desktop app's case: no agentd on PATH, so its folder is added last.
        assert_eq!(path_with_cli(Some(&path), Some(&exe)), Some(std::env::join_paths([&usr, &app]).unwrap()));
        // An agentd the user installed is left to win.
        make_exe(&user, "agentd");
        assert_eq!(path_with_cli(Some(&std::env::join_paths([&usr, &user]).unwrap()), Some(&exe)), None);
        // A binary that is not agentd (a test, an embedder) adds nothing.
        assert_eq!(path_with_cli(Some(&path), Some(&make_exe(&app, "embedder"))), None);
        // Without PATH the shell's default stays in force.
        assert_eq!(path_with_cli(None, Some(&exe)), None);
    }
}
