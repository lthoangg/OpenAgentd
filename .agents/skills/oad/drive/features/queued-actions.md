# Queued message actions

Change your mind about a message waiting for the turn to end.

## Sub-features

- A message sent with **Queue until done** waits at the end of the
  transcript, faded, with "Sends when this turn ends".
- **Edit** (a pencil on desktop; a tap on the bubble on a phone) takes it off
  the queue and puts its text, files and mentions back in the box, after
  anything already typed.
- **Send now** (held messages only) takes it off the queue and steers it into
  the running turn: the agent reads it before its next step. If the turn
  ended meanwhile, it starts the next turn.
- **Remove** (desktop ×) drops it, with Undo.

## How to get to it (user POV)

- **Desktop:** during a turn, type and press ⌥↵ (or pick Queue until done
  from the send chevron).
- **Phone:** during a turn, hold the send button and pick Queue until done.

## Gotchas

- Send now is not offered when the message's files were attached on another
  device: taking it off the queue deletes those uploads.
