# Phone Dashboard

The Dashboard on a phone: a screen pushed over Sessions with what runs as
touch cards. The stack becomes Computers › Sessions › Dashboard › Chat.
Desktop and tablet: [dashboard.md](dashboard.md).

## Sub-features

- A **Dashboard** row leads the Sessions list, with what runs in a few
  words ("2 working") and a ›.
- The screen: ‹ Sessions, a large "Dashboard" title that hands over to the
  bar's as it scrolls away, the counts line, then one box per repository
  with its branches as headings and their sessions inside, the ones that need
  you first; an agent sits under its lead and names its branch. No
  diagram, no panning, no peek, no ⋯ menu on a branch.
- Session cards are 56px tall, branch rows 40px.
- A tap does what a session needs from you: Review plan opens its plan
  view over the chat; Answer and Approve open the chat. A card that needs
  nothing opens its chat. A chat opened here goes back to the Dashboard.
- A long press offers Open, Changes (in a Git checkout) and Stop (while it
  works or waits on work, in red).
- The repository name filters to that repository; "Only …" clears it.
- Nothing running: "Nothing running" with New session.
- "Needs you" is said once: the Dashboard row counts only what works, and the
  Needs you section's count is plain words, its rows in a card.

## How to get to it (user POV)

- **Phone:** Sessions → the Dashboard row at the top of the list.

## Driving it with Playwright

- The row is a button named `Dashboard. <summary>`; the chat's back button
  is `Back to Dashboard` when opened from it, `Back to Sessions` otherwise.
- Session cards are named as on desktop (`<title>. <state>: <now>`); the
  long-press sheet is `[data-bottom-sheet]`, opened with `hold`.
- Seeding is the `dashboard` journey's: a working session from a plain
  `POST /agent/chat` with `drive:shell` (unawaited), a plan review from
  `seedSession` with `drive:plan`.
- The repository row is `Only <name>`; the chip that clears the filter is
  `Show everything (now only <name>)`.
- Its reads are `GET /agent/workspace/tree` and `/agent/workspace/status`;
  record them with `page.on("request")` to check they stop after ‹ Sessions.
- The empty state needs no active session on the shared backend: stop each
  with `POST /agent/chat` (`session_id`, `interrupt=true`, `workspace`),
  delete the ones still waiting on the user, then load the page fresh.

## Gotchas

- The working session's sleep (40 s) must outlast the steps before the
  long press, or its card reads Done and the sheet has no Stop.
- Sessions stays mounted under the pushed Dashboard, so text such as
  "Nothing running" is on the page twice: use roles (the heading).
- A session that just stopped stays a minute as Done on an open Dashboard;
  the empty-state step loads the page again first.
