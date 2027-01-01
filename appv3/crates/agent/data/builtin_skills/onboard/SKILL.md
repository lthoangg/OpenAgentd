---
name: onboard
description: Save the human's answers about themselves (name, work, reply language and style, standing rules) to memory.
disable-model-invocation: true
---

The human's answers follow as `ARGUMENTS:`, one `- Label: answer` line each. A skipped question has no line.

Save them with one `memory` call per page, both calls in the same step. Write short bullets in the human's words:

- `user.md`: Call me, Work, Reply in.
- `preferences.md`: Replies, as a directive (short: "Keep replies short and direct."; balanced: "Keep replies balanced: brief, with detail where it helps."; detailed: "Give detailed replies with the reasoning."), and each Always/never rule as an imperative.

Skip a page that has no answers. When the memory note already has a line on the same topic, change it with `replaces` instead of adding a duplicate. Keep `user.md` under 1,000 characters and `preferences.md` under 1,500: merge or shorten older lines when needed.

Then reply with one short line saying what you saved, in the Reply in language (the human's language when there is none). Nothing else.
