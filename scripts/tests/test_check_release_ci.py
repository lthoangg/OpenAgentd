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

Each test runs the real script in a shallow clone (depth 1, the way
actions/checkout leaves it) with a fake ``gh`` first on PATH: no network,
no GitHub. The fallback relates the run's commit to the release commit
through GitHub's compare endpoint, which the test records per
``BASE...HEAD`` key.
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
if args[:1] == ["api"]:
    # ``gh api repos/OWNER/REPO/compare/BASE...HEAD``: the recorded status
    # per "BASE...HEAD" key; a missing key is an API error, which the
    # script must refuse on.
    marker = "/compare/"
    if marker not in args[1]:
        sys.exit("fake gh: unhandled api " + " ".join(args))
    status = json.loads(os.environ.get("FAKE_GH_COMPARE", "{}")).get(
        args[1].split(marker, 1)[1]
    )
    if status is None:
        sys.exit("fake gh: no compare recorded for " + args[1])
    print(status)
    sys.exit(0)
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
    """A shallow clone (depth 1) at c2 of a source repo's c1 -> c2 -> c3.

    Only c2 exists as a local object, the way actions/checkout fetches one
    commit: the script cannot relate c1 or c3 with local history and must
    use the GitHub compare endpoint.
    """
    src = tmp_path / "src"
    src.mkdir()

    def git(*args: str) -> str:
        out = subprocess.run(
            ["git", "-C", str(src), "-c", "commit.gpgsign=false", *args],
            check=True,
            capture_output=True,
            text=True,
        )
        return out.stdout.strip()

    git("init", "-q", "-b", "main")

    def commit(name: str) -> str:
        (src / name).write_text(name)
        git("add", ".")
        git("-c", "user.name=T", "-c", "user.email=user@example.com", "commit", "-qm", name)
        return git("rev-parse", "HEAD")

    c1 = commit("c1")
    c2 = commit("c2")
    checkout = tmp_path / "checkout"
    # file:// so --depth applies: a plain path clone hardlinks and ignores it.
    git("clone", "-q", "--depth", "1", f"file://{src}", str(checkout))
    c3 = commit("c3")  # newer than the checkout, absent from it

    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    gh = bin_dir / "gh"
    gh.write_text(FAKE_GH)
    gh.chmod(gh.stat().st_mode | stat.S_IXUSR)

    def run(runs: dict, commit_sha: str | None = None, compares: dict | None = None):
        env = {
            "PATH": f"{bin_dir}{os.pathsep}{os.defpath}",
            "HOME": str(tmp_path),
            "GITHUB_REPOSITORY": "example/openagentd",
            "FAKE_GH_RUNS": json.dumps(runs),
            "FAKE_GH_COMPARE": json.dumps(compares or {}),
        }
        return subprocess.run(
            [str(SCRIPT)] + ([commit_sha] if commit_sha else []),
            cwd=checkout,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )

    return type(
        "Repo",
        (),
        {"path": checkout, "c1": c1, "c2": c2, "c3": c3, "run": run},
    )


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
    # newest push run on main is older than the commit and successful.
    # The checkout is shallow, so the script must ask GitHub's compare
    # endpoint: c2 is "ahead" of c1. The commit changed nothing
    # appv3.yml covers.
    runs = _all_success(repo.c2)
    runs["appv3.yml"] = [_entry(repo.c1, 5)]
    proc = repo.run(runs, repo.c2, compares={f"{repo.c1}...{repo.c2}": "ahead"})
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "appv3.yml" in proc.stdout


def test_a_filter_miss_refuses_when_the_older_run_failed(repo) -> None:
    runs = _all_success(repo.c2)
    runs["appv3.yml"] = [_entry(repo.c1, 5, conclusion="failure")]
    proc = repo.run(runs, repo.c2, compares={f"{repo.c1}...{repo.c2}": "ahead"})
    assert proc.returncode == 1
    assert "appv3.yml" in proc.stdout + proc.stderr


def test_the_fallback_refuses_a_newest_run_that_is_still_running(repo) -> None:
    # Strict like the direct path: an unfinished newest run covers the
    # commit only once it has concluded, so "ahead" + in_progress refuses
    # and says to wait.
    runs = _all_success(repo.c2)
    runs["appv3.yml"] = [_entry(repo.c1, 5, status="in_progress", conclusion=None)]
    proc = repo.run(runs, repo.c2, compares={f"{repo.c1}...{repo.c2}": "ahead"})
    assert proc.returncode == 1
    output = proc.stdout + proc.stderr
    assert "appv3.yml" in output
    assert "wait" in output.lower()


def test_a_diverged_compare_refuses(repo) -> None:
    runs = _all_success(repo.c2)
    runs["appv3.yml"] = [_entry(repo.c1, 5)]
    proc = repo.run(runs, repo.c2, compares={f"{repo.c1}...{repo.c2}": "diverged"})
    assert proc.returncode == 1
    assert "appv3.yml" in proc.stdout + proc.stderr


def test_a_failed_compare_call_refuses(repo) -> None:
    # No compare recorded: the fake gh exits as an API error would. The
    # script must refuse, never assume the run covers the commit.
    runs = _all_success(repo.c2)
    runs["appv3.yml"] = [_entry(repo.c1, 5)]
    proc = repo.run(runs, repo.c2)
    assert proc.returncode == 1
    assert "appv3.yml" in proc.stdout + proc.stderr


def test_main_moved_past_the_release_commit_refuses(repo) -> None:
    # No run for the release commit and the newest push run on main is a
    # newer commit ("behind": the checkout lags the run): the release was
    # dispatched on a stale commit.
    runs = _all_success(repo.c2)
    runs["web.yml"] = [_entry(repo.c3, 6)]
    proc = repo.run(runs, repo.c2, compares={f"{repo.c3}...{repo.c2}": "behind"})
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


@pytest.mark.parametrize("workflow", ["release.yml", "release-desktop.yml"])
def test_the_prepare_job_only_reads_contents(workflow: str) -> None:
    # Nothing in either prepare job writes: the gate lists runs, the rest
    # reads versions and release metadata. Least privilege.
    permissions = _jobs(workflow)["prepare"].get("permissions", {})
    assert permissions.get("contents") == "read", (
        f"{workflow}: prepare needs no contents: write"
    )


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
    # The job runs the tests now, so its name says so. No required status
    # check and no file refers to the old name (checked with rg and the
    # branch-protection API: main has none).
    assert job["name"] == "Cargo test (mobile)"


# --- release-desktop.yml: a run_id publish gates that run's own commit ----


GATE = next(
    step
    for step in _jobs("release-desktop.yml")["prepare"]["steps"]
    if "check_release_ci.sh" in (step.get("run") or "")
)

FAKE_RUN_VIEW = """\
#!/usr/bin/env python3
import json, os, sys

args = sys.argv[1:]
assert args[:2] == ["run", "view"], f"fake gh: unhandled {' '.join(args)}"
repo = args[args.index("--repo") + 1]
assert repo == "example/openagentd", f"fake gh: wrong repo {repo}"
runs = json.loads(os.environ["FAKE_GH_RUNS"])
run = runs.get(args[2])
if run is None:
    sys.exit(f"could not find run {args[2]}")
print(run[args[args.index("--json") + 1]])
"""


def _run_gate(tmp_path: Path, run_id: str, runs: dict) -> subprocess.CompletedProcess:
    """Run the gate step's script with stubbed check scripts."""
    ws = tmp_path / "ws"
    (ws / "scripts").mkdir(parents=True)
    stub = ws / "scripts" / "check_release_ci.sh"
    stub.write_text('#!/bin/sh\necho GATE_CALLED "$*"\n')
    stub.chmod(stub.stat().st_mode | stat.S_IXUSR)
    version = ws / "scripts" / "check_release_version.sh"
    version.write_text('#!/bin/sh\necho VERSION_CALLED "$*"\n')
    version.chmod(version.stat().st_mode | stat.S_IXUSR)
    bin_dir = tmp_path / "gate-bin"
    bin_dir.mkdir()
    gh = bin_dir / "gh"
    gh.write_text(FAKE_RUN_VIEW)
    gh.chmod(gh.stat().st_mode | stat.S_IXUSR)
    env = {
        "PATH": f"{bin_dir}{os.pathsep}{os.defpath}",
        "HOME": str(tmp_path),
        "GH_TOKEN": "x",
        "RUN_ID": run_id,
        "REPO": "example/openagentd",
        "RELEASE_VERSION": "4.5.0",
        "FAKE_GH_RUNS": json.dumps(runs),
    }
    return subprocess.run(
        ["/bin/sh", "-c", GATE["run"]],
        cwd=ws,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )


def test_an_empty_run_id_gates_the_checked_out_commit(tmp_path) -> None:
    proc = _run_gate(tmp_path, "", {})
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert proc.stdout.split() == ["GATE_CALLED"]
    # No run_id: there is no other run's version to compare.
    assert "VERSION_CALLED" not in proc.stdout


def test_a_run_id_gates_that_runs_head_commit(tmp_path) -> None:
    # A run_id publish ships another run's artifacts: the gate must check
    # the commit that run built, not the dispatch commit — and that the
    # version at that commit is the version being released.
    sha = "a" * 40
    proc = _run_gate(tmp_path, "123", {"123": {"name": "Release Desktop", "headSha": sha}})
    assert proc.returncode == 0, proc.stdout + proc.stderr
    lines = proc.stdout.splitlines()
    assert lines[0].split() == ["VERSION_CALLED", sha, "4.5.0"]
    assert lines[1].split() == ["GATE_CALLED", sha]


def test_a_non_numeric_run_id_is_refused(tmp_path) -> None:
    proc = _run_gate(tmp_path, "12x", {"123": {"name": "Release Desktop", "headSha": "a" * 40}})
    assert proc.returncode == 1
    assert "GATE_CALLED" not in proc.stdout
    assert "run_id" in proc.stdout + proc.stderr


def test_a_run_that_is_not_release_desktop_is_refused(tmp_path) -> None:
    proc = _run_gate(tmp_path, "123", {"123": {"name": "CI", "headSha": "a" * 40}})
    assert proc.returncode == 1
    assert "GATE_CALLED" not in proc.stdout


def test_the_gate_never_inlines_the_run_id_input() -> None:
    # Untrusted input reaches the shell only through env, never ${{ }}.
    assert GATE["env"].get("RUN_ID") == "${{ github.event.inputs.run_id }}"
    assert "${{ github.event.inputs.run_id" not in GATE["run"]


# --- release-desktop.yml: a run_id publish ships its own version ---------

# The gate checks the run's commit, but the version and tag come from the
# dispatched checkout: artifacts built before a version bump would publish
# under the new tag. The gate also checks that the run's commit carries
# the version being released, read through the GitHub contents API (the
# checkout has one commit) from the same file release_version.sh reads.

VERSION_SCRIPT = REPO_ROOT / "scripts" / "check_release_version.sh"

CARGO_TOML = """\
[workspace]
resolver = "2"

[workspace.package]
version = "{version}"
edition = "2021"

[dependencies]
"""

FAKE_GH_CONTENT = """\
#!/usr/bin/env python3
import os, sys

args = sys.argv[1:]
assert args[:1] == ["api"], f"fake gh: unhandled {' '.join(args)}"
target = args[-1]
if "contents/appv3/Cargo.toml" not in target or "?ref=" not in target:
    sys.exit("fake gh: unhandled api " + target)
if os.environ.get("FAKE_GH_API_FAIL"):
    sys.exit("fake gh: 404 Not Found")
print(os.environ["FAKE_GH_CARGO"])
"""


def _run_version_check(
    tmp_path: Path, commit: str, expected: str, cargo: str | None = None, api_fail: bool = False
) -> subprocess.CompletedProcess:
    bin_dir = tmp_path / "ver-bin"
    bin_dir.mkdir()
    gh = bin_dir / "gh"
    gh.write_text(FAKE_GH_CONTENT)
    gh.chmod(gh.stat().st_mode | stat.S_IXUSR)
    env = {
        "PATH": f"{bin_dir}{os.pathsep}{os.defpath}",
        "HOME": str(tmp_path),
        "GH_TOKEN": "x",
        "GITHUB_REPOSITORY": "example/openagentd",
        "FAKE_GH_CARGO": cargo if cargo is not None else CARGO_TOML.format(version="4.5.0"),
    }
    if api_fail:
        env["FAKE_GH_API_FAIL"] = "1"
    return subprocess.run(
        [str(VERSION_SCRIPT), commit, expected],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
    )


SHA = "a" * 40


def test_the_version_at_the_runs_commit_may_match(tmp_path) -> None:
    proc = _run_version_check(tmp_path, SHA, "4.5.0")
    assert proc.returncode == 0, proc.stdout + proc.stderr


def test_a_different_version_refuses(tmp_path) -> None:
    # The run built 4.4.0 artifacts; publishing them under v4.5.0 would
    # put the wrong binaries on the tag and into the updater feed.
    cargo = CARGO_TOML.format(version="4.4.0")
    proc = _run_version_check(tmp_path, SHA, "4.5.0", cargo=cargo)
    assert proc.returncode == 1
    output = proc.stdout + proc.stderr
    assert "4.4.0" in output
    assert "4.5.0" in output
    assert "tag" in output.lower()


def test_an_api_error_refuses(tmp_path) -> None:
    proc = _run_version_check(tmp_path, SHA, "4.5.0", api_fail=True)
    assert proc.returncode == 1


def test_an_unreadable_version_refuses(tmp_path) -> None:
    # The file exists but carries no [workspace.package] version.
    proc = _run_version_check(tmp_path, SHA, "4.5.0", cargo="[workspace]\nresolver = \"2\"\n")
    assert proc.returncode == 1


def test_the_version_step_runs_before_the_gate() -> None:
    steps = _jobs("release-desktop.yml")["prepare"]["steps"]
    version_i = next(i for i, s in enumerate(steps) if s.get("id") == "version")
    gate_i = next(
        i for i, s in enumerate(steps) if "check_release_ci.sh" in (s.get("run") or "")
    )
    assert version_i < gate_i, "the gate needs the dispatched version to compare"
    assert GATE["env"].get("RELEASE_VERSION") == "${{ steps.version.outputs.version }}"


# --- release-desktop.yml: the publish job's permissions -------------------


def test_the_publish_job_can_read_actions() -> None:
    # ``run_id`` publishes download another run's artifacts, which needs
    # actions: read; a job-level permissions block replaces the workflow's
    # contents: write. Nothing else in the job touches another scope: the
    # steps are checkout, download-artifact, local scripts and
    # ``gh release view/create/upload/edit`` (contents).
    permissions = _jobs("release-desktop.yml")["publish"].get("permissions", {})
    assert permissions.get("actions") == "read", (
        "release-desktop.yml: publish cannot download another run's artifacts"
    )
    assert permissions.get("contents") == "write", (
        "release-desktop.yml: publish lost its contents scope"
    )
