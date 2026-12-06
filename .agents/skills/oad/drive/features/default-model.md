# Default model and Tools

The agent's prompt and tools are built in. The user chooses its default model
and thinking level, and can see what tools it has.

## Sub-features

- Settings → Models & keys → **Default model**: one picker for provider and model
  (grouped by provider), and the chosen model's thinking levels. Each pick is
  saved at once to `settings.yaml` (`agent.model`, `agent.thinking_level`).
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
- Thinking level: radiogroup "Thinking level" (only for a model with levels;
  `anthropic:stub` has low, medium and high in the drive registry).
- Check the save with `GET /api/agent/settings` and in
  `<sandbox>/config/settings.yaml`.

## Gotchas

- `local:stub` has no thinking levels, so the control is hidden for it.
- The journey puts `local:stub` back at the end, since other journeys chat
  on it.
