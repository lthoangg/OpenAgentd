# Dashboard

A map of what runs, in the main area: every running session as a card
with a status ring and what it does now (the server's `now` on active
session rows and `session_activity` events), grouped under the branch pill
of the checkout it works in, inside its repository's cluster. Desktop and
a narrow window's drawer; a phone has none (`/dashboard` there goes to
Sessions).

## Sub-features

- Two sessions on one branch share a pill; two editing files there show
  "2 editing".
- An agent stands right under its lead with a tree line, even when it
  works on another branch or in another repository; its curve ends at its
  own branch. A lead says it waits on its agents only while one works.
- A session that waits on you (a question, a plan, an approval) stays on
  the map, marked Needs you, with one action at rest: Review plan, Answer
  or Approve.
- Review plan opens that session's Plan in the canvas beside the
  Dashboard (over it under ~1100px); Changes, from a card's menu or peek,
  opens there too. A click on a card that needs nothing opens its session.
  The card stays marked; Escape or ✕ closes the
  canvas; Reply in chat opens the session. Answer and Approve open the
  session.
- Right-click on a card: Show output (the running command's last lines,
  when it printed any), Open (leaves the Dashboard), Stop, Changes.
  Hovering a card adds no buttons. The peek (Space, or keyboard focus
  resting on a card): what it does, its output tail, Open, Stop, Changes.
- A card's first line is its title and time; the second its agent's handle
  and what it does now, with that command's own time.
- The sidebar row counts as the Dashboard does: working, and who needs you;
  what only waits shows there when nothing works.
- When sessions come and go, the map and its cards glide to their new place
  (not on opening, while resizing, or under Reduce motion).
- A click on a branch pill selects it: its sessions and curves stay lit,
  the rest dim, until it is clicked again, empty space is clicked or Escape
  is pressed. Its ⋯ menu: Show changes, Open a terminal here, Only this
  branch; the repository name filters to that repository.
- Cards, rows and buttons sink to 98% while pressed (not under Reduce
  motion).
- A session that finishes shows Done for a minute, then fades out; one still
  unread stays, with a tick (a cross if it failed), until it is read;
  reading it removes it at once.
- Below 720px of main area the diagram becomes a list: one box per
  repository, agents under their lead with the branch they work on.
- Each repository box is as wide as its longest branch row (240 to 560px),
  its branches in the order of their cards.
- Drag empty space or scroll to move the whole diagram; Fit brings it back.
- ⌘E (Ctrl+E; desktop and tablet) flips between the Dashboard and the chat
  under it: the last session opened, or a new-session draft; with neither
  it stays on the Dashboard. The title bar has no switch; the sidebar's
  Dashboard row is the visible way in.

## How to get to it (user POV)

The **Dashboard** row atop the sidebar (the drawer on a narrow window), or
⌘K → Dashboard, or ⌘E.

## Driving it with Playwright

- `drive:shell {"command": "sleep 20; …"}` sent without waiting keeps a
  session working (`shell sleep 20`, with its own time at the right); a waited background command keeps
  one waiting (`Waiting for <its description>`). `drive:ask_human` posted without waiting
  keeps a session asking; `drive:team {"worktree": "…", "fork": false,
  "message": "drive:shell …"}` gives a lead an agent on another branch.
  Start them with a plain `POST /agent/chat`: `seedSession` waits for the
  turn to end, which a question never does.
- A card is a button named `<title>. <state>: <now>`; a pill is a button
  named `<repository>, <branch>: <n> sessions` (pressed while selected),
  its menu `More for <repository>, <branch>`.
- `seedSession` with `drive:plan {"action": "write", …, "submit": true}`
  leaves a session waiting on its plan (the turn ends on the review).
- The hidden chat under the Dashboard holds the session whose canvas is
  open: match plan text with `exact: true`, or the prompt that carried it
  matches too.
- The tablet opens the drawer with **Show sidebar**.

## Gotchas

- The sleeps are shorter than the journey's own steps would allow if the
  machine is loaded; a card whose session ended reads Done, not Working.
- A tablet has no hover, so the hover step runs on desktop only; at 820px
  the canvas covers the Dashboard, which is inert under it.
