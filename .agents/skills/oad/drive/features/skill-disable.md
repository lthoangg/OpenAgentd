# Switch a skill off for this app

A skill's editor has an **Enabled** row that leaves the skill out of this app's
agents from the next message, and a **Disabled** mark on its row in the list
while it is off. Nothing in the skill's folder is written: another tool that
reads the skills folder still sees the skill, and `SKILL.md` keeps every byte.
**Delete** stays in its own row at the foot of the editor and is still the only
action that removes the folder.

## Sub-features

- The state is kept in `skills.json` in the config folder, keyed by the skill's
  folder, so it survives a restart and a skill edited while it is off.
- `disable-model-invocation: true` in a skill's own file is the other reason a
  skill is out of the model's list; the editor says so in a warning callout
  and the switch cannot clear that line.
- `/name` still runs a skill that is off: typing it is the user's own request.
- Delete removes the folder and the skill's entry in `skills.json`.
- A plugin's skill has no switch here: the plugin owns that list.

## How to get to it (user POV)

- **Desktop and phone:** Settings → Skills → the skill's row → the **Enabled**
  row at the top of the editor. Back to Skills shows the mark on the row.
- Turning it off or on applies at once: no dialog, no toast.

## Driving it with Playwright

- The journey creates a skill through `api("POST", "/skills")`, so the file is
  in the sandbox's config folder.
- Cross-checks: the sandbox's `config/skills.json` names the skill's folder
  while it is off, `GET /api/skills/<name>` says `disabled`, and
  `config/skills/<name>/SKILL.md` still holds exactly the bytes the journey
  wrote.
- The switch is found by its state, `Turn off <name>` / `Turn on <name>`, as
  the connectors list writes it.
- The session check reads `modelRequests()`: the turn after the switch is off
  carries a note saying the skill left the list, the turn after it is on again
  says it came back, and `/name` typed by hand still sends the skill's body.
  Notes are append-only, so the check reads the newest `<available_skills>`
  block in the last message, never the whole conversation.
- A phone restores the last session on `/`: the journey goes back through
  **Back to Sessions**, which is where **Settings** is on that width.

## Gotchas

- The list row is the only place the mark shows; the editor's switch is the
  state itself, so it reads "Enabled" off and on.
- A phone shows one column: the switch sits right of "Enabled" at every
  width, and the description runs under both.
