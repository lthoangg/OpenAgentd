"""The machine-wide verify lock: one holder at a time, released on exit."""

from __future__ import annotations

import os
import subprocess
import sys
import time
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "machine_lock.py"


def run(lock: Path, *cmd: str) -> subprocess.Popen[str]:
    env = {**os.environ, "OPENAGENTD_VERIFY_LOCK": str(lock)}
    return subprocess.Popen([sys.executable, str(SCRIPT), *cmd], env=env, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)


def test_a_second_command_waits_for_the_first(tmp_path):
    lock = tmp_path / "verify.lock"
    marks = tmp_path / "marks"
    first = run(lock, "sh", "-c", f"echo first-start >> {marks}; sleep 0.4; echo first-end >> {marks}")
    deadline = time.monotonic() + 5
    while not (marks.exists() and "first-start" in marks.read_text()):
        assert time.monotonic() < deadline
        time.sleep(0.01)
    second = run(lock, "sh", "-c", f"echo second >> {marks}")
    _, err = second.communicate(timeout=5)
    assert second.returncode == 0
    assert first.wait(5) == 0
    assert marks.read_text().split() == ["first-start", "first-end", "second"]
    assert "waiting for pid" in err


def test_the_lock_is_free_after_a_failed_command(tmp_path):
    lock = tmp_path / "verify.lock"
    assert run(lock, "sh", "-c", "exit 3").wait(5) == 3
    quick = run(lock, "true")
    _, err = quick.communicate(timeout=5)
    assert quick.returncode == 0
    assert err == ""


def test_a_missing_command_says_so(tmp_path):
    proc = run(tmp_path / "verify.lock", "no-such-command-xyz")
    _, err = proc.communicate(timeout=5)
    assert proc.returncode == 127
    assert "no-such-command-xyz" in err
