# Next chat that needs you

⌘J (Ctrl+J elsewhere) opens the next chat in Needs you, from any project,
and puts focus in its question, so a number key or typing answers it.

## Sub-features

- Pressed again it moves on, in the order Needs you lists the chats, and
  wraps to the first.
- From a chat that is not waiting it opens the first in the list.
- The same jump is in ⌘K (Next Session That Needs You) and, in the desktop
  app with Global Shortcuts on, ⌘⌥J from any app.

## How to get to it (user POV)

- **Desktop:** ⌘J anywhere in the window, or ⌘K → Next Session That Needs You.
- **Phone:** with a keyboard, the same; otherwise the Needs you list.

## Driving it with Playwright

- `page.keyboard.press("ControlOrMeta+j")`.
- A question pinned in the composer's place is `[data-question-pinned]`; after
  the jump `document.activeElement` is inside it.
- `drive:secret` makes the stub ask for a key, which pins a question.

## Gotchas

- Other journeys leave chats waiting on the shared backend, so the journey
  reads the order from `GET /api/agent/sessions?status=active` rather than
  assuming its two chats are the only ones.
