# Reading back while a summary runs

Journey: [`compaction-scroll`](../scripts/journeys/compaction-scroll.mjs)

A reader scrolled back into earlier messages stays there when the session
summarizes its earlier messages: when the summary starts mid-turn, and when
the turn ends after it. Jump to latest then shows the summary and the reply.

## How a user gets there

1. Open a long session (one that has loaded earlier history pages as you
   scroll up) and send a message that runs for a while.
2. Scroll back while it runs. A summary starts when the session reaches
   the threshold in Settings → Sessions → Summaries (a background summary of
   an idle session also counts).

## What the journey checks

- It seeds a 300-turn chat (more rows than the newest history page holds,
  so reading back to turn 99 loads an earlier page) and sets the summary
  threshold to 5 tokens, so the stub's 10-token reply summarizes before the
  next model call. The setting is put back at the end.
- The reader is in place before the summary starts (the command sleeps 40 s;
  `drive:slow-summary 3` holds the summary).
- After the turn ends, the same prompt is first on screen and Jump to latest
  still shows.

## Gotchas

- A turn that summarized ends with a full reload of the newest history page.
  It used to drop the earlier pages the reader was in, which put the view on
  the end; the reload now keeps the blocks older than the new page
  (`olderThanPage` in `web/src/stores/useAgentStore/load-session.ts`).
- With history that fits in one page the reader stayed even before that
  fix, so the journey needs the long seeded chat.
- The phone swipes are fast and long (about 18 s to turn 99); at the speed
  `long-transcript` uses, the summary was over before the reader got there.
