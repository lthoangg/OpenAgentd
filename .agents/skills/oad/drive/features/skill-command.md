# Run a skill with a slash command

Type `/name args` to run a skill, as in Claude Code: the app loads the skill
for the model's first step, with the arguments filled in or added as
`ARGUMENTS: …`.

## Sub-features

- The `/` menu lists skills (badged "skill") with their `argument-hint`.
- After `/<skill> `, a second list offers the actions from the skill's
  "Commands" table; typing narrows it and Enter fills in `/<skill> <action> `.
- The prompt bubble shows the message as typed, with a "Skill · name" chip.
- The skill's text travels in a hidden message after the prompt; the
  transcript does not show it.
- The stored prompt has `extra.skill = {name, arguments}`.

## How to get to it (user POV)

- **Desktop and phone:** type `/` in the composer, pick a skill (or type its
  name), add what it should do, and send.
- **Without typing `/`:** the composer's + menu has a "Commands and skills"
  row; it types `/` and opens the same list (the way in on a phone).

## Driving it with Playwright

- The journey writes a project skill under `code/demo/.agents/skills/` named
  after `ctx.run`, so the `/` menu lists it.
- Cross-check: `ctx.modelRequests()` holds the skill body and
  `ARGUMENTS: …` in the request that carried the prompt.

## Gotchas

- The chip comes from the stored message, so a just-sent prompt shows it only
  once the transcript reloads from the server; the journey reloads.
