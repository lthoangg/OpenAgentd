# Rename or pin a session by asking

Journey: [`session-commands.mjs`](../scripts/journeys/session-commands.mjs).

## What it covers

- The agent runs `agentd sessions rename '<title>'` with no ID and its own
  session is renamed; the open chat shows the title when the turn ends.
- `agentd sessions pin` puts the session under Pinned without a reload.
- Renaming and unpinning a session from another one changes the open list:
  the command marks `state/session-edits/last`, and the server answers with
  `config_changed` naming `sessions`.

## How to get to it (user POV)

- Any chat: "rename this session to …", "pin this chat".

## Gotchas

- The stub does not load the self-healing skill; the journey gives the
  command itself.
- The agent's shell drops every `OPENAGENTD_*` variable, so the command names
  the sandbox's folders. An install in the default folders needs none.
- The journey runs the built `agentd` by its path: an older one installed on
  the machine comes first on `PATH` and does not know `rename`.
