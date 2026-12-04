# Handing work to the team

The agent hands a task to another agent with `team`: a profile such as
`explorer` in the same checkout, a session on a new worktree, or a session in
another workspace. Each one reports back as a message that starts the lead's
next turn.

## Sub-features

- A delegated explorer reports back; the lead's next turn reads the report.
- A follow-up to the same agent (`target`) reports back again, with its context.
- A session on a new worktree replies to the lead.
- The lead answers a plain message after its delegations.
- The explorer's session is nested under the lead in the sidebar (and only
  there), opens with a composer and a **Started by <lead>** strip, and the
  strip opens the lead again.
- A session the subagent engine saved (a `team` call with the old `task`
  argument and text result, then a `from_agent` report) still opens with its
  report and a composer, and no error screen. Its history is rewritten in
  the browser (`page.route`), since old data is not migrated.

## How to get to it (user POV)

- **Both widths:** the user asks the agent; the transcript shows the
  delegation rows and the reports. The stub makes the call from a prompt with
  `drive:team {…}`; a worktree is `drive:team {"worktree": …, "message": …}`.

## Driving it with Playwright

- Prompts carry `ctx.run`; the journey waits on the server (`history`) for
  each report before checking the screen.
- Prompt cache: run `cache_prefix.py <evidence>/model-requests.jsonl`. Every
  conversation should show `min 1.000`: each request extends the one before.
  That was the baseline before the team merge, for the lead, the explorer and
  the worktree session alike.

## Gotchas

- On a phone a short turn's tool rows fold into "N delegations, N reports",
  so the journey does not look for the tool row's text.
- A delegate's prompt starts with a long model-only header, and the stub
  echoes only the first part of a prompt, so a reply never quotes the task.
  The journey checks the task in the explorer's own history instead.
- Every run leaves leads with the same "Expand 2 agents" toggle, so the
  journey expands its own lead with ArrowRight on that lead's row.
- `model.jsonl` keeps every request since `up`, so a failed earlier run's
  conversations show in `cache_prefix.py` too.
