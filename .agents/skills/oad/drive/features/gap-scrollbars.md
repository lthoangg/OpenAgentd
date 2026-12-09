# Scrollbars in the stage gaps

On the desktop stage the chat and the sidebar float with an 8px gap beside
them. The transcript's scrubber and the session list's scrollbar sit midway
in the gap right of their panel, not at the panel's inner edge, so the thumb
is easy to grab. Only the thumb takes the pointer there: the rest of the
gap still resizes the sidebar and drags the window.

## Sub-features

- The thumb shows while the pointer is over the list or the thumb.
- Dragging a thumb scrolls its list; a wheel over it does too.
- With the canvas open the chat's thumb sits between the chat and the canvas.
- A phone has no stage: native scrolling, nothing in a gap.

## How to get to it (user POV)

- Open a long chat on a desktop, move the pointer over the transcript or the
  session list, and drag the thumb in the gap at its right.

## Driving it with Playwright

- The journey makes 40 chats through the API (the sidebar lists those) and
  seeds a 40-turn chat with
  `appv3/crates/db/tests/seed_transcript.rs`, as `long-transcript` does.
- The rails are aria-hidden and pointer-only, so the journey finds them by
  `data-scrubber-thumb` and `data-gap-scrollbar-thumb`, and the panels by
  `data-stage-panel`.

## Gotchas

- Desktop only: at phone width the journey does nothing.
