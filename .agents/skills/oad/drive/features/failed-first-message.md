# A first message that never lands

The first message of a new session is a draft: the send clears the box, the
draft screen hands the chat over, and the request creates the session. When
the request drops, the message must come back — the send remounts the
composer, so a restore through the handle captured at Send writes to a
component that is gone.

## What a pass proves

- A dropped first send brings the text and an attached file back into the
  new session's box, and no session was created (the address is still the
  draft's).
- What is typed after the message comes back stays, and a second Send works.
- A failure that lands after the user moved on (a slow request, a fresh
  draft typed in meanwhile) goes back after what is typed, never over it.
  Desktop only: a phone's New session is another screen away.
- One line under the box says why it was not sent ("Not sent. Can't reach
  the server."), with no toast, and the next send clears it.

## How to get to it (user POV)

- **Any width:** new session, type, attach a file, Send — with the network
  dropping the request (the journey does this with `page.route`).

## Gotchas

- The journey drops `**/agent/chat` with `route.abort()`; a slow variant
  holds the request open until the test releases it.
