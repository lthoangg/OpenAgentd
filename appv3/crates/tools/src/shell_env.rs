//! The environment of the commands the agent runs: the scrub of server and
//! provider secrets, and `PATH`.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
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

/// The folder of the running `exe` when the agent's commands need it added
/// to `path` to run this version's `agentd`.
///
/// The desktop app keeps `agentd` alone in a folder of its bundle and puts
/// nothing on `PATH`; an `agentd` the user installed may be older than the
/// app and lack the commands the self-healing skill names. `None` when
/// `path` already leads to `exe`, or holds its folder (a shared one, such as
/// `~/.local/bin`: moving it would reorder the user's other commands), when
/// `exe` is not `agentd` (tests, embedders), or when `PATH` is unset: setting
/// it would drop the shell's default.
fn cli_dir(path: Option<&OsStr>, exe: Option<&Path>) -> Option<PathBuf> {
    let (path, exe) = (path?, exe?);
    let dir = exe.parent()?;
    let is = |p: &Path, q: &Path| dunce::canonicalize(p).is_ok_and(|p| p == q);
    let found = appv3_core::which::which_in("agentd", path).is_some_and(|p| is(&p, exe));
    if exe.file_stem() != Some(OsStr::new("agentd")) || found || std::env::split_paths(path).any(|d| is(&d, dir)) {
        return None;
    }
    Some(dir.to_path_buf())
}

/// Puts `dir` first on the `PATH` of the command `argv` runs. A shell that
/// reads rc files gets it in its script, after them: they often put folders
/// of their own (Homebrew's) in front. Any other gets the `PATH` returned.
fn put_first(argv: &mut [String], dir: &Path, path: &OsStr) -> Option<OsString> {
    if let (true, Some(dir), [.., script, _, _]) = (cfg!(unix), dir.to_str(), &mut *argv) {
        if let Some(rc) = script.strip_suffix(RUN_COMMAND) {
            *script = format!("{rc}export PATH={}:\"$PATH\"; {RUN_COMMAND}", crate::shell_snapshot::sh_quote(dir));
            return None;
        }
    }
    std::env::join_paths(std::iter::once(dir.to_path_buf()).chain(std::env::split_paths(path))).ok()
}

/// How the scripts of `build_argv` and `shell_snapshot::argv` end, once the
/// rc files are read.
pub(crate) const RUN_COMMAND: &str = "eval \"$1\"";

/// Makes `agentd` in the command `argv` runs this server's own version.
/// Returns the `PATH` to set, if it needs one. The folder is worked out once:
/// the server's own `PATH` does not change while it runs.
pub(crate) fn use_own_cli(argv: &mut [String]) -> Option<OsString> {
    static DIR: OnceLock<Option<PathBuf>> = OnceLock::new();
    let path = std::env::var_os("PATH");
    let dir = DIR.get_or_init(|| {
        let exe = std::env::current_exe().ok().and_then(|p| dunce::canonicalize(p).ok());
        cli_dir(path.as_deref(), exe.as_deref())
    });
    put_first(argv, dir.as_deref()?, path.as_deref()?)
}

#[cfg(test)]
mod tests {
    use super::{cli_dir, scrub, without_server_secrets};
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

    /// An executable `stem` in `dir` that prints `says`.
    fn make_exe(dir: &Path, stem: &str, says: &str) -> std::path::PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let p = dir.join(if cfg!(windows) { format!("{stem}.exe") } else { stem.to_string() });
        std::fs::write(&p, format!("#!/bin/sh\necho {says}\n")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        p
    }

    #[test]
    fn the_apps_folder_is_added_unless_path_leads_to_it() {
        let d = tempfile::tempdir().unwrap();
        let root = dunce::canonicalize(d.path()).unwrap();
        let (app, user, usr) = (root.join("App/sidecar/bin"), root.join("user/bin"), root.join("usr/bin"));
        let exe = make_exe(&app, "agentd", "app");
        make_exe(&usr, "ls", "ls");
        let path = |dirs: &[&Path]| std::env::join_paths(dirs).unwrap();

        // The desktop app's case: no agentd on PATH.
        assert_eq!(cli_dir(Some(&path(&[&usr])), Some(&exe)), Some(app.clone()));
        // Another agentd the user installed, maybe an older one.
        make_exe(&user, "agentd", "user");
        assert_eq!(cli_dir(Some(&path(&[&user])), Some(&exe)), Some(app.clone()));
        // Already found, or in a folder whose place the user chose.
        assert_eq!(cli_dir(Some(&path(&[&app, &user])), Some(&exe)), None);
        assert_eq!(cli_dir(Some(&path(&[&user, &app])), Some(&exe)), None);
        // A binary that is not agentd (a test, an embedder) adds nothing.
        assert_eq!(cli_dir(Some(&path(&[&usr])), Some(&make_exe(&app, "embedder", "x"))), None);
        // Without PATH the shell's default stays in force.
        assert_eq!(cli_dir(None, Some(&exe)), None);
    }

    /// Homebrew's line in `.zprofile` or `.bash_profile` puts its folder first.
    #[cfg(unix)]
    #[test]
    fn the_apps_agentd_runs_even_when_the_rc_files_put_another_first() {
        let d = tempfile::tempdir().unwrap();
        // The quote and the space are legal in a folder name.
        let (app, user) = (d.path().join("App's dir/bin"), d.path().join("user/bin"));
        make_exe(&app, "agentd", "app");
        make_exe(&user, "agentd", "user");
        for rc in [".zshrc", ".bashrc"] {
            std::fs::write(d.path().join(rc), format!("export PATH=\"{}:$PATH\"\n", user.display())).unwrap();
        }
        for name in ["zsh", "bash", "sh"] {
            let Some(shell) = appv3_core::which::which(name) else { continue };
            let mut argv = crate::shell::build_argv(&shell.to_string_lossy(), "agentd");
            let path = std::ffi::OsString::from("/usr/bin:/bin");
            let set = super::put_first(&mut argv, &app, &path);
            let out = std::process::Command::new(&shell).args(&argv).env_clear().env("HOME", d.path()).env("PATH", set.unwrap_or(path)).output().unwrap();
            assert_eq!(String::from_utf8_lossy(&out.stdout), "app\n", "{name}: {}", String::from_utf8_lossy(&out.stderr));
        }
        let snapshot = crate::shell_snapshot::argv(crate::shell_snapshot::Kind::Zsh, Path::new("/s"), "agentd");
        let mut changed = snapshot.clone();
        assert!(super::put_first(&mut changed, &app, "/bin".as_ref()).is_none() && changed != snapshot, "a snapshot's script takes it too");
    }
}
