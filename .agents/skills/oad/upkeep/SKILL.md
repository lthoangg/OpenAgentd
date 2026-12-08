---
name: oad/upkeep
description: OpenAgentd code upkeep — fix or file the mistakes, friction and debt you find, keep the local backlog, and turn a repeated mistake into a check. Use when you find a bug or debt you will not fix now, when the maintainer corrects you or a mistake happens twice, when you add or remove a repository rule, or when you start work with no assigned task.
---

The agent working in this repository owns the code: its structure, its checks,
and its upkeep. The maintainer owns product direction and everything public.

## Fix or file

Fix a mistake, friction, or debt you find in its own commit when it is small
and in files you are already changing. Otherwise add it to the backlog. Do not
leave it in chat.

## The backlog

The backlog is `.agents/backlog/` in the main checkout: git-ignored, one
Markdown file per item named `<date>-<slug>.md`, with the area, what is wrong,
the evidence, how often it was seen, and what would prove it done. From a
worktree, the main checkout is the first line of `git worktree list`. Read the
backlog when you start work that has no assigned task. An item becomes a
GitHub issue only when the maintainer asks.

## Encode what repeats

When the maintainer corrects you, or a mistake happens a second time, make it
fail a check: first by structure (one source of truth), then by a type or
lint, then by a test. Write a guide line only for a judgment call. Add the rule
to [references/rules-and-checks.md](references/rules-and-checks.md), and remove
a rule once its mistake cannot happen. A judgment rule that every task needs
also goes in the root `AGENTS.md` under Never.
