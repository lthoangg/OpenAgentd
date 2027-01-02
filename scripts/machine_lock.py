#!/usr/bin/env python3
"""Run a command once no other heavy verify step on this machine is running.

Every checkout and worktree builds into its own target folder, so two agents
verifying at once used to run two cold builds side by side and starve the
machine. The Makefile prefixes its heavy steps (builds, test runs) with this
script: they wait for each other across checkouts, and light steps (fmt,
lint, types) do not wait.

The lock is an flock on one file in the temp folder. The kernel releases it
when the holder exits, crashed or not, so a stale lock cannot block anyone.
This script is the holder: it runs the command as a child and keeps the
descriptor to itself. Handing the descriptor down let a server a test left
running keep the lock for every checkout long after the command ended.

The command gets a temp folder of its own, deleted when it ends. Many tests
keep their folder in a static, which Rust never drops, and nextest runs each
test in its own process, so every run used to leave thousands of folders.
Usage: machine_lock.py <command> [args...]
"""

from __future__ import annotations

import fcntl
import os
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path

LOCK = Path(os.environ.get("OPENAGENTD_VERIFY_LOCK") or Path(tempfile.gettempdir()) / "openagentd-verify.lock")
FORWARDED = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)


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
    tmp = tempfile.mkdtemp(prefix="oad-")
    try:
        try:
            # The descriptor is close-on-exec, so it stays here.
            child = subprocess.Popen(argv, env={**os.environ, "TMPDIR": tmp})
        except OSError as e:
            print(f"machine_lock.py: {argv[0]}: {e.strerror}", file=sys.stderr)
            return 127
        for sig in FORWARDED:
            signal.signal(sig, lambda signum, _frame: child.send_signal(signum))
        code = child.wait()
        return 128 - code if code < 0 else code
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
