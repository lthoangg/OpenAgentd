# Default model and Tools

The agent's tools are built in. Every agent profile names its own model;
the default agent's (`config/agents/openagentd.md`) is the default model.
The user can see what tools the agent has.

## Sub-features

- The default model: `model:` and `thinking_level:` in the header of
  `openagentd.md`. The first model the user connects is written there; after
  that it is changed in the file (or by asking the agent). Settings → Model
  providers has no picker for it.
- First run: after the setup card connects a model, the new-session screen
  shows a **You're set** card: a few tips (search, @, /, plans) and Done.
  It is not shown again
  after Done or a reload, until Getting started asks for it.
- Settings → **Tools**: the built-in tools by group, read-only. Each row is a
  button that opens to the rest of the description the model gets and a
  "<tool> parameters" list (name, type, required, description).

## How to get to it (user POV)

- **Desktop and phone:** edit `openagentd.md` (or ask the agent to);
  "Settings", then Tools on the left (desktop) or in the list (phone).

## Driving it with Playwright

- Set or clear the model with `ctx.setDefaultModel(model | null)`, which
  edits the sandbox's `config/agents/openagentd.md`; check it with
  `GET /api/agent/settings`.

## Gotchas

- The journey puts `local:stub` back at the end, since other journeys chat
  on it.
