# .agents/

Tracked skills for working on OpenAgentd. It is not the app's user-owned
runtime configuration. There are no slash commands or snippets: in months of
use they were almost never typed, and every skill is already a `/name`
command.

## Commands

```bash
make verify-docs
```

## Never

- Add a skill without a `SKILL.md` whose `name` matches its path (e.g.
  `oad/testing`) and a `description`. Supporting material goes in the skill's
  `references/` or `scripts/`, and every command and path it names must match
  the Makefiles and scripts.
- Add a command (`commands/*.md`) or snippet that restates a skill; one that
  does something no skill does needs `description` frontmatter, must not be
  destructive by default, and embeds no credentials, machine-local paths or
  copied `.env` values.
- Treat `plans/` or `backlog/` as source: both are ignored local state
  (`oad/upkeep` gives the backlog format).
