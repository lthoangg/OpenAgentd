# Memory saves in the transcript

The agent's `memory` tool saves a fact to the user's memory pages in one
call. Its row says what it saved and how full a pinned page is, and offers
Open page (Settings → Memory, at that page). There is no Undo.

## Sub-features

- The closed row: `memory save user.md saved`, and in the meta column how
  full the page is ("412 / 1,000"; a topic page says its size, "2 KB"). A
  refused save says "not saved" in error colour. The server sends the result with the call (`result_rides_inline`).
- The open row (`MemoryView`) shows what the call changed: a "change"
  section with removed (−) and added (+) lines, "removes the line holding"
  for a forget, "Deletes the page", or a rewrite's "new page". A result
  section appears only for a note, a refusal's reason, or a result it
  cannot read.
- Open page opens Settings → Memory with that page in the editor (full
  screen on a phone). The list shows a pinned page's "chars / limit" and
  other pages' size; the editor counts the draft and says when a pinned
  page is longer than a session shows.
- With no pages, the list offers "Tell the agent about you" (primary) before
  "Create page". It closes Settings, opens a new session in the current
  workspace (else Chat) and opens the `/onboard` form there. The empty list
  is not capped to the phone's 11 rem, so both buttons show.

## How to get to it (user POV)

- Tell the agent something to remember; its turn shows a `memory` row. In
  Simple detail it is folded behind "1 memory update" first.
- Settings → Memory shows every page.

## Driving it with Playwright

- `drive:memory <JSON arguments>` makes the stub call `memory`, e.g.
  `{"page": "user.md", "text": "- …"}`.
- The row is button "Expand memory details"; its action is button
  "Open user.md in Settings". The open row's section is button
  "Collapse change".
- Cross-check the page on disk with `GET /api/agent/memory/file?path=user.md`.

## Gotchas

- The sandbox's memory is shared by every journey: put `ctx.run` in each
  fact, and check for this run's line rather than the page's whole text.
