# Usage

Usage (redesign 5.4, gallery page 8) is spend and turn traces, shown as a
canvas tab beside the chat. The spend tile holds the range's estimate, the
last 24 hours, and the per-day bars (with nothing spent: "No spend" once, and
the turns per day); the six other tiles follow; the
breakdowns (Projects, Chats, Models, Tools) are one switch; recent turns open
a turn with a way back. Without a workspace (no canvas), the same view opens
as an overlay.

## Sub-features

- `/telemetry?days=7` (and `?traceId=`, `?session=`) opens the tab on that
  range, trace or chat.
- The breakdown switch shows one card at a time.
- A turn's bar has Back to usage.

## How to get to it (user POV)

- The canvas "+" → Usage, ⌘K → Open Usage, a turn's usage in its footer, or
  the phone's Sessions toolbar.

## Driving it with Playwright

- `STAGE_SHOTS=<folder>` saves each checked screen in both themes under
  `<folder>/5.4/`.
- The shown breakdown is `[data-breakdown="<name>"]`.

## Gotchas

- `/telemetry` goes to `/`, which reopens the last chat; the journey opens
  its chat first so the link lands where the canvas is.
- A phone's chat is in the Sessions stack, which has no canvas, so Usage
  there is the overlay; the journey checks the same view in it.
