# Session activity

A session row says what the session is doing: `!` waiting on you, a spinner
while it works, a Done dot or ✗ once everything it started has finished. The
server decides it once (`activity` on every session row and on the turn and
command events: `working`, `needs_input`, `waiting`, `idle`); every surface
reads that.

## Sub-features

- `waiting`: the agent's own turn ended but work it started will run it
  again (a background command it waits for, a delegate, another workspace's
  reply). The row keeps its spinner and no Done dot is drawn for that turn.
- Housekeeping turns (idle compaction, idle summaries) leave the state as it
  was.

## How to get to it (user POV)

Ask the agent to run a build in the background and wait for it; it answers
at once, and the sidebar row keeps spinning until the build's report has run.

## Driving it with Playwright

- `drive:shell {"command": …, "background": true, "wait": true}` makes the
  stub start a waited command and answer; its end runs the session again.
- The row's mark is an image inside the row's button: "Session running",
  "Unread session".
- A title set through the API does not reach a list already open; start the
  prompt with the run's name instead (the row's name on a phone also ends
  with its workspace).

## Gotchas

- The page must be open while the turn ends: a Done dot is only drawn by a
  window that heard the turn end.
