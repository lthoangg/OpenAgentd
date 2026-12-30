# Release notes

What a version changed, in a card in the notices column: beside the work on a
desktop (top right), above the composer on a phone. It dims nothing and traps
no focus.

## How a user reaches it

- Settings → About → **See release notes**.
- **What's new** on the update notice, and once after an update.
- × or Escape closes it. **View in GitHub** opens the full release.

## How the journey drives it

`release-notes` opens the notes from Settings → About, scrolls them, uses
Settings while they are open (desktop), and closes them with Escape.

## Gotchas

- Only the desktop and Android shells can ask GitHub. The journey defines
  `window.__TAURI_INTERNALS__` after the page has loaded, so the notes' one
  shell call is answered and the page still runs as a browser. In a plain
  browser the card says "Couldn't load the release notes from GitHub." with
  Retry.
