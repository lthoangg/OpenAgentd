# The agent's own preview page

The agent's `preview` tool (`browser` from v3.62.0 to v3.67.0) opens a page and then drives it (snapshot, click,
fill). The app loads that page out of sight; the human's Preview tab shows
pages of its own.

## Sub-features

- No Preview tab opens when the agent opens a page. Open in Preview on the
  call's row opens one, apart from the agent's.
- The agent goes on while another session is on screen, or after the app
  reloads: the server lists the agent's pages (`agent_page` in
  `GET /api/preview`), so any window loads them.
- On a phone no hidden copy is kept; the agent gets a message saying the page
  did not connect, not one telling it to open the page again.

## How to get to it (user POV)

- Ask the agent to open a local page or a workspace HTML file. Keep working;
  its steps show in the chat.

## Driving it with Playwright

- `drive:preview {"action": "open", "path": "<file>"}` makes the stub call
  `preview` with those arguments. `drive:script` runs page actions in one
  call (`tools.preview({ action: "snapshot" })`).
- The Preview tab's page is the iframe titled `Preview page of <file>`; its close
  button is `Close Preview <file>` while the page has no `<title>` (the tab
  takes the title when it has one).
- The background agent turn is started through `POST /agent/chat` with the
  first session's id: the user is on another session, so nothing on screen
  can start it. Its result is read from `/agent/<session>/tool-results/<id>`.

## Gotchas

- On a phone the app keeps no hidden copy, so the phone run checks the
  agent's message instead of a click.
- A page whose window closed moments ago still counts as connected for
  `STALE_AFTER` (10 s). A command nobody polls for in that time is reported as
  "did not connect", like a page that never loaded, so the phone run's step 4
  passes whatever journey used the demo's file listener before it.
- Any desktop-width window on the drive's web port counts as a page loader,
  even one outside the run (for example a Preview tab in your own desktop
  app still showing `localhost:5191`). The phone's `open` then waits 8 s for
  a page that never connects, and step 2 times out. Close that window, or run
  on other ports (`WEB_PORT`, `API_PORT`, `MODEL_PORT`).
