# The agent's browser: one call per step, screen sizes, handoff

The `browser` tool answers `open` with the loaded page's snapshot, and
click, fill, press and navigate with the page afterwards. `open` takes
`device` (phone, tablet, desktop) and `orientation` (portrait, landscape).
`handoff` asks the user to do a step only
they can do (a password, 2FA, CAPTCHA, payment) and pauses the turn.

## Sub-features

- `open` with `device: "phone"` reads the page at 390×844; the Browser tab
  shows the Mobile size.
- `open` with `device: "phone", orientation: "landscape"` reads the page at
  844×390; the Browser tab shows Mobile with Rotate pressed.
- The same on a public site (desktop app on a Mac): the site's tab shows
  that size, and with no tab open the agent's snapshot is still at it.
- `fill` and `click` answer with the page as it is afterwards.
- `handoff` shows a card (Done, Can't do it, Open Browser tab) and a banner
  in the page with the field highlighted; Done resumes the agent.
- What the user types during a handoff never reaches the model or the
  chat history.

## How to get to it (user POV)

- Ask the agent to check a local page on a phone, or to sign in somewhere:
  it opens the page, and asks you to type the password in the Browser tab.

## Driving it with Playwright

- `drive:browser {...}` makes the stub call `browser` with those arguments.
- The page is the iframe titled `Browser page of <url>`; its tab's close
  button is `Close Browser <host:port>`; the banner lives in
  the page's overlay (an open shadow root), which Playwright's text locators
  reach.
- The card is the radiogroup holding "Can't do it"; pick Done, then Send.

## Gotchas

- On a phone no copy of the page is kept, so only the open answer is checked.
- Every workspace file is served by one listener, and a page whose window
  closed still counts as loaded until its last long poll ends and 10 s pass
  (up to 35 s). A journey on the demo's files right after a desktop run
  would send its commands to that closed page ("did not pick up"), so this
  journey serves its page from a dev server of its own (`node:http`), on a
  listener nothing else uses.
- A banner's text stays in the page's overlay, hidden: check it with
  `toBeHidden`, not `toHaveCount(0)`.
