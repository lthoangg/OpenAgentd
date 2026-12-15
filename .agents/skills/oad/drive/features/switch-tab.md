# New tab and Switch tab: the canvas's tabs by key and palette

⌘T (Ctrl+T) is New tab: it opens the canvas's "Open in canvas" menu (the
rows of the strip's "+") under "+", showing the canvas first if it was
hidden. Switch tab… in the command palette lists only the tabs open in the
canvas, the current one marked; typing filters them, and a pick shows that
tab, opening the canvas first if it was hidden.

## Sub-features

- ⌘T with the canvas open: the "Open in canvas" menu, under "+".
- ⌘T with the canvas hidden: the canvas shows, then the menu opens.
- ⌘T on an empty canvas: the menu opens, under the "+" the canvas points at.
- Switch tab… (Command palette) lists the canvas's visible tabs in strip
  order, nothing else. It has no key.
- ⌘⇧T (Ctrl+Shift+T) reopens the canvas tab closed last, where it was; a
  close of several tabs (Close Others, Close All) comes back as one.
- Phones have no palette keys; ⌘T does nothing there.

## How to get to it (user POV)

- Press ⌘T in the desktop app, or View → New Tab….
- Command palette → Switch tab….
- Press ⌘⇧T after closing a tab, or View → Reopen Closed Tab.

## Gotchas

- Browsers keep ⌘T for a new browser tab; the key reaches the page only in
  the desktop app (and in Playwright, which sends keys to the page).
- Without a mounted canvas (never opened in this session) Switch tab… says
  "No tabs open in the canvas".
- Terminals are not reopened: closing one ends its shell. Closed tabs are
  remembered per session until a reload.
