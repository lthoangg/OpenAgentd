# Session width

How much of the chat panel a transcript uses: Standard is the 768px reading
measure, Full is the whole panel. Kept per device.

## How to get to it (user POV)

- **Desktop, tablet:** Settings → Session view → Session width, or ⌘K →
  "Full-width chat" / "Standard-width chat".
- **Phone:** no setting; the chat already fills the screen.

## Driving it with Playwright

- `chat-width` measures a wide table, its hidden part, the text and the message
  box, then switches in the middle and at the end of a seeded 60-turn chat.

## Gotchas

- The message box, its cards and the new-session screen keep the 768px measure.
