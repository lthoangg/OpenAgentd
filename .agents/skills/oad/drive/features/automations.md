# Automations

Automations (redesign 5.3, gallery page 8) are scheduled agent runs, shown in
a canvas tab. The tab says which computer runs them and that they run while
it is awake; the list ends with a hint that any chat can set one up. Each row
is one line in words: the schedule, the project, and the last result. The
detail reads Does, Runs in, Schedule, Dates, then Runs, with Run now and Edit
in words.

## Sub-features

- A list that cannot load says "Couldn't load automations" with how to
  recover and Retry.
- New asks what, when, where and where the reply goes; Save lists it.
- The row line never shows a cron expression ("Custom schedule").

## How to get to it (user POV)

- The canvas "+" → Automations, ⌘K → Automations, or the phone's Sessions
  toolbar.

## Driving it with Playwright

- `STAGE_SHOTS=<folder>` saves each checked screen in both themes under
  `<folder>/5.3/`.
- The row line is `[data-schedule-label]` inside the row button.

## Gotchas

- The journey deletes the automation it made, so the `schedule` journey's
  counts are not touched.
