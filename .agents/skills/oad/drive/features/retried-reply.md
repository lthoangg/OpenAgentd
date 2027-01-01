# A reply cut midway

A provider or a proxy can drop a reply before its end. The server says so
("The reply was cut off. Trying again in 4s."), asks again after about three seconds, and tells the live
feed what the cut attempt had sent (`reply_reset`), so its half sentence goes
as the new answer starts. Without that, both texts show while the new answer
streams.

## How to get to it (user POV)

- Send a message and lose the connection to the provider while it answers.

## Driving it with Playwright

- `drive:cut <n>` in a prompt makes the stub stop that prompt's first `n`
  answers halfway. Use `anthropic:stub`: a missing ending counts as a cut only
  over Anthropic Messages and OpenAI Responses, since some Chat Completions
  servers never send one.
- The prompt itself is in the transcript, so look for the stub's own words
  (`Stub reply (messages):`), and count them.

## Gotchas

- Three cuts in a row end the turn with an error; keep `n` at 1 or 2.
- The sync at the turn's end also clears the cut half, so a check made after
  the turn passes without the fix: count the answers while it streams.
- The cut half is on screen only for the retry's wait (about 3 s).
