"""Record real full-screen programs through a PTY for the benchmark.

    python3 record.py <out-dir> <file-to-view>

Writes `<name>.prefix.bin` / `<name>.suffix.bin` for `vim` and `less`: the
program's raw output while it scrolls through `<file-to-view>` until more than
`PREFIX_BYTES` came out (the detached period), then a few more motions (the
live output after reattach). Motions mix page jumps with single-line scrolls,
which these programs draw with scroll regions and insert/delete line, so the
suffix depends on the state the client already has.

Output depends on the installed vim/less versions; run.ts records their
versions next to the results.
"""

import os
import pty
import select
import struct
import sys
import termios
import fcntl
import time

COLS, ROWS = 120, 36
PREFIX_BYTES = 3 * 1024 * 1024


def drain(fd: int, sink: bytearray, quiet: float = 0.02) -> None:
    """Read until the program has been quiet for `quiet` seconds."""
    while True:
        r, _, _ = select.select([fd], [], [], quiet)
        if not r:
            return
        try:
            data = os.read(fd, 65536)
        except OSError:
            return
        if not data:
            return
        sink.extend(data)


def record(name: str, argv: list[str], motions: list[bytes], quit_keys: bytes, out: str) -> None:
    pid, fd = pty.fork()
    if pid == 0:
        env = dict(os.environ, TERM="xterm-256color", LANG="en_US.UTF-8", LC_ALL="en_US.UTF-8", LESS="-R")
        os.execvpe(argv[0], argv, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
    prefix = bytearray()
    drain(fd, prefix, 0.5)
    i = 0
    while len(prefix) < PREFIX_BYTES:
        os.write(fd, motions[i % len(motions)])
        drain(fd, prefix)
        i += 1
        if i > 20000:
            raise SystemExit(f"{name}: output stalled at {len(prefix)} bytes")
    suffix = bytearray()
    for k in range(40):
        os.write(fd, motions[(i + k) % len(motions)])
        drain(fd, suffix)
    os.write(fd, quit_keys)
    time.sleep(0.2)
    try:
        os.kill(pid, 9)
    except ProcessLookupError:
        pass
    os.waitpid(pid, 0)
    with open(os.path.join(out, f"{name}.prefix.bin"), "wb") as f:
        f.write(prefix)
    with open(os.path.join(out, f"{name}.suffix.bin"), "wb") as f:
        f.write(suffix)
    print(f"{name}: {len(prefix)} + {len(suffix)} bytes after {i} motions")


def main() -> None:
    out, path = sys.argv[1], sys.argv[2]
    # Down a page, a few lines, up a page, a search: like someone reading.
    vim_motions = [b"\x06", b"jjjjj", b"\x06", b"\x05\x05\x05", b"\x02", b"\x06\x06", b"}", b"kkk"]
    record("vim", ["vim", "-u", "NONE", "-N", "-c", "syntax on", "-c", "set number cursorline", "-c", "set nowrap", path], vim_motions, b"\x1b:qa!\r", out)
    less_motions = [b" ", b"jjjjj", b" ", b"b", b"  ", b"kkk"]
    record("less", ["less", "-R", "-N", path], less_motions, b"q", out)


if __name__ == "__main__":
    main()
