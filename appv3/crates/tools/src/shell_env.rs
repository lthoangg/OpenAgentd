//! The environment of the commands the agent runs: the scrub of server and
//! provider secrets, and `PATH`.

use std::ffi::{OsStr, OsString};
use std::path::Path;
use std::sync::OnceLock;

/// Drops server auth, provider keys and other saved values from a command's
/// environment, and marks the command as the agent's.
pub(crate) fn scrubbed_env(cmd: &mut tokio::process::Command) {
    for k in appv3_core::env::child_env_blocklist() {
        cmd.env_remove(k);
    }
    // Whoever embeds this tool, its commands are the agent's.
    cmd.env(appv3_core::auth::AGENT_MARKER_ENV, "1");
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
    use super::path_with_cli;
    use std::path::Path;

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
