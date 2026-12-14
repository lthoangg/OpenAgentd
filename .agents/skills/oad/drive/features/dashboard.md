# Dashboard

A map of what runs, in the main area: every running session as a card
with a status ring and what it does now (the server's `now` on active
session rows and `session_activity` events), grouped under the branch pill
of the checkout it works in, inside its repository's cluster. Desktop and
a narrow window's drawer only; a phone has none.

## Sub-features

- Two sessions on one branch share a pill; two editing files there show
  "2 editing".
- The peek (hover or focus): what it does, its output tail, Open / Answer,
  Stop, Changes.
- The pill menu: Show changes, Open a terminal here, Only this branch; the
  repository name filters to that repository.
- A session that finishes shows Done for a minute, then fades out.
- Below 720px of main area the diagram becomes a list of cards.

## How to get to it (user POV)

The **Dashboard** row atop the sidebar (the drawer on a narrow window), or
⌘K → Dashboard. On a phone `/dashboard` opens Sessions.

## Driving it with Playwright

- `drive:shell {"command": "sleep 20; …"}` sent without waiting keeps a
  session working (`shell · sleep 20`); a waited background command keeps
  one waiting (`Waits on: …`).
- A card is a button named `<title>. <state>: <now>`; a pill is a button
  named `<repository>, <branch>: <n> sessions`.
- The tablet opens the drawer with **Show sidebar**.

## Gotchas

- The sleeps are shorter than the journey's own steps would allow if the
  machine is loaded; a card whose session ended reads Done, not Working.
