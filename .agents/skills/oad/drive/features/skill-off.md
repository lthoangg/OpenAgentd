# Turn a skill off in its file

A skill is turned off without deleting it by two flags in its SKILL.md,
top level or under `metadata:` as strings (the form `skills-ref validate`
accepts): `disable-model-invocation: "true"` hides it from agents, and
`user-invocable: "false"` takes it out of the `/` menu. Both set is Disabled.

## Sub-features

- Settings → Skills keeps the row and says its state before the source:
  "Disabled", "Only you run this" or "Only agents load it". A disabled
  skill's name is muted.
- The skill editor's help says which lines to add.
- The `/` menu leaves out a skill with `user-invocable: "false"`.

## How to get to it (user POV)

- **Desktop and phone:** edit the SKILL.md (or ask an agent to), then open
  Settings → Skills.

## Driving it with Playwright

- The journey writes two skills under the sandbox's `config/skills/` named
  after `ctx.run`; cross-check: `GET /api/skills` reports both flags.

## Gotchas

- None known.
