# What a turn changed

A finished turn says which files it changed, however the agent changed them:
a `patch` call, a shell command, a `script`, a delegated agent. The chat
header and the canvas button say how many files are uncommitted, so the chat
never knows less than the Changes tab.

## Sub-features

- The turn's footer: "N files changed" with line counts, from the workspace
  on disk. The server compares the snapshot the turn's prompt took (for undo)
  with one taken as the turn ends, keeps the list as `extra.changed_files` on
  the turn's last reply and sends it on `done` (`metadata.changed_files`).
  The same list after a reload. Each file opens its diff in the canvas.
- No list to compare (a chat workspace, git missing): the footer falls back to
  the files the turn's `patch` calls name, as before.
- The canvas button: while the canvas is hidden, a count of the uncommitted
  files (the Changes tab's own query, `git-diff/files`), with the tip "Show
  canvas (⌘D) · 3 changed files". A phone's Canvas button carries the count too.
- The desktop header line: `demo · title · main · 3 changed`; "3 changed"
  opens the Changes tab. Left out in a clean tree and outside git.
- The count refreshes when a turn ends and when the workspace's files change.

## How to get to it (user POV)

- Ask the agent to change a file in a git workspace. When the turn ends, its
  footer shows the file count; tap it for the list.
- With the canvas hidden, look at the Canvas button (top right) and, on a
  desktop, the end of the header line.

## Driving it with Playwright

- `drive:shell <command>` writes a file through the shell; `drive:script await
  tools.patch({...})` through a script's nested call.
- The footer's toggle is a button named "1 file changed, 2 lines added"; its
  list is "Files changed this turn" with "Open diff for <path>" rows.
- The canvas button is "Canvas" with `aria-description` "N changed files"
  while the canvas is hidden. The header's count is the button "N changed
  files: open Changes".
- Cross-check: the total from `/agent/workspace/git-diff/files?workspace=…`,
  and `extra.changed_files` on the history's assistant rows.

## Gotchas

- The demo repository collects files from every journey, so the header count
  is read from the server, never a fixed number.
