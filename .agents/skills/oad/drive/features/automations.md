# Automations

Automations (redesign 5.3, gallery page 8) are scheduled agent runs, shown in
a canvas tab. The tab says which computer runs them and that they run while
it is awake; the list ends with a hint that any chat can set one up. The
list is grouped by workspace; each row is one line in words: the schedule,
the project, and what matters now (a run waiting or running, paused, the
last result or the next run). The detail reads the status strip, Recent
runs, Does, Where and when, then when it was created, with Run now and Edit
in words.

## Sub-features

- A list that cannot load says "Couldn't load automations" with how to
  recover and Retry.
- New asks what, when, where and where the reply goes; Save lists it.
- The row line never shows a cron expression ("Custom schedule").
- Run now adds "Run 1" to Recent runs; a run opens its session in the chat.
  In the sidebar an automation's runs fold under one row named after it.

## How to get to it (user POV)

- The canvas "+" → Automations, ⌘K → Automations, or the phone's Sessions
  toolbar.

## Driving it with Playwright

- `STAGE_SHOTS=<folder>` saves each checked screen in both themes under
  `<folder>/5.3/`.
- The row line is `[data-schedule-label]` inside the row button.
- Recent runs is a `list` named "Runs of <automation name>"; each run is a
  button named "Run N, <state>, <age>".

## Gotchas

- The journey deletes the automation it made, so the `schedule` journey's
  counts are not touched.
- Opening a run leaves the automation's chat, and the canvas is per chat,
  so that step comes last.
