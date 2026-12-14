# Reply actions on touch

An agent's reply has no app menu: holding it on a phone opens no sheet, so
the system keeps its text selection and callout. Sheets a finger opens leave
no keyboard focus ring behind.

## Sub-features

- No "Actions for reply" sheet: a hold on a reply selects text the system's
  way. Copy and the turn's details are on the reply's footer.
- Focus moved by a sheet a tap opened (onto the sheet, back to its trigger)
  shows no ring; opened or closed with the keyboard, the ring shows.

## How to get to it (user POV)

- **Phone:** press and hold a reply's text: the system selection, no sheet.
- **Desktop:** no app menu on a reply; right-click keeps the system menu.
  Tab to the model chip, Enter, Escape: the chip has its ring.

## Driving it with Playwright

- `ctx.hold(locator)` holds with a finger through CDP touch events.
- Close a sheet the touch way with `page.touchscreen.tap` on the dimmed page:
  Escape is a key, and a key brings the ring back on purpose.

## Gotchas

- Chromium's touch emulation is not WKWebView: the system's selection handles
  on a held reply are checked on a device, not here.
