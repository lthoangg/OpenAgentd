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
- `agentd schedule pause` / `resume` / `rm`: a paused task's row in the
  Automations tab reads paused, and its next run again when resumed.

## How to get to it (user POV)

- A terminal with this install's server running (`agentd server start`).
- The app: any session; Settings → Connectors; the canvas "+" →
  Automations.

## Driving it with Playwright

- The drive's backend is `server serve`, not `server start`, so the journey
  writes what `server start` leaves (the address in `config/server.yaml`,
  the `pid=… state=running` record in `state/openagentd.pid`) before the CLI looks for it.
- The CLI runs with the same sandbox environment as the backend.
- The busy step uses `drive:shell` with `sleep 6`.

## Gotchas

- The Automations steps close and reopen the tab before each check: it reads
  its list when it opens, not when the CLI changes a task.
