# Release notes

What a version changed. From Settings → About it opens in that page, under
"‹ About"; from an update notice it is a card in the notices column, beside the
work on a desktop (top right) and above the composer on a phone.

## How a user reaches it

- Settings → About → **See release notes**.
- **What's new** on the update notice, and once after an update.
- × or Escape closes it. **View in GitHub** opens the full release.

## How the journey drives it

`release-notes` opens the notes from Settings → About, scrolls them, and leaves
them with Back, with Escape and (desktop) by going to another page.

## Gotchas

- Only the desktop and Android shells can ask GitHub. The journey defines
  `window.__TAURI_INTERNALS__` after the page has loaded, so the notes' one
  shell call is answered and the page still runs as a browser. In a plain
  browser the card says "Couldn't load the release notes from GitHub." with
  Retry.
