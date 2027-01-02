# The agent's preview tool: one call per step, screen sizes

The `preview` tool answers `open` with the loaded page's snapshot, and
click, fill, press and navigate with the page afterwards. `open` takes
`device` (phone, tablet, desktop) and `orientation` (portrait, landscape).
Local pages only: a dev server on this computer or a workspace file.

## Sub-features

- `open` with `device: "phone"` reads the page at 390×844, and with
  `orientation: "landscape"` at 844×390. The human's tab keeps its size.
- The page is the agent's own: a Preview tab on the same address is another
  page, and what was typed there stays.
- `fill` and `click` answer with the page as it is afterwards.
- A password field's value reads `value=(hidden)` in the page the agent
  gets back.

## How to get to it (user POV)

- Ask the agent to check a local page on a phone. Nothing opens; Open in
  Preview on the call's row shows the page in a tab of your own.

## Driving it with Playwright

- `drive:preview {...}` makes the stub call `preview` with those arguments.
- The page is the iframe titled `Preview page of <url>`; its tab's close
  button is `Close Preview <host:port>`. There is one Preview tab: a new
  page replaces the one it shows.

## Gotchas

- On a phone no copy of the page is kept, so only the open answer is checked.
- Every workspace file is served by one listener, and a page whose window
  closed still counts as loaded until its last long poll ends and 10 s pass
  (up to 35 s). A journey on the demo's files right after a desktop run
  would send its commands to that closed page ("did not connect"), so this
  journey serves its page from a dev server of its own (`node:http`), on a
  listener nothing else uses.
