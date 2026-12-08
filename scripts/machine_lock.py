#!/usr/bin/env python3
"""Run a command once no other heavy verify step on this machine is running.

Every checkout and worktree builds into its own target folder, so two agents
verifying at once used to run two cold builds side by side and starve the
machine. The Makefile prefixes its heavy steps (builds, test runs) with this
script: they wait for each other across checkouts, and light steps (fmt,
lint, types) do not wait.

The lock is an flock on one file in the temp folder. The kernel releases it
when the holder exits, crashed or not, so a stale lock cannot block anyone.
Usage: machine_lock.py <command> [args...]
"""

from __future__ import annotations

import fcntl
import os
import sys
import tempfile
from pathlib import Path

LOCK = Path(os.environ.get("OPENAGENTD_VERIFY_LOCK") or Path(tempfile.gettempdir()) / "openagentd-verify.lock")


def main(argv: list[str]) -> int:
    if not argv:
        print("usage: machine_lock.py <command> [args...]", file=sys.stderr)
        return 2
    fd = os.open(LOCK, os.O_RDWR | os.O_CREAT, 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        holder = os.pread(fd, 200, 0).decode(errors="replace").strip() or "another verify"
        print(f"waiting for {holder} to finish ({LOCK})", file=sys.stderr, flush=True)
        fcntl.flock(fd, fcntl.LOCK_EX)
    os.ftruncate(fd, 0)
    os.pwrite(fd, f"pid {os.getpid()} in {os.getcwd()}: {' '.join(argv)[:120]}".encode(), 0)
    # The command inherits the locked descriptor, so the lock lasts exactly
    # as long as the command does.
    os.set_inheritable(fd, True)
    try:
        os.execvp(argv[0], argv)
    except OSError as e:
        print(f"machine_lock.py: {argv[0]}: {e.strerror}", file=sys.stderr)
        return 127


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
