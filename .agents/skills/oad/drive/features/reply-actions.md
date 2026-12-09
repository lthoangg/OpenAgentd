# Reply actions on touch

A long press on an agent's reply opens its actions as a sheet; sheets a
finger opens leave no keyboard focus ring behind.

## Sub-features

- The sheet "Actions for reply": Copy, Select text, Retry (the latest turn,
  where retrying is honest) and Details with "model · time · tokens · clock"
  under it. A medium haptic as it opens (the phone app only).
- Select text: the reply's text becomes selectable in place and all of it is
  selected, so the system draws its handles and callout. Until then a reply
  is not selectable on touch, so the hold reaches the app.
- A link, a file or a tool row inside the reply keeps its own menu.
- Focus moved by a sheet a tap opened (onto the sheet, back to its trigger)
  shows no ring; opened or closed with the keyboard, the ring shows.

## How to get to it (user POV)

- **Phone:** press and hold a reply's text.
- **Desktop:** no app menu on a reply; right-click keeps the system menu.
  Tab to the model chip, Enter, Escape: the chip has its ring.

## Driving it with Playwright

- `ctx.hold(locator)` holds with a finger through CDP touch events.
- The selection is `window.getSelection().toString()`.
- Close a sheet the touch way with `page.touchscreen.tap` on the dimmed page:
  Escape is a key, and a key brings the ring back on purpose.

## Gotchas

- Chromium's touch emulation is not WKWebView: whether iOS draws handles for
  the selection Select text makes is checked on a device, not here.
