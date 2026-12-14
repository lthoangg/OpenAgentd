# Handing work to the team

The agent hands a task to a copy of itself with `team`: in the same checkout
(a fork that starts with the lead's conversation so far), a session on a new
worktree, or a session in another workspace. There is one agent, so the call
takes no profile; new agents are `agent#1`, `agent#2`, … Each one reports back
as a message that starts the lead's next turn.

## Sub-features

- A delegated agent (`agent#1`) reports back; the lead's next turn reads the report.
- A follow-up to the same agent (`target`) reports back again, with its context.
- A fork on a new worktree replies to the lead. No system prompt names a
  workspace: the fork reads its lead's hidden `<workspace>` note in the copied
  conversation, then one saying it now works on another checkout (git
  worktree). The transcript never shows either.
- An agent's reply waits for the background command it waits for: its turn
  that starts `wait=true` work and ends sends nothing (the link stays
  `working`); the turn the command's result starts sends the one reply.
- The lead answers a plain message after its delegations.
- Every agent gets the project's `AGENTS.md` once, in a hidden
  `<project_instructions>` note and not in its system prompt: the lead, a fork
  (the note it copied), a fork on a worktree (still the copied one) and a
  fresh copy (its own). The demo repository commits an `AGENTS.md` for this,
  and the transcript never shows it.
- The agent's session is a row of its own in the sidebar, beside the lead's
  (no count pill, no fold under the lead). It opens with a **Forked from
  <lead> · N messages** divider over its own task, a composer and a **Started
  by <lead>** strip, and the strip opens the lead again.
- `team(mode="explore")` (`read_only` is the earlier name) and
  `mode="review"` start a fresh agent (no fork divider) on the explore model
  and the edit-and-review model from Settings; an empty one uses the model
  above it, the lead's last. Their requests have no `patch` or `memory` tool
  but keep `shell`, and their sidebar rows say "read-only". With
  `fork: true` too they still start fresh, and the lead's tool result says
  the fork was ignored.
- A `full` agent forks only on the lead's own model and thinking level.
  With an edit-and-review model set to another model, it starts fresh, and
  the lead's tool result says it "started fresh".
- A session the subagent engine saved (a `team` call with the old `task`
  argument and text result, then a `from_agent` report) still opens with its
  report and a composer, and no error screen. Its history is rewritten in
  the browser (`page.route`), since old data is not migrated.

## How to get to it (user POV)

- **Both widths:** the user asks the agent; the transcript shows the
  delegation rows and the reports. The stub makes the call from a prompt with
  `drive:team {…}`; a worktree is `drive:team {"worktree": …, "message": …}`.
  An exploring agent is `drive:team {"mode": "explore", "message": …}`; set
  the explore model to `anthropic:stub` first and its request goes out
  over the Messages protocol, which tells it apart in `model-requests.jsonl`.

## Driving it with Playwright

- Prompts carry `ctx.run`; the journey waits on the server (`history`) for
  each report before checking the screen.
- Prompt cache: run `cache_prefix.py <evidence>/model-requests.jsonl`. Every
  conversation should show `min 1.000`: each request extends the one before.
  One exception: the script groups conversations by their first user message,
  and a fork copies its lead's, so the lead and its forks share a group. Their
  requests interleave, and that group shows about `min 0.97` where the
  worktree fork's request follows the lead's (already so on 2026-12-04). The
  Rust tests check each session byte for byte (`team_fork`, `workspace_note`).

## Gotchas

- On a phone a short turn's tool rows fold into "N delegations, N reports",
  so the journey does not look for the tool row's text.
- A delegate's prompt starts with a long model-only header, and the stub
  echoes only the first part of a prompt, so a reply never quotes the task.
  The journey checks the task in the agent's own history instead.
- A fork's task goes out in one user message with the lead's last prompt,
  which holds the lead's `drive:team`. The stub reads only the text after the
  copy header, so a fork does not start agents of its own.
- "Started by" and a composer also show on an empty session, so they prove
  nothing about the transcript; the fork divider does. An earlier bug (a
  fork's own `agent#1` named like the fork) rendered the session empty while
  those two checks passed.
- Every run's agents are named `agent#1`, so the journey finds its own row by
  the session id the team roster gives (`data-flip-id` on the row).
- `model.jsonl` keeps every request since `up`, so a failed earlier run's
  conversations show in `cache_prefix.py` too.
