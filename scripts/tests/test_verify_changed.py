"""`make verify-changed` picks the gates for a change, and CI runs the same
gates for the same paths."""

from __future__ import annotations

import importlib.util
import re
import subprocess
import sys
from pathlib import Path

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / "scripts" / "verify_changed.py"
WORKFLOWS = REPO_ROOT / ".github" / "workflows"

spec = importlib.util.spec_from_file_location("verify_changed", SCRIPT)
assert spec and spec.loader
mod = importlib.util.module_from_spec(spec)
sys.modules["verify_changed"] = mod
spec.loader.exec_module(mod)

# The workflow that runs each gate's checks in CI, and for tauri.yml the
# paths-filter output that switches the gate's job on. None: no CI job runs
# the gate (verify-signing needs macOS; CI's tooling job runs on Linux).
CI = {
    "verify-backend": ("appv3.yml", None),
    "verify-web": ("web.yml", None),
    "verify-cloud": ("cloud.yml", None),
    "verify-scripts": ("docs.yml", None),
    "verify-shell-core": ("tauri.yml", "shell_core"),
    "verify-desktop": ("tauri.yml", "desktop"),
    "verify-mobile": ("tauri.yml", "mobile"),
    "verify-signing": None,
}


def _workflow(name: str) -> dict:
    # BaseLoader keeps the `on` key a string (YAML 1.1 reads it as true).
    return yaml.load((WORKFLOWS / name).read_text(encoding="utf-8"), Loader=yaml.BaseLoader)


def _path_filters(name: str, job_filter: str | None) -> list[list[str]]:
    """Every path list a change must pass for the workflow's job to run."""
    workflow = _workflow(name)
    filters = [event["paths"] for event in workflow["on"].values() if isinstance(event, dict) and "paths" in event]
    if job_filter:
        steps = [step for job in workflow["jobs"].values() for step in job["steps"]]
        (block,) = [step["with"]["filters"] for step in steps if "paths-filter" in step.get("uses", "")]
        filters.append(yaml.safe_load(block)[job_filter])
    return filters


def _example(glob: str) -> str:
    return glob.replace("**", "some/file").replace("*", "some")


def test_a_change_selects_every_surface_that_builds_or_reads_it():
    assert mod.targets_for(["web/src/App.tsx"]) == ["verify-web"]
    assert mod.targets_for(["appv3/crates/api/src/lib.rs"]) == ["verify-backend"]
    # The backend and the phone link the protocol crate.
    assert mod.targets_for(["native/cloud/src/lib.rs"]) == ["verify-cloud", "verify-backend", "verify-mobile"]
    # Web tests hold the menu's shortcuts to the in-app table.
    assert mod.targets_for(["desktop/src-tauri/src/menu.rs"]) == ["verify-scripts", "verify-web", "verify-desktop"]
    assert mod.targets_for(["appv3/crates/agent/data/sse_events.json"]) == ["verify-web", "verify-backend"]
    assert mod.targets_for(["appv3/crates/preview/assets/inspector.js"]) == ["verify-web", "verify-backend", "verify-desktop"]
    assert mod.targets_for(["install.sh", "mobile/scripts/publish-apk.sh"]) == ["verify-scripts"]
    # The signing test is out of verify-scripts; a signing change still runs it.
    assert mod.targets_for(["desktop/scripts/sign-macos-release.sh"]) == ["verify-scripts", "verify-signing"]
    # verify-quick, which always runs, covers these.
    assert mod.targets_for(["README.md", "CONTRIBUTING.md", "LICENSE"]) == []


def test_globs_follow_workflow_path_syntax():
    assert mod.glob_matches("web/**", "web/src/api/client/index.ts")
    assert not mod.glob_matches("web/**", "webview/a.ts")
    assert mod.glob_matches("**/*.md", "README.md")
    assert mod.glob_matches("**/*.md", "documents/assets/brand/README.md")
    assert mod.glob_matches("desktop/src-tauri/tauri*.conf.json", "desktop/src-tauri/tauri.dev.conf.json")
    assert not mod.glob_matches("desktop/src-tauri/*.json", "desktop/src-tauri/capabilities/default.json")
    assert not mod.glob_matches("Makefile", "mobile/Makefile")


def test_every_gate_is_a_make_target_with_a_place_in_the_run_order():
    makefile = (REPO_ROOT / "Makefile").read_text(encoding="utf-8")
    gates = {target for _, targets in mod.RULES for target in targets}
    assert gates == set(mod.ORDER) == set(CI)
    for gate in (*gates, "verify-quick", "verify-changed"):
        assert re.search(rf"^{gate}:", makefile, re.MULTILINE), gate


@pytest.mark.parametrize(("glob", "gate"), [(glob, gate) for glob, gates in mod.RULES for gate in gates])
def test_ci_runs_a_gate_for_every_path_that_selects_it(glob: str, gate: str):
    entry = CI[gate]
    if entry is None:
        return
    workflow, job_filter = entry
    for paths in _path_filters(workflow, job_filter):
        assert any(mod.glob_matches(path, _example(glob)) for path in paths), (
            f"{workflow} does not run for {glob}, so CI skips what `make {gate}` checks"
        )


def test_every_source_a_web_test_reads_outside_web_selects_the_web_gate():
    read = set()
    for test in (REPO_ROOT / "web" / "src" / "__tests__").rglob("*.ts*"):
        text = test.read_text(encoding="utf-8")
        for prefix in re.findall(r"(?:\.\./){4}([\w./-]*)", text):
            if prefix == "" or prefix.endswith("/"):
                # A `read(path)` helper: the paths are its arguments.
                read.update(prefix + path for path in re.findall(r"\bread\(['\"]([\w./-]+)['\"]\)", text))
            else:
                read.add(prefix)
    outside = sorted(path for path in read if not path.startswith("web/"))
    assert "appv3/crates/agent/data/sse_events.json" in outside
    assert "mobile/src-tauri/src/theme.rs" in outside
    assert [path for path in outside if "verify-web" not in mod.targets_for([path])] == []


def _git(root: Path, *args: str) -> None:
    subprocess.run(["git", "-C", str(root), "-c", "user.name=t", "-c", "user.email=t@t", *args], check=True, capture_output=True)


def test_the_change_is_commits_since_the_base_plus_uncommitted_and_untracked_files(tmp_path: Path):
    _git(tmp_path, "init", "-q")
    for name in ("kept.txt", "edited.txt"):
        (tmp_path / name).write_text("one\n")
    _git(tmp_path, "add", ".")
    _git(tmp_path, "commit", "-qm", "base")
    (tmp_path / "committed.txt").write_text("two\n")
    _git(tmp_path, "add", ".")
    _git(tmp_path, "commit", "-qm", "change")
    (tmp_path / "edited.txt").write_text("changed\n")
    (tmp_path / "new dir").mkdir()
    (tmp_path / "new dir" / "untracked.txt").write_text("three\n")

    assert mod.changed_files(tmp_path, "HEAD~1") == ["committed.txt", "edited.txt", "new dir/untracked.txt"]
    assert mod.default_base(tmp_path) == "origin/main"
    with pytest.raises(RuntimeError, match="no merge base with origin/main"):
        mod.changed_files(tmp_path, "origin/main")


CRATES = {
    "core": ("appv3-core", set()),
    "db": ("appv3-db", {"appv3-core"}),
    "agent": ("appv3-agent", {"appv3-core", "appv3-db"}),
    "api": ("appv3-api", {"appv3-agent"}),
    "terminal": ("appv3-terminal", {"appv3-core"}),
}


def test_a_crate_change_tests_that_crate_and_every_crate_that_depends_on_it():
    assert mod.v3_packages(["appv3/crates/agent/src/lib.rs"], CRATES) == ["appv3-agent", "appv3-api"]
    assert mod.v3_packages(["appv3/crates/db/tests/x.rs", "web/src/App.tsx"], CRATES) == ["appv3-agent", "appv3-api", "appv3-db"]
    assert mod.v3_packages(["appv3/crates/terminal/src/pty.rs"], CRATES) == ["appv3-terminal"]


def test_a_workspace_file_or_a_path_dependency_tests_every_crate():
    assert mod.v3_packages(["appv3/Cargo.lock"], CRATES) is None
    assert mod.v3_packages(["appv3/contract/tunnel.md"], CRATES) is None
    assert mod.v3_packages(["native/cloud/src/lib.rs"], CRATES) is None
    assert mod.v3_packages(["appv3/crates/new-crate/src/lib.rs"], CRATES) is None


def test_the_real_workspace_maps_every_crate_folder_to_its_package():
    crates = mod.workspace_crates(REPO_ROOT)
    assert crates["agent"][0] == "appv3-agent"
    assert "appv3-core" in crates["agent"][1]
    assert mod.v3_packages(["appv3/crates/cli/src/main.rs"], crates) == ["appv3-cli"]


@pytest.mark.parametrize(
    "path",
    [
        "appv3/crates/tools/data/tool_definitions.json",
        "appv3/crates/tools/src/shell.rs",
        "appv3/crates/agent/data/builtin_prompts.json",
        "appv3/crates/agent/src/tools/browser.rs",
        "appv3/crates/agent/src/prompts.rs",
    ],
)
def test_a_change_to_text_the_model_reads_runs_the_always_on_budget_test(path: str):
    # tests/model_facing_text.rs (a_coding_leads_always_on_text_stays_within_its_budget)
    # is in appv3-agent: every tool description and prompt that feeds the
    # lead's always-on text must select that package.
    assert "verify-backend" in mod.targets_for([path])
    assert "appv3-agent" in mod.v3_packages([path], mod.workspace_crates(REPO_ROOT))


def test_web_tests_follow_imports_unless_the_preload_or_a_non_source_file_changed():
    preload = mod.preload_closure(REPO_ROOT)
    assert "web/src/__tests__/setup.ts" in preload
    assert "web/src/utils/machine.ts" in preload
    assert mod.web_tests_changed_only(["web/src/lib/utils.ts", "appv3/crates/api/src/lib.rs"], REPO_ROOT)
    assert not mod.web_tests_changed_only(["web/src/utils/machine.ts"], REPO_ROOT)
    assert not mod.web_tests_changed_only(["web/package.json"], REPO_ROOT)
    assert not mod.web_tests_changed_only(["web/src/lib/utils.ts", "web/bunfig.toml"], REPO_ROOT)


def test_tests_that_read_files_from_disk_always_run():
    disk = mod.disk_reading_tests(REPO_ROOT)
    assert "src/__tests__/design-lint.test.ts" in disk
    assert "src/__tests__/api/sse-contract.test.ts" in disk
    assert all(path.startswith("src/__tests__/") for path in disk)
