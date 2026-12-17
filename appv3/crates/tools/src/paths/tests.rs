use super::*;

/// Nothing is refused: the app's own data, config and credential files
/// resolve like any other path.
#[test]
fn every_path_resolves_none_is_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let d = WorkspacePaths::new(&tmp.path().join("ws"), None);
    let s = appv3_core::settings();
    for p in [s.data_dir.join("openagentd.db"), s.config_dir.join(appv3_core::credentials::FILE_NAME), s.cache_dir.join("x"), d.workspace_root.join(".env")] {
        assert_eq!(d.resolve_input(p.to_str().unwrap()).unwrap(), resolve(&p));
    }
    assert_eq!(d.resolve_input(".env").unwrap(), d.workspace_root.join(".env"));
}

#[test]
fn relative_paths_are_workspace_relative_and_tilde_is_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let d = WorkspacePaths::new(&tmp.path().join("ws"), None);
    assert_eq!(d.resolve_input("src/a.py").unwrap(), d.workspace_root.join("src/a.py"));
    assert_eq!(d.resolve_input("src/../b.py").unwrap(), d.workspace_root.join("b.py"));
    let outside = tmp.path().join("other/c.txt");
    assert_eq!(d.resolve_input(outside.to_str().unwrap()).unwrap(), resolve(&outside), "outside the workspace is allowed");
    assert!(d.resolve_input("~/x").is_err());
    assert_eq!(d.display_path(&d.workspace_root.join("a/b.txt")), "a/b.txt");
    assert_eq!(d.display_path(&d.workspace_root), ".");
}

/// A symlink, then a missing directory and `..`: the path resolves to the
/// file behind the link, which is what the OS opens.
#[cfg(unix)]
#[test]
fn a_symlink_before_missing_dotdot_resolves_behind_the_link() {
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().join("ws");
    let target = tmp.path().join("target");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::create_dir_all(&target).unwrap();
    std::fs::write(target.join("f.txt"), "x").unwrap();
    std::os::unix::fs::symlink(&target, ws.join("link")).unwrap();
    let d = WorkspacePaths::new(&ws, None);
    let behind = resolve(&target.join("f.txt"));
    for p in ["link/f.txt", "link/missing/../f.txt", "link/a/b/../../f.txt", "link/./missing/../f.txt"] {
        assert_eq!(d.resolve_input(p).unwrap(), behind, "{p}");
    }
    // New files in real workspace directories still resolve inside it.
    std::fs::create_dir_all(ws.join("src")).unwrap();
    assert_eq!(d.resolve_input("src/missing/../new.txt").unwrap(), d.workspace_root.join("src/new.txt"));
    assert_eq!(d.resolve_input("src/a/b/new.txt").unwrap(), d.workspace_root.join("src/a/b/new.txt"));
}

/// `workspace_only` refuses what resolves outside the workspace and the
/// session's own artifacts: absolute paths, `..`, and a symlink pointing out.
#[cfg(unix)]
#[test]
fn workspace_only_refuses_paths_that_resolve_outside() {
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().join("ws");
    let outside = tmp.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("secret.txt"), "x").unwrap();
    let d = WorkspacePaths::new(&ws, Some("s1".into())).workspace_only(true);
    std::os::unix::fs::symlink(&outside, ws.join("link")).unwrap();
    std::os::unix::fs::symlink(outside.join("secret.txt"), ws.join("file-link")).unwrap();

    assert_eq!(d.resolve_input("src/a.py").unwrap(), d.workspace_root.join("src/a.py"));
    let inside_abs = d.workspace_root.join("b.txt");
    assert_eq!(d.resolve_input(inside_abs.to_str().unwrap()).unwrap(), inside_abs);
    assert_eq!(d.resolve_input(".").unwrap(), d.workspace_root);
    let own = session_artifacts_dir(Some("s1")).join("out.txt");
    assert!(d.resolve_input(own.to_str().unwrap()).is_ok(), "the session's own saved outputs stay readable");

    let other = session_artifacts_dir(Some("s2")).join("out.txt");
    let secret = outside.join("secret.txt");
    for p in [
        secret.to_str().unwrap(),
        other.to_str().unwrap(),
        "/proc/self/environ",
        "/etc/passwd",
        "../outside/secret.txt",
        "src/../../outside/secret.txt",
        "link/secret.txt",
        "file-link",
        "link/missing/../secret.txt",
    ] {
        let err = d.resolve_input(p).unwrap_err().to_string();
        assert!(err.contains("limited to the workspace"), "{p}: {err}");
    }
    let s = appv3_core::settings();
    assert!(d.resolve_input(s.config_dir.join(appv3_core::credentials::FILE_NAME).to_str().unwrap()).is_err());

    // Without a session no artifacts dir is open: it would be every session's.
    let no_sid = WorkspacePaths::new(&ws, None).workspace_only(true);
    assert!(no_sid.resolve_input(own.to_str().unwrap()).is_err());
    // Off (the default), the same paths resolve.
    assert_eq!(WorkspacePaths::new(&ws, None).resolve_input("link/secret.txt").unwrap(), resolve(&secret));
}
