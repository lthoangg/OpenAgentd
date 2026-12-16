use super::*;

/// `[*CORE_FLAGS, --git-dir, G, --work-tree, W, *rest]`.
fn wt_args<'a>(gd: &'a str, wt: &'a str, rest: &[&'a str]) -> Vec<&'a str> {
    let mut v: Vec<&str> = CORE_FLAGS.to_vec();
    v.extend(["--git-dir", gd, "--work-tree", wt]);
    v.extend_from_slice(rest);
    v
}

/// Two snapshot trees compare file by file, with line counts, whatever made
/// the change (a shell command here, not a patch).
#[tokio::test]
async fn diff_trees_lists_what_changed_between_two_snapshots() {
    if !is_available() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    std::fs::write(ws.join("a.txt"), "one\n").unwrap();
    std::fs::write(ws.join("gone.txt"), "bye\n").unwrap();
    let gitdir = tmp.path().join("snap");
    assert!(init_repo(&gitdir, &ws).await);
    let write_tree = || crate::snapshot_gix::track(&gitdir, &ws, None, MAX_FILE_SIZE, MAX_NEW_FILES).unwrap();
    let before = write_tree();
    std::fs::write(ws.join("a.txt"), "one\ntwo\n").unwrap();
    std::fs::write(ws.join("new.txt"), "x\ny\nz\n").unwrap();
    std::fs::remove_file(ws.join("gone.txt")).unwrap();
    let after = write_tree();
    let (names, counts) = diff_trees_in(&gitdir, &before, &after).await.unwrap();
    assert_eq!(names.replace('\0', "|"), "M|a.txt|D|gone.txt|A|new.txt|");
    assert_eq!(counts.replace('\0', "|"), "1\t0\ta.txt|0\t1\tgone.txt|3\t0\tnew.txt|");
    assert!(diff_trees_in(&gitdir, &before, "0000000000000000000000000000000000000000").await.is_err());
}

#[tokio::test]
async fn repack_drops_alternates_whose_repo_was_deleted() {
    if !is_available() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let gitdir = tmp.path().join("snap");
    assert!(init_repo(&gitdir, &ws).await);
    let live = tmp.path().join("live-objects");
    std::fs::create_dir_all(&live).unwrap();
    let gone = tmp.path().join("deleted-repo/.git/objects");
    let alternates = gitdir.join("objects/info/alternates");
    std::fs::create_dir_all(alternates.parent().unwrap()).unwrap();
    std::fs::write(&alternates, format!("{}\n{}\n", p(&gone), p(&live))).unwrap();

    repack(&gitdir).await;

    assert_eq!(std::fs::read_to_string(&alternates).unwrap(), format!("{}\n", p(&live)));
    let o = git(&gd_args(&p(&gitdir), &["repack", "-a", "-d", "-q", "-l"]), None, &[], None).await;
    assert_eq!(o.code, 0, "{}", o.err());
}

#[tokio::test]
async fn repack_removes_alternates_file_when_every_entry_is_gone() {
    if !is_available() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    let gitdir = tmp.path().join("snap");
    assert!(init_repo(&gitdir, &ws).await);
    let alternates = gitdir.join("objects/info/alternates");
    std::fs::create_dir_all(alternates.parent().unwrap()).unwrap();
    std::fs::write(&alternates, format!("{}\n", p(&tmp.path().join("gone/.git/objects")))).unwrap();

    repack(&gitdir).await;

    assert!(!alternates.exists());
}

/// Production: a snapshot borrowed unchanged files from the workspace repo
/// (alternates); the repo was deleted, so its ref points at a tree whose
/// blob is gone and `git repack` failed on every maintenance run, forever.
#[tokio::test]
async fn repack_drops_refs_whose_objects_are_gone_and_keeps_the_rest() {
    if !is_available() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let ws = tmp.path().join("ws");
    std::fs::create_dir_all(&ws).unwrap();
    sh(&ws, &["init", "-q"]);
    write(&ws, "a.txt", b"committed");
    sh(&ws, &["add", "a.txt"]);
    sh(&ws, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "c"]);
    let gitdir = tmp.path().join("snap");
    assert!(init_repo(&gitdir, &ws).await);
    assert!(gitdir.join("objects/info/alternates").exists(), "seeded from the workspace repo");
    let gd = p(&gitdir);
    write(&ws, "b.txt", b"new");
    let borrowed = crate::snapshot_gix::track(&gitdir, &ws, None, MAX_FILE_SIZE, MAX_NEW_FILES).unwrap();
    // A snapshot whose objects all live in the snapshot repo.
    let blob = git(&gd_args(&gd, &["hash-object", "-w", "--stdin"]), None, &[], Some(b"own".to_vec())).await.text().trim().to_string();
    let own = git(&gd_args(&gd, &["mktree"]), None, &[], Some(format!("100644 blob {blob}\town.txt\n").into_bytes())).await.text().trim().to_string();
    ensure_ref(&gitdir, &own).await;
    assert_eq!(list_snapshot_refs(&gitdir).await.len(), 2);

    std::fs::remove_dir_all(&ws).unwrap();
    repack(&gitdir).await;

    let refs = list_snapshot_refs(&gitdir).await;
    assert!(!refs.contains_key(&borrowed), "a snapshot that cannot be read is dropped");
    assert!(refs.contains_key(&own), "a readable snapshot is kept");
    let o = git(&gd_args(&gd, &["repack", "-a", "-d", "-q", "-l"]), None, &[], None).await;
    assert_eq!(o.code, 0, "{}", o.err());
    let o = git(&gd_args(&gd, &["cat-file", "-p", &format!("{own}:own.txt")]), None, &[], None).await;
    assert_eq!(o.text(), "own");
}

// ── track and restore ───────────────────────────────────────────────────

fn sh(dir: &Path, args: &[&str]) {
    // Pin the dates and ignore the developer's global config, so runs are
    // reproducible.
    let st = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" })
        .env("GIT_AUTHOR_DATE", "@1700000000 +0000")
        .env("GIT_COMMITTER_DATE", "@1700000000 +0000")
        .output()
        .unwrap();
    assert!(st.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&st.stderr));
}

fn write(ws: &Path, rel: &str, data: &[u8]) {
    let p = ws.join(rel);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, data).unwrap();
}

/// One mutation step of the workspace.
fn mutate(ws: &Path, step: usize) {
    match step {
        0 => {
            write(ws, "a.txt", b"alpha\n");
            write(ws, "dir/b.txt", b"bee\n");
            write(ws, "dir/sub/c.md", b"# c\n");
            write(ws, "space name.txt", b"s\n");
            write(ws, "\u{fc}n\u{ef}.txt", b"unicode\n");
            write(ws, "empty.txt", b"");
            write(ws, ".gitignore", b"ignored/\n*.log\n");
            write(ws, "ignored/x.txt", b"no\n");
            write(ws, "debug.log", b"no\n");
            write(ws, ".gitattributes", b"*.crlf text eol=lf\n");
            write(ws, "file.crlf", b"one\r\ntwo\r\n");
            write(ws, "big.bin", &vec![b'x'; (MAX_FILE_SIZE + 1) as usize]);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                write(ws, "run.sh", b"#!/bin/sh\n");
                std::fs::set_permissions(ws.join("run.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
                std::os::unix::fs::symlink("a.txt", ws.join("link")).unwrap();
            }
        }
        1 => {
            write(ws, "a.txt", b"alpha two\n");
            std::fs::remove_file(ws.join("dir/b.txt")).unwrap();
            write(ws, "dir/new.txt", b"new\n");
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(ws.join("run.sh"), std::fs::Permissions::from_mode(0o644)).unwrap();
            }
        }
        2 => {
            // file → directory and directory → file
            std::fs::remove_file(ws.join("a.txt")).unwrap();
            write(ws, "a.txt/inner", b"inner\n");
            std::fs::remove_dir_all(ws.join("dir/sub")).unwrap();
            write(ws, "dir/sub", b"now a file\n");
        }
        3 => {
            // stat-only change: same bytes rewritten
            write(ws, "space name.txt", b"s\n");
        }
        4 => {
            // embedded repository → gitlink
            write(ws, "nested/readme", b"n\n");
            let n = ws.join("nested");
            sh(&n, &["init", "-q"]);
            sh(&n, &["-c", "user.name=t", "-c", "user.email=t@t", "add", "."]);
            sh(&n, &["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "n"]);
        }
        _ => unreachable!(),
    }
}

/// A repo made by `git init` (how older builds could create one) tracks and
/// restores every kind of change: edits, deletes, file ↔ directory swaps,
/// mode bits, symlinks, ignored and oversized files, nested repos.
#[tokio::test]
async fn snapshots_track_and_restore_every_kind_of_change() {
    if !is_available() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let ws_g = tmp.path().join("ws");
    let gd_g = tmp.path().join("snap");
    std::fs::create_dir_all(&ws_g).unwrap();
    // Same canonical paths the real callers pass.
    let ws_g = resolve(&ws_g);
    let (gd, wt) = (p(&gd_g), p(&ws_g));
    let o = git(&["init", "-q"], None, &[("GIT_DIR", &gd), ("GIT_WORK_TREE", &wt)], None).await;
    assert_eq!(o.code, 0, "{}", o.err());
    for (k, v) in [("core.autocrlf", "false"), ("core.symlinks", "true"), ("user.email", "snapshot@openagentd.local"), ("user.name", "openagentd-snapshot")] {
        git(&["--git-dir", &gd, "config", k, v], None, &[], None).await;
    }
    let mut last_g: Option<String> = None;
    let mut first = None;
    for step in 0..5 {
        mutate(&ws_g, step);
        let tg = crate::snapshot_gix::track(&gd_g, &ws_g, last_g.as_deref(), MAX_FILE_SIZE, MAX_NEW_FILES).unwrap();
        // Every step changes the snapshot except the stat-only one.
        assert_eq!(last_g.as_deref() == Some(tg.as_str()), step == 3, "step {step} tree {tg} vs previous {last_g:?}");
        last_g = Some(tg.clone());
        first.get_or_insert(tg);
    }
    // The big untracked file and ignored paths are not in the snapshot.
    let ls = git(&wt_args(&gd, &wt, &["ls-files", "-s"]), Some(&ws_g), &[], None).await.text();
    assert!(!ls.contains("big.bin") && !ls.contains("debug.log") && !ls.contains("ignored/"), "{ls}");
    assert!(ls.contains("160000") && ls.contains("\tnested"), "gitlink missing: {ls}");

    // Restore the first snapshot with gix; re-tracking must reproduce it.
    let first = first.unwrap();
    let r = crate::snapshot_gix::restore(&gd_g, &ws_g, &first, false, MAX_FILE_SIZE, MAX_NEW_FILES).unwrap();
    delete_extras(&ws_g, &r.removed);
    assert!(r.added.contains(&"dir/b.txt".to_string()), "{:?}", r.added);
    assert!(r.removed.contains(&"dir/new.txt".to_string()), "{:?}", r.removed);
    assert_eq!(std::fs::read(ws_g.join("a.txt")).unwrap(), b"alpha\n");
    assert_eq!(std::fs::read(ws_g.join("dir/sub/c.md")).unwrap(), b"# c\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert!(std::fs::metadata(ws_g.join("run.sh")).unwrap().permissions().mode() & 0o111 != 0);
        assert_eq!(std::fs::read_link(ws_g.join("link")).unwrap(), Path::new("a.txt"));
    }
    let again = crate::snapshot_gix::track(&gd_g, &ws_g, None, MAX_FILE_SIZE, MAX_NEW_FILES).unwrap();
    // `nested/` (an untracked repo dir after restore) re-adds as a gitlink.
    let d = git(&wt_args(&gd, &wt, &["diff-tree", "-r", "--name-only", &first, &again]), Some(&ws_g), &[], None).await.text();
    assert!(d.trim().is_empty() || d.trim() == "nested", "restore not faithful: {d}");
}
