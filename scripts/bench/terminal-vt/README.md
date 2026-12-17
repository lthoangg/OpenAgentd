# Terminal reattach benchmark: raw ring replay vs libghostty-vt

The question: should the backend run [libghostty-vt](https://lib.ghostty.org/)
next to every shell and send a client that comes back a rebuilt screen,
instead of replaying the last 2 MiB of raw output as it does today?

Nothing here touches the app. The Rust part is a standalone crate (its own
`[workspace]`), so the benchmark can move to another libghostty revision
without the app. Neither CI nor a release build compiles it.

```bash
brew install zig            # 0.17.x; the build stops on any other minor version
cd scripts/bench/terminal-vt
bun install
bun run run.ts              # about 2 minutes; --quick for 3 timing runs instead of 7
```

Results go to `<repo>/.openagentd/bench/terminal-vt/<timestamp>/`: a
`results.md` table, a `results.json` with every number, and the corpora and
restore streams, so any row can be checked by hand.

## What is compared

Each corpus has a **prefix**, the output produced while no client was
attached, and a **suffix**, the live output after the client comes back. The
client is a headless xterm.js set up like the app's: version 6.0.0, Unicode 11
widths, 5000 lines of scrollback, 120×36.

| Arm | What the client gets |
|---|---|
| **truth** | prefix + suffix, never detached |
| **today (reload)** | a fresh xterm (page reload, new window, app restart): the gap notice + the last `RING_BYTES` (2 MiB) of the prefix, then the suffix |
| **today (reconnect)** | the same xterm kept its state until the socket dropped 3 MiB before the end of the prefix, then gets the gap notice + the ring, then the suffix |
| **libghostty** | a fresh xterm gets the stream `vt-bench restore` builds from a libghostty-vt terminal fed the whole prefix in 64 KiB chunks, then the suffix |

The restore stream is the libghostty formatter's VT output with every extra
but the palette turned on: modes, scroll region, tab stops, OSC 7 cwd,
keyboard modes, cursor, pen style, hyperlink, charsets. The palette extra
always sends all 256 colors (libghostty's defaults unless a program set
them), which would repaint the app's theme. Logical lines are emitted
unwrapped, so xterm wraps them with its own widths. The formatter leaves out
three things, which `vt-bench` adds:

- **Title:** sent first, with OSC 2.
- **Shell history behind a full-screen app:** the formatter only covers the
  screen in use. When that is the alternate screen, `vt-bench` copies the
  terminal through a snapshot, leaves the alternate screen on the copy,
  formats the copy's primary screen, then enters the alternate screen and
  formats it.
- **An unfinished escape sequence or UTF-8 character:** the bytes go last, so
  the live bytes that follow complete them.

Blank rows at the end are kept on the primary screen (trimming them shifts
its rows and history) but trimmed on the alternate screen: there they would
scroll a full-screen app's screen away, with no history to keep it, on a
client even briefly shorter than the mirror. The primary screen is formatted
with its cursor, which entering the alternate screen saves, so the prompt
comes back in place when the app exits.

**Fidelity** is measured on the client after the suffix:

- the screen in use (normal or alternate);
- the text of every row;
- the style of every cell: width, foreground and background color with
  palette encodings that draw the same color treated as equal, bold, italic,
  dim, underline, inverse, invisible, strikethrough;
- the cursor;
- every xterm mode, such as application cursor keys, bracketed paste and mouse
  tracking;
- the title and the OSC 7 cwd;
- the shell history: lines in the normal buffer that match the truth, counted
  from the bottom until the first mismatch.

**Cost**, in the same order as the table columns:

- payload bytes;
- client apply time (median);
- server format time;
- server parse throughput (median);
- xterm's own parse throughput, for scale;
- libghostty's resident memory;
- memory with 8 sessions alive (`MAX_SESSIONS`), before and after
  compressing scrollback.

## Corpora

| Corpus | Contents |
|---|---|
| `shell-log` | 6 MiB colored build log with prompts (OSC 7, OSC 133, title), 256-color and truecolor text, tabs, lines that wrap |
| `shell-log-split-esc` | the same, but detached in the middle of an escape sequence |
| `small` | 300 KiB, under the ring size, where today's replay is exact by construction (checks for regressions) |
| `tui-alt` | shell history, then a full-screen app: alternate screen, app cursor and keypad, mouse, bracketed paste, a scroll region for its log, DEC line drawing, partial redraws |
| `progress` | six progress bars redrawn in place with cursor-up and erase-line, and finished lines pushed above them |
| `unicode` / `unicode-split-utf8` | CJK, emoji (ZWJ, flags, skin tones), combining marks, RTL; the second is detached mid-character |
| `git-log` | real: `git log -p --color=always` of this repo at a pinned commit |
| `vim` / `less` | real: the installed vim (`-u NONE`, syntax on, cursorline) and `less -R -N` recorded through a 120×36 PTY by `record.py` while scrolling a 1.8M-line file with page, line and search motions |

The synthetic corpora use a seeded PRNG, so the same seed gives the same
bytes. The recorded ones depend on the installed vim and less, whose versions
are written next to the results.

## Results (2026-11-29, Apple M6, macOS, 7 runs)

**Screen after reattach and the next live output:**

| Corpus | Today, reload | Today, reconnect | libghostty |
|---|---|---|---|
| shell-log, split-esc, small, progress, unicode, split-utf8, git-log | ✅ exact | ✅ | ✅ exact |
| tui-alt | ❌ normal screen instead of alternate, 1/36 rows; app cursor and keypad, bracketed paste and mouse modes lost | ✅ | ✅ exact |
| vim | ❌ normal screen instead of alternate; app cursor and keypad, bracketed paste and focus modes lost | ✅ | ✅ exact |
| less | ❌ normal screen instead of alternate; app cursor and keypad modes lost | ✅ | ✅ exact |

**Shell history, title and cwd:**

- **tui-alt:** today 0/3972 history lines, title and cwd lost. libghostty
  restores all 3972, the title and the cwd.
- **progress:** today 128/305. libghostty restores 305/305.
- **unicode-split-utf8:** libghostty matches 385/5035. The cause is one known
  width difference (below), on the line the cursor was on.
- **Everything else:** identical in both.

**Cost:**

| | Today | libghostty |
|---|---|---|
| Reattach payload | 2048 KiB (always the full ring) | 2–3 KiB for vim and less, 19 KiB for progress; 290–470 KiB when there are thousands of history lines |
| Client apply time | 10–28 ms | 1.3–7 ms |
| Server format time | — | 0.1–2.4 ms |
| Server parse, always on | ~0 | 335–900 MiB/s, about 1.1–3 ms of CPU per MiB printed (xterm.js parses the same bytes at 77–220 MiB/s) |
| Server memory per shell | 2 MiB ring | 0.4–5.6 MiB, up to 5.2 MiB with 5000 lines of history; 8 full sessions take 41 MiB, or 7.4 MiB after compressing scrollback (13 ms for all 8) |

### How to read this

- **Plain output (logs, builds, git) is already fine today,** because a stream
  with no state replays correctly from any point. libghostty only makes the
  payload 5–8× smaller and the restore 2–4× faster.
- **libghostty fixes full-screen programs and in-place redraws, but only when
  the client lost its state.** A reload, a new window or an app restart
  during vim, less, htop, a TUI agent or a dev-server UI breaks today:
  - the client shows the normal screen with stale text;
  - app cursor and keypad, bracketed paste and mouse tracking are off, so
    arrows, paste and the mouse misbehave;
  - after quitting the program, the shell history behind it is gone.

  A reconnect where the xterm survived (the socket dropped, the tab stayed)
  works today, because the client still has the state.
- **One width difference:** libghostty counts a regional-indicator flag (🇻🇳)
  as 4 cells, xterm.js with Unicode 11 as 2. The other emoji tested (ZWJ
  sequences, skin tones, VS16) and CJK agree. Check with
  `vt-bench widths <file>`, one string per line. A flag on the cursor's line
  in a restore shifts that line's text. Unwrapped output keeps history lines
  correct, but per-row output (`--no-unwrap`) does not.

### Pitfalls this harness guards against

- **A Debug library:** libghostty-vt-sys builds the Zig library in Debug mode
  whenever Cargo's `DEBUG` is set, which includes `debug = …` in a release
  profile. Debug is about 4500× slower (114 s against 25 ms for 6 MiB).
  `run.ts` pins `LIBGHOSTTY_VT_SYS_OPTIMIZE=ReleaseFast`, and `vt-bench`
  refuses to run otherwise.
- **libghostty's default scrollback:** it is capped at about 10 KB. `vt-bench`
  sets 5000 lines with no byte cap, to match the client.
- **Equal colors:** `ESC[32m` and `ESC[38;5;2m` draw the same color unless
  the text is bold, so the comparison counts them as equal in that case.

## What adopting it costs

- **Build:**
  - Zig 0.17 on every backend build machine: macOS arm64, Linux x64 and arm64,
    Windows MSVC.
  - Windows links the static library too: at the pinned libghostty-rs
    revision, `ghostty-vt-static.lib` links with MSVC (upstream's Windows MSVC
    CI passes there), so no DLL ships next to the sidecar.
  - The first build takes about 1.5 minutes, which a cache brings down.
- **Threads:** the Rust types are `!Send`, so each session's terminal lives on
  one thread. The PTY reader thread already is one, so the change would be to
  feed the terminal there and answer restore requests over a channel.
- **Bindings:** libghostty-rs is pre-1.0 and needs Rust 2024 and rustc 1.96 or
  later. The C ABI under it is stable from 1.0.
- **Protocol:** when `since` falls before the ring start, the server would send
  a restore frame instead of the gap and the ring. The client would reset its
  xterm before applying it. Reconnects with no gap stay exactly as they are
  today.

## Integration

The app ships it as the `vt-mirror` cargo feature, a default of `appv3-cli`
(`appv3/crates/terminal/src/mirror.rs`; `make verify-backend` tests it).
A reattach ticket asks for `restore`, and when its `since` fell out of the
ring, `attached` carries `restore: {data, rows, cols}`. The web client resets
xterm, applies the stream at that size, then fits back to its view.
