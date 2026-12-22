"""The release workflows refuse a commit whose CI did not pass.

release.yml, release-desktop.yml and release-ios.yml start by dispatch and
never looked at CI; three past releases were cut on commits whose backend
run failed. ``scripts/check_release_ci.sh`` runs first in each of them and
requires, for the commit it checks out, that the newest push run of
appv3.yml, web.yml and tauri.yml concluded successfully. When a workflow's
path filters skipped the commit (no run for it), the newest push run on
main decides: older than the commit and successful -> the commit changed
nothing the workflow covers, allowed; failed -> refused; newer than the
commit -> the release was dispatched on a stale main, refused.

Each test runs the real script in a throw-away git repo with a fake ``gh``
first on PATH: no network, no GitHub.
"""

from __future__ import annotations

import json
import os
import stat
import subprocess
from pathlib import Path

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "check_release_ci.sh"
WORKFLOWS = ("appv3.yml", "web.yml", "tauri.yml")

FAKE_GH = """\
#!/usr/bin/env python3
import json, os, sys

args = sys.argv[1:]
assert args[:2] == ["run", "list"], f"fake gh: unhandled {' '.join(args)}"


def arg(name):
    return args[args.index(name) + 1] if name in args else None


runs = json.loads(os.environ["FAKE_GH_RUNS"])
pool = runs.get(arg("--workflow"), [])
if arg("--commit"):
    pool = [r for r in pool if r["headSha"] == arg("--commit")]
if arg("--branch"):
    pool = [r for r in pool if r.get("headBranch") == arg("--branch")]
fields = (arg("--json") or "").split(",")
limit = int(arg("--limit") or 20)
print(json.dumps([{k: r[k] for k in fields if k in r} for r in pool[:limit]]))
"""


def _entry(sha, run_id, status="completed", conclusion="success", branch="main"):
    return {
        "headSha": sha,
        "headBranch": branch,
        "status": status,
        "conclusion": conclusion,
        "databaseId": run_id,
        "url": f"https://example.invalid/run/{run_id}",
    }


@pytest.fixture
def repo(tmp_path: Path):
    """A git repo with commits c1 (older) -> c2 -> c3, HEAD at c2."""

    def git(*args: str) -> str:
        out = subprocess.run(
            ["git", "-C", str(tmp_path), "-c", "commit.gpgsign=false", *args],
            check=True,
            capture_output=True,
            text=True,
        )
        return out.stdout.strip()

    git("init", "-q", "-b", "main")

    def commit(name: str) -> str:
        (tmp_path / name).write_text(name)
        git("add", ".")
        git("-c", "user.name=T", "-c", "user.email=user@example.com", "commit", "-qm", name)
        return git("rev-parse", "HEAD")

    c1 = commit("c1")
    c2 = commit("c2")
    c3 = commit("c3")
    git("checkout", "-q", c2)

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    gh = bin_dir / "gh"
    gh.write_text(FAKE_GH)
    gh.chmod(gh.stat().st_mode | stat.S_IXUSR)

    def run(runs: dict, commit_sha: str | None = None) -> subprocess.CompletedProcess:
        env = {
            "PATH": f"{bin_dir}{os.pathsep}{os.defpath}",
            "HOME": str(tmp_path),
            "FAKE_GH_RUNS": json.dumps(runs),
        }
        return subprocess.run(
            [str(SCRIPT)] + ([commit_sha] if commit_sha else []),
            cwd=tmp_path,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )

    return type("Repo", (), {"path": tmp_path, "c1": c1, "c2": c2, "c3": c3, "run": run})


def _all_success(commit: str) -> dict:
    return {wf: [_entry(commit, 10 + i)] for i, wf in enumerate(WORKFLOWS)}


def test_every_workflow_succeeded_for_the_release_commit(repo) -> None:
    proc = repo.run(_all_success(repo.c2), repo.c2)
    assert proc.returncode == 0, proc.stdout + proc.stderr


def test_the_checked_out_commit_is_used_when_none_is_given(repo) -> None:
    # HEAD is c2; the run must be looked up for c2, not any other sha.
    proc = repo.run(_all_success(repo.c2))
    assert proc.returncode == 0, proc.stdout + proc.stderr


def test_a_failed_run_refuses(repo) -> None:
    runs = _all_success(repo.c2)
    runs["appv3.yml"] = [_entry(repo.c2, 7, conclusion="failure")]
    proc = repo.run(runs, repo.c2)
    assert proc.returncode == 1
    output = proc.stdout + proc.stderr
    assert "appv3.yml" in output
    assert "failure" in output
    assert "rerun" in output.lower()


def test_a_cancelled_run_refuses_and_says_why(repo) -> None:
    runs = _all_success(repo.c2)
    runs["web.yml"] = [_entry(repo.c2, 8, conclusion="cancelled")]
    proc = repo.run(runs, repo.c2)
    assert proc.returncode == 1
    output = proc.stdout + proc.stderr
    assert "web.yml" in output
    assert "cancelled" in output


def test_a_still_running_run_refuses_and_says_to_wait(repo) -> None:
    runs = _all_success(repo.c2)
    runs["tauri.yml"] = [_entry(repo.c2, 9, status="in_progress", conclusion=None)]
    proc = repo.run(runs, repo.c2)
    assert proc.returncode == 1
    output = proc.stdout + proc.stderr
    assert "tauri.yml" in output
    assert "wait" in output.lower()


def test_a_missing_run_everywhere_refuses(repo) -> None:
    proc = repo.run({}, repo.c2)
    assert proc.returncode == 1
    output = proc.stdout + proc.stderr
    for wf in WORKFLOWS:
        assert wf in output


def test_a_newer_rerun_that_passed_is_enough(repo) -> None:
    # The run for the commit failed once and was rerun; the newest run
    # record for the commit is the one that counts.
    runs = _all_success(repo.c2)
    runs["appv3.yml"] = [
        _entry(repo.c2, 12, conclusion="success"),
        _entry(repo.c2, 11, conclusion="failure"),
    ]
    proc = repo.run(runs, repo.c2)
    assert proc.returncode == 0, proc.stdout + proc.stderr


def test_a_filter_miss_is_allowed_when_the_older_run_passed(repo) -> None:
    # No run for the release commit (its path filters skip it) and the
    # newest push run on main is older than the commit and successful:
    # the commit changed nothing appv3.yml covers.
    runs = _all_success(repo.c2)
    runs["appv3.yml"] = [_entry(repo.c1, 5)]
    proc = repo.run(runs, repo.c2)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "appv3.yml" in proc.stdout


def test_a_filter_miss_refuses_when_the_older_run_failed(repo) -> None:
    runs = _all_success(repo.c2)
    runs["appv3.yml"] = [_entry(repo.c1, 5, conclusion="failure")]
    proc = repo.run(runs, repo.c2)
    assert proc.returncode == 1
    assert "appv3.yml" in proc.stdout + proc.stderr


def test_main_moved_past_the_release_commit_refuses(repo) -> None:
    # No run for the release commit and the newest push run on main is a
    # newer commit: the release was dispatched on a stale commit.
    runs = _all_success(repo.c2)
    runs["web.yml"] = [_entry(repo.c3, 6)]
    proc = repo.run(runs, repo.c2)
    assert proc.returncode == 1
    output = proc.stdout + proc.stderr
    assert "web.yml" in output
    assert repo.c3[:7] in output


# --- the workflows call it, first and with the right permissions ---------


def _jobs(name: str) -> dict:
    return yaml.safe_load((REPO_ROOT / ".github" / "workflows" / name).read_text())["jobs"]


# workflow -> job whose first steps run before any build
CALLERS = {
    "release.yml": "prepare",
    "release-desktop.yml": "prepare",
    "release-ios.yml": "build",
}
BUILD_HINTS = ("cargo ", "make ", "bun ", "brew ", "xcodebuild", "npm ")


@pytest.mark.parametrize("workflow", sorted(CALLERS))
def test_the_release_workflows_check_ci_before_any_build(workflow: str) -> None:
    steps = _jobs(workflow)[CALLERS[workflow]]["steps"]
    ci = [
        i
        for i, step in enumerate(steps)
        if "check_release_ci.sh" in (step.get("run") or "")
    ]
    assert ci, f"{workflow}:{CALLERS[workflow]} never runs scripts/check_release_ci.sh"
    first_build = next(
        (i for i, step in enumerate(steps) if any(h in (step.get("run") or "") for h in BUILD_HINTS)),
        len(steps),
    )
    assert ci[0] < first_build, f"{workflow}: the CI check must come before any build step"


@pytest.mark.parametrize("workflow", sorted(CALLERS))
def test_the_ci_check_job_can_read_actions(workflow: str) -> None:
    # ``gh run list`` needs actions: read; a job-level permissions block
    # replaces the workflow's, so the job keeps its contents scope too.
    job = _jobs(workflow)[CALLERS[workflow]]
    permissions = job.get("permissions", {})
    assert permissions.get("actions") == "read", f"{workflow}:{CALLERS[workflow]} cannot list runs"
    assert permissions.get("contents") in ("read", "write"), f"{workflow}:{CALLERS[workflow]} lost its contents scope"


def test_the_makefile_runs_the_mobile_tests() -> None:
    text = (REPO_ROOT / "Makefile").read_text()
    section = text.split("verify-mobile:", 1)[1].split("\n\n", 1)[0]
    assert "cargo test --locked" in section
    assert "TAURI_CONFIG" in section
    assert "$(LOCK)" in section


def test_tauri_ci_runs_the_mobile_tests() -> None:
    job = _jobs("tauri.yml")["mobile"]
    test_steps = [
        step for step in job["steps"] if "cargo test --locked" in (step.get("run") or "")
    ]
    assert test_steps, "tauri.yml's mobile job never runs cargo test"
    run = test_steps[0]["run"]
    assert "TAURI_CONFIG" in run
