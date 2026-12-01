# The `agentd` CLI beside the app

Journey: [`cli.mjs`](../scripts/journeys/cli.mjs).

## What it covers

- `agentd run --session <id>` on a session open in the app goes through the
  app's server: the prompt and the reply appear in the open transcript
  without a reload, and the stored prompt carries `extra.one_shot_run`.
- A run to a session whose turn is still running is refused ("busy with
  another turn") and nothing is queued.
- `agentd mcp add` / `remove` change the list in Settings → Connectors
  (region "MCP servers").
- `agentd schedule pause` / `resume` / `rm`: a paused task leaves the
  desktop sidebar's Scheduled list and comes back when resumed.

## How to get to it (user POV)

- A terminal with this install's server running (`agentd server start`).
- The app: any session; Settings → Connectors; the sidebar's Scheduled
  section (desktop).

## Driving it with Playwright

- The drive's backend is `server serve`, not `server start`, so the journey
  writes what `server start` leaves (the address in `config/server.yaml`,
  the pid in `state/openagentd.pid`) before the CLI looks for it.
- The CLI runs with the same sandbox environment as the backend.
- The busy step uses `drive:shell` with `sleep 6`.

## Gotchas

- A phone's Sessions page has no Scheduled section: the schedule steps check
  the server there, and the sidebar only on a desktop.
