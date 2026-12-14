# Draft mark in the sidebar

See which sessions hold a half-written message.

## Sub-features

- A session whose composer holds unsent text shows **Draft** in the orange
  text tone where its age would be. The row's tooltip and accessible name
  carry the draft's first line.
- The open session shows no mark: its draft is in front of the user.
- Sending or clearing the box removes the mark.

## How to get to it (user POV)

- **Desktop:** type in a session's box, then open another session from the
  sidebar.
- **Phone:** type in a chat's box, then go Back to Sessions.

## Gotchas

- The draft lives in the browser (`localStorage`), not on the server: another
  device does not see it.
