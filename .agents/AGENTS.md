# .agents/

Tracked commands, snippets and skills for working on OpenAgentd. It is not
the app's user-owned runtime configuration.

## Commands

```bash
make verify-docs
```

## Never

- Add a command (`commands/*.md`, where `$ARGUMENTS` is the user's argument)
  or a snippet (`snippets/**/*.md`) without YAML frontmatter that has a
  `description`.
- Add a skill without a `SKILL.md` whose `name` matches its path (e.g.
  `oad/testing`) and a `description`. Supporting material goes in the skill's
  `references/` or `scripts/`, and every command and path it names must match
  the Makefiles and scripts.
- Restate a skill in a command: commands delegate to skills.
- Make a command destructive by default, or embed credentials, machine-local
  paths or copied `.env` values.
- Treat `plans/` or `backlog/` as source: both are ignored local state
  (`oad/upkeep` gives the backlog format).
