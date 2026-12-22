"""Static checks for managed development launch targets."""

from __future__ import annotations

import os
import subprocess
import tempfile
from pathlib import Path


def _target_body(name: str) -> str:
    lines = Path("Makefile").read_text().splitlines()
    start = lines.index(next(line for line in lines if line.startswith(f"{name}:")))
    body: list[str] = []
    for line in lines[start + 1 :]:
        if line and not line.startswith(("\t", " ")):
            break
        body.append(line)
    return "\n".join(body)


def test_v3_dev_targets_keep_source_checkout_data_out_of_production():
    # The source-checkout targets pin development: an inherited
    # OPENAGENTD_ENV=production must not move them onto the installed app's
    # database.
    for name in ("run", "dev"):
        body = _target_body(name)
        assert "server serve" in body
        assert "OPENAGENTD_ENV=development cargo run" in body, name


def _dry_run(*args: str, env: dict[str, str] | None = None) -> str:
    return subprocess.run(
        ["make", "-n", *args],
        check=True,
        capture_output=True,
        text=True,
        env={**os.environ, **(env or {})},
    ).stdout


def _recipe_cargo_target_dir(env: dict[str, str] | None = None) -> str:
    clean = {k: v for k, v in os.environ.items() if k not in ("CARGO_TARGET_DIR", "OPENAGENTD_TARGET_ROOT")}
    with tempfile.TemporaryDirectory() as tmp:
        probe = Path(tmp) / "probe.mk"
        probe.write_text(
            f"include {Path('Makefile').resolve()}\nprobe:\n\t@printf '%s\\n' \"$$CARGO_TARGET_DIR\"\n",
            encoding="utf-8",
        )
        return subprocess.run(
            ["make", "-s", "--no-print-directory", "-f", str(probe), "probe"],
            check=True,
            capture_output=True,
            text=True,
            env={**clean, **(env or {})},
        ).stdout.strip()


def test_gate_cargo_target_ignores_an_inherited_value():
    # A shell CARGO_TARGET_DIR shared by several worktrees, or pointing at a
    # small temp disk, must not move a gate's build output out of the checkout.
    assert _recipe_cargo_target_dir({"CARGO_TARGET_DIR": "/tmp/oad-target"}) == ""


def test_target_root_gives_each_checkout_its_own_folder_on_the_chosen_disk():
    checkout = Path.cwd().resolve().as_posix()
    expected = "/mnt/build-disk/oad-target/" + checkout.lstrip("/").replace(":", "_")
    assert (
        _recipe_cargo_target_dir(
            {
                "OPENAGENTD_TARGET_ROOT": "/mnt/build-disk/oad-target/",
                "CARGO_TARGET_DIR": "/tmp/oad-target",
            }
        )
        == expected
    )


def test_dev_takes_its_ports_so_checkouts_can_run_side_by_side():
    out = _dry_run("dev", "PORT=8001", "WEB_PORT=5174")
    assert "server serve --port 8001" in out
    assert "nc -z 127.0.0.1 8001" in out
    assert "--port 5174 --strictPort" in out
    # Only this checkout's ports are stopped, never another checkout's.
    assert "for port in 8001 5174" in out
    assert "8000" not in out and "5173" not in out


def test_dev_ports_default_and_ignore_an_inherited_port():
    # PORT is a common environment variable; only the make command line sets it.
    out = _dry_run("dev", env={"PORT": "9999", "WEB_PORT": "9998"})
    assert "server serve --port 8000" in out
    assert "for port in 8000 5173" in out
    assert "9999" not in out and "9998" not in out


def test_run_takes_its_port():
    assert "server serve --port 8001" in _dry_run("run", "PORT=8001")
