# New lines in the composer

Write a list or a code block in the message box without sending early.

## Sub-features

- ⇧↵ (a phone's Return) on a `- `, `* `, `+ `, `1. ` or `- [ ] ` line starts
  the next item; on an empty item the marker goes and the list ends.
  An Android Return arrives only as a line-break input (no Enter key), and
  continues the list the same way.
- Inside a code block that is still open, Enter adds a line and the deck
  shows "↵ new line · ⌘↵ send"; ⌘↵ / Ctrl+↵ sends (⌥↵ queues during a turn).
  A closed block gives Enter back.

## How to get to it (user POV)

- **Desktop:** type a list and press ⇧↵; type ```` ``` ```` and press Enter.
- **Phone:** Return continues a list; the phone's Return never sends.

## Gotchas

- Stored prompts come back with CRLF line ends (multipart form post).
