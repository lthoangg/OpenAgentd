# Default model and Tools

The agent's prompt and tools are built in. The user chooses its default model
and thinking level, and can see what tools it has.

## Sub-features

- Settings → Models & keys → **Default model**: one picker for provider and model
  (grouped by provider), and the chosen model's thinking levels. Each pick is
  saved at once to `settings.yaml` (`agent.model`, `agent.thinking_level`).
- Below it, **Read-only agents**: the same picker, empty ("Same as default
  model") until picked, and its own thinking levels
  ("Read-only agents thinking level"). Saved to `agent.read_only_model` and
  `agent.read_only_thinking_level`; clearing the model clears both.
- First run: after the setup card connects a model, the new-session screen
  shows a **You're set** card: a few tips (search, @, /, plans), then
  **Model for read-only agents** (optional), and Done. It is not shown again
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
- The read-only picker is the combobox "Read-only agents model". Its option
  list covers the row below it: click the option before anything under it.
- Thinking level: radiogroup "Thinking level" (only for a model with levels;
  `anthropic:stub` has low, medium and high in the drive registry).
- Check the save with `GET /api/agent/settings` and in
  `<sandbox>/config/settings.yaml`.

## Gotchas

- `local:stub` has no thinking levels, so the control is hidden for it.
- The journey puts `local:stub` back at the end, since other journeys chat
  on it.
