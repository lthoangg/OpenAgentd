# Terminal

A shell in the session's workspace, inside the canvas.

## Sub-features

- Opening a terminal tab.
- Typing a command and reading its output.
- A page reload while a full-screen program runs, after it printed more than
  the server keeps, comes back to that program, and leaving it shows the
  shell history from before it (the server's libghostty-vt mirror).
- On desktop: a terminal opened from the palette while the chat has focus
  takes the keys at once (no click into it). Exiting the shell closes its tab
  and hides the canvas if that was its last tab, without interrupting typing
  in the chat. Ctrl+D beside Changes leaves Changes open.
- On a phone: one key bar under the terminal, the same with the keyboard up
  or down: two pages that swipe sideways (Esc, Tab, Ctrl, ^C, the four
  arrows, Enter; then Alt, ⇧Tab, `| / ~ -`, Home, End), then ⋯ and the
  keyboard key at the right end. ⋯ opens Paste, Find, Select all, Larger
  and Smaller text, Text size from Settings (once a size was picked) and
  Clear.
  A quick second tap on Ctrl or Alt locks it.
- On a phone: the gestures on the terminal. A drag scrolls. A hold, then
  lift, selects the word under the finger, with handles that widen it and a
  bar over it: Copy, Paste, Add to chat and ⋯ (a hold on blank space: Paste,
  Select all, ⋯). ⋯ opens the same sheet as the key bar's ⋯. A tap that
  clears a selection does nothing else (the keyboard does not come up).
  A hold, then drag, steers the cursor: arrow keys, one per cell sideways
  (one per two rows up or down), with a small pad in the corner showing the
  direction. Two fingers pinching set the text size, with a "Text size N"
  label.
- A new terminal's first line is its prompt: the shell starts at the view's
  width, so no stray "%" line (zsh's partial-line mark, wrapped) sits above it.

## How to get to it (user POV)

- canvas → Terminal, at both widths.
- The terminal starts in the workspace folder of the session.

## Driving it with Playwright

- `ctx.openInReviewPanel("Terminal", (p) => p.getByRole("textbox", { name: "Terminal input" }))`.
- Focus the textbox, then `page.keyboard.type(…)` and `press("Enter")`.
- Output is the text of `.xterm-rows` (the one place a class is used: xterm
  draws its rows without roles).
- The command prints a value the shell computes (`drive-$((40+2))`), so the
  echoed command line cannot pass the check, and it creates a file the
  journey then finds on disk.
- Gestures go through CDP `Input.dispatchTouchEvent` (the journey's
  `fingers` helper): each frame is the touch points at that moment, then a
  pause. Coordinates come from `.xterm-screen`'s box.
- The key pages are groups "Keys, page 1 of 2" and "Keys, page 2 of 2";
  a swipe on page 1 scrolls page 2 into view (`toBeInViewport`).
- The soft keyboard is the visible viewport shrinking: the journey focuses
  the terminal and calls `page.setViewportSize` 300px shorter, which is what
  `useMobileViewportGuards` reads as the keyboard coming up.

## Gotchas

- Headless Chromium does not paint xterm's WebGL canvas. The harness turns
  WebGL off so xterm uses its DOM renderer; a WebGL-only fault would not show.
- The workspace's shell outlives a run, with its history and its prompt
  line: a step that needs one arrow up runs its own command first.
- A hold finds its cell from the line's text in `.xterm-rows` (the row whose
  text is exactly the printed value), so each step prints a value of its own.
  Copy is read back with `navigator.clipboard.readText()` after granting the
  clipboard permissions.
- Steering is checked by what it does: a letter typed after a drag left
  lands inside the word, not at its end. The drag's cell width comes from a
  printed row, and the pad is read before the finger lifts (`fingers([[[]]])`
  lifts it on its own).
- Wait for a closing sheet to leave before the next touch on the terminal:
  its scrim takes the touch while it slides away.
- Open Terminal from the palette, not the launcher, to test focus: Chromium
  focuses a clicked button, but macOS WebKit does not, so there the chat
  keeps focus. The palette hands focus back to the chat as it closes, which
  is the macOS case. The step then closes its terminal and the panel, or the
  launcher step after it does not settle.
- After a reload the reattached terminal takes focus by itself and its keys
  reach the shell within a couple of seconds (verified: a key typed with no
  click left a running program), but the "Terminal input" field does not
  exist until xterm reopens, and under load that window outlasts a short
  wait. The reload step therefore waits for the replay on `.xterm-rows`,
  clicks the `.xterm-screen` surface, and checks the screen changed — not
  for the field.
- On a tablet (820px) the chat-focus step is skipped: a touched terminal
  never takes focus by itself (the soft keyboard would rise), and the canvas
  covers the chat. The other steps pass there — the composer click waits
  until the canvas closes after the shell exits.
