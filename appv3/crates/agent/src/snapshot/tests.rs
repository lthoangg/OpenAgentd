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

/// A workspace and its snapshot repo, driven the way [`track`] and [`restore`] do.
struct Undo {
    _tmp: tempfile::TempDir,
    ws: PathBuf,
    gitdir: PathBuf,
}

impl Undo {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(&ws).unwrap();
        let (ws, gitdir) = (resolve(&ws), tmp.path().join("snap"));
        crate::snapshot_gix::init(&gitdir, &ws).unwrap();
        Self { _tmp: tmp, ws, gitdir }
    }

    fn track(&self) -> String {
        crate::snapshot_gix::track(&self.gitdir, &self.ws, None, MAX_FILE_SIZE, MAX_NEW_FILES).unwrap()
    }

    fn restore(&self, snapshot: &str) -> crate::snapshot_gix::Restored {
        let r = crate::snapshot_gix::restore(&self.gitdir, &self.ws, snapshot, false, MAX_FILE_SIZE, MAX_NEW_FILES).unwrap();
        delete_extras(&self.ws, &r.removed);
        r
    }

    fn read(&self, rel: &str) -> Option<String> {
        std::fs::read_to_string(self.ws.join(rel)).ok()
    }

    fn commit_all(&self, rel: &str) {
        let dir = self.ws.join(rel);
        sh(&dir, &["init", "-q"]);
        sh(&dir, &["add", "."]);
        sh(&dir, &["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "c"]);
    }
}

/// The snapshot stores only a commit id for a repository inside the
/// workspace, so clearing its folder lost its history and uncommitted files.
#[test]
fn undo_and_redo_leave_a_nested_repository_alone() {
    let u = Undo::new();
    write(&u.ws, "a.txt", b"before");
    write(&u.ws, "lib/code", b"one");
    u.commit_all("lib");
    let start = u.track();

    write(&u.ws, "a.txt", b"after");
    write(&u.ws, "lib/code", b"two");
    u.commit_all("lib");
    write(&u.ws, "lib/draft", b"not committed");
    let end = u.track();

    for (snapshot, a) in [(&start, "before"), (&end, "after")] {
        let r = u.restore(snapshot);
        assert_eq!(u.read("a.txt").as_deref(), Some(a), "files outside the repository are restored");
        assert!(u.ws.join("lib/.git/HEAD").is_file(), "the repository keeps its history");
        assert_eq!(u.read("lib/code").as_deref(), Some("two"));
        assert_eq!(u.read("lib/draft").as_deref(), Some("not committed"));
        assert!(!r.modified.contains(&"lib".to_string()));
    }
    let r = u.restore(&start);
    assert_eq!(r.kept_folders, ["lib"], "undo says which repository it left");
}

/// A repository now stands where the snapshot has a file.
#[test]
fn a_file_does_not_replace_a_folder_that_holds_a_repository() {
    let u = Undo::new();
    write(&u.ws, "lib", b"a file");
    let start = u.track();
    std::fs::remove_file(u.ws.join("lib")).unwrap();
    write(&u.ws, "lib/deep/code", b"one");
    u.commit_all("lib/deep");

    let r = u.restore(&start);
    assert!(u.ws.join("lib/deep/.git/HEAD").is_file());
    assert_eq!(u.read("lib/deep/code").as_deref(), Some("one"));
    assert!(r.kept_folders.contains(&"lib".to_string()), "{:?}", r.kept_folders);
}

/// A file became a folder, and an ignored file was put in it.
#[test]
fn undo_never_replaces_a_folder_that_holds_a_skipped_file() {
    let u = Undo::new();
    write(&u.ws, ".gitignore", b"*.log\n");
    write(&u.ws, "out", b"a file");
    write(&u.ws, "gen", b"a file");
    let start = u.track();
    for dir in ["out", "gen"] {
        std::fs::remove_file(u.ws.join(dir)).unwrap();
        write(&u.ws, &format!("{dir}/deep/made.txt"), b"by the turn");
    }
    write(&u.ws, "out/deep/run.log", b"mine");

    let r = u.restore(&start);
    assert_eq!(u.read("out/deep/run.log").as_deref(), Some("mine"), "no snapshot could bring it back");
    assert_eq!(r.kept_folders, ["out"], "undo says which folder it left");
    assert_eq!(u.read("gen").as_deref(), Some("a file"), "a folder the snapshots hold is replaced");
}

/// A snapshot leaves ignored and oversized files out, so a file missing from
/// it is not proof that the turn created the file.
#[test]
fn undo_keeps_files_that_stop_being_skipped() {
    let u = Undo::new();
    let big = vec![b'x'; (MAX_FILE_SIZE + 1) as usize];
    write(&u.ws, ".gitignore", b"data/\n*.log\n");
    write(&u.ws, "data/deep/set.csv", b"mine");
    write(&u.ws, "run.log", b"mine");
    // An ignore file that ignores itself is in no snapshot.
    write(&u.ws, "venv/.gitignore", b"*\n");
    write(&u.ws, "venv/lib.py", b"mine");
    let first = u.track();
    // A skipped file alone changes no tree: the hash stays the same.
    write(&u.ws, "big.bin", &big);
    let start = crate::snapshot_gix::track(&u.gitdir, &u.ws, Some(&first), MAX_FILE_SIZE, MAX_NEW_FILES).unwrap();
    assert_eq!(first, start);

    write(&u.ws, ".gitignore", b"\n");
    std::fs::remove_file(u.ws.join("venv/.gitignore")).unwrap();
    write(&u.ws, "big.bin", b"small now");
    write(&u.ws, "created.txt", b"by the turn");
    write(&u.ws, "made/created.txt", b"by the turn");
    let end = u.track();

    let r = u.restore(&start);
    assert_eq!(u.read("data/deep/set.csv").as_deref(), Some("mine"));
    assert_eq!(u.read("run.log").as_deref(), Some("mine"));
    assert_eq!(u.read("venv/lib.py").as_deref(), Some("mine"));
    assert_eq!(u.read("big.bin").as_deref(), Some("small now"));
    assert_eq!(u.read(".gitignore").as_deref(), Some("data/\n*.log\n"));
    assert!(!u.ws.join("created.txt").exists() && !u.ws.join("made").exists(), "what the turn created is removed");
    assert_eq!(r.removed, ["created.txt", "made/created.txt"]);

    u.restore(&end);
    assert_eq!(u.read("created.txt").as_deref(), Some("by the turn"));
    assert_eq!(u.read("data/deep/set.csv").as_deref(), Some("mine"));
}
