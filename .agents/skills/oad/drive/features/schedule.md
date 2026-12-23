# Scheduling from the agent

The agent's `schedule` tool sets up its own timed or recurring prompts, such
as a blog post written twice a day. Waiting for a command to finish is not
its job: that is `shell` with `background=true` and `wait=true`.

## Sub-features

- A task created without a timezone runs on this machine's timezone; the
  create reply names it (`timezone    : …`).
- A task created without `session_id` starts a fresh session each run.
- `trigger` from the session the task runs in, during the agent's own turn,
  starts nothing and says so ("busy with your turn"), with the next run time.
- Deleting a session that a task runs in asks first and names the task; the
  task goes with the session, once the 10-second Undo passes.

## How to get to it (user POV)

- Ask the agent to do something on a schedule ("every morning and evening,
  research the news and write a post"). The task appears in the Scheduler
  panel with its next run.

## Driving it with Playwright

- The stub cannot call `schedule` directly; `drive:script` calls it through
  `tools.schedule(...)`, which runs the agent's real tool with the session's
  context (so `session_id: "current"` is this chat).
- Read the tool's reply from `/agent/<session>/tool-results/<tool_call_id>`
  and the stored task from `GET /scheduler/tasks`.

## Gotchas

- The expected timezone comes from Node's `Intl` on the same machine; the
  backend runs with a cleared environment, so a `TZ` set in your shell does
  not reach it.
- Zone names have aliases: Node may say `Asia/Saigon` where the backend
  stores `Asia/Ho_Chi_Minh`. The journey compares zones by the clock time
  they show, not by name.
- Tasks the journey creates are deleted at its end; a failed run can leave
  one behind in the sandbox until the next `up`.
