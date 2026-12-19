"""``scripts/bench/command.py`` builds the ``agentd run`` line a task container runs."""

from __future__ import annotations

import importlib.util
import json
import subprocess
from pathlib import Path

_SCRIPT = Path(__file__).resolve().parents[1] / "bench/command.py"
_spec = importlib.util.spec_from_file_location("bench_command", _SCRIPT)
assert _spec and _spec.loader
command = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(command)

# Stands in for agentd: prints its arguments and the CA file it was told to use.
_FAKE = """#!/usr/bin/env python3
import json, os, sys
print(json.dumps({"args": sys.argv[1:], "ca": os.environ.get("SSL_CERT_FILE"), "stdin": sys.stdin.read()}))
"""


def _run(tmp_path: Path, instruction: str, *, thinking: str | None = None, ca_bundle: bool = False, **options) -> dict:
    binary = tmp_path / "agentd"
    binary.write_text(_FAKE)
    binary.chmod(0o755)
    ca_file = tmp_path / "ca.pem"
    if ca_bundle:
        ca_file.write_text("certificates")
    prompt_file = tmp_path / "prompt.txt"
    prompt_file.write_text(instruction)
    line = command.run_command(
        binary=str(binary), model="acme:big", thinking=thinking, prompt_file=str(prompt_file), logs=str(tmp_path), ca_file=str(ca_file), **options
    )
    subprocess.run(["sh", "-c", line], check=True, env={"PATH": "/usr/bin:/bin:/usr/local/bin"})
    return json.loads((tmp_path / "openagentd.jsonl").read_text())


def test_the_instruction_arrives_whole_on_stdin(tmp_path: Path) -> None:
    instruction = "Fix the build.\nIt's \"broken\"; run $(make) && `test`.\n- and a dash line"
    seen = _run(tmp_path, instruction, thinking="high")
    assert seen["args"] == ["run", "--json", "--model", "acme:big", "--thinking", "high", "--prompt", "-"]
    assert seen["stdin"] == instruction


def test_the_instruction_is_not_in_the_command_line(tmp_path: Path) -> None:
    # A task's own `pkill -f <text>` matches every process whose argv holds
    # that text; text from the prompt must not be in agentd's.
    instruction = "Stop the old server with pkill -f 'serve --port 8080', then start it again."
    seen = _run(tmp_path, instruction)
    assert not any("serve --port" in arg for arg in seen["args"])
    assert seen["stdin"] == instruction


def test_uses_the_uploaded_ca_bundle_only_when_there_is_one(tmp_path: Path) -> None:
    assert _run(tmp_path, "hi")["ca"] is None
    assert _run(tmp_path, "hi", ca_bundle=True)["ca"] == str(tmp_path / "ca.pem")


def test_a_run_has_no_time_limit_or_final_check_unless_asked(tmp_path: Path) -> None:
    args = _run(tmp_path, "hi")["args"]
    assert "--time-limit" not in args and "--final-check" not in args


def test_the_time_limit_and_final_check_reach_agentd(tmp_path: Path) -> None:
    args = _run(tmp_path, "hi", time_limit=900, final_check=True)["args"]
    assert args == ["run", "--json", "--model", "acme:big", "--time-limit", "900", "--final-check", "--prompt", "-"]
