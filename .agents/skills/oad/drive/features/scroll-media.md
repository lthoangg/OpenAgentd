# Reading back through images and video

Scrolling up a chat, what you are reading stays put: an image or video that
loads above it, or earlier messages landing, never moves it. On a phone the
finger's fling is not cut short by them either.

## Sub-features

- Images in the turns near the screen load ahead of the reader, and keep
  their size, so the second time past nothing grows.
- Earlier messages are asked for two screens ahead.
- On touch, earlier messages land in empty room kept above the first turn.

## How to get to it (user POV)

- Open a long chat with screenshots or clips in its replies and scroll up.

## Driving it with Playwright

- The journey seeds a 120-turn chat with the `media` shape of
  `appv3/crates/db/tests/seed_transcript.rs`, and writes its images to
  `shots/` in the demo workspace; a delay on their requests makes them load
  after their turn is drawn. The clips are left out, so each becomes the
  broken-video notice, which changes height too.
- Positions are read from a `ResizeObserver` made after the app's own: it runs
  last before paint, so it sees what the reader sees. A read in
  `requestAnimationFrame` or after a timer catches the page between a change
  and the app making up for it, and reports jumps that are never painted.

## Gotchas

- Chromium only. WebKit differs most here (its own scroll anchoring missed
  changes), and no browser automation makes a real iOS fling: for a change to
  `AgentView/useReadingHold`, also fling through such a chat in the iOS
  Simulator.
- A long run of flings with no rest can still use up the room above
  (sixty screens); it is refilled when the scroll rests.
