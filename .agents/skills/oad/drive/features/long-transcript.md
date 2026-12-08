# Long chats

A chat of thousands of turns stays as quick to read, scroll and stream into
as a short one, in the Full and the Simple transcript: only the turns near
the screen are in the page. Turns further than about three screens are
replaced by empty space as tall as they were, and drawn again on the way
back. A turn with hundreds of steps, and an opened fold with hundreds of
steps, are drawn the same way inside.

## Sub-features

- Reading back to the first turn: earlier pages load and come in above,
  the page stays the same size.
- Jump to latest, and the previous/next prompt keys (⌥⌘↑ / ⌥⌘↓ on macOS),
  reach turns that are out of the page.
- A fold the reader opened is still open when its turn comes back.
- Off switch for comparing: `localStorage['oa.transcript.window'] = 'off'`.

## How to get to it (user POV)

- Open any long session and scroll up; nothing to turn on.
- Settings → General → Detail switches Simple and Full.

## Driving it with Playwright

- The journey seeds a 300-turn chat straight into the sandbox's database
  with `appv3/crates/db/tests/seed_transcript.rs` (`cargo test -p appv3-db
  --test seed_transcript -- --ignored`); the first prompt says `First turn
  <run>`, the last answer `Final turn <run>`. Every other turn runs one
  shell call, which Simple shows as a "1 command" fold.
- Scroll as a reader does: the mouse wheel on a desktop, CDP touch swipes
  with a pause between them on a phone (the app brings earlier turns in when
  a touch scroll rests).
- Count the page by `document.getElementsByTagName('*')`, and drawn rows by
  `[data-window-row]`, as a cross-check of what the reader sees.

## Gotchas

- `isVisible()` is true for a row drawn far above the view: check that a
  turn is on screen by its box, not by `isVisible()`.
- The rows kept for scrolling back go once the scroll rests (400 ms): poll
  the element count rather than read it once.
- In Simple view one fling passes many short turns; scroll until a condition
  holds (the turn left the page), not until one turn shows.
- Browser find-in-page does not reach turns out of the page.
- At phone width, reading back all 300 turns by touch swipes takes most of
  `scrollUpUntil`'s 150 s on a busy machine (a run under load stopped at
  turn 12 of 300; the same build passed alone). Run it alone before calling
  a phone failure there a regression.
