# Stop during compaction

Journey: [`compaction-stop`](../scripts/journeys/compaction-stop.mjs)

A summary is not stoppable. Stop, or "Stop and send", while "Summarizing
earlier messages…" shows lets the summary finish and save; the turn ends
right after it, and a message sent with the stop runs on the compacted
context.

## How a user gets there

1. Send a message, then type `/compact` and pick it (the menu lists it as
   `/summarize`).
2. While the divider reads "Summarizing earlier messages…", type a message
   and pick "Stop and send" (desktop: the chevron beside Send, or ⌘/Ctrl+Enter;
   phone: hold Send).

## What the journey checks

- The stop went out while the summary request was still open (the stub's
  `drive:slow-summary 15` holds it 15 s, past the 10 s force-stop grace).
- The divider ends as "Earlier messages summarized", never as a failure, and
  the message's reply follows.
- The model request for that message carries the summary and not the
  summarised reply.

## Gotchas

- Without the guard (`CompactionGuard` in the summarization hook), the 10 s
  force-stop grace period dropped the summary call mid-flight. The journey
  takes about 20 s per width because of the stub's delay.
