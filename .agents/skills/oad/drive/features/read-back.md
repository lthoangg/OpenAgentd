# Reading back through mixed turns

Scrolling up a chat whose replies differ a lot in height (one line, long
prose, a wide table, code, an image), the text being read moves only with the
scroll. On a phone a swipe is not cut short.

## How to get to it (user POV)

- Open a chat with long and short replies and scroll up to its first turn.

## Driving it with Playwright

- The journey seeds chats of 12, 40 and 160 turns with the `mixed` shape of
  `appv3/crates/db/tests/seed_transcript.rs`.
- `.agents/skills/oad/drive/scripts/scroll-watch.mjs` scrolls a step a frame, and reports what moved by
  anything else, and each write the app made to the scroll position. A write
  stops a fling on iOS, so a phone allows none; a desktop allows one that
  nothing on screen shows.
- Run it in both engines: `BROWSER=webkit` is the one of the macOS and iOS apps.

## Gotchas

- Images arrive 50 ms late. At this speed a longer delay brings one in while
  its placeholder is on screen, and it pushes the text under it: a jump the
  app cannot make up for without knowing the image's size.
- The pauses between runs matter: with too many, the empty room above the
  turns is refilled and a phone that runs out of it passes.
- No browser automation makes a real iOS fling; look on a phone too after a
  change to `AgentView/useReadingHold` or `useTranscriptWindow`.
