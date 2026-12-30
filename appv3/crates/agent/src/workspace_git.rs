//! The workspace's git actions: the read-only flags every git call carries,
//! the probe they share, and the destructive discard, undo and revert the
//! Changes view runs. Every `workspace` here is one the caller has already
//! put through `manager::validate_workspace`; nothing below checks it again.

use std::path::{Path, PathBuf};
use std::time::Duration;

/// Global flags for the panels' read-only git calls, which run after every
/// agent tool call. Without them `git status` and `git diff` take
/// `.git/index.lock` to save a refreshed index, so the agent's own `git
/// add`/`commit` collides with them, and a killed call strands the lock.
/// `git diff` ignores `--no-optional-locks`, hence `diff.autoRefreshIndex`.
/// `core.fsmonitor=false` and `log.showSignature=false`: a repo's own config
/// must not command a program from these calls; the diff-producing ones add
/// `--no-ext-diff --no-textconv` for the same reason. The boundary, by
/// decision: a `filter.*.clean` the repo configures still runs, because Git
/// LFS needs it, and the user's own discard, undo and revert run git as the
/// user would, hooks included.
pub const READ_ONLY_GIT: [&str; 7] = ["--no-optional-locks", "-c", "diff.autoRefreshIndex=false", "-c", "core.fsmonitor=false", "-c", "log.showSignature=false"];

/// Run git: stdout on success, `None` on any failure. Read-only calls only.
pub async fn git(cwd: &str, args: &[&str]) -> Option<String> {
    let args: Vec<&str> = READ_ONLY_GIT.iter().chain(args).copied().collect();
    let o = crate::worktrees::run_git_timeout(Path::new(cwd), &args, Duration::from_secs(5)).await.ok()?;
    (o.code == 0).then_some(o.stdout)
}

/// The workspace-root-relative `rel`'s parent directory, resolved: symlinks
/// in it are followed, and the result must stay inside the workspace root.
/// The last component is not resolved: a symlink there is the entry itself,
/// and following it would act on — or refuse — its target.
fn resolve_parent(root: &Path, rel: &str) -> Result<PathBuf, GitActionError> {
    let joined = root.join(rel);
    let parent = joined.parent().ok_or_else(|| GitActionError::Refused("Invalid file path.".into()))?;
    let parent = appv3_tools::paths::resolve(parent);
    if !parent.starts_with(appv3_tools::paths::resolve(root)) {
        return Err(GitActionError::Refused("Path escapes workspace root.".into()));
    }
    Ok(parent)
}

/// Discard one file's changes in the workspace `workspace`: a file staged
/// as new leaves the index and the work tree, an edited one is restored
/// from HEAD.
pub async fn discard_file(workspace: &str, rel: &str, status: &str) -> Result<(), GitActionError> {
    let root = Path::new(workspace);
    if !root.join(".git").exists() {
        return Err(GitActionError::Refused("Not a git repository.".into()));
    }
    if rel.starts_with('/') || rel.ends_with('/') || rel.split('/').any(|p| p == ".." || p.eq_ignore_ascii_case(".git")) {
        return Err(GitActionError::Refused("Invalid file path.".into()));
    }
    // Before git changes anything. The entry discarded is the path itself,
    // even when it is a symlink: only its parent is resolved.
    resolve_parent(root, rel)?;
    if status == "A" {
        // A file staged as new is in the index but not in HEAD, so
        // discarding it removes it from the index too, not just the work
        // tree. An untracked file is not in the index: nothing to remove. A
        // lookup that fails (an unreadable or corrupt index) must not read
        // as "not in the index": refuse, and delete nothing. `-f` because git
        // refuses a file staged as new and then edited again.
        let listed = match git(workspace, &["--literal-pathspecs", "ls-files", "-z", "--", rel]).await {
            Some(s) => s,
            None => return Err(GitActionError::Failed("Could not read the git index; nothing was discarded.".into())),
        };
        if !listed.trim_end_matches('\0').is_empty() {
            let o = crate::worktrees::run_git_timeout(root, &["--literal-pathspecs", "rm", "--cached", "-f", "-q", "--", rel], Duration::from_secs(10))
                .await
                .map_err(|e| GitActionError::Failed(e.detail))?;
            if o.code != 0 {
                return Err(GitActionError::Failed(format!("git rm failed: {}", o.stderr.trim())));
            }
        }
        // Delete the entry itself, its parent resolved again right before:
        // resolving the whole path would follow a symlink to its target
        // and delete that instead.
        let joined = root.join(rel);
        let name = joined.file_name().ok_or_else(|| GitActionError::Refused("Invalid file path.".into()))?;
        let parent = resolve_parent(root, rel)?;
        match std::fs::remove_file(parent.join(name)) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(GitActionError::Failed(format!("Could not delete file: {e}"))),
        }
    } else {
        // Restore the file fully from HEAD and treat its name literally:
        // `git checkout -- <rel>` restores from the index (staged edits
        // stay) and reads the name as a pathspec pattern.
        if git(workspace, &["rev-parse", "--verify", "--quiet", "HEAD"]).await.is_none() {
            return Err(GitActionError::Refused("The repository has no commits to restore from yet.".into()));
        }
        let o = crate::worktrees::run_git_timeout(root, &["--literal-pathspecs", "restore", "--source=HEAD", "--staged", "--worktree", "--", rel], Duration::from_secs(10))
            .await
            .map_err(|e| GitActionError::Failed(e.detail))?;
        if o.code != 0 {
            return Err(GitActionError::Failed(format!("git restore failed: {}", o.stderr.trim())));
        }
        // A conflicted path (a merge left it `UU`) comes back as HEAD's
        // version with every conflict stage gone; a stage that survived
        // would leave the file half done, so say so.
        let stages = match git(workspace, &["--literal-pathspecs", "ls-files", "-u", "-z", "--", rel]).await {
            Some(s) => s,
            None => return Err(GitActionError::Failed("Could not read the git index after restoring; the file may be half done.".into())),
        };
        if !stages.trim_end_matches('\0').is_empty() {
            return Err(GitActionError::Failed(format!("git restore left {rel} conflicted.")));
        }
    }
    Ok(())
}

/// Undo the newest commit in the workspace `workspace`: a soft reset to
/// HEAD~1 (its files stay), or the branch ref removed when it is the first
/// commit. Refused when the parent exists but cannot be read.
pub async fn undo_commit(workspace: &str) -> Result<(), GitActionError> {
    let root = Path::new(workspace);
    if !root.join(".git").exists() {
        return Err(GitActionError::Refused("Not a git repository.".into()));
    }
    if git(workspace, &["rev-parse", "--verify", "HEAD"]).await.is_none() {
        return Err(GitActionError::Refused("No commits to undo.".into()));
    }
    // The commit names its parents even where the clone leaves them out.
    let Some(commit) = git(workspace, &["cat-file", "commit", "HEAD"]).await else {
        return Err(GitActionError::Failed("Could not read the newest commit.".into()));
    };
    let is_first = !commit.lines().take_while(|l| !l.is_empty()).any(|l| l.starts_with("parent "));
    if !is_first && git(workspace, &["rev-parse", "--verify", "HEAD~1"]).await.is_none() {
        return Err(GitActionError::Refused("The commit before this one is not in this clone (a shallow clone). Fetch it with `git fetch --deepen=1`, then try again.".into()));
    }
    let args: &[&str] = if is_first { &["update-ref", "-d", "HEAD"] } else { &["reset", "--soft", "HEAD~1"] };
    let o = crate::worktrees::run_git_timeout(root, args, Duration::from_secs(10)).await.map_err(|e| GitActionError::Failed(e.detail))?;
    if o.code != 0 {
        let d = if o.stderr.trim().is_empty() { o.stdout.trim() } else { o.stderr.trim() };
        return Err(GitActionError::Failed(format!("git reset failed: {d}")));
    }
    Ok(())
}

/// What a git operation leaves in the repository while it is unfinished.
const IN_PROGRESS: [(&str, &str); 6] = [
    ("REVERT_HEAD", "revert"),
    ("CHERRY_PICK_HEAD", "cherry-pick"),
    ("MERGE_HEAD", "merge"),
    ("rebase-merge", "rebase"),
    ("rebase-apply", "rebase"),
    ("sequencer", "revert or cherry-pick"),
];

/// Revert the commit `sha` in the workspace `workspace`, aborting the
/// revert when it conflicts. Refused while another operation is unfinished:
/// git would refuse too, and the abort would then end that operation.
pub async fn revert_commit(workspace: &str, sha: &str) -> Result<(), GitActionError> {
    let root = Path::new(workspace);
    if !root.join(".git").exists() {
        return Err(GitActionError::Refused("Not a git repository.".into()));
    }
    let Some(git_dir) = git(workspace, &["rev-parse", "--absolute-git-dir"]).await.map(|d| PathBuf::from(d.trim_end())) else {
        return Err(GitActionError::Failed("Could not read the repository.".into()));
    };
    if let Some((_, op)) = IN_PROGRESS.iter().find(|(name, _)| git_dir.join(name).exists()) {
        return Err(GitActionError::Refused(format!("A {op} is in progress in this repository. Finish or abort it first.")));
    }
    let o = crate::worktrees::run_git_timeout(root, &["revert", "--no-edit", sha], Duration::from_secs(15)).await.map_err(|e| GitActionError::Failed(e.detail))?;
    if o.code != 0 {
        // Only a revert of this commit is this call's to end.
        let ours = git(workspace, &["rev-parse", "--verify", &format!("{sha}^{{commit}}")]).await;
        if ours.is_some() && git(workspace, &["rev-parse", "--verify", "REVERT_HEAD"]).await == ours {
            let _ = crate::worktrees::run_git_timeout(root, &["revert", "--abort"], Duration::from_secs(15)).await;
        }
        let d = if o.stderr.trim().is_empty() { o.stdout.trim() } else { o.stderr.trim() };
        return Err(GitActionError::Refused(format!("Revert failed (likely due to conflicts):\n{d}")));
    }
    Ok(())
}

#[derive(Debug, thiserror::Error)]
pub enum GitActionError {
    /// Refused before git changed anything: the 400 detail.
    #[error("{0}")]
    Refused(String),
    /// Failed after starting, or a git run that could not complete: the
    /// 500 detail.
    #[error("{0}")]
    Failed(String),
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(dir: &Path, args: &[&str]) -> (bool, String) {
        let o = std::process::Command::new("git").args(["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"]).args(args).current_dir(dir).output().unwrap();
        (o.status.success(), String::from_utf8_lossy(&o.stdout).trim().to_string())
    }

    fn commit(dir: &Path, text: &str) -> String {
        std::fs::write(dir.join("a.txt"), text).unwrap();
        assert!(run(dir, &["add", "."]).0 && run(dir, &["commit", "-q", "-m", text]).0);
        run(dir, &["rev-parse", "HEAD"]).1
    }

    /// A repository with three commits that each rewrite `a.txt`.
    fn repo() -> (tempfile::TempDir, [String; 3]) {
        let d = tempfile::tempdir().unwrap();
        assert!(run(d.path(), &["init", "-q"]).0);
        for (k, v) in [("user.name", "t"), ("user.email", "t@t"), ("commit.gpgsign", "false"), ("core.autocrlf", "false")] {
            run(d.path(), &["config", k, v]);
        }
        let shas = ["one\n", "two\n", "three\n"].map(|t| commit(d.path(), t));
        (d, shas)
    }

    #[tokio::test]
    async fn revert_leaves_an_operation_in_progress_alone() {
        for op in ["revert", "cherry-pick"] {
            let (d, shas) = repo();
            assert!(!run(d.path(), &[op, "--no-edit", &shas[1]]).0 || op == "cherry-pick");
            if op == "cherry-pick" {
                run(d.path(), &["reset", "-q", "--hard", &shas[0]]);
                assert!(!run(d.path(), &[op, &shas[2]]).0, "the pick conflicts");
            }
            std::fs::write(d.path().join("a.txt"), "resolved by hand\n").unwrap();
            run(d.path(), &["add", "a.txt"]);
            let e = revert_commit(&d.path().display().to_string(), &shas[0]).await.unwrap_err();
            assert!(matches!(&e, GitActionError::Refused(m) if m.contains("in progress")), "{op}: {e}");
            assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "resolved by hand\n", "{op}");
            let head = if op == "revert" { "REVERT_HEAD" } else { "CHERRY_PICK_HEAD" };
            assert!(d.path().join(".git").join(head).exists(), "{op} is still in progress");
        }
    }

    #[tokio::test]
    async fn a_conflicting_revert_is_cleaned_up_and_one_that_never_starts_changes_nothing() {
        let (d, shas) = repo();
        let ws = d.path().display().to_string();
        assert!(revert_commit(&ws, &shas[1]).await.is_err());
        assert!(!d.path().join(".git/REVERT_HEAD").exists());
        assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "three\n");
        // Uncommitted edits stop git before it starts.
        std::fs::write(d.path().join("a.txt"), "edited\n").unwrap();
        assert!(revert_commit(&ws, &shas[2]).await.is_err());
        assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "edited\n");
    }

    #[tokio::test]
    async fn undo_refuses_when_the_parent_is_not_in_the_clone() {
        let (d, _) = repo();
        let to = tempfile::tempdir().unwrap();
        let clone = to.path().join("c");
        assert!(run(to.path(), &["clone", "-q", "--depth", "1", &format!("file://{}", d.path().display()), "c"]).0);
        let head = run(&clone, &["rev-parse", "HEAD"]);
        let e = undo_commit(&clone.display().to_string()).await.unwrap_err();
        assert!(matches!(&e, GitActionError::Refused(m) if m.contains("shallow")), "{e}");
        assert_eq!(run(&clone, &["rev-parse", "HEAD"]), head);
    }

    #[tokio::test]
    async fn undo_takes_back_one_commit_down_to_the_first() {
        let (d, shas) = repo();
        let ws = d.path().display().to_string();
        undo_commit(&ws).await.unwrap();
        assert_eq!(run(d.path(), &["rev-parse", "HEAD"]).1, shas[1]);
        undo_commit(&ws).await.unwrap();
        undo_commit(&ws).await.unwrap();
        assert!(!run(d.path(), &["rev-parse", "--verify", "HEAD"]).0, "the first commit is undone");
        assert_eq!(std::fs::read_to_string(d.path().join("a.txt")).unwrap(), "three\n", "the files stay");
    }
}
