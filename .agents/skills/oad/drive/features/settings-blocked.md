# Settings that fails to load

When the Settings screen's chunk cannot load (a network drop before the app's
idle prefetch loaded it), Settings shows a contained error — "Couldn't show
Settings" with Close and Retry — instead of replacing the whole app. The chat
behind it keeps working: a message sends and its reply arrives while the error
is open. Escape or Close leaves the error; reopening Settings tries the load
again; with the network back, Retry loads Settings.

## How to get to it (user POV)

- Open Settings while the network is down (a chunk request failed), keep
  chatting, then bring the network back and press Retry.

## Driving it with Playwright

- `page.route("**/SettingsModal.tsx*", route => route.abort())` before the
  first page load blocks the chunk; `page.unroute` brings it back.

## Gotchas

- The app loads its screens while idle after it starts (within ~2 s); block
  the chunk before the first load so the idle prefetch fails too.
- A failed chunk logs a console error from the boundary on purpose; the
  journey's uncaught-error check only fails on `pageerror`.
