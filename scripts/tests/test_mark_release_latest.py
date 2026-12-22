"""A release becomes GitHub's "latest" only when its full asset set is there.

``gh release create`` marks a release latest at once, so install.sh,
install.ps1, ``agentd upgrade`` and the Homebrew formula (which resolve
``releases/latest``) saw the new version ~15 minutes before
release-desktop.yml attached the installers. Both publish workflows now
create the release with ``--latest=false`` and call
``scripts/mark_release_latest.sh`` after their uploads; the script marks it
latest only when every CLI archive with its checksum and the macOS,
Windows and Linux installers are on the release, in either order, and an
older release never takes over.

Each test runs the real script with a fake ``gh`` first on PATH over a JSON
state file: no network, no GitHub.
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
SCRIPT = REPO_ROOT / "scripts" / "mark_release_latest.sh"

FAKE_GH = """\
#!/usr/bin/env python3
import json, os, sys

args = sys.argv[1:]
path = os.environ["FAKE_GH_STATE"]
state = json.loads(open(path).read())
state.setdefault("calls", []).append(args)


def save():
    open(path, "w").write(json.dumps(state))


if args[:2] == ["release", "view"] and "--json" in args:
    tag = args[2]
    rel = state["releases"].get(tag)
    if rel is None:
        sys.exit("release not found: " + tag)
    print(json.dumps({
        "tagName": tag,
        "assets": [{"name": n} for n in rel["assets"]],
        "isPrerelease": rel.get("isPrerelease", False),
        "isDraft": rel.get("isDraft", False),
    }))
elif args[:2] == ["release", "list"]:
    print(json.dumps([
        {"tagName": t, "isLatest": t == state.get("latest")}
        for t in state["releases"]
    ]))
elif args[:2] == ["release", "edit"]:
    if "--latest" not in args:
        sys.exit("fake gh: unexpected release edit: " + " ".join(args))
    state["latest"] = args[2]
    save()
else:
    sys.exit("fake gh: unhandled " + " ".join(args))
"""

V = "4.5.0"


def cli_assets(version: str = V) -> list[str]:
    names: list[str] = []
    for target, ext in (
        ("aarch64-apple-darwin", "tar.gz"),
        ("x86_64-unknown-linux-gnu", "tar.gz"),
        ("aarch64-unknown-linux-gnu", "tar.gz"),
        ("x86_64-pc-windows-msvc", "zip"),
    ):
        names += [
            f"openagentd-{version}-{target}.{ext}",
            f"openagentd-{version}-{target}.{ext}.sha256",
        ]
    return names


def desktop_assets(version: str = V) -> list[str]:
    return [
        f"OpenAgentd_{version}_aarch64.dmg",
        f"OpenAgentd_{version}_x64_en-US.msi",
        f"OpenAgentd_{version}_x64_en-US.msi.sha256",
        f"OpenAgentd_{version}_amd64.deb",
        f"OpenAgentd_{version}_amd64.deb.sha256",
    ]


@pytest.fixture
def repo(tmp_path: Path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    gh = bin_dir / "gh"
    gh.write_text(FAKE_GH)
    gh.chmod(gh.stat().st_mode | stat.S_IXUSR)
    state_path = tmp_path / "gh-state.json"

    def make_state(releases: dict, latest: str | None = None) -> Path:
        state_path.write_text(json.dumps({"releases": releases, "latest": latest}))
        return state_path

    def run(tag: str) -> subprocess.CompletedProcess:
        env = {
            "PATH": f"{bin_dir}{os.pathsep}{os.defpath}",
            "HOME": str(tmp_path),
            "FAKE_GH_STATE": str(state_path),
        }
        return subprocess.run(
            [str(SCRIPT), tag],
            cwd=tmp_path,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
        )

    return type(
        "Repo",
        (),
        {
            "make_state": make_state,
            "run": run,
            "state": state_path,
            "latest": lambda: json.loads(state_path.read_text()).get("latest"),
            "edits": lambda: [
                c
                for c in json.loads(state_path.read_text()).get("calls", [])
                if c[:2] == ["release", "edit"]
            ],
        },
    )


def _release(assets: list[str], **flags) -> dict:
    return {"assets": assets, **flags}


def test_cli_files_alone_do_not_make_it_latest(repo) -> None:
    repo.make_state({f"v{V}": _release(cli_assets())})
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() is None
    assert repo.edits() == []
    assert "OpenAgentd" in proc.stdout  # names what is missing


def test_desktop_files_alone_do_not_make_it_latest(repo) -> None:
    repo.make_state({f"v{V}": _release(desktop_assets())})
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() is None
    assert repo.edits() == []


def test_cli_first_then_desktop_makes_it_latest(repo) -> None:
    repo.make_state({f"v{V}": _release(cli_assets())})
    assert repo.run(f"v{V}").returncode == 0
    assert repo.latest() is None
    # release-desktop.yml uploads the installers, then calls the script.
    repo.make_state({f"v{V}": _release(cli_assets() + desktop_assets())})
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() == f"v{V}"
    assert len(repo.edits()) == 1


def test_desktop_first_then_cli_makes_it_latest(repo) -> None:
    repo.make_state({f"v{V}": _release(desktop_assets())})
    assert repo.run(f"v{V}").returncode == 0
    assert repo.latest() is None
    repo.make_state({f"v{V}": _release(desktop_assets() + cli_assets())})
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() == f"v{V}"


def test_a_single_platform_run_never_makes_it_latest(repo) -> None:
    # A ``platform: windows`` desktop run has the MSI but not the rest.
    partial = [
        "OpenAgentd_4.5.0_x64_en-US.msi",
        "OpenAgentd_4.5.0_x64_en-US.msi.sha256",
    ]
    repo.make_state({f"v{V}": _release(cli_assets() + partial)})
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() is None
    assert repo.edits() == []


def test_a_missing_checksum_refuses(repo) -> None:
    assets = cli_assets() + desktop_assets()
    assets.remove("openagentd-4.5.0-x86_64-pc-windows-msvc.zip.sha256")
    repo.make_state({f"v{V}": _release(assets)})
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() is None
    assert repo.edits() == []


def test_a_missing_platform_refuses(repo) -> None:
    assets = [a for a in cli_assets() + desktop_assets() if not a.endswith("_aarch64.dmg")]
    repo.make_state({f"v{V}": _release(assets)})
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() is None


def test_an_older_release_never_takes_over(repo) -> None:
    # A rerun of release-desktop for 4.4.0 while 4.5.0 is latest.
    repo.make_state(
        {
            "v4.4.0": _release(cli_assets("4.4.0") + desktop_assets("4.4.0")),
            f"v{V}": _release(cli_assets() + desktop_assets()),
        },
        latest=f"v{V}",
    )
    proc = repo.run("v4.4.0")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() == f"v{V}"
    assert repo.edits() == []


def test_a_newer_release_still_takes_over(repo) -> None:
    repo.make_state(
        {
            "v4.4.0": _release(cli_assets("4.4.0") + desktop_assets("4.4.0")),
            f"v{V}": _release(cli_assets() + desktop_assets()),
        },
        latest="v4.4.0",
    )
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() == f"v{V}"


def test_a_rerun_changes_nothing(repo) -> None:
    repo.make_state({f"v{V}": _release(cli_assets() + desktop_assets())})
    assert repo.run(f"v{V}").returncode == 0
    assert repo.latest() == f"v{V}"
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert "already" in proc.stdout.lower()
    assert len(repo.edits()) == 1


@pytest.mark.parametrize("malformed", ["nightly", "v4.5", "vX.Y.Z"])
def test_a_malformed_current_latest_warns_and_keeps_it(repo, malformed: str) -> None:
    # The full set is on the tag but the current latest is not a plain
    # v<X.Y.Z>: the script must not fail the workflow after the uploads
    # are done, and must not guess which release is newer. It warns and
    # leaves the decision to a person.
    repo.make_state(
        {
            f"v{V}": _release(cli_assets() + desktop_assets()),
            malformed: _release(["latest.json"]),
        },
        latest=malformed,
    )
    proc = repo.run(f"v{V}")
    assert proc.returncode == 0, proc.stdout + proc.stderr
    assert repo.latest() == malformed
    assert repo.edits() == []
    assert "warning" in proc.stdout.lower()


def test_the_rolling_releases_are_refused(repo) -> None:
    repo.make_state({"latest-desktop": _release(["latest.json"], isPrerelease=True)})
    proc = repo.run("latest-desktop")
    assert proc.returncode == 1
    assert repo.edits() == []


@pytest.mark.parametrize("tag", ["v4.5", "v4.5.0-rc1"])
def test_an_imprecise_tag_argument_is_refused(repo, tag: str) -> None:
    # The argument must be a plain v<X.Y.Z>, the same pattern the script
    # applies to the current latest: an incomplete or suffixed tag must
    # never become latest even when its asset set looks complete.
    repo.make_state({tag: _release(cli_assets(tag[1:]) + desktop_assets(tag[1:]))})
    proc = repo.run(tag)
    assert proc.returncode == 1
    assert repo.edits() == []
    assert "v<X.Y.Z>" in proc.stdout + proc.stderr


def test_a_prerelease_or_draft_version_is_refused(repo) -> None:
    repo.make_state({f"v{V}": _release(cli_assets() + desktop_assets(), isPrerelease=True)})
    assert repo.run(f"v{V}").returncode == 1
    repo.make_state({f"v{V}": _release(cli_assets() + desktop_assets(), isDraft=True)})
    assert repo.run(f"v{V}").returncode == 1
    assert repo.edits() == []


# --- the workflows create with --latest=false and call the script --------


def _jobs(name: str) -> dict:
    return yaml.safe_load((REPO_ROOT / ".github" / "workflows" / name).read_text())["jobs"]


@pytest.mark.parametrize("workflow", ["release.yml", "release-desktop.yml"])
def test_the_publish_job_creates_the_release_without_latest(workflow: str) -> None:
    publish = _jobs(workflow)["publish"]
    create = [
        step
        for step in publish["steps"]
        if "gh release create" in (step.get("run") or "") and "latest-desktop" not in (step.get("run") or "")
    ]
    assert create, f"{workflow}: the publish job never creates the versioned release"
    assert all("--latest=false" in (step["run"]) for step in create), (
        f"{workflow}: the release must not become latest at creation"
    )


@pytest.mark.parametrize("workflow", ["release.yml", "release-desktop.yml"])
def test_the_publish_job_marks_latest_after_uploading(workflow: str) -> None:
    publish = _jobs(workflow)["publish"]
    runs = [(i, step.get("run") or "") for i, step in enumerate(publish["steps"])]
    mark = [i for i, run in runs if "mark_release_latest.sh" in run]
    upload = [i for i, run in runs if "gh release upload" in run or "gh release create" in run]
    assert mark, f"{workflow}: the publish job never calls scripts/mark_release_latest.sh"
    assert upload and mark[0] > max(upload), f"{workflow}: the mark step must run after the uploads"
    step = publish["steps"][mark[0]]
    assert step.get("env", {}).get("GH_TOKEN"), f"{workflow}: the mark step has no token"


def test_the_desktop_mark_step_survives_a_failed_step() -> None:
    # A failing rolling-release upload must not skip the mark step: the
    # script re-checks the full set on GitHub, so running it after a
    # failed upload is safe (it refuses to mark an incomplete release).
    publish = _jobs("release-desktop.yml")["publish"]
    step = next(
        s for s in publish["steps"] if "mark_release_latest.sh" in (s.get("run") or "")
    )
    assert "!cancelled()" in (step.get("if") or ""), (
        "release-desktop.yml: the mark step must run even when an earlier step failed"
    )


def test_the_rolling_desktop_release_is_untouched() -> None:
    text = (REPO_ROOT / ".github" / "workflows" / "release-desktop.yml").read_text()
    # The updater's rolling release stays a prerelease and is never marked
    # latest; the mark script only ever sees the versioned tag.
    assert "--prerelease" in text
    assert "latest-desktop" in text
    rolling = [
        step
        for step in _jobs("release-desktop.yml")["publish"]["steps"]
        if "latest-desktop" in (step.get("run") or "")
    ]
    assert rolling, "the rolling latest-desktop step is gone"
    assert all("mark_release_latest" not in (step.get("run") or "") for step in rolling)


def test_homebrew_publishes_the_version_just_released() -> None:
    workflow = yaml.safe_load(
        (REPO_ROOT / ".github" / "workflows" / "publish-homebrew.yml").read_text()
    )
    text = (REPO_ROOT / ".github" / "workflows" / "publish-homebrew.yml").read_text()
    # The trigger on Release completion keeps the version just released via
    # the run's head commit; releases/latest only becomes the new version
    # once the desktop installers land, so it cannot be the only source.
    # (PyYAML reads the bare ``on`` key as True.)
    triggers = workflow.get(True) or workflow.get("on") or {}
    assert "workflow_dispatch" in triggers
    assert triggers["workflow_run"]["workflows"] == ["Release"]
    assert "workflow_run.head_sha" in text
    # The refusal below 3.x stays.
    assert "[0-2].*" in text
