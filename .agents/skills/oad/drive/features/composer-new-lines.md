# New lines in the composer

Write a list in the message box without sending early.

## Sub-features

- ⇧↵ (a phone's Return) on a `- `, `* `, `+ `, `1. ` or `- [ ] ` line starts
  the next item; on an empty item the marker goes and the list ends.
  An Android Return arrives only as a line-break input (no Enter key), and
  continues the list the same way.
- A list taller than the box (six lines) scrolls to each new item.
- Enter sends everywhere, an open code block included; ⇧↵ adds a line there.

## How to get to it (user POV)

- **Desktop:** type a list and press ⇧↵; in a code block, ⇧↵ for a new line.
- **Phone:** Return continues a list; the phone's Return never sends.

## Gotchas

- Stored prompts come back with CRLF line ends (multipart form post).
