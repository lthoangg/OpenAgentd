# Switch tab: the canvas's tabs in the palette

⌘T (Ctrl+T) opens the command palette on Switch tab…, which lists only the
tabs open in the canvas, the current one marked. Typing filters them; a pick
shows that tab, opening the canvas first if it was hidden.

## Sub-features

- The page lists the canvas's visible tabs in strip order, nothing else.
- A pick with the canvas hidden shows the canvas on that tab.
- ⌘T while the page is open closes the palette.
- Phones have no palette keys; ⌘T does nothing there.

## How to get to it (user POV)

- Press ⌘T in the desktop app, or Command palette → Switch tab….

## Gotchas

- Browsers keep ⌘T for a new browser tab; the key reaches the page only in
  the desktop app (and in Playwright, which sends keys to the page).
- Without a mounted canvas (never opened in this session) the page says
  "No tabs open in the canvas".
