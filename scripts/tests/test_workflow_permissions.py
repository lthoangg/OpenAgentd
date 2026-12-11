"""Every workflow states its token permissions, and none puts a dispatch
input into a shell script."""

import re
from pathlib import Path

import pytest
import yaml

WORKFLOWS = sorted((Path(__file__).resolve().parents[2] / ".github" / "workflows").glob("*.yml"))
INPUT = re.compile(r"\$\{\{[^}]*\binputs\.[^}]*\}\}")


def load(path: Path) -> dict:
    return yaml.safe_load(path.read_text(encoding="utf-8"))


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_workflow_declares_its_permissions(path: Path) -> None:
    # Without a `permissions:` block the token gets the repository default,
    # which may be read and write.
    assert "permissions" in load(path), f"{path.name} has no top-level permissions"


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_dispatch_inputs_reach_scripts_through_env(path: Path) -> None:
    # `${{ }}` is pasted into the script before the shell runs, so a value with
    # a quote or `$(...)` would run as code. An env var is data.
    for job_name, job in load(path).get("jobs", {}).items():
        for step in job.get("steps", []):
            script = step.get("run", "")
            assert not INPUT.search(script), f"{path.name} {job_name}: {step.get('name') or step.get('id')} uses an input in run:"
