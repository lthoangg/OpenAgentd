# Agent profiles

An agent profile is a Markdown file: a header (name, description, model,
tools, skills, connectors, who can start it) and its instructions. A session
runs one profile, the default `openagentd` unless the user picks another,
and keeps the copy it started with.

## Sub-features

- Settings → **Agents**: profiles grouped This workspace, Global and From
  plugins, each with its model and the "You can start", "Agents can start"
  and "Overrides …" badges. A plugin's row is read-only, with Copy to edit.
- **New agent** / a row: the editor (name, where, description, model and
  thinking, the two "who can start it" switches, tools, skills, connectors,
  instructions), saved to `~/.config/openagentd/agents/<name>.md` (Global)
  or `<workspace>/.agents/agents/<name>.md`.
- New session: an **Agent:** chip when more than one profile can be started
  by hand; the session runs the pick, and its header names a profile other
  than the default.
- `team(agent="<name>")`: the lead starts the profile as `<name>#1`, fresh,
  on its instructions; the lead learns the profiles from a hidden
  `<agents>` note.

## How to get to it (user POV)

- **Desktop:** Settings → Agents; the Agent chip above the message box on a
  new session.
- **Phone:** Settings → Agents (New agent is docked under the list); the
  Agent chip opens a sheet.

## Driving it with Playwright

- The journey writes a global profile named `notes-<run>`, checks its file
  through the `path` the API returns, and deletes it at the end.
- The chip is the button "Agent: <name>. Change agent"; its list is the
  listbox "Agent".
- The delegate is found in `GET /api/agent/sessions/<lead>/team` by handle
  `<name>#1`; its requests carry the profile's instructions.

## Gotchas

- None yet.
