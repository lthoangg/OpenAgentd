# Session log after compaction

Journey: [`session-log`](../scripts/journeys/session-log.mjs)

When a session is compacted, the runtime writes a short note just before
the summary: calls still failing, files that hold a large output in full,
and the files the agent changed. The agent reads it; the chat does not show
it.

## How a user gets there

1. In a coding session, let the agent run a command that fails and change a
   file.
2. Type `/compact` and pick it (the menu lists it as `/summarize`), or let the
   session grow until it compacts on its own.
3. Send the next message.

## What the journey checks

- The model request after the summary holds `<session_log>` before the
  summary, with the failing `shell` command under Failing and the added
  file under Changed files.
- The note is in neither the transcript nor the history the UI loads.

## Gotchas

- The log, the summary and the next message reach the model as one user
  message, and the stub echoes only its first 200 characters, so the reply
  shows the log's start, not the message. The journey waits for the request.
