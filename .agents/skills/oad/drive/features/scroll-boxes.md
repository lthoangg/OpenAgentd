# Scroll boxes

Every box that scrolls inside the app goes up and down only. Long lines
wrap; nothing scrolls sideways except code, diagrams, images and the
terminal. Small boxes in the content (tool results, a background command's
report, the command palette, popovers) use the app's thin bar, which shows on
hover or while scrolling, also in the macOS app.

## Sub-features

- A tool result's output (`shell` and generic results) wraps a long line.
- A background command's end report wraps its output.
- The command palette's list wraps or truncates a long file path.

## How to get to it (user POV)

- Ask the agent to run a command that prints a very long line, in the
  foreground or the background.
- Open the palette (Ctrl/Cmd+K) and type part of a deeply nested file's name.

## Driving it with Playwright

- `drive:shell {"command": "printf '%s\\n' <600 characters>"}` for a shell
  result; add `"background": true, "wait": true` for a report.
- A generic result: a tool the app has no card for, such as `bg` in a session
  saved before that tool was removed. The journey seeds a session with one
  shell call, then `page.route`s that session's history (renaming the call to
  `bg`) and its tool result (a `PID …: exited` / `Final output:` body with the
  long line). This is a precondition; the generic card and its scroller are
  real.
- The check reads the nearest scroller's computed style: `overflow-x` is
  `hidden`, its content is no wider than it, and `scrollbar-width` is
  `thin`. Layout is the point here, so this is the one check that reads
  styles rather than roles.

## Gotchas

- Simple detail folds a turn's work behind "1 command"; the journey opens
  folds before it looks for the output.
- The file is written into `code/demo` before the session starts, so the
  palette's file index already has it.
- The palette step runs on desktop only: ⌘K is off on a phone, and a phone
  browser's Sessions page shows no palette button in its toolbar. The phone
  palette uses the same list, so the desktop check covers its scroller.
- The output box is found as the `pre` holding the line, since the prompt
  and the command echo hold the same text.
