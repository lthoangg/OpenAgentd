# Account rotation and backups

A provider with several keys or signed-in accounts spreads new sessions over
them, and keeps the ones marked Backup for when all the others are limited.

## Sub-features

- Each new session starts on the next key; the chip names it before the first
  message. Later messages and sub-agents stay on it, so the provider's prompt
  cache is read.
- A key at its limit hands each of its sessions to the next key; they stay
  there when it is ready again.
- The backup answers only while every key in the rotation is limited. A
  session on it moves back with its first message after one is ready.
- Settings lists the two groups; "Next" marks where the next new session
  starts.

## How to get to it (user POV)

- Settings → Model providers → the provider → a key's ⋯ menu → Use as backup,
  or Move to rotation. The Backup group shows once it has a key.

## Driving it with Playwright

- The stub limits every key whose name starts with `drive-limited` when the
  prompt holds `drive:limit <seconds>`. One such prompt cools all four: each
  429 moves the turn on, until the spare key answers.
- The journey deletes every 9Router key first and last, as `cooldown` does.

## Gotchas

- Which session is on which key lives in the server's memory: a restart of the
  backend gives every session a new turn.
- A key whose last usage reading is at 90% or more is passed over for new
  sessions. 9Router reports no usage, so the journey does not show it (tested
  in `core/src/credentials.rs`).
