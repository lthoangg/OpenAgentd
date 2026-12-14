# Default model and Tools

The agent's tools are built in. The user chooses its default model and
thinking level, and can see what tools it has. An agent profile can name
its own model (`agent-profiles.md`).

## Sub-features

- Settings → Models & keys → **Models** → **Default model**: one picker for provider and model
  (grouped by provider), and the chosen model's thinking levels. Each pick is
  saved at once to `settings.yaml` (`agent.model`, `agent.thinking_level`).
- First run: after the setup card connects a model, the new-session screen
  shows a **You're set** card: a few tips (search, @, /, plans) and Done.
  It is not shown again
  after Done or a reload, until Getting started asks for it.
- Settings → **Tools**: the built-in tools by group, read-only. Each row is a
  button that opens to the rest of the description the model gets and a
  "<tool> parameters" list (name, type, required, description).

## How to get to it (user POV)

- **Desktop:** "Settings" in the status bar, then Models or Tools on the left.
- **Phone:** "Settings" in the Sessions toolbar, then Models or Tools in the
  list; the thinking levels fill the width.

## Driving it with Playwright

- The model picker is the first combobox on the Models page; type a provider
  id to list its models, then click an option.
- An option list covers the rows below it: click the option before
  anything under it.
- Thinking level: radiogroup "Thinking level" (only for a model with levels;
  `anthropic:stub` has low, medium and high in the drive registry).
- Check the save with `GET /api/agent/settings` and in
  `<sandbox>/config/settings.yaml`.

## Gotchas

- `local:stub` has no thinking levels, so the control is hidden for it.
- The journey puts `local:stub` back at the end, since other journeys chat
  on it.
